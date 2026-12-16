# ─── Stage 1: Runtime OS dependencies ──────────────────────
FROM node:24-slim AS base

# Prisma's install script selects a native schema engine by probing OpenSSL.
# Without the CLI present it falls back to debian-openssl-1.1.x; the runtime
# is OpenSSL 3 and then tries to download a replacement during migrations.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      openssl \
      postgresql-client \
 && rm -rf /var/lib/apt/lists/*

# ─── Stage 2: Install JavaScript dependencies ──────────────
FROM base AS deps

# Keep in sync with "packageManager" in the root package.json, otherwise pnpm
# re-downloads the pinned version on every build.
RUN npm install -g pnpm@10.34.9

WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY patches/ patches/
COPY packages/shared/package.json packages/shared/
COPY packages/api/package.json packages/api/
COPY packages/web/package.json packages/web/

RUN pnpm install --frozen-lockfile

# ─── Stage 3: Build everything ─────────────────────────────
FROM deps AS build

COPY packages/shared/ packages/shared/
COPY packages/api/ packages/api/
COPY packages/web/ packages/web/

# Generate the Prisma client (v7: prisma.config.ts + emits TS into
# packages/api/src/generated, compiled together with the API below).
# prisma.config.ts resolves DATABASE_URL eagerly, so give generate a
# dummy URL — client generation never touches a database.
RUN DATABASE_URL="postgresql://build:build@127.0.0.1:5432/build?schema=oxygen" \
    pnpm --filter @oxygen/api db:generate

# Build shared first (API references it via project references)
RUN pnpm --filter @oxygen/shared build

# Build the API
RUN pnpm --filter @oxygen/api build

# Patch shared package to use compiled output (node can't import .ts);
# with `exports` present Node ignores `main`, so every entry is rewritten
# (`./src/*` only serves the declaration references tsc emits)
RUN node -e "\
  const fs=require('fs');\
  const p=JSON.parse(fs.readFileSync('packages/shared/package.json'));\
  p.main='./dist/src/index.js';\
  p.exports={'.':'./dist/src/index.js','./print':'./dist/src/print/index.js','./src/*':'./dist/src/*'};\
  fs.writeFileSync('packages/shared/package.json',JSON.stringify(p,null,2))"

# Build the web frontend (vite build only — skip tsc type-check for speed).
# BUILD_VERSION (scripts/build-version.mjs, passed by publish.yml and
# deploy.sh --from-source) is baked as the bundle's fallback version; empty
# gives `<package version>-dev`. Declared here so earlier layers stay cached.
ARG BUILD_VERSION=""
RUN cd packages/web && OXYGEN_VERSION="$BUILD_VERSION" npx vite build

# ─── Stage 4: API production image ────────────────────────
FROM base AS api

# poppler's pdftocairo rasterises the pages an export flattens (slice M row
# M4, docs/course-print.md §9.4). Here, not in `base`, so the dependency and
# build layers stay cached; first in the stage, before the per-build ARGs,
# so this layer is cached across releases too.
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils \
 && rm -rf /var/lib/apt/lists/*

# Deploy-time build identity, reported by /api/version. The web client
# treats a change as "new version deployed"; without it the client falls
# back to comparing process start time, which false-positives on platforms
# that restart containers without a code change (Cloud Run). GHCR publishes
# pass the full git SHA; `deploy.sh --from-source` passes SHA + timestamp;
# local compose builds may leave it empty.
ARG BUILD_ID=""
ENV OXYGEN_BUILD_ID=$BUILD_ID
ARG BUILD_REF=""
ENV OXYGEN_DEPLOY_REF=$BUILD_REF
# The application version /api/version answers and the footer shows
# (`0.7.0`, `0.7.0-3-gabc1234`); empty on local builds, where the web falls
# back to its own baked `<package version>-dev`.
ARG BUILD_VERSION=""
ENV OXYGEN_VERSION=$BUILD_VERSION

WORKDIR /app

# The base stage supplies pg_dump for event backups and the same OpenSSL
# environment Prisma saw during dependency installation. Printing needs no
# font: the PDF composer embeds the bundled Liberation files
# (packages/api/src/render/fonts.ts; docs/course-print.md §9.4). Its one
# system tool is poppler's pdftocairo, which rasterises a page an export
# flattens (`maps.pdf?flatten=1`, slice M row M4; the user's answer 6: the
# cloud and venue boxes flatten); installed at the top of this stage.
# qpdf stays CI-only.

# Copy the monorepo structure with deps (includes generated Prisma client)
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./
COPY --from=deps /app/pnpm-workspace.yaml ./

# Copy shared package (runtime dependency for the API)
COPY --from=build /app/packages/shared/ ./packages/shared/

# Copy built API (source + compiled output + local deps)
COPY --from=build /app/packages/api/ ./packages/api/

ENV NODE_ENV=production
# Backup file names and log lines only. Race clocks never use the process
# zone: they use each event's own time zone (events.time_zone, RES-06).
ENV TZ=Europe/Stockholm
ENV PORT=3001
ENV HOST=0.0.0.0
EXPOSE 3001

# Run unprivileged (uid 1000, the base image's `node` user): the API parses
# untrusted uploads and spawns pg_dump/psql. Nothing writes under /app (the
# only scratch files go to os.tmpdir()); the tree stays root-owned and
# read-only to this user. A key file bind-mounted into the venue container
# must be readable by uid 1000 (docs/ops/venue-runbook.md). Deliberately no
# HEALTHCHECK here: compose files define their own, Cloud Run ignores it.
USER node

CMD ["node", "packages/api/dist/index.js"]

# ─── Stage 5: Web production image (nginx) ─────────────────
FROM nginx:alpine AS web

COPY --from=build /app/packages/web/dist /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

# ─── Stage 6: Cloud single-container image (API + web) ─────
# Cloud Run runs one container per service, so this target bundles the
# built web app into the API image; staticServe.ts serves it (SPA
# fallback + asset caching) when WEB_DIST_DIR is set. See
# docs/ops/deploy-gcp-cloud-run.md.
FROM api AS cloud

COPY --from=build /app/packages/web/dist /app/web-dist

ENV WEB_DIST_DIR=/app/web-dist
# Cloud Run injects PORT (conventionally 8080); the API honors it at boot.
ENV PORT=8080
EXPOSE 8080

# Oxygen — Development Rules for AI Agents

These rules apply to all AI coding tools (Claude Code, Cursor, Copilot, Windsurf, etc.) working on this codebase. They are non-negotiable unless the user explicitly overrides a specific rule.

## 1. Project Overview

Oxygen is an orienteering competition management system. It is a pnpm monorepo with three packages:

- `packages/api/` — Fastify 5 + tRPC 11 backend (Node.js 24, ESM)
- `packages/web/` — React 19 PWA frontend (Vite, React Router v7, Tailwind CSS v4)
- `packages/shared/` — Shared types and utilities
- `e2e/` — Playwright E2E tests

Database: PostgreSQL 18, single database `oxygen`, all tables in the `oxygen` schema. UUIDv7 PKs for client-mintable entities + per-event `seq INT` for human-friendly URLs. The legacy MeOS-compatible MySQL layout was retired in May 2026 (see `docs/migrations/2026-drop-meos.md`).

See `docs/architecture.md` for the full system architecture.

## 2. Commands Reference

| Task | Command | Notes |
|------|---------|-------|
| Start dev servers | `pnpm dev` | API on :3002, Web on :5173 |
| TypeScript build | `pnpm build` | All 3 packages must compile cleanly |
| Unit tests | `pnpm test` | Vitest across shared, api, web (518+ tests) |
| Integration tests | `pnpm --filter api exec vitest run --config vitest.integration.config.ts` | 69 tests, requires the test Postgres container (`pnpm test:db:up`) |
| E2E tests | `pnpm test:e2e` | 195 tests, Playwright — full runs are sharded across up to 4 isolated stacks, scaled to the machine (see `docs/dev/e2e-sharding.md`); CI runs one shard per runner, a matrix of 6 (`E2E_SHARD_TOTAL` / `E2E_SHARD_INDEX`, `docs/dev/e2e-sharding.md` "CI"); `pnpm test:e2e e2e/foo.spec.ts` runs a single spec unsharded on its own stack (API :4100, web :4200, eventor :4300), which it starts itself — never the dev servers on 3002/5173, so it tests the checkout it is run from; a full run then runs the preview stack (the production bundle under `vite preview` on :4400 with its service worker, `*.preview.spec.ts`; `pnpm test:e2e --preview` alone, CI job `e2e-preview`; `docs/dev/e2e-sharding.md` "The preview stack") |
| E2E tests (serial) | `pnpm test:e2e:serial` | Escape hatch: plain single-stack `playwright test` on the same 4100/4200/4300 ports |
| Test coverage | `pnpm test:coverage` | V8 coverage reports (HTML + LCOV) |
| Lint | `pnpm lint` | ESLint |
| Rebuild Docker | `docker compose -f docker-compose.host-db.yml up --build -d` | Rebuilds and restarts containers |
| Generate Prisma client | `pnpm db:generate` | After schema.prisma changes |
| Apply migrations | `pnpm --filter @oxygen/api exec prisma migrate deploy` | Apply pending Prisma migrations to the configured DATABASE_URL |
| Push schema to DB | `pnpm db:push` | Push schema changes to Postgres without creating a migration file. Scratch databases only: a pushed database can differ from the migrations while its history says they are applied, so never dump or promote one (docs/bugfixes/restore-replace-course-controls.md) |
| MCP surface | `pnpm mcp:surface` | Rewrites `packages/api/src/mcp/surface.snapshot.json` after a procedure's `meta.mcp` or a described input changed; commit the result (§8, "MCP") |
| Test DB up | `pnpm test:db:up` | Start the isolated Postgres test container (`:5433`) |
| Test DB down | `pnpm test:db:down` | Stop the isolated test container |

## 3. Development Environment

### Port Map

| Service | Dev Server | Docker |
|---------|-----------|--------|
| Web (Vite / nginx) | 5173 | 8080 |
| API (Fastify) | 3002 | 3001 |
| PostgreSQL (dev) | 5432 | 5432 (shared) |
| PostgreSQL (test) | 5433 | 5433 (isolated, integration + E2E only) |

### Dev vs Docker

- **All development happens on the dev servers** (`pnpm dev`). Do not restart or interact with Docker during active development.
- Dev servers and Docker share the same PostgreSQL instance on `localhost:5432`, database `oxygen`, schema `oxygen`. They use different API ports (3002 vs 3001) so they do not conflict.
- A separate `localhost:5433` Postgres container (`postgres-oxygen-test`) hosts the integration test (`oxygen_test`) and E2E (`oxygen_e2e`, plus per-shard `oxygen_e2e_1..4`) databases so tests never touch the working dev data.
- Docker containers are only rebuilt as a final verification step after all tests pass (see §6).
- The Vite dev server proxies `/trpc` and `/api` requests to the API dev server at port 3002.
- Never commit `.env` files or credentials.

### Database

- Connection: `postgresql://oxygen:oxygen@localhost:5432/oxygen?schema=oxygen` (dev default).
- Single database `oxygen`, single schema `oxygen`. Every event lives in the same set of tables, scoped by `event_id`.
- Global directories (`runner_directory`, `club_directory`, `eventor_event_meta`, `oxygen_settings`) live in the same schema and are shared across events.
- The dev database is shared between dev servers and the Docker stack on port 5432 — changes made during dev are visible to both.
- Tests run against the isolated `postgres-oxygen-test` container on `:5433` so they never touch dev data.

## 4. Test-Driven Development

This is a TDD-first project. All new features and bug fixes must be developed test-first.

### Rules

1. Write tests before or alongside the implementation, not as an afterthought.
2. For bug fixes, write a failing test that reproduces the bug before writing the fix.
3. Unit tests must cover all important business logic: algorithms, computations, data transformations, validation rules, and protocol parsing.
4. Integration tests are required for any new tRPC procedure that modifies database state or has non-trivial query logic.
5. E2E tests are required for any change that affects UI, navigation, API routes, or data flow visible to the user.
6. Tests should serve as documentation of expected behavior, not just be checkboxes.

### Test Pyramid

| Change type | Unit | Integration | E2E |
|------------|------|-------------|-----|
| New algorithm / computation | Required | — | — |
| New tRPC procedure | If has pure logic | Required | If user-facing |
| New UI page / component | — | — | Required |
| Full-stack feature | Required | Required | Required |
| Bug fix | Required (regression) | If DB-related | If UI-related |
| Refactor (no behavior change) | Existing must pass | Existing must pass | Existing must pass |

### Test Structure

- **Unit tests**: `packages/*/src/__tests__/*.test.ts` — Vitest, jsdom (web) / node (api). Fast, deterministic, no database.
- **Integration tests**: `packages/api/src/__tests__/integration/*.test.ts` — Vitest against the dedicated `postgres-oxygen-test` container on `:5433`. The harness (`helpers/load-env.ts`) refuses to run if `DATABASE_URL` resolves to port 5432 (dev DB) — set `INTEGRATION_DATABASE_URL` to override. Per-suite isolation comes from giving each suite its own `Event` row and relying on `ON DELETE CASCADE`.
- **E2E tests**: `e2e/*.spec.ts` — Playwright, Chromium, single worker, sequential within a stack. Full user flows through the browser. Full runs are parallelized by `scripts/e2e-sharded.mjs`, which launches up to 4 isolated stacks — `min(4, cores/2)` — (own DB `oxygen_e2e_<n>`, own API, own Vite server) and splits the spec files across them — serial semantics are preserved inside each shard. In CI the same split runs as a matrix job per shard, each on its own runner, behind one "E2E tests" check; docs-only changes (`docs/**`, `*.md`) run no CI. A selective run is one such stack without the shard suffix (4100/4200/4300). No E2E run reuses an existing server (`reuseExistingServer: false`): a busy port is an error, never a silent attach to someone else's code. See `docs/dev/e2e-sharding.md`.

## 5. Flaky Test Policy

- If you encounter a flaky test during development, **fix it immediately**. Do not skip, retry-loop, or mark it as known-flaky.
- Common causes in this project: missing `waitFor` on async UI updates, race conditions between BroadcastChannel messages and DOM rendering, timing-dependent assertions on polling data.
- Fix flakiness with explicit waits (`page.waitForSelector`, `expect(...).toBeVisible()`), not arbitrary `sleep()` calls.
- If you discover missing test coverage in areas adjacent to your work, mention it to the user and suggest adding it.

## 6. Verification Checklist

Run this sequence before declaring any task complete. Every step is
mandatory — there is no "optional" step. If you skip one, say so explicitly
in your final message and explain why.

1. **`pnpm build`** — Zero TypeScript errors across all three packages.
2. **`pnpm test`** — All unit tests pass. Always required.
3. **Integration tests** — Run for any DB-related changes. Always required for features: `pnpm --filter api exec vitest run --config vitest.integration.config.ts`
4. **E2E tests** — During iterative development, run only the spec files covering the affected area (`pnpm test:e2e e2e/specific-file.spec.ts` — runs unsharded on its own stack at 4100/4200/4300 with database `oxygen_e2e`; the run starts every server itself and never attaches to a running one, so it is safe next to `pnpm dev` and always tests the code it is run from). Before declaring a task complete, run the full suite once: `pnpm test:e2e` (sharded across up to 4 isolated stacks, ~3-5 min, then the preview stack on :4400; see `docs/dev/e2e-sharding.md`). A change to the service worker (`vite.config.ts` `VitePWA`) or to a chunk it routes (the print worker) also runs `pnpm test:e2e --preview`. For minor fixes confined to `docs/` or other non-shipping files, E2E can be skipped — state so in your final message.
5. **Rebuild Docker** — Run `docker compose -f docker-compose.host-db.yml up --build -d` so the running stack reflects the latest code. **Required for every change that touches `packages/api/`, `packages/web/`, `packages/shared/`, `docker/`, any `Dockerfile`, `docker-compose*.yml`, or `pnpm-lock.yaml`.** You may skip it only for changes confined to `docs/`, `AGENTS.md`, `.claude/`, or test fixtures that don't ship in either image — and when you skip it, state so in your final message. Verify the output ends with both `Image oxygen-api Built` / `Image oxygen-web Built` and both containers `Started`; treat anything else as a failure.
6. **Major-version drift report** — After all other steps pass, run `pnpm outdated -r --long` and list any **direct** dependencies (production or dev) with a major-version update available. Format each as `package: current → latest — one-line note on what changes / "no notable changes documented"`. Informational only; do not bump majors as part of an unrelated PR. The user decides whether to act.

Never push code that fails any of steps 1–5. "It built fine locally" is not a substitute for step 5 — the Docker images use a different build path (multi-stage, production `NODE_ENV`, no dev dependencies) and routinely catch things `pnpm build` misses. Step 6 is informational and never gating.

## 7. Database Schema Conventions

Oxygen runs on PostgreSQL 18 with a single database (`oxygen`) and a single
schema (`oxygen`). The MeOS bidirectional-compatibility constraint that
shaped the original layout was retired in May 2026
(see `docs/migrations/2026-drop-meos.md`).

### Primary Keys

- **Event-scoped, client-mintable entities** (`controls`, `courses`,
  `course_controls`, `classes`, `class_course_pools`, `runners`, `teams`,
  `cards`, `control_units`) use
  `id UUID PRIMARY KEY DEFAULT uuidv7()` plus a per-event
  `seq INT NOT NULL` populated by the `allocate_event_seq()` trigger from
  `oxygen.event_seqs`. URLs and tRPC inputs use `seq`; joins use `id`.
- **Append-only / immutable** (`card_readouts`, `punches`, `event_log`,
  `mcp_calls`, whose row is completed once (`docs/system/mcp.md` §7), and
  `control_field_marks`, whose id the device mints as the write's op id) use
  UUID PK only.
- **Pure server-side** (`map_files`, `tracks`, `routes`) use `BIGSERIAL`.
- **Content-addressed map store** (`map_sources`, `map_documents`,
  `map_previews`, and `map_document_colour_settings` by its document's
  hash and the setting's canonical JSON) is keyed by SHA-256 hash; the club map series
  (`club_maps`, `club_map_versions`) and the import plumbing
  (`map_uploads`, `map_import_jobs`) use UUIDs (`docs/map-storage.md` §2),
  as does an event's map patch (`map_patches`, one row per event,
  `docs/map-patches.md` §3.1) and its GPS tracks (`map_gps_tracks`,
  client-mintable, `docs/map-gps-tracks.md` §1.1) and a map's colour
  setting (`map_colour_settings`, per club map series or per event and
  source file, `docs/map-symbols.md` §9.3).
- **Top-level entity** (`events`) uses `BIGSERIAL` — there is no offline-
  authored event.
- **Global directories** (`runner_directory`, `club_directory`,
  `eventor_event_meta`) use their natural external IDs from Eventor.

### Coordinates

- `xpos` / `ypos` are stored as `DOUBLE PRECISION` in millimetres on the map's paper, y to the north (no x10 scaling).
- `lat` / `lng` are stored as `DOUBLE PRECISION` in degrees (no x1e6 scaling).
  The exception is a GPS track's points (`map_gps_tracks.points`): columnar
  JSONB of integer 1e-7 degrees, quantised at parse
  (`docs/map-gps-tracks.md` §2.1).

### Time storage

- Times are stored as **ZeroTime-relative deciseconds** (`INT`, default
  `0`). Default `events.zero_time` is `324000` (09:00:00).
- All API inputs and outputs use **absolute deciseconds**. Conversion
  happens at the boundary via `toAbsolute` / `toRelative` in
  `packages/api/src/timeConvert.ts`. Internal calculations stay in
  deciseconds.
- Relative `0` is "no time" and a start before ZeroTime is negative: test a
  stored time with `hasTime()` / `{ not: 0 }`, never `> 0`. Human-entered
  times go through `toRelativeChecked` (a time exactly at ZeroTime is
  refused). Running times use `runningTimeDs` (midnight-safe).
- "Now" and dates are in the event's zone (`events.time_zone`): use
  `eventNowDs` / `timeOfDayDs`, never `Date#getHours` (the images run in UTC).
  See `docs/system/registration-and-readout.md`, "Time model".
- `cards.punches_raw` stores the legacy MeOS punch-list format
  `code-seconds.tenths;...` so the `parsePunches` round-trip is stable
  with the kiosk / matcher code that has not been ported yet.

### Statuses

- `runners.status` and `controls.status` are native PostgreSQL ENUM types
  (`runner_status`, `control_status`). The API converts to/from the legacy
  integer codes at the boundary via `statusConvert.ts`.

### Triggers

- `oxygen.set_updated_at()` keeps `updated_at` current on every UPDATE.
- `oxygen.allocate_event_seq()` fills `seq` from `oxygen.event_seqs` on
  INSERT. Passing an explicit `seq` value is allowed (and is how the
  migration tool preserves legacy IDs, and how a checkout snapshot carries
  the cloud's seqs); an explicit value also raises the table's counter to
  at least `seq + 1` (never lowers it), so the next implicit insert cannot
  collide. Restoring rows therefore creates the counters: merge a dump's
  `event_seqs` with `GREATEST`, never `\copy` it over them.

### Conventions

- Every event-scoped table has `event_id BIGINT REFERENCES oxygen.events(id) ON DELETE CASCADE`.
  This is what gives integration tests their isolation: each suite owns
  one `Event` row and cleanup is automatic.
- A relation's `onDelete` in `schema.prisma` says the same as the
  migrations: `prisma db push` builds keys from the schema, and a drifted
  RESTRICT once broke every event delete with courses
  (`docs/bugfixes/restore-replace-course-controls.md`).
  `integration/schema-delete-actions.test.ts` checks it.
- A feature switch that chooses between two implementations per event is
  an additive ENUM column that gates reads only, with instance flags in
  `oxygen.settings` — the shape of the map pipeline switch
  (`events.map_pipeline`, retired in E3 and dropped in E5;
  `docs/history/map-pipeline-switch.md` is its history note).
- JSONB columns are used for structured metadata (routes, course
  structures, owner data, ROC raw payloads). Keep top-level keys
  snake_case to match the rest of the schema.
- Migrations are additive by default: new tables, nullable columns,
  backfills an older image ignores, so the previous image still runs on
  the new schema and an image rollback works. A **drop** is its own
  release, after a release in which nothing reads the column: one
  migration that first runs a data guard (`DO $$ … RAISE EXCEPTION`,
  so Prisma's per-migration transaction leaves the schema untouched when
  it fails) proving nothing still needed is lost, with an integration
  test of the guard on a scratch database; a runbook whose rollback is a
  database backup taken just before (the previous image's Prisma client
  selects the dropped columns, so there is no image rollback); and a
  cutover record in `docs/migrations/`. Verify such a branch on copies of
  the shared test databases (`INTEGRATION_DATABASE_URL`,
  `E2E_DB_PREFIX`), never on the shared ones other worktrees use. The
  precedent is the vector map pipeline's E5
  (`docs/migrations/2026-vector-map-pipeline.md`).
- A migration that rewrites the data of controls, courses, printed maps,
  their objects or templates must do the same to the stored restore
  points, or delete them (`docs/system/restore-points.md` §2.1).

### When in Doubt

Read the Prisma schema (`packages/api/prisma/schema.prisma`) and the
initial migration (`packages/api/prisma/migrations/20260514_initial_pg_schema/`).
They define the canonical column types, defaults, and triggers.

## 8. Code Conventions

### TypeScript

- Strict TypeScript throughout. No `any` types unless absolutely necessary (and documented with a comment explaining why).
- Use Zod for all tRPC input validation. Keep Zod schemas co-located with the router that uses them.
- Import shared types and utilities from `@oxygen/shared`. Never duplicate type definitions across packages.

### API (`packages/api/`)

- **ESM with `.js` extensions**: All relative imports must use `.js` extensions (`import { foo } from "../bar.js"`), even though source files are `.ts`.
- Use the shared Prisma singleton via `prisma()` from `packages/api/src/db.ts`. Inside a tRPC procedure use `ctx.db` (which is the same instance). Do not create additional `PrismaClient` instances.
- Inside event-scoped procedures use `eventProcedure` from `trpc.ts`; it parses the `x-event-id` (or legacy `x-competition-id`) header and exposes `ctx.event` with `id`, `nameId`, `name`, `zeroTime`.
- Always convert times at the boundary: API inputs are absolute deciseconds, storage is `toRelative(input, ctx.event.zeroTime)`, reads multiply by `toAbsolute(row, zt)`.
- Error handling: throw `TRPCError` with appropriate codes (`NOT_FOUND`, `BAD_REQUEST`, `CONFLICT`, `PRECONDITION_FAILED`).
- Router files live in `packages/api/src/routers/` and are registered in `packages/api/src/routers/index.ts`.

### MCP: every procedure is reachable by Claude, or says why not

Oxygen's MCP server reads the tRPC router (`docs/system/mcp.md` §1), so a feature is not done until its procedures declare themselves. `mcp-surface.test.ts` fails otherwise.

- Every tRPC procedure carries `.meta({ mcp: … })`: a `summary` with a `risk` class (`read`, `write`, `destructive`, `external`, `admin`) and, where it applies, a `data` class (`personal`, `secret`), or `{ hidden: "<reason>" }`. Hidden is for node-to-node calls, credentials, vector map data and web plumbing, not for "later".
- Every input field of a described procedure has a `.describe()`: what it means, its unit, and where the value comes from. Describe a shared schema where it is defined.
- New capability is a tRPC procedure, never an MCP-only tool, so the web app and Claude cannot drift apart.
- A field that holds a file is named under `files` in the declaration (`docs/system/mcp.md` §6.7), so that an MCP client can send the file beside its call. A mutation that changes nothing says so in `readsOnly`.
- `mcp/frozen.ts` lists the procedures from before the rule and is never edited. Describing one lowers `UNDESCRIBED_LEFT` in the test; nothing raises it.
- Run `pnpm mcp:surface` and commit the snapshot: its diff is what the change opens to Claude.

### Web (`packages/web/`)

- Pages in `src/pages/`, components in `src/components/`, hooks in `src/hooks/`, contexts in `src/context/`, library code in `src/lib/`.
- Use `trpc.router.procedure.useQuery()` / `useMutation()` for data fetching.
- Use `trpc.useUtils()` for imperative cache invalidation.
- Tailwind CSS v4 for all styling. No CSS modules, no inline style objects.

### Error Handling

- API: use `TRPCError` for all expected error conditions. Unexpected errors are logged by the tRPC error middleware in `trpc.ts`.
- Web: use TanStack Query's error states. Show user-facing errors in the UI — do not silently swallow errors.
- Never use bare `try/catch` that ignores the error. At minimum, log it.

## 9. Internationalization (i18n)

- All user-facing strings must be internationalized using react-i18next.
- Supported languages: English (`en`) and Swedish (`sv`). Both must always have complete translations.
- 17 namespaces organized by feature area. Use the appropriate namespace: `const { t } = useTranslation("runners")`.
- Locale files: `packages/web/src/i18n/locales/{en,sv}/*.json`.
- When adding new strings, add the key to **both** `en` and `sv` JSON files. Never leave a language incomplete.
- Typed keys via `packages/web/src/i18n/i18next.d.ts` — the TypeScript compiler catches missing keys.
- Use `useRunnerStatusLabel()` / `useControlStatusLabel()` hooks for translated status text, not the raw English-only `runnerStatusLabel()` function.
- Technical identifiers that are intentionally untranslated (SI, Eventor, LiveResults, ROC) are exempt.

## 10. Documentation

- Every feature or significant change must include documentation updates as part of the same PR.
- Documentation lives in `docs/` as Markdown files; `docs/README.md` is the index. The top level holds `features.md` (the feature tour), `architecture.md` and the spec chapters (`map-*.md`, `course-*.md`, cited from code by path and section: never rename or renumber them). Everything else goes in a folder: `guide/` (user-facing feature detail, one page per area), `system/` (feature and subsystem design), `ops/` (operator guides), `releases/` (release policy and runbooks), `dev/` (test infrastructure and tooling), `bugfixes/`, `migrations/`, `history/` (superseded notes), `si-protocol/`, `research/`.
- Style: pragmatic, implementation-focused. Use code blocks, ASCII diagrams, and embedded SQL/bash examples. See `docs/architecture.md` and `docs/ops/receipt-printer-setup.md` for the expected format.
- Bug fix documentation: create `docs/bugfixes/<descriptive-name>.md` explaining what happened, why, and how it was fixed, and add a line to its area in `docs/bugfixes/README.md`. See `docs/bugfixes/siac-voltage-units.md` for an example. A note whose code no longer exists moves to `docs/bugfixes/archive/`.
- Links between docs: relative Markdown links; in code comments, the repo-relative `docs/…` path. `node scripts/check-doc-links.mjs` checks both.
- User-facing features: the detail goes in the area's guide page, `docs/guide/<area>.md`. `docs/features.md` is the short visual tour: at most three sentences and one or two pictures per area, and it changes only when a feature is big enough to headline. The README's feature cards follow the same rule.
- A UI change to a view that has a showcase shot (`e2e/showcase/*.shot.ts`, `docs/screenshots/README.md`) updates that shot's script in the same PR, and retakes the shot when it is a public one. Never commit an OCAD or Mapper map that is not on the public list in `scripts/lib/map-files.mjs`; a club's map is published only as screenshots.

## 11. Code Review Checklist

After completing a feature, perform a self-review covering these areas:

1. **Correctness** — Does the code do what it claims? Are edge cases handled? Are error paths covered?
2. **Schema discipline** — Do new columns have explicit defaults? Are FK references using `ON DELETE CASCADE` where appropriate? Does any new event-scoped table include an `event_id` column? Do migrations match the running Prisma schema?
3. **Type safety** — Are there `any` types? Do Zod schemas cover all inputs? Do tRPC types flow end-to-end?
4. **Security** — No SQL injection (use Prisma or parameterized queries for raw SQL). No XSS (watch `dangerouslySetInnerHTML`). No secrets in code or logs.
5. **Performance** — Are queries efficient? No N+1 patterns? Do list endpoints paginate or limit?
6. **i18n** — Are all new user-facing strings in both locale files? Are translation keys semantic and descriptive?
7. **Tests** — Do tests cover happy path and key edge cases? Are tests readable and maintainable?
8. **Documentation** — Is the change documented? Do code comments explain "why", not "what"?
9. **MCP** — Does every new procedure declare `meta.mcp` with the right risk and data class, and its fields a description Claude can act on (§8)? Is the snapshot committed?

## 12. E2E Test Hygiene

- Tests must be self-contained: create any data they need, clean up after themselves.
- If a test creates an event, prefix the `nameId` with `E2E_` or `Delete_` for automatic cleanup by global setup.
- Use `data-testid` attributes for stable selectors. Prefer `data-testid` over text matching.
- Never hard-code counts that could drift — use flexible assertions.
- Use existing helpers from `e2e/helpers/` (`selectCompetition`, `tabButton`, `getMockWebSerialScript`, `reseed`, etc.) rather than reimplementing.
- The OCAD fixture `e2e/test.ocd` is a synthetic file generated by `scripts/generate-test-ocd.mjs` (see `docs/dev/e2e-test-ocd-fixture.md`); the Mapper fixture `e2e/test.xmap` likewise by `scripts/generate-test-omap.mjs` (see `docs/dev/e2e-test-omap-fixture.md`). Never commit real club map or course-setting exports — they carry georeferences and metadata paths. Regenerate the fixture via the script instead of editing it.
- Wait for tRPC calls with `waitForTrpc(page, "router.procedure")` from `e2e/helpers/trpc.ts`, armed before the action that triggers the call. Never match `url.includes("/trpc/<procedure>")`: the client batches calls issued in the same tick (`/trpc/competition.dbStatus,cardReadout.readout`), so that predicate misses whenever a background poll or refetch lands first in the batch.
- Open a kiosk in a second tab with `openKioskTab(context, nameId)` from `e2e/helpers/kiosk.ts`; a cold tab against the Vite dev server needs a load-tolerant budget (see `docs/bugfixes/e2e-kiosk-and-editor-flakes.md`).
- WebSerial is mocked via `page.addInitScript()` with the mock from `e2e/helpers/mock-webserial.ts`. Mock punch times are in **seconds since midnight** (matching the SI hardware protocol); the API contract is **absolute deciseconds**, so the WebSerial decoder + `DeviceManager` handle the conversion automatically.
- Eventor is stubbed, never called for real. Each stack runs `e2e/eventor-stub.mjs` and the API gets `EVENTOR_API_BASE_URL` pointing at it. Never write an E2E test that depends on `eventor.orientering.se` being reachable; add an endpoint to the stub instead (see `docs/dev/e2e-eventor-stub.md`).
- Playwright runs sequentially: `fullyParallel: false`, `workers: 1`. Tests share a single Chromium instance.
- Three seed events (`itest`, `itest_multirace`, `meos_20251222_001121_2BC`) are recreated fresh by `e2e/global-setup.ts` via the programmatic seed builders in `e2e/seed-builder/*.ts`. Selective runs use the dedicated `oxygen_e2e` database on `:5433`; full sharded runs use one database per shard (`oxygen_e2e_1..4`, provisioned automatically). The dev DB on `:5432` is never touched by tests.
- For spec files that mutate seed data (create / delete events, controls, runners), call `await reseed()` in `test.beforeAll` so subsequent suites get a clean state. The helper at `e2e/helpers/reseed.ts` deletes all `E2E_` / `Delete_` rows + the three seed events and re-runs the builders.
- Integration tests run against the same `oxygen_e2e` container but use a separate database (`oxygen_test`). Each suite owns one `Event` row; cleanup is automatic via `ON DELETE CASCADE`.

## 13. Git Conventions

- Commit messages: short imperative first line (under 72 chars), optional body explaining "why".
- Work on feature branches. PR into `main`.
- Do not force-push to `main`.
- Do not commit generated files (`dist/`, `node_modules/`, `prisma/generated/`), test artifacts, or `.env` files.

## 14. Dependency Management

Dependency hygiene is developer- and agent-driven, not Dependabot-driven. Dependabot in this repo is configured to surface alerts in the GitHub Security tab only; it does not open update or security PRs. The day-to-day loop runs through `pnpm run audit:prod` (a thin client for npm's bulk advisory endpoint — see `scripts/audit-prod.mjs`). It enumerates the production tree by walking `pnpm-lock.yaml`, so it does not depend on an installed `node_modules` or a fully populated pnpm store.

### On every PR that touches deps

- Run `pnpm run audit:prod` locally before pushing (npm retired the legacy audit endpoint `pnpm audit` ≤10.x used; the script queries the bulk advisory endpoint directly). PRs must not introduce new high or critical advisories in the production tree. The same check runs in `.github/workflows/audit-pr.yml` and will fail the PR.
- If a transitive dep is vulnerable and upstream has no fix, pin via `pnpm.overrides` in the root `package.json`. The block currently covers `undici`, `minimatch`, `glob`, `flatted`, `serialize-javascript`, `effect`, `postcss`, `rollup`, `picomatch`, `defu`, and `vite`; add new entries with a one-line comment explaining why.
- Direct deps follow `^` ranges. Patch and minor bumps can land in any PR. Major bumps require a dedicated PR with the migration documented in `docs/`.
- `pnpm-workspace.yaml` sets `minimumReleaseAge: 10080`: pnpm does not resolve a version published less than 7 days ago. A security fix that can't wait goes in `minimumReleaseAgeExclude` with a comment.

### After every push

The §6 verification checklist's step 6 (`pnpm outdated -r --long`) reports major-version drift. Do not act on it inside the same PR — surface it to the user so they can plan a dedicated bump.

### Vulnerability backstop

- Weekly: `.github/workflows/audit-weekly.yml` runs Mondays at 06:00 UTC. If any production high/critical advisory is unresolved, it opens (or comments on) a single open issue labelled `security-audit`. No issue → no notification.
- Manual sweep: `pnpm run audit:prod` at any time tells you the current state in seconds.

### Repository settings (one-time, manual)

The following must be set by a repo admin in **Settings → Code security**, since the API endpoint requires admin scope:

- Dependabot alerts: **ON** (so the Security tab and the weekly workflow have data to read).
- Dependabot security updates: **OFF** (no auto-PRs).
- Dependabot version updates: **OFF** (no `dependabot.yml` is committed; do not add one).
- Grouped security updates: **OFF**.

If those settings drift back on, you'll start getting Dependabot PRs; fix the settings, don't fight the bot.

### ocad2geojson fork

`ocad2geojson` upstream (`perliedman/ocad2geojson`) still bundles a deprecated `xmldom@0.6.0` (one critical and several high CVEs) plus an old `uuid@3.4.0` and `protocol-buffers-schema` chain. Oxygen consumes a fork at [`open-orienteering/ocad2geojson@v2.2.2-oxygen.1`](https://github.com/open-orienteering/ocad2geojson/tree/v2.2.2-oxygen.1) that tracks upstream master (v2.1.23 merged Aug 2026), replaces `xmldom` with `@xmldom/xmldom`, bumps `uuid` and `vt-pbf`, inlines the previously-patched color-fallback fix, fixes a scrambled SVG render order caused by order-less debug nodes in the no-fill double-line branch (see `docs/bugfixes/archive/powerline-render-order.md`), and since `v2.2.2-oxygen.1` reads text framing (colour, width, box borders, shadow offsets) and parses line-text (type 6) and rectangle (type 7) symbols instead of skipping them (`docs/map-import.md` §3.3; `ocadToSvg` still draws neither). The fork's working branch is `fix/security-2026`; the A12 reader work sits on `feat/oxygen-symbol-types-framing` on top of it, tagged `v2.2.2-oxygen.1`; a local checkout lives at `../ocad2geojson` with `upstream` (perliedman) and `marcus-kempe` (previous fork, retired) remotes. Upstream PR for the security part: [perliedman/ocad2geojson#34](https://github.com/perliedman/ocad2geojson/pull/34). When upstream merges it, switch back to the npm release and drop the fork reference from `packages/api/package.json` and `packages/web/package.json`. The repo also carries a local patch on top of the tag, `patches/ocad2geojson@2.2.2-oxygen.1.patch`, applied through `patchedDependencies` in `pnpm-workspace.yaml`; drop both once the fork tags `v2.2.2-oxygen.2` with the change.

## 15. Common Pitfalls

1. **Time units in the kiosk pipeline**: SI hardware (and the WebSerial mock) speak **seconds since midnight**. The API contract is **absolute deciseconds**. `DeviceManager` multiplies by 10 before calling `cardReadout.storeReadout`. The API then converts to ZeroTime-relative deciseconds via `toRelative` before storage. Don't bypass either conversion.

2. **Time display**: All times in the database are **ZeroTime-relative deciseconds**. The API returns **absolute deciseconds**. Use `formatMeosTime()` for `HH:MM:SS` display, `formatRunningTime()` for `M:SS` or `H:MM:SS`.

3. **Start time priority**: Assigned (draw) start time takes priority over card start punch. The card start punch is only used when the runner has no assigned start time (punch-start events).

4. **Stale punch detection**: SI cards retain punches from previous races. Three-layer detection: client DOW check, server foreign-control check, server course matching. Do not bypass these checks.

5. **Public control IDs are codes, not seqs**: After the May 2026 refactor, `control.list` / `control.detail` / `control.update` / `control.delete` accept the **primary punch code** (e.g. `50`) as the public id, with a fallback to `seq` for legacy clients. Internally the router resolves via `getControlByCode`. When wiring new endpoints that take a control id, use the same helper so behaviour stays consistent.

6. **Prisma client singleton**: The Prisma client is exposed via `prisma()` in `packages/api/src/db.ts` and via `ctx.db` inside tRPC procedures. Do not create additional `PrismaClient` instances; doing so leaks connections and breaks transactional consistency.

7. **API `.js` import extensions**: The API package uses ESM with TypeScript. All relative imports in `packages/api/src/` must use `.js` extensions, even though the source files are `.ts`.

8. **Map bytes live in the content-addressed store**: an uploaded map file is a `map_sources` row and its import a `map_documents` row, both keyed by hash and never updated; `map_files` (an event) and `club_map_versions` (a club map) only pin hashes. Do not add a blob column to an event or club table, read bytes through `getBlob` (`map-store/blob-store.ts`, ranged), and make a file the event's map through the chunked upload + `course.applyUploadedMap` (`docs/map-storage.md` §3, §5). Every reader of map data reads the pinned document (§4.6), never the original file.

9. **Prisma `select` objects are not excess-property checked when held in a variable**: a `const X_SELECT = { … } as const` naming a column that a migration dropped still compiles and fails at runtime (`Unknown field … for select statement`). After dropping a column, grep the code for its Prisma field name instead of trusting `pnpm build` (E5 found one in `map-store/event-document.ts` this way).

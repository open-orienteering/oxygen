# Releases and container images

Oxygen publishes a public multi-architecture image to GitHub Container
Registry. Self-hosters, Cloud Run, Fargate, and Kubernetes all pull the
same tags. GitHub Actions never deploys to a club GCP project.

Image: `ghcr.io/open-orienteering/oxygen` (`linux/amd64`, `linux/arm64`).
It is the Dockerfile `cloud` target: API plus the built web app, listening
on port 8080 (`WEB_DIST_DIR=/app/web-dist`).

## Tags

| Tag | When it moves | Meaning |
| --- | ------------- | ------- |
| `sha-<40-char-commit>` | Never | Immutable build of that `main` commit; pushed before its smoke test, so it can exist for a commit whose smoke failed |
| `verified-sha-<40-char-commit>` | Never | The same image, tagged only after the publish run's smoke test (`scripts/demo.sh`: migrate, boot, `/ready`, showcase) passed. `release.yml` promotes only this |
| `edge` | After the smoke, if the commit is still the code tip of `main` | The newest `main` commit that passed the image smoke. Not moved when a later code commit has landed (`scripts/edge-guard.mjs`), so a burst of merges leaves it on the newest verified one |
| `vX.Y.Z` / `X.Y.Z` | Never | GitHub Release of that version |
| `stable` / `latest` | When a `vX.Y.Z` tag is pushed | Current release |

Ordinary pushes to `main` do **not** move `latest`.

Until the first GitHub Release exists, `stable` / `latest` are absent — use
`edge` or a `sha-…` tag. Prefer a pinned `vX.Y.Z` for anything that matters.

### The version

The git tag `vX.Y.Z` is the version of record. The release PR sets
`version` in the four `package.json` files (root, `packages/shared`,
`packages/api`, `packages/web`) with `pnpm release:version X.Y.Z`, and
`release.yml` refuses a tag whose commit carries another version
(`scripts/ghcr-ref.mjs check-release-version`). Between releases the
manifests keep the last release's version.

`release.yml` retags an image built before the tag existed, so the version
an image reports is decided when it is built, by `scripts/build-version.mjs`
(`publish.yml` checks out the full history with tags for it):

| The built commit | Version |
| --- | --- |
| The release commit: `package.json` ahead of the last release tag | `package.json` (`0.8.0`) |
| The tagged commit | the tag (`0.7.0`) |
| Past the tag | `git describe` without the `v` (`0.7.0-3-gabc1234`) |
| No git, or no reachable release tag (a shallow checkout) | `<package.json>-dev` (`0.7.0-dev`) |

`git describe` looks at release tags only (`vX.Y.Z`; `v0.8.0-rc.1` or
`vector-…` tags are ignored) and runs without `--dirty`: a
`deploy.sh --from-source` build of an uncommitted tree reports the version
of its commit, and only its `Image: source-…` part tells it apart.

"Ahead" is a numeric `X.Y.Z` comparison with the tag `git describe` names; a
`package.json` behind the tag (the history before v0.7.0 carried `0.1.0`)
follows `git describe`. Main commits merged after the release PR but before
its tag also report the bare `X.Y.Z`, so tag the release PR's merge commit
as soon as its publish is green.

The value travels as the Dockerfile's `BUILD_VERSION` build argument, which
is baked twice: as `OXYGEN_VERSION` in the API image, answered by
`/api/version` as `version`, and into the web bundle as its own fallback.
A build without the argument (local `docker build`, `docker compose
… --build`, `pnpm dev`) has `version: null` from the API and a bundle that
says `<package.json>-dev`.

### The footer

The event-selector footer shows one version and the build provenance:

```text
Oxygen v0.7.0 · Connected to PostgreSQL
Build: 2026-11-13 17:14 · Commit: 2dd412d
```

The version is the server's `/api/version` `version`, else the bundle's own
baked value. `Build:` is the bundle's build time and `Commit:` the
`OXYGEN_BUILD_ID` baked into the image. The image reference
(`OXYGEN_DEPLOY_REF`, recorded by `scripts/gcp/deploy.sh` or set on another
host) appears as `· Image: <ref>` between them only when it is not that
version's own tag (`vX.Y.Z` or `X.Y.Z`): `edge`, `stable`, `sha-…`,
`source-…`, or another release's tag:

```text
Oxygen v0.7.0-3-gabc1234 · Connected to PostgreSQL
Build: 2026-11-14 09:02 · Image: edge · Commit: abc1234
```

The version links to GitHub (`versionUrl` in `lib/app-update.ts`): a
release (`0.7.0`, `0.7.0-rc.1`) to its release page
`…/releases/tag/v0.7.0`, a build past a tag (`0.7.0-3-gabc1234`) to that
commit, and a local `-dev` build to nothing.

The Sync Status panel's build line follows the same `Image:` rule.

## Make the GHCR package public (one-time)

The first publish creates an org package that defaults to private. In GitHub:
**org → Packages → oxygen → Package settings → Change visibility → Public**.

Or:

```bash
gh api --method PUT \
  -H "Accept: application/vnd.github+json" \
  /orgs/open-orienteering/packages/container/oxygen/visibility \
  -f visibility=public
```

Public images need no pull secret on Cloud Run, Fargate, or Compose.

## GitHub Actions

- [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) — lint, build, unit,
  integration, and E2E on pull requests and `main`. Its `image` job builds the
  production image on every PR and boots it through `scripts/demo.sh` (migrate,
  start, `/ready`, showcase) on its own Compose project and port, and checks it
  does not run as root. On `main` each push has its own concurrency group, so
  a burst of merges does not cancel the previous commit's publish.
- [`.github/workflows/publish.yml`](../../.github/workflows/publish.yml) — after
  `main` CI succeeds, Buildx pushes `sha-<commit>` only, the smoke test boots
  it, and then `verified-sha-<commit>` is written and `edge` moved (if the commit
  is still the code tip of `main`). No GCP credentials.
- [`.github/workflows/release.yml`](../../.github/workflows/release.yml) — a git tag
  `vX.Y.Z` **retags** the existing SHA image (no rebuild) and opens a GitHub
  Release. It fails when the tag differs from the tagged commit's
  `package.json` versions, or when that commit has no `verified-sha-…` image
  (never published, or its smoke did not pass).

## Cut a release

1. The release PR (the release branch into `main`) sets the version:

   ```bash
   pnpm release:version 1.2.3
   ```

   It changes only the `"version"` line of the four `package.json` files.
   Commit that with the release runbook (`docs/releases/<name>.md`, listed in the table below).

2. Merge it. `main` CI publishes `sha-<commit>`, then `verified-sha-<commit>` and
   (while it is the tip) `edge` from the merge commit; that image reports `1.2.3` (its `package.json` is ahead of the
   last tag). A merge to `main` without the bump reports the last release
   past its tag (`1.2.2-5-gabc1234`), and `release.yml` refuses `v1.2.3` on it.

3. Tag the merge commit as soon as its publish is green:

   ```bash
   git checkout main
   git pull
   git tag v1.2.3
   git push origin v1.2.3
   ```

   `release.yml` checks the tag against the commit's `package.json`, retags
   the image `v1.2.3`, `1.2.3`, `stable` and `latest`, and opens the GitHub
   Release. On a mismatch nothing is retagged: fix the version in a PR and
   tag that commit instead.

4. Deploy the tag (`scripts/gcp/deploy.sh v1.2.3`); the footer then reads
   `Oxygen v1.2.3` with no `Image:` part.

A release runbook records, besides its migrations and checks, the version
it sets (`pnpm release:version`) and the tag it deploys.

## Self-host with Compose

```bash
# pin a version (recommended; replace v1.2.3 with the release you want):
OXYGEN_IMAGE=ghcr.io/open-orienteering/oxygen:v1.2.3 \
  docker compose -f docker-compose.release.yml up -d
# without OXYGEN_IMAGE the floating `stable` tag is used
```

The app is at http://localhost:8080. Compose applies Prisma migrations
before the app starts. An image already on the machine is reused
(`OXYGEN_PULL_POLICY` defaults to `missing`), so `up -d` works offline and
never changes the version by itself. To upgrade: change `OXYGEN_IMAGE` (or
stay on `stable`), `docker compose -f docker-compose.release.yml pull`, take
a pre-upgrade dump (`docker compose -f docker-compose.release.yml run --rm
--entrypoint pg_dump backup --schema=oxygen --format=custom
--file=/backups/pre-upgrade_$(date -u +%Y%m%d_%H%M%S).dump`, see
[backup-restore.md](../ops/backup-restore.md#before-an-upgrade)), then
`up -d` — the migrate service re-runs. `OXYGEN_PULL_POLICY=always` restores
pull-on-every-`up`.

Source-building files (`docker-compose.yml`, `docker-compose.host-db.yml`,
`docker-compose.venue.yml`) stay development / venue workflows.

## Other hosts (Fargate, Cloud Run, k8s)

Point the runtime at `ghcr.io/open-orienteering/oxygen:<tag>`. No registry
credential is required while the package is public. Roll back by redeploying
an older `vX.Y.Z` or `sha-…` tag.

Club Cloud Run uses the local script in [`docs/ops/deploy-gcp-cloud-run.md`](../ops/deploy-gcp-cloud-run.md),
not GitHub Actions.

## Release runbooks

Every release follows the shared steps in [runbook.md](runbook.md). Each vector-pipeline release also has its own note in this folder: what it carried, its migrations, its gates and the record of what happened on production. A new release's note holds only those deltas; the older notes below predate the shared runbook and repeat some of its steps.

| Runbook | Slices | Version |
| --- | --- | --- |
| [slice-a.md](slice-a.md) | A: import and storage | v0.2.0 |
| [slice-b.md](slice-b.md) | B: GL viewer behind the per-event switch | v0.3.0 |
| [slice-c.md](slice-c.md) | C: derived course layer and PDF | v0.4.0 |
| [slice-d.md](slice-d.md) | D: the new course editor behind its gate | v0.5.0 |
| [slice-e.md](slice-e.md) | E: full migration to the vector pipeline | v0.6.0, v0.6.1 |
| [slice-f.md](slice-f.md) | F: editor phase 2 | v0.7.0 |
| [slice-g.md](slice-g.md) | G and H: map corrections, GPS tracks, terrain | v0.8.0 |
| [slice-i.md](slice-i.md) | I and J: colour layers, course graphics | v0.9.0 |
| [v0.10.0.md](v0.10.0.md) | Course climb (PR #254) and the full-review fixes | v0.10.0 |
| [v0.10.1.md](v0.10.1.md) | Courses hidden until the day after the race (PR #283), sign-in loop and saved event list (PR #284) | v0.10.1 |
| [v0.11.0.md](v0.11.0.md) | Mapterhorn height data (PR #295), control names on setter maps (PR #297), map-exchange part sheets (PR #301), editor fixes | v0.11.0 |
| [v0.12.0.md](v0.12.0.md) | Every map has its own layout (slice K, PRs #299–#338, with the `layout-flatten` step), placed and collected controls in Field mode (PR #339), event date (PR #333) | v0.12.0 |
| [v0.13.0.md](v0.13.0.md) | Field mode GPS from the Oxygen Android app (PR #344), Field mode selection and setter-map fixes (PR #345), dependency patch (PR #343) | v0.13.0 |
| [v0.13.1.md](v0.13.1.md) | Field mode names the control at hand, My location survives screen-off, the Android app's GPS notification and stop rules (PR #348) | v0.13.1 |
| [v0.13.2.md](v0.13.2.md) | Field mode GPS fixes from the Android app review: re-pick restarts, reload takes up a running GPS only, stops when done, Back asks twice, marks survive server errors (PR #352) | v0.13.2 |
| [v0.14.0.md](v0.14.0.md) | Claude in Oxygen over MCP, with a second service for it, and restore points (PR #373), smaller print PDFs (PRs #356–#361), map fixes (PRs #364, #378), `event:restore --replace` (PR #355) | v0.14.0 |

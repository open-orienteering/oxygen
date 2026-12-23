# Sub-slice index

The work queue for the vector map pipeline, one row per unit a single
session implements end to end. Coordinator sessions read this file to
decide what is ready; implementer sessions update their own row (in the
slice's file under `slices/`, and here while it is open). The
normative content lives in the spec chapters (`docs/map-*.md`), each of
which ends in a "Pending in this chapter" section — this index only
orders that backlog and records who is on what.

Branch model: until 2026-11-21, `vector-map-pipeline` was the long-lived
integration branch; it was then merged into `main` and retired. Every
sub-slice is now a feature branch cut from `main` and a PR back into
`main`. Rows below that say "PR into `vector-map-pipeline`" are the record
of that time.

Finished rows live in one file per slice under [slices/](slices/) (moved there on 2026-11-21, unchanged except for statuses that were stale after the 2026-11-20 merges). Below, each slice keeps a summary, a link to its file, and only the rows that are still open. A row id cited as "SLICES.md F21" is found in the slice's file.

## Status values

| Status | Meaning |
|--------|---------|
| `ready` | Dependencies merged; may be started |
| `blocked: <ids>` | Waits for the listed rows to merge |
| `in progress: <session>` | A session owns it; nobody else touches its area |
| `review` | PR open against `main` |
| `done <date>` | Merged; decision-log row written |
| `manual` | Needs the user (corpus, staging, the club's instance) |
| `blocked: user (<what>)` | Parked: planned, not started until the user says so |

A row is `done` only when all of: spec section written or updated,
"Pending in this chapter" trimmed, tests per AGENTS.md §4 matrix, a
decision-log row in the slice's file under [decisions/](decisions/) (index in [README.md](README.md#decision-log)) naming deviations, PR merged.

Two rows whose **area** columns overlap are never in progress at the
same time. Verification steps that use fixed ports or shared databases
(`pnpm test:e2e*`, `playwright test`, integration tests, the Docker
rebuild) run through `scripts/with-verify-lock.sh`; a hook blocks bare
invocations.

## Slice A — import and storage (09 §4)

Import and storage: codec, OCAD and OMAP import, content-addressed storage, import jobs, backfill. Released in v0.2.0. Rows: [slices/slice-a.md](slices/slice-a.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| S4 | 36 MB upload + inline-start job on Cloud Run idle mode | manual |

## Slice B — GL viewer (09 §4)

The WebGL2 viewer behind the per-event switch. Released in v0.3.0. Rows: [slices/slice-b.md](slices/slice-b.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| B0 | Real-phone baseline (S1 residual): Pixel-class device, throttled 4G, `/dev/map-gl-doc?mode=envelope` on Sprint envelope and Club-2026 pilot; record first frame, frame GPU, resident GPU in `map-rendering.md` §5.2 | manual (user; a baseline for B2, not a blocker) |
| B-gate | 04 phone budgets met on Sprint and Crop-B on the B0 device; visual parity on the corpus against tiles for the sanctioned differences only (03 §6.9 rule; B9's tool); `webserial.spec.ts` post-readout map and `mobile-layout.spec.ts` green under `vector`; one real event run with `vector` on the organiser's instance before `map.pipeline.default` flips | manual — slice B released as `v0.3.0` (2026-10-23, decision log); the real-event run can be scheduled on the club's instance; S4 runs on this release |

## Slice C — derived course layer and PDF (09 §4)

The derived course layer and the PDF backend. Released in v0.4.0. Rows: [slices/slice-c.md](slices/slice-c.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| S2 | Print-shop preflight and OCAD-export confirmation (09 §7): one real course map from the vector path sent to the club's usual shop (`cmyk`; `cmyk` only — decision (2)), preflight without manual intervention, purple and brown side by side with the current workflow's output; the same map exported from OCAD by the user, rasters compared to settle the rows marked *provisional (S2)* in `map-rendering.md` §8 — §4.2 step 3 dash stretching, `endGapUm`, vertical-anchor metrics, default tab interval, OCAD box top, line-text arc length, frame extent — and `map-import.md` §3.3's provisional rows; amendments recorded as a report `S2-print-spike.md` and spec edits | manual (ready — `v0.4.0` is on the club's instance) |
| C-gate | Golden PDFs on the corpus with sanctioned differences only (C7); S2 preflight passed; `course-maps.spec.ts` green under `map-legacy` and `map-vector`; `qpdf --check` in CI; one club dry run (09 §8): one real event's maps printed from the vector path on the organiser's instance before `map.pipeline.default` flips | manual — slice C released as `v0.4.0` (2026-10-24, decision log); corpus golden PDFs (C7, C10), `course-maps.spec.ts` under both projects (C3) and `qpdf --check` in CI (C3) are done; S2 and the club dry run remain |

## Slice D — editor phase 1 (08 §8) and layout mode (09 §4)

The new course editor (phase 1) and Layout mode. Released in v0.5.0. Rows: [slices/slice-d.md](slices/slice-d.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| D-mobile | Real-phone Field mode: the B0 device at a real control site — GPS fix and accuracy on the map, bottom sheet in sunlight with gloves, long-press move of a control by a few metres, check-off; first frame and tap-target numbers into `course-editor.md` §10 (Playwright mocks the fix; only a phone in a forest proves the mode) | manual (user; after D9 merges); released in v0.5.0 (2026-11-05), `map.editor.vector` on in production |
| D-gate | `course-editor.spec.ts` green on desktop (`map-vector`) and on the `mobile` project (09 §4 D); a setter plans **one real event on the new editor end to end including print** on the club's instance (09 §8 club dry run) — courses placed with the armed tools, an OOB area, auto templates, class override, PDFs through C3's path; **rollback drill**: the event flipped to `legacy` shows the same courses in the old editor (`structure` ignored, `geometry` current — 09 §6 D); the per-event dump and restore carry `structure` and `course_objects` (07 §12 floor) | manual; released in v0.5.0 (2026-11-05), `map.editor.vector` on in production |

## Slice E — full migration: the flip and the retirement of the legacy pipeline (09 §4 E + F's retirement)

The flip to the vector pipeline and the retirement of the legacy one. Released in v0.6.0 and v0.6.1. Rows: [slices/slice-e.md](slices/slice-e.md).

No open rows.

## Slice P — polish after slice E (user feedback 2026-11-06) and the next slice

Polish after slice E from user feedback (2026-11-06 onwards). Released with slices E and F. Rows: [slices/slice-p.md](slices/slice-p.md).

No open rows.

## Slice F — course structure (08 §8 phase 2)

Course structure: legs, bends, corridors, variations, map exchange, Field mode work (editor phase 2). Released in v0.7.0. Rows: [slices/slice-f.md](slices/slice-f.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| F-gate | `course-editor.spec.ts` (with the F describes) and `field-mode.spec.ts` green on desktop and `mobile`; a setter plans **one real forked class** (a relay or a butterfly) on the editor on the club's instance, prints its variants and the all-variations page with `copies=runners`, its runners carry pre-set variants shown on the start list (F6b), one runner who ran another variant is MP on the kiosk and accepted at the desk with one click (F6c); a map-exchange course printed as two parts; the IOF export opened in Purple Pen or Condes without complaint; setter maps and description sheets printed for one event | manual; released in v0.7.0 (2026-11-13, PR #174, revision `oxygen-00054-26b`, `docs/releases/slice-f.md`) — the check runs on prod |

## Slice G — Map mode (08 §8 phase 3) and offline print (09 §4 G)

Map mode (map corrections, GPS tracks) and offline print. Released in v0.8.0. Rows: [slices/slice-g.md](slices/slice-g.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| G-gate | `map-mode.spec.ts`, `course-maps.spec.ts`, `map-vector-layer.spec.ts` and `map-gps-tracks.spec.ts` green; on the club's instance a real ski-O correction from GPX: at least two logged passes of one ski track imported, averaged, a break trimmed out, converted with an ISSkiOM track symbol on the club's ski-O base map, its ends snapped to the existing network, seen in the editor, on the kiosk and in the printed PDF, then promoted and re-matched with the track kept; an imported ISSkiOM-symbolled map's track symbols matched in the review; the corpus run (09 §8) with an empty patch byte-identical to before; on the club's instance: one real correction (a hidden object, a new path) drawn in the editor, on the kiosk and in the printed PDF, the toggle switched off and on (09 §6), then promoted and the club version re-matched with the correction kept; one event's maps exported on a laptop with the network off; one checked-out box prints with its uplink pulled; release notes naming the toggle and the rollback | manual |

## Slice H — terrain: height sources and 3D draping (research 10)

Terrain: contour graph, height field, DEM and 3D draping. Released in v0.8.0. Rows: [slices/slice-h.md](slices/slice-h.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| H14 | Mapterhorn as a third DEM provider (§7.0d, issue #288) | review |
| H-gate | `map-terrain.spec.ts` and `map-viewer-3d.spec.ts` green; the corpus run (09 §8) extended with the terrain report per map, diffed against the previous run; on the club's instance: the club's own map opened in 3D on a laptop and on a phone, recognised by a club member; one event's course and one logged GPS track seen on the terrain; frame time on the S1 phone within 04 §9's budget; release notes. The DEM track (H9–H11) gets its own check and release after (answer 10) | manual |

## Slice I — canonical colour layers (split 2026-11-17; user 2026-11-14)

Canonical IOF colour layers, deviations and their overrides, the compare view. Released in v0.9.0. Rows: [slices/slice-i.md](slices/slice-i.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| I-gate | `map-vector-layer.spec.ts` and `map-review.spec.ts` green; the colour-order harness at 0 unclassified on the ten maps; on the club's instance after the re-match: every club map's before / after picture looked at by the user; a course on a map whose table is badly ordered (Testkarta) — circles and legs over the areas, numbers on top; one map switched to its own order and back; one map printed; release notes naming the switch and the rollback | manual |

## Slice J — graphics: images and object transparency (split 2026-11-18; user 2026-11-18)

Graphics: images and object transparency. Released in v0.9.0. Rows: [slices/slice-j.md](slices/slice-j.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| J17 | **Graphics turned with the map's north lines** (user 2026-11-19: deferred — "I'd rather do a bigger slice at some point to be able to reorient the north lines correctly and then apply some central fix"). Today an image's rotation is in the paper frame. A later slice first makes the north lines correct (re-orienting them), then applies one central rule (images, texts, symbols) for north-relative rotation | deferred (user 2026-11-19) |
| J21 | **A filter region keeps clear of cut-out graphics (user 2026-12-05, Lusseloppet advent map).** `filter_region.props.exceptCutouts?: boolean` (absent = false). `courseLayer` subtracts the union of the drawn knockout footprints (`knockoutFootprints`: the graphic's traced outline, else the box; only images drawn in this course, attached ones where they are drawn) from every flagged region with the existing `polygon-clipping` dependency; a region the hatches split becomes several regions, one with holes stays one. So an overlay on Multiply over a whole-sheet inverted region ("show only tracks") shows the tracks everywhere except inside the hatches, and the hole follows a hatch when it moves. Clip and hide modes both. Inspector checkbox "Keep clear of cut-outs" on a filter region, en and sv. `PRINT_JOB_VERSION` 7 → 8. No renderer, GL or API change expected. Tests: unit (holes, overlapping hatches, a hatch across the region edge, an attached hatch not drawn, hide mode, unflagged region unchanged), integration (a stored flag round-trips), E2E (move a hatch, pixel probe), one golden on the synthetic knockout scene | review (branch `claude/project-thread-hlyrxh`) |
| J22 | **The same flag on a white-out: a veil with holes at the cut-outs (user 2026-12-05).** `whiteout.props.exceptCutouts?: boolean`: the white-out's polygon minus the drawn knockout footprints (as J21), so a translucent white-out over the whole sheet under a Multiply overlay gives the faint 32 % track look of the hand-made SVG while the hatches stay at full strength. Inspector checkbox on a white-out, en and sv. Tests: unit and one golden | review (branch `claude/project-thread-hlyrxh`) |
| J23 | **Fit an image to the sheet's map frame (user 2026-12-05).** An inspector action on a selected `image` course object: its box and rotation taken from the print window of the current sheet (paper size, margins, the frame's north-line tilt), so a whole-sheet overlay sits exactly in the frame and upright on the page. One write, one undo entry. Web editor only. en and sv. Tests: unit (the box from a window, tilted and not) and E2E | review (branch `claude/project-thread-hlyrxh`) |
| J-gate | The specs above green. On the club's instance: two or three door PNGs in the club library; one placed on a control, attached, copied onto every control of a course; a control moved, its door follows; frame opacity changed and Multiply tried; the sheet printed on the club printer — the middle shows the map at full strength, circles and numbers show, canvas and paper agree. A photo beside a control. A rotated, cropped logo on a template. An old event's `maps.pdf` byte-identical to before the slice. Release notes | manual |

## Slice K — Layout mode on the simpler model (split 2026-12-07; user 2026-12-07)

One list of maps as the only picker, one layout per map, templates as club page furniture that is copied in, page objects shared with *Drawn with*, event setter maps, no class layouts, event-wide overprint sizes. Research: [11-layout-model.md](11-layout-model.md). Rows, areas and order: [slices/slice-k.md](slices/slice-k.md). Questions Q1–Q20 are answered (11 §7) and the production survey is recorded (11 §5).

| Id | Sub-slice | Status |
|----|-----------|--------|
| K-gate | The user's check on the club's instance | done 2026-12-11 (the user's laptop trial; released in v0.12.0, flatten run on production) |
| K18 | Nothing reads the legacy columns (own release) | ready (production preflight 2026-12-11: `legacy: 0`, `to_convert: 0`) |
| K-drop | The drop release | blocked: K18 |

## Slice L — Field tasks: placed and collected controls (user 2026-12-11)

Field mode marks controls placed and collected, by a tap or by the GPS while placing or collecting. Built on slice K's feature branch (the user's pick). Rows: [slices/slice-l.md](slices/slice-l.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| L1–L5 | Marks table, task picker, outbox, GPS marks, Controls page | done (PR 339) |
| L-field | The forest test | manual |

## Slice M — Printable PDFs: file size and printer load (user 2026-12-12)

A `maps.pdf` a club printer can take: images capped by their resolution on paper (Draft 300 / High 600 / Original) and encoded by content, a filter-mask clip path written once instead of hundreds of times, an option that flattens pages with transparency, and the size shown before the export. Planned only; parked until the user says go (after the race on 2026-12-13). Evidence, direction and open questions: `course-print.md` Pending "Printable PDFs". Rows, areas and order: [slices/slice-m.md](slices/slice-m.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| M1 | A filter-mask region shared by consecutive masks is written once | done (PR 356) |
| M2a | Export quality and the resolution cap: the byte path | done (PR 357) |
| M2b | The quality stored per event | done (PR 358) |
| M3 | Encoding by content (JPEG for photographic images, no `/SMask` when opaque) | done (PR 359; the offline canvas copy, PR 360) |
| M4 | Flatten transparency | in review (branch `claude/project-thread-wlh1qi`) |
| M5 | The setting and the size on screen | blocked: M4 |
| M6 | An opaque backdrop drawn first in Normal | deferred (user 2026-12-12) |
| M-gate | The club printer prints a Lusseloppet-like sheet at High without stalling | manual |

## Slice Q — MCP built into Oxygen (user 2026-12-21)

Claude can do what the web app can, through an MCP server inside the API process that reads the tRPC router; every procedure written from Q1 on is covered from its first commit. Building the local stack's rows since 2026-12-23; prod access (Q6) waits for the user. Normative text: [docs/system/mcp.md](../../system/mcp.md). Rows, areas and order: [slices/slice-q.md](slices/slice-q.md).

| Id | Sub-slice | Status |
|----|-----------|--------|
| Q0 | Answers to section 15 recorded | in review |
| Q1 | The rule. `.meta<>()` in `trpc.ts`, registry, frozen list, surface sweep, snapshot, hidden set, AGENTS.md rule | in review |
| Q2 | Local, read-only endpoint. SDK dependencies (own commit), `/api/mcp`, context builder, four read tools, Origin check | in review |
| Q3 | Render. `oxygen_render` and its REST twin | in review |
| Q4a | Direct edits. `oxygen_write`, `baseVersion` rule, references in batches, `mcp_calls`, `course.restore`; course and control mutations | in review |
| Q4b | Confirmed edits. `oxygen_danger`, preview and code, race day; deleting a course or a control | in review |
| Q4c | Sheets and objects. The mutations of courseMap, courseObject, pageObject, graphics and layout | in review |
| Q5 | Live refresh. Watermarks, invalidation, the editor's outside-change handling for objects, sheets, page objects | in review |
| Q6a | Server profiles and the exposure test. `buildServer(profile)` out of `main()` | blocked: user (prod access waits for the user's word) |
| Q6b | Connections and scopes. Tables `mcp_grants`, `mcp_tokens`, `mcp_auth_codes` | blocked: user (prod access waits for the user's word) |
| Q6c | Authorization server endpoints. Server metadata | blocked: user (prod access waits for the user's word) |
| Q6d | Approval page and Connected apps. Client document fetch and trust list | blocked: user (prod access waits for the user's word) |
| Q6e | Security review. The threat list in the spec checked line by line against Q6a to Q6d | blocked: user (prod access waits for the user's word) |
| Q6f | The MCP-only service. `provision.sh` (service account, access to one secret) | blocked: user (prod access waits for the user's word) |
| Q6g | Prod check. The manual list of section 12 | manual |
| Q7 | Files. Upload slots, download links (`graphics.usage` came with Q4c) | in review |
| Q8a | Restore points: tables, make, list, preview, restore | in review |
| Q8b | Automatic restore points before an MCP client's edits | in review |
| Q8c | Restore points on the Event page, and the line in other tabs | in review |
| Q9 | Gaps. `course.clone` with sheets and objects | in review |
| Q10a | Backfill, people: runner, class, class presets, club, draw, lists | in review |
| Q10b | Backfill, race: card read-out, race, control units and series, tracks | in review |
| Q10c | Backfill, outside systems: Eventor, live results, online input, entry trends | in review |
| Q10d | Backfill, maps: map file, club map library, height data, tracks, templates, leg routes, field marks | in review |
| Q10e | Backfill, administration: rights, users, event lifecycle, lease; the list from before the rule goes | in review |
| Q11 | Venue box. MCP on `NODE_ROLE=venue` in `off` or `dev` mode, cloud-owned refusal | deferred |
| Q12 | Personal access tokens (optional). A token made in Settings for a client that cannot do OAuth | not planned: no such client is known; build it when one appears |
| Q-gate | The Lusseloppet tasks redone on a copy of the event, local then prod | manual |

## General — outside the map pipeline

| Id | Sub-slice | Spec home | Research | Depends on | Area (files a session may touch) | Status |
|----|-----------|-----------|----------|------------|----------------------------------|--------|
| V1 | **One version, aligned with the git tag** (user 2026-11-13; answer 7). Today the footer's `v0.1.0` is the root `package.json` (`vite.config.ts` → `__APP_VERSION__`, never bumped), `Image:` is `OXYGEN_DEPLOY_REF` (the Dockerfile's `BUILD_REF`, overridden by `deploy.sh` / the release compose file with the tag the operator chose) and `Commit:` is `OXYGEN_BUILD_ID`; `release.yml` retags an image built before the tag existed, so a tag cannot be baked in at build time. Scheme: the git tag is the version of record; the release PR sets `version` in the four `package.json` files (`pnpm release:version X.Y.Z`, a script) and `release.yml` fails when the tag differs from the tagged commit's `package.json`; `publish.yml` checks out with tags and passes `BUILD_VERSION`: the `package.json` version when it is ahead of the last tag (the release commit, built before its tag), else `git describe --tags --match 'v*'` (`v0.7.0-3-gabc1234`); the Dockerfile bakes it as `OXYGEN_VERSION`, `/api/version` answers it, and the web shows the server's value (its own baked value as fallback; a local build is `<package version>-dev`). Footer: `Oxygen v0.7.0 · Connected to PostgreSQL` / `Build: 2026-11-13 17:14 · Commit: 2dd412d`, with `· Image: <ref>` only when the deploy ref is not that version's tag (`edge`, `sha-…`, `source-…`). Tests: unit — the version rule (ahead of the tag, at the tag, past the tag, no git), `ghcr-ref.mjs` tag / package check, `formatDeployRef` hiding; E2E `competition.spec.ts` footer | `docs/releases/README.md` ("Tags", the footer block, "Cut a release"); `docs/ops/deploy-gcp-cloud-run.md`; the release runbook template | — | — | root and package `package.json` (version only), `scripts/` (version script, `ghcr-ref.mjs`), `Dockerfile`, `.github/workflows/{publish,release}.yml`, `scripts/gcp/{deploy.sh,cloudbuild.yaml}`, `docker-compose.release.yml`, `packages/api/src/index.ts`, `packages/web/{vite.config.ts,src/env.d.ts}`, `src/lib/app-update.ts`, `src/hooks/useBuildInfo.ts`, `src/components/BuildInfoLine.tsx`, `src/pages/CompetitionSelector.tsx`, locales, `playwright.config.ts`, `e2e/competition.spec.ts`; docs | done (#175) |

## Decision gates

G1 concurrent editing — **decided 2026-10-31** (README decision log;
normative text in `course-layer.md` "Decided by the user 2026-10-31", to
be written out as its §7 by D0). D0, D2, D4 and D11 are unblocked; slice
D stays parked until the user starts it.

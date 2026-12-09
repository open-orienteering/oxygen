v0.11.0 follows v0.10.1 and carries everything merged to `main` since then: **Mapterhorn as a third source of height data**, **control names on setter maps**, **map-exchange part sheets that print only their part**, filter and white-out options for cut-outs, course-editor fixes and the weekly dependency patch. **No migrations, no new required environment variables or secrets, no re-match.** Print job version 7 → 10, so devices prepare their offline print stores again. Full release note: [docs/releases/v0.11.0.md](https://github.com/open-orienteering/oxygen/blob/v0.11.0/docs/releases/v0.11.0.md).

> On the club instance Mapterhorn is **off** after this deploy, because Settings → Height data has a saved provider list (Lantmäteriet). Tick Mapterhorn there to turn it on; untick to turn it off again.

## What ships

### Mapterhorn as a third source of height data (PR #295, H14, issue #288)

- **Mapterhorn** publishes worldwide terrain tiles that merge open national
  height models. It needs no account. In Sweden its heights are
  Lantmäteriet's own 1 m model, re-tiled: the spike on five club maps gave
  the same anchoring result as the Lantmäteriet 2 m path, with heights
  within 1.4–5.5 cm and no datum offset, at about a third of the download.
- **Order**: Lantmäteriet (with an account), then Mapterhorn, then
  Copernicus GLO-30. Mapterhorn is read at zoom 15 (about 1.2 m a pixel in
  Sweden) onto the 2 m grid; a map with no zoom-15 tile falls through to
  GLO-30 as before.
- **On by default**, but only where nothing names providers: with nothing
  saved in Settings → Height data and `MAP_DEM_PROVIDERS` unset, Mapterhorn
  alone is on. A saved provider list in Settings, or `MAP_DEM_PROVIDERS`,
  wins and is not changed by the upgrade. `MAP_DEM_PROVIDERS=none` turns
  every provider off; `MAP_DEM_MAPTERHORN_URL` can point at a self-hosted
  copy.
- **Settings → Height data** gets a third switch, shows the tile host it
  reads, and explains the provider (en, sv).
- **Credit**: "© Mapterhorn and its data sources"; in Sweden "©
  Lantmäteriet, © Mapterhorn and its data sources" with CC BY 4.0.
- Maps that already have height data keep it. A map served by GLO-30 shows
  its Mapterhorn model as pending until that map's job runs; there is no
  bulk re-fetch.
- Fetching tiles tells the tile server roughly where the map is.

Details: `docs/map-terrain.md` §7.0d, §7.1, §7.2b; `docs/guide/maps.md`
"Height data".

### Course editor and printing

- **Control names on setter maps** (PR #297): a **Show names** checkbox on
  setter sheets in Layout mode labels every control "31 - K" (code, then
  name; a control without a name keeps its code). It shows in the preview,
  `maps.pdf` and the device print. Course sheets and the all-controls sheet
  are unchanged.
- **Map exchange part sheets print their own part** (PR #301). Before, every
  printed part sheet of a course with a map exchange (`maps.pdf`, the print
  job and the device print) drew the whole course, only centred on its part.
  Now part 1 shows start to the exchange and part 2 the exchange to the
  finish. **Behaviour change**: a course with an exchange that has only a
  part 1 sheet now prints part 1 only; the export menu flags the missing
  part and creates it. Bugfix note: `docs/bugfixes/part-sheet-whole-course.md`.
- **Filters and white-outs keep clear of cut-outs; fit an image to the map
  frame** (PR #293, J21–J23, made for the Lusseloppet advent map): a filter
  region or a white-out can have **Keep clear of cut-outs**, so it does not
  act inside knockout images (the hatches), and an image course object has
  **Fit to the map frame**.
- **No repeated control** (PR #290): the editor no longer lets a control
  follow itself on an ordered course or appear twice on a free-order course,
  and **Remove from ‹course›** removes one visit (the picked row), not every
  visit. A course that already has a repeat still takes other edits.
- **Course scope of several selected objects** (PR #291): with several course
  objects selected, the inspector shows the same Scope boxes (All courses,
  each course, each class) as for one object, ticked, dashed or empty.
- **Hidden other-course controls** (PR #292): with **Hide other controls**
  on, a hidden control is no longer a click target.

### Dependencies

Weekly minor/patch bumps (PR #289: tRPC 11.32, TanStack Query, Vite 8.4,
i18next, react-router and more), including **cross-spawn 7.1.2**, which
fixes three high/critical advisories (Windows-only) in a transitive
dependency of Prisma.

## What changes for the operator

**Migrations: none.** The last migration stays
`20261127140000_map_contour_interval` (from v0.10.0); `deploy.sh`'s migrate
job runs and applies nothing.

**Print job version 7 → 10** (PRs #293, #297, #301). Each step means an
older offline print store cannot print the new features right, so a
device's offline print store prepared on v0.10.x reads as "not stored" and
is prepared again the next time it goes offline-ready. Nothing to do on the
server. Before an event where devices print offline, open the event on each
device once while online.

**Importer and symbol library versions** unchanged (`ocad-20`, `omap-13`,
symbol library `2026.11.1`): no re-match, so the runbook's §4 is skipped.

**Environment**: no new required variables or secrets. New optional
variables: `MAP_DEM_MAPTERHORN_URL` (self-hosted tiles), and `mapterhorn`
is a new value in `MAP_DEM_PROVIDERS`. `deploy.sh` and
`env.sh.example` describe Mapterhorn; the script itself changes nothing it
sets.

**Turning Mapterhorn on for the club instance.** Production has no
`MAP_DEM_PROVIDERS` and takes its providers from Settings → Height data
(v0.10.0 record). So:

- If Settings has a saved provider list (the preflight's
  `map_dem_providers`), Mapterhorn stays **off** after the deploy until it
  is ticked in Settings → Height data. That is the switch: tick it, save;
  no redeploy, and unticking turns it off again.
- If nothing is saved, Mapterhorn turns **on by itself** with the deploy.

The cloud instance must reach `tiles.mapterhorn.com` over https (Cloud Run
has outbound internet by default).

**Venue box**: `docker-compose.venue.yml` now sets `MAP_DEM_OFFLINE=1`, so a
box fetches no height data (its maps' heights come with the event from the
cloud). Upgrade order as in the runbook: the cloud first, then the box.

**Preflight** (read-only), before the backup:

```bash
cd scripts/gcp && ./db-job.sh jobs/release-0-11-preflight.js --tag v0.10.1
```

`last_migration` must be `20261127140000_map_contour_interval` and
`unfinished_migrations` empty. `map_dem_keys` lists which Height data
settings are saved (values hidden), `map_dem_providers` the saved provider
list (empty: Mapterhorn turns on by itself). `upcoming_events` lists events
today or later: do not deploy on the day of one.

**Things users will notice.**

- Setter sheets have a **Show names** checkbox.
- A printed part sheet of a map exchange shows only its part.
- The course editor refuses an add or move that would repeat a control
  ("Not done: the control would come twice in a row, or twice in a
  free-order course").
- After the deploy, each open tab is offered the new bundle as usual.

## Rollback

**Whole release**: `./deploy.sh v0.10.1`. There is no migration, so no
restore is needed. What v0.10.1 does with what v0.11.0 wrote:

- A saved provider list that includes `mapterhorn`: v0.10.1 does not know
  the name and ignores it (with a warning in Settings); Lantmäteriet and
  GLO-30 work as before. Height models fetched from Mapterhorn stay in the
  database but v0.10.1 does not serve them (an unknown source), so a map
  that only Mapterhorn served shows its 3D view on GLO-30 or without height
  data again. Course climbs already computed and stored are kept.
- A setter sheet's **Show names** (`course_maps.overrides.controlNames`):
  ignored, the sheet prints codes alone.
- Filter regions and white-outs with **Keep clear of cut-outs**: v0.10.1's
  strict object schema does not know the flag and **skips the whole object**
  (it is neither drawn nor printed, and stays in the database for v0.11.0).
  Before a rollback, untick the flag on such objects if they must show.
  Only the Lusseloppet advent map is known to use it, and that event lives
  on the laptop stack, not on production.
- Part sheets print the whole course again.
- Offline print stores prepared on v0.11.0 (version 10) read as not stored
  on v0.10.1 and are prepared again.

**Per feature**: Mapterhorn is switched off in Settings → Height data (or
`MAP_DEM_PROVIDERS` without it, or `none`). The other changes have no
switch.


---

## What's Changed
* Weekly dependency patch 2026-12-05 by @ellmkay in https://github.com/open-orienteering/oxygen/pull/289
* Course editor: no repeated control; Remove from course takes one visit by @ellmkay in https://github.com/open-orienteering/oxygen/pull/290
* Course editor: choose the courses of several selected objects by @ellmkay in https://github.com/open-orienteering/oxygen/pull/291
* Course editor: hidden other-course controls are no click target by @ellmkay in https://github.com/open-orienteering/oxygen/pull/292
* Release note v0.10.1: production record by @ellmkay in https://github.com/open-orienteering/oxygen/pull/287
* J21–J23: filters and white-outs keep clear of cut-outs; fit an image to the map frame by @ellmkay in https://github.com/open-orienteering/oxygen/pull/293
* Show control names on setter maps ("31 - K") by @ellmkay in https://github.com/open-orienteering/oxygen/pull/297
* Add Mapterhorn as a third height-data provider, on by default (H14, #288) by @ellmkay in https://github.com/open-orienteering/oxygen/pull/295
* Slice K0: record the simpler layout model and split it into rows by @ellmkay in https://github.com/open-orienteering/oxygen/pull/298
* Print a map exchange's part sheet as its part, not the whole course by @ellmkay in https://github.com/open-orienteering/oxygen/pull/301
* Release 0.11.0 by @ellmkay in https://github.com/open-orienteering/oxygen/pull/314


**Full Changelog**: https://github.com/open-orienteering/oxygen/compare/v0.10.1...v0.11.0

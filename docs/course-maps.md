# Course maps

Oxygen turns an uploaded OCAD base map and a course into a fixed-scale
printable sheet. The browser editor and server renderer share the same
paper-millimetre document model so screen placement and final PDF output use
the same geometry.

## Terminology

- **Base map / baskarta** — the uploaded OCAD file in `map_files`.
- **Map template / kartmall** — reusable paper and layout settings in
  `map_templates`.
- **Course map / karta** — one printable sheet in `course_maps`. A course can
  own several maps (for example, two map-exchange parts).
- **Club map template** — a template payload in `club_map_templates` that can
  be copied into another event. The old club library: nothing writes it
  since K17a (its procedures are gone), its rows are read as page
  templates until they are converted, and the table goes at the drop
  (K-drop; which row stops reading it is the user's to pick and not
  answered, `course-layout.md` Pending "The old club templates' reading
  rule").
- **Club page template** — page furniture in `club_page_templates` (slice K,
  row K8a): a paper with objects and, optionally, the block's spot, the frame
  and the margin; no scale and no overprint sizes
  ([`course-layout.md`](course-layout.md) §9).

An all-controls sheet is a `course_maps` row with
`kind = 'all_controls'` and no course. A partial unique index allows one such
map per event. A setter map (F10, `course-layout.md` §8) is a row with
`kind = 'setter'`, `course_id` NULL (setter maps are the event's only
since K11; a row with a course is an old setter map of one course, frozen
as an old class row is, `course-layout.md` §8), and
its group in `props { setter, controlIds }`; migration
`20261108150000_course_maps_setter_kind` relaxed the two CHECK
constraints that held `kind` to `course` / `all_controls`.

## Coordinate spaces and scale

The renderer keeps three coordinate spaces distinct:

| Space | Unit | Axis |
|---|---|---|
| Base map and course geometry | OCAD paper millimetres | y up |
| OCAD SVG | 1/100 paper millimetres | transformed by `ocadToSvg` |
| Page and layout objects | print millimetres | y down |

For a base map at `baseMapScale` and output at `printScale`:

```text
scaleRatio = baseMapScale / printScale
windowWidthMapMm = frameWidthPageMm / scaleRatio
```

Thus a 1:15000 base map printed at 1:7500 enlarges by 2×. UI zoom is only
screen magnification and never changes `printScale`.

`packages/shared/src/course-maps/geometry.ts` owns this math. Layout
objects are page-anchored and stay fixed when the map window moves; what
moves with the terrain (white-outs, 709 areas, map text, logos on the map)
is a course object ([`course-layer.md`](course-layer.md) §8), clipped to
the map frame.

### Orientation

The print pipeline renders the pinned document in **paper space** — no
mercator warp — so the drawn meridian lines only lean by their *in-paper
tilt* (ISOM 601.x lines are often rotated inside the drawing to fit the
sheet; Nackareservatet: 3.3°). Print therefore sets
`MapWindow.rotationDeg = -meridianTiltDeg`, where the tilt is the
document import report's `north.meridian.medianTiltDeg`, read through
`getBaseMapInfo` (0 when the file has no meridian cluster;
`course-print.md` §10). Using `-north_offset` (the bearing from true
north to the meridian direction) here would over-rotate by the
paper-to-true-north bearing (see
`docs/bugfixes/course-map-print-orientation.md`). `mapToPage` /
`pageToMap` rotate about the map-frame centre when it is non-zero; the
PDF composer draws the rotated window under `T_map` (`course-print.md`
§4.2). Control-circle cut angles rotate with the map.

## Data model

`MapTemplate` stores:

- A3, A4, A5, or custom paper and portrait/landscape orientation
- print scale
- map frame, control-description placement, and appearance in `settings`
  (the appearance's sizes are a legacy value since K13: the overprint
  sizes are the event's, `events.overprint`, and no field writes a
  template's; `course-layout.md` §10)
- shared text, line, rectangle, path, image and white-out objects in
  `objects`, all **page-anchored** (`anchor: "page"`, the only value the
  schema takes since F12; the map-anchored ones moved into
  `course_objects` with scope `{ all }`, [`course-layer.md`](course-layer.md) §3.6)
- `auto_key` (`<paper>-<orientation>-<scale>`) and `is_extra`: the
  template's key and whether another template is that key's auto one
  ([`course-layout.md`](course-layout.md) §5)
- `version`, the concurrency token (`course-layout.md` §2)

`CourseMap` stores:

- course or all-controls kind
- optional template
- map-window centre
- per-map overrides and (page-anchored) objects; F12 moved a sheet's
  map-anchored objects into `course_objects` scoped to its course (a
  class sheet's to its class, an all-controls sheet's `{ all }`)
- ordering among several maps for one course
- `class_id`: set on an old class row (a class's own sheet from before
  K14: nothing makes one any more, and one that exists is read-only,
  `course-layout.md` §6 "Old class rows"), NULL on a course's own sheets; `section_index`
  (0 until map exchange) and `props`
- `version`, the concurrency token
- `layout` (JSONB, nullable; slice K, K4a): the map's **own layout**,
  below

**A map's own layout** (`course_maps.layout`; migration
`20261209120000_course_maps_layout`; `courseMapLayoutSchema` in
`course-maps/schema.ts`; research `11-layout-model.md` §4, §5). A row
with a layout is a **flat row**: it is read from `layout` alone, and its
template, `overrides` and `objects` are not read (the read rule,
[`course-print.md`](course-print.md) §5). A row without one
(`layout IS NULL`) is a **legacy row**, read as before. The layout is a
whole document, nothing inherited:

```text
{ paper, orientation, paperWidthMm?, paperHeightMm?,   // both sizes required when paper = "custom"
  printScale, printMarginMm,
  mapFrame { x, y, width, height },
  description { visible, x, y, cellSizeMm },
  objects: [ … ],                                      // the map's own page objects, page mm
  appearance? { purple, circleRadiusMm, lineWidthMm, numberHeightMm } }
```

- Keys are camelCase, unknown keys are stripped on parse, and there is
  no version tag.
- `appearance` is a legacy value: the symbol sizes of the template the
  row had when it was made flat, kept only when they are not the
  defaults (`legacyAppearanceOf`: any of the four fields differs, the
  purple included). Without it the sizes are `defaultMapAppearance`.
  Whether the map then draws these or the event's sizes is
  `course-layout.md` §10 "Which sizes a map draws" (K13: its own when
  circle, line or number differs from the default; another purple alone
  does not count). A
  client never sends it (`courseMapLayoutInputSchema`, the stored shape
  without the key); the server carries it from write to write, until
  `courseMap.useEventSizes` drops it (K7c, `course-layout.md` §10).
- Not in it: the window centre (`window_center`), the name, the part
  (`section_index`), and `props`. *Show names* of a flat setter map is
  `props.controlNames` (`setterSheetPropsSchema`), since a flat row has
  no `overrides` to keep it in; a legacy row keeps
  `overrides.controlNames`. The moved numbers of an all-controls or
  setter map are `props.labelOffsets` (K12, `labelOffsetsSchema`:
  control uuid to `{ dx, dy }` in map mm; `course-layout.md` §8 "Moved
  numbers"), whichever form the row has.
- The column takes SQL NULL or a JSON object: the constraint
  `course_maps_layout_check` (`layout IS NULL OR jsonb_typeof(layout) =
  'object'`) refuses a JSON `null`, an array and a scalar, so "no
  layout" has one spelling. The venue checkout's import writes a null
  as SQL NULL (`NULLABLE_JSON_SHEET_FIELDS` in `sync/lease.ts`).
- **The anchor rule**: a flat row keeps its `template_id`. The template
  is no longer read for the layout; it is what the legacy columns still
  belong to until they are dropped (K18, K-drop). `saveLayout`'s
  save refuses a row without a template, and no write changes a row's
  `template_id` (`courseMap.update` takes none since K17a, "API").
- The legacy columns of a flat row are frozen for the layout: the read
  rule does not read them, and `saveLayout`, `courseMap.update` and
  *Recalculate* do not write them. Until K7b two template procedures
  still touched them (one re-pointed `template_id`, a template's delete
  nulled it); both are gone since K17a
  (`course-layout.md` §5 "The template writes are gone"), so a flat row's anchor
  is lost only to an older image or a restore, and `layout.autoSheets`
  gives a course none of whose maps has one its anchors back
  (`course-layout.md` §6). (The web editor built its model from
  `sheet.overrides`, `sheet.objects` and the template until K7a; now it
  reads the resolved document alone, `course-layout.md` §2. A fourth
  path, `autoSheets` copying a flat course sheet's frozen columns into a
  class's sheets, went with class sheets in K14.) The API still answers
  the columns as stored.
- **What writes `layout`** (a row becomes flat): the web editor's every
  Layout save (K7a: the whole-layout form of `saveLayout`, so the first
  edit of a legacy row makes it flat, `course-layout.md` §2 "An older
  map"); `courseMap.addLayout` (K7a, on its source and for the row it
  creates); `layout.loadTemplate` (K8b); and `layout-flatten` (K16a; the
  club's old templates by the same command, K16b; `course-layout.md` §6
  "Carrying existing rows over", `docs/migrations/2026-layout-model.md`),
  which an operator runs once. **Every creator writes it too** (K7b):
  `courseMap.create`, `layout.autoSheets` (a course's first map, its
  parts, the all-controls map) and `layout.setterMaps` make a row with
  its own layout and an
  anchor, `overrides` `{}` and `objects` `[]`
  (`course-layout.md` §6 "A new map's layout"); `autoSheets` also
  stores the layout of an older part 1 when it adds a part, and of an
  older map that has no template; *Recalculate* stores an older
  all-controls or setter map's; and *Use the event's sizes* (K7c,
  `courseMap.useEventSizes`) stores an older map's layout without its
  template's sizes. No procedure makes a legacy row any
  more: one is a row from before K7b's release.
- **Off the cloud** (K4b) the column goes wherever the row goes, as it
  is: the venue checkout and the lease-time refresh carry it verbatim
  (a flat row arrives flat, a legacy row with SQL NULL), and the
  per-event dump has it. The graphics a layout's `objects` draw are
  counted with the row's other columns: a club graphic among them
  travels to the box, and a restore writes the event's renumbered
  graphic ids into `layout.objects` as into `objects`
  ([`map-storage.md`](map-storage.md) §7.2 "Layout rows" and "Graphics";
  [`ops/backup-restore.md`](ops/backup-restore.md) "Restoring an
  event"). A print loads what the resolved sheet draws, so for a flat
  row that is the layout's graphics only
  ([`course-print.md`](course-print.md) §8.5).
- The migration is additive (a nullable column and a check over it; no
  row is rewritten). An older image ignores the column, so an image
  rollback is safe; the column itself can be dropped only while no row is
  flat.

Tests (K4a): `packages/shared/src/__tests__/course-maps.test.ts` "a map's
own layout…" (the schema with and without sizes, custom paper, the input
form, a setter's props); `sheet-rows.test.ts` "the read rule…";
`packages/api/src/__tests__/integration/course-map-layout.test.ts` (the
column and its check; the reads; `saveLayout`'s whole-layout form;
`courseMap.update` on a flat row; Recalculate and the setter-map writers);
`integration/lease.test.ts` (the import with the column).

Tests (K7b): `packages/shared/src/__tests__/new-layout.test.ts` (the
most common layout's two votes and ties, what is taken, the turn, a
setter map's page); `integration/flat-creators.test.ts` (every creator
leaves a row with its own layout, an anchor and empty older columns;
parts; rows without a template; Recalculate on an older map;
`courseMap.create` with and without a template; a made map's print job without its
anchor's furniture; no existing map's print job changes, neither when
nothing is made nor when maps are); `integration/course-maps.test.ts` (a
map made on a template's page has its own layout and none of the
template's objects); `integration/retired-layout-api.test.ts` (K17a:
the template procedures are unknown and the old inputs refused, with
nothing written); `integration/layout-flatten.test.ts`
(a course made through `layout.autoSheets` after a run draws the lifted
furniture once).

Tests (K4b): `packages/api/src/__tests__/snapshot-graphics.test.ts`
(the images in `layout.objects`), `known-fields.test.ts` and
`map-refresh.test.ts` (the column kept, compared and written as SQL
NULL), `restore.test.ts` (the statement over `layout.objects`),
`course-map-graphics.test.ts` (a flat row's print graphics);
`integration/venue-print.test.ts` (a flat all-controls map and its club
graphic on the box, prints byte-equal), `integration/lease.test.ts` (an
exporter without the column; the refresh makes a sheet flat and legacy
again), `integration/backup-restore-roundtrip.test.ts` (a flat map lost
and restored) and `integration/course-map-layout.test.ts` (the print
job's graphics by the read rule).

**Club page templates** (`club_page_templates`, slice K row K8a; research
`11-layout-model.md` §4; [`course-layout.md`](course-layout.md) §9). The
club's library of page furniture. The table belongs to no event: it has
no `event_id`, no `seq` and no version token.

| Column | |
|---|---|
| `id` | uuid (`uuidv7()`), the template's id on the wire |
| `name` | text, unique as written, not blank (check) |
| `payload` | JSONB object (check): `pageTemplateSchema`, camelCase, without scale, overprint sizes or the block's visibility |
| `legacy_id` | the `club_map_templates.id` the row was converted from (K16b), unique, no foreign key; null for a row made in the library. The old row is then hidden from the list and removed with this one |
| `created_by` | `users.id`, set NULL when the user is deleted; NULL too for a row made with sign-in off |
| `created_at`, `updated_at` | `updated_at` by trigger |

The payload's images name club graphics (`graphics.event_id IS NULL`);
the API keeps it so, the database does not (a club graphic deleted
later leaves an image that draws nothing). The table is not in the
venue snapshot, the lease-time refresh or an event's backup. The old
`club_map_templates` rows are read as page templates by
`pageTemplateOfLegacy` until an operator's run converts them
(`layout-flatten`, K16b; [`course-layout.md`](course-layout.md) §9
"Converting the old templates"): each becomes a row here with
`legacy_id`, its event graphics copied into the club's.

Tests (K8a): `packages/shared/src/__tests__/page-template.test.ts`,
`packages/api/src/__tests__/integration/club-templates.test.ts`.

**Shared page objects** (`page_objects`, slice K row K5a; research
`11-layout-model.md` §4). A page object that several maps draw is a row
of its own, not a copy in each map. Two values say where it is drawn:

- `scope` is `{ courses: "all" | uuid[], allControls?: true, setter?:
  true }` (`pageObjectScopeSchemaOf`, strict, camelCase): every course
  (courses added later included) or a list of them, the all-controls
  map by its flag, every setter map of the event by its flag. It is the
  Course-mode scope ([`course-layer.md`](course-layer.md) §8.2) without
  classes. A flag is `true` or absent, never `false`; an empty course
  list without flags is a parked object, drawn nowhere. Course ids are
  uuids in the row and seqs on the wire.
- `paper` is the paper the object is on (the one it was placed on,
  until `pageObject.moveToPaper` moves it, K7c), as a key: size and
  orientation, a custom size in whole millimetres (`paperKeyOf`,
  `paperKeySchema`: `A4-portrait`, `custom210x297-portrait`). It is
  `templateAutoKey` without the scale. A map draws a shared object only
  when its own key is the same ("same paper only", the user's decision
  of 2026-12-07): a logo placed for A4 portrait is not on an A3 map.

| Column | |
|---|---|
| `id` | uuid (`uuidv7()`); the draw order's tie-break |
| `event_id` | the event, `ON DELETE CASCADE` |
| `seq` | per event, from `allocate_event_seq()`; what tRPC inputs and the wire name the row by |
| `object` | a layout object (`courseMapObjectSchema`), page millimetres |
| `scope` | above |
| `paper` | above |
| `z` | draw order among a map's shared objects, then `id` |
| `version` | the row's token, as a course object's ([`course-layer.md`](course-layer.md) §8.5) |
| `created_at`, `updated_at` | |

Migration `20261209130000_page_objects`; unique `(event_id, seq)`, an
index on `(event_id, z, id)`. Three checks keep what a reader relies on:
`object` and `scope` are JSON objects (a JSON `null`, an array and a
scalar are refused: `page_objects_object_check`,
`page_objects_scope_check`) and `paper` is not empty
(`page_objects_paper_check`). No foreign key to a course, a map or a
graphic: the scope and an image's `graphicId` are JSON, and a removed
course simply matches nothing. The table is additive: an older image
never reads it, so an image rollback is safe (it then prints without
the shared objects).

The table is in the per-event dump (`BACKUP_TABLES`, after
`course_maps`) and restores as a plain event-scoped section.

**Off the cloud** (K5b) the table goes where the sheets go
([`map-storage.md`](map-storage.md) §7.2). The venue checkout snapshot
carries the rows verbatim with their exact tokens, and the lease-time
refresh mirrors them by id in the transaction that writes the sheets,
so an object that a share or unshare moved is never on a box in both
tables or in neither. The reads hold the same: a print job
(`buildPrintJob`), `courseMap.list` and `courseMap.resolveSheet` take
the sheets and the shared objects in one repeatable-read snapshot
(`inOneSnapshot` in `api/page-objects.ts`, K6a), so a move that commits
while they read is seen whole or not yet, on the cloud and on a box. A
club graphic that only a shared image draws travels with the checkout and passes the blob gate; every row counts
for that, whatever its scope or paper. The box draws shared objects by
the same rule as the cloud and prints the cloud's bytes
([`course-print.md`](course-print.md) §8.7). Writes from a box go to
the cloud (API below). A restore writes the renumbered graphic ids
into `page_objects.object` ([`ops/backup-restore.md`](ops/backup-restore.md)).
A cloud that predates the table sends none: the
box then keeps the rows it has. A box that predates it ignores the
rows and prints without shared objects. Deleting a graphic a shared
image draws is not refused, as for any other image (the picker does not
check use, API `graphics` below): the object then points at a missing
graphic and print reports `IMAGE_MISSING`.

Tests (K5a): `packages/shared/src/__tests__/course-maps.test.ts` "shared
page objects: scope and paper key", `sheet-rows.test.ts` "shared page
objects: scope, paper, order", `resolve-sheet.test.ts` "shared page
objects on the sheet"; `packages/api/src/__tests__/backup.test.ts` (the
table's place in the dump);
`integration/page-objects.test.ts` (the table's defaults, checks, seq
and cascade; the print job and the editor's read; the router's list,
create, update and remove with tokens, rights and the venue refusal;
share and unshare; two writers on one row, a row that does not parse,
the courses a scope can name, the bound of `z`) and `integration/backup-restore-roundtrip.test.ts`
(a shared object lost and restored).

Tests (K5b): `packages/api/src/__tests__/snapshot-graphics.test.ts`,
`known-fields.test.ts`, `map-refresh.test.ts`, `restore.test.ts`,
`venueForwarder.test.ts` and
`packages/web/src/lib/__tests__/trpc-links.test.ts` (the prefix is
cloud-owned); `integration/venue-print.test.ts` (shared objects on the
box, prints byte-equal), `integration/lease.test.ts` (the checkout, the
blob gate, a share and an unshare through the refresh, the forwarded
writes), `integration/backup-restore-roundtrip.test.ts` (a shared
image's graphic renumbered) and `integration/page-objects.test.ts` (an
export racing a share).

Tests (K6a, the one-snapshot read): `integration/page-objects.test.ts`
(a print job racing a share and an unshare) and
`integration/page-objects-read.test.ts` (`courseMap.list` and
`courseMap.resolveSheet` the same).

Tests (K7c): `packages/shared/src/__tests__/sheet-rows.test.ts` "shared
page objects left on another paper"; `integration/page-objects.test.ts`
"moveToPaper and moveBack" and "moveToPaper waits for a writer on a
row…"; `integration/event-overprint.test.ts` "courseMap.useEventSizes";
`venueForwarder.test.ts` and `map-refresh.test.ts` (the three new paths).

`Class` carries the print override, retired in K14 (`course-layout.md`
§6: nothing writes it, and it is read only for a class printed on a
legacy course sheet): `print_scale` and `sheet_template_id`
(`ON DELETE SET NULL`). Layout data, not journaled.

Every layout object takes `opacity?` (0–1 inclusive, 0 allowed, absent =
1) and `blend?` (the literal `"multiply"`, absent = normal); text,
rectangle and image take `rotationDeg?` (degrees **clockwise as seen**,
finite within ±360, not normalised; 0 and absent alike); an image takes
`flipH?` / `flipV?` (J4; `objectOpacitySchema`, `objectBlendSchema`,
`objectRotationSchema` in `course-maps/schema.ts`) and `knockout?` (J15:
cut out the page images below it, course-layer.md §3.6 "Knockout
images"; absent = off). The stored box is
always the unrotated one: a rectangle and an image turn about its
centre, after the flips; a text about its anchor point (user 2026-11-18,
question 6). Lines and paths store no angle (an unknown key is stripped,
as for any layout key). Objects without the fields parse as before, so
no migration; an older build strips the fields on parse (decision log,
J4 rollback). How they are drawn: [`course-layer.md`](course-layer.md) §3.6.

Both event-scoped tables use UUIDv7 plus per-event `seq`. Deleting an event
cascades through all maps and templates. Deleting a course cascades through
its maps; deleting a template leaves maps in place with `template_id = NULL`
so the UI can report and repair the invalid assignment.

`graphics` stores uploaded SVG or PNG images (BIGSERIAL id, mime-checked
at upload; an SVG is rejected unless it is self-contained and inert, see
"SVG validation" below). An upload may be up to 16 MiB
and a stored row at most 8 MiB (J2): a PNG whose longer side is over
4096 px is resampled to 4096 by `sharp` (aspect and alpha kept, metadata
dropped); a PNG still over 8 MiB is resampled to 3072, then 2048 px, and
refused only beyond that (user 2026-11-18, question 12); a PNG that fits
is stored byte for byte; an SVG over 8 MiB is refused before it is parsed, and an SVG whose `<style>` holds an element is refused. An SVG whose
canvas is much larger than what it draws is stored **trimmed** to the
drawing (user 2026-11-19, "Trim new uploads"; `trimSvgUpload` in
`course-maps/svg-window.ts`, run in a print worker, `trimSvgInWorker`, so
resvg stays off the event loop): rendered by resvg at 2048 px on its longer
side, the pixels with any alpha bound the drawing, plus one probe pixel
each side; when that leaves more than 5 % of the canvas width or height
empty, the original root is wrapped in an outer `<svg>` whose `viewBox`
is those bounds (the original's own viewBox, styles and fonts keep their
meaning; the prolog, a DOCTYPE's entities included, stays in front). The
wrapped SVG is rendered once more and kept only if resvg reads it and it
still draws. Otherwise, or when it draws nothing or resvg cannot read it,
the SVG is stored byte for byte. Graphics stored before are not
changed. A PNG over 64
megapixels is refused before decoding. `width_px` / `height_px`
(nullable) hold the pixel size: a PNG's own, an SVG's (trimmed) viewBox scaled so
its longer side is 4096 px (question 14). Written at upload, copied by
`saveToClub`, computed by the venue's snapshot import; the migration
fills PNG rows from their IHDR and `graphics.list` fills any row still
NULL the first time it reads it — so that query writes, once per row: the
size, or 0 × 0 for bytes that cannot be sized (answered as no size), so
they are not read again (`course-maps/graphics.ts`
`prepareGraphicUpload`, `graphicPixelSize`). Upload preparation runs
under the print gate. `outline` (JSONB, nullable; migration
`20261119150000_graphics_outline`, J19) is the traced silhouette a
knockout cuts by (map-rendering.md §4.11): NULL until traced, `[]` for the
whole box, else rings in fractions of the graphic. It is traced lazily,
the first time a knockout image of the graphic is loaded
(`loadCourseObjects` → `withOutlines`; `graphicOutline` in
`course-maps/graphics.ts`: a PNG's alpha through `sharp`, an SVG
rasterised in a print worker under the print gate first, both at 512 px),
and stored; an upload, `saveToClub` or a snapshot import leaves it NULL,
so it is traced on first use. Only the event's own and club graphics are
read: a knockout naming another event's graphic cuts by its box. Bytes
that cannot be decoded (resvg or `sharp` refuse them) are stored as `[]`,
the box, and not read again (as the 0 × 0 size); a print worker timeout
or failure stores nothing and is tried again next load. The trace itself
runs on the API thread (tens of milliseconds at 512 px, once per
graphic). Storing it stamps `updated_at`
once (the trigger), so a thumbnail is refetched once. Deleting a graphic that sheets still place leaves
those image objects pointing at a missing graphic: the editor and print
report it as before J2 (`IMAGE_MISSING`; for an attached image that hides its control's circle or number the print fails instead, `course-print.md` §8.2 item 5, CRS-010); the picker does not check use (checking across events is a follow-up).

Tests (J2): `packages/api/src/__tests__/course-map-graphics-upload.test.ts`
(pixel size, the 4096 resample with alpha, the 3072/2048 fallbacks, the
2048 refusal, 64 MP and SVG over 8 MiB refused, an SVG trimmed to its
drawing (in a print worker; an Illustrator-style DOCTYPE's entities kept so the stored bytes render) and one that draws nothing kept, `thumbBox`);
`integration/graphics.test.ts` (upload sizes, the list's backfill and its
0 × 0 mark, the migration's IHDR SQL, `version` after a byte change,
`saveToClub`, `thumb.png` for PNG and SVG, the kiosk key on the three
routes, a club graphic, and not across events); `integration/venue-print.test.ts`
"a graphic over 4 MiB" (two `exportBlob` slices, imported with its size);
`packages/shared/src/__tests__/course-maps.test.ts` "layout objects:
opacity, blend, rotation, flip (J4)" (each field per kind, ranges, old
objects unchanged, validation by the rotated extent);
`packages/web/src/lib/__tests__/graphics-picker.test.ts`; E2E in
`course-layout.md`'s test table ("graphics: upload an SVG…"). `event_id NULL` marks a
club-library graphic shared across events; event rows cascade on event
delete. An `image` layout object references a graphic by id; print
embeds it in the page (PNG as is, SVG rasterised in the API at render
time — [`course-print.md`](course-print.md) §6.3).

Structured JSON is validated at every tRPC boundary with the Zod schemas in
`@oxygen/shared`.

## Rendering pipeline

`maps.pdf` composes every event's pages from its pinned map document
since E3, the flip (`course-print.md` §8; `history/map-pipeline-switch.md`,
history note). It reads the templates, course maps, courses, controls
and graphics:

```text
map_documents (pinned) + course_maps / map_templates rows
  -> sheetForMapRow → resolveSheet   (paper, frame, window, course structure, description rows)
  -> composePage: window objects ⊕ courseLayer() in one pass stream under T_map,
                  clipped to the frame; page objects and the description block
  -> writePage → PdfWriter (@cantoo/pdf-lib): DeviceCMYK, embedded subset fonts,
                  one document for every page
```

No SVG, no `rsvg-convert`, no raster of the map. See
[`course-print.md`](course-print.md) for the page model, the colour modes
and the differences from the legacy page that are intended
(`course-print.md` §8.4). A document whose colour stack is not aligned
is a 400 with the reason (`course-print.md` §8.1); a map without a pinned
document has no base map to print (400).

The legacy path (OCAD → SVG with the IOF colour-stack rewrite →
`rsvg-convert` → pdf-lib merge) was unreachable since E3 and went in
E4a; git history up to v0.5.0 has it.

Course symbols start from norm dimensions in output millimetres: 2.5 mm
control radius and 0.35 mm stroke by default. When a base map is enlarged
for printing, the overprint is enlarged by the same
`baseMapScale / printScale` factor. The IOF symbol
fragments formerly generated in the web package now live in
`packages/shared/src/course-maps/`, with web re-exports for compatibility.

The API production image needs no system tool or font to print: the
composer embeds the bundled Liberation files. `librsvg2-bin` and
`fonts-liberation` left the image in E4a. `qpdf` and `poppler-utils`
(which check and rasterise printed PDFs in the tests) are installed on
the CI runner only (`course-print.md` §9.4).

## API

Event-scoped tRPC routers:

- There is no `mapTemplate` router (K17a): its ten procedures (`list`,
  `create`, `update`, `duplicate`, `delete`, `applyToCourses`, and the
  old club library's `listClub`, `saveToClub`, `loadFromClub`,
  `deleteClub`) are unknown procedures to a caller
  (`course-layout.md` §5 "The template writes are gone"). The club's
  templates are `clubTemplate` and `layout.loadTemplate` /
  `saveAsTemplate` (`course-layout.md` §9).
- `courseMap.update { id, name?, windowCenter?, sortOrder?,
  baseVersion? }` writes a map's name, window centre and place in the
  list. The input is strict (K17a): `templateId`, `overrides`,
  `objects` or any other key is a `BAD_REQUEST` and nothing is written,
  on a map with its own layout and on an older map alike. A key that
  was only dropped would have answered OK and changed the version
  alone.
- `courseMap.create { name?, kind, courseId?, templateId?,
  windowCenter?, overrides?, objects? }` makes a map **with its own
  layout** (K7b; `course-layout.md` §6 "A new map's layout"): the
  template's page and sizes without its objects, or without a template
  the page a new map of the event gets, with the input's `overrides`
  and `objects` resolved onto it. The answer is the row: `layout` set,
  `overrides` `{}`, `objects` `[]`, `templateId` the template (else the
  auto template of the layout's key) as its anchor. Values that make no
  layout a row may store are `BAD_REQUEST`; a second all-controls map
  is `CONFLICT`. Its `templateId`, `overrides` and `objects` are the
  last inputs that name the older model; no screen sends them, the
  test fixtures do, and they go with K18.
- `layout` — `autoSheets { courseId?, allControls? }` (`allControls:
  true` also ensures the event's all-controls sheet; alone it runs only
  that part; the answer's `allControlsSheet` is its seq),
  `classOverrides { courseId }` (a course's classes, what is stored of
  their retired print overrides, their old class rows; the procedure
  that set one, `setClassOverride`, refused from K14 and is gone since
  K17a)
  (`course-layout.md` §5–§6); `setterMaps { groups }` and `adoptToSetters {}`
  (the event's only, strict inputs: a call naming `courseId` is
  `BAD_REQUEST`, K11),
  `moveToSetter { controlId, sheet }`, `assignToSetters { moves:
  [{ sheet, controls }] }` (K19a: any number of controls to any of the
  event's setter maps, or to none with `sheet: null`, in one write;
  strict), `recalculateSheet { sheet }`
  (F10, `course-layout.md` §6, §8; the last three refuse an old setter map
  of one course, as every `courseMap` write does)
- `courseMap` — list with validation (each row with its `class`, a
  setter sheet's `setter { index, controls }`, the
  template's key, `resolved` — document and window — and `validation`;
  the overlay itself is `resolveSheet`'s), get, create, update, delete,
  reorder, `saveLayout` (the map's whole layout and its window centre;
  it never writes a template; one input since K17a, "`saveLayout`"
  below);
  `resolveSheet` (a map, `{ seq, variantKey? }`, as the composer draws
  it: the read of the editor's Layout mode,
  `course-layout.md` §1, §6; the `{ classSeq }` form went with K14 and
  the form that previewed a template with K17a; the input is strict,
  so any other key is a `BAD_REQUEST`; its `sheet` also says
  `controlNames`, a setter map's Show names whichever form the row has,
  `labelOffsets`, the moved numbers of an all-controls or setter map by
  public control id (K12; `{}` on other kinds),
  and `under`, how many of the document's objects a legacy row takes
  from its template, 0 on a flat row);
  `addLayout { id, name?, baseVersion? }` (K7a: a second layout of a
  course, a new flat row with a copy of the source's layout under new
  object ids, the source made flat first when it is a legacy row;
  answers `{ seq, version, source: { id, version } }`;
  `course-layout.md` §6 "A second layout of a course");
  `useEventSizes { id, baseVersion? }` (K7c: stores the map's layout
  without its own overprint sizes, an older map's as its own layout;
  refused for a map that has none; answers `{ ok, version }`;
  `course-layout.md` §10 "Which sizes a map draws");
  `update`, `saveLayout`, `useEventSizes` and `reorder` refuse an old class row
  (`PRECONDITION_FAILED`, `course-layout.md` §6 "Old class rows"); `saveLayout`, `update`, `addLayout` and `useEventSizes` take an optional `baseVersion` (a stale
  one is `CONFLICT` with the row now; omitted, last writer wins) and
  answer the new `version`. `list`, `get`, `resolveSheet`'s `sheet` and
  the `current` row of a version conflict carry `layout` (the map's own
  layout, null on a legacy row). `resolveSheet` also answers
  `sharedObjects`, the shared page objects the map draws, and its `page`
  has them in draw order; `list` validates what each map draws, shared
  objects included, while `resolved.document` stays the map's own
  (K5a, `course-layout.md` §1)
- `graphics.usage { id }` — where an image is used: the event's maps, map objects
  and shared page objects, the club's templates (old ones not yet converted
  too), and how many other events (not
  which). An MCP client is shown it before it deletes an image
  ([`system/mcp.md`](system/mcp.md) §6.6); the picker does not ask.
- `graphics` — list (event + club, each with `widthPx` / `heightPx` and
  `version`, the bytes' version for content-keyed URLs),
  upload (base64, ≤ 16 MiB, prepared as in Data model), saveToClub,
  delete
- `pageObject` — the shared page objects (K5a; below)
- `layout.saveAsTemplate { map, name, replace?, own? }` and
  `layout.loadTemplate { template, target, mode, changePaper? }` (K8b) —
  a map's page saved as a club page template (`own`, K10b: its own
  objects only, what an edit session's *Save back* stores), and a
  template copied into one map, onto every course or onto named courses (K15b); a load gives each map it writes
  its own layout ([`course-layout.md`](course-layout.md) §9)
- `clubTemplate` — the club's page template library (K8a). Not
  event-scoped, listed here with the layout routers: `list`, `create`,
  `update`, `duplicate`, `remove`, for any signed-in user, with no
  event; cloud-owned, and a write a venue box forwards is refused by
  the cloud ([`course-layout.md`](course-layout.md) §9). `graphics`
  (K10a) answers `{ id, version }` of the club's graphics for the
  club's Map templates page and writes nothing

**`pageObject`** (K5a; "Shared page objects" in Data model;
`routers/pageObject.ts`). Reads need `courses.view`, writes
`courses.edit`; the writes are not lease-guarded (cloud-owned layout
data, as `courseObject`: forwarded from a venue box, below). An object on the wire is `SharedPageObject`:
`{ id, object, scope, paper, z, version }`, where `id` is the row's
`seq`, the scope's courses are course seqs and `version` is the row's
token as a decimal string.

| Procedure | Input | Does |
|---|---|---|
| `list` | | the event's shared objects in draw order (`z`, then the row id) |
| `create` | `{ map, object, scope, z? }` | a new row on the paper of the map `map` (its seq): the server takes the paper key from the map, a client does not send one (only `moveBack` does, K7c). Without `z` the object goes on top of the event's shared objects (highest `z` + 1) |
| `update` | `{ id, baseVersion?, object?, scope?, z? }` | replaces what is sent; it cannot change the paper (`moveToPaper` does, K7c) |
| `remove` | `{ id, baseVersion? }` | deletes the row; answers `{ id }` |
| `share` | `{ map, objectId, scope, mapBaseVersion? }` | moves the map's own object `objectId` into the table, on the map's paper and on top (highest `z` + 1); answers `{ object, map: { id, version } }` with the map's new token ([`course-layout.md`](course-layout.md) §3 "Share and unshare") |
| `moveToPaper` | `{ map, objects: [{ id, baseVersion? }] }` (1 to 500 distinct ids) | K7c: puts the named objects on the paper of the map `map`, when each is left on another paper for it ([`course-layout.md`](course-layout.md) §3 "Left on another paper": the map's scope names it, it is on another paper, no map of the event in its scope is on that paper). Only `paper` and the token of each row change; the map row is locked and read, not written. All or nothing. Answers `{ moved: [{ object, from }] }` in draw order, `from` the paper key each was on |
| `moveBack` | `{ objects: [{ id, baseVersion?, paper }] }` | K7c, the undo of `moveToPaper`: each row on the paper key given, one transaction, the same answer. The one input that carries a paper key |
| `unshare` | `{ id, baseVersion?, map, mapBaseVersion? }` | deletes the row and puts its body first among the own objects of the map `map`, which must draw it; answers `{ id, objectId, map: { id, version } }`, `objectId` being the body's id on the map (a new one when the map already used it) |

- `object` is a layout object (`courseMapObjectSchema`); anything else,
  an `anchor` other than `"page"` included, is `BAD_REQUEST`. A scope
  naming a course the event does not have is `BAD_REQUEST` naming it. A scope names the event's live root courses: a removed
  course (`course.delete` keeps the row) and a variant's own row (its
  page is its root's map) drop out of a stored scope on the wire and
  are unknown in an input (`loadPageScopeIds`).
- `create` and `share` on a map that never draws shared objects (a
  class's map, an old setter map of one course) and on a legacy map without
  a template are `PRECONDITION_FAILED`; an unknown map or object is
  `NOT_FOUND`.
- `create`, `share`, `unshare` and `moveToPaper` on a map whose stored
  values do not read are `PRECONDITION_FAILED` (it has no paper; K7c,
  they threw before).
- `moveToPaper` (K7c) on a map that never draws shared objects and on
  a legacy map without a template is `PRECONDITION_FAILED` too, as is a
  named object that is not left on another paper for the map (the
  message names the object and why: on the map's paper already, not
  drawn with the map, or the map that still draws it); an id named twice
  is `BAD_REQUEST` (also for `moveBack`, whose `paper` must be a paper
  key of at most 40 characters and which checks nothing else: it is the
  undo). A stale `baseVersion` of any named row is that row's `CONFLICT`
  and nothing is written. The map row is locked first, then the named
  rows in ascending seq by one statement, read under their locks. Both
  run in a transaction of up to 60 s and answer `TIMEOUT` past it.
- `share` of an object of a legacy row's template is
  `PRECONDITION_FAILED` (the object is the template's); an `objectId`
  the map does not have is `NOT_FOUND`. `unshare` onto a map that does
  not draw the object (out of its scope, another paper, a class's map)
  is `PRECONDITION_FAILED`.
- `share` and `unshare` write the map row too, in the same transaction:
  a stale `mapBaseVersion` is the sheet's `CONFLICT`
  (`kind: "sheet"`, `current` the map row as `saveLayout`'s conflict
  carries it), and the map's new token comes back in `map.version`.
  The map row is locked before the page object row.
- **Tokens**: every write mints a new `version`. `update`, `remove`
  and `unshare` with a stale `baseVersion` are `CONFLICT` with
  `VersionConflictData { kind: "pageObject", id, version, current,
  differing: null }`, `current` being the row now, and write nothing;
  without `baseVersion` the last writer wins, as for a course object
  ([`course-layer.md`](course-layer.md) §8.4).
- **Two writers**: `update`, `remove` and `unshare` lock the row and
  read it under the lock, with or without a `baseVersion`, so a write
  never acts on a body another writer has since replaced: an `unshare`
  that waited for an `update` takes back what that update saved. A row
  another writer deleted first is `NOT_FOUND`.
- A row whose `object`, `scope` or `paper` does not parse (written by a
  newer image) is skipped by `list` and by print, is `NOT_FOUND` for
  `update` and `unshare`, and is deleted by `remove` (its conflict's
  `current` is null).
- The default `z` stops at the bound an input may carry (±1 000 000):
  an object placed on top of one at the bound shares its `z` (the row
  id then orders them).
- **On a venue box** (K5b) with a cloud peer configured every write
  is forwarded to the cloud (`pageObject.` is a cloud-owned prefix,
  `shared/cloud-ownership.ts`) and does not run on the box (the router
  itself has no venue check: a venue-role node without a peer runs the
  write, as it runs every other layout write); with the cloud unreachable it is the
  typed 412 `CLOUD_UNREACHABLE` and nothing is written, and in a batch
  with a local mutation it is `MIXED_BATCH`
  ([`map-storage.md`](map-storage.md) §7.2 "Writes during a lease").
  After the cloud's 2xx the box mirrors both `page_objects` and the
  sheets before it replies, so a refetch reads the write and its
  tokens, of a share or unshare in both tables. `list` answers from the
  box's copy.

**`saveLayout`** (K4a; one input since K17a; "A map's own
layout" in Data model). `courseMap.saveLayout` takes the map's whole
layout:

| Input | Writes |
|---|---|
| `{ id, layout, windowCenter, controlNames?, labelOffsets?, baseVersion? }`: `layout` is `courseMapLayoutInputSchema` (the stored layout without `appearance`); `windowCenter` is a point or null (centred on the map's controls) | `layout` as given, `window_center` (SQL NULL for null), `version`; on a setter map also `props.controlNames` (set when true, dropped when false, kept when omitted; the first such save of a legacy row carries `overrides.controlNames` over); on an all-controls map and an event's setter map also `props.labelOffsets` (K12, `course-layout.md` §8 "Moved numbers": public control ids in, uuids stored; kept when omitted, replaced when given, the key dropped for `{}`; unknown ids left out; other maps ignore it). Never `template_id`, `overrides` or `objects`. A legacy row becomes flat by this write |

Until K17a a second form wrote a legacy row's `overrides` and `objects`
(`{ id, windowCenter, printScale, description, objects, … }`, the input
from before K4a). It is gone: an input without `layout` is a
`BAD_REQUEST` and nothing is written, so nothing writes those two
columns any more.

- The server stores the layout it is given. The first whole-layout save
  of a legacy row must therefore send the resolved document's objects,
  the template's included: what is not sent is no longer on the map.
  The web editor does (K7a): its snapshot is the read's `document`
  without the sizes. The integration proof
  (`course-map-layout.test.ts`, "Layout mode's first write of a legacy
  row, every shape") saves exactly that for every legacy shape and
  compares the print jobs.
- The web editor has sent this form only since K7a. A tab open from
  before that release gets the `BAD_REQUEST` and must be reloaded.
- The symbol sizes are the server's: a flat row keeps its
  `layout.appearance`; a legacy row made flat takes its template's when
  they are not the defaults.
- Refused, with nothing written: a stale `baseVersion` (`CONFLICT`, the
  version conflict with the row now); the whole layout on a row without a
  template (`PRECONDITION_FAILED`, the anchor rule); custom paper
  without both sizes, a map-anchored object, or no `layout` at all
  (`BAD_REQUEST`). When the layout
  does not validate the save is `BAD_REQUEST`, whatever else the input carries.
  The input is not strict (K17a left it as it was): a key it does not
  know beside a layout that validates, the old form's `printScale` or
  `objects` among them, is dropped and the layout is saved. No client
  sent both.
- `courseMap.update` writes `name`, `sortOrder` and `windowCenter` on
  either form of row and nothing else ("API" above). Until K17a it
  refused `templateId`, `overrides` and `objects` on a flat row with
  `CONFLICT` and wrote them on a legacy row; now the three are no
  input, so no write re-points an older map or takes its template away.
- Both read the row's form inside the transaction, after the row lock
  (`SELECT … FOR UPDATE`), so a row made flat by another writer in
  between is seen.
- Answer unchanged: `{ ok, version }` / the row.

REST:

```text
GET /api/maps/:nameId/maps.pdf
    ?maps=1,2
    ?courses=3,4         (the courses' own sheets; a root's per variant, a variant's on its root's — F8)
    ?classes=5,6         (per class: its course's sheets with the class in the header; its old class rows of that course first, K14)
    ?allControls=1
    ?setter=1            (every setter sheet, F10)
    ?variants=3:AB,BA    (those variants of one root, F8)
    ?allVariations=3     (the root's all-variations page, F8)
    &copies=runners[&spare=n]   (each page once per runner it is for, F8)
    &quality=draft|high|original   (M2: PNGs resampled to 300 / 600 dpi on paper, SVG at 300 / 600 dpi; default the event's stored quality, `course.setPrintQuality`, High until set, M2b)
    &flatten=0|1   (M4: 1 prints each page with transparency over a large image as one JPEG of the whole page, poppler on the server; per export, off by default; course-print.md §6.3 "Flatten transparency")

GET /api/maps/:nameId/print-job?<the maps.pdf query>   (the job maps.pdf composes, JSON; G15; version 2 carries the event's patch, G14; version 12 the quality and each resampled PNG's box, M2; version 13 encoding by content, M3; version 14 `flatten`, M4)
GET /api/maps/:nameId/graphics/:id
GET /api/maps/:nameId/graphics/:id/print.png[?w=&h=[&crop=]]   (the image a print embeds; SVG needs w, h, crop = its window; G15; a PNG with w, h smaller than stored is resampled to them, M2; a PNG with quality=draft|high answers its prepared JPEG or PNG and alpha=1 that JPEG's alpha, 204 when opaque, M3)
GET /api/maps/:nameId/graphics/:id/thumb.png[?v=]       (≤ 256 px on the longer side, never enlarged; immutable cache; J2)
GET /api/club/graphics/:id/thumb.png[?v=]              (a club graphic's thumbnail with no event, any signed-in user; K10a)
```

**SVG validation (CRS-003).** An SVG is validated by **parsing**, not by
pattern matching (`course-maps/svg-sanitize.ts`, `analyseSvg`), and what the
rasteriser reads is a re-serialisation of the validated tree, never the
uploaded bytes.

1. *Refused before parsing* (`The SVG must not contain …`): a `encoding=` in
   the XML declaration that is not UTF-8; C0 control characters other than tab,
   CR and LF; any processing instruction other than the XML declaration
   and XMP `<?xpacket …?>` packets (Illustrator; dropped by the parser); more than one DOCTYPE; and a
   DOCTYPE internal subset that holds anything but `<!ENTITY name "value">`
   general entities (no `%`, `SYSTEM`, `PUBLIC`, `ATTLIST`, `ELEMENT`,
   `NOTATION`, comments). The subset is read sequentially, so a `]>` inside a
   value hides nothing. A reference to a custom entity is refused everywhere
   except inside an `xmlns` / `xmlns:*` attribute value (Illustrator's `ns_*`
   entities); entity values never reach content, so duplicate declarations and
   non-ASCII names do not matter. An entity value may hold no `&`, `<` or `%`
   and at most 512 characters, and a namespace declaration at most 2,048
   characters before and after expansion, and expansion may add at most
   64 KiB to the whole document, so it cannot exhaust memory or time. In a
   URL attribute only ASCII whitespace is ignored; a leading no-break space,
   byte-order mark or other Unicode space makes it a relative URL and refuses it.
2. *Parsed*: `fast-xml-parser`'s `XMLValidator` first (ill-formed is refused),
   then `XMLParser` with `preserveOrder`, comments dropped, CDATA as text and
   entities not expanded. A bare `&` is refused; character references are
   range-checked.
3. *Walked*: an element whose local name (any prefix) is `script`,
   `foreignObject`, `iframe`, `object`, `embed`, `audio`, `video`, `link`,
   `meta`, `base`, `handler` or `listener`, or that is `xsl:` prefixed or in the
   XSLT namespace; any attribute named `on…` (any case, any prefix); an XHTML
   namespace declaration; `javascript:`, `vbscript:` or `data:text` in any
   attribute value (tabs, line breaks and control characters ignored, as a
   browser does); an `href`, `src`, `srcset`, `action`, `formaction`, `ping`,
   `poster` or `background` attribute (any prefix) whose value is neither
   `#fragment` nor a single `data:image/(png|jpeg|jpg|gif|webp)[;params];base64,…`; a `set`, `animate`,
   `animateTransform` or `animateMotion` whose `attributeName` (local part) is
   `href`, `src` or starts with `on`, or whose `to` / `from` / `values` / `by`
   holds a scheme or a path. CSS (every `style` element, any prefix, and every
   attribute value) is read after one pass that drops comments and decodes CSS
   escapes (`\75rl(` is `url(`; an escape cannot open or close a comment):
   `@import`, `image-set(`, `expression(`, `javascript:` and any `url(…)` that
   is not `#…`, a raster data image or an embedded font (found by a linear scan, so a long run of spaces after `url(` costs nothing) (`data:font/*`,
   `data:application/(x-)font-*`, `data:application/octet-stream`, any
   parameters, `;base64,`) are refused, as is an unterminated `url(`. Plain
   backslashes (`font-family:"Foo\ Bar"`) pass, and text content outside `style`
   is not checked (`<text>url(…)</text>` passes). Nesting over 256 deep is
   refused.
4. *Rendered*: the tree is serialised again (the declaration, DOCTYPE and comments
   are gone; xmlns entity values substituted; CDATA re-emitted as escaped text). `rasteriseSvgGraphic` (print, `print.png`,
   `thumb.png`, the outline trace), the window wrapper and `trimSvgUpload`
   take only that serialisation. A stored graphic that no longer validates
   (for example after the rules tightened) renders as a transparent box of the
   requested size and logs a warning.

The stored bytes stay as uploaded. Serving: the three graphic routes below
send `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline';
sandbox` and `X-Content-Type-Options: nosniff`, and the raw route sends an SVG
with `Content-Disposition: attachment; filename="graphic-<id>.svg"`; the web
client never renders a graphic as SVG (it shows `thumb.png` and `print.png`).
Tests: `course-map-graphics.test.ts` (every bypass payload, the exporters'
documents, a local-path image that must not render), `svg-window.test.ts`,
`integration/graphics.test.ts`.

The three graphic routes answer `courses.view`, and the event's kiosk key
(header `x-kiosk-key` or `?k=`; J2, user 2026-11-18 Q2: the kiosk and
viewer draw images; the key reads the event's own graphics and any club
graphic by id, answer 15). `thumb.png` resamples a PNG with `sharp`
(at most 64 MP decoded) and rasterises an SVG with resvg in a print
worker, both under the print gate. An id's bytes can be replaced (a
checkout's import replaces the row under the cloud's id; an id can be
reused after deletes), so the picker asks `thumb.png?v=<version>` from
`graphics.list` (`<sizeBytes>-<updated_at ms>`; the row's trigger stamps
`updated_at` on any write) and the answer is `Cache-Control: private,
max-age=31536000, immutable` per URL; the route ignores `v`.

`GET /api/club/graphics/:id/thumb.png` (K10a) is the same thumbnail of
a **club** graphic with no event named: any signed-in user
(`assertClubRestAccess`), no kiosk key, 404 for an event's graphic. The
club's Map templates page draws its cards with it and reads the
versions from `clubTemplate.graphics`
([`course-layout.md`](course-layout.md) §9 "The club's page"). The raw
bytes and `print.png` have no such route.

The other routes require `courses.view` (the kiosk key where stated). `print-job` has `maps.pdf`'s selection,
order, caps and 400s; a host composes it with `renderPrintJob`
(`@oxygen/shared/print`) to `maps.pdf`'s bytes (`course-print.md` §8.5). The web app's exports call `print-job` and compose
on the device whenever it can, falling back to `maps.pdf`
(`course-print.md` §8.6, G16); `maps.pdf` stays for API callers and
devices that cannot. The legacy layout editor's map preview,
`GET /api/maps/:nameId/window.png`, went in E4a and the editor itself
(`MapLayoutEditor`) in E4c (`course-print.md` §10). E-pages removed the
three API shapes that had no caller after it: `mapTemplate.previewLayout`
(`resolveSheet` read a template in its place until K17a), `courseMap.saveLayout`'s
`templateObjects` option, and `courseMap.list`'s per-row overlay fields
(`controls`, `legs`, `descriptionRows`, `descriptionHeader`,
`labelMode`). `maps.pdf` is composed from
the document in a worker thread, off the event loop (`course-print.md`
§8); a document whose colour stack is not aligned is a 400 with the
reason.
Combined PDF pages are ordered by course, map `sort_order`, then map
`seq`, then variant key; with `classes`, by the classes in the order asked. One of `maps`,
`courses`, `classes`, `setter`, `variants`, `allVariations` (400 otherwise); without a selection, every course's
own sheet and the all-controls sheet — a class's sheets print through
`classes` or `maps` only, a setter sheet through `setter` or `maps`
(`courses` prints `kind = 'course'` rows only; `course-layout.md` §7).

## Where sheets and templates are managed

Since E-pages (user 2026-11-05: templates stop being a separate idea for
the user; 2026-11-07: the coordinator's sketch) there is no Maps or Map
templates page. Their work lives in two places:

**The Courses page** carries the event-wide print overview, one row per
course (its own sheets; old class rows are left out,
`course-layout.md` §6):

1. **Layout** (`course-layout-<id>`, `data-layouts` the count; K7a) —
   the layouts of the course's maps as text, each different one on a
   line of its own (the parts of a map exchange on one paper are one
   line; a second layout on another paper is a second): paper,
   orientation and print scale (`A4 · Portrait · 1:10000`,
   `layoutLabel`), read from the map's resolved layout whatever form its
   row has; *No layout* without a map. It is text only: a map's layout
   is its own and is edited in Layout mode. Until K7a this column was a
   template picker (the event's templates, the club library, *New
   template…*) with the key's auto / extra badge.
2. **Print** status (`course-print-status-<id>`: *Ready*, the issue count,
   or *No map*) over the course's own sheets.
3. **Edit layout** (`edit-course-map-<seq>`) opens the course's first own
   sheet that has a template (`templateId` set, the rule of Layout's
   default and of the Maps list: a map whose template was deleted cannot
   be saved, whether it stores its layout or not) in Layout mode; a course without a map has no such link (its first map
   is made by an export or by Layout mode's *Create sheet*). **The
   course's PDF** (`export-course-<id>`)
   ensures its first sheet under `courses.edit` (`layout.autoSheets
   { courseId }`) and downloads `maps.pdf?courses=<id>`.
4. The export menu adds **All maps** (`autoSheets
   {}` first) and **All controls** (`autoSheets { allControls: true }`
   first) beside IOF XML and PPen; without `courses.edit` they export what
   exists. Search has the anchors `layout` (the layouts' text; `template`
   until K7a) and `status`. The bulk bar has no *Template* field since
   K7a.
5. **Load template…** (`courses-load-template`, K15a) in the toolbar
   opens a block in the page that loads a club template onto the maps
   of all courses, or of the courses ticked in the table (K15b; a
   switch in the block): the cards, what the load will write and leave
   out, Add or Replace, and one `layout.loadTemplate` behind a second
   click (`course-layout.md` §9 "On the Courses page"). It does, in
   the copy-in model, what the bulk *Template* field did until K7a (it
   is in the toolbar, not the bulk bar): the template's objects become
   one set shared by all courses, or by the ticked ones, and no map
   changes paper.

**Layout mode** (`course-layout.md` §2) holds the per-map actions:
rename, *Add a second layout*, delete, *Create sheet* for a
course without one, *Create the all-controls sheet* on *All controls*,
Export ▾ *This sheet*; and the map's own paper, orientation, scale and
margin (K7a). It has no template view and no club section. The club's
library is loaded from the **Template** section's gallery, onto the
shown map (K9a) or onto all courses, and the section saves the shown
map as a template (K9b; `course-layout.md` §9 "In Layout mode"). The
Courses page sends the all-courses load too (item 5 above).

**Old links.** `/:nameId/maps[?course=N]` redirects to
`/:nameId/courses[?course=N]`; `/:nameId/map-templates[?template=N]` to
Layout mode (`course-editor?mode=layout`, the `template` of an old link
left out since K7a; `retiredPageHref`).
Neither has a tab.

**Which editor opens.** Every *Edit layout* opens the course editor's
Layout mode (`/:nameId/course-editor?[course=<seq>&]mode=layout&sheet=<seq>`,
built by `layoutEditorHref` in the editor's own URL
form, `course-editor.md` §1 "URL"): the sheet drawn on the
GL canvas through the composer's page layer, every gesture one write and
one undo entry — [`course-layout.md`](course-layout.md). The legacy
`MapLayoutEditor` (an SVG paper canvas over a `window.png` raster of the
unwarped OCAD window) was unreachable from E3 and deleted in E4c, with the
shared SVG emitters it and the legacy PDF page drew with
(`objects-svg.ts`, `course-overlay-svg.ts`, `description-svg.ts`).

The Maps page's object-named validation messages went with it: the
Courses page shows the issue count, Layout mode's inspector the issues by
code (`template_missing`, `map_scale_missing`, `control_outside_frame`,
`description_outside_page`, `object_outside_page`).

The control-description block is the same sheet the course editor shows on
the map: `resolve-layout.ts` (`@oxygen/shared` `course-maps/`, G13) builds it with the shared `buildDescriptionSheet`
(three-row IOF header — event / classes / course · length · climb — start row,
control rows, special-instruction rows, finish row with the measured
last-control → finish distance) and `print/description.ts`
(`descriptionBlock`) draws it with the IOF rules ([`course-print.md`](course-print.md)
§6.2); Layout mode and print draw the identical block, and
`validateCourseMap` uses the same row/header count (`descriptionBlockSize`)
for the `description_outside_page` check. All-controls maps keep a single
title row over code-sorted control rows.

Rectangles and polygons share a **Fill**: none, solid colour, white-out,
white-out outside (an even-odd ring against the map frame, the ink saver),
or ISOM 709 out-of-bounds purple cross-hatch; out-of-bounds borders default
to the ISOM 709 bounding line (0.4 mm, `OUT_OF_BOUNDS_BORDER_MM`) in the
course purple. Lines, paths and rectangle borders may be dashed
(`dash: "dashed"`). How the course layer draws them is
[`course-layer.md`](course-layer.md) §3.6 (`shared/src/course/objects.ts`).

**Overprint sizes** (K13; [`course-layout.md`](course-layout.md) §10 is
the rule). The circle, the line and the number are drawn at the IOF size
for the print scale: the symbol library's dimension (ISOM 2017-2 at
1:15 000: Ø 5 mm circles, 0.35 mm lines, 4.0 mm numbers, symbol 704;
ISSprOM 2019-2 at 1:4 000: Ø 6 mm circles) enlarged with the map, as
both specifications ask. The document factor takes the library's
reference scale to the map's scale and the page transform `T_map`
enlarges the map layer, course included
([`course-print.md`](course-print.md) §4.1), to the print scale: an
ISOM map printed at 1:10 000 gets Ø 7.5 mm circles, at 1:7 500 Ø 10 mm
circles, 0.7 mm lines and 8 mm digits. The event's setting
(`events.overprint`, multipliers of these, default none) changes them
for every map of the event. A template's stored `appearance` (circle
radius, line width, number height in mm at the legacy defaults
2.5 / 0.35 / 4.0) is read as multipliers (stored ÷ default) and only
where an older template differs from the default; no field writes it.
The purple is fixed: `#a626ff` on screen, the sRGB equivalent of the
offset CMYK 35·85·0·0 / PMS Purple from ISOM Appendix 1, and the colour
stack's purple rows in print; a template's stored `purple` is not read
(Q9). Number
placement and its baseline rule are [`course-layer.md`](course-layer.md)
§3.5. History: the `20260916190000_isom_overprint_defaults` migration
bumped stored templates that still carried the old defaults (`#c026d3`,
3.5 mm) to the norm values, and a data migration snapped legacy 8 mm map
frames to the template's print margin (3 mm by default).

Until K17a templates could also be copied to and from the club's old
library (`club_map_templates`), a snapshot per template. Its four
procedures are gone; the club's page templates
([`course-layout.md`](course-layout.md) §9, K8a) list its rows beside
their own until they are converted (K16b), and as their own after.

## Validation

The shared validator reports:

- missing base-map scale
- controls outside every map frame for their course
- descriptions or page-anchored objects outside the paper — an object
  by its rotated extent (`courseMapObjectPageExtent`, J4: a rectangle or
  image's box turned about its centre, a text's estimated box about its
  anchor); `courseMapObjectPageBounds` stays the stored, unrotated box
  the editor hit-tests and resizes (`rotatedRectBounds` in `geometry.ts`)
- missing template (added by the API list resolver)

Course objects are not layout objects and are not checked: they follow
the terrain and are clipped to the map frame when printed, so moving the
window until they fall off-page is by design. The Courses page's Print
column shows a course's status (Ready / issue count / No map) over its own
sheets; Layout mode's inspector lists the shown sheet's or template's
issues.

## Base-map changes and club templates

Course objects are stored in OCAD paper millimetres — the same space as
`course_maps.window_center` and (scaled to metres) the event's controls. A
revision of the same map project keeps everything aligned. Replacing the
base map with a differently georeferenced file shifts them exactly as much
as every control and course; the course setter re-aligns as usual.

A club library template holds page-anchored layout only (logos, titles,
description position), so a load brings it in whole
(`layout.loadTemplate`, `course-layout.md` §9). Until F12 a template could carry map-anchored
objects, which referenced the source event's map coordinates: the import
stripped them and reported the count, and the F12 migration removed them
from every club payload ([`course-layer.md`](course-layer.md) §3.6).

For several maps on one course, a control is valid when at least one map
contains it.

## Forking contract

Forks are authored on a root course, and the concrete variants are
materialised as child course rows (`courses.parent_course_id` /
`variant_key`, `course-layer.md` §12, since F6) for MeOS/Eventor-compatible
timing. `course_maps.course_id` always references the root. Each map layout
is shared by all variants, while PDF export emits one page per variant with
its own course overlay and description block (F8). `{variant}` is reserved
as a text placeholder.

Since F8 a root's sheet prints once per variant and as the
all-variations page (`course-print.md` §4.6): `maps.pdf?courses=<variant
seq>` prints that key on its root's sheets and `layout.autoSheets` of a
variant is its root's, so no variant gets a sheet of its own. A sheet a
variant was given before F8 is left in place, printed only through
`maps=` (the unfiltered export skips it).

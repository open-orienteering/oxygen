# 11. Layout mode on the simpler model (slice K)

Status: **decided by the user 2026-12-07; split into rows by the K0 planner (Fable) the same day; reviewed by a separate spec reviewer (Fable) and amended; questions Q1–Q20 (§7) answered by the user 2026-12-08 (every recommendation); the production survey was run on 2026-12-08 (§5) and makes Q14 moot on the club's instance.** Rows: [slices/slice-k.md](slices/slice-k.md). Decision log: [decisions/slice-k.md](decisions/slice-k.md).

This chapter records why Layout mode, sheets and templates are being remodelled, what the user decided, what the code looks like today, the target data model, how existing events are carried over, and the questions the decisions do not answer. It supersedes 08 §4.4 (class print overrides) and 08 §4.6 (templates by key, setter maps of one course) where they differ; the deviations are listed in the decision log.

## 1. Why

The user (2026-12-07): "The UI is quite confusing wrt to templates, and when you enter to edit a template, and go back. And the same if I add setter sheets, there is no way to switch between sheets, or to understand what is really going on. […] I don't even understand it myself."

Verified in the running app on main `bfe8582`:

1. A setter or all-controls sheet opened from the panel stays on screen through the course picker, the All controls view and mode switches. `useLayoutMode`'s `resolvedTarget` (`packages/web/src/pages/editor/modes/LayoutMode.tsx`) lets an opened sheet give way only when `opened.kind === "course"`. The only way out is *Edit template*, then *Back*. A class sheet is `kind: "course"`, so it gives way on another course or All, but stays while the top bar is on its own course in Course view.
2. *Back to the course's sheet* lands on the default sheet, not where the user came from.
3. The template view looks the same as the sheet view.
4. Sheets and templates are created as side effects (a template per paper-orientation-scale key; a sheet per course, class override, part and setter group) and nothing lists them.
5. A setter sheet on screen draws the top-bar course, not what prints.
6. The inspector and the tool rail float over the page.

## 2. Decided (user, 2026-12-07)

1. **One picker, one thing on screen.** In Layout mode the user chooses among the courses, *All controls* and the setter maps in one docked list at the left. The list can be minimised completely (a *Maps* toggle in the top bar). The current map's name is always in the top bar; paper, orientation and scale are shown above the page on the canvas. Nothing else decides what is on screen.
2. **Each of them has one layout.** A layout is paper size, orientation, print scale, where the map sits, where the control description block sits, and the objects on the page. All of it belongs to the layout. Nothing is inherited and nothing is locked.
3. **A template is page furniture.** "A named collection of graphical objects that do not follow the map, but the paper. Such as header, frame, footer, graphics, text that says name/scale etc. So something that you'd as a user want to just drop into your current map when you're done with the map in question, and want to quickly get to a print-ready map. Should maybe include a default position for the control description sheet as well." A template is made for one paper size and orientation. It holds no print scale and knows no courses.
4. **Loading a template copies it in** (decision card: "Copy it in", not linked). *Load template* in the side panel shows the templates as rendered previews of the user's own course (the form of the preview is pushed back on in §8 and asked as Q15). Picking one sets the paper to the template's, places its objects and moves the description block. From then on they are the layout's own objects. One action loads a template onto every course.
5. **Templates live in the club library only.** No event templates. Creating and editing templates has its own entry point (a *Map templates* page under the club): "the normal user course editor should not be complicated by it". Any layout can be saved as a template.
6. **Sharing page objects between maps, instead of event templates.** "Maybe rather just mark the individual objects and select which courses they should apply to, like in course mode." A page object gets the *Drawn with* control that course objects have in Course mode (this map, all courses, chosen courses). Editing a shared object on any of its maps changes it on all. Loading a template on all courses places one shared set, not a copy per course. Text placeholders fill in per map.
7. **Same paper only.** A shared page object is drawn only on the marked maps whose paper size and orientation match the one it was placed on. The panel says which maps those are ("Drawn on 5 of 6 courses, B uses A3").
8. **All controls and setter maps are maps of their own.** Entries in the picker that can be opened and adjusted like a course's layout, "like moving control numbers around if needed (which isn't possible today)".
9. **Setter maps exist for the whole event only.** Not per course, not per class.
10. **No per-class layouts.** "Different scales for different classes, yes, but likely not something required for the same course. This is something we can skip to simplify." Class print scale, class template and class sheets go away; every class on a course prints the same map (what is left of printing for one class is Q4; what old rows do is §5).
11. **A second layout of a course is kept small.** Rare (A4 and A3 of one course). One action in the Paper section adds it; it shows indented under the course in the picker, as map-exchange parts do.
12. **Overprint sizes are event-wide and follow IOF by default**, with the override tucked away. See §3 item 3: the sizes already follow the scale today; what moves is the multiplier. The exact dimensions per map specification are checked against the IOF documents themselves in K13, not against secondary sources.

The user approved a three-screen sketch ("The design mockups look good"): a course in Layout mode (top bar with *Maps* toggle and course name; docked list; docked tool rail; the page; docked right panel with Paper, Template, Control description, the selection's properties with *Drawn with*, and an *On this page* list), the *Load template* gallery in the right panel, and the template library as its own page under the club.

His standing editor preferences apply: nothing floats over the map or page, little inline text, controls in the side panel, direct manipulation, nothing hidden in popovers, settings at the level they apply to.

## 3. What the code says (K0 planner, read 2026-12-07 on main `0509ffe`)

1. **The template and sheet merge is one function.** `resolveMapLayout` (`packages/shared/src/course-maps/resolve-layout.ts`) builds a `CourseMapDocument` (`courseMapSchema`): frame and scale are `override ?? template`, the description is a spread, objects are `[...templateObjects, ...sheetObjects]`. That document is the decided "layout". The server's `resolveSheet`, `maps.pdf`, the print job and offline print all go through it (`sheet-rows.ts`, `resolve-sheet.ts`). The editor merges once more on the client for its working copy (`packages/web/src/pages/editor/layout/model.ts`), which K7 replaces with the flat layout.
2. **The print job carries resolved sheets** (`packages/shared/src/print/print-job.ts`). For one image, the same graphic bytes and `deterministic` output, equal job JSON before and after a data change means equal PDF bytes: a cheap and exact identity test for the flatten job. It does not compare across releases (K12 bumps the job version); there the gate compares PDFs.
3. **Overprint sizes already follow the scale.** The 7xx symbols draw at the library's size and are enlarged by map scale / print scale (`course-layer.md` "Sizes", §3.1). A template's `appearance` is only a multiplier on that (`appearanceFromTemplate`, `packages/shared/src/course/types.ts`). `appearance.purple` is not read by print at all (`course-layer.md` Pending "Custom purple"); its only use is the seeded stroke of a new out-of-bounds page object in Layout mode, which print ignores. `course-maps.md`'s appearance paragraphs agree with this in substance; K13 aligns their wording with `course-layer.md` "Sizes".
4. **All-controls and setter sheets have no number offsets.** `courseInputOfLayout` returns `structure: null` for them, and `derive.ts` reads offsets only from a single structure.
5. **Club template procedures are event-scoped** (`coursesEditProcedure` in `routers/mapTemplate.ts`), and `saveToClub` copies `graphicId`s unchanged, so a template holding an event graphic breaks in another event.
6. **Layout rows are mirrored and restored by name**: `sync/mapRefresh.ts` (`knownFields`), `sync/lease.ts`, `restore.ts`, `cloud-ownership.ts`, `venueForwarder.ts`; graphic references inside objects are collected by `sync/snapshotGraphics.ts` and remapped by `restore.ts`, both of which assume a top-level `objects` array. The backup itself is `SELECT *` and needs no change for a column, but a new table needs an entry in `BACKUP_TABLES` (`backup.ts`; the round-trip test fails without it). A new column or table must be added in each of the others.
7. **The client before K7 opens only sheets that have a template** (`web/lib/editor/frame-fit.ts`, `LayoutMode.tsx`, `useCourseMapsOverview.tsx`, `routers/courseMap.ts`), and the previous image throws on a row without one (`sheet-rows.ts`), which fails the whole "All courses" export. Hence the anchor rule in §4.

## 4. Target data model

**A layout is a `course_maps` row with one new nullable column `layout JSONB`.** It holds a `CourseMapDocument` less `appearance`: `paper`, `orientation`, `paperWidthMm?`, `paperHeightMm?`, `printScale`, `printMarginMm`, `mapFrame`, `description { visible, x, y, cellSizeMm }`, `objects[]` (the map's own page objects), plus an optional legacy `appearance` (§5).

- Reused unchanged: `window_center`, `kind`, `course_id`, `section_index`, `sort_order`, `props`, `version`, `seq`, `name`.
- Legacy, frozen at deploy and dropped in K-drop: `template_id`, `overrides`, `objects`, `class_id`. `overrides.controlNames` moves to `props.controlNames`.
- **One read rule**, in `sheetInputForMapRow`: `row.layout` when present, otherwise today's merge through the template row, code unchanged. A row with `layout` is *flat*, one without is *legacy*.
- **Writers follow the row's form.** Every server writer of a sheet writes the legacy columns on a legacy row and `layout` on a flat row. §5 "Interim rules" lists every writer and the ways a row becomes flat.
- **The anchor rule: until K18 every row keeps a valid `template_id`**, flat rows included, and rows are created with one (the keyed template lookup stays until K18 for this only; K18's rollback target reads `layout`, so no anchor is needed after it). The previous image and the pre-K7 client therefore open and print every row, at the values its template and legacy columns hold.
- A JSON column, not discrete columns, and a new column, not a rewrite of `objects` / `overrides` in place: the previous image ignores `layout` and still prints the legacy columns and the anchor template, so an image rollback works (AGENTS.md §7). What it prints for a row edited after the deploy is the row as it was before it went flat (§5 risk 2).

**Shared page objects: a new table `page_objects`**, modelled on `course_objects`: `id`, `event_id` (cascade), a per-event `seq` from `allocate_event_seq()` (tRPC inputs use `seq`, AGENTS.md §7), `object JSONB` (a `CourseMapObject`, page mm), `scope JSONB`, `paper TEXT`, `z INT`, `version BIGINT`, timestamps.

- `scope` is `{ courses: "all" | uuid[], allControls?: true, setter?: true }`: the Course-mode shape without classes. `courses: "all"` includes courses added later; All controls and the setter maps are separate flags in both forms, so "all courses only" (Q6) is expressible. `setter` covers every setter map of the event.
- Frozen legacy class rows and setter rows of one course (§5) never draw shared objects; they keep copies.
- `paper` is the key the object was placed on: `templateAutoKey` without the scale (`A4-portrait`, `custom210x297-portrait`).
- A map draws the `page_objects` in scope whose `paper` equals its own key, ordered by `z` then `id`, **below** its own objects. That is the order template objects have today, which makes the conversion exact.
- "This map" means the object lives in `layout.objects`. Changing *Drawn with* moves it between the JSON and the table in one transaction, bumping both tokens.
- Alternative considered: every page object as a row. It gives free ordering between shared and own objects and one write path, but rewrites Layout mode's whole-snapshot write model (J8, J9, J12) and forces a data migration of every sheet. Not recommended (Q11).

**Second layout and parts** are what exists: more `course_maps` rows with the same `course_id`. A part has `section_index > 0`; a second layout has the same `section_index` and a later `sort_order`. No schema change.

**All controls and setter maps** stay rows (`kind`, `props { setter, controlIds }`). New: `props.labelOffsets: { [controls.id]: { dx, dy } }` in map mm (the unit of `course_controls.label_dx`), passed as `viewOptions.labelOffsets`, which `derive.ts` reads when there is no single structure. Print job version 9 → 10. Setter rows have `course_id NULL` only; `layout.setterMaps` loses `courseId`.

**Club template: a new table `club_page_templates`**, payload `{ paper, paperWidthMm?, paperHeightMm?, orientation, objects[], description?: { x, y, cellSizeMm? }, mapFrame?, printMarginMm? }` (the last two per Q1). No scale, no appearance. A new table, not a second payload version in `club_map_templates`: the still-live `mapTemplate.loadFromClub` and the previous image would throw on a new-shape row. The old table is left untouched, its rows are shown in the gallery through a normaliser, and it goes in K-drop. Image objects reference club graphics (`graphics.event_id NULL`); *Save as template* promotes event graphics and rewrites the ids. Procedures are a `clubTemplate` router on `authedProcedure`, as `clubMap` is (any signed-in user, as for club maps), cloud-owned: a venue box has no club library (`map-storage.md`), so its `clubTemplate.*` writes are forwarded to the cloud as `graphics.saveToClub` is, and `layout.loadTemplate` on a box reads the library through the cloud or reports that it is offline.

**JSON keys are camelCase** inside `layout`, `scope`, `props` and the template payload, against AGENTS.md §7's snake_case for columns: they are the existing `courseMapSchema` shapes (`shared/course-maps/schema.ts`), which are camelCase today. Recorded in the decision log.

**Event-wide overprint: `events.overprint JSONB DEFAULT '{}'`**, `{ circle?, line?, number? }` multipliers; absent is 1, the IOF size by scale. `resolveSheet` and `layoutRequestOf` use `layout.appearance` (legacy, if present), else the event's.

**Goes in K18** (the release before the drop): every read of the legacy columns and the keyed template code (`syncTemplateKey`, `ensureAutoTemplate`, `pickAutoTemplate`), `rowForClass`'s template branch. **Goes in K-drop:** `map_templates`; `course_maps.template_id`, `overrides`, `objects`, `class_id`; `classes.print_scale`, `sheet_template_id`; `club_map_templates`.

## 5. Carrying over what exists

**Principle: read through, write flat, flatten by a job, drop last.** Deploying a K release rewrites no layout data by itself. A legacy row keeps resolving through its template. The K7 client writes `layout` on the first edit of a row; the flatten job (K16) converts the rest and is run right after the K7 release, so that shared furniture is lifted before anyone edits (see "The lift").

### Interim rules

Every procedure that writes a sheet, a template or a class override, what it does to each form of row, and the row that changes or retires it. Before K7a nothing writes `layout`, so every row is legacy and everything behaves as today. "K7a" is K7, or its first half if K7 is split: the release that carries the first flat write carries every change marked K7a.

| Writer today | On a legacy row | On a flat row | Changed or retired by |
|---|---|---|---|
| `courseMap.saveLayout`, old input (overrides, objects) | as today | refused with the conflict answer; the client reloads | K4a adds the whole-layout form; K7a's client uses only that; the old input goes in K17 |
| `courseMap.update` (`templateId`, `overrides`, `objects`, name, order) | as today; `templateId: null` refused from K7a (the anchor rule) | `templateId`, `overrides` and `objects` refused (K4a); name and order as today | K17 removes the three fields from the input |
| `courseMap.create`, `mapTemplate.applyToCourses`' create (any template or none) | creates a legacy row as today | — | K7a: every creator writes a flat row with an anchor |
| `autoSheets` step 1 (course sheets and parts), `ensureAllControlsSheet` | create legacy rows on the busiest or keyed template | — | K7a: created flat with an anchor; the layout per Q8 and Q10 |
| `layout.setterMaps` (deletes the scope's setter rows and creates new ones on seeded templates) | as today | the deleted rows may be flat | K7a: the new rows are flat with an anchor; K11 narrows the scope to the event |
| `layout.adoptToSetters`, `layout.moveToSetter` | write `props` only: the same on either form | the same | K11 moves their UI |
| `layout.recalculateSheet` | as today | writes scale, orientation and the block into `layout` (K4a) | — |
| `mapTemplate.update`, `create`, `duplicate`, `delete` (template scope, New template) | as today: an update changes every legacy row on the template; a delete nulls `template_id` (`ON DELETE SET NULL`) | an update has no effect; a delete would break the anchor | K7a removes the UI and all four refuse from then on, so legacy rows are frozen and anchors stay; removed in K17 |
| `mapTemplate.applyToCourses` on existing rows (the Courses page's Template picker and bulk Template) | as today | refused | K7a makes the Courses page column read-only; K15 brings bulk *Load template* |
| `mapTemplate.saveToClub`, `loadFromClub`, `deleteClub` (the old club table) | as today | — | K7a removes the UI in Layout mode; K8–K10 replace them on the new table; K16 converts the old rows; the procedures go in K17 |
| `layout.setClassOverride`, `autoSheets` step 2 (class sheets) | as today | an override is ignored: the class prints the course's map | K14, which lands before K7 |
| `rowForClass` (a class printed without a class sheet) | swaps template and scale as today | no swap of template or scale; the description header is still narrowed to the class (Q4) | K14 states it; the survey found no override on the club's instance |
| `pageObject.share` on an own object (K6, before K7) | moves it from `course_maps.objects` to `page_objects` in one transaction; template objects stay locked until the row is flat | moves it from `layout.objects` | — |
| `layout.loadTemplate`, *Add a second layout* (K7 and later) | flatten the row first, with the flatten job's code (template objects become copies) | write `layout` | — |

**How a row becomes flat:** the whole-layout `saveLayout` (the K7a client's first edit), the flatten job (K16), a creator from K7a on, or a procedure of the last table row.

**Draw order on a legacy row:** its template's objects, then the shared objects in scope by `z`, then its own. On a flat row: shared by `z`, then own. The lift gives lifted objects `z` values below every shared object the event already has, so a legacy row with furniture shared through K6 before the flatten keeps its order exactly.

**Release grouping.** K7a is not released without K6 (sharing exists before template editing goes), K14 (no new class overrides) and K16 (the flatten is run right after the deploy, before anyone creates or edits maps). K1–K3 and K14 can each be released alone; K6 only with K5b (cloud ownership, snapshot and backup of `page_objects`).

### The flatten job (K16)

A TypeScript CLI `layout-flatten` (precedent `packages/api/src/cli/map-rematch.ts`). It flattens legacy rows through `resolveMapLayout` itself, so the stored layout is the resolved document by construction. `--dry-run`, `--event`, one transaction per event with `FOR UPDATE` on its rows, idempotent (flat rows are skipped and never rescoped).

**The lift.** Locked template objects become shared objects where that is exact, otherwise copies:

- Legacy rows of an event are grouped by paper key and the canonical JSON of their template's object list. A group with objects becomes one shared set when it has two or more rows, or when it holds every course of the event (so a one-course event's next course still gets the furniture): `paper` = the key, `z` = the object's index, offset below every shared object the event already has, body `id`s kept, the template's objects removed from what is written to each row's `layout.objects`.
- The scope is exactly the group: `courses: "all"` when the group holds every course of the event that has a sheet (non-removed root courses; so a course added later gets the furniture, as the busiest template gives it today), else the list; `allControls` when the all-controls row is in it; `setter` only when every event-wide setter row is in it.
- **Copy instead** when the scope would draw on a map outside the group or twice on one inside it: a course with rows in two groups of the same paper, setter rows spread over several same-paper templates with different objects, an event that already has flat rows of that paper holding the same objects (flattened by an edit before the job ran).
- Class rows and setter rows of one course always get copies and never draw shared objects (§4).
- The lifted objects stay on the anchor template for the old image. No new-image row draws them twice: a flat row does not read its anchor, a legacy row of the group is flattened in the same transaction, and from K7a no row is created legacy.
- The integration test asserts print job equality for each of these shapes, including an event with objects shared through K6 before the flatten and a course created after it.

### What proves identical print

- The flatten job's integration test: `buildPrintJob` JSON before equals after, for a fixture event with every legacy shape, and for the read-through path with nothing flattened.
- The existing `print-job`, `course-print`, `venue-print` and `print-device` tests.
- The PDF golden tier and the page goldens unchanged: the composer is not touched.
- At the gate: the flatten is run per event on one image, with the print job JSON saved before and diffed after; across the K releases themselves the proof is one `maps.pdf` per event compared before and after (the J-gate precedent), since the job version changes.

### Legacy constructs

| Legacy construct | Recommendation | Survey line |
|---|---|---|
| A sheet's template-inherited paper, scale, frame, block, margin | **Convert**: flattened into `layout`, exact | — |
| Locked template objects on a sheet | **Lift or copy** as above | `templates_with_objects`, `same_paper_templates`, `paper_mix` |
| Event templates no sheet uses | **Drop** with the table (the job can save those with objects to the club library first) | `templates.unused` |
| Keyed templates, `is_extra` | Kept as anchors until K18 stops reading them, then **dropped** with the table in K-drop | — |
| Class print override with class sheets | **Freeze in K**: rows flatten like any row (with copies), print through `?classes=` and `maps=`, are listed under their course as "old class layout", read-only and deletable (Q18). Convert or drop decided at the gate (Q14) | `class_overrides`, `class_sheets` |
| Class override without class sheets | Honoured on legacy rows, ignored on flat ones (interim rules). The survey found none on the club's instance, so nothing is materialised; the release note says that such an override stops applying once its course's row is flat | `overrides_without_sheets` |
| Setter maps of one course | **Freeze**: rows stay as list entries `<course> · Setter n`, read-only and deletable, printable through `?setter=1`; generation becomes event-only. Drop if zero (Q14) | `setter_scope` |
| Template appearance ≠ default | One distinct value in an event → `events.overprint`. Mixed in one event → `layout.appearance` on those rows with a "use the event's sizes" action | `appearance_by_event` |
| `appearance.purple` ≠ default | **Drop**; it never printed | `purple_values` |
| Sheets without a template | Stay `layout NULL`: "no layout yet". Those that hold own objects or overrides are listed by the survey and decided at the gate, since the guard of K-drop refuses them | `sheets_without_template` |
| `club_map_templates` rows | Shown in the gallery through a normaliser; converted into `club_page_templates` by K16; a payload image that points at an event graphic is promoted to a club graphic | `club_template_list`, `club_template_event_graphics` |

The survey is `scripts/gcp/jobs/layout-survey.js` (read-only; run with `scripts/gcp/db-job.sh`).

### Survey of the club's instance (2026-12-08)

Run as the Cloud Run job `oxygen-db-layout-survey` on the release then deployed (v0.10.1). 16 live events; 5 have sheets, 6 have templates.

| Survey line | Result | Consequence |
|---|---|---|
| `sheets_by_kind` | 11 sheets: 9 course sheets in 5 events, 2 all-controls sheets in 2 events. No class sheets, no setter sheets, no parts | Every row is the plain case of the flatten |
| `class_overrides`, `class_sheets`, `overrides_without_sheets` | none | Nothing to freeze, materialise or drop for classes. Q14 is moot here for classes |
| `setter_scope` | none | No setter maps of one course. Q14 is moot here for setter maps |
| `second_layouts`, `sheets_on_variants`, `sheets_without_template`, `all_controls_per_event` | none | No second layouts, no sheets on variant courses, no row without a template, at most one all-controls sheet per event |
| `templates` | 6, none extra, all keyed, 3 with objects, 1 unused | The unused one is dropped with the table |
| `templates_with_objects` | three, in three events, on 5, 3 and 1 sheets; kinds path, rectangle, text and one image. `paper_mix` counts 4 and 2 course sheets in the first two events, so the fifth and third sheets are their all-controls sheets | Two are lifted to shared sets with `allControls`. The third holds its event's only sheet, so it is lifted too when that event has one course with a sheet, else copied; the dry run says which. Which graphic the image uses is not surveyed; the dry run reports it (an event graphic of the same event needs no promotion) |
| `same_paper_templates` | none | No copy fallback is triggered |
| `paper_mix` | every event has one paper and one scale (A4 landscape or A4 portrait; 1:3 000 to 1:7 500) | The same-paper rule hides nothing in existing events |
| `sheet_override_keys` | `printScale` and `description` on 3 course sheets and 1 all-controls sheet | Carried by the flatten as the row's own scale and block |
| `sheet_objects` | no sheet has own objects | — |
| `appearance_by_event`, `purple_values` | every template at the default sizes and the default purple | `events.overprint` stays empty everywhere; no legacy `layout.appearance` |
| `club_templates` | the club library is empty | Nothing to convert into `club_page_templates` |

So on the club's instance nothing is dropped and nothing needs a decision: the carry-over is eleven rows flattened, two or three shared sets lifted, one unused template dropped. Courses without a sheet are not surveyed; the lift's "every course" counts courses that have a sheet. The frozen forms of the table above (class rows, setter rows of one course, mixed appearance) remain specified for other installations and for local data, and are covered by the flatten's fixture, not by production data. An event planned on a local stack and not yet on the instance is not in this survey; the flatten's dry run is run wherever such an event lives.

### Risky steps

1. *Flatten job.* Fails for a row whose template or overrides JSON does not parse: the dry run lists such rows, the job skips and reports them and never guesses. The lift must keep each object's body `id` and order, or bytes differ.
2. *Rollback before the drop* is an image rollback. The legacy columns and the anchor are untouched by flat writes, so the old image opens and prints every row: a row never edited after the deploy as it was, a row edited after the deploy as it was before its first flat write, a row created after the deploy on its anchor's values. Furniture that was lifted is still on its anchor template, so the old image prints it as before; shared objects made after the deploy are not drawn by it. The release note must say all of this.
3. *The drop is two releases* (AGENTS.md §7: a column is dropped after a release in which nothing reads it). K18 removes every read of the legacy columns and is guarded: it refuses to start while a live event has a row with `layout IS NULL` that has a template, own objects or overrides, a class with an override, or an undecided class row. K-drop, the release after, drops the columns and tables; its migration first re-runs the same data guard (AGENTS.md §7), with an integration test of the guard on a scratch database, a backup just before, `docs/migrations/2026-layout-model.md`, and a grep for the dropped Prisma field names (pitfall 9).
4. *Backups from before K.* `restore.ts` leaves out columns and tables the schema no longer has, so a pre-K dump restored after the drop would lose every layout. `restore.ts` loads the dump's CSV sections through psql and holds no rows in TypeScript, so from K18 on a pre-K dump is restored through staging tables: `map_templates` stays a known section, the legacy columns of `course_maps` and `classes` are loaded into staging tables that restore creates, the flatten code (lift included) runs against them, and they are dropped. A class row of such a dump is restored as a further layout of its course, named after the class, with a line in the restore report. The conversion code therefore outlives the columns. Tested with a pre-K dump fixture.
5. *Venue boxes.* A box on an older image mirrors by `knownFields` and would print the legacy columns. The snapshot carries `layout` and `page_objects` (K4b, K5b) and the graphics those reference (`snapshotGraphics.ts` must scan `layout.objects` and `page_objects.object`, or a box prints without club logos). A box is re-checked-out after the release.
6. *Offline print stores* are invalidated by job version 10 and re-prepare on opening Layout mode, as today.
7. *Half-planned events* cross the change. The flatten with lift is run for every live event right after the K7 release, before their maps are edited, so furniture that is shared stays shared.

## 6. Spec changes, by chapter

The model stays in `docs/course-layout.md`: code cites it by path and section and AGENTS.md §10 forbids renumbering, so retired sections keep their numbers and new ones are appended. Each row writes its own sections.

- **`course-layout.md`**: intro rewritten (a map has one layout; templates are club furniture). §1 `resolveSheet { seq }` only, the answer is the flat layout plus the shared objects in scope. §2 rewritten: the Maps picker is the only scope, top-bar name, paper line above the page, docked rail and panel, panel sections. §3 page objects kept; added *Drawn with*, the same-paper rule, shared-below-own, share and unshare. §4 entry points. §5 "Templates by key" becomes "Retired in K". §6 sheets rewritten as layouts; class overrides and Class view become "Retired in K: what old rows do". §7 Export entries. §8 setter maps event-only, in the picker, number offsets, Show names in `props`. New §9 "Templates" (the template payload, Load template, Save as template, built-ins, the club page). New §10 "Overprint sizes". Tests and Pending updated.
- **`course-maps.md`**: Terminology, Data model, API (`courseMap`, `pageObject`, `clubTemplate`, `layout`), "Where sheets and templates are managed", club templates and Validation rewritten; the Appearance paragraph corrected.
- **`course-print.md`**: §5 and §5.1 (`resolveSheet` fields), §8.5 (version 10), §4.6 and §8.2 (class selection per Q4), §9.1.
- **`course-layer.md`**: §2 (`appearance`), §3.1, §3.5 (offsets without a structure), §8.2 (pointer to the page-object scope), Pending "Custom purple" (Q9).
- **`course-editor.md`**: §1 URL (`template=` retired, `sheet=` kept), §2 anatomy, §7 (ScopeEditor shared with page objects), §9 Field mode (setter pick is event-only).
- **`map-storage.md`** §7.2 (what a venue snapshot carries), **`system/offline-architecture.md`**, **`ops/backup-restore.md`** (the new column and tables; restoring a pre-K dump), **`course-print.md`** §8.6–§8.7 (offline print stores).
- **Guides**: `guide/course-editor.md`, `guide/course-maps-print.md`. `docs/migrations/2026-layout-model.md`. The release note.

## 7. Questions the decisions do not answer

Each has a recommendation (Q1–Q14 the planner's, Q15–Q20 added after the spec review).

**Answered by the user on 2026-12-08: every recommendation stands** ("Recommendations sounds good on the last 2 points as well (12-13)", read as all thirteen choices put to him). Asked directly, in the plan document's numbering 1–13: Q15, Q1, Q2, Q5, Q6, Q3, Q4, Q9, Q7, Q11, Q10, Q16, Q19. Presented as defaults he could object to, and not objected to: Q8, Q12, Q13, Q17, Q18, Q20, and that any signed-in user may edit club templates. Q14: the survey of 2026-12-08 found no class overrides, class sheets or setter maps of one course on the club's instance (§5), so there is nothing to convert or drop there; the frozen forms stay as specified for other data.

1. **Does a template carry the map frame and margin?** A header template needs the map frame moved out from under it, or loading does not give a print-ready map. (a) Optional `mapFrame` and `printMarginMm` in the payload, applied on load; (b) furniture only. *Recommended: (a).*
2. **Loading a template made for another paper** (decision 4 "sets the paper to the template's" against decision 7 and the gallery "filtered by paper"). *Recommended:* the gallery shows the current paper first and other papers under a disclosure; *Use on A* changes A's paper after a confirm; *Use on all courses* applies to the same-paper courses and says "B uses A3".
3. **An in-place template editor on the club page in the first release?** A blank-page editor outside an event is new canvas work. *Recommended:* the page lists, renames, duplicates, deletes and previews, and *Edit* opens the template on a chosen event's map and saves back; a full editor later.
4. **What remains of printing per class?** `maps.pdf?classes=` narrows the description header to one class and `copies=runners` depends on it. *Recommended:* keep the route and Export *This class*; drop Class view's page preview and the class entries from Layout mode.
5. **Loading onto a map that already has page objects.** *Recommended:* ask each time with two buttons, *Add* and *Replace*; no origin tracking.
6. **What "all courses" covers.** All controls and setter maps are maps too, and today they carry the busiest template's furniture. *Recommended:* the scope has three ticks (All courses, All controls, Setter maps; §4's `scope`); *Use on all courses* ticks only the first.
7. **Starter templates.** *Recommended:* four built-ins as code constants (A4 and A3, portrait and landscape, text placeholders only), shown under "Oxygen" in the gallery.
8. **A new course's first layout.** *Recommended:* paper, orientation, scale, margin, frame and description position from the event's most common course layout (A4 portrait at map scale if none); shared objects marked all courses then appear by themselves.
9. **Purple.** Print has never applied a custom purple. *Recommended:* purple stays fixed at the IOF value in K, and the spec says so.
10. **Parts of a map-exchange course.** *Recommended:* independent layouts; a new part copies part 1 and *Use on A* applies to every part.
11. **Order between shared and own objects.** With two stores, shared objects always draw below a map's own. *Recommended:* accept.
12. **Changing a map's paper when it shows shared objects**: they stop drawing there. *Recommended:* a line in the Paper section ("3 shared objects will not be drawn on A3") and, when no map of the old paper is left, an offer to move them.
13. **Number offsets on All controls and setter maps.** *Recommended:* per map, in `props`; *Regenerate* loses them, *Recalculate* keeps them.
14. **Old class sheets and setter maps of one course**: convert, freeze or drop. Settled by the survey for the club's instance (none exist); elsewhere they are frozen as §5 says.
15. **The form of the preview in *Load template*.** Decision 4 says rendered previews of the user's own course. One render of the course per card needs a second page renderer or an off-screen GL render per card. *Recommended (push-back, §8):* cards show the furniture on blank paper; selecting a card previews it on the real page, nothing written until *Use*.
16. **Deleting a shared object.** *Recommended:* Delete removes it from every map it is drawn on, as deleting a shared course object does in Course mode; unticking a map in *Drawn with* is how it is removed from one.
17. **Copy and paste of a shared object.** *Recommended:* the paste is the map's own, unshared copy.
18. **Old class rows and setter rows of one course in the list**: editable or not. *Recommended:* read-only (they print as they are) and deletable.
19. **Where the overprint override lives.** *Recommended:* the event's settings, in a print section, with a link from the info disclosure of Layout mode's Paper section; not in Layout mode itself.
20. **Does loading a template show a hidden description block?** *Recommended:* no. A template moves the block; whether it is shown stays the map's own choice.

## 8. Risks and push-back

- **"Rendered previews of your own course" on every gallery card** needs a second page renderer or one off-screen GL render per card. A live preview on the real page when a card is selected gives the same information for no renderer work; the cards then show the furniture only. Accepted by the user 2026-12-08 (Q15).
- **The club-page template editor** is the one piece of unknown cost (Q3). It must not block the rest.
- **Two stores for page objects** is a deliberate compromise (Q11).
- **Docking only in Layout mode** leaves Course mode's panels floating, against the user's standing preference. Out of scope here.
- **Rollback is not symmetric** once users edit (§5 risk 2). The gate should follow soon after the release.
- **`EditorPage.tsx` and `LayoutMode.tsx` contention**: every web row of the slice touches them, so they are serial (see the order in `slices/slice-k.md`). J21–J23 are on main (PR 293).
- **K4 and K5 are large** and are each split in two (the model and its readers and writers; sync, restore and graphics).

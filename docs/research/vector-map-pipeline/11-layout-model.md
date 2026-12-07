# 11. Layout mode on the simpler model (slice K)

Status: **decided by the user 2026-12-07; split into rows by the K0 planner (Fable) the same day; questions Q1–Q14 (§7) and the production survey (§5) are open.** Rows: [slices/slice-k.md](slices/slice-k.md). Decision log: [decisions/slice-k.md](decisions/slice-k.md).

This chapter records why Layout mode, sheets and templates are being remodelled, what the user decided, what the code looks like today, the target data model, how existing events are carried over, and the questions the decisions do not answer. It supersedes 08 §4.4 (class print overrides) and 08 §4.6 (templates by key, setter maps of one course) where they differ; the deviations are listed in the decision log.

## 1. Why

The user (2026-12-07): "The UI is quite confusing wrt to templates, and when you enter to edit a template, and go back. And the same if I add setter sheets, there is no way to switch between sheets, or to understand what is really going on. […] I don't even understand it myself."

Verified in the running app on main `bfe8582`:

- A sheet opened from the panel (setter, class, all-controls) stays on screen through the course picker, the All controls view and mode switches. `useLayoutMode`'s `resolvedTarget` (`packages/web/src/pages/editor/modes/LayoutMode.tsx`) lets an opened sheet give way only when `opened.kind === "course"`. The only way out is *Edit template*, then *Back*.
- *Back to the course's sheet* lands on the default sheet, not where the user came from.
- The template view looks the same as the sheet view.
- Sheets and templates are created as side effects (a template per paper-orientation-scale key; a sheet per course, class override, part and setter group) and nothing lists them.
- A setter sheet on screen draws the top-bar course, not what prints.
- The inspector and the tool rail float over the page.

## 2. Decided (user, 2026-12-07)

1. **One picker, one thing on screen.** In Layout mode the user chooses among the courses, *All controls* and the setter maps in one docked list at the left. The list can be minimised completely (a *Maps* toggle in the top bar). The current map's name is always in the top bar; paper, orientation and scale are shown above the page on the canvas. Nothing else decides what is on screen.
2. **Each of them has one layout.** A layout is paper size, orientation, print scale, where the map sits, where the control description block sits, and the objects on the page. All of it belongs to the layout. Nothing is inherited and nothing is locked.
3. **A template is page furniture.** "A named collection of graphical objects that do not follow the map, but the paper. Such as header, frame, footer, graphics, text that says name/scale etc. So something that you'd as a user want to just drop into your current map when you're done with the map in question, and want to quickly get to a print-ready map. Should maybe include a default position for the control description sheet as well." A template is made for one paper size and orientation. It holds no print scale and knows no courses.
4. **Loading a template copies it in** (decision card: "Copy it in", not linked). *Load template* in the side panel shows the templates as previews. Picking one sets the paper to the template's, places its objects and moves the description block. From then on they are the layout's own objects. One action loads a template onto every course.
5. **Templates live in the club library only.** No event templates. Creating and editing templates has its own entry point (a *Map templates* page under the club): "the normal user course editor should not be complicated by it". Any layout can be saved as a template.
6. **Sharing page objects between maps, instead of event templates.** "Maybe rather just mark the individual objects and select which courses they should apply to, like in course mode." A page object gets the *Drawn with* control that course objects have in Course mode (this map, all courses, chosen courses). Editing a shared object on any of its maps changes it on all. Loading a template on all courses places one shared set, not a copy per course. Text placeholders fill in per map.
7. **Same paper only.** A shared page object is drawn only on the marked maps whose paper size and orientation match the one it was placed on. The panel says which maps those are ("Drawn on 5 of 6 courses, B uses A3").
8. **All controls and setter maps are maps of their own.** Entries in the picker that can be opened and adjusted like a course's layout, "like moving control numbers around if needed (which isn't possible today)".
9. **Setter maps exist for the whole event only.** Not per course, not per class.
10. **No per-class layouts.** "Different scales for different classes, yes, but likely not something required for the same course. This is something we can skip to simplify."
11. **A second layout of a course is kept small.** Rare (A4 and A3 of one course). One action in the Paper section adds it; it shows indented under the course in the picker, as map-exchange parts do.
12. **Overprint sizes are event-wide and follow IOF by default**, with the override tucked away. See §3 item 3: the sizes already follow the scale today; what moves is the multiplier.

The user approved a three-screen sketch ("The design mockups look good"): a course in Layout mode (top bar with *Maps* toggle and course name; docked list; docked tool rail; the page; docked right panel with Paper, Template, Control description, the selection's properties with *Drawn with*, and an *On this page* list), the *Load template* gallery in the right panel, and the template library as its own page under the club.

His standing editor preferences apply: nothing floats over the map or page, little inline text, controls in the side panel, direct manipulation, nothing hidden in popovers, settings at the level they apply to.

## 3. What the code says (K0 planner, read 2026-12-07 on main `0509ffe`)

1. **The template and sheet merge is one function.** `resolveMapLayout` (`packages/shared/src/course-maps/resolve-layout.ts`) builds a `CourseMapDocument` (`courseMapSchema`): frame and scale are `override ?? template`, the description is a spread, objects are `[...templateObjects, ...sheetObjects]`. That document is the decided "layout". The editor, `maps.pdf`, the print job and offline print all go through it (`sheet-rows.ts`, `resolve-sheet.ts`).
2. **The print job carries resolved sheets** (`packages/shared/src/print/print-job.ts`). Equal job JSON before and after a data change means equal PDF bytes: a cheap and exact identity test.
3. **Overprint sizes already follow the scale.** The 7xx symbols draw at the library's size and are enlarged by map scale / print scale (`course-layer.md` "Sizes", §3.1). A template's `appearance` is only a multiplier on that (`appearanceFromTemplate`, `packages/shared/src/course/types.ts`). `appearance.purple` is not read by print at all (`course-layer.md` Pending "Custom purple"); it only colours the frame outline in Layout mode. `course-maps.md`'s appearance paragraph still describes the legacy millimetres and is corrected in K13.
4. **All-controls and setter sheets have no number offsets.** `courseInputOfLayout` returns `structure: null` for them, and `derive.ts` reads offsets only from a single structure.
5. **Club template procedures are event-scoped** (`coursesEditProcedure` in `routers/mapTemplate.ts`), and `saveToClub` copies `graphicId`s unchanged, so a template holding an event graphic breaks in another event.
6. **Layout rows are mirrored and dumped by name**: `sync/mapRefresh.ts`, `sync/lease.ts`, `backup.ts`, `restore.ts`, `cloud-ownership.ts`, `venueForwarder.ts`. A new column or table must be added in each.

## 4. Target data model

**A layout is a `course_maps` row with one new nullable column `layout JSONB`.** It holds a `CourseMapDocument` less `appearance`: `paper`, `orientation`, `paperWidthMm?`, `paperHeightMm?`, `printScale`, `printMarginMm`, `mapFrame`, `description { visible, x, y, cellSizeMm }`, `objects[]` (the map's own page objects), plus an optional legacy `appearance` (§5).

- Reused unchanged: `window_center`, `kind`, `course_id`, `section_index`, `sort_order`, `props`, `version`, `seq`, `name`.
- Legacy, frozen at deploy and dropped in K-drop: `template_id`, `overrides`, `objects`, `class_id`. `overrides.controlNames` moves to `props.controlNames`.
- **One read rule**, in `sheetInputForMapRow`: `row.layout` when present, otherwise today's merge through the template row, code unchanged. Writes always store `layout`.
- A JSON column, not discrete columns, and a new column, not a rewrite of `objects` / `overrides` in place: the previous image ignores `layout` and still prints the frozen legacy columns, so an image rollback works (AGENTS.md §7).

**Shared page objects: a new table `page_objects`**, modelled on `course_objects`: `id`, `event_id` (cascade), `object JSONB` (a `CourseMapObject`, page mm), `scope JSONB`, `paper TEXT`, `z INT`, `version BIGINT`, timestamps.

- `scope` is `{ all: true }` or `{ courses: uuid[], allControls?: true, setter?: true }`: the Course-mode shape without classes.
- `paper` is the key the object was placed on: `templateAutoKey` without the scale (`A4-portrait`, `custom210x297-portrait`).
- A map draws the `page_objects` in scope whose `paper` equals its own key, ordered by `z` then `id`, **below** its own objects. That is the order template objects have today, which makes the conversion exact.
- "This map" means the object lives in `layout.objects`. Changing *Drawn with* moves it between the JSON and the table in one transaction, bumping both tokens.
- Alternative considered: every page object as a row. It gives free ordering between shared and own objects and one write path, but rewrites Layout mode's whole-snapshot write model (J8, J9, J12) and forces a data migration of every sheet. Not recommended (Q11).

**Second layout and parts** are what exists: more `course_maps` rows with the same `course_id`. A part has `section_index > 0`; a second layout has the same `section_index` and a later `sort_order`. No schema change.

**All controls and setter maps** stay rows (`kind`, `props { setter, controlIds }`). New: `props.labelOffsets: { [controls.id]: { dx, dy } }` in map mm (the unit of `course_controls.label_dx`), passed as `viewOptions.labelOffsets`, which `derive.ts` reads when there is no single structure. Print job version 9 → 10. Setter rows have `course_id NULL` only; `layout.setterMaps` loses `courseId`.

**Club template: `club_map_templates` reused, payload v2**: `{ v: 2, paper, paperWidthMm?, paperHeightMm?, orientation, objects[], description?: { x, y, cellSizeMm? }, mapFrame?, printMarginMm? }` (the last two per Q1). No scale, no appearance. A v1 payload is read through a normaliser, no data migration. Image objects reference club graphics (`graphics.event_id NULL`); *Save as template* promotes event graphics and rewrites the ids. Procedures move to a `clubTemplate` router on `authedProcedure`, as `clubMap` is.

**Event-wide overprint: `events.overprint JSONB DEFAULT '{}'`**, `{ circle?, line?, number? }` multipliers; absent is 1, the IOF size by scale. `resolveSheet` and `layoutRequestOf` use `layout.appearance` (legacy, if present), else the event's.

**Goes in K-drop:** `map_templates`; `course_maps.template_id`, `overrides`, `objects`, `class_id`; `classes.print_scale`, `sheet_template_id`; the auto-key code (`syncTemplateKey`, `ensureAutoTemplate`, `pickAutoTemplate`); `rowForClass`'s template branch.

## 5. Carrying over what exists

**Principle: read through, write flat, flatten by a job, drop last.** Deploying slice K rewrites no layout data. A legacy row keeps resolving through its template, which no procedure can change once the template writes are removed. The first edit in the new UI writes `layout` from the resolved document the client already holds.

**The flatten job** (K16) is a TypeScript CLI `layout-flatten` (precedent `packages/api/src/cli/map-rematch.ts`). It flattens the remaining rows through `resolveMapLayout` itself, so the stored layout is the resolved document by construction. `--dry-run`, `--event`, one transaction per event with `FOR UPDATE` on its rows, idempotent.

**What proves identical print:** the job's integration test (`buildPrintJob` JSON before equals after, for a fixture event with every legacy shape, and for the read-through path with nothing flattened); the existing `print-job`, `course-print`, `venue-print` and `print-device` tests; the PDF golden tier and the page goldens unchanged; at the gate, the print job JSON of every live event saved before the job and diffed after, plus one `maps.pdf` compared.

| Legacy construct | Recommendation | Survey line |
|---|---|---|
| A sheet's template-inherited paper, scale, frame, block, margin | **Convert**: flattened into `layout`, exact | — |
| Locked template objects on a sheet | **Lift** to `page_objects` when the template has objects and two or more rows use it, else copy. Scope = the courses on it plus `allControls` / `setter`; `paper` = the template's; `z` = its index. Copy when a course has rows on two templates of the same paper | `templates_with_objects`, `paper_mix` |
| Event templates no sheet uses | **Drop** with the table (the job can save those with objects to the club library first) | `templates.unused` |
| Auto-key templates, `is_extra` | **Drop**; they carry nothing a layout lacks after the flatten | — |
| Class print override with class sheets | **Freeze in K**: rows flatten like any row, print through `?classes=` and `maps=`, listed under their course as "old class layout". Convert or drop decided at the gate (Q14) | `class_overrides`, `class_sheets` |
| Class override without class sheets | **Preflight must be zero**: materialise on the current release, or clear the override | `class_overrides` vs `class_sheets` |
| Setter maps of one course | **Freeze**: rows stay as picker entries `<course> · Setter n`, printable through `?setter=1`; generation becomes event-only. Drop if zero (Q14) | `setter_scope` |
| Template appearance ≠ default | One distinct value in an event → `events.overprint`. Mixed in one event → `layout.appearance` on those rows with a "use the event's sizes" action | `appearance_per_event`, `appearance_values` |
| `appearance.purple` ≠ default | **Drop**; it never printed | `appearance_values` |
| Sheets without a template | Stay `layout NULL`: "no layout yet" | `sheets_without_template` |
| Club payloads v1 | **Normalise on read** | `club_template_list` |

The survey is `scripts/gcp/jobs/layout-survey.js` (read-only; run with `scripts/gcp/db-job.sh`). **Results: not in yet.**

**Risky steps.**

1. *Flatten job.* Fails for a row whose template or overrides JSON does not parse: the dry run lists such rows, the job skips and reports them and never guesses. Lifting must keep each object's body `id` and order, or bytes differ.
2. *Rollback before the drop* is an image rollback. The legacy columns are untouched, so the old image prints every pre-deploy sheet as it was. Edits made after the deploy are lost to it, and rows created after the deploy have no template under it. The release note must say so.
3. *K-drop* is its own release (AGENTS.md §7): a guard migration raises when a live event has a row with `layout IS NULL AND template_id IS NOT NULL`, a class with an override, or an undecided `class_id` row. Integration test on a scratch database, a backup just before, `docs/migrations/2026-layout-model.md`, and a grep for the dropped Prisma field names.
4. *Venue boxes.* A box on an older image mirrors by `knownFields` and would print the frozen legacy columns. The snapshot must carry `layout` and `page_objects`, and a box is re-checked-out after the release. Inferred from `mapRefresh.ts`; K4 verifies.
5. *Offline print stores* are invalidated by job version 10 and re-prepare on opening Layout mode, as today.
6. *Half-planned events* cross the change. Read-through means nothing moves until a row is edited, but K7 removes template editing on the day it ships: run the flatten with lift for such an event first, so its shared furniture stays shared.

## 6. Spec changes, by chapter

The model stays in `docs/course-layout.md`: code cites it by path and section and AGENTS.md §10 forbids renumbering, so retired sections keep their numbers and new ones are appended. Each row writes its own sections.

- **`course-layout.md`**: intro rewritten (a map has one layout; templates are club furniture). §1 `resolveSheet { seq }` only, the answer is the flat layout plus the shared objects in scope. §2 rewritten: the Maps picker is the only scope, top-bar name, paper line above the page, docked rail and panel, panel sections. §3 page objects kept; added *Drawn with*, the same-paper rule, shared-below-own, share and unshare. §4 entry points. §5 "Templates by key" becomes "Retired in K". §6 sheets rewritten as layouts; class overrides and Class view become "Retired in K: what old rows do". §7 Export entries. §8 setter maps event-only, in the picker, number offsets, Show names in `props`. New §9 "Templates" (payload v2, Load template, Save as template, built-ins, the club page). New §10 "Overprint sizes". Tests and Pending updated.
- **`course-maps.md`**: Terminology, Data model, API (`courseMap`, `pageObject`, `clubTemplate`, `layout`), "Where sheets and templates are managed", club templates and Validation rewritten; the Appearance paragraph corrected.
- **`course-print.md`**: §5 and §5.1 (`resolveSheet` fields), §8.5 (version 10), §4.6 and §8.2 (class selection per Q4), §9.1.
- **`course-layer.md`**: §2 (`appearance`), §3.1, §3.5 (offsets without a structure), §8.2 (pointer to the page-object scope), Pending "Custom purple" (Q9).
- **`course-editor.md`**: §1 URL (`template=` retired, `sheet=` kept), §2 anatomy, §7 (ScopeEditor shared with page objects), §9 Field mode (setter pick is event-only).
- **Guides**: `guide/course-editor.md`, `guide/course-maps-print.md`. `docs/migrations/2026-layout-model.md`. The release note.

## 7. Questions the decisions do not answer

Each has the planner's recommendation. **None is answered by the user yet.**

1. **Does a template carry the map frame and margin?** A header template needs the map frame moved out from under it, or loading does not give a print-ready map. (a) Optional `mapFrame` and `printMarginMm` in the payload, applied on load; (b) furniture only. *Recommended: (a).*
2. **Loading a template made for another paper** (decision 4 "sets the paper to the template's" against decision 7 and the gallery "filtered by paper"). *Recommended:* the gallery shows the current paper first and other papers under a disclosure; *Use on A* changes A's paper after a confirm; *Use on all courses* applies to the same-paper courses and says "B uses A3".
3. **An in-place template editor on the club page in the first release?** A blank-page editor outside an event is new canvas work. *Recommended:* the page lists, renames, duplicates, deletes and previews, and *Edit* opens the template on a chosen event's map and saves back; a full editor later.
4. **What remains of printing per class?** `maps.pdf?classes=` narrows the description header to one class and `copies=runners` depends on it. *Recommended:* keep the route and Export *This class*; drop Class view's page preview and the class entries from Layout mode.
5. **Loading onto a map that already has page objects.** *Recommended:* ask each time with two buttons, *Add* and *Replace*; no origin tracking.
6. **What "all courses" covers.** All controls and setter maps are maps too, and today they carry the busiest template's furniture. *Recommended:* the scope has three ticks (All courses, All controls, Setter maps); *Use on all courses* ticks only the first.
7. **Starter templates.** *Recommended:* three or four built-ins as code constants (A4 and A3, portrait and landscape, text placeholders only), shown under "Oxygen" in the gallery.
8. **A new course's first layout.** *Recommended:* paper, orientation, scale, margin, frame and description position from the event's most common course layout (A4 portrait at map scale if none); shared objects marked all courses then appear by themselves.
9. **Purple.** Print has never applied a custom purple. *Recommended:* purple stays fixed at the IOF value in K, and the spec says so.
10. **Parts of a map-exchange course.** *Recommended:* independent layouts; a new part copies part 1 and *Use on A* applies to every part.
11. **Order between shared and own objects.** With two stores, shared objects always draw below a map's own. *Recommended:* accept.
12. **Changing a map's paper when it shows shared objects**: they stop drawing there. *Recommended:* a line in the Paper section ("3 shared objects will not be drawn on A3") and, when no map of the old paper is left, an offer to move them.
13. **Number offsets on All controls and setter maps.** *Recommended:* per map, in `props`; *Regenerate* loses them, *Recalculate* keeps them.
14. **Old class sheets and setter maps of one course**: convert, freeze or drop. Waits for the survey; the plan works for each answer.

## 8. Risks and push-back

- **"Rendered previews of your own course" on every gallery card** needs a second page renderer or one off-screen GL render per card. A live preview on the real page when a card is selected gives the same information for no renderer work; the cards then show the furniture only. To be confirmed with the user.
- **The club-page template editor** is the one piece of unknown cost (Q3). It must not block the rest.
- **Two stores for page objects** is a deliberate compromise (Q11).
- **Docking only in Layout mode** leaves Course mode's panels floating, against the user's standing preference. Out of scope here.
- **Rollback is not symmetric** once users edit (§5 risk 2). The gate should follow soon after the release.
- **`EditorPage.tsx` and `LayoutMode.tsx` contention**: K1 starts after the open editor PRs (J21–J23) merge.

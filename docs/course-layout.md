# Course layout

Layout mode of the course editor (`course-editor.md`): the printed sheet
as the view, on the same GL canvas as Course mode. Research: 05 §5.12
(the layout editor on the GL backend), 08 §4.6 (layout model), §5.2–5.4
(anatomy, Layout column, views), §5.5 (tablet); 09 §1 "Layout editor".
What a sheet and a template *are* (rows, overrides, coordinate spaces,
validation, the pages) stays in `course-maps.md`; how a
sheet *prints* stays in `course-print.md`. Slices D7 (§1–§4) and D8
(§5–§7: templates by key, Export ▾; class sheets, retired in K14, §6).

## 1. The page view

### Space

Layout mode does not change the viewer's space: the canvas stays the map's
paper mm (y-up), and the sheet is laid over it through the sheet's frame
and window — page mm (y-down from the paper's top-left) ↔ paper mm by
`mapToPage` / `pageToMap` (`course-maps.md` "Coordinate spaces"), which is
the print's `T_map` (`course-print.md` §4.2). Zoom is magnification: the
viewer's zoom never changes the print scale. Entering a sheet fits the
paper and resets the user bearing, so the page stands upright (the
paper view's rotation is `bearing − tilt`, the window's is `−tilt`);
`F` fits the page again (`viewRequest.bounds`, `map-rendering.md` §5.5).
Course mode's *Fit to the map frame* (J23, `frameFit` in
`packages/shared/src/course/frame-fit.ts`) uses the window the other way: an image's box
becomes the window and its rotation `−tilt`, so it fills the frame upright.

**A fitted page follows the canvas** (K3). The viewer remembers the last
`viewRequest.bounds` fit and the view it gave. When the canvas changes
size (the docks of §2 mount after the fit was asked, the Maps list hides
or returns, a narrow window swaps list and panel, fullscreen), a view
that is still that fit's (same centre and zoom by value: the user has
not panned or zoomed since) is fitted again at the new size; a view the
user moved keeps its centre and zoom, as an editor's view did before K3
(the viewer's rule that a resize never replaces the user's pan and
zoom). `refitted` in `lib/map-viewport.ts`, applied by `MapViewer`'s
size effect before that rule. So a page opens whole and centred however
Layout mode is entered. Its limits:

- **Every bounds fit, every editor mode.** The rule is the viewer's, not
  Layout mode's: Map mode's `F` and track
  locate (`course-editor.md` §13) are bounds fits too, and the
  remembered fit outlives a mode switch (one viewer). A view left
  untouched on a fit follows the canvas in the next mode as well.
- **Not during a gesture**: a pan, a press on the map, a tool, control,
  number or leg drag, a touch drag or a pinch. A fit skipped for one is
  not made up on release; it waits for the next change of size.
- **The bearing** is left alone.
- **The bounds are the request's.** A template whose paper or
  orientation is changed asks for no new fit (Layout fits once per
  sheet), so a later resize of an untouched view fits the old page box
  until `F`.

`lib/editor/layout.ts` is the pure maths: `toView` / `toPage`,
`sheetWindow` (`mapWindowForFrame` with the resolved window's rotation),
`sheetShapes`, `layoutObjectAt`, `objectHandles` / `handleAt`,
`objectRing` / `objectPivot` / `ringShapes` (a turned text, rectangle or
image as drawn, J9),
`descriptionRect`, `alignedCentre`, `pageDelta`, `gridSnap` (placement on
the grid; drags move in whole millimetres), `pageBounds`.

### What is drawn, and by whom

| Part | Drawn by | As in the PDF |
|---|---|---|
| Base map | static buckets | the map layer's document part |
| Course, course objects | the dynamic bucket (`courseLayerRequest` with `layout`: the course objects in view, the sizes the server resolved for the map (`appearance`, §10), `viewOptions { window, textValues }` — what `composePage` passes; a former map-anchored layout object is a course object since F12, `course-layer.md` §3.6) | the map layer's course part |
| Layout objects (all page-anchored), the description block | the **page part**: `course.pageLayer` (extracted from `composePage`, the same stream) through `T_map⁻¹` into paper mm (`pageStreamInMap`), its colour indices offset past every map colour so it draws after the map — the PDF's page layer after the map layer | the page layer |
| Map clip | the renderer scissors every map colour to the frame (`pageClip`) | the frame clip |
| Paper edge, printable margin (dashed red), frame (purple, solid when selected), grey surround | UI layer (`editor-layout-paper` / `-printable` / `-frame`) | — |
| Images (page objects and `image` course objects) | the page part and the dynamic bucket: image passes in `page:graphics` / `course:graphics` (J6, `map-rendering.md` §5.2 "Images"), crop, rotation, flips, opacity and Multiply as printed | embedded PNG |

The label mode is the viewer's own rule (sequence numbers for one ordered
course, codes for the all-controls sheet), which agrees with
`resolve-layout.ts` by construction; `resolveSheet`'s `labelMode` is not
passed.

So **the preview is the PDF**: the page objects and the block are the
composer's own stream, symbolised in the worker (`map-rendering.md` §5.2
"Page part"), and the map outside the frame is not drawn.

**What differs on screen** (recorded, decision log D7):

- Images (J6, superseding D7's UI-layer images): a texture at most 2048 px
  on its longer side (a larger graphic is softer than its print when
  zoomed in deep), an SVG rasterised at its placed size on the map
  (smaller than it prints for a map-layer image on an enlarged sheet),
  and an outline while it loads.
- The screen-only rules of the GL view (hairline floor, glyph and text
  culling, `map-rendering.md` §5.2) apply; the print-preview toggle of
  05 §5.12 (print profile colours, `minLineWidthMm`) waits for print
  profiles (`course-print.md` Pending).
- The map clip is the frame's screen bounding box: exact while the page
  is upright, which Layout mode keeps; a user rotation tilts the page and
  the clip is then its box.
- Text uses the loaded text atlas: glyphs the atlas lacks are missing on
  screen (`TEXT_GLYPH_NOT_IN_ATLAS`), never in print.

### What the editor reads

`courseMap.resolveSheet` (`courses.view`) wraps `resolveSheet` through
the row mapping `maps.pdf` uses (`sheetInputForMapRow`; both in
`@oxygen/shared`, `course-maps/{resolve-sheet,sheet-rows}.ts` since G13):

- `{ seq }` → a sheet, the one thing the read takes since K17a. The
  input is strict: any other key is a `BAD_REQUEST`, so a caller of a
  form that went is refused and not read as something else. The form
  that read a template previewed with a course (`{ templateSeq,
  courseSeq? }`) went with it: the template view it served left the
  editor in K7a. The answer's shape did not change (`scope` is always
  `"sheet"` and `sheet` is never null now; Layout mode's model reads
  both, and K18 trims them). `NOT_FOUND` for an unknown sheet;
  `PRECONDITION_FAILED` for a sheet without a
  template, a flat one included (K4a: it prints, but the editor's read
  answers the template row too, and a row keeps its template as an
  anchor, `course-maps.md` "A map's own layout").
- `{ seq, variantKey? }` (F8; 08 §6's `layout.resolveSheet
  { …, variantKey? }`, taken as the existing procedure's key; the
  `{ classSeq }` form, a class as it prints, went with K14 and is a
  `BAD_REQUEST` now): a root's
  sheet as that variant prints it (`rowForVariant`, `course-print.md`
  §4.6) — its course, numbering, block and `{variant}`, on the window
  the variants share; `variantKey` in the answer (null otherwise). A key
  the sheet's course has no live variant of — any other sheet, or a key
  the editor's structure has before its write lands — reads the sheet
  as is, on the same shared window (decided on the user's standing instruction 2026-11-07, for
  review: no error while the editor is ahead of the server).
- Returns `scope`, the raw `sheet` (seq, name, kind, course, class,
  `sectionIndex` — the part it prints, F5 —, window centre, overrides,
  objects, and `layout`, the map's own layout, null on a legacy row,
  K4a; since K7a also `controlNames`, a setter map's *Show names*
  whichever form the row has, and `under`, how many of the resolved
  document's objects, from the bottom, a legacy row takes from its
  template: 0 on a row with its own layout) and `template` (page
  settings, objects), the resolved `document` and `window`, `page` (the
  composer's page input: paper, frame, window, the layout objects,
  text values, the block), `block` (rows, header, title, also when
  hidden), `appearance` (the three sizes the map draws and prints with,
  §10: its own, else the event's), `labelMode`, `windows` (this
  sheet's and the course's other sheets', for validation), `controls`,
  the block's row counts and `mapScale`.
- Shared page objects (K5a, §3 "Shared page objects"): `sharedObjects`
  are the `page_objects` rows this map draws, in draw order, each as
  `{ id (the row's seq), object, scope (courses by seq), paper, z,
  version }`. They are in `page.objects`, between the template's
  objects and the map's own, and in neither `document` nor
  `sheet.objects` / `sheet.layout`: those stay the map's own, so what
  the editor writes back never copies a shared object into a map. An
  old class row (§6) answers `[]`.

`courseMap.list` validates a root's sheet per variant (F8): every
variant's placed sites against the course's windows, an outside control
named by its key (`CourseMapValidationIssue.variantKey`), and a NULL
centre resolves to the shared one (`sharedWindowCentre`). Its
`resolved.document` is the map's own; the validation runs over what the
map draws, so a shared page object off the page is an
`object_outside_page` issue of every map that draws it (K5a).

The editor builds the page request from its snapshot and this read
(`pages/editor/layout/model.ts` `layoutRequestOf`): the shared page
objects under the map's own (`drawnObjects`, as `page.objects`; K6a,
§3 "In Layout mode"; on an older map that has not been written yet,
its template's objects under the shared ones, §2 "An older map"),
the scale's text value at the snapshot's print scale, the block
where the snapshot puts it, and a course sheet's part (`section`, from
`sheet.sectionIndex`; `course-layer.md` §11) — so Layout mode draws a
part sheet's part as it prints. `courseMap.list` items carry
`sectionIndex` too, and their `resolved.window` is the part's.

**What the canvas draws** (K2; 11-layout-model §1 item 5). The request
also says what the sheet prints of the event's controls
(`LayoutRequest.sites`, `sheetSitesOf`), and `courseLayerRequest`
(`lib/course-layer-request.ts`; `course-layer.md` §5) builds the course
layer from it as `resolveSheet` builds the print's:

| Sheet | `sites` | Drawn |
|---|---|---|
| all-controls | `"all"` | every placed control by its kind, labelled by code; no structure; `allControls`, `setterMarks`; the `all`-scoped course objects |
| setter (the event's or a course's) | the group: `sheet.setter.controls` as strings (the public control ids `resolveSheet` answers beside the block; `[]` without a readable group, which draws no site, as it prints) | the group's placed sites by kind (start, finish, 702 and 710 among them), by code; no structure, so no leg and no sequence number; `allControls`, `setterMarks`; *Show names* (§8) on the group; the `all`-scoped course objects |
| a course's sheet, a part, an old class row (Layout mode) | `"course"` | the course as before, and only it: the sites it visits (crossing and map-issue points stay in the request; the layer draws the crossings its legs name), never `allControls`, never `setterMarks` — another course's start or finish is not drawn (`docs/bugfixes/layout-sheet-other-starts.md`; the user's pick, decision log 2026-12-08). With its course not among the drawn ones (an *Other maps* row whose course the list lacks) nothing but the page is drawn |

A sheet with a group is drawn from the group whatever course the editor
has selected: the top-bar course's filters (`visible`, the editor's
`exclude`), its structure, its number offsets, a provisional visit and
its scoped course objects have no say. The editor counts every setter
map, a course's too, as a map that prints no course (`canvasViewOf`,
`lib/editor/maps-list.ts`): no course is highlighted, no variant draw is
passed (`courseOverride`) and the checks badge is empty. Layout mode
draws no on-map description sheet at all (K3, §2 "The rail and the
panel"): the page's own block is the description there. Two differences from the print remain, both older
than K2: a map exchange is kind `map_exchange` in the canvas request and
`control` in the print's sites (drawn alike on a map without a
structure), and a control without a code is labelled by its name here
and by its seq in print. Nothing in `resolveSheet`, the print job or
`maps.pdf` changed.

## 2. Layout mode

Entered by the mode switch (`editor-mode-layout`) or a deep link
(`?course=<seq>&mode=layout&sheet=<seq>`; §4), and its URL keeps
`mode=layout` with the shown sheet while it is open (`course-editor.md`
§1 "URL"). Layout mode shows maps and nothing else: there is no
template view since K7a, and an old link's `template=` is dropped (§4).
The reducer keeps the selected course and drops the tool, phantom and
selections of Course mode. Layout has no view (K1): entering it sets the
view to *Course*, and the `view` action does nothing while it is open;
the variant a root is drawn as stays (F8).

**The Maps list** (K1; `editor-maps-list`, `layout/MapsList.tsx`, its
model `lib/editor/maps-list.ts`). One list docked at the left of the map
(`MapPanel`'s `leftPanel`, inside the fullscreen subtree, 14 rem wide;
desktop only) is the only chooser of what Layout shows. It is built from
`courseMap.list` and the course list alone (`mapsListOf`), and every row
of `courseMap.list` is in it exactly once:

- **Courses** (`editor-maps-group-courses`): one entry per root or plain
  course, in the course picker's order, with or without a sheet (tagged
  *no map yet* without one). The entry stands for the course's first own
  sheet (`defaultSheetFor`; a sheet without a template only when the
  course has no other, tagged *no layout*) and reads the course's name.
  Indented under it, under their stored names and in this order, each
  by `sortOrder`, `seq`: the course's other own sheets (a second sheet,
  the parts of a map exchange), its old class rows (§6 "Old class rows",
  each tagged *old class layout*, also one without a template,
  `data-frozen`; K14) and the sheets of
  its pre-F8 variant courses. A variant course counts as its root: it is
  no entry, and with one selected the root's entry is shown.
- **Whole event** (`editor-maps-group-event`): *All controls*, always an
  entry, with or without its sheet.
- **Setter maps** (`editor-maps-group-setter`; K11, §8 "In the Maps
  list"): the event's setter sheets (*Setter n*), then any old setter
  map of one course (§8), by course and setter number, under its stored
  name, tagged *old setter map* and `data-frozen`. The group is where
  setter maps are made: with `courses.edit` it is shown also when the
  event has none, with the number of setters and *Generate* under its
  heading, the warning for controls in no setter map, and under the
  shown setter map's entry that map's controls with *Move to next
  setter*. A reader sees the group only when it has entries. The old
  setter map of a removed course is in *Other maps*, with the same tag.
- **Other maps** (`editor-maps-group-other`, only when needed): any row
  the groups above did not take (a second all-controls row, a course
  sheet whose course is not in the list).

An entry is a button (`editor-maps-entry`; `data-key`, `data-kind`,
`data-sheet`, `data-course`; its tag `editor-maps-entry-tag`), the shown
one `aria-current="true"`. The
keys are `course:<course seq>` and `all-controls` (stable while their
sheet is created or deleted) and `sheet:<seq>` for every other row. The
list is a `<nav>` with headed groups and nested lists; one entry is in
the tab order (roving `tabindex`), `ArrowUp` / `ArrowDown` / `Home` /
`End` move the focus, `Enter` / `Space` pick, `Tab` moves on from the
entries (Layout's own `Tab` does not take it while the focus is in the
list). The *Setter maps* group's controls are tab stops of their own
(K11, §8 "In the Maps list": the number field, *Generate*, *Add to
nearest setter map*, the controls' disclosure and each *Move to next
setter*), in the list's order, so `Tab` reaches them before and after
the one entry and the list's disclosure last; the arrow keys, `Home`
and `End` act only while the focus is on an entry.
What the groups mean is under one closed disclosure (`editor-maps-info`).

**What is shown** (K1, one rule, `shownEntryOf`): the entry last picked,
while it is still in the list and the editor's course is the one it was
picked under (the entry's own course; for a map without a course, the
course that was selected when it was picked); otherwise the selected
course's entry; with no course selected, nothing
(`editor-layout-no-sheet` holds `editor-layout-no-map`, *No map
selected*). A pick lapses when the editor's course moves away from the
one it was made under (`keptPick`): picking course B and then A again
shows A's map, not a setter map picked earlier under A. An entry whose
sheet has no template shows `editor-layout-no-layout` in the inspector,
with *Create sheet* when it has a course. The checks and their badge are
of the course that is drawn: none on a map that prints no course (*All
controls*, every setter map; K2). Entered from Course mode's view *All controls*, Layout shows
*All controls* (`setMode` in `EditorPage`), as an old
`mode=layout&view=all` link does. Picking an entry
that has a course selects that course for the other modes too (the URL's
`course=`); *All controls* and the event's setter maps leave the course
alone. A sheet opened by a write (*Add a second layout*, *Generate*, *Create the
all-controls sheet*) or by a link (`sheet=`) is picked the same way once
the list has it (at once when it already does), and brings its course;
a deleted sheet's entry leaves the list with the delete, so the rule
falls back by itself. The rule replaced a kind check that
let only a course's own sheet give way, so a setter, class or
all-controls sheet stayed whatever was picked next (11-layout-model §1,
issue 1). The list entry, the inspector's `editor-layout-scope
[data-sheet]` and the top bar's name always name the same map.

**The top bar in Layout mode** (K1; `course-editor.md` §2): the course
picker and the view group are not rendered. In their place: **Maps**
(`editor-maps-toggle`, `aria-expanded`, `aria-controls`), which shows or
hides the list (hidden, it leaves the DOM and the map takes the width; a
`localStorage` preference `oxygen.editor.mapsList`, open by default,
never in the URL), and the shown map's name (`editor-map-name`,
`data-kind`; *No map selected* without one), which stays when the list
is hidden. Variant ▾ (`editor-view-variant`) stays beside the name when
the shown map prints a course that has variations (F8; not on *All
controls* or a setter map). The name is always a map's or *No map
selected* (`data-kind` `map` or `none`): the *Template: <name>* form and
its *Back to <map>* button went with the template view (K7a). A line above the paper's
top-left corner on the canvas (`editor-layout-paper-line`, UI layer)
reads paper · orientation · scale from the live snapshot. It starts at
the page's own top-left corner and runs along the paper's top edge, so
it is level whenever the paper is: the viewer turns a map with a
meridian tilt, and the line does not lean with it
(`docs/bugfixes/layout-paper-line-leans.md`).

**The rail and the panel** (K3; 11-layout-model §1 item 6, §2). On the
desktop nothing of the editor lies over the page in Layout mode. Under
the top bar, left to right: the Maps list (14 rem), the tool rail
(`editor-layout-rail`, `role="toolbar"`, 2.5 rem), the canvas, and the
panel (`editor-layout-panel`, an `aside`, 16 rem) with the inspector
(`editor-inspector`, `data-docked="true"`) filling it and scrolling
there. The four share one top and bottom and do not overlap; the list
and the rail ride in `MapPanel`'s `leftPanel`, the panel in its
`rightPanel` (new in K3), so fullscreen keeps all of them, and none of
it remounts the viewer.

- **Notices** that floated in the in-map strip are the panel's: the
  conflict and undo notices (`editor-conflict`), another editor's change
  (`editor-external-change`), the Field queue notice, the session's
  *series exhausted* line (`series-exhausted`) and the error line
  (`editor-error`) are pinned above the scrolling inspector. The gap
  tool's *Reset gaps* button (`editor-gap-reset`), which the strip
  rendered in every mode, is Course mode's alone: Layout has no gap tool.
- **No toggle** for the rail or the panel: the Maps toggle is the only
  one, and it gives the canvas the list's width.
- **A narrow window** (under 900 px, down to the phone layout at
  640 px): the list and the panel do not both fit, so while the Maps
  list is open the panel is not rendered, and the Maps toggle brings it
  back. What is the panel's and cannot wait then stands under the list
  (`editor-layout-notices`): the notices, the error line and `I`'s
  graphics library. The canvas keeps at least 288 px at 660 px and wider.
  The rest of the panel is away with it: *Create sheet* for a course
  without a map, the selection's fields and the hidden test mirrors
  (`editor-layout-scope`, `editor-layout-state`) need the Maps toggle
  there.
- **The graphics library** is the panel's first section while `I` is
  armed (`editor-layout-graphics`; "Inspector" below), not a popover
  beside the rail as J8 had it (the user's pick on a decision card,
  2026-12-09; decision log): a popover lay over the page and, being a
  portal on the body, was missing in fullscreen.
- **No on-map description sheet** in Layout mode, and no switch for it
  in the top bar (`MapPanel` `hideDescriptions`; the user's pick on a
  decision card, 2026-12-09; decision log): the viewer's sheet lay over
  the page and duplicated the page's own block. The switch's state is
  kept, so Course mode shows the sheet again as it was left.
- **The viewer's own controls** (zoom, fit, measure, the scale bar) stay
  in the canvas's corners.
- Course, Field and Map mode are unchanged: their rail and inspector
  float in the in-map strip (`course-editor.md` §2). The phone has no
  docks.

**The map owns its layout** (slice K, K7a; research `11-layout-model.md`
§2 items 1 and 2, §5). What Layout mode edits is the shown entry's map,
and all of it: paper, orientation, print scale, margin, map frame,
control description, the objects on the page, the window centre and, on
a setter map, *Show names*. Nothing on the page is inherited from a
template and nothing is locked. One snapshot holds it
(`LayoutSnapshot { centre, layout, controlNames, older }`,
`layout/model.ts`; `layout` is the map's whole layout but the overprint
sizes, which the server keeps, §10), one gesture changes it, and one
write stores it: the whole-layout form of `courseMap.saveLayout
{ id, layout, windowCenter, controlNames, baseVersion }`
(`course-maps.md` "A map's own layout"). It is the one form of that
write: the fields form (`overrides`, `objects`, a print scale alone)
left the input with K17a, and so did the event's template procedures,
none of which the web had sent or called since K7a (§5 "The template
writes are gone").

- **Without a map** (`editor-layout-no-sheet`) the inspector offers
  *Create sheet* for a course's entry (`editor-layout-create-sheet`,
  `layout.autoSheets { courseId }`, which also gives a template-less
  sheet its template, §6), and on *All controls* *Create the
  all-controls sheet* (`editor-layout-create-all-controls`,
  `autoSheets { allControls: true }`).
- **Drawn**: the canvas draws what the shown map prints (K2, §1 "What
  the canvas draws"): a course's map only that course, *All controls*
  every placed control, a setter map its group — whatever course is
  selected for the other modes. `defaultSheetFor`
  (`lib/editor/frame-fit.ts`, sheets with a template only) is still
  Course mode's *Fit to the map frame* rule (J23, `course-editor.md` §7)
  and the course entry's sheet here.
- **Paper** (the Paper section's fields, "Inspector" below; each one
  write and one undo entry):
  - *Paper* (`editor-layout-paper-size`: A3, A4, A5; a custom size a map
    already has is listed and kept, a new one cannot be typed) and
    *Orientation* (`editor-layout-orientation`). **A change of either
    puts the map frame on the standard frame inside the margin and the
    control description on the new page's standard spot (top right
    inside the margin); the objects on the page stay where they are**
    (`layoutOnPaper`, `@oxygen/shared` `course-maps/template.ts`, the
    one rule for the web and, later, the server; `withPaper`). This is
    the user's pick (decision card, 2026-12-09: "Reset both to the
    standard spot", against "Leave them where they are", where nothing
    moved and a frame outside the new page was flagged; decision log).
    What the card did not say is the row's own: the margin, the scale,
    the block's visibility and its cell size are kept. The standard
    spot leaves room for the block at 6 mm cells
    (`standardDescriptionSpot`: 48 mm from the right margin), so a block
    with larger cells reaches past the margin, and past the page's edge
    when the margin is smaller than what it is wider by: that is the
    issue `description_outside_page` of §3, to be dragged in. Choosing
    the paper the map already has writes nothing. An object left outside
    the new page is the issue `object_outside_page` of §3, as before.
  - *Print scale* (`editor-layout-print-scale`, 500 to 100 000).
  - *Margin* (`editor-layout-margin`, 0 to 50 mm): the frame keeps its
    distance to the margin, every side at least 10 mm long
    (`withMargin`).
  - The **map frame** has no handles: it is moved and sized by the
    margin and the paper alone, and a drag inside it aligns the map
    (§4). This is the row's own choice (decision log, K7a); frame
    handles stay Pending.
- **Shared objects on another paper** (research 11 §7 Q12). A shared
  page object is drawn on the paper it is on (the one it was placed on, §3), so a map that
  changes paper stops drawing the ones in its scope. The Paper section
  says how many (`editor-layout-other-paper`, `data-count`: *n shared
  objects are on another paper and are not drawn on A4 · Landscape*),
  computed from `pageObject.list`: the objects whose scope names the map
  (`pageObjectInScope`) and whose paper is not the page's
  (`onOtherPaper`). It is shown whenever that is true, not only right
  after a paper change (the row's own choice). The rows are the list's
  as this client last wrote them (`sharedListed`), so the count follows
  a move before the list is read again.
- **Move to this paper** (K7c; `editor-layout-move-shared`,
  `data-count`; *Move n objects to this paper*). Under that line, with
  `courses.edit`, for the objects of the count that **no map draws where
  they are** (§3 "Left on another paper"; `movableToPaper`, the shown
  map read at the page's paper, the others from `courseMap.list`). An
  object another map still draws on the old paper is counted and not
  offered: moving it would take it off that map. One click is one
  `pageObject.moveToPaper` for all of them, no `saveLayout`, and no
  confirm (it is undone). The objects are on the page at once, each
  where it was on the old one in page millimetres, and in *On this
  page*; one that is outside the new page is the issue
  `object_outside_page` of §3. The button is disabled while the write is
  on its way; the page is not held. **One undo entry of its own**:
  `Ctrl+Z` is one `pageObject.moveBack` (each object back on the paper
  it was on), a second `Ctrl+Z` undoes the paper change before it, and
  redo moves them again. Refused (a venue box without its cloud, another
  setter's change to one of them): the error line or the refresh notice
  says so, nothing is moved, and the list is read again.
- **Use the event's sizes** (K7c, §10; `editor-layout-use-event-sizes`).
  Under the line *Own overprint sizes: …* (`editor-layout-own-sizes`),
  with `courses.edit`, on a map that keeps sizes of its own; never on an
  old class row. A confirm (*Use the event's overprint sizes on <name>?
  Its own sizes are removed. This cannot be undone.*), then one
  `courseMap.useEventSizes` on the map's token, queued with the map's
  other writes; the page reads again, the line goes and the canvas and
  the print draw the event's sizes. **It is not an undo entry** and
  leaves the undo stack as it was: an earlier step still goes through
  (a whole-layout save does not write the sizes). On an older map this
  is its first write (below). The button is disabled while the write is
  on its way. Refused (no cloud, a stale token): the error line or the
  notice, and nothing changes.
- **The map's actions** (`editor-layout-sheet-actions`, `courses.edit`):
  its **name** (`editor-layout-sheet-name`, `courseMap.update
  { id, name, baseVersion }`, one undo entry); **Add a second layout**
  (`editor-layout-add-layout`, a course's own map only, §6 "A second
  layout of a course": `courseMap.addLayout`, the new map opens);
  **Delete this sheet** (`editor-layout-delete-sheet`, confirmed; its
  entry goes and the course's entry is shown). An old class row (§6 "Old
  class rows", K14) has none of this but *Delete this sheet*: see "An
  old class row" below. **Recalculate** (`editor-layout-recalculate`,
  F10) on the all-controls sheet and a setter sheet refits it
  (`layout.recalculateSheet`, §6, §8; the distribute view's rows offer
  the same write for a setter map that is not the shown one, K19c, §8
  "A map that no longer fits"). Create, add, delete and
  recalculate are not undo entries, as the editor's course create
  (`course-editor.md` §3).

**An older map** (K7a). A map made on a template and not written since
(a legacy row, `layout` NULL; every map made before K7b's release, until
the flatten of §6 or its first edit; no procedure makes one since) is opened as the layout it resolves to:
the read's `document` without its sizes is the snapshot, so its paper,
frame, block and objects are on the page as they print, and the objects
that came from its template are listed and edited as the map's own.
Opening it writes nothing. `editor-layout-scope[data-own]` is `false`
for it and `true` for a map that stores its layout.

- **Its first write stores the whole layout on the map** (any gesture;
  `saveLayout`'s whole-layout form makes the row flat). The columns the
  row was read from before (`template_id`, `overrides`, `objects`) are
  not written, by this or any later Layout write, and the template
  itself is neither written nor followed again: a later change to it no
  longer reaches the map.
- **What it prints does not change by that write**, with two recorded
  exceptions.
  - *The order of the page's objects.* A legacy row draws its
    template's objects under the shared page objects and its own above
    them; a map with its own layout draws every object of its own above
    the shared ones (§3 "Shared page objects", "Order"). Until the
    first write Layout mode draws the older order, as it prints (`older`
    in the snapshot is the number of leading objects that were the
    template's, from the read's `sheet.under`; `drawnObjects`); after
    it, the new one. An object the template drew under a shared object
    is over it from then on. The same change is the flatten's (§6
    "Carrying existing rows over"; decision log, K16a), which lifts
    instead where every map of the template agrees. Until that first
    write the page's hit test still takes the template's objects as on
    top of the shared ones (`bindings.ts`), so where one overlaps a
    shared object a press picks the template's although it is drawn
    under (Pending).
  - *A class with a stored print override.* A class that still has a
    print scale or a template of its own from before K14 (`print_scale`,
    `sheet_template_id`) and no old class row to print takes them on a
    legacy course row only (§6 "Printing a class", research 11 §5's
    interim rule). From the first write of its course's map the class
    prints that map as it is: the map's scale and paper, the class in
    the header. Nothing says so in the editor; the flatten's report
    names each such class (`class override stops applying:`), and
    production holds none (the 2026-12-08 survey).
- **The window's centre becomes a point.** A map that was never aligned
  stores no centre and follows its course (`window_center` NULL, §4).
  Every Layout save sends the centre the page shows, so the first write
  (a share's save too) stores it: the map prints the same window then,
  and no longer follows a later change of the course's extent until it
  is aligned or recalculated.
- **Undo of the first write** writes back the layout the map had, as its
  own: the row stays flat, and the page is drawn in the new order.
- A setter map's *Show names* is carried from wherever the row had it
  (the read's `sheet.controlNames`: a legacy row's
  `overrides.controlNames`, a stored layout's `props.controlNames`,
  never the older column once the layout is stored), and the overprint
  sizes a legacy row took from its template are kept by the server as
  the map's own (§10 "Which sizes a map draws"; the sizes by
  `legacyAppearanceOf`, `@oxygen/shared` `course-maps/resolve-layout.ts`,
  Show names by `carriesShowNames`, `course-maps/flatten.ts`: the rules
  the flatten and a load use).
- **Sharing an object of an older map** stores the layout first
  (§3 "Drawn with"): `pageObject.share` takes an object out of a legacy
  row's `objects` column and refuses its template's objects, so the
  client saves the whole layout, then shares on the token that write
  answered. The same for an unshare onto an older map.
- **Recalculate** on an older all-controls or setter map stores its
  layout too (K7b, §6 "Recalculate"): the row is read as its own layout,
  refitted and stored in one write.
- ***Use the event's sizes*** on an older map (K7c, §10) is a first
  write too: the server stores the layout the map resolves to, less its
  sizes, with the two exceptions above. *Move to this paper* is not: it
  writes the objects' rows and never the map's.

**Course edits are locked** (08 §5.4): the layout binding is exclusive,
so the course layer's targets are off, and the keys are Layout's own.

**Writes.** One gesture is one whole-layout write (`saveLayout`, above)
and one undo entry on the editor's shared stack, whose undo writes back
the snapshot it replaced (`course-editor.md` §3); numeric fields commit
on blur / Enter; there is no debounce. The save state is the editor's (the top bar's save
indicator, `course-editor.md` §2). A gesture on a shared page object is
not a snapshot write: it is one `pageObject.update` of that object's
row with its own undo entry (K6a, §3 "In Layout mode").

**Version tokens** (D8). `course_maps.version` and `map_templates.version`
are the G1 token for rows that are not journaled: an HLC minted by the
node clock on every write (`reorder` included), as `course_objects` (`course-layer.md` §8.4).
`courseMap.saveLayout`, `courseMap.update` (E-pages: the sheet's name),
`courseMap.addLayout` (K7a) and `courseMap.useEventSizes` (K7c) take an optional `baseVersion`
(no template write is left to carry one, §5); the row is locked (`FOR UPDATE`) and a stale token is tRPC
`CONFLICT` with `VersionConflictData { kind: "sheet" | "template", id
(seq), version, current (the row now), differing: null }`. Layout mode
sends the newest token it has seen (`VersionBook`: the read's, raised by
every write result — `saveLayout` answers `{ ok, version }`) and shows a
conflict as the editor's refresh notice: the read is refetched and the
user redoes the gesture — two whole snapshots are never merged. Without
`baseVersion` a write is last-writer-wins; every Layout write sends one.
Layout mode's book is the editor's own (`EditorWrites`,
`course-editor.md` §3 "Tokens"), and its sheet writes go one
per row in flight (`writeRow`, CRS-053): a second gesture inside one round
trip — a scale field committed by a canvas click, then a block drag —
waits for the first and sends its token, instead of the token both read
before. Each gesture is sent on the end of this client's own chain from
the token its snapshot was built on, so a gesture built on one that was
refused is refused too rather than sent on the newer token the refusal
brought (which would overwrite the other setter's change). A drag's
snapshot is the page as it was when the pointer went down: a change of the
map, or of the shared object being dragged, that arrives before the
release refuses the drag (Q5; `course-editor.md` §11). Between gestures
the open page, its shared objects and the Maps list follow others' changes
within one poll (`course-layer.md` §7), and a shown map deleted elsewhere
is left as one deleted here.
`recalculateSheet`, `addLayout` and `useEventSizes` queue with them. An undo or redo of a
sheet follows D6 (`course-editor.md` §3 "Undo after another editor's
change"): it goes through only while the sheet is as this client left
it, else it is skipped with the notice. Paper, orientation, scale and
margin are on the map's one token with the rest (K7a): two setters'
changes to one map's page are never merged.

A shared page object has a token of its own (`page_objects.version`,
conflict kind `pageObject`; [`course-maps.md`](course-maps.md) "Shared
page objects"), kept in the same book. Its writes
(`EditorWrites.createPageObject`, `updatePageObject`,
`removePageObject`, K6a) go one per row in flight, each on the token of
the reply before it, and an edit is sent on the end of this client's own
chain from the token its body was built on, as a sheet's. A body is
never merged: a stale token is the refresh notice, and inside an undo
the step is skipped (D6 per object).

A move to a map's paper (K7c, `EditorWrites.movePageObjects`,
`movePageObjectsBack`) is one write of several rows: it names each row
with that row's token and waits in every one of their queues (entered in
ascending id order), so an edit of one of them asked for meanwhile goes
on the token the move answered. The move also waits behind the map's
own writes, because the server reads the map's paper: a paper change
still in flight is stored first. It sends no token of the map and gets
none back (the map's row is not written). So when the paper change
before it was refused (another setter changed the map), the click, or a
redo, goes to the paper the server has for the map, not the one the
page showed: the objects are moved there, or the move is refused when
that is the paper they are on. The page reads again and then shows that
paper. The tokens of the event's
shared rows are seeded from `pageObject.list` too, since a move names
rows the shown map's read does not have. One stale token refuses the
whole move (the refresh notice for that row; inside an undo or a redo
the step is skipped, D6), and every reply token is this client's own.

**Keys** (08 §5.3 Layout column): `V` select, `H` header, `T` text, `D`
description block, `W` white-out, `L` line, `R` rectangle, `P` polygon
`I` image (opens the graphics library as the panel's first section, K3; a click on
the page before a graphic is picked places nothing; there is no key for
white-out outside, see §3),
`F` fit page, `Tab` / `Shift+Tab` next / previous object (the map's own,
then the shared ones, the order of *On this page*), `Delete` the
selected path's focused vertex (§3), else the selected object (a shared
one on every map that draws it, §3 "In Layout mode"; or hides
the block; nothing on a selected number, §8 "Moved numbers", and nothing
on the picked controls of the distribute view, §8 "Distributing
controls"), `Enter` closes the polygon being drawn (from three vertices),
`Escape` first cancels a mouse drag in flight — a move, resize, align
map, vertex, rotate, crop or number drag, or the distribute view's lasso (K19c), ends with nothing written and its
preview dropped (the viewer's rule, `course-editor.md` §3, F24; user
2026-11-11) — then leaves crop mode (J9), then drops the tool (a polygon being drawn is discarded), then the
selection, then turns the distribute view off when it is on (K19b, §8
"Distributing controls"); `Ctrl+Z` / `Ctrl+Y` undo / redo; `Ctrl+D` duplicates the
selected object 3 mm right and down on the page with a new id, `Ctrl+C` /
`Ctrl+X` copy / cut it, `Ctrl+V` pastes the clipboard's page object with
its bounds' centre on the pointer (else the view's centre), kept on the
printable area and selected (J12; `duplicatePageObject`,
`pastePageObject`, one `saveLayout` and one undo entry each; with `V`,
for a setter who may edit). The clipboard is the editor's
(`course-editor.md` §7 "Duplicate, copy, cut, paste"): a course object
does not paste here (*The clipboard holds a course object: paste it in Course mode.*), nor an image
whose graphic is neither the event's nor the club's. The grid toggle
(`editor-snapping`) moves in 1 mm steps; a polygon's vertices are placed
on the 1 mm page grid with it. Duplicate, copy and paste of a shared
page object give the shown map an own copy, and cut also deletes the
shared object (§3 "In Layout mode").

**Inspector** (`layout/LayoutInspector.tsx`; K3, K7a, K9a). The panel
has five sections, in this order (and a sixth before them while the
distribute view is on, K19b, below the table), each an `InspectorSection` that
collapses (the *Template* section of before K7a, with the template's
key and the old club templates nested in it, went with the template
view; since K9a a section of that name loads a template of the club's
library, §9 "In Layout mode"):

| Section | `data-testid` | What it holds |
|---|---|---|
| **Paper** | `editor-layout-sheet` (kept from before K3; `editor-layout-paper` is the paper's shape on the canvas) | the paper and orientation read in the header; `editor-layout-scope` (`data-scope="sheet"`, `data-sheet`, `data-section`, `data-own`: whether the map stores its layout, "An older map" above); the map's name and actions (`editor-layout-sheet-actions`: name, *Add a second layout*, *Recalculate*, *Delete*, §6); the page's own fields (K7a, "The map owns its layout" above): `editor-layout-paper-size`, `editor-layout-orientation`, `editor-layout-print-scale`, `editor-layout-margin`; *Show names* on an event's setter map (`editor-layout-control-names`, §8); the shared objects left on another paper (`editor-layout-other-paper`) and, for the ones no map draws there, *Move n objects to this paper* (`editor-layout-move-shared`, K7c). No size fields since K13 (§10): *Own overprint sizes: circle n %, line n %, number n %* (`editor-layout-own-sizes`) when the map keeps sizes of its own, with *Use the event's sizes* under it (`editor-layout-use-event-sizes`, K7c), and in Paper's info a link to the event's setting (`editor-layout-overprint-link`), a paragraph on a map's own sizes only when it has them (`editor-layout-own-sizes-info`) and one on the objects of another paper only when the count shows (`editor-layout-other-paper-info`). Without a map: `editor-layout-no-sheet` (or `editor-layout-loading`), and none of the other four |
| **Template** | `editor-layout-template` (K9a, K9b) | *Load template…* (`editor-layout-load-template`), which opens the gallery in the panel (§9 "In Layout mode"), and after a load what it did (`editor-layout-template-result`); *Save as template…* (`editor-layout-save-template`), its name field in the section and after a save what was stored (`editor-layout-template-saved`). Only on a map with a layout, for a user who may edit; never on an old class row |
| **Control description** | `editor-layout-block` | shown on the page or not (`editor-layout-description-visible`), the cell size (`editor-layout-cell-size`); its place is dragged on the page |
| **Selection** | `editor-layout-selection-panel` | `editor-layout-selected` (`data-kind`, `data-object-id`; for a shared page object `data-kind="shared"` and `data-shared`, its row): *Map frame* or *Control description* named, or the object's properties (text, size, align, colour; fill mode, line colour, width), its style fields (`editor-layout-style-*`, J8, §3 "Style fields"), the transform buttons and *Delete*. A page object on a map that can share has *Drawn with* (`editor-layout-drawn-with`, K6b, §3 "Drawn with"). A shared page object (K6a) has the same fields, the line *Drawn on n of m maps* (`editor-layout-drawn-on`, `data-drawn`, `data-total`; the maps on another paper named in `editor-layout-drawn-on-skipped`) and *Delete on all maps*. A selected number of All controls or a setter map (`data-kind="number"`, K12b, §8 "Moved numbers") is named (`editor-layout-number-name`) and has *Reset position* (`editor-layout-number-reset`). The picked controls of the distribute view (`data-kind="controls"`, `data-count`; K19b, §8 "Distributing controls") are a line *n controls* and nothing else |
| **On this page** | `editor-layout-objects` | the map's objects (`editor-layout-object-row`), every one selectable (none is locked, K7a), then the shared page objects the map draws (the same row with `data-shared`, marked *shared*; K6a), and the validation issues (`editor-layout-issues`, `editor-layout-issue`, `validate.ts`'s codes, computed live from the snapshot and the shared objects) |

A hidden `editor-layout-state` mirrors the snapshot for tests
(`data-centre`, `data-print-scale`, `data-paper`, the paper key,
`data-margin`, `data-frame`, `data-description`, `data-overprint`,
`data-objects`, the number of the map's own objects,
`data-shared-rows`, the ids of the shared rows the page draws, in draw
order, `data-preview`, the key of the template the page previews, K9a,
and `data-preview-target`, where it would go, K9b).

The *Setter maps* section of before K11 (`editor-layout-setter`) is the
Maps list's group (§8 "In the Maps list"). Since K19b a sixth section
of that title, `editor-layout-distribute`, is in the panel only while
the distribute view is on (§8 "Distributing controls"): it is rendered
before Paper, so it is the panel's first section unless the graphics
library (`I` armed) or a template's edit session stands above the
panel, which keep their place. While the template gallery is open it
stands in the place of all six (§9 "In Layout mode"); the rings stay
on the map until a template is previewed. The *Classes* section (a class's print scale and
template) went with class overrides in K14 (§6).

**An old class row** (K14, §6 "Old class rows") is shown and not
edited. `editor-layout-scope` has `data-frozen="true"`, and:

- The panel is **Paper** alone: the paper, orientation and print scale
  read in its header, one line saying what the row is
  (`editor-layout-frozen`), and, with `courses.edit`, *Delete this sheet*
  (`editor-layout-delete-sheet`, confirmed; the course's entry is shown
  after). Why it cannot be changed is behind the section's info button.
  No name field, paper, orientation, print scale or margin field, no
  *Add a second layout*, and no Template, Control description,
  Selection or On this page section.
- The rail's tools and the grid toggle are disabled, and the tool keys,
  `Tab`, `Delete`, paste and Ctrl+D do nothing; `F` fits the page and
  `Escape` is as elsewhere.
- The page is drawn as it prints and nothing on it is selected, moved or
  placed: the binding has no pointer handler, so a drag pans
  (`layoutBinding` `readOnly`). No write is sent; the API would refuse
  one (§6).
- Export ▾'s *This sheet* prints it.
- **Without a template** a legacy old row has no page to show. The
  entry keeps the tag *old class layout* (`mapsEntryTag`,
  `maps-list.ts`: the old-class tag comes before *no layout*), the rail
  is disabled, and Paper has one line (`editor-layout-frozen`: "Old
  class layout without a template: it cannot be shown or printed, only
  deleted") and *Delete this sheet*. *Create sheet* is not offered: it
  would give the course's own rows a template and leave this one as it
  is. (The web reads "without a template" from `templateId` alone. The
  flatten, K16a, makes an old class row flat only when it has a
  template, and never writes `template_id`, so the reading holds for a
  flat old row too.) An old row
  that has a template and whose read failed shows the ordinary line and
  *Delete this sheet*, not this one.

**An old setter map of one course** (K11, §8 "Old setter maps of one
course") is shown and not edited in the same way: `data-frozen="true"`
on `editor-layout-scope` and on its entry, Paper alone with one line
(`editor-layout-frozen`: "Old setter map of one course: it prints as
it is and can be deleted, not changed") and *Delete this sheet*, the reason
behind the section's info button, the rail, the grid and the tool keys
off, a drag pans, no write, and Export ▾'s *This sheet* prints it. No
*Show names*, *Recalculate* or *Use the event's sizes*, and no Template
section. The Maps list offers no controls and no *Move to next setter*
under its entry; Generate and the warning under the group's heading are
the event's and stay. After *Delete this sheet* the course's entry is
shown (nothing, for a removed course's). Without a template (a legacy
one whose template was deleted): the tag stays *old setter map*, the
line reads "Old setter map without a template: it cannot be shown or
printed, only deleted", and *Create sheet* is not offered.

**Explanations are behind info buttons** (K3; the user's rule of little
inline text). A section with an explanation has a second button in its
header (`<section id>-info`, `aria-expanded`, `aria-controls`, labelled
*About <section>*); a click shows the text under the header
(`<section id>-info-text`) and opens the section if it was collapsed.
Closed on load, not remembered. Behind them: Paper (the page is the
map's own, and what a change of paper or orientation does to the frame
and the control description; the way to the event's overprint sizes),
Control description, Selection (the frame's and the block's drag hints,
and a number's: drag it, *Reset position* puts it back)
and On this page. With every one closed the
panel holds labels, fields and state lines (*Nothing selected*, *No
objects*, an issue, `I`'s *Pick a graphic…* prompt) only.

**The graphics library** is the panel's first section while `I` is armed
(`editor-layout-graphics`, `GraphicsSection` in `layout/LayoutRail.tsx`;
scrolled into sight when it appears, at most 400 px tall and scrolling
in itself; under the Maps list in a narrow window without a panel), with the
hint `editor-layout-image-hint` until a graphic is picked. J2 had it as
an inspector section and J8 as a popover beside the rail. It is the
`GraphicPicker` (J2): the event's graphics, then the club library's, as tiles `editor-layout-graphic-tile` with a
`thumb.png` thumbnail, name, pixel size and bytes; the thumbnail is the
Place button `editor-layout-graphic-place-<id>`; *Save to club*
`…-save-club-<id>` on an event graphic; *Delete* `…-delete-<id>`, a
second click confirming; upload `…-upload`, PNG or SVG up to 16 MiB each,
checked before the file is read; several files can be picked at once
(J20): they upload one after another, the button counts them
(*Uploading 2 of 5…*), and a file that fails is named in the error
while the rest still upload.

**No template or club section** (K7a). Until K7a the panel had a
*Template* section: the way into a template's own view, the count of
its objects locked on the map, the template's key with its two course
lists (§5) and, nested, the club's templates (*Bring in*, *Save this
template to the club library*, delete). All of it is gone from Layout
mode with the template view: a map's page is the map's own, and the
club's library is reached again since K9a (*Load template*, §9 "In
Layout mode"), on the new table. The procedures behind the removed
controls (the event's template list and writes, and the old club
library's four) are gone since K17a (§5 "The template writes are
gone").

## 3. Page objects

Layout mode creates and edits **page-anchored objects only**: since F12
(`course-layer.md` §3.6) the layout schema's anchor is the literal
`"page"`, there is no anchor to choose or show, and what was anchored to
the map is a course object — drawn in Layout mode with the course,
edited in Course mode (`course-editor.md` §7).

The rail (`layout/LayoutRail.tsx`, `editor-layout-rail`,
`editor-layout-tool-<key>`) arms a tool; a click places at the page point
and selects the new object; a drag with a tool armed pans. `P` is the
exception: it draws (below).

| Key | Places | With |
|---|---|---|
| `H` | header text `{course}`, 6 mm | `createObjectAt("text")` |
| `T` | text `{course}`, 4 mm | `createObjectAt("text")` |
| `I` | the picked graphic at its aspect, 30 mm on the longer side (a square when its pixel size is unknown), fitted and clamped to the printable area (J8) | `createImageObjectAt` |
| `D` | shows the block at the click (selects it when shown) | `constrainDescription` |
| `W` | white-out rectangle, no border | `createObjectAt("rectangle")` |
| `L` / `R` | line, rectangle | `createObjectAt` |
| `P` | a closed polygon, **drawn** vertex by vertex (D16) | the course editor's area flow, then `createObjectAt("path")`'s defaults |

`L`, `R` and `P` are not in 08 §5.2's list: existing templates hold them
and `vector` events would otherwise have lost them against the legacy
editor (decision log D7; that editor was deleted in E4c).

**`P` draws a polygon** (D16) with the course editor's area flow
(`course-editor.md` §6.4: `areaBinding` / `step` in `tools/polygon.ts`,
`AreaKind` `layout_path`, closed, three or more vertices, curves) and its
convention, **smooth by default, Alt for sharp** (F18): a click places a
smooth vertex (handles from its neighbours, `smoothHandles`, wrapped at
the close), `Alt` at the press a corner, click-drag pulls symmetric
handles by hand (`Shift` 45°), a placed vertex dragged to adjust it,
closed by a click on the first vertex, a double-click or `Enter`; `Esc` or
a right-click discards it. A drag pans no more while `P` is armed (the
tool takes every press, as in Course mode). The flow runs in the
viewer's paper mm over the sheet (`editor-polygon`, `editor-polygon-vertex`,
`editor-polygon-grip`; the paper, frame and images stay drawn under it);
with the grid on a vertex is snapped through the page,
`toView ∘ gridSnap ∘ toPage`. On closing, `pathFromView`
(`lib/editor/layout.ts`) maps it onto the page: each vertex `toPage(v)`,
clamped to the printable area (`clampPagePoint`), each handle
`toPage(v + h) − toPage(v)` — exact for the page ↔ view map, which is
affine (scale, the window's rotation, the y flip), so the drawn curve is
the stored curve. `pathObject` (`layout/model.ts`) stores it as
`{ ...createObjectAt("path"), points, closed: true }` — page-anchored,
black, 0.35 mm, `fillMode: "none"` — in **one** snapshot write
(`saveLayout`) and one undo entry; the new path is
selected and `V` is armed again. The fixed trapezoid `P` used to place
is gone. `L`, `R`, `W`, `H`, `T`, `I`, `D` keep click placement. On
touch the flow is the course editor's (taps place smooth vertices, no
corners or pulled handles); Layout itself stays off the phone mode switch (`course-editor.md` §10 and Pending, "Layout on a phone").

**No tool for white-out outside** (D14). D7 added an `O` tool that placed
a closed path with `fillMode: "whiteoutInverted"` (white everywhere in
the frame except the shape); 08 §5.2's Layout tool list never had it,
and the course toner saver (`course-editor.md` §6, `A` then `S`) now
does that job for ink saving on a course. The tool is gone from the rail
and the keys; the **fill mode stays** in the inspector's fill select
(`layoutFill_whiteoutInverted`, "White-out outside"), so an object that
has it (legacy templates, earlier D7 sheets) stays editable and a `P`
polygon can still be turned into one, for template-level ink saving on
an all-controls sheet. A map-anchored one became a course
`toner_saver` in F12 (`course-layer.md` §3.6): like a toner saver drawn
in Course mode it covers everything the map layer draws outside its
shape — map text, 709 areas, the course — on the canvas and in the PDF
alike, its white the map layer's top row (P1). A white-out outside of
any size — a page-anchored shape or a toner saver — may cross the frame
from any side or lie beyond it: it hides only what is outside its shape,
on the canvas as in the PDF (P7, `docs/bugfixes/whiteout-layout.md`). A
plain white-out is a single ring and was never affected.

With `V`: a click selects an object of the scope, topmost first
(`layoutObjectAt`): text, rectangles and images **by their bounds**;
lines and **paths by their outline** — within the handle tolerance (7 px
in page mm) of the path along its curves (`nearestEdge`), a closed path
included, so a press **inside** a closed path is not on it (D16, the
course editor's area rule, `course-editor.md` §5 / D12): it reaches the
object under it, else selects the frame or pans. Text, rectangles and
images are hit by their box **as drawn**, turned (J9). A drag moves the
object (`translateMapObject`, kept on the printable area as drawn by
`constrainMapObjectExtent`: a turned box by its turned extent); a line
object's ends and a text's corners resize (`resizeMapObject` with the
printable clamps; a turned text's drag is taken into its own frame and,
as a turned box's, not clamped), a rectangle's or image's corners resize as
"Transform handles" below; the block moves by its own drag. A click on nothing inside the frame selects the frame; elsewhere
it deselects (not while the distribute view is on, §8 "Distributing
controls": there a click on nothing only drops the picked controls).

**Style fields** (J8; `layout/model.ts` `styleShowOf`, `styleChangeOf`):
the inspector reuses Course mode's style fields (`StyleFields`,
`course-editor.md` §7 "Inspector") under the ids `editor-layout-style-*`.
Every page object has opacity and, unless it is a white-out, blend
(Normal / Multiply); text, rectangles and images add rotation (text
about its anchor, a box about its centre); an image adds flips, width /
height with the aspect lock, the crop and *Cut out graphics below* (J15,
`knockout`: the image cuts the page images below it, course-layer.md
§3.6 "Knockout images"); a rectangle adds width and height without the
lock. Page objects are page
mm, y down, so the fields edit them through a y-negating adapter
(`styleGeometryOf`, `rectOfStyleGeometry`) and the same pure rules as
Course mode (`lib/editor/style-fields.ts`: a default value removes its
key, a size is typed about the centre, a crop moves the box so the
visible pixels stay put). Each commit replaces the whole object: one
`saveLayout`, one undo entry. A typed size is at most the printable
area (an image is scaled down whole, keeping its ratio); a commit that
changes the box or the rotation is then moved back onto the printable
area by its drawn extent (`constrainMapObjectExtent`, the turned box as
validation reads it), so at the margin the page wins over the crop's
"pixels stay put"; opacity, blend and flips move nothing. Turning a fill to white-out (or white-out outside) drops a blend
(`fillModePatch`). The aspect lock is Layout's own (on by default), not
shared with Course mode's.

**Transform handles** (J9; Course mode uses the same module in paper mm since J11, `course-editor.md` §7 "Transform handles"; `lib/editor/transform-gestures.ts`, the
shared module Course mode's images use too, `course-editor.md` §7; mouse
only — Layout's binding is exclusive, so a finger never reaches them,
user answer 5). A selected text, rectangle or image is outlined by its
turned box (`editor-layout-selection`) with a handle on each drawn corner
(`editor-layout-handle`) and a **rotate knob** (`editor-layout-rotate`)
24 screen px above its top edge, on the box's own up. The knob's drag
sets `rotationDeg` from the pointer's turn about the pivot (a box's
centre, a text's anchor, user answer 6) since the press, so it never
jumps; Shift snaps to 15°; 0° removes the key; the result is kept on the
printable area by its drawn extent, as the rotation field. A rectangle's
or image's corner resizes in the box's own frame with the opposite drawn
corner fixed (`resizeBox`, 2 mm a side at least): an image keeps its
ratio while the aspect lock is on (the default) and a rectangle while
Shift is held — Shift inverts the lock, read live during the drag. An
unturned box stays on the printable area with its opposite corner fixed
(a locked one scaled back whole, keeping its ratio) and an unlocked
corner on the 1 mm grid as before (a locked corner is on the diagonal,
not the grid); a turned box's resize is not clamped — validation lists a
corner off the page (`object_outside_page`). Lines and paths get no knob
(user answer 4): see "Rotate and flip a line or path".

**Crop mode** (J9): a double-click on the selected image, or the
inspector's *Crop by its edges* (J11: renamed from *Crop on the page*, the label is shared with Course mode) (`editor-layout-style-crop-mode`, not
shown on a coarse pointer), shows the whole graphic's outline dashed
(`editor-layout-crop-full`) and a handle on the middle of each edge
(`editor-layout-crop-edge`, `data-edge`); the corners and the knob are
hidden and the body still moves the image. An edge drag moves the crop
side under that edge — a flip mirrors which source side that is — while
the opposite side stays, and the box follows so the visible pixels keep
their scale and place on the page (`cropEdge` through `cropChange`:
whole per cent, inside the graphic, at least 1 % and 1 mm a side). One
write and one undo entry per drag; *Reset crop* stays a field. Escape,
*Done cropping*, another selection or a tool leave crop mode, which is
page state and not an undo step.

**Rotate and flip a line or path** (J9): lines and paths store no angle,
so the inspector's buttons (`pages/editor/TransformButtons.tsx`, ids
`editor-layout-transform-*`) bake the change into the vertices and their
Bézier handles about the centre of the path's bounds
(`transformPathOf`): *Turn* by the angle field (`…-angle`, 15° by
default, clockwise as seen), *Turn 90°*, *Flip ↔* and *Flip ↕*; the
result is kept on the printable area by `constrainMapObjectExtent` (one
larger than the area is pinned at its top-left). One write each; a whole
turn writes nothing.

**A selected path** (closed or open — `L` lines are open paths) takes
the course editor's geometry gestures (`course-editor.md` §7 "Editing
geometry"; `lib/editor/geometry-gestures.ts`, shared with `V` in Course
mode) in **page mm**, the space it is stored in (every layout object is
page-anchored since F12). It is drawn as its outline along the curves
(`editor-layout-selection`), a handle per vertex (`editor-layout-handle`,
`data-index`, the focused one `data-focused`) and a grip per Bézier
handle (`editor-layout-grip`, `data-which`). Pressing order vertex →
grip → edge:

| Gesture | Edit |
|---|---|
| drag a vertex | moves it, its handles with it; the vertex kept on the printable area; with the grid on the offset goes in whole millimetres |
| click a vertex | focuses it (no write); `Delete` removes it (`deleteVertex`, down to 3 vertices closed, 2 open; at the minimum nothing) |
| drag a vertex with `Alt` held | moves it like a plain drag, snapped and clamped the same (F18: no handles pulled) |
| drag a grip | the handle moves by the pointer's offset, a mirrored / smooth pair kept; `Alt` held (live) breaks it |
| `Alt`-click a vertex | switches it corner / smooth (`toggleSmooth`: handles retracted, or smooth handles from its neighbours in page mm); an open path's end corner: nothing |
| double-click on an edge, off the vertices | inserts a **smooth** vertex there (`insertAtEdge`: on a straight edge collinear `smoothHandles`, on a curve the split that keeps its shape), focused; with `Alt` a corner |
| drag the edge | moves the whole path (`translateMapObject` / `constrainMapObject`, as any object) |

Each drag is one write and one undo entry, previewed live; a click
writes nothing. The focused vertex belongs to the selected path: another
selection, a click elsewhere, or an undo that leaves it out of range
drops it. The pure edits are `lib/editor/geometry-edit.ts`; the legacy
editor's `insertPolygonVertex` is not used.

Not in D7 / D16 (Pending): Shift-click multi-select, the frame's own
resize handles, edge snapping.

### Shared page objects

A page object can belong to several maps at once (slice K, row K5a;
research `11-layout-model.md` §4; the user's model of 2026-12-07: mark a
page object with the maps it is drawn on, as *Drawn with* marks a course
object). Such an object is a `page_objects` row
([`course-maps.md`](course-maps.md) "Shared page objects"), not a copy
in each map: moving it moves it on every map that draws it.

- **Where it is drawn**: on the maps its scope names (every course or a
  list of courses, the all-controls map, the event's setter maps) that
  print on the paper it is on (the one it was placed on, until it is
  moved, "Left on another paper" below): same size and orientation. A
  title placed on an A4 portrait map is not on an A3 map of a course in
  its scope.
- **Never** on a class's map or on a setter map of one course: those
  keep their own objects.
- **Order**: shared objects are drawn below a map's own objects, among
  themselves by `z` and then by row id. On a map that still reads a
  template (a legacy row), the template's objects are below them.
- **Text** is filled per map: one shared `{course}` shows each map's
  course name.

The rule is one filter in `shared/course-maps/sheet-rows.ts`
(`course-print.md` §5 "Shared page objects"): print and the print job
reach it through `sheetInputForMapRow`, `courseMap.resolveSheet` and
`courseMap.list` through `sharedObjectsOfMapRow`.

#### In Layout mode

Rows K6a and K6b. Layout mode shows a map's shared page objects and
edits them where they are (K6a), and the Selection section's *Drawn
with* chooses which maps draw an object (K6b, "Drawn with" below).

- **Drawn**: the canvas draws the shared ones in their order, then the
  map's own (`layoutRequestOf`, `drawnObjects`), which is what prints.
  On an older map that has not been written yet the objects that came
  from its template are under the shared ones, as that row prints, until
  its first write (§2 "An older map").
- **Listed and checked**: *On this page* lists them after the map's own
  objects, marked *shared*. Layout's own issue list reads them, so a
  shared object off the page is an issue here as it is in the Maps
  list.
- **Selected by its row.** A shared object is selected by its
  `page_objects` row (the seq), not by its body's id: a body keeps its
  id when it is shared and `autoSheets` copies ids, so one page can
  hold a shared and an own object with the same id
  (`LayoutSelection` `{ kind: "shared", id }`). A press on the page
  takes the map's own objects first where they overlap (they are drawn
  on top), then the shared ones; the list's row and `Tab` select too.
- **Edited where it is.** Everything that edits an own object edits a
  selected shared one: a move, the handles, the knob, crop mode, a
  path's vertices, the panel's fields and style fields, the transform
  buttons. Each is **one** `pageObject.update` carrying the whole body,
  no `saveLayout`, and one undo entry that writes the body it replaced.
  The edit is on every map in the object's scope: after each
  `pageObject` write `courseMap.resolveSheet` (every input) and
  `courseMap.list` are refetched.
- **Tokens** (§2 "Version tokens"): a body is never merged. A stale
  token is the editor's refresh notice and the row is read again; an
  undo of an object changed elsewhere is skipped (D6).
- **Delete** (Q16) removes the object from every map that draws it:
  one `pageObject.remove`; the button reads *Delete on all maps*. Undo
  makes it again with `pageObject.create` on the map it was deleted on:
  the same body, scope and `z`, in a new row (a new seq). Earlier undo
  steps of the object follow the new row (`EditorWrites.rowNow`), under
  D6 as any other: each is checked and sent on the token the new row
  was made with, or one this client's own writes reached from it, so a
  step is skipped once anybody else changed the new row, or changed
  the row it replaced before its delete (the new row has their body),
  and the skipped row's other steps go with it. The new row is shown on the
  page it was made on until a read taken after it was made has
  answered; a later read that lacks it is believed (somebody deleted
  it).
- **A refused write** that is not a stale token (the row is gone:
  another setter deleted it) shows the server's message, and the page
  reads again, so the row leaves the page.
- **Copy, paste, duplicate** (Q17): `Ctrl+C` then `Ctrl+V`, and
  `Ctrl+D`, give the shown map an own object (one `saveLayout`); the
  shared row is not touched. `Ctrl+X` is the copy and then the delete
  above.
- **Drawn on n of m maps** (11 §2 item 7): the Selection section says
  on how many of the maps the object's scope names it is drawn
  (`drawnOn`, over `courseMap.list`), and names the maps on another
  paper with their paper, at most three and the rest as a count. It
  counts maps, not courses: a second layout, a part, All controls and a
  setter map each count. A map of the scope without a layout counts as
  not drawn.
- **Ahead of the read**: until a read has this client's write, the page
  shows the write's reply over the read's row, compared by token, so a
  cached read of another map from before an edit does not bring the old
  body back; a removed row is gone on every page (`sharedShown`,
  `layout/shared.ts`).
- **Taken off the courses** (K9b, §9 "In Layout mode"): a template
  loaded onto all courses with Replace answers the ids of the shared
  rows it took off the courses and not what became of each: one only
  the courses drew is deleted, one All controls or the setter maps
  draw is kept with no course in its scope. Until a read from after
  the load has such a row or lacks it, the page reads the row with no
  course in its scope (`withOffCourses`, `SharedOverlay.offCourses`:
  while what the page holds of the row is not newer than the token
  this client knew when the load answered; a row it had never heard of
  is left to the read). So a course's map stops drawing it at once,
  All controls goes on drawing one that names it, and this client's
  own later write of a kept row is believed.
- **Narrowed by a load from the Courses page** (K15b, §9 "On the
  Courses page"): a template loaded onto ticked courses with Replace
  takes shared rows off those courses and leaves them on the others.
  Only the Courses page sends that load, so an editor open in another
  tab is not told, as after any other client's write: it goes on
  showing the row as it read it until its next read, and its next write
  of the row is refused on the stale token (the refresh notice).
- **Only the rows on the page's paper** (K7c). The page shows a shared
  row only while its paper is the page's, as the snapshot has it
  (`sharedShown`'s `paper`). So when the paper or the orientation is
  changed the shared objects leave the page with the change, before the
  write and the next read, as they leave the print; and an undo of the
  change shows them again.
- **Moved to this paper** (K7c, "Left on another paper" below): the
  rows *Move to this paper* moved are shown from the write's reply, on
  the page the move was made on, until a read taken after it has
  answered (as a row this client made). Its undo's reply has them on the
  old paper again, so they leave at once.
- **Maps stored on a device for offline printing** follow the rule they
  have for every layout edit (§7 "Offline"): they print as stored and
  are refreshed when Layout mode is opened and the copy is older than
  30 minutes. An edit of a shared object does not refresh them at once.
- **On a venue box** the writes are forwarded to the cloud
  ([`course-maps.md`](course-maps.md) "Off the cloud"); offline they
  are refused with the box's `CLOUD_UNREACHABLE`, shown on the editor's
  error line, and nothing changes.

#### Drawn with

Row K6b. The Selection section of a page object has the boxes Course
mode has for a course object (`ScopeEditor`, one component for both),
without classes (`editor-layout-drawn-with`). They show on a map that
can draw shared objects (not a class's map, not a setter map of one
course) for a user who may edit. On an older map every own object has
them, the ones that came from its template too (K7a): they are the
map's own in Layout mode.

- ***This map only*** (`editor-layout-drawn-with-this`) is set for one
  of the map's own objects and clear for a shared one.
  - **Cleared** on an own object: one `pageObject.share`. The scope is
    every course, plus the map's own kind when the shown map is All
    controls or a setter map (`firstShareScope`), so the map it was
    made on still draws it. The object keeps its place on the page and
    stays selected, now as a shared row.
  - **Set** on a shared object: one `pageObject.unshare` onto the shown
    map. The other maps no longer draw it; it is the first of this
    map's own objects and stays selected.
- **The scope's boxes** show for a shared object and each writes one
  `pageObject.update { scope }`:
  *All courses* (`-all`); with it clear, a box per course (`-course-<id>`,
  the event's root courses), the list starting from the shown map's own
  course; and, as flags of their own (Q6), *All controls*
  (`-all-controls`) and *Setter maps* (`-setter`).
- **Never on no map**: a box whose clearing would leave the object
  drawn on no map of its paper is disabled (`leavesNoMap`). Delete is
  how an object is removed.
- **Off this map**: clearing the shown map's own course while another
  map still draws the object takes it off this page (Q16); the
  selection goes with it. The page drops the row at once, from this
  client's own reply (`sharedShown`), before the next read.
- **At once**: a box shows what was asked for while its write is on its
  way, and the stored scope again if the write is refused.
- **A share or an unshare holds the page**: until it has answered, no
  gesture, field or key of the page writes (a drag shows and is
  dropped), and the boxes are disabled. Both move an object between
  the map's own objects and the shared rows; a layout write built on
  the page as it was before would put the object back beside the
  shared row, or drop it, if it went out behind the move. In the write
  client both are queued with the sheet's writes
  (`sharePageObject`, `unsharePageObject`), so a `saveLayout` asked for
  right after waits and goes on the token the move returned.
- **On an older map** (K7a, §2 "An older map"; one made on a template
  and not written since) a share or an unshare first stores the map's
  whole layout (`courseMap.saveLayout`), then moves the object on the
  token that write answered: two requests, one undo entry, and no
  refresh notice between them. The API's share takes an object out of a
  legacy row's `objects` column and refuses its template's (below); with
  the layout stored first every object on the page is the map's own and
  the older columns are not written. The undo is the move's alone: the
  map keeps its own layout. When the save is refused (a stale token:
  another setter changed the map) nothing is stored, the move is not
  sent and the page reads again. When the save lands and the move is
  then refused (a venue box that lost its cloud between the two: both
  `courseMap.` and `pageObject.` writes are cloud-owned; or the
  object's row changed elsewhere) the layout stays stored, as after
  any first edit, the object is the map's own where it was and nothing
  is shared.
- **Undo**, one entry each:
  - of a share: `unshare`, and, when the object was not the bottom one
    of the map's own (or came back under another id), one `saveLayout`
    of the layout as it was, so it is where it was;
  - of an unshare: `share` from the same map with the scope it had, and
    one `pageObject.update { z }` back to its place among the shared
    objects when the share put it elsewhere. The row is a new one; the
    old row's earlier steps follow it (`rowNow`, as after an undone
    delete);
  - of a scope change: the scope it had.
- **A skipped undo** (D6) of a share or an unshare, or of any step of
  the object since, also drops the undo steps of the sheet the object
  was shared from or taken back onto, and the other way round
  (`EditorWrites.tiedRows`). An older layout step of that sheet holds
  the object as the map's own, and undoing it past a share that was
  not undone would write the object back beside the shared row. The
  ties reach as far as the object went: shared from one map and taken
  back onto another, both maps' steps go together.
- **An undo or redo of a share or an unshare that fails** for any other
  reason (no network, a box without its cloud, a conflict, the row
  deleted elsewhere) drops the same steps (`UndoLost`): the stack drops
  a step that throws, and the older steps were made on the other side
  of the move. The error line or the notice shows the cause; the undo
  history of that map and that object starts again from there.
- **Built before a move, dropped after it**: a layout write, a share
  and an unshare are built on the page as it was shown. One built
  before a share or an unshare went through (a gesture or a box waiting
  behind an undo of one, a paste waiting for its graphics list) is not
  sent; the box goes back. The count of moves is the page's, not one
  map's, so a write on another map waiting behind such an undo is
  dropped too.
- **The page follows the first write of an undo**: an undo of an
  unshare shows the object as a shared row as soon as the share has
  answered, before the write of its place, so a gesture made if that
  second write fails is built on what the server holds.
- **One scope change at a time from the panel**: the boxes wait for a
  scope write to answer, so two ticks never overlap. (A box ticked
  while an undo of a scope change is on its way is made on the scope
  the box showed.)
- **Ctrl+Z from a box**: a tick box holds no text, so undo and redo
  work while one has the focus (`course-editor.md` §3).
- **On a venue box without the cloud** every one of these writes is
  refused (`CLOUD_UNREACHABLE`): the error line says so, the box goes
  back to what is stored, and nothing changes.

#### Share and unshare

An object changes hands between a map and the shared table in one
transaction (`pageObject.share`, `pageObject.unshare`;
[`course-maps.md`](course-maps.md) API):

- **Share** takes one of a map's *own* objects: out of `layout.objects`
  on a map with its own layout, out of the `objects` column on a legacy
  row. It becomes a row on that map's paper with the scope given, on
  top of the event's shared objects (highest `z` + 1). The body keeps
  its id. The map keeps its form: a legacy row keeps `layout` NULL, its
  template and its overrides; a map with its own layout keeps the rest
  of the layout and its frozen legacy columns.
- An object of a legacy row's **template** is the template's, not the
  map's, and cannot be shared (`PRECONDITION_FAILED`). Once the map has
  its own layout the object is its own and can. Layout mode never asks
  for the first: it stores an older map's layout before it shares
  (K7a, "Drawn with" above), so the refusal is the API's answer to
  another caller.
- **Unshare** names one map that draws the object. The row is deleted
  and the body becomes the *first* of that map's own objects; the
  other maps no longer draw it. If the map's own objects (or, on a
  legacy row, its template's) already use the body's id, the returning
  object gets a new id, which the answer carries.
- **Order on the page**: shared objects are below a map's own, so
  sharing an object puts it below the map's other own objects, and
  unsharing gives it the bottom place among them. Sharing the bottom
  own object of a map with its own layout and taking it back gives the
  print job the map started with.
- **Tokens**: the map gets a new `version` and so does the page
  object row a share makes (an unshare deletes the row). A stale
  `mapBaseVersion`
  is the sheet's `CONFLICT` (`kind: "sheet"`, the map now), a stale
  `baseVersion` of the object is the page object's
  (`kind: "pageObject"`); either way neither table changes. The map row
  is locked first, then the page object row, and each is read under its
  lock, with or without a token: an unshare that waited for another
  writer's edit of the object takes back the edited body, and one that
  waited for its removal is `NOT_FOUND`.

#### Left on another paper

Row K7c (research `11-layout-model.md` §7 Q12). A shared object is drawn
on the paper it is on, so a map that changes paper stops drawing
the ones in its scope. An object is **left on another paper** for a map
when (`leftOnAnotherPaper`, `shared/course-maps/sheet-rows.ts`, the one
rule for the server and the editor):

1. its scope names the map (`pageObjectInScope`: a class's map and a
   setter map of one course are never named);
2. its paper is not the map's;
3. **no map of the event in its scope is on its paper.** Nobody draws
   it where it is.

The third is per object, not per paper (the row's reading of Q12's "no
map of the old paper is left"; decision log): an A4 portrait title for
courses 1 and 2 stays while course 2's map is A4 portrait, and a logo
for course 1 alone can go with course 1's map although other maps are
still on A4 portrait. A map without a layout to read is on no paper and
holds no object.

`pageObject.moveToPaper { map, objects: [{ id, baseVersion? }] }`
(`courses.edit`, 1 to 500 distinct ids) moves the named objects to the
map's paper: each row's `paper` becomes the map's paper key and it gets
a new token. Nothing else of the row changes (body, scope, `z`), so the
object keeps its place in page millimetres from the top left corner,
and the maps on that paper in its scope draw it, in `z` order below
their own objects. **The map's row is not written**, an older map's
neither: the move is not a first write. The answer is `{ moved:
[{ object, from }] }` in draw order, `from` the paper each was on.

- **Checked under lock, all or nothing.** The map's row is locked
  first and its paper read under the lock, then the named rows, locked
  in ascending seq by one statement and read under their locks, then
  the rule above on the event's maps as stored. The other maps are read
  and not locked: a paper change of one of them that commits meanwhile
  gives the result of one of the two orders the two writes could have
  run in. `layout.loadTemplate` locks the shared rows it replaces in
  the same order. A named object that is not left behind for
  this map refuses the whole move (`PRECONDITION_FAILED`, naming the
  object and why: it is on the map's paper already, the map does not
  draw it, or the map that still draws it); so does a stale
  `baseVersion` (`CONFLICT`, kind `pageObject`), an unknown map or
  object (`NOT_FOUND`), a map that never draws shared objects, an
  older map without a template or a map whose stored values do not read
  (`PRECONDITION_FAILED`: it has no paper; `create`, `share` and
  `unshare` answer the same since K7c, where they threw), and an id named twice
  (`BAD_REQUEST`). The client names the rows; the server decides. Both
  procedures run in a transaction of up to 60 s (a call may name 500
  rows, one update each); past it the answer is `TIMEOUT` and nothing
  is kept. (Forwarded from a venue box, a call that runs past the
  forwarder's 30 s is answered there as the cloud being unreachable
  while the cloud may still finish it, as for `layout.loadTemplate`;
  the box's next refresh has the result.)
- **`pageObject.moveBack { objects: [{ id, baseVersion?, paper }] }`**
  is the undo: each row back on the paper given, in one transaction,
  new tokens, the same answer. The paper is a paper key of at most 40
  characters (`BAD_REQUEST` otherwise). It is the one procedure that
  takes a paper from the client; `create` and `share` still read it
  from the map, and `update` cannot change it. **Nothing but the key
  and the tokens is checked**: the rule above is not applied on the way
  back, so the call puts an object on any paper, off the maps that draw
  it too, as a caller with the right to edit can also delete it.
- **In Layout mode**: §2 "Move to this paper". On a venue box both are
  forwarded as every `pageObject.` write and refused without the cloud.

The rule reads the maps as stored, which is off in two cases (Pending):
a class with a stored template of its own that prints its course's
older map on the old paper is not counted as drawing, and a map of a
removed course on the old paper is, although nobody prints it.

## 4. Align map and entry points

**Align map** (08 §4.6 "moving the window is align map as today"): select
the frame, then drag inside it. The sheet moves over the fixed map and the
window centre follows the drag in paper mm (`alignedCentre`), whatever the
window's rotation; the drop writes `courseMap.saveLayout` with the new
centre, and undo writes the old one. The stored centre is the record
the legacy editor kept (it moved the terrain under a fixed sheet; the
record is the same). With nothing selected a drag pans.

**Entry points.** The Courses page's *Edit layout*
(`edit-course-map-<seq>`, the course's first own sheet that has a
template, as Layout's default) navigates to the
editor's Layout mode (`layoutEditorHref`, `lib/editor/layout-href.ts`);
every other map is an entry of Layout's Maps list (§2; K1), the
all-controls sheet its *All controls* entry. A course without a map has
no *Edit layout* link: its map is made by an export (§7) or by Layout
mode's *Create sheet* (§2).
Layout mode is the only editor of a map's layout, and it opens nothing
but maps (K7a). The retired
Maps and Map templates pages redirect (`/maps` → the Courses page,
`/map-templates` → Layout mode, a `?template=` of the old link left out;
`retiredPageHref`, E-pages).
Layout's shown sheet is in the editor's URL (`sheet=` beside
`mode=layout`, F31, `course-editor.md` §1 "URL"), so a
reload reopens it; a sheet that is not the event's gives way
to the selected course's entry and leaves the URL. **`template=` is no
longer a parameter** (K7a): the editor reads an old link's as an invalid
one, as `class=` since K14: it is dropped from the URL and never
written, and the link opens what it would open without it (the selected
course's map; with `view=all` and no sheet, *All controls*; with no
course, *No map selected*). A `sheet=` of another
course than `course=` wins and brings its course; an old link's
`mode=layout&view=all` without a sheet opens *All controls* (K1).
The legacy `MapLayoutEditor` was deleted in E4c, its map preview
`window.png` in E4a (`course-print.md` §10).

**What stays in `course-maps.md`:** the data model (templates, sheets,
overrides), coordinate spaces, validation codes, the Courses page's print
overview ("Where sheets and templates are managed") and the old club
templates.

## 5. Templates by key

Templates by key are how a legacy row is laid out. A row with its own
layout reads none of this, and existing rows get one through the flatten
(§6 "Carrying existing rows over") or through Layout mode's first write
(§2 "An older map"). **Since K7a nothing in the web shows or edits a
template**: the key section, its badge, *Create extra template*, the
two course lists and the Courses page's picker described below are
gone. **Since K7b the server makes no map that is read from a template
and an event's templates are not edited**: every map it makes has its
own layout (§6 "A new map's layout"), and the procedures that created,
changed, copied and deleted a template refused. **Since K17a no
procedure lists or writes an event's template** ("The template writes
are gone" below). What is
left of this section is how an older map is read, and the **anchor**: a
map with its own layout still keeps a valid `template_id` until the
legacy columns are dropped (research `11-layout-model.md` §4 "the anchor
rule"), because an older image reads the row through it. The anchor of
a course's first map, of All controls and of a setter map is the auto
template of its layout's key (`anchorFor`, `course-maps/auto-sheets.ts`),
made on first use as "Created when needed" says; a new part keeps part
1's `template_id` and a second layout its source's, whatever key that
template has; `courseMap.create { templateId }` keeps the template it
names. Nothing of
this image reads an anchor.

Research 08 §4.6: the common case ("every A4 portrait 1:10 000 course
looks the same") is one template, created when first needed; the
uncommon case is an explicit extra template.

**The key.** `map_templates.auto_key` is `<paper>-<orientation>-<scale>`
(`A4-portrait-10000`); custom paper names its size in whole millimetres
(`custom210x297-portrait-4000`), so two custom sizes never share a key
(`templateAutoKey`, `@oxygen/shared/course-maps`). The template writes
derived it for a template made or changed by hand; they are gone
(K17a), and with them the code that keyed such a row and made another
template of its key the auto one. `ensureAutoTemplate` writes the key
on the template it makes, which is the one way a procedure makes a
template row now (a box's mirror, a lease import and a restore still
copy the rows they are given).

**Auto and extra.** Of the templates sharing a key one is the **auto**
template (`is_extra = false`), the others are **extra**; the partial
unique index `map_templates_one_auto_per_key` keeps it at one per event
and key. A template that gets a key is that key's auto template unless
the key has one (then extra). Until K7b a template could also move to
another key (a paper, orientation or scale change) or be deleted, and a
key left without its auto template promoted one of its extras by
**decision (3)** (user 2026-10-31): the one with the most sheets
(`course_maps` rows), ties to the oldest (`created_at`, then `seq`),
`pickAutoTemplate`. No write changes a template's key or deletes a
template any more, so nothing promotes; the rule still picks the
**busiest template** of an event, whose look seeds a new anchor.

**Migration** (`20261103120000_auto_templates`, 09 §5): every existing
template gets its key, and per key decision (3) marks all but one
`is_extra`. No sheet is moved or deleted and **no template is renamed**:
templates keep their names (the key was shown as a badge on the Courses
page and in the Layout inspector until K7a).

**Created when needed.** `ensureAutoTemplate` returns a key's auto
template, creating it named after the key (`A4 portrait 1:10000`; a
taken name gets ` (2)`, …). A new one takes its seed's margin and
appearance, and — when the seed has the same paper and orientation —
its frame, block and objects too; otherwise the frame inside the margin
and the block top right (`defaultTemplateSettings`). The seed is the
event's busiest template. Since K7b this is only how an anchor comes to
be: the map that gets it stores its own layout and draws nothing of it,
so what the anchor carries matters only to an older image that reads the
row through it (it prints the anchor's sizes, and its furniture when
the busiest template has the same page, neither of which the map itself
has).

**The template writes are gone** (K7b refused them, K17a removed
them; research `11-layout-model.md` §5). The router `mapTemplate` is
out of the API with its ten procedures: `list`, `create`, `update`,
`duplicate`, `delete`, `applyToCourses`, and the club's old library's
`listClub`, `saveToClub`, `loadFromClub` and `deleteClub` (§9 names
what replaced those four). `courseMap.update` takes no `templateId`
(`course-maps.md` "API"). A caller of one of the paths, a tab left open
on an older image for one, gets tRPC's unknown procedure (HTTP 404,
`NOT_FOUND`, "No procedure found on path …") and a caller with the old
input a `BAD_REQUEST`; nothing is read or written for either. K7b's
typed refusals (`PRECONDITION_FAILED` from the four template writes,
`CONFLICT` from `applyToCourses` on a map with its own layout) went
with the procedures. Nothing in the web called any of them since K7a,
and no write of a template is queued offline (they were never served
by a box without its cloud, `map-storage.md` §7.2).

What still reads or makes a template row, until K18:

- `ensureAutoTemplate` makes a key's auto template as a new map's
  anchor ("Created when needed" below).
- `courseMap.create { templateId }` reads one for the new map's page
  (§6 "A new map's layout"). No screen sends it; the test fixtures do.
- An older map is read through its template (the reading rule above).
- A venue checkout still carries the rows with the event's maps
  (`map-storage.md` §7.2).

What goes with K17a and what stays for K18 is the row's own reading of
its line in the slice (decision log, "K17a: what goes and what
stays").

## 6. Sheets and class overrides

**Sheet rows** (`course_maps`, 08 §4.6) gain `section_index` (the part
of a course split by map exchanges the sheet prints, `course-layer.md`
§11; 0 for every sheet of a one-part course), `class_id` (an old class row, below; `ON DELETE
CASCADE`) and `props` (a setter sheet's group, §8). A course's **own** sheets have
`class_id` NULL.

**`layout.autoSheets { courseId? }`** (`courses.edit`; 08 §6), idempotent,
in one transaction (60 s timeout); without `courseId` every course of the event:

1. *The course's own maps.* Without one, a first map is made **with its
   own layout** ("A new map's layout" below), its window centre NULL:
   centred on the course (`centerOfControls`), "the first sheet fits the
   course with a margin" (08 §4.6). Paper and scale are the event's most
   common ones and are not chosen per course (a setter decides A3 or
   another scale in Layout mode).
   A concurrent first export of the same key does not fail: the anchor's
   insert is `ON CONFLICT DO NOTHING` and the key's auto template is read
   back.
   **A course none of whose maps has a template** (the templates were
   deleted, which only an older image or a restore does now) gets them
   back, each map by its form: a map with its own layout gets the auto
   template of its layout's key as its anchor, its layout unwritten; an
   older map has nothing to be read from, so it gets the new-map page
   with its own overrides and objects on it, **stored as its layout in
   the same write** (no write leaves a row that is read from a
   template); one whose stored values do not make a layout is left as it
   is. A course with at least one map on a template is not touched.
   **Part maps** (F5; 08 §4.6 "auto-created from the structure"): a
   course split by map exchanges (`course-layer.md` §11; the parts are
   its placed exchange sites plus one, `partCountOf` over the course
   mirror) has one own map per part. A part without an own map of its
   `section_index` gets **a copy of part 1's layout** (research
   `11-layout-model.md` §7 Q10, the user's): the course's first map of
   part 1 that can be read, else its first that can; the objects under
   new ids, the same anchor; with no readable map the new-map page. Only
   the window differs between the parts. When that source is an older
   map it is stored as its own layout first, in the same transaction
   and under its row lock (`writeFlatLayout`, as *Add a second layout*
   does), its frozen columns unwritten, so the copy is whole: the new
   part has part 1's template objects and sizes as its own and prints as
   part 1 does. For part 1 this is a first write of an older map, with
   its two exceptions (§2 "An older map"): where the page also draws a
   shared page object, the template's objects are drawn above it from
   then on instead of under it, and a class with a stored print override
   prints the course's map as it is. Otherwise part 1 prints what it
   printed. Copying an older part 1 whole is the user's pick
   (2026-12-09, against "copy only the page", which would leave part 1
   as it is and give the new part the page without its template's logos
   and texts; decision log, K7b). The new map is named
   `<course> · part n` (part 1 the course's name; the server writes no
   localised name, as *All controls*), window centre NULL (centred on
   the part's controls, `course-print.md` §5.2), `sort_order` after the
   course's other maps. A part map the setter deleted comes back on
   the next `autoSheets` (Export ▾ runs it), never by itself. A map of
   a part that no longer exists (the exchange removed) is **kept**: no
   automation deletes a layout the setter may have edited, and it prints
   the whole course (its `section` is out of range) until the setter
   deletes it. `courseMap.create` writes `section_index` 0; *Add a
   second layout* (K7a, below) copies its source's. (Part maps were
   decided on the user's standing instruction 2026-11-07, for review.)

**A new map's layout** (K7b; research `11-layout-model.md` §7 Q8, Q6;
`course-maps/new-layout.ts` in `@oxygen/shared`, pure). Every map the
server makes has its own layout from its first row: `layout` is set,
`overrides` is `{}`, `objects` is `[]`, and `template_id` is an anchor
(§5). The page is chosen so that the next course looks like the ones
before it:

- **The event's most common course layout** (`mostCommonLayout`,
  `commonCourseLayout`). Counted are the own maps of the event's live
  root courses, parts and second layouts each once, whichever form the
  row has (an older map as the layout it is read as, `readRowLayout`);
  old class rows, removed courses' maps, variants (they have none),
  All controls, setter maps and maps that cannot be read are not. Two
  votes: first the page and the scale (paper, orientation, print scale);
  then, among the maps of that page, the margin, frame and description
  block most of them have, so a block dragged aside on one course does
  not split the first vote. A tie goes to the map with the lowest seq.
- **What is taken**: paper (a custom size too), orientation, scale,
  margin, map frame and the description block whole (its spot, shown or
  hidden, its cell size). **Never** the objects and never symbol sizes
  of its own: page furniture comes from shared page objects (§3) or a
  loaded template (§9), and the sizes are the event's (§10), so a new
  map draws what every map of its paper draws and nothing copied from
  one course.
- **Without any course map**: A4 portrait at the map's scale (1:10 000
  without a map), the frame inside a 3 mm margin and the block top
  right (`defaultTemplateSettings`).
- **Turned to fit** (`newMapLayout`, `fitOrientation`: the controls'
  extent at print scale plus `COURSE_FIT_MARGIN_MM` = 6 mm on every
  side inside the printable area; neither orientation holds it → the
  closer). A course with variation groups is fitted on every site any
  alternative visits. A turned page puts the frame and the block on
  their standard spots inside the same margin, as a paper change in
  Layout mode does (`layoutOnPaper`, §2); the block keeps its
  visibility and cell size.

The creators and what each adds:

| Creator | The layout |
| --- | --- |
| `layout.autoSheets` (a course's first map) | the rule, fitted to the course |
| `layout.autoSheets` (a new part) | a copy of part 1's (above) |
| `layout.autoSheets { allControls: true }` | the rule, fitted to every placed control of the event |
| `layout.setterMaps` | `newSetterLayout` (§8): A4 at the largest standard scale that holds the group, made with its description block shown |
| `courseMap.addLayout` | a copy of its source's (K7a, below) |
| `courseMap.create { templateId }` | the template's page, margin, frame, block and its sizes when they differ from the default, **none of its objects**, with the input's `overrides` and `objects` resolved onto it (`layoutOnPage`: what a legacy row with those values would resolve to); the template is the anchor |
| `courseMap.create` without a template | the rule for its course (every placed control for All controls), with the input's `overrides` and `objects` on it |
| `layout.loadTemplate`, `pageObject` writes | make no map |

`courseMap.create` keeps its input and its answer's shape (the row, now
with `layout` set and empty `overrides` / `objects`); values that do not
make a layout a row may store are `BAD_REQUEST`. It has no caller in the
web; E2E fixtures and API clients use it. A call that makes a map
leaves the maps that exist as they print and does not write them, with
the exceptions this section names: the repair of a course, or of the
all-controls map, left without any template; an older part 1 when a
part is added; and `setterMaps`, which replaces the event's setter maps
(§8).

There is no step 2 any more. **Class sheets are retired** (slice K, K14;
research `11-layout-model.md` §2 item 10: every class of a course prints
the same map). Until K14 every class with `print_scale` or
`sheet_template_id` got sheet rows keyed by `class_id`, re-pointed when
the override changed and deleted when the class stopped overriding or
ran another course. Now `autoSheets` makes no class row and no template
at a class's scale, adds no part row for a class, and neither re-points
nor deletes an existing class row, whatever its class does: the rows
that exist are frozen ("Old class rows" below) and go when the user
deletes them. The answer has no `classSheets`.

**The all-controls map** (`autoSheets { allControls: true }`; E-pages):
the event's one `kind = 'all_controls'` map (named *All controls*,
window centre NULL — centred on the controls), made on demand with its
own layout: the most common course layout fitted to every placed
control of the event ("A new map's layout" above), so it has the
courses' page and none of their furniture unless a shared object ticks
*All controls* (§3). One without a template gets one as a course's map
does (step 1); an existing one is answered (`allControlsSheet`). With
`courseId` too both parts run; `{}` leaves it alone.

**Recalculate** (F10, `layout.recalculateSheet { sheet, baseVersion? }`; 08 §4.6
"can be recalculated; moved items stay fixed until recalculated") refits
an all-controls map to every placed control of the event, or a setter
map to its group (§8), **in the map's own layout**
(`recalculatedLayout`, `course-maps/auto-template.ts`): the scale and
orientation `fitScale` picks on the layout's own paper and margin (its
orientation first); the block on the page's standard spot
(`defaultTemplateSettings`: top right inside the margin), shown or
hidden and sized as it was; the frame kept, or the standard frame inside
the margin when the page turns; the window centre NULL. The symbol sizes
and the objects stay as they are (objects are not moved when the page
turns). A placement of the block that avoids the controls is not
computed (Pending). No template is read, made or re-pointed:
`template_id` and the legacy columns are not written, and the answer's
`templateSeq` is the row's anchor (null when that template is gone).
The answer is `{ seq, version, templateSeq }`: its `createdTemplate`,
null since K7b, left it with K17a. Where the block goes is the user's pick
(2026-12-10, "Back to the standard spot"), against "the block stays
where it was put unless the page turns" (decision log, K4a).
**On an older map** (K7b) the same happens in one write: the row is read
as its own layout (`readRowLayoutOrWhy`), refitted, and stored, so it is
the map's own layout after, with its template's objects and sizes as its
own (as any first write of an older map, §2 "An older map", with its
order exception: template objects that were drawn under a shared page
object are drawn above it after); Show names
of an older setter map moves from `overrides` to `props`; the frozen
columns are not written. Until K7b it re-pointed the row at the auto
template fitted to its sites and stayed a legacy row (research 11 §5's
interim table said "as today"; decision log, K7b). An older map
**without a template**, or one whose stored values do not read, is
refused (`PRECONDITION_FAILED`) and not written: there is nothing to
refit, where it used to be given the busiest template. (An all-controls
map without a template gets its layout from `autoSheets { allControls:
true }`, which Export ▾ runs and which keeps the row's own values; the
refusal says so. A setter map is made again.) It is
a setter view (F4, `course-layer.md` §10.3): it draws every crossing
point and the map-issue points (702), on screen in Layout mode and in
print; a course's sheet (an old class row too) draws only the crossing points its legs
run through.

**Class overrides are retired** (K14). The columns
(`classes.print_scale`, `classes.sheet_template_id` `ON DELETE SET NULL`;
08 §4.4) stay until the drop, and nothing writes them: the procedure
that did, `layout.setClassOverride`, refused every input from K14 and
is gone since K17a (an unknown procedure to a caller); `class.update`
(`manageRace`) never wrote
them. What is stored is still read where "Printing a class" says. They
are cloud-owned and **not journaled**: `class.upserted` leaves both
columns out (`referenceJournal.ts`), since a peer may not hold the
template row. A venue checkout carries them with the class rows and the
templates (G18, `map-storage.md` §7.2; NULL when the exporter sent no
templates).
Nothing in the editor edits them: the Layout inspector's *Classes*
section went with K14. `layout.classOverrides { courseId }` still
answers a course's classes with what is stored and their old class rows
(`sheets`); Export ▾ reads the class list from it (§7). The Courses
page's print overview stays per course: old class rows are left out of
its layout and status columns (SLICES "Decided in this split").

**Printing a class** (`rowForClass`, `@oxygen/shared` `course-maps/sheet-rows.ts`, both
pipelines): a class prints its course's map, and the description header
and `{classes}` name that class only. Two things from before K14 are
still read, because rows and columns made then stay until the drop:

- A class that has old class rows **of the course it runs** prints
  those, as they are (`findClassRows`, `course-maps/routes.ts`). Old
  rows of another course (the class was moved since) are not the
  class's map: it prints its course's sheets. Neither is an old row
  that cannot print (a legacy row whose template was deleted): with no
  printable old row the class prints its course's sheets.
- Otherwise it prints its course's own sheets. On a legacy course sheet
  a stored override still applies: template `sheet_template_id ?? the
  sheet's`, scale `print_scale ??` (with an explicit template) the
  template's. On a course sheet with its own layout (a flat row, K4a)
  nothing of the class is applied: only the header and `{classes}` are
  narrowed (research `11-layout-model.md` §5 interim rules). After the
  flatten (K16a, "Carrying existing rows over") every course row that
  could be read is flat and the stored overrides are read by nothing.

**A second layout of a course** (K7a; research `11-layout-model.md` §2
item 9, §5's last table row). A course usually has one map. Layout
mode's *Add a second layout* (`editor-layout-add-layout`, on a course's
own map) makes another for the same course, for the event that prints a
course on two papers or at two scales:
`courseMap.addLayout { id, name?, baseVersion? }` (`courses.edit`),
which in one transaction, with the source row locked:

- refuses anything but a course's own map: an all-controls or setter
  map is `BAD_REQUEST`, an old class row `PRECONDITION_FAILED` (its
  usual answer, before the token is looked at), a row without a template
  `PRECONDITION_FAILED` (it has no layout to copy and no anchor), an
  unreadable legacy row `PRECONDITION_FAILED` with the reason, a stale
  `baseVersion` the sheet's `CONFLICT`, an unknown id `NOT_FOUND`;
- **makes a legacy source flat first**, with the flatten's own code
  (`readRowLayoutOrWhy`, `writeFlatLayout`, `course-maps/flatten.ts`):
  its template's objects become the map's own copies, and its frozen
  columns are not written. A source with its own layout is not written
  at all, and keeps its token;
- creates the new row **with its own layout**: a copy of the source's
  (paper, orientation, scale, margin, frame, block, sizes of its own if
  it has any, objects under **new ids**), the same course and
  `section_index` (a second layout of part 2 prints part 2), the
  source's window centre, the source's `template_id` as its anchor
  (`course-maps.md` "A map's own layout"), sorted after the course's
  other maps;
- names it `name`, or `<course> 2`, `<course> 3`, …: the first free
  number after the course's maps. The web sends no name: the name is
  the server's, from the map's own course, whichever course the editor
  has selected;
- answers `{ seq, version, source: { id, version } }`.

The new map opens, nested under its course in the Maps list (§2), and
is edited as any map: its paper is its own, so turning it or changing
its scale changes nothing on the first. It is not an undo entry (as
*Add a sheet* was not); *Delete this sheet* removes it. It replaces
*Add a sheet* (`courseMap.create` on the same template), which made a
legacy row. The shape of the procedure and its refusals are the row's
own choice (decision log, K7a).

**A copy of a course with its maps** (slice Q, Q9).
`course.clone { id, name, maps: true }` copies every map of the course
in the clone's transaction (`copyCourseMaps`,
`packages/api/src/course-maps/copy-to-course.ts`), each as *A second
layout* copies one: a map with its own layout, objects under new ids,
the same part, window centre and anchor. Order and names are kept; a map
named after its course (`Blue`, `Blue part 2`) is named after the copy. Unlike
there, an older map that still reads its template is copied as it prints
and is not itself written: nothing of the source changes. Old class rows
are left out. A map that cannot be read, or has no template, refuses the
whole copy (`PRECONDITION_FAILED`, naming the map).

A shared page object that names the course (`page_objects.scope.courses`)
names the copy as well, with a new token, so the copied pages show what
the pages show; one on every course does so already. A variant has no
maps: its copy gets its root's, and one without a centre of its own
stores the centre it has there, over all alternatives (F8). The answer has `maps: [{ seq, version }]`
and `pageObjects` (their numbers). `maps` is off unless asked for, and
the editor's *Clone* does not ask; a venue box refuses it, since maps are
the cloud's (`shared/cloud-ownership.ts`). `objects: true` does the same
for objects on the terrain: `course-layer.md` §8.2.

**Old class rows** (K14; `isFrozenMapRow`, `sheet-rows.ts`: a
`course_maps` row with a class; since K11 the same predicate is true
for a setter row with a course, the other frozen kind, §8 "Old setter
maps of one course", and every refusal below answers both, each named
in its message). Nothing makes one any more, and one
that exists is kept as it was left:

- It is listed (`courseMap.list`, the Maps list under its course, §2)
  and read (`courseMap.resolveSheet { seq }`), with `sheet.classSeq` set.
- It is **read-only at the API**: `courseMap.update` and
  `courseMap.saveLayout` answer `PRECONDITION_FAILED`
  ("This is an old class layout: it can be printed or deleted, not
  changed") under the row lock and before the version token is looked
  at, so a stale token gets the same answer; `courseMap.reorder`
  answers the same for a list that names one. `courseMap.create` takes
  no class, and a share or unshare that names the row is refused as
  before (a class row draws no shared object, §3).
- It is deleted by `courseMap.delete`, as any row, and by nothing
  else. Removing a class or a course sets its `removed` flag and deletes
  no row, so no cascade reaches the old row, and the `autoSheets` step
  that used to delete the rows of a removed class went with K14. The old
  row of a removed class, or of a removed course, therefore **stays**:
  listed (under its course, or in *Other maps* when the course is gone),
  printable by `maps=` only (`?classes=` answers "classes were not
  found" for a removed class), until *Delete this sheet*.
- It prints through `maps.pdf?maps=` and through `?classes=` (above);
  `?courses=` and the unfiltered export leave it out (§7).
- **Without a template** (its template was deleted: `template_id`
  `ON DELETE SET NULL`) a legacy old row cannot be resolved or printed:
  `resolveSheet` and `maps=` refuse it as any template-less legacy row,
  and `?classes=` passes it over: its class prints its other old rows
  of that course that can print, and with none the course's sheets.
  Nothing gives it a template again (`autoSheets` reads a
  course's own rows only). It is still listed and still deleted
  (§2 "An old class row").
- No automation writes it: `autoSheets` and a template applied to
  courses (`mapTemplate`) read a course's own rows only, and
  `recalculateSheet` takes an all-controls sheet or one of the event's
  setter sheets. Its
  template is still a template like any other: editing that template
  changes what the row prints, and deleting it leaves the row without
  one (`template_id` `ON DELETE SET NULL`), as for every legacy row.

This is the row's own choice (decision log, K14: "old class rows are
read-only"), as is leaving the old row of a removed class in place
instead of deleting it (decision log, "K14 spec review"): the production survey of 2026-12-08 found none, so the rule
is for other instances and for restores of older dumps.

**There is no Class view** (K14). It was Course mode drawn through a
class's sheet (08 §5.4: `editor-view-class`, `courseMap.resolveSheet
{ classSeq }`), a preview of the class's own scale and template; with
every class printing its course's map it showed nothing Layout mode
does not. The view, its chooser in the top bar, the `class` action and
`ClassView.ts` are gone; `EditorView` is `course | all | variant |
all-variations`. An old link `view=class&class=<seq>` opens Course view
of its course and both params leave the URL (`course-editor.md` §1
"URL"). A class's map is printed from Export ▾, which lists the
selected course's classes (§7). Listing them there is the user's pick
(2026-12-09, against keeping a Class chooser in the top bar; decision
log, "K14: Class view").

**The sheet key** in the top bar's course-info popover (`editor-stats-sheet`,
`data-key`, `course-editor.md` §2; 08 §5.2 put it in a status bar, P2 moved it):
`1:<scale> <paper> <orientation>` of the shown sheet, in Layout mode.
The map's own scale is not in the popover since P6: it is the
map-info dialog's (`course-editor.md` §2); the phone's peek line shows it
when no sheet is shown.

### Carrying existing rows over

Slice K, K16a; research `11-layout-model.md` §5 "The flatten job", "The
lift". A row made before K7b's release is a legacy row and stays one until
something makes it flat (`course-maps.md` "A map's own layout"): this
command, Layout mode's first write of the map (K7a, §2 "An older
map"), *Add a second layout* on it, or a template loaded onto it (§9). The
command `layout-flatten` does that for every map of an event at once; an
operator runs it once per instance, after the release that carries
both halves of K7 (`docs/migrations/2026-layout-model.md` has the
steps).
`packages/api/src/course-maps/flatten.ts` is the plan, pure;
`flatten-run.ts` reads an event and writes the plan;
`packages/api/src/cli/layout-flatten.ts` is the command.

**What a row gets.** Its layout as it resolves today (`ownLayoutOfRow`,
§9 "Loading a template"): the same function a template load uses, so a
row made flat by either is the same row. Show names of a setter map
moves from `overrides` to `props`. A flat row is never written. A legacy
row without a template stays as it is ("no layout yet"), and so does a
row that cannot be read: one whose stored JSON does not parse, or whose
template's columns give a layout no row may store (a print scale above
1:100 000, a custom paper without both sizes; such a row prints today,
since a template's columns are read as they are, but
`courseMapLayoutSchema` refuses it). Both are named, an unreadable one
with what it fails on (`readRowLayoutOrWhy`), and nothing is guessed. A
template load answers the same for such a row (§9).

**The lift: template objects become shared page objects where that is
exact** (`planEventFlatten`). The event's legacy rows are grouped by the
paper they print on (`paperKeyOf`) and their template's object list as
stored. A group with objects becomes one set of shared page objects (§3)
when it has two or more maps, or when it holds every course that has a
map (so that a one-course event's next course gets the furniture):

- one `page_objects` row per object, on the group's paper, the body and
  its `id` as the template has them, `z` the object's index placed under
  every shared object the event has already (so a map that draws shared
  objects keeps its order: a legacy row draws its template's objects
  under them);
- the scope is exactly the group: `courses: "all"` when the group holds
  every course that has a map (the live root courses; a course added
  later then gets the furniture, as the busiest template gave a new
  course until K7b), else the group's courses; `allControls` when the all-controls
  map is in the group; `setter` only when every setter map of the event
  is;
- the template's objects are left out of each such map's
  `layout.objects`; the map's own objects stay.

**Otherwise the objects are copied** into the map's layout, as a load
does. A map gets copies when a scope that holds it would draw on a map
outside the group, and the rest of the group is still lifted:

| Copied when | Why |
|---|---|
| the map is a class's, or a setter map of one course | no scope names it (§3) |
| the group is one map and not every course | 11 §5: a set of one is the map's own |
| its course (or All controls) has another map on the same paper with other objects | a scope names a course, not a map |
| a map that is flat already is on the same paper and in the scope | the flat map does not draw them today |
| a map that does not parse is on the same paper (by its template's columns) and in the scope | repaired later, it would draw its template's objects and the set |
| a map of its course is left by the run (no template, or it cannot be read), and a class that runs the course has a stored template of its own on this paper | the class prints that map through its own template (`findClassRows`, `rowForClass`; a row that fails on its own template reads through the class's), and the scope would put the set on it too. Counted for every such class, also one that has a map of its own |
| the event's setter maps are not all in the group | `setter` names them all |
| its course is removed or a variant's own, and the scope lists courses | a list cannot name it; `all` reaches it |

The plan is checked before it is used: every map's page objects are
drawn before and after (`flattenDraws`), and a set that would change any
map is given up for copies. That check reads a row as the planner does,
so it guards the scopes and the order, not the reading itself: that the
page, the objects, the sizes and Show names print the same is what the
tests prove with the print's own helpers (Tests). The lifted objects stay on their template,
which no flat row reads: the previous image draws them from there.

**One order can change.** A map whose template objects are copied and
which already draws shared objects (made through *Drawn with* before the
run) had the template's objects under them and has them above
afterwards: a flat row draws shared objects first (§3). The plan and the
dry run name such a map (`reordered`). This is what a load does to a
legacy row too (§9). **Converting such a map and naming it is the
user's pick** (2026-12-09, "Convert it and list it", against leaving the
map unconverted and stopping its event's conversion).

**Overprint sizes** (§10 "Which sizes a map draws"). When every map of
the event that prints has the same sizes of its own and the event has
none, they become the event's (`events.overprint`, as multipliers) and no
converted layout carries them. A map that had its own layout already
with those sizes counts for "the same" and is not written: it keeps them
in `layout.appearance`, draws what it drew, and does not follow a later
change of the event's sizes until *Use the event's sizes* (§10) drops them. A map the run
leaves can still print, and counts: one whose layout no row may store
prints through its template, so at the default sizes (or at other sizes
of its own) it would not print what it printed under the event's new
value, and the value is then not moved (the plan's outcome is
`leftMap`, and each converted map keeps its sizes); with the same sizes
of its own the value moves. A left map may also print for a
class that has a stored override (`rowForClass`). With a stored scale
the class prints an unreadable map through the map's own template when
it reads with the scale replaced: its sizes then count the same way.
With a stored template the class prints a left map through that
template, at sizes the plan does not read, so the value is not moved
while the event has a left course map whose course is run by such a
class. That is wider than the cases where the print would change (a
class that has a map of its own, a map that is unreadable through the
class's template too): holding the value is always safe, each map draws
what it drew. When the maps differ, or the event has a value
already, each map that has sizes keeps them as `layout.appearance`
until *Use the event's sizes* (§10, K7c) drops them. A template's purple is never kept.

**Classes.** A class's old row (K14) is flattened as any row, with
copies. `classes.print_scale` and `sheet_template_id` are not written
and nothing is made from them: a stored override of a class that prints
its course's maps (it has no row of its own for the course it runs, or
none that can print) stops applying when its course's row becomes flat ("Printing a class"
above), and the run names each such class. Whether an instance's class
rows and overrides are converted or dropped is decided at the gate (Q14).

**One transaction per event.** The event's maps are locked in seq order,
then its shared page objects (the order of §9), then the event's row
for its overprint sizes (`FOR NO KEY UPDATE`: `course.setOverprint`
waits, rows that name the event can still be made). Everything is read
under the locks, planned and written. The locks hold the rows that
exist: a map made while an event's transaction runs is not in its plan
(the next run takes it). An event that fails is rolled back
whole and reported, and the run goes on with the next. Running it again
writes nothing: no token moves and no shared object is made. A dry run
reads each event in one snapshot and writes nothing.

**What it never writes:** `course_maps.template_id`, `overrides`,
`objects`, `class_id`, `window_center`, the name and the order; any
`map_templates` row; any `classes` column; any club template. They are
the anchor the previous image reads until the drop (11 §4, §5 risk 2).

**What it reports** (`FlattenEventReport`, printed by the CLI): the maps
by what happens to them, each shared set and each copy with its reason,
the sizes, the classes whose override stops applying, where the graphic
of every image lives (the event's, the club's, another event's, missing),
the event's unused templates that hold objects (reported, not saved
anywhere), and what the guard of the release that stops reading the old
columns (K18) would still refuse. Exit code 1 when an event failed or a
map could not be read.

**Which events.** Every live event that has maps; a removed event only
when it is named (`--event`). Not on a venue box: its rows are the
cloud's mirror and follow at the next refresh.

## 7. Export

**Export ▾** in the editor's top bar (`editor-export`; 08 §5.2, phase-1
entries; `lib/editor/export-menu.ts`), each on an existing route:

| Entry | Route | First |
|---|---|---|
| This sheet (`editor-export-sheet`, Layout mode on a sheet; E-pages) | `maps.pdf?maps=<sheet>` | — (the sheet exists) |
| This course (`editor-export-course`) | `maps.pdf?courses=<course>` — a root's sheets once per variant (F8; label *This course (n variants)*) | `autoSheets { courseId }` |
| This variant (`…-variant`; F8, a root only) | `maps.pdf?variants=<root>:<key>` — the view's variant (Variant view's, or the one Layout mode draws); label *This variant AB · 12* with its assigned runners (`course.variantList.runnerCount`); disabled without a shown key | `autoSheets { courseId: root }` |
| All variations (`…-allVariations`; F8, a root only) | `maps.pdf?allVariations=<root>` — each own sheet once, every alternative in the one purple, for officials (answer 4) | `autoSheets { courseId: root }` |
| One map per runner (`…-courseRunners`; F8, a root only) | `maps.pdf?courses=<root>&copies=runners` — each variant page once per assigned runner, in key order; label with the runners in all; disabled with none | `autoSheets { courseId: root }` |
| Class <name> (`editor-export-class-<class seq>`; one entry per class of the selected course, in `layout.classOverrides`' order, none without a course or for a course no class runs; K14) | `maps.pdf?classes=<class>` — the course's map with that class in the header, or the class's old rows of that course (§6 "Printing a class") | `autoSheets { courseId }` |
| All courses (`…-all`) | `maps.pdf` (every own sheet and the all-controls sheet) | `autoSheets {}` |
| All controls (`…-allControls`) | `maps.pdf?allControls=1` | `autoSheets { allControls: true }` (E-pages) |
| Setter maps (`…-setter`; F10) | `maps.pdf?setter=1` (every setter sheet of the event, §8) | — (generating needs a group count: Layout mode's *Setter maps*; none → the route's "No setter maps found" on the error line; controls in no setter map → its 400 naming them, §8 "Controls added after generation") |
| Make maps available offline (`…-offline`; G17) | no download: stores every map export of the event on this device (`course-print.md` §8.6 "Offline"); the button shows the progress | `autoSheets {}` and `{ allControls: true }` |
| Description sheets… (`…-descriptions`; F11) | opens the dialog (`editor-descriptions-dialog`), then `descriptions.pdf?classes=<seq,…>&copies=&cell=` (`course-print.md` §6.4) | — (no sheet row) |
| IOF XML (`…-iofxml`), Purple Pen (`…-ppen`) | `/api/export/course-data?format=` | — |

So a course without a map exports: its first map is made with its own
layout (§6 "A new map's layout"); so does an event without an
all-controls map.
Without `courses.edit` nothing is created first (no all-controls sheet:
the route's "No maps found" on the error line). The Courses page's
per-course export (`export-course-<course>`) and its export menu's *All
maps* / *All controls* do the same (`course-maps.md` "Where sheets and
templates are managed"); a variant's row has `export-variant-<seq>`
(`?variants=<root>:<key>`) and a root's row `export-all-variations-<root>`
(F8), each ensuring the root's sheets. This sheet is a phase-1 entry 08
§5.2 does not list: the Maps page's *Selected map*, kept so a second
sheet prints alone; on a root's sheet it prints every variant too.

**Where the PDF is made** (G16; `course-print.md` §8.6): every `maps.pdf`
entry above — and the Courses page's exports — goes through
`downloadMapsPdf` (`lib/download-api.ts`; Export ▾ through
`downloadExport`, which recognises a `maps.pdf` URL): after `autoSheets`,
the browser asks `GET /api/maps/:nameId/print-job` with the entry's query
and composes the PDF itself when the device can, else downloads
`maps.pdf`. Selection, order, caps, file name and the error line are the
route's either way (a job error is `maps.pdf`'s message). Description
sheets, IOF XML and Purple Pen are always the server's.

**Offline** (G17; `course-print.md` §8.6 "Offline"): *Make maps available
offline* — here, in the Courses page's export menu
(`course-export-offline`) and in the sync panel — stores the event's
print jobs, their graphics, the faces and the document on the device;
opening Layout mode refreshes them silently (at most every 30 min, no
sheet created). With no network a map entry composes from the stored
job: the `autoSheets` step is skipped, the PDF downloads, and the notice
under Export ▾ (`editor-export-notice`; on the Courses page
`course-maps-notice`) says *Printed offline from the maps stored on
{{time}}*. An export that was not stored says so (*not stored on this
device*) on the error line.

**`maps.pdf`'s selection** (`selectPrintPages`, `course-print.md` §4.6,
§8): one of `maps=<seq,…>`, `courses=<seq,…>` (a variant's seq prints
that key on its root's sheets), `classes=<seq,…>`, `setter=1`,
`variants=<root>:<key,…>` (one root, its live keys; printed in key
order), `allVariations=<root>`; `allControls=1` beside the unfiltered or
alone. `copies=runners` (only that value) with `courses`, `classes` or
`variants`, and `spare=<0–500>` with it. A root's own sheet never prints
as the root. The unfiltered export skips a sheet a variant was given of
its own before F8 (it prints on its root's). 08 §5.2's "variants… · loops
composite" became the four entries above; a loop prints as its variants,
no separate composite (decided on the user's standing instruction
2026-11-07, for review). `autoSheets` of a variant is its root's (it
creates no sheet for a variant); *All courses* ensures roots and plain
courses only; a root's first window is fitted over every alternative's
sites (08 §4.6 "fits the course").

**Description sheets…** (F11; 08 §4.6, §5.2 "descriptions") opens a dialog
(`pages/editor/DescriptionSheetsDialog.tsx`) instead of downloading at
once: classes (`editor-descriptions-class-<seq>`, every class with a
course checked; *All* / *None*), copies (`-copies-count` runners +
vacancies, `-copies-fill` one full sheet, `-copies-n` with a number
1–500), cell size (`-cell`, 5 / 6 / 7 mm, default 6) → *Download PDF*
(`-download`; disabled with no class or an invalid number), which
downloads `descriptionSheetsUrl(…)` — always explicit `classes=`, in class
order — and closes; a route error shows on the dialog's error line
(`-error`). It is a modal like the map-info dialog: no keydown reaches
the editor's shortcuts while it is open, Escape closes only it. The
Courses page's export menu has the same entry
(`course-export-descriptions`) opening the same dialog. Nothing is
created first: the sheets print on demand (`course-print.md` §6.4).

**`maps.pdf?classes=<seq,…>`** (`course-maps.md` API): per class, in the
order asked, its course's own sheets with the header and `{classes}`
naming the class, or, where the class has old class rows of the course
it runs, those rows (§6 "Printing a class"); a class without a course
prints nothing; exclusive with `maps` / `courses` / `setter` (400). `?courses=`
and the unfiltered export print the courses' own sheets only (the
unfiltered one also the all-controls sheet); an old class
row prints through `classes` or `maps`, a setter sheet through
`setter` or `maps` (F10). A course split by map
exchanges prints one page per part (its part sheets in `sort_order`,
F5); *This course* creates the missing part sheets first.

## 8. Setter maps

F10 (08 §4.6 "Setter maps", §5.5, §6 `layout.setterMaps`). A setter map
is the page a control setter takes out: the controls of one area, at a
scale that holds them on A4. There is no Setter view in the top bar
(slice F split, since P2 / P6): a setter map is a **sheet** (Layout mode
shows it as any sheet) and a **Field-mode pick** (`course-editor.md` §9).
Unless stated, what follows was decided on the user's standing
instruction (2026-11-07), for review (README decision log, "F10").

**Rows.** `course_maps.kind = 'setter'` (migration
`20261108150000_course_maps_setter_kind`), `course_id` NULL (**setter
maps are the event's only**, K11; a row with a course is an old setter
map of one course, below), `class_id` NULL,
`section_index` 0, `props` = `setterSheetPropsSchema` `{ setter: n,
controlIds: [controls.id …] }` (`course-maps/schema.ts`), its own
layout with 5 mm description cells (`SETTER_DESCRIPTION_CELL_MM`, 08
"5 mm description cells"; in `layout.description` since K7b, where an
older setter map has `overrides = { description: { cellSizeMm: 5 } }`),
window centre NULL. Written by
`layout.setterMaps` (the groups) and, for a control added afterwards,
`layout.adoptToSetters` (below) only: `courseMap.create` takes no `setter`
kind.

**`layout.setterMaps { groups }`** (`courses.edit`, one
transaction, 60 s): `groups` 1 … 20 (`MAX_SETTER_GROUPS`) and at most the
event's placed sites (else `BAD_REQUEST`; no placed site →
`PRECONDITION_FAILED`). It takes **no course** (K11; research
`11-layout-model.md` §2 item 9, "Setter maps exist for the whole event
only", the user's decision): the input is strict, so a call that names
`courseId` is `BAD_REQUEST` and writes nothing, where an input that
dropped the unknown key would have replaced the event's setter maps for
a caller that asked for one course's. Until K11 `courseId` made setter
maps of that course's sites alone.

1. *The event's sites* (`setterEventSites`), placed ones only: every
   site of the event, its map-issue points included (702 belongs to no
   course; it is what a setter fixes on the way).
2. *The groups* (`groupSites`, `packages/shared/src/course-maps/setter-groups.ts`):
   k-means on paper coordinates (map mm), deterministic — the sites in
   `seq` order, seeds by farthest-first traversal from the lowest-seq site
   (ties: lower seq), Lloyd iterations (≤ 100; a site tied between two
   centroids stays; an emptied group takes the site farthest from its
   centroid among groups of two or more), groups numbered west → east by
   centroid x (then north first), each group's sites in `seq` order. The
   same input always gives the same groups and numbers.
3. *The sheets*: the event's setter rows (`course_id` NULL; an old
   setter map of one course is not one of them and is left as it is)
   are **deleted** and one row per
   group is written — *Regenerate* replaces them (their own edits are
   lost; the UI confirms). Each has **its own layout** (K7b,
   `newSetterLayout`; §6 "A new map's layout"): A4 at the scale and
   orientation the fit below picks for its group, the event's most
   common course layout's orientation tried first and its margin kept
   (3 mm without a course map); its frame and block spot too when that
   layout is the same page, else the standard ones; 5 mm description
   cells; no objects, no sizes of its own. **A new setter map's
   description block is shown** (it can be unticked on the map
   afterwards like any map's, and *Recalculate* keeps what the map has):
   it is the list of that setter's controls. Where the
   common layout shows its block the setter map has it on the same spot
   (on the same page); where the common layout hides it (descriptions
   handed out loose, say) the setter map still shows its own, on the
   page's standard spot (`defaultTemplateSettings`), since a hidden
   block's spot was never looked at. This is the row's own choice
   (decision log, "K7b spec review"); until K7b a setter map took the
   block of the A4 auto template it was made on, which was the busiest
   template's as it was, hidden included, when that template had the
   same page, and the standard shown one otherwise. Its anchor is the auto
   template of that layout's key (§5). It is named `Setter n` (English, as *All controls*),
   `sort_order` after the event's other sheets without a course. A setter map therefore
   draws page furniture only where a shared page object ticks it (§3);
   until K7b it was made on a template seeded with the busiest
   template's look and drew that template's objects.

The answer: `{ sheets: [{ seq, setter, controls: [public control id …] }],
createdTemplates }`.

**The fit** (`fitScale`, `course-maps/auto-template.ts`; 08 §4.6 "compute
scale, orientation … to fit everything on A4"): of
`STANDARD_PRINT_SCALES` = 1:4 000, 5 000, 7 500, 10 000, 15 000, largest
map first, the first scale at which one orientation (the preferred
first) holds the sites' extent at print scale plus `COURSE_FIT_MARGIN_MM`
= 6 mm on every side inside the printable area (§6's `fitOrientation`
rule at each scale); none → 1:15 000 in the orientation that comes
closer. The map's scale is the base map's (1:10 000 without one). Setter
maps do not count for the event's most common layout (§6), and the
busiest template (§5, decision (3)) does not count setter sheets either;
a template only setter sheets use is never it: their fitted keys are not
the event's look.

**What a setter sheet draws** (`sheetInputForMapRow` → `setterSheetInput`,
`@oxygen/shared` `course-maps/sheet-rows.ts`; `course-print.md` §5.2): the all-controls
branch of `resolveMapLayout` (`kind === "setter"` joins it: no layer
change) over the group's sites only — every site by its kind (702 for a
map-issue point, 710 for a crossing point, start, finish), labels by code,
`viewOptions { allControls: true, setterMarks: true }`, no course
structure (an old setter map of one course draws no legs either), the `all`-scoped course
objects; the description block lists the group's control rows in code
order, no IOF header, titled with the row's name, at 5 mm. `courseMap.list`
and `courseMap.resolveSheet` answer `setter { index, controls, unassigned }` (public
control ids in the block's code order; `unassigned` below; null for other kinds), and a
setter sheet is validated against its own window only (its controls are
its group's: no sibling windows).

**Show names** (user 2026-12-07: the event's control names hold the
letters of an advent-calendar course, checked on the setter's map; the
option lives with the setter maps only, for now):
`overrides.controlNames: true` (`courseMapOverridesSchema`, no
migration) on a setter sheet labels each control `<code> - <name>` —
`31 - K` — and a control with an empty name by its code alone
(`course-layer.md` §3.5). `resolveMapLayout` answers `controlNames`
(false on every other kind whatever its overrides hold) and
`resolveSheet` passes it to the view options with each site's name, so
Layout mode's preview, `maps.pdf` and the offline print draw the same
labels (print job version 9, `course-print.md`). The inspector's
checkbox (`editor-layout-control-names`, sheet scope on a setter sheet
only) is one Layout gesture: `courseMap.saveLayout { …, controlNames }`,
which stores the key only when on and only on a setter sheet (unticking
drops it; omitted keeps it), one undo entry. On a map with its own
layout (a flat row, K4a), which every setter map made since K7b is, the
key is `props.controlNames` instead: `saveLayout`'s whole-layout form
writes it there (the first such save carries a legacy row's
`overrides.controlNames` over). *Generate* keeps it: it reads the key by
each replaced row's form, and the new maps have `props.controlNames`
when any replaced map of the event had it. *Move to next setter*, *Add
to nearest setter map* and *Recalculate* keep it; *Recalculate* on an
older setter map moves it to `props` as it stores the map's layout (§6). Since K7a every save Layout mode
sends is the whole-layout form (§2), so a tick or an untick made there
is stored in `props.controlNames` whatever form the row had, and the
box reads the read's `sheet.controlNames` (§1), which is the map's own
key once its layout is stored. Nothing writes `overrides.controlNames`
since K17a: the fields form of `saveLayout`, which did, is gone. It is
still read on an older setter map, and that map's first save carries
it into `props`.

**Moved numbers** (K12; research 11 §2 item 8, §4, §7 Q13). On the
*All controls* map and on the event's setter maps a control's number
can sit where the setter put it, per map: the same control may be moved
on *Setter 2* and not on *All controls*. (A course's own map takes its
numbers from the course, `course-layer.md` §3.5; nothing here changes
that.) What is stored, drawn and printed is K12a; the drag in Layout
mode is K12b ("In Layout mode" below). While the distribute view is on
(K19b, "Distributing controls" below) no number is dragged on All
controls: a click on a number picks its control there.

- *Stored*: `course_maps.props.labelOffsets`, a record from the
  control's uuid to `{ dx, dy }`, the number's centre relative to the
  control in map millimetres, y up (`labelOffsetsSchema`; the key is in
  `setterSheetPropsSchema` and `allControlsSheetPropsSchema`). No key =
  no moved number, and a stored record that does not parse reads as
  none (the rest of the props, a setter map's group among it, still
  reads). No migration: `props` is the row's JSON column.
- *Drawn*: `labelOffsetsOfRow` reads the key of an all-controls or
  setter row and `sheetInputForMapRow` hands it to `resolveSheet`, which
  puts the entries of the sites the sheet draws in
  `viewOptions.labelOffsets` (`course-print.md` §5.1); `derive` places
  such a number where the offset says, without a leader, and the placer
  keeps the other numbers clear of it (`course-layer.md` §3.5). So
  `maps.pdf`, the print job and the offline print agree; the job's
  version is 11 (`course-print.md` §8.5). With *Show names* the
  position is the centre of the whole text, `31 - K`.
- *Written*: `courseMap.saveLayout`'s whole-layout form takes
  `labelOffsets`, a record from the control's public id (as text, the
  id `sheet.setter.controls` lists) to `{ dx, dy }`, each within
  ±10 000 mm. Omitted, the stored record stays. Given, it replaces the
  map's whole record: `{}` drops the key. A key that names no control of
  the event is left out, not refused, since a control deleted elsewhere
  between the read and the write must not fail the save. A map of a
  course ignores the field, and so does a setter map whose `props` do
  not read (it has no group and draws no control); an old setter map of one course and an old
  class row are refused as for every write (§6 "Old class rows", "An
  old setter map of one course"). The token and the row lock are the
  save's own, so a stale `baseVersion` leaves the record as it was.
- *Read*: `courseMap.resolveSheet` answers `sheet.labelOffsets` in the
  same form (public ids): every stored entry whose control is still in
  the event, drawn on the map or not, so sending the answer back changes
  nothing. `{}` on every other kind.
- *What keeps it*: *Move to next setter* and *Add to nearest setter map*
  rewrite `props` through the schema and keep each map's record as it
  is; an entry does not follow its control to the other map, and is not
  pruned from the one it left, so a control moved away and back finds
  its number where it was. *Recalculate* keeps the record (the window
  moves, the offsets are relative to the controls). A loaded template
  replaces the layout and never `props` (§9), so the numbers stay.
  Dragging the control itself in Course mode takes its number along.
- *What loses it*: *Regenerate* (the rows are new and their groups are
  others, Q13). A deleted control's entry is dead weight until the next
  save that sends the field.
- *In Layout mode* (K12b). On the shown *All controls* map or event
  setter map, for someone who may edit (`courses.edit`), a press on a
  control's number selects it (`LayoutSelection`
  `{ kind: "number", id }`, the control's public id) and a drag moves
  it. Not on a course's map (a press there is the frame's or a pan, as
  before), not on a frozen row (§6), not while a template is previewed
  (§9), and not by touch (Pending).
  - *The press order*: the selected object's handles, the map's own
    page objects, the shared ones, the control description, then a
    number, then the selected frame's align drag. So a number under a
    page object or under the block is not reached; one inside the
    selected frame is, since the number is asked before the frame.
    The target is the viewer's own hit test (`ToolPointer.target`,
    `course-editor.md` §6): the number's text and its leader.
  - *The drag* keeps the point of the number that was pressed under the
    pointer, so nothing jumps on the first move. The number's centre is
    kept inside the map frame (`clampPagePoint`), there is no grid, and
    the stored offset is rounded to 0.01 mm. While it is dragged the
    canvas draws the number where it would land (the request's
    `labelOffsets`, `course-layer.md` §5); on release there is one
    `courseMap.saveLayout` with the map's whole record and one undo
    entry, through the same `commit` as every Layout mode write: it is
    queued behind a sheet write still in flight, and while the page is
    held for a share, an unshare, a load or a *Save back* it is dropped
    as every gesture is (Pending "The page waits for a share or an
    unshare"; the number springs back and nothing is written). *Reset
    position* goes the same way.
    `Escape` during the drag writes nothing. A press without a move
    selects and writes nothing.
  - *The record sent* is the read's `sheet.labelOffsets` with the one
    entry changed (`LayoutSnapshot.labelOffsets`, `withLabelOffset`):
    entries of controls the map does not draw now (a control that went
    to another setter map) are sent back as they were, so a drag never
    drops another number's place. Every whole-layout save of such a map
    sends the record; on every other kind the snapshot's record is `{}`
    and the server ignores it.
  - *On the canvas* the selected number is outlined
    (`editor-layout-number`, `data-id`, a dashed UI-layer line as a
    selected page object has): the box the placer reserves for the
    text (`labelBoxSize` of the text at the canvas's number em, which
    the worker reports as `metrics.numberEmMm`), so the mark is around
    the digits and never over them. Nothing of the page's chrome floats
    over it. `Tab` does not reach a number
    and `Delete` does nothing to one.
  - *In the panel* the Selection section names it (*Number 31*, with
    *Show names* *Number 31 - K*; `editor-layout-number-name`,
    `data-number-id`, `data-moved`) and has **Reset position**
    (`editor-layout-number-reset`): the entry is removed, the number
    goes back to where the placer puts it, one write and one undo entry.
    The button is always in place and is disabled while the number is
    not moved. **Reset per number is the user's pick** (2026-12-10,
    "Reset position, per number", the option built as recommended
    before he answered; the others on the card were one reset for the
    whole map, and none).
  - *When the number is gone* (its control moved to another setter map
    or was deleted elsewhere, or another map is shown) the selection is
    dropped. Layout mode reads where the numbers are from what its own
    canvas drew (`MapViewer.onCourseInfo` in Layout mode's editor
    props), so the mark and the drag follow a number the placer moved
    aside for another.

**Move to next setter** (`layout.moveToSetter { controlId, sheet }`; 08
"a manual 'move to next setter' click"): the control (public id) leaves
the event's setter sheet that holds it and joins `sheet`; the rows
written get a new version and their windows stay (08 "moved items stay fixed
until recalculated"); the same sheet is a no-op, a control in none of the
event's setter maps `BAD_REQUEST`, a sheet that is not a setter's
`NOT_FOUND`, an old setter map of one course `PRECONDITION_FAILED`
(below). The client picks *next* (`nextSetterSheet`,
`lib/editor/setter-maps.ts`): the following sheet in setter order, the
last one's next the first. One undo entry (undo moves it back to its
sheet); the versions it answers are seeded for the rows written. Since
K19a it runs on the rule and the write of `assignToSetters` (below).
What changed with that, all of it for data or calls the screens do not
make:

- a sheet whose stored group cannot be read is refused
  (`PRECONDITION_FAILED`, naming the map) where the move wrote an empty
  group 1 over it and so lost that map's setter number, *Show names* and
  moved numbers;
- a control that two of the event's setter maps hold (older data, or a
  row edited by hand) leaves both, where it left the first only; sent
  to one of the two it leaves the other, which is then the `from` and
  the one row written (it was a no-op);
- two controls with one public id: the one whose code it is, else the
  first by seq (`byPublicId`), where the move took whichever its read
  gave first;
- the sheet is looked at before the control: a sheet that was replaced
  or cannot be read is answered before an unknown control (`NOT_FOUND`)
  or a control in none (`BAD_REQUEST`);
- a sheet number beyond what the column holds is `BAD_REQUEST` (it
  failed in the query);
- the rows are written in seq order, so the row joined can have the
  lower of the new versions.

Its answer is `{ from, to, sheets }` as before: the rows written (the
sheets it left, then the one it joined), or the sheet alone with its
present version when nothing was written.

**Assign to setter maps** (`layout.assignToSetters { moves: [{ sheet,
controls }] }`, `courses.edit`; slice K, K19a). The user asked on
2026-12-11 for a way to give several controls to another setter map at
once, where the groups could be reshaped one control at a time only; the
call and its shape are the plan's. Any
number of controls go to any of the event's setter maps in **one
write**: each move names a setter map (its seq) and the controls (public
ids) that join it; `sheet: null` is *no setter map*. No screen offers
`null`; it is what an undo needs for a control that was in none.

- **The rule** (`assignControls`, `@oxygen/shared`
  `course-maps/setter-groups.ts`, pure): a control named leaves **every**
  setter map of the event that holds it and is put **last** in the group
  it joins. A control already in the map named, and in no other, is not
  moved. A move whose sheet is not one of the groups given to the rule
  is left out whole (the server refuses such a call before the rule
  runs; a screen that plans a move from a list it read earlier must not
  take controls out of their maps for a map that is gone). A map may be left with no control (a single move could empty
  one already): it stays in the list, is read, prints a page without a
  control, and no check reports it; the setter deletes it.
- **What is written.** Only the rows whose group changed, each with a
  new version, in seq order: `props.controlIds` and `version`, nothing
  else (the group is put into `props` as stored, so a key the schema
  does not know stays too). The windows and layouts stay (08 "moved items stay fixed until
  recalculated"; the user's pick of 2026-12-11 for the screen that
  follows, "Stay, and offer Recalculate"), and so do *Show names* and
  each map's moved numbers: an entry neither follows its control nor is
  pruned, as for a single move ("Moved numbers" above). A map whose
  stored group does not read holds nothing and is never written.
- **The input** is strict and bounded: 1 to `MAX_SETTER_GROUPS + 1`
  moves (every setter map there can be, and none), 1 to 2000 controls
  in a move (`MAX_ASSIGNED_CONTROLS`), a sheet named once and a control
  named once in the whole call (either twice would make the order of the
  moves decide where a control ends), a sheet number the column can
  hold (up to 2 147 483 647), positive whole numbers. Anything else is
  `BAD_REQUEST` before a row is read.
- **Refused, with nothing written** (one transaction: a call with one
  good move and one refused move writes neither): a sheet that is not one
  of the event's setter maps, `NOT_FOUND`; an old setter map of one
  course, `PRECONDITION_FAILED` (below); a setter map whose stored group
  cannot be read, `PRECONDITION_FAILED`.
- **A control the event does not have** (unknown, or removed) is left
  out and answered in `skipped`, and the rest move: a control deleted
  elsewhere between the editor's read and the write must not fail a
  move of forty others (as a moved number's key, "Moved numbers"). Two
  controls with one public id: the one whose code it is, else the first
  by seq (`byPublicId`, `label-offsets.ts`). A control without a
  position is a control like any other here: no map draws it, and
  nothing in this call looks at positions.
- **The answer** `{ sheets: [{ seq, version }], moved: [{ controlId,
  from, to }], skipped }`: the rows written by seq; each control that
  changed map in the order named, with the map it was in (when two
  held it, the first by seq that is not the one it joins; `null` =
  none) and the one it is in; the ids
  left out. **The undo is the answer turned round**
  (`inverseAssignments`): every moved control back to its `from` in one
  call, which restores the groups as sets (a control comes back last in
  its group, and the group's order is no part of what a setter map
  draws or prints: the block is in code order).
- **No version token** goes in, as for `moveToSetter`: the group is
  rewritten from the row as read under the lock, and nothing else of the
  row is. The All controls map stores no group, so its print job is the
  same before and after.

**Distributing controls** (K19b, K19c; `pages/editor/layout/DistributeSection.tsx`,
`layout/bindings.ts` `distributeShapes`, `lib/editor/setter-maps.ts`).
The screen for `assignToSetters`: on the *All controls* map every
control shows which setter map holds it, controls are picked on the map
and sent to a setter map. **Where, how a control shows its map, and
what happens to the windows are the user's three picks of 2026-12-11**
(decision log, "K19: …"): Layout mode on the All controls map; a
"Colour ring and setter number"; the windows "Stay, and offer
Recalculate". Everything else below is the plan's or the row's own.

- **The view.** *Distribute controls* (`editor-layout-setter-distribute`,
  `aria-pressed`; a working name, the user left naming for later) is in
  the Maps list's *Setter maps* group, under *Generate*. Pressed, it shows
  the *All controls* map with the view on; pressed again, or Escape with
  nothing selected, turns it off, and so do any other map picked in
  the list and leaving Layout mode. The view is page state: off at
  first, never in the URL. For who may edit the button is always in
  place, disabled with its reason as its title while the event has no
  setter map ("Generate setter maps first") or no All controls map
  ("Create the All controls map first"). While the setter tools are
  held (the template gallery, a share in flight) it is disabled as the
  group's other buttons are, without a reason of its own: its title
  then says what it does. A reader has it once the
  event has a setter map (`setterToolsOf` `distribute`), to look at the
  groups.
- **On the map** (UI layer only: nothing of it is printed, stored or
  part of the print job). Every control the canvas drew
  (`MapViewer.onCourseInfo`) has a **ring** in its setter map's colour,
  lightly filled, a little outside its own circle
  (`editor-layout-setter-ring`, `data-id`, `data-setter`), and the
  **setter number** on a disc of that colour at the right end of the
  control's code (`editor-layout-setter-number`, `data-text`; the code
  stays where it prints; the number reads level on the screen on a map
  with a meridian tilt). A control in no setter map has a dashed grey
  ring and a dash. Eight fixed colours by setter number
  (`SETTER_COLOURS`; the ninth map takes the first's again, and the
  number tells them apart), none of them the overprint purple. While the
  view is on, each setter map's entry in the Maps list carries its
  colour (`editor-maps-entry-swatch`). **One map emphasised** (K19c):
  a click on a row's name in the panel section (below) fills that
  map's rings more strongly and draws every other ring, the grey ones
  too, as a thin outline (`data-emphasis="on"` / `"off"` on the ring,
  absent while no map is emphasised; `emphasisOf`; a control that two
  setter maps hold is on for either). The discs, the picked ring and
  picking are unchanged, and nothing is sent. The disc's radius is 8 px at
  working zooms, 2.2 mm of the map when the page is zoomed out, and
  never under 5.5 px (`setterBadgeRadiusPx`).
- **Picking.** A click on a control, on its circle or on its number,
  picks it alone (again: nothing); Shift-click adds one or takes one
  out; a click on nothing, and Escape, drop the picked controls, and a
  Shift-click on nothing keeps them (a miss does not lose a long pick).
  **The lasso** (K19c; the gesture of Course mode's lasso,
  `course-editor.md` §6, with two differences named below): a
  Shift-press on anything but a ringed control, held and dragged, draws
  a free outline (`editor-layout-lasso`, a closed dashed line in the
  selection's colour, since Course mode's blue is the first setter
  map's), and the release **adds** every ringed control whose centre is
  inside it (even-odd, `pointInPolygon`) to the picked ones
  (`lassoedControls`), where Course mode's lasso replaces its selection:
  Shift means "add" in this view. Every ringed site counts, whatever it
  draws. Fewer than three points (which is what a Shift-click on
  nothing is), nothing inside, Escape and the pointer leaving the map
  add nothing and keep what was picked; after an Escape in the middle
  of a lasso the page's own Escape step runs as for every drag (§2
  "Keys"): it drops the picked controls, and with none picked it
  turns the view off. A Shift-press on a ringed
  control or its number is still a Shift-click, and a drag from it
  pans. Handles, page objects and the block take the press first; an
  armed tool and a reader have no lasso. The lasso sends nothing. While
  the view is on the binding takes **no align drag** either, whatever
  is selected.
  `Tab` moves the selection to a page object as always, which drops
  them too. A picked control wears a black ring outside its own
  (`editor-layout-control-selected`). The selection is
  `{ kind: "controls", ids }` (`editor-layout-selected`
  `data-kind="controls"`, `data-count`; the Selection section says "n
  controls"). A press on a control starts no drag, so a drag from one
  pans. While the view is on **no number is dragged** ("Moved numbers"
  above): a click on a number means its control here, and the binding
  takes no press on a number while it is given the view. A click on
  nothing does not select the frame, so a stray click cannot arm *align
  map*. Delete does nothing to picked controls. A reader's click picks
  nothing. Page objects and the block are pressed as always.
- **The panel section** *Setter maps* (`editor-layout-distribute`),
  before Paper while the view is on (so first in the panel, but under
  the graphics library while `I` is armed and under a template's edit
  session, §2 "Inspector"): a row per setter map of the
  event (`editor-layout-distribute-row`, `data-sheet`, `data-setter`,
  `data-count`: its colour, its name, how many controls it holds) with
  **Move here** (`editor-layout-distribute-assign`), and a line for the
  controls in no setter map (`editor-layout-distribute-unassigned`,
  `data-count`). The button is always in place, disabled with the
  reason as its title: nothing is picked, or every picked control is in
  that map and in no other already (`moveHereOf`; a control that two
  setter maps hold, an old fault of stored groups, can be sent to
  either, and the move takes it out of the other). K19c: the row's
  **name is a button** (`editor-layout-distribute-name`,
  `aria-pressed`) that emphasises that map on the map; pressed again,
  or another row's name, drops or moves the emphasis. It is page
  state, gone with the view and with the map (a *Regenerate*), and has
  no Escape step of its own. A reader sees the rows, the names'
  emphasis and the lines below, without *Move here* and *Recalculate*.
  The section's explanation is behind its info button.
- **A map that no longer fits** (K19c). That the windows stay after a
  move and *Recalculate* is offered is the user's pick ("Stay, and offer
  Recalculate"); where the offer sits, when it shows and how it asks
  are the plan's and the row's. A row whose map has controls outside
  its frame, as `courseMap.list` reports them (the row's
  `control_outside_frame` issues, `course-maps.md`; counted, not named:
  the issue carries the control's uuid and an English message), has
  `data-outside="n"`, a line *n controls are outside the map's frame*
  (`editor-layout-distribute-outside`, `data-count`) and, for who may
  edit, **Recalculate** (`editor-layout-distribute-recalculate`,
  `data-armed`). The line shows whenever the list reports it, whatever
  caused it; a row without such a control has neither line nor button.
  (A refit of a group that does not fit the paper at 1:15 000 leaves
  the line and the button: `fitScale` stops there.) The list is read again
  after every move, undo and redo, so the count follows them. The
  refit has no undo and the map is not the one on the screen, so the
  button **asks by a second click** (`recalculateClick`): the first
  click arms it (*Click again*, in the same box, so nothing beside it
  moves), a later click sends, the second click of a double-click
  never confirms, and a held key does not repeat. It is armed on what
  the row said: every move, undo and redo of a move, a count that
  changed or a line that went for another reason (*Add to nearest
  setter map*), a click on another row's *Recalculate* and leaving the
  view disarm it. Sent, it
  is the Paper section's write, one function for both
  (`recalculateSheetWrite`, "Recalculate a setter sheet" below): one
  `layout.recalculateSheet { sheet }`, no token, queued with the row's
  writes, the answered version adopted, the lists read again, **no undo
  entry**. Disabled while a move or a refit sent from the section is
  on its way and while the setter tools are held. After a refit sent
  from the row, when its line and button go, the focus goes to the
  row's name if it would otherwise be nowhere. An undo of the move after a refit
  can leave the old group outside the refitted frame; the row then
  says so again. The Paper section's own *Recalculate* still sends at
  the first click.
- **The result line** (K19c; `editor-layout-distribute-result`,
  `role="status"`, `data-sheet`, `data-moved`, `data-skipped`), under
  the rows: after *Move here*, how many controls the server moved to
  which map and, when any were left out, how many no longer exist. The
  counts are the answer's (`moved`, `skipped`), not the selection's.
  The next move replaces it (a move that fails leaves none), that
  move's undo drops it, its redo shows it again, and it goes with the
  view and with the map it names. An answer with nothing moved and
  nothing left out shows no line.
- **Move here** sends the picked controls that are not in that map
  alone already in **one** `layout.assignToSetters`, adopts the
  versions it answers (`adoptOwn`), reads the list again, and records
  **one undo entry** built from the answer's `moved`
  (`inverseAssignments`): undo sends every control back to where it was
  (to no setter map for one that was in none), redo sends the same move
  again. The undo is rebuilt from **the last answer**, the redo's when
  there was one: a control that a step without an undo entry moved
  between an undo and a redo (*Add to nearest setter map*) goes back to
  where the redo found it. A control that two setter maps held goes
  back to the first of them only (K19a, "Assign to setter maps"). A
  move the server made nothing of (every control skipped) records
  nothing. The controls
  stay picked after the move. The setter maps' windows stay (a setter
  map without a stored centre still centres on its group, as before:
  its scale and orientation stay); the row of a map that no longer
  fits says so ("A map that no longer fits" above).
- **Kept as they were**: *Move to next setter* in the shown setter
  map's list, *Add to nearest setter map*, *Generate* / *Regenerate*.

**Controls added after generation** (CRS-002, review D5: no silent
auto-assign). `layout.setterMaps` writes the groups once; a control
created afterwards is in none of them and would print
on no setter map. An event with setter maps whose placed sites
(`setterEventSites`) are not all in a group is **flagged**, never fixed on
its own. The check is the event's alone since K11: an old setter map of
one course reports nothing, is never flagged and never blocks a print
(the row's own choice, decision log "K11: …").

- `courseMap.list` and `resolveSheet` answer `setter.unassigned` (public
  control ids, ascending; the same on every setter sheet of the event,
  `[]` on an old setter map of one course), and
  `list` adds the validation issue `setter_unassigned` to each of the
  event's setter rows (`valid: false`). An event without setter maps reports
  nothing.
- `maps.pdf?setter=1` and `print-job?setter=1` answer **400** `N controls
  are in no setter map: 87, 91. Add them in Layout mode (Setter maps).`
  Printing by `maps=` seqs is not blocked (Pending).
- `layout.adoptToSetters {}` (`courses.edit`; same lock as
  `moveToSetter`; no course and a strict input, as `setterMaps`) adds each such site to the event's setter map whose
  group centroid (the mean of its placed members) is nearest
  (`nearestGroupIndex`, `setter-groups.ts`; a tie goes to the lower setter
  number, an empty group is skipped unless all are empty), bumps the
  changed rows' versions and answers `{ sheets: [{ seq, version, added }] }`.
  The windows stay until *Recalculate*, as for *Move to next setter*.
- Layout mode shows the warning in the Maps list's *Setter maps* group
  (`editor-layout-setter-unassigned`, `data-count`: the count and codes;
  "In the Maps list" below)
  and, with edit rights, **Add to nearest setter map**
  (`editor-layout-setter-adopt`; not an undo entry, like Generate);
  Field mode shows the same line, read-only
  (`editor-field-setter-unassigned`), when a setter map with unassigned
  controls is picked.

**Recalculate** a setter sheet (`layout.recalculateSheet`, §6; from
the Paper section of the shown setter map and, since K19c, from the
row of any setter map in the distribute view, "A map that no longer
fits" above): refitted
to its group as the all-controls map is to every control, in the map's
own layout: scale and orientation, the window centre NULL, the block on
the page's standard spot at its cell size. An older setter map is stored
as its own layout by the same write (§6).

**The locks.** `setterMaps`, `moveToSetter`, `assignToSetters` and
`adoptToSetters` first
take the event's own setter lock (`lockEventSetterRows`: a
transaction's advisory lock, `pg_advisory_xact_lock(hashtext(
'setter-maps:<event id>'))`, released at commit or rollback), so two of
them on one event queue **also while the event has no setter map**: of
two first *Generate*s the second waits, reads the first's rows and
replaces them, and a mover that waited for a *Regenerate* reads the new
rows and answers `NOT_FOUND`, since the map it named was replaced (all
four run with the generator's 60 s, so a mover that waits is not cut
off at the default 5 s). Two `assignToSetters` at once run one after the
other, so neither writes a group it read before the other's write. Then they lock the event's setter rows in one statement (`WHERE
"kind" = 'setter' AND "course_id" IS NULL ORDER BY "seq" FOR UPDATE`),
which is what a writer of one of those rows waits for (`saveLayout`,
`update`). K11: until then the two movers locked every setter row of
the event in no stated order and the generator none.
`moveToSetter` and `assignToSetters` read the sheets they were given
before they lock anything (`lockedSetterState`) and refuse an old setter
map of one course there (nothing writes the ids that make a row
frozen), so they never lock a row outside the event's own. Under the
lock each sheet named is looked up again among the event's rows, and
its group must read.

**Old setter maps of one course** (K11; research `11-layout-model.md`
§5, "Setter maps of one course: **Freeze**: rows stay as list entries
`<course> · Setter n`, read-only and deletable, printable through
`?setter=1`; generation becomes event-only", and §7 Q18, a default the
user did not object to: "read-only (they print as they are) and
deletable"). A row of kind `setter` with a
`course_id` was made by `layout.setterMaps { courseId }` before K11.
Nothing makes one any more and nothing converts one. It is **frozen**
as an old class row is (§6; `isFrozenMapRow` is true for a row with a
class and for a setter row with a course, and `frozenKindOf` says which:
`"class"` first when a row is both; `@oxygen/shared`
`course-maps/sheet-rows.ts`, read by the API and the editor alike):

- **Read and printed as before.** `courseMap.list` and `resolveSheet
  { seq }` answer it with `setter { index, controls, unassigned: [] }`
  (its `index` and controls from its own `props`); `maps.pdf?maps=` and
  `?setter=1` print it (§7's order: by course seq, so before the
  event's own, which have no course and print last);
  `?courses=` and the unfiltered export leave it out as they leave every
  setter map out.
- **Every write refuses it**, `PRECONDITION_FAILED` naming it ("This is
  an old setter map of one course: it can be printed or deleted, not
  changed"; `frozenRow`, `course-maps/frozen-row.ts`, which names an old
  class row in the same sentence), whatever version token came with
  the call: `courseMap.update`, `saveLayout`, `addLayout`
  and `useEventSizes` under the row lock and before the token is looked
  at; `layout.loadTemplate { target: { map } }` (§9) before it locks
  the row (nothing writes the ids that make a row frozen, so the read
  needs no lock, and the lock is where a stale token is answered);
  `courseMap.reorder`, which takes no lock and no token, for a list that
  names one; and, new with K11, `layout.recalculateSheet` and
  `layout.moveToSetter` (as the sheet moved to; as the sheet that
  holds the control it is never looked at: the movers read the event's
  setter rows only, so a control that only an old row's group holds is
  "in none of these setter maps", `BAD_REQUEST`); and since K19a
  `layout.assignToSetters` for a move that names one, with its other
  moves unwritten (a control an old row's group holds stays in it,
  whatever map of the event it is assigned to).
  `pageObject.create`, `share`, `unshare` and `moveToPaper` refuse it
  already (§3: no scope names it). The record says read-only and names
  no procedure: that the API refuses these writes, as it does for an
  old class row since K14, is the row's own choice (decision log,
  "K11: …"), since a row that no screen can edit should not be editable
  by a call either.
- **Deleted** by `courseMap.delete` as any map.
- **Left alone by the rest**: `layout.loadTemplate { courses: "all" }`
  reads maps of kind `course` only, `layout.saveAsTemplate` reads it and
  is not refused (a save writes the library, not the map), the flatten
  (§6 "Carrying existing rows over") still gives an older one its own
  layout, and no check constraint is added (a restore of an older backup
  must still load).
- **In Layout mode** (§2 "An old setter map of one course"): listed
  under its stored name with the tag *old setter map*, shown as it
  prints, with *Delete this sheet* and *Export ▾ → This sheet* and
  nothing else.
- **Field mode's picker** (`course-editor.md` §9) offers the event's
  setter maps only. Until K11 a course's setter maps were offered while
  that course was selected (the row's own choice, decision log).

The production survey of 2026-12-08 found no setter map of either kind,
so no instance is known to hold such a row.

**In the Maps list** (K11; `pages/editor/layout/SetterSection.tsx` holds
the two parts, `MapsList` shows them, §2 "The Maps list"). The
*Setter maps* group (`editor-maps-group-setter`) is where setter maps
are made and kept, for the whole event, whatever map is shown; no call
it sends names a course. Until K11 the same controls were a sixth
section of the panel (`editor-layout-setter`) whose scope followed the
shown map (`editor-layout-setter-scope`); that section, its scope line,
its count (`editor-layout-setter-count`) and its empty line are gone.

- **The group is shown to an editor (`courses.edit`) also when the event
  has no setter map**, since it is the only place to make them; a reader
  sees it only when it has entries. The list's model always has the
  group (`mapsListOf`); `MapsList` leaves it out while it has neither an
  entry nor tools (`setterGroupListed`). What is offered under the
  heading is one rule, `setterToolsOf` (`lib/editor/setter-maps.ts`):
  nothing before `courseMap.list` has answered (also after a failed
  read, where *Regenerate* would otherwise go out as *Generate* without
  its question), the number field and *Generate* for an editor, the
  warning for everyone and its button for an editor, and *Distribute
  controls* (K19b, "Distributing controls" above) for an editor always
  and for a reader once the event has a setter map, so a reader of such
  an event now has the tools' part under the heading with that one
  button in it.
- **Under the group's heading** (`editor-layout-setter-tools`,
  `data-count`: the event's setter maps), for an editor: the number of setters
  (`editor-layout-setter-groups`, default the event's count of setter
  maps, or 2) and *Generate* / *Regenerate*
  (`editor-layout-setter-generate`; no confirm the first time, a confirm
  when it replaces; the first new sheet opens; not an undo entry). The
  number field keeps its arrow keys and `Enter` in it does not pick an
  entry (the list's arrow, `Home` and `End` keys act on an entry button
  only). What the group does is in the list's one closed disclosure
  (`editor-maps-info`), not beside the controls.
- **The warning** (`editor-layout-setter-unassigned`, `data-count`: the
  count and codes) with **Add to nearest setter map**
  (`editor-layout-setter-adopt`), under the heading too, when the
  event's setter maps leave a placed control out. A reader sees the
  warning without the button.
- **Under the shown setter map's entry** (the event's, not an old one of
  a course), behind one disclosure (`editor-layout-setter-controls`,
  `data-sheet`, `data-open`; its button
  `editor-layout-setter-controls-toggle`, *Controls (n)*,
  `aria-expanded`; closed at first, and as the editor page left it for
  as long as the page is open, whichever setter map is shown): its
  controls in code order (`editor-layout-setter-control`,
  `data-control-id`), each with **Move to next setter**
  (`editor-layout-setter-move`; one undo entry; disabled with one
  setter map).
- **Disabled** (the field, Generate, *Add to nearest* and every *Move*)
  while the template gallery is open or a share holds the page (§9, §3).
  Picking an entry is not: it is how a preview is left.
- **By the keyboard.** A held `Enter` or `Space` presses Generate, *Add
  to nearest* and *Move* once: the key's repeats are dropped, so a
  second write does not go out (and Regenerate's question is not
  answered by the held key); other keys repeat as they do. A write that
  takes the pressed button off the page hands the focus on, in the
  render that removes it and only when the focus is then nowhere: after
  a *Move*, to the controls' disclosure; after *Add to nearest*, to
  Generate. A focus the user moved meanwhile stays. The disclosure names
  its list (`aria-controls`) only while the list exists, and the group
  has no list element while it has no entry.
- *Show names* stays in the panel's **Paper** section on an event's
  setter map (`editor-layout-control-names`): it is a property of the
  shown map, not of the set.
- **Where *All controls* is made is unchanged**: its entry is always in
  the list and the panel's `editor-layout-create-all-controls` makes it
  (K1). The slice's K11 row (the planner's words, not a decision of the
  user's) says "All controls and setter maps are created from the
  list"; for *All controls* that is the entry K1 built. **The user's
  pick (2026-12-10, "Keep it as it is")**, against a *Create* link on
  the entry's own line.

On the canvas Layout mode draws a setter map as it prints (K2, §1 "What
the canvas draws"): the group's sites by code, no legs — also on an old
setter map of one course — and *Show names* on the group only.

**Export ▾ → Setter maps** (§7, `maps.pdf?setter=1`): every setter sheet
of the event, old ones of a course included, by course seq (the event's
last), sort order, seq.

## 9. Club page templates

A club page template is page furniture kept by the club: a paper with
objects on it and, optionally, where the control description, the map
frame and the margin go. A template is copied into a map; no map is ever
linked to one (decisions 3 to 5 of `11-layout-model.md` §2, its §4).

What is built: the API, that is the library (K8a: the payload, the
table, the list and its writes), saving a map as a template and loading
a template into maps (K8b: `layout.saveAsTemplate`,
`layout.loadTemplate`); and Layout mode's Template section, whose
gallery loads a template onto the shown map (K9a) or onto all courses
and which saves the shown map as a template (K9b; "In Layout mode"
below); and the club's own page, a tab of Settings that lists the
library and renames, copies and deletes its templates (K10a; "The
club's page" below); and, from that page, a blank template (*New*)
and the edit session that changes what a stored template holds, on a
map of an event (K10b; "Editing a template on a map" below). A map a
template was loaded into has its own
layout, which Layout mode edits since K7a (§2 "The map owns its
layout").

### The template

`pageTemplateSchema` (`shared/course-maps/template.ts`), the payload of
a `club_page_templates` row:

| Key | |
|---|---|
| `paper`, `orientation` | as a map's (`A3`, `A4`, `A5`, `custom`; `portrait` / `landscape`) |
| `paperWidthMm`, `paperHeightMm` | both required with `custom` paper |
| `objects` | page objects in page mm, as a map's own (`courseMapObjectSchema`); an image names a club graphic |
| `description` | optional: `{ x, y, cellSizeMm? }`, the block's spot and cell size |
| `mapFrame` | optional rectangle |
| `printMarginMm` | optional, 0 to 50 |

Keys are camelCase, there is no version tag, and unknown keys are
dropped on parse, not refused. A template has **no print scale** (the
map's), **no overprint sizes** (the event's, §10), **no purple** (fixed
at the IOF value, Q9) and does **not say whether the block is shown**
(the map's, Q20). The
frame, the margin and the block's spot are optional (Q1): what a
template without them does to a map is the load's rule (K8b).

A template's paper as a key is `pageTemplatePaperKey`, the key shared
page objects carry (§3: `A4-portrait`, `custom210x297-portrait`).

A template is named by a `TemplateRef` (`templateRefSchema`):
`{ source: "club", id }` (the row's uuid), `{ source: "legacy", id }`
(an old club template's number as a decimal string) or
`{ source: "builtin", id }`.

### Built-in templates

Four starter templates are constants of the code (Q7,
`BUILTIN_PAGE_TEMPLATES`): `a4-portrait`, `a4-landscape`, `a3-portrait`,
`a3-landscape`, named *A4 portrait* and so on. Each has a 5 mm margin, a
12 mm strip above the map frame with one line of text placeholders
(`{event}` left, `{course}` centred, `{scale}` right) and the control
description top right inside the frame at 6 mm cells. They hold no
image. A built-in is listed and can be duplicated; it is never stored
and cannot be changed or removed.

### The library

`clubTemplate` (`routers/clubTemplate.ts`, `api/src/club-templates.ts`).
Every procedure is for any signed-in user, as the club's maps: the
library is the club's and no event is named. A write must come from a
person signed in on the cloud: a venue box's forwarded call is refused
("On a venue box" below). An item is
`ClubTemplateItem`: `{ ref, name, paper, template, updatedAt }`, with
the payload whole and `updatedAt` null for a built-in.

| Procedure | Input | Does |
|---|---|---|
| `list` | | the club's templates by name, then the old club templates that are not converted, by name, then the built-ins |
| `create` | `{ name, template }` | a new row; answers `{ template }` (the item) |
| `update` | `{ id, name?, template? }` | replaces what is sent on a club row; one of the two is required |
| `duplicate` | `{ from, name }` | a new club row from any template of the list; answers `{ template, skippedImages }` |
| `remove` | `{ ref }` | deletes a club row, or an old template that is not converted; answers `{ ok: true }` |

- A name is 1 to 120 characters after trimming and unique in the
  table, exactly as written (*Sprint* and *sprint* are two names). A
  taken name is a `CONFLICT`. An old template may carry the name of a
  club row: the two tables do not see each other.
- A template holds at most 500 objects and at most 1 000 000
  characters as JSON, and neither it nor a name holds a NUL character
  (`BAD_REQUEST`).
- **A stored template's images are club graphics.** `create` and
  `update` refuse (`BAD_REQUEST`) a template with an image whose graphic
  is an event's or does not exist: a template is loaded into other
  events, which cannot read another event's graphic. `duplicate` leaves
  such images out of the copy and counts them in `skippedImages` (an old
  template may name an event's graphic; a club graphic may have been
  deleted since). Nothing in the library copies an event's graphic into
  the club's: its callers hold no grant on any event. Bringing a map's
  own images along is the save's (K8b), which knows the event.
- There is no version token: the last write wins. A row that is gone
  is `NOT_FOUND`, also for the later of two removes sent at once.
- A club row whose stored payload does not parse (written past the
  API) is not listed and still holds its name. `update` with a template
  makes it one again and `remove` deletes it; a rename alone is refused
  (`INTERNAL_SERVER_ERROR`) and changes nothing.
- **Old club templates** (`club_map_templates`, written by the old
  library's save until K17a removed it; nothing writes the table's
  payloads now) are listed through
  `pageTemplateOfLegacy`: the paper, the objects, the frame, the margin
  and the block's spot and cell size are read; the print scale, the
  overprint sizes and whether the block is shown are not. An old
  template can be duplicated and removed, not updated. A payload that
  does not read as a template is not listed (the server logs it once).
  This is a wider read than the old library's was: its list showed a
  name, a paper and a scale with `courses.view` and the whole
  payload only through its load (`courses.edit`); here every
  signed-in user reads an old template whole and can remove it, by the
  default put to the user and not objected to (`11-layout-model.md` §7:
  any signed-in user may edit the club's templates).
- **A converted template** is a club row whose `legacy_id` names the
  old row it was made from ("Converting the old templates" below sets
  it; nothing else does). The old row is then not listed and cannot be
  named (`NOT_FOUND`), and removing the club row removes the old row
  with it, so the old one does not come back.
- `remove` takes a `club` or a `legacy` reference; a built-in's is
  refused by the input's shape (`BAD_REQUEST`). A `legacy` reference
  is not read before it is deleted, so it also removes an old row whose
  payload does not read, which nothing lists.

The old library's own procedures (the `mapTemplate` router's
`listClub`, `saveToClub`, `loadFromClub`, `deleteClub`) are gone since
K17a (§5 "The template writes are gone"). What they did is done here:
`list` for the list, `layout.saveAsTemplate` for a save,
`layout.loadTemplate` for a load (into a map, where the old load made
an event template) and `remove` for a delete. An old row is therefore
written by nothing: it is read (the reading rule above) and deleted
(`remove`, by its own reference or with its converted twin), and the
case K16b left open, an old row deleted from under its club row by the
old library, cannot happen any more. `club_map_templates` and the
reading rule stay until K18 or as the user picks (Pending, "The old
club templates' reading rule").

### Converting the old templates

Slice K, K16b; research `11-layout-model.md` §4, §5 (the conversion
table: "converted into `club_page_templates` by K16; a payload image
that points at an event graphic is promoted to a club graphic").
`packages/api/src/club-template-conversion.ts`: `planClubConversion` is
the plan, pure; `readClubConversion` reads what it needs;
`applyClubConversion` writes it; `convertLegacyClubTemplates` is the
three together, and what `layout-flatten` runs after the events, or
alone with `--club` (`docs/migrations/2026-layout-model.md` "The club's
old templates" has the operator's steps). Nothing runs it automatically,
and no procedure calls it.

**Which rows.** Every `club_map_templates` row that no club row names in
`legacy_id`, in id order. Nothing is skipped for looking like a template
the library has, and nothing in the library is adopted or written: a row
made by `duplicate` from an old template stays as it is, without
`legacy_id`, and the old template is converted beside it.

**What a row becomes.** One `club_page_templates` row: `payload` the
page the reading rule gives (`readLegacyPageTemplate`, the same read as
the list's `pageTemplateOfLegacy`), `legacy_id` the old row's id,
`created_by` the old row's `uploaded_by`. So the library shows after the
conversion what it showed before, under a `club` reference.

**The name.** The old name, trimmed and cut to 120 characters (as the
library counts them, and never inside a character). When
`club_page_templates` has that name (compared as written, as the unique
index does), `<name> (old)`, then `<name> (old 2)` and so on, the name
cut so that the suffix fits. A name given earlier in the same run
counts as taken. An old name that is blank after trimming (the old
library never wrote one) is read as `Template`.

**The images.** A stored template names club graphics only ("The
library"). Per graphic an old template's images name:

| The graphic is | The converted template's images name |
|---|---|
| a club graphic | the same graphic |
| an event's, and the club has a graphic with the same bytes, type and size | that club graphic, the oldest |
| an event's, of any event, live or removed | a copy in the club's graphics: the same name, type, bytes and pixel size, no stored outline (traced again at the first load that needs it, as a save's copy is). One copy per picture in a run: the same graphic in two templates, or the same bytes in two events' graphics, share it |
| gone | nothing: the image is left out |

The copy is the conversion's, not a caller's: the library's own
procedures never copy an event's graphic (their callers hold no grant on
an event), the save copies the saving event's only, and the operator's
run may read every event. **What an event draws changes by this**: a
load of the old template drew an image only in the event that owns its
graphic (`loadTemplate` leaves another event's out); the converted
template draws it in every event. The events' graphics are not written
or removed.

**A row that is left.** A payload that does not read as a page template
is not converted. The plan names it with what it fails on
(`whyUnreadable`, the first three issues). It was not listed before
either. So the rows left are exactly the rows the library did not show.
A template that reads is converted whatever its size: the bounds of
"The library" (500 objects, 1 000 000 characters) are for what a caller
sends (`create`, `update` with a template, `layout.saveAsTemplate`), and
an old template beyond them is listed and loaded whole today. Its club
row is listed, loaded, renamed and removed like any other, and
`duplicate` copies it whole, as it copied the old row (it reads a stored
template and checks no bound). `update` with a template refuses one
beyond the bounds, and so does a save that would replace the row with a
map's page beyond them.

**The run.** One transaction per old row (up to two minutes: a row may
copy several pictures): the old row is locked against removal
(`FOR KEY SHARE`; a removal under way is waited for), then the club
copies its images need that an earlier row of the run did not make,
then the club row. A row that fails is rolled back whole, the copy made
for it too (a later row that draws the picture makes it), is named with
the reason in a line, and the run goes on. A row whose name was taken,
that was removed or converted, or one of whose graphics (the event's to
copy, or the club's it would name) was deleted since the plan was read
fails by that; so does a row that is converted, or whose name is taken,
at the same moment (another run, or a save in the library).
The next run reads afresh.
`club_map_templates` is never written. A second run finds no row
without a twin and writes nothing. The dry run is the plan, not carried
out. The command exits 1 while a row failed or is left unreadable.

**After it.** `list` shows each template once, as the club row. The
old row stays in its table, read by nothing while its twin exists
(until K17a the old library still listed and loaded it; that library
is gone). No new old row can appear: nothing writes the table. The
conversion must have been run before the release that removes the
reading rule: an old row never converted is then shown nowhere. **That
release is K18's, a later one: the user's pick** (2026-12-10, "Keep
reading it until a later cleanup"; the other options on the card were
to stop reading it in the release that carries slice K, and to ship
slice K in two releases). K17 removes nothing of the rule (Pending,
"The old club templates' reading rule").

### Saving a map as a template

`layout.saveAsTemplate { map, name, replace?, own? }` (`courses.edit`;
`routers/layoutTemplates.ts`) stores the page of the map `map` (its seq)
as a club template and answers `{ template, promoted, skippedImages }`.
Any map can be saved: a course's, All controls, a setter map, an old
class row. The map is not written.

- **What is stored** (`pageTemplateOfSheet`): the map's paper, frame,
  margin, the block's spot and cell size, and the page objects the map
  draws, in the order it draws them: the shared ones, then its own; on
  a legacy row its template's objects, the shared ones, then the row's
  own (`11-layout-model.md` §5 "Draw order on a legacy row"). Text
  placeholders are stored as placeholders. An object id that occurs
  twice is made unique. Not stored: the print scale, the overprint
  sizes, whether the block is shown.
- **Images** (`promoteGraphics`): an image of a club graphic keeps it.
  An image of one of *this event's* graphics names a club graphic
  after the save: a copy made for it (`promoted` counts the copies; the
  copy has the graphic's name), or a club graphic that already has the
  same bytes, so saving twice makes one copy (two saves at the same
  moment can make two). An image whose graphic is neither (gone, or
  another event's) is left out and counted in `skippedImages`. No other
  event's graphic is read. The copies are made in the save's
  transaction, which has a minute; a save that runs past it answers
  `TIMEOUT` and stores nothing.
- The name and the size follow the library's rules (§ "The library"): a
  taken name is a `CONFLICT`, and nothing of the save stays (no copied
  graphic either).
- `replace` (a club template's id) stores the page over that template,
  with the name given; an unknown id is `NOT_FOUND`.
- `own: true` (K10b) leaves the shared objects out: the template gets
  the map's own objects only (on a legacy row its template's objects
  and the row's own, as `readRowLayout` gives them), and the rest as
  above (paper, frame, margin, the block's spot and cell size, the
  images). It is independent of `replace`, the reply is the same, and
  without it the save is as before. It is what an edit session's *Save
  back* sends ("Editing a template on a map"): a template loaded onto
  a map and stored back would otherwise take the map's shared
  furniture with it each time. **The user's pick (2026-12-10, "Only
  that map's own objects").**
- A map without a layout to read (a legacy row without a template), or
  whose stored layout does not parse, is `PRECONDITION_FAILED`. "Does
  not parse" is §6's "cannot be read" (`readRowLayout`): also a legacy
  row whose template gives a layout no map may store (a print scale
  above 1:100 000, a custom paper without both sizes), though such a map
  prints.

### Loading a template

`layout.loadTemplate { template, target, mode, changePaper? }`
(`courses.edit`) copies a template of the library into maps
(`applyPageTemplate`). `template` is a `TemplateRef` (a club row, an old
club template, a built-in); `mode` is `add` or `replace` (Q5: the
screen asks each time). `target` is `{ map, mapBaseVersion? }`, `{
courses: "all" }` or `{ courses: [ids] }` (1 to 500 public course ids,
K15b). It answers `{ maps, shared, removedShared, narrowedShared,
sharedKept, skipped, skippedImages }`.

**What a load changes on a map**, in every target:

- The **paper** is the template's (Q2).
- The **margin, the frame and the block's spot** are the template's
  where it has them (Q1). Where it has none they stay as they are on
  the same paper; on another paper the frame is the standard one inside
  the margin and the block goes to the page's standard spot, as
  *Recalculate* puts it (§6).
- The block's **cell size** is the template's when it gives one.
  **Whether the block is shown is never changed** (Q20).
- The **print scale**, the map's own overprint sizes, the window centre
  and the map's name are never changed.
- Every map written **has its own layout afterwards**: a legacy row is
  made flat (`ownLayoutOfRow`: its template with its overrides, the
  template's objects and then the row's own, become the map's layout;
  its legacy columns stay as an anchor and are no longer read,
  `course-maps.md` "A map's own layout"). It prints what it printed,
  with two differences that come with a row's own layout: a template's
  objects are then the map's own and are drawn above the shared page
  objects, not below them; and a class's stored print override (retired
  in K14, §6) no longer applies to the map, so such a class prints the
  map's own scale. Show names of a setter map moves to `props` as on a
  whole-layout save. A map with its own layout whose old template row
  is gone is loaded all the same (a whole-layout save refuses it).
- Nothing remembers which template a map was loaded from, and a load
  can be repeated: `add` twice gives the objects twice.
- **Images**: an image of a club graphic or of this event's own
  graphic is kept; any other (an old template's image of another
  event's graphic, a club graphic deleted since) is left out and
  counted in `skippedImages`.

**`target: { map, mapBaseVersion? }`: one map** (*Use on A*). The
template's objects become the map's own, each with a new id: under the
map's own objects with `add`, alone with `replace`. Shared page objects
are not touched. `sharedKept` is the number of shared page objects the
written maps draw after the load: on the same paper those they drew
before, after a change of paper those of the new paper (the old paper's
are no longer drawn on the map, §3).

- The load also goes into **the same layout of the course's other
  parts** (Q10: "*Use on A* applies to every part"): of each other part
  of a map exchange, the row at the named row's place among its own
  part's rows (by sort order, then seq). So the first layout of part 1
  takes the first layout of part 2, and a second layout of a part
  (decision 11) is loaded only with the second layouts. An old class row
  is never one of them. The rule is `sameLayoutOfParts`
  (`@oxygen/shared` `course-maps/template.ts`, K9a): one function for
  the server and for the editor, which names the maps a load will write
  before it sends it. A part without a layout, or with one that does
  not parse, is left alone and named in `skipped` (`noLayout`,
  `unreadable`).
- When the named map or any of those parts is on **another paper** than
  the template's, the load is refused (`PRECONDITION_FAILED`, naming the
  maps and their papers) unless `changePaper` is `true`: the screen
  confirms first (Q2). With it every one of them takes the template's
  paper.
- A stale `mapBaseVersion` is the sheet's version `CONFLICT`
  (`kind: "sheet"`), as `saveLayout`'s. An old class row is
  `PRECONDITION_FAILED` (§6), a legacy row without a template and a
  stored layout that does not parse too (as under "Saving": §6's "cannot
  be read", a template outside what a map may store included).
- All controls and an event's setter map are loaded this way, one at a
  time. An old setter map of one course is `PRECONDITION_FAILED` as an
  old class row is (K11, §8). The map of a removed course is not
  refused.

**`target: { courses: "all" }`: every course** (*Use on all courses*).
Every course map on the template's paper gets the margin, the frame and
the spot as above, and the template's objects become **one set of
shared page objects** drawn on every course (`scope { courses: "all"
}`, on the template's paper, on top of the event's shared objects):
not a copy per course (decision 6), so a course added later draws them
too.

- Targets are the maps of kind `course` whose course is not removed,
  old class rows excepted: the maps a shared object with `courses:
  "all"` is drawn on, every layout and part of a course among them (and
  a map on a variant's own course row, should one exist). All controls
  and setter maps are not courses (Q6): they keep what they have. A
  course without a map is not given one.
- A course map on **another paper** is left alone and named in
  `skipped` with its paper (`reason: "paper"`, Q2: "B uses A3");
  `changePaper` is not read. A map without a layout is skipped as
  `noLayout`, one whose stored layout does not parse as `unreadable`
  (`11-layout-model.md` §5: reported, never guessed at). A map skipped
  for its template's columns (§6 "cannot be read") still prints: when
  its own template is on the loaded template's paper it draws the new
  shared set as any course map does,
  without getting the frame, and with `replace` it loses the shared
  objects it drew, as the written maps do.
- With `add`, each map keeps its own objects and the event keeps its
  shared objects (`sharedKept`).
- With **`replace`**, each written map's own objects are removed, and
  the shared page objects on the template's paper **leave the
  courses**: one drawn only on courses is deleted, one that All
  controls or the setter maps also draw keeps its row with no course in
  its scope. Their ids are in `removedShared`. Shared objects on other
  papers are not touched. **This rule is the user's pick** (2026-12-09,
  "Depends on where it is loaded"; the alternatives were "only each
  map's own objects" and "everything the maps draw").
- When no course map is on the template's paper, nothing is written,
  made or removed.

**`target: { courses: [ids] }`: the named courses** (K15b; the Courses
page's *Selected courses*, below). The load is the one onto every course
with the courses named: the maps of those courses on the template's
paper get the margin, the frame and the spot, and the template's
objects become **one set of shared page objects for those courses**
(`scope { courses: [the named courses] }`, on the template's paper, on
top). **That the Courses page loads onto ticked courses at all is the
user's pick** (2026-12-10, "All courses, or the ticked ones", the
option built as recommended before he answered; the others on the card
were all courses only, and a copy in each ticked map). **What
Replace does to an object that is for all courses is the user's pick**
(2026-12-10, "Narrow them to the other courses", the option built as
recommended before he answered; the others on the card were to leave
them on all courses, and to offer only Add for ticked courses). What
Replace does to an object for a list of courses was on neither card:
it is this row's own choice (decision log, "K15b: a load onto ticked
courses; the row's own choices").

- Each id is a live root course of the event, named once: an id that
  is unknown, a removed course's or a variant's own row's is
  `BAD_REQUEST` ("Unknown in scope: course N", the words a page
  object's scope is refused with, §3), an id named twice is
  `BAD_REQUEST` too, and so are an empty list and one of more than 500.
  These are answered before anything is locked, and nothing is written.
  `changePaper` is not read.
- Targets are the maps of kind `course` of the named courses, old class
  rows excepted: every part and every second layout. A map on another
  paper, without a layout, or with one that does not parse is left
  alone and named in `skipped`, as for every course. A map on a
  variant's own course row is not a target (the list cannot name that
  row). All controls, setter maps, old class rows and the maps of the
  other courses are not written, and no row's `props` is.
- The set's scope lists **every named course**, in the order they were
  named, also one without a map or with a map on another paper: a map
  made for it later on this paper draws the set. It is a list even when
  every course of the event is named, so a course added later does not
  draw it.
- With `add`, each written map keeps its own objects and no shared
  object is changed.
- With **`replace`**, each written map's own objects are removed, and
  each shared page object on the template's paper **leaves the named
  courses** (`sharedAfterReplace`, `@oxygen/shared`
  `course-maps/template.ts`: one function for the server and for the
  page, which says what a load will remove before it sends it):
  - one **for all courses** becomes one for the live root courses that
    were not named, in seq order. It is a list from then on: a course
    added or restored later does not draw it;
  - one **for a list of courses** loses the named ones and keeps its
    other ids in their order (a removed course's among them); one that
    names none of them is not written, and its token does not move;
  - one left **without a live course** is deleted, or keeps its row
    with no course in its scope when All controls or the setter maps
    draw it, as under a load onto every course. That is also what
    becomes of an object for all courses when every live course is
    named.

  Whether All controls and the setter maps draw an object is never
  changed. The ids of the rows that still name a course are in
  `narrowedShared` (empty for the other targets); those left without a
  course are in `removedShared`, as for every course. Shared objects on
  other papers are not touched.
- When no map of the named courses is on the template's paper, nothing
  is written, made, narrowed or removed.

The rows are locked in seq order, the sheets before the page objects,
which is the order of the page-object writes, `saveLayout`, *Recalculate*
and other loads (so a load onto named courses and one onto every
course, sent together, both succeed); under a Replace onto courses
every shared object on the template's paper is locked and read under
its lock, and the live courses a narrowed scope lists are read in the
transaction; everything is one transaction (a minute at most; past it the load
answers `TIMEOUT` and nothing is written). A map
deleted while the load runs is no longer a target, unless it is the
named one (`NOT_FOUND`). A write makes each map's token move
(`maps: { id, version }[]`); the new shared objects are answered whole
(`shared`). The screen reads the sheets and the shared objects again
after a load.

### On a venue box

`layout.saveAsTemplate` and `layout.loadTemplate` are an event's layout
writes: a box forwards them with the event and mirrors its map rows
after, and without its cloud answers `412 CLOUD_UNREACHABLE`. They run
on the cloud, so a load reads the cloud's library, as `11-layout-model.md`
§4 asks. A new template can be saved through a box that holds the
event (as `graphics.saveToClub`);
**`replace` through a box is refused** (`FORBIDDEN`), by the rule
below.

**A venue box cannot change the library.** The library is the cloud's
(`clubTemplate.` in `CLOUD_OWNED_MUTATION_PREFIXES`): a box writes
nothing to its own table. It forwards a write to its cloud, and the
cloud refuses a forwarded one (`FORBIDDEN`, "Do this on the cloud"): a
forward carries the box's credentials and no person, and with sign-in
off at the box it stands for every device on the box's network
(`system/authentication.md` "What a node may and may not do on the
cloud"). So the refusal holds whether or not the box holds a lease and
whoever is signed in at the box. This is against `11-layout-model.md`
§4, which had a box's library writes forwarded and accepted. Built as
K8a's choice and then **the user's pick** (2026-12-09, "No, only on the
cloud", against letting a box through when someone is signed in there,
or always).

Before the cloud is asked, the box's own rules for a forward apply
(`localForwardGate`): with sign-in on at the box the caller must be
signed in there (401) and, when the request names an event as every
call from an event's page does, hold a capability on the box's copy of
it (403; an event the box does not know is 400). Without its cloud the
box answers `412 CLOUD_UNREACHABLE`; a batch that mixes a library write
with a local write is refused as any mixed batch. No write of the
library refreshes anything on the box: the table is not in the checkout
snapshot, the lease-time refresh or an event's backup.

A box's `clubTemplate.list` is not forwarded: it answers from the box's
own table, so it lists the built-ins (and whatever the box's own
database holds), not the cloud's library.

### In Layout mode

Row K9a. The panel's second section, **Template**
(`editor-layout-template`, `layout/TemplateSection.tsx`), is shown on a
map that has a layout, to a user who may edit (`courses.edit`); never on
an old class row (§6), on a map without a layout or to a reader. It
holds *Load template…* (`editor-layout-load-template`) and, after a
load, one line on what the load did (`editor-layout-template-result`);
and *Save as template…* with, after a save, one line on what was
stored (K9b, "Save as template" below).

**The gallery** (`editor-layout-templates`, `useTemplateLoad.tsx`)
opens in the panel and stands in the place of the panel's sections
while it is open; the notices and the error line above it stay.
Nothing floats over the page and there is no dialog. Its explanation
is behind its info button. The keyboard's focus goes with it: to the
gallery's close button as it opens, back to *Load template…* when the
gallery is closed by hand or by a load (not when the map changes under
it), once each time. While the gallery is open Tab and Shift+Tab are
the panel's (its buttons and cards) and do not step through the page's
objects.

- The list is `clubTemplate.list`, read each time the gallery opens and
  only then. It answers every template whole, so it is kept out of the
  event's persisted cache (`lib/offline/cache-scope.ts`).
- **The page's paper first** (Q2): the templates whose paper key is the
  page's (`editor-layout-templates-here`), the club's in the list's
  order (its library's rows, then the old ones not converted yet), then
  the built-ins under *Oxygen* (Q7). Every other template waits behind
  one closed disclosure with its count
  (`editor-layout-templates-other`), where each card names its paper.
  An `(old)` twin ("Converting the old templates") is listed beside its
  row: nothing is merged.
- A built-in is named by its id in the user's language
  (`layoutTemplateBuiltin_<id>`, English and Swedish), not by the
  server's English name.
- **A card** (`editor-layout-template-card` with `data-ref`,
  `data-paper`, `aria-pressed`; `components/TemplateCard.tsx`,
  `lib/template-card.ts` `cardShapesOf`) is a drawing of the template
  on blank paper at the paper's aspect (Q15): its frame, the block's
  spot (eight columns of its cell and a fixed eight rows, since a
  course decides the real number) and its objects, as plain SVG
  shapes. No course and no map is drawn. It is a sketch: a text is its
  first line, an image its thumbnail without crop or flips (a crossed
  box for a graphic the event does not have), opacity and blend are
  left out, and at most 500 objects are drawn.
- **On a venue box** (`lease.status.nodeRole`) one line says that only
  the built-in templates are listed and that a load needs the cloud
  (`editor-layout-templates-venue`; "On a venue box" above).

**The preview.** Picking a card draws on the page what a load would
store: `previewOf`, which is `applyPageTemplate` (the function the
server runs) on the page's snapshot, without the images the event
cannot draw (`graphics.list`). Nothing is written. While a card is
picked the page is not edited: no tool, selection, drag, paste or
delete (`F` still fits the page), the rail is disabled, undo and redo
are held (the keys do nothing and the top bar's buttons are disabled:
an undone step under a preview could not be seen), and the line
above the page starts *Preview: <name>*; `editor-layout-state` has
`data-preview` and `data-preview-target` (`map`, or `all` in the
all-courses block below). A template of another paper turns the page in the
preview and draws the shared objects the map would draw on that paper
(from `pageObject.list`). Escape, a second click on the card, closing
the gallery, picking another map or leaving Layout mode drops the
preview. The gallery belongs to the map it was opened on: it is closed
when the setter comes back to that map.

***Use on <map>*** (`editor-layout-template-use-map`). Before anything
is sent the panel says what the load will do
(`editor-layout-template-summary`, `loadSummaryOf`): the maps it writes
when there are more than one (the shown map and the same layout of each
of its course's other parts, `sameLayoutOfParts` over
`courseMap.list`), the parts it leaves alone (a part with no such
layout, or whose map has nothing to print on), the maps that change
paper with the paper each is on, how many shared page objects stay on
the page, and how many pictures are left out.

- **Add or Replace** is asked (`editor-layout-template-ask`,
  `-template-add`, `-template-replace`) only when a map to be written
  holds objects of its own (Q5 as this row read it: with none, the two
  are the same load, sent as `add`). While it is asked the page
  previews Add, and Replace while the pointer or the focus is on that
  button.
- **Another paper** (Q2): a load that changes the paper of any map it
  writes is sent on the second click of the same button, which reads
  *Change the paper and …* after the first (`data-armed`); Escape or
  another card takes the confirm back. `changePaper: true` is sent
  only then. The second click of a double-click and a held Enter or
  Space are not the confirm: the answer is a click of its own. Two
  deliberate clicks inside the system's double-click time are a
  double-click to the browser, so the button stays armed and says
  nothing more; a click after that time confirms. Onto another paper the frame and the block are the
  template's or go to the page's standard spots, which is what
  `layoutOnPaper` does on a paper change made in the Paper section
  (§2); the map's objects stay where they are.
- **One write**: `layout.loadTemplate { template, target: { map,
  mapBaseVersion }, mode, changePaper? }`
  (`EditorWrites.loadTemplateOnMap`), queued behind the writes of the
  shown map and of the parts and sent on the shown map's token, as a
  save is (§2 "Version tokens"). Inside those queues, just before the
  send, `courseMap.list` is read: what the course's other maps hold
  then is what an undo writes back, for every map the reply names
  (also a part made since the summary was worked out), and their
  tokens as read then are the ones the reply's tokens are linked from,
  so a change another setter made to a part before the load is not
  taken for this client's own (`course-editor.md` §3 "Own chain").
  When that read fails nothing is sent and its error is on the error
  line. The page is held until the reply and
  the reads after it (`courseMap.resolveSheet`, `courseMap.list`,
  `pageObject.list`) have answered; the next gesture is then an
  ordinary save on the load's token. The gallery closes and the
  section says what happened: the maps written, each map the server
  left alone with its reason (`paper`, `noLayout`, `unreadable`), the
  pictures left out and the shared objects kept.
- **Refused**: a stale token is the refresh notice (§2) and nothing
  changed. Any other refusal (`TIMEOUT`, `CLOUD_UNREACHABLE` on a venue
  box, `PRECONDITION_FAILED`, `NOT_FOUND` for a template deleted
  meanwhile) is on the error line in the server's words; the card
  stays picked with its preview, and the map and the list are read
  again. A refusal the server gave changed nothing. A `TIMEOUT` a
  venue box answers for its cloud, or a reply that is lost, can stand
  for a load that went through ("On a venue box"): the read after it
  shows the page as it is, there is no undo entry, and the map's older
  undo steps are then skipped (D6).
- **Shared furniture is not touched** by a load onto a map. A template
  saved from a map of this event holds that map's shared objects as
  objects of its own ("Saving a map as a template"), so loading it back
  draws that furniture twice: said behind the gallery's info button,
  and the summary counts the shared objects that stay.

**Undo.** *Use on <map>* is one undo entry. Undo writes back the layout
each written map had, by one whole-layout save a map (§2): the shown
map's from the page, a part's as `courseMap.list` held it just before
the load was sent. An undone load takes the section's result line with
it. Redo writes the layouts the load left (read right
after it), so the objects keep the ids the load gave them; when that
read failed, redo sends the load again. The maps one load wrote are
tied (`EditorWrites.tiedRows`): when a step of the load is skipped
because another setter changed one of the maps (D6,
`course-editor.md` §3) or is lost to a failure, the older undo steps
of all of them go with it, since an older step of one map would
otherwise write back a page from before the load on that map alone. An
older map stays a map with its own layout after the undo (§2 "An older
map"). **This is the user's pick (2026-12-10, "Undo one map, ask before
all courses")**, built as recommended before he answered. The other
options on the card were every load final behind a confirm, and every
load undoable through a new server procedure.

***Use on all courses*** (row K9b; `editor-layout-template-use-all`).
Offered in the picked card's block on a course's own map (kind
`course`, no class), never on All controls, a setter map or an old
class row, and only for a card of the page's paper: a template of
another paper would leave the shown map itself out. **Which cards
offer it is the user's pick (2026-12-10, "Only cards for this map's
paper")**, built as recommended before he answered; the other option on
the card was every card. The button is not shown while *Use on <map>*'s Add or
Replace question is open. It opens the all-courses block
(`editor-layout-template-all`) in the card's block, in the panel;
*Back* (`-all-back`) or Escape returns to *Use on <map>*. The
keyboard's focus goes with it, once each way: to the block's first
control (the disclosure of the maps written) as it opens, back to *Use
on all courses…* as it is left.
Layout mode never sends a load onto named courses (`courses: [ids]`,
K15b): that target is the Courses page's alone, where courses are
ticked.

- **Said before anything is sent** (`coursesSummaryOf`, by the
  server's rules of "Loading a template"), from `courseMap.list`,
  `pageObject.list` and `course.list`, which are read again as the
  block opens (its buttons wait for them, `data-reading`): how many
  course maps are written, with their names behind a closed disclosure
  (`-all-maps`, `-all-map-names`); each course map left out, by name,
  with the paper it is on or that it has no layout to load into
  (`-all-left`); how many objects become shared by all courses; one
  line when the template carries a frame, a margin or a block spot
  (each written map takes them, also under Add); the pictures left
  out; what Replace removes, that is the written maps' own objects
  (`-all-own`) and the shared objects on that paper that name any
  course, with how many of those stay on All controls or the setter
  maps (`-all-shared`); and that the load cannot be undone.
- **Add or Replace** (`-all-add`, `-all-replace`) is asked only when
  there is something to replace: a written map holds objects of its
  own, or a shared object on that paper names a course (Q5 as K9a read
  it). Otherwise there is one button (`-all-use`).
- **The page previews the shared form** (`previewOnCoursesOf`): the
  map's own objects stay its own (none under Replace) and the
  template's objects are drawn as shared rows on top of the ones the
  map draws (alone under Replace). They are placeholders with negative
  ids (`editor-layout-state` `data-shared-rows`). Replace is previewed
  while the pointer or the focus is on that button, or while it is
  armed.
- **The confirm is a second click on the same button**, for every
  such load, since it cannot be undone: the first click arms the
  button (`data-armed`, *Confirm: …*). The second click of a
  double-click and a held Enter or Space are not the confirm, as for
  the paper confirm above. Escape takes the confirm back; Escape again
  leaves the block.
- **One write**: `layout.loadTemplate { template, target: { courses:
  "all" }, mode }` (`EditorWrites.loadTemplateOnCourses`), with no
  token and no `changePaper`, queued behind this client's writes of
  the shown map, of the course maps the summary named and, under
  Replace, of the shared rows that leave the courses. The page is held
  as for *Use on <map>*.
- **The shown map must be this client's still.** The procedure takes
  no token, and at the reply the page becomes the load's, built on the
  page as this client had it. So inside those queues, just before the
  send, `courseMap.list` is read and its tokens heard; when the shown
  map is no longer where this client's own writes left it since its
  page was read (`EditorWrites.stillMine`), nothing is sent and the
  refresh notice is shown, as for a stale token (§2): the map is read
  again, the block stays and the confirm starts over. The other maps
  carry no such check: the server writes them as they are under its
  locks.
- **At the reply**, before any read: the shown map is the page the
  load left, on the reply's token, so the next gesture is an ordinary
  save; the rows the load made are drawn; and a row it took off the
  courses leaves a course's page while All controls still draws one
  that was kept for it (§3 "Taken off the courses": the reply names
  those rows by id and not what became of each). The cached reads of
  the maps that are not shown are dropped, not only marked stale, so a
  written map opened next is read anew and never shown as it was
  before the load. The page is held until `courseMap.resolveSheet`,
  `courseMap.list` and `pageObject.list` have answered. The gallery
  closes and the section's line (`editor-layout-template-result`,
  `data-target="all"`) says what happened: the maps written, each map
  left out with its reason and its paper, the shared objects made,
  the ones taken off the courses, the ones from before that are still
  drawn, and the pictures left out.
- **No undo.** Nothing is recorded for the load. The undo steps of
  every map it wrote and of every shared row it took off the courses
  are dropped at the reply, without a notice: a step from before the
  load would write back a page from before it on one map alone, or
  change a row that is gone. With them go the steps of the rows tied
  to those (`EditorWrites.tiedRows`, as for any dropped step): a
  shared row that was shared from or taken back to a written map in
  this session, and the maps an earlier load onto a map wrote together
  with one of them, also when the load itself did not touch them. The reply's tokens are heard and linked
  from nothing (`course-editor.md` §3 "Own chain"). A step made after
  the load undoes as any step. **That the load is final behind a confirm
  is the user's pick on the undo card of 2026-12-10 ("Undo" above:
  "Undo one map, ask before all courses"); which steps go with it is
  the row's own.**
- **Refused**: on the error line in the server's words (a shown map
  changed elsewhere is the refresh notice, above). The card
  stays picked and the block stays open, the confirm starts over, no
  undo step is dropped and the lists are read again. A lost reply or a
  box's `TIMEOUT` can stand for a load that went through, as for *Use
  on <map>*: the reads after it show the pages as they are.

***Save as template*** (row K9b; `editor-layout-save-template`), in
the Template section under *Load template…*, so on every map the
section is shown on (a course's, All controls, a setter map). It opens
a name field in the section (`editor-layout-save-template-form`,
`-name`, `-save`, `-cancel`), not a dialog. The field starts empty,
takes at most 120 characters and has the focus once, as it opens.
*Save* waits for a name; Enter saves; Escape or *Cancel* closes the
form and puts the focus back on the button. While the form is open Tab
is the panel's.

- **One write**: `layout.saveAsTemplate { map, name }` with the name
  trimmed (`EditorWrites.saveAsTemplate`), queued behind this client's
  writes of the map and of the shared rows it draws, which the server
  reads. `replace` is never sent here: *Save as template* adds to the
  library and never stores over a template (that is an edit session's
  *Save back*, "Editing a template on a map" below). The map is not
  written: its token does not move and there is no undo entry.
- **A taken name** (`CONFLICT` without a version payload,
  `isNameTaken`) is said at the field
  (`editor-layout-save-template-taken`, `aria-invalid`), in the user's
  language. The form stays with the name and the focus returns to the
  field; typing takes the line away. Any other refusal (no cloud on a
  venue box, `TIMEOUT`, a map that cannot be read) is on the error
  line in the server's words, and the form keeps the name.
- **After the save** the form closes and one line says what was stored
  (`editor-layout-template-saved`): the name, how many pictures were
  copied to the club's graphics (`data-promoted`), how many were left
  out (`data-skipped-images`) and, on a venue box, that the template
  is in the cloud's library, which the box's gallery does not list.
  The gallery reads `clubTemplate.list` when it next opens, and
  `graphics.list` is read again when a picture was copied. The line
  goes when the gallery or the form is opened, or another map is
  shown.
- What is stored is "Saving a map as a template" above: the shared
  objects the map draws are stored as objects of the template. An old
  class row has no Template section, so saving one is the API's only.

### Editing a template on a map

Row K10b. A template has no editor of its own: what it holds is changed
on a map of an event, in Layout mode, and stored back. The club's page
starts it ("The club's page" below: *New*, *Edit on a map*) by opening
the editor with `editTemplate=<uuid>` (`course-editor.md` §1 "URL";
`templateEditHref`). That is the **edit session**: the editor's state
for as long as the page is open, whatever mode is shown, written to the
URL with `mode=layout` only and dropped on a phone, which has no Layout
mode. Without the parameter Layout mode has nothing of a session
anywhere.

- **The section** (`layout/TemplateEditSection.tsx`,
  `useTemplateEdit.tsx`; `editor-template-session`, its body `-body`
  with `data-state` and `data-armed`) is first in the docked panel in
  every state of the panel (over the gallery, the graphics library and
  a map's sections) and keeps its height: a long section under it
  scrolls and does not squeeze it. It holds the template's name as the
  club's list has it (`-name`; kept when the template goes), *Save
  back* (`-save`), *Done* (`-done`), a link to the club's page
  (`-library`) and, behind the info button, what a session is. The two
  buttons stand above every line that comes and goes, and *Save back*
  has one size whatever it says, so neither moves under the pointer.
  Nothing floats, and the top bar names the map as always.
- **What it offers** (`sessionStateOf`, `layout/template-edit.ts`;
  the first that holds): `reader` (the user may not edit the event's
  courses, so neither loads nor saves), `reading` (the lease or the
  club's list has not answered; the list counts once a read of it has come since the editor was
  opened, so what the club's page left in the browser's cache is not
  taken for it, which after *New* would not hold the template yet), `unread` (one of the two could not be read
  and nothing older is known: an alert that says to reload), `venue` (a venue box, where the
  library is the cloud's to change, "On a venue box"; read before
  `gone` because a box's list holds the built-ins only), `gone` (the
  template is not among the club's rows: deleted, or the link names
  none), `pick` (no map is shown: one is picked in the Maps list, which
  is not opened for it), `frozen` (an old class row or an old setter
  map of one course, §6, §8), `noLayout` (a map without a layout has no
  page to store), else `ready`. One line says which (`-state`; an alert
  for `gone` and `unread`). *Save back* works in `ready` only; it is
  shown disabled in `gone`, `pick`, `frozen` and `noLayout`, and not
  shown to a reader, on a venue box, while reading or unread.
- **The gallery opens by itself once** per page load, on the first map
  shown on which the Template section loads and whose page has been
  read, with the session's card picked and the other papers' list open,
  so that the card is among the cards whatever its paper (nothing
  scrolls to it). The opening stays through a change of the map's key
  that is not another map (a course with variations names its variant
  once the course is read). Nothing is written
  until *Use on <map>*. A reload opens it again; a template that is
  gone opens it with no card picked. A load of the card is any load
  ("In Layout mode": Add or Replace, the second click for another
  paper, one undo step). The session keeps the set of maps that
  **hold the template**: a load of it wrote them or a save back stored
  them; the load's undo takes its maps out, from the moment it is asked and
  also when it then fails, and its redo puts them back once it is
  done. What a click goes by is the set as it is when the list has
  been read again. The session's own card does not offer *Use on all courses*: its objects
  would become shared rows, which a save back leaves out.
- **The map is the event's.** What the session puts on the map stays
  on it, a step undone as any while the page is open; *Done* does not
  put the map back, and nothing marks the map as one a template was
  edited on. **This is the user's pick** (2026-12-10, "Keep the map as
  edited", the option built as recommended before he answered; the
  other option on the card was "Offer to put the map back", which
  would have been a row of its own and is not built).
- ***Save back*** reads `clubTemplate.list` again on every click
  (`useTemplateEdit`), then, by `saveBackCheckOf`:
  - the list could not be read: one line (`-failed`), nothing sent.
    The read is asked whatever the browser says of the network, so
    without one it fails and is said, and is not held back until the
    network returns;
  - while the list was read the session was ended, another map was
    shown or a load took the page: nothing is sent and nothing said
    (the click was for what is no longer shown);
  - the template is not there: the state is `gone`;
  - a reason to ask first: `changed` (the template's `updatedAt` is
    not the one of this session's first read or, after a save back,
    of its last save: another browser or the club's page stored it
    meanwhile; a rename counts), `paper` (the
    shown map is on another paper than the template, so the save
    changes the template's paper), `otherMap` (the shown map does not hold the
    template, above: nothing loaded it there or saved it from there in
    this page load, or that load was undone; the line names the map). With any, the button arms
    (`data-armed="true"`, *Save back anyway*), the reasons are listed
    (`-reasons`, an alert; the body's `data-armed` holds them) and
    nothing is sent. A second, separate click sends when the reasons
    just read are the ones that were shown, and arms anew when they
    are not; the later clicks of a double-click and the repeats of a
    held Enter or Space are not that click (`saveBackClickCounts`,
    `saveBackStepOf`). Showing another map disarms, and so does a load
    of the template, its undo or its redo;
  - else one `layout.saveAsTemplate { map, name, replace, own: true }`
    under the name just read, so a rename elsewhere is kept
    (`EditorWrites.saveAsTemplate`, queued behind this client's writes
    of the map). The page is held meanwhile as for a load (gestures,
    the Setter maps group). The map is not written: its token does not
    move and there is no undo entry.
- **After a save back** one line says so (`-saved`: the name, the
  pictures copied to the club's graphics in `data-promoted`, those left
  out in `data-skipped-images`), the session's `updatedAt` is the
  reply's, and the club's list (and `graphics.list` after a copy) is
  read again. A template deleted or a name taken between the read and
  the write (`NOT_FOUND` with the template no longer in the list, a
  `CONFLICT` without a version payload) is not an error line: the list
  is read again and the next click starts over. Any other refusal is on
  the page's error line in the server's words, and so is a `NOT_FOUND`
  while the library still has the template: it is the map that is gone (deleted elsewhere), and it is said
  the same way when the list cannot be read to tell the two apart.
- ***Save back* waits** (disabled) while the gallery is open or shows
  a preview, while a write holds the page, and until the shown map's
  page has been read.
- **What is stored** is "Saving a map as a template" with `own`: the
  map's own objects, not the shared ones it draws. The section says
  how many shared objects the map draws that are not stored
  (`-shared`, `data-count`; the page's count).
- ***Done*** ends the session: the section and the URL parameter go,
  the editor stays on the map, and the map and its undo steps stay as
  they are. It is never held: pressed while a save back's read is out,
  that save back sends nothing; pressed during its write, the write
  completes and the section is gone before it could say so.

### The club's page

Rows K10a and K10b. The library has a page of its own: the **Map
templates** tab of Settings (`/settings?tab=templates`,
`library-tab-templates`, `pages/LibraryTemplatesTab.tsx`), among the
club's tabs and for every signed-in user, as the library's procedures
are. No map is shown: the page lists, shows, renames, copies and
deletes (K10a). What a template holds is changed on a map, in Layout
mode: the page makes a blank template and sends the user to an event's
editor for it (*New*, *Edit on a map*; K10b), and Layout mode stores a
map's page under a new name (*Save as template* above).

- **The list** is `clubTemplate.list`, read when the tab opens, when
  the window gets the focus again and after each write of the page. It
  is never stored in the browser.
- **One group per paper** that has a template
  (`libraryGroupsOf`, `lib/template-library.ts`): A4 first, then A3,
  A5 and custom sizes by size, portrait before landscape. In a group:
  the club's rows in the list's order, an old club template tagged
  *old* (beside the club's row of the same name when there is one,
  else after the club's rows), then the built-ins under *Oxygen*,
  named in the user's language. The grouping is the page's; the gallery
  in Layout mode groups by the shown map's paper first.
- **A card** is `TemplateCard`, the gallery's sketch
  (`library-template-card`, `data-ref`, `data-source`, `aria-pressed`;
  an old template carries `library-template-old`). Picking one shows it
  larger in a panel docked beside the cards (`library-template-panel`,
  `data-ref`; above them on a narrow screen) with its name, its paper,
  when it was last changed (*Comes with Oxygen* for a built-in), how
  many objects and pictures it holds and what it places (the control
  description, the map frame, a margin; *objects only* when none). A
  second click on the picked card drops it. A pick brings the panel
  into view where it is not docked (a phone); beside the cards it
  sticks to the window and nothing scrolls. Nothing opens over the
  page: there is no dialog, and what the page's words leave out is
  behind one info button (`library-templates-info`).
- **Pictures.** An image on a card draws as the thumbnail of its club
  graphic (below). A graphic that is gone draws as a crossed box, and
  the panel says how many pictures of the template are missing
  (`data-missing`, `library-template-panel-missing`): loading such a
  template leaves them out ("Loading a template"; the line says the
  count, the info text the rest). "Missing" is "not among the club's
  graphics": deleted since, or an old template's picture that was an
  event's. Until the club's graphics are read every picture is a
  crossed box and nothing is counted; when that read fails one line
  says so (`library-templates-pictures-failed`).
- **Rename** (club rows only; `library-template-rename`): the name
  becomes a field in the panel (`library-template-form`,
  `data-kind="rename"`) with the keyboard in it; one
  `clubTemplate.update { id, name }` with the name trimmed, never with
  `template`, so a rename cannot store over what another browser
  changed in the template. The same name sends nothing. A taken name
  (`CONFLICT`, `isNameTaken`) is said at the field
  (`library-template-form-taken`, an alert the field is described by;
  `aria-invalid`), as *Save as template* says it, and the form keeps the name and the keyboard; a
  row that is gone (`NOT_FOUND`) is said on the tab's error line
  (`library-templates-error`) and the list is read again. Escape or
  *Cancel* leaves the form, and the keyboard is back on the button that
  opened it.
- **Duplicate** (every card: a club row, an old template, a built-in;
  `library-template-duplicate`): the same field asks a name
  (`data-kind="duplicate"`), starting as the template's name with
  *copy* (`copyNameOf`: *copy 2*, *copy 3* when the club has that name;
  within a name's 120 characters); one
  `clubTemplate.duplicate { from, name }`; pictures left out
  (`skippedImages`) are said in one line at the copy
  (`library-template-copy-skipped`); the copy is the picked card
  after.
- **Delete** (a club row or an old template, never a built-in;
  `library-template-delete`, `data-armed`): the button arms on the
  first click and sends on a second, separate click of the same button
  (the later clicks of a double-click and the repeats of a held key do
  not send); one `clubTemplate.remove { ref }`. There is no way back,
  and the armed button says so. The button has a line of its own at
  the panel's width, so it does not move as its words change. A row
  already gone (`NOT_FOUND`) is treated as deleted. Escape, the focus
  leaving the button, another card or a form disarms.
- ***New*** (K10b; `library-template-new`, beside the info button):
  the panel becomes a form (`library-template-form`,
  `data-kind="new"`; no card stays picked) with a sketch of the blank
  page, the name (the same field and the same line for a taken name
  as *Rename*), the paper (`-form-paper`: A4, A3, A5, the sizes
  `NEW_TEMPLATE_PAPERS` names; a custom size comes from a map with
  *Save as template*), the orientation (`-form-orientation`) and the
  event whose map the template is filled on (`-form-event`, below).
  One write, `clubTemplate.create { name, template }` with the blank
  template `{ paper, orientation, objects: [] }` (`blankTemplateOf`),
  then the browser goes to `templateEditHref(<event>, <new id>)`:
  Layout mode of that event with the edit session ("Editing a template
  on a map"). The template exists from that write on, also when the
  user then leaves the editor without a save back: it is a blank card
  on this page, to edit or delete.
- ***Edit on a map*** (K10b; club rows only, `libraryOffers(...).edit`;
  `library-template-edit`): the panel asks the event
  (`data-kind="edit"`, the keyboard in the event field) and goes to
  `templateEditHref(<event>, <id>)`. Nothing is written. A built-in or
  an old template is duplicated first; the info text says so.
- **The event** of both forms is one of `competition.list`, read when
  such a form opens: every event is offered, newest first, as its name
  and day (`eventChoicesOf`), and the form starts on the next one to
  come (today counts), else on the latest. The list does not say whose
  courses a member may edit, so an event is not left out for that:
  Layout mode's session says so there (`reader`). Without an event
  there is nothing to send to and the form's button waits.
- **Not at a phone's width** (`max-width: 639px`, the editor's own
  rule): neither button is shown, since the editor has no Layout mode
  there and would drop the parameter.
- **A refused write** (a venue box, "On a venue box" above; no cloud)
  is on the tab's error line in the server's words, and nothing on the
  page changes: a form stays with its name. On a venue box the page
  lists what the box's own list answers, the built-ins: the page does
  not read the cloud's library and cannot tell that it is on a box
  before a write is refused.
- **One write at a time.** From a write's send until the list has been
  read again the cards, the form's field and the panel's buttons are
  held, so a second Enter cannot send the write twice, Escape cannot
  take the form away from under the write's answer and a card picked
  meanwhile cannot be overridden by the copy. A held key is one press
  on every button of the panel (`oncePerPress`), and a held Enter in
  the field does not send: a held Enter on *Duplicate* opens the form
  and sends nothing. Escape closes any of the four forms (not during
  its write) and the keyboard is back on the button that opened it.
- Neither read of the page is kept in the browser's stored cache
  (`cache-scope.ts`).

**The club's pictures outside an event.** A card's pictures are club
graphics, and the event's graphic routes need an event. Two reads
serve the page:

| | For | Answers |
|---|---|---|
| `clubTemplate.graphics` | any signed-in user | `{ id, version }` of every club graphic (no event's), by id. The version is `graphics.list`'s, `<byte count>-<last change, ms>`, so the caller learns those two of each graphic. Writes nothing: it does not size unsized rows as `graphics.list` does |
| `GET /api/club/graphics/:id/thumb.png` | any signed-in user (`assertClubRestAccess`; 401 anonymous) | the club graphic at most 256 px, as the event's thumbnail route answers it (same headers, `private, immutable`; the page asks it with `?v=<version>`); 400 for an id that is not decimal digits naming a positive number of at most 15 digits (`graphicIdOf`, which the event's graphic routes read an id with too), 404 for an event's graphic or one that does not exist |

Only the thumbnail is served this way, with the byte count and the
time of the last change that make the version: the full picture and a
graphic's name, pixel size and bytes stay behind an event's
`courses.view`.
This is wider than `11-layout-model.md` §4, which has no read of a
graphic without an event: every signed-in member sees a small copy of
each club graphic that is asked for by id, whether or not a template
uses it. **The user's pick (2026-12-10, "Yes, small thumbnails")**,
built as recommended before the answer came. The other option on the
card drew every picture as a crossed box on this page and had neither
read.

### On the Courses page

Rows K15a and K15b. The Courses page (`course-maps.md` "Where sheets
and templates are managed") loads a club template onto the maps of all
courses, or of the courses ticked in the table, without opening a map:
what the bulk *Template* field did until K7a, in the copy-in model.
Onto all courses it sends the same write as Layout mode's *Use on all
courses* ("In Layout mode"); onto the ticked courses it sends that
write with the courses' ids (K15b, "Loading a template"). Nothing
else: no load onto one map, onto All controls or a setter map, no
paper change and no save.

**That the page loads onto ticked courses is the user's pick**
(2026-12-10, "All courses, or the ticked ones": one shared set for the
ticked courses; the others on the card were all courses only, and a
copy in each ticked map). What Replace does then to a shared object
that is for all courses **is his pick too** (2026-12-10, "Narrow them
to the other courses"; "Loading a template"). Both were built as
recommended before he answered.

- **The opener** is *Load template…* (`courses-load-template`) in the
  page's toolbar, shown whenever the event has a course. It is in
  place and disabled, with the reason as its title, for a user without
  `courses.edit` and while no course's map has a layout to load into
  (also while the maps are still being read). A click on it while the
  block is open closes the block; while a load is on its way a click
  does nothing. Nothing is added to the bulk bar.
- **The block** (`courses-template-load`, `components/CoursesTemplateLoad.tsx`,
  `hooks/useCoursesTemplateLoad.tsx`) opens in the page, above the
  table, where the new-course form opens. It is not a dialog and
  nothing of it floats. Its explanation is behind its info button
  (`courses-template-load-info`). The focus goes to its close button
  (`courses-template-load-close`) as it opens and back to the opener
  as it closes, by hand or by a load.
- **What the load is sent onto** (K15b) is chosen in the block, by a
  switch of two under its header (`courses-template-target`, a radio
  group with `data-target`): *All courses* (`-target-all`) and *Selected
  courses (n)* (`-target-ticked`, `data-count`), each with
  `aria-checked`. The block opens on *Selected courses* when a course is
  ticked and on *All courses* when none is. The ticked courses are the
  table's ticks among the live root courses, those a search hides
  included, as a bulk change sends them. *Selected courses (0)* is in
  place and disabled, with the reason as its title, unless it is the
  target already. The screen's word for a ticked course is "selected",
  the bulk bar's. The target never
  changes by itself: when the last tick is taken off while the block
  is on *Selected courses*, it stays there, one line says that no course
  is ticked (`courses-template-target-none`) and the load's buttons
  are off. Nothing is added to the bulk bar, and the cards do not
  regroup as the ticks change: they are grouped by the papers of all
  courses' maps.
- **The list** is `clubTemplate.list`, read each time the block opens
  and again after a refusal, never before the block is first opened.
  The cards (`courses-template-card`, `data-ref`,
  `data-paper`, `aria-pressed`) are the gallery's sketches
  (`TemplateCard`) and each names its paper. First the templates of a
  paper that at least one course's map is on
  (`courses-templates-here`), the club's and then the built-ins under
  *Oxygen*; every other template waits behind one closed disclosure
  with its count (`courses-templates-other`). A built-in is named in
  the user's language. On a venue box the one line of "On a venue box"
  is shown and only the built-ins are listed.
- **Cards of every paper are offered.** Layout mode offers *Use on all
  courses* only for a card of the shown map's paper (the user's pick,
  2026-12-10), because a card of another paper would leave the shown
  map out; this page shows no map, so the rule has no ground here.
  That every paper is offered here is this row's reading, not asked
  of the user. A card of a paper no course's map is on can be picked
  and read; its button is in place, disabled.
- **A picked card** (a click; a second click or Escape unpicks) shows
  what the load will do before anything is sent, as the all-courses
  block of Layout mode does (`components/TemplateAllCourses.tsx`, the
  same component; `coursesSummaryOf` in `lib/template-load.ts` with no
  shown map, so every map is read from the list): `courseMap.list`,
  `pageObject.list` and `course.list` are read again as a card is
  picked and the buttons wait for them (`data-reading`). It says how
  many course maps are written, with their names behind a closed
  disclosure; each course map left out, by name, with the paper it is
  on or that it has no layout; how many objects become shared by all
  courses; the frame, margin or block spot line; the pictures left
  out; what Replace removes; and that the load cannot be undone. The
  ids are the gallery's with the prefix `courses-template`
  (`courses-template-all`, `-all-maps`, `-all-map-names`, `-all-left`,
  `-all-own`, `-all-shared`).
- **Onto ticked courses the summary is that load's** (K15b;
  `coursesSummaryOf` with the ticked ids and the live root courses,
  `data-target` on `courses-template-all`): only the ticked courses'
  maps are counted as written or named as left out; each ticked course
  without a map is named (`-all-no-map`, `data-course`: it gets no
  map, and a map made for it later on this paper draws the set); the
  objects become shared "by the selected courses"; and under Replace,
  beside the maps' own objects, the block says how many shared objects
  are taken off the ticked courses while the other courses keep them
  (`-all-narrowed`, `data-shared-narrowed`), how many of those were
  for all courses and so will not reach a course added later
  (`data-shared-from-all`), and how many are left without a course
  (`-all-shared`, as for all courses). The counts are made with the
  server's own rule (`sharedAfterReplace`). Add or Replace is a
  question also when Replace would only narrow an object.
- **No preview on a page.** The card's sketch and the summary stand in
  for it: the page has no map to draw on. *Edit layout* opens a map
  for whoever wants to look first. Q15's answer ("selecting a card
  previews it on the real page") was given for Layout mode; for a
  load from this page **the user picked "Card sketch and a summary"**
  (2026-12-10; the option built as recommended before he answered; the
  others on the card were to open Layout mode's gallery, and to draw a
  preview in the page).
- **Add or Replace** (`courses-template-all-add`, `-all-replace`) is
  asked only when there is something to replace; otherwise there is
  one button (`-all-use`).
- **The confirm is a second click on the same button** (`data-armed`),
  for every load from this page, since none can be undone (the user's
  pick for a load onto all courses, 2026-12-10). The second click of a
  double-click and a held Enter or Space are not the confirm. The
  button does not move or change size as it arms: both of its texts
  take the same box. Escape takes the confirm back, then unpicks the
  card, then closes the block. As Escape unpicks, the keyboard goes
  back to the card: the buttons it was on went with the pick, and a
  further Escape must still reach the block (to the close button when
  the card is behind the closed disclosure).
- **A confirm is for the words the button was armed on.** The lists
  can be read again between the two clicks (a window that gets the
  focus back, another setter's change). When the load would then do
  something else than the summary said as the button was armed
  (`summaryKey`: the maps written and left out, the counts, the
  target with the ticked ids; not a map's name), the second click
  takes the confirm back and sends nothing; the next two clicks are
  for the words now shown.
- **A change of target, or of the ticks while the target is the ticked
  courses, takes an armed confirm back at once** (K15b): the button
  shows its plain text again, the card stays picked and the summary is
  the new load's. The load that is sent is the one the summary on the
  page was made for: its target is read from that summary, never from
  the table at the click.
- **One write**: `layout.loadTemplate { template, target: { courses:
  "all" }, mode }`, or with `courses: [the ticked ids, ascending]`
  (a list also when every course is ticked: the setter chose the
  ticked courses, and the set is then for those courses and not for
  one added later), with no token and no `changePaper`, sent straight
  to the server: the page has no writes of its own to queue behind,
  builds nothing on a map, and so needs no check that a map is still
  this client's. The page's error line is cleared as it is sent. The
  cards, the load's buttons and the close button are off until the
  reply, and Escape and the opener do nothing.
- **At the reply** the cached `courseMap.resolveSheet` reads are
  dropped, not only marked stale, so a map opened next in Layout mode
  is read anew; `courseMap.list` and `pageObject.list` are read again;
  the block closes and one line (`courses-template-result`, role
  `status`) says the maps written, each map left out with its reason
  and paper, the shared objects made, removed and kept, and the
  pictures left out. The line stays until it is dismissed, the block
  is opened again or the page is left. After a load onto ticked
  courses the line also says how many shared objects were taken off
  the ticked courses and stay on the others (`data-target`,
  `data-shared-narrowed`), and the table's ticks are taken off, as
  after a bulk change.
- **Refused**: the server's words are on the page's error line
  (`course-maps-error`), the block stays with its card, the confirm
  starts over and the lists and `clubTemplate.list` are read again. A
  `TIMEOUT` a venue box answers for its cloud, or a lost reply, can
  stand for a load that went through: the summary read after it shows
  what is there now, and the cached `courseMap.resolveSheet` reads are
  dropped here too.
- **Never written**: old class rows, old setter maps of one course,
  All controls and the setter maps (the server's filter, "Loading a
  template"), and a map's `props` (a moved number or Show names stays,
  §8). Onto ticked courses also not: the maps of the courses that are
  not ticked.

## 10. Overprint sizes

The circle, the line and the number of the course overprint are drawn at
the IOF size for the map's scale unless the event says otherwise. The
event's setting is one value for every map of the event (decision 12 of
`11-layout-model.md` §2). Purple is fixed at the IOF value: there is no
field for it (Q9).

### Stored

`events.overprint`, JSONB, `NOT NULL DEFAULT '{}'`, check
`events_overprint_check` (`jsonb_typeof = 'object'`). The value is
`{ circle?, line?, number? }` (`eventOverprintSchema`,
`packages/shared/src/course-maps/schema.ts`): each a multiplier of the
IOF dimension, finite, above 0 and at most 30. They are the course
layer's three multipliers and scale what `course-layer.md` §3.1's table
says: `circle` the start triangle, the control circle, the finish and
the map-issue and crossing points; `line` the width of those and of the
legs, leaders and course lines (not the out-of-bounds and dangerous
areas' boundary and hatch, nor a page object's); `number` the control
number. A key equal to 1 is not stored (`normaliseEventOverprint`), so
`{}` is "IOF sizes" and the only spelling of it. A stored value that
does not parse is read as `{}` and logged (`readEventOverprint`,
`packages/api/src/course-maps/overprint.ts`): a map still prints.

### The default

What Oxygen draws at the default is the symbol library's dimension
times the document factor (the library's reference scale over the map's
print scale). It was checked on 2026-12-09 against the IOF
specifications themselves, read as text through public copies of the
documents (the PDFs could not be downloaded where the check ran):

| Document | Rule | Reference scale | Start (side) | Control (ø) | Finish (ø) | Line | Number |
|---|---|---|---|---|---|---|---|
| ISOM 2017-2 §3.7, §2.9.1 | "specified in mm at the printed scale of 1:15 000. For larger map scales the symbols shall be enlarged proportionally (to 150% for 1:10 000, to 300% for 1:5 000)" | 1:15 000 | 6.0 mm | 5.0 mm | 4.0 and 6.0 mm | 0.35 mm | 4.0 mm |
| ISSprOM 2019-2 §4.7, §3.1 | "at the printed scale of 1:4 000 … (to 133% for 1:3 000)" | 1:4 000 | 7.0 mm | 6.0 mm | 5.0 and 7.0 mm | 0.35 mm | 4.0 mm |

The libraries hold these values and the enlargement is proportional, so
the default is the IOF size at every scale and no difference was found.
`packages/shared/src/course/__tests__/symbols.test.ts` ("the default
sizes are the IOF documents', enlarged with the map") pins the table at
1:15 000, 1:10 000, 1:7 500 and 1:5 000 for ISOM and at 1:4 000 and
1:3 000 for ISSprOM: circle, both finish rings, line and number within
a micrometre (the symbols are built in whole micrometres), the start
within 5 µm.

**MTBO and ski maps differ.** Oxygen has no course symbols for ISMTBOM
or ISSkiOM: on such a map it draws the foot-orienteering set (ISOM's,
or ISSprOM's at 1:5 000 and larger; `courseDocumentContext`), enlarged
proportionally. Those documents ask for other sizes, read the same way
on 2026-12-09 (text of public copies; the figure labels could not be
tied to their symbols with certainty):

| Document | Read | Against what Oxygen draws |
|---|---|---|
| ISMTBOM 2022 (revision 2, February 2023) §4.9, §3.3.1 | dimensions at 1:15 000; 703 "Footprint 90 m" (ø 6.0 mm); 704 "Arial, 4.0 mm"; figure labels "ø 6.0", "0.6", finish "ø 5.0 (CC)", "ø 7.0 (CC)"; enlargement in steps: 1.2 at 1:12 500, 1.5 at 1:10 000, 1:7 500 and 1:5 000 | control ø 5.0 mm, line 0.35 mm, finish ø 4.0 and 6.0 mm at 1:15 000; proportional, so 2× at 1:7 500 and 3× at 1:5 000 (ISSprOM's set at 1:5 000) |
| ISSkiOM 2019 §3.3.2, §3.2 | dimensions at 1:15 000; 704 "Arial, 4.0 mm"; figure labels "5.5 - 6.0 (CC)", "7.0", "0.50", finish "7.0 (CC)", "5.0 (CC)"; the scale table's factors 1.2 at 1:12 500, 1.5 at 1:10 000, 1.33 at 1:7 500, 1.5 at 1:5 000 (given for the map's symbols; the text read names no rule of its own for the course symbols) | as above |

So on an MTBO or a ski map the default is smaller than its
specification asks at 1:15 000 and larger at the big scales. The
event's setting is the only way to move it. Course symbol sets of their
own for MTBO and ski maps are not planned: the user chose to leave it
and keep it noted (2026-12-09; Pending).

### Which sizes a map draws

`sheetOverprintSizes` (`packages/shared/src/course-maps/resolve-layout.ts`),
called by `resolveSheet` for every kind of map (course, all-controls,
setter):

1. **The map's own sizes**, when the resolved document's circle, line or
   number differs from the default (`legacySizesOf`). A map has sizes
   of its own through a legacy template's `appearance`, or through the
   `appearance` a flat row's layout carries as a legacy value
   (`course-maps.md` "A map's own layout"); no field in the product
   writes either since K13. Own sizes win whole: all three are the
   map's, the event's value is not mixed in. A template that differs in
   purple only has no sizes of its own. **A map leaves its own sizes
   through *Use the event's sizes*** (K7c, below).
2. **Else the event's**: each key of `events.overprint`, 1 where the key
   is missing.

The answer is always `{ circle, line, number }` in that order, so a job
at the default has the bytes it had before K13 and `PRINT_JOB_VERSION`
did not move with it (it was 10 then; `course-print.md` §8.5). The print job
(`buildPrintJob`), the editor's read (`courseMap.resolveSheet`, the
sheet form and the template form the API still answers) and every
venue-box print go through the one rule.

**Use the event's sizes** (K7c; research `11-layout-model.md` §5, the
mixed-appearance case). `courseMap.useEventSizes { id, baseVersion? }`
(`courses.edit`, cloud-owned as every `courseMap.` write) answers
`{ ok, version }` and stores the map's layout **without `appearance`**,
so rule 2 applies from then on. The whole value goes, its purple too
(the purple never prints, Q9). Nothing else of the layout changes, and
`template_id`, `overrides`, `objects`, the window centre and the name
are not written. On an **older map** whose template has the sizes this
is the write that makes it the map's own layout (`writeFlatLayout`: the
layout it is read as, less the sizes; Show names of an older setter map
moves to `props`), with the two exceptions of any first write (§2 "An
older map": template objects end above shared ones; a class's stored
print override stops applying). The template itself is not written, so
another older map on it keeps its sizes. Refused, with nothing written:
an old class row (`PRECONDITION_FAILED`, before the token is looked
at); a stale `baseVersion` (`CONFLICT`, the version conflict with the
row now); a map without a template (`PRECONDITION_FAILED`, the anchor
rule, as a whole-layout save); stored values that do not read
(`PRECONDITION_FAILED` naming why); and **a map that has no sizes of
its own** (`PRECONDITION_FAILED`, "… has no overprint sizes of its own:
it draws the event's"), another purple alone included, so an older map
is not made the map's own for nothing and a caller is not answered with
a token for a write that did not happen. It is not undone: no procedure
writes a map's own sizes (Pending), so Layout mode asks before it sends
(§2). **Final behind a confirm is the user's pick (2026-12-10, "Ask
first, then final")**, against an undo with `Ctrl+Z` through a new
procedure that restores the sizes (decision log, K7c).

The flatten of existing rows (K16a, §6 "Carrying existing rows over")
keeps what each map draws: when every map of an event that prints has
the same sizes of its own (a map the run leaves included, and none that
a class with a stored override may print at other sizes, §6) and the
event's value is `{}`, that value becomes
the event's and the converted maps carry none (a map that had its own
layout before the run is not written and keeps what it stored);
otherwise a map with sizes of its own keeps them in `layout.appearance`
(with the default purple), and an event that has a value already keeps
it.

### On screen

Every map panel that draws courses follows the event's value: the
editor's modes, the competition pages' map, the card readout and the
kiosk (`MapPanel` reads `course.getOverprint` and passes it to
`courseLayerRequest`; at the default the request's `appearance` is `{}`
as before). The browser that saves the setting redraws at once.
Another open tab follows within one poll (`course-layer.md` §7). A kiosk
does not poll: it reads the value again when its panel is mounted, its
window gets the focus or its network comes back, once its answer is a
minute old (`staleTime`), and keeps the sizes it has until then, while
print always uses the server's. Layout mode draws the `appearance` of the
server's answer for the shown map, which is the rule above: a map with
sizes of its own shows them. `editor-layout-state` carries the three as
`data-overprint`.

### API and ownership

- `course.getOverprint` (`kioskOrCoursesViewProcedure`) answers
  `{ overprint }`, the stored value as read.
- `course.setOverprint { overprint }` (`coursesEditProcedure`) stores
  the normalised value and answers it. A value outside the schema is a
  `BAD_REQUEST`. The write moves no version token, is not journaled and
  has no undo.

The column is the cloud's (`course.setOverprint` in
`CLOUD_OWNED_MUTATIONS`, `SETTINGS_REFRESH_PATHS` and
`EVENT_ROW_WRITERS`): a venue box forwards the write and then refreshes
its event row; without its cloud the write is refused
(`412 CLOUD_UNREACHABLE`) and nothing changes. The value travels with
the event row at checkout and at the lease-time refresh, and in a
backup. A cloud that does not send the key leaves a box's value alone.

### Where it is set

The event's settings page (`/…/event`), section **Map print**
(`event-map-print`, `components/OverprintSettings.tsx`), closed until
opened (`event-overprint-toggle`); closed, it reads *IOF standard* or
the keys that differ (`event-overprint-summary`). Open
(`event-overprint`): three fields in per cent of the IOF size
(`event-overprint-circle`, `-line`, `-number`; 100 = IOF, 25 to 400; a
typed value is read to one decimal), **Save** (`event-overprint-save`)
and **Back to IOF** (`event-overprint-reset`: with a value stored it
writes `{}` at once, otherwise it only puts the fields back). A field
that still shows what is stored keeps the stored number as it is
(`overprintOfFields`): a value the field can only show rounded, or one
outside the setting's bounds (the API's are wider), is not rewritten
when another field is saved. A field outside the bounds shows
`event-overprint-invalid` and nothing is sent; a refused save shows the
server's message (`event-overprint-error`) and the stored value stays.
The explanation is behind the section's info button
(`event-overprint-info`). The section is shown with `courses.view` or
`courses.edit` and its fields are editable with `courses.edit`.

Layout mode has no size fields (Q19). Its Paper section's info ends
with a link to the setting (`editor-layout-overprint-link`,
`/…/event#map-print`, which opens the section and scrolls to it). A map
or template with sizes of its own reads *Own overprint sizes: circle
n %, line n %, number n %* in Paper (`editor-layout-own-sizes`), in per
cent of the IOF size to one decimal. They cannot be changed there, only
dropped: ***Use the event's sizes*** under the line
(`editor-layout-use-event-sizes`, K7c; §2, and "Which sizes a map
draws" above) asks first and is final. Whether a map has sizes of its own is an exact comparison
with the default, so a template a hair off it (2.51 mm) keeps its sizes
and reads *circle 100.4 %*: the print of an older map does not change
by a rounding. An old class row's read-only panel (§6) shows neither
the line nor the link.

## Tests

| Layer | Where | What |
|---|---|---|
| unit (shared) | `packages/shared/src/course/__tests__/page-layer.test.ts` | §1 "What is drawn, and by whom": the page layer |
| unit (shared) | `packages/shared/src/print/__tests__/page.test.ts` | `inverseMapLayerTransform` round-trips (0°, 25°) |
| unit (shared) | `print/__tests__/compose.test.ts`, `write-page.test.ts`; `packages/api/src/render/__tests__/pdf-golden.test.ts` | unchanged after the extraction |
| unit (web) | `packages/web/src/map-gl/__tests__/worker-course.test.ts` | the page part: none without a page; its colours after every map colour, the table repeated; the page white-out at the stack's upper white; a text in paper µm; the frame ring; the block; P7: a page-anchored white-out outside crossing the frame's left edge covers the frame outside its shape and not its inside |
| unit (web) | `map-gl/__tests__/engine.test.ts`, `view.test.ts` | the page part uploaded as `P`, drawn after the course part, `pageClip` passed, both released on clear; `scissorOfRing` |
| unit (web) | `lib/__tests__/course-layer-request.test.ts` | `layout`: the page passed through, the course objects only (F12), appearance, window, text values |
| unit (web) | `lib/editor/__tests__/layout.test.ts` | page-view maths: the window, page ↔ view round trips (rotated), y flip, sheet shapes, page bounds, hit-testing (D16: a closed path by its outline, not inside — an object under it reachable; a curved edge along its curve, not its chord; an open path without a closing edge), handles, the block's rectangle, align, page offset, grid; `pathFromView` (handles mapped through the rotated, y-flipped window; a vertex outside clamped) |
| unit (web) | `pages/editor/__tests__/layout-bindings.test.ts`, `layout-model.test.ts`, `lib/editor/__tests__/state.test.ts` | §3: the D16 `P` flow and page-object gestures |
| unit (web) | `lib/editor/__tests__/geometry-gestures.test.ts`, `pages/editor/__tests__/bindings.test.ts`, `polygon.test.ts` | D16's extraction: pressing order, a drag in the caller's units, Alt-drag moves and Alt-click toggles (F18), focus (none for fixed kinds), cancel, insert (smooth, Alt a corner, a filter region a corner; on a curve the split, Alt retracting the new vertex), the shapes with the caller's ids; `selectBinding`'s cases unchanged; `layout_path` is a closed, curved kind of three |
| integration | `packages/api/src/__tests__/integration/course-maps.test.ts` "resolveSheet" | an older map (its three columns written by the fixture, as the fields form wrote them): window centre, page, text values, block, template / sheet split, overprint, sibling windows; its first `saveLayout` stores its own layout and writes no template row (version included); `PRECONDITION_FAILED` without a template; `update { templateId }` is a `BAD_REQUEST`; `NOT_FOUND` for an unknown map |
| integration | `course-maps.test.ts` "a course's first map is made on a template's page…", "supports several maps…", "update: CONFLICT on a stale baseVersion…" | §6: `courseMap.create { templateId }` making a map with its own layout on the template's page, none of its objects, the template its anchor; the list's rows and `resolveSheet`'s print sheet; sheet updates, tokens and `CONFLICT`; a made map saved whole, its anchor's objects untouched and not drawn |
| unit (api) | `packages/api/src/__tests__/retired-layout-names.test.ts` (K17a) | §5 "The template writes are gone", §1, §2, §6: the router has no `mapTemplate.*` and no `layout.setClassOverride` and keeps `layout.classOverrides` and `clubTemplate.list`; the input schemas of `courseMap.update` (strict), `courseMap.saveLayout` (a whole layout only) and `courseMap.resolveSheet` (a map only); no `mapTemplate` prefix among the cloud-owned writes, and such a write does not refresh a box's map rows; and a scan of the non-test sources of the three packages, `e2e/` and `scripts/` for the removed procedure paths, the router, `setClassOverride`, `syncTemplateKey` and `promoteAuto` |
| integration | `packages/api/src/__tests__/integration/retired-layout-api.test.ts` (K17a) | the same over HTTP, as a tab on an older image asks: each of the ten `mapTemplate` paths and `layout.setClassOverride`, as a query and as a mutation with the old client's input, is a 404 unknown procedure and the event's maps, templates and classes and the old club table are byte-equal after (a procedure that exists answers 200 through the same harness); `courseMap.update` with `templateId` (a value or null), `overrides` or `objects`, alone or beside a name, on a map with its own layout and on an older map: 400, nothing written, not the version either, while name and window centre are still written on both; `saveLayout` without a layout (the fields form, with a token, with Show names, a centre alone): 400, nothing written; the whole layout on the older map with a stale token is the conflict answer and writes nothing, and with the row's token it stores the layout and leaves the three columns; `resolveSheet` with a template, a course or no key: 400, a map still read with the answer's shape; `recalculateSheet`'s answer exactly `{ seq, version, templateSeq }` and no template made |
| unit (shared) | `packages/shared/src/__tests__/auto-template.test.ts` | §5, §6: the key, decision (3), `fitOrientation`, `defaultTemplateSettings` |
| unit (shared) | `auto-template.test.ts` "recalculatedLayout…" (K4a) | §6 Recalculate on a map with its own layout: the scale on its own paper and margin, the block on the standard spot with its visibility and cell size, frame, sizes and objects kept; the standard frame when the page turns; custom paper |
| integration | `packages/api/src/__tests__/integration/course-map-layout.test.ts` (K4a) | §1 "What the editor reads": `list`, `get` and `resolveSheet` carry `layout`, a flat row resolves from it alone (no template edit reaches it; without a template it lists, validates and prints, and `resolveSheet` is still `PRECONDITION_FAILED`; it counts among its course's sheets). §2: `saveLayout`'s whole-layout form (round trip, the sizes carried, a null centre, Show names in `props`, a stale token and a row without a template refused, a layout that does not validate refused also with the old form's fields beside it), `courseMap.update`: the three keys that went are `BAD_REQUEST` and write nothing on a map with its own layout and on an older map, name, order and centre go through. §6: a class's print of a flat course sheet; Recalculate on a flat all-controls sheet and setter map (no template made or re-pointed), a course sheet refused. §8: Show names through *Generate* by the row's form, kept by a move and an adoption |
| unit (web) | `lib/editor/__tests__/export-menu.test.ts`, `state.test.ts`, `pages/editor/__tests__/layout-model.test.ts` | Export ▾ entries, routes and what is ensured first, the course's classes one entry each (K14); no Class view in the reducer (K14); the sheet key (`template-key.test.ts` went with the key section, K7a) |
| unit (web) | `lib/editor/__tests__/export-menu.test.ts` "description sheets…", "descriptionSheetsUrl" | F11: the entry opens the dialog, ensures nothing and is never disabled; the URL names the classes, copies mode and cell (and `gap` when given) |
| E2E | `e2e/course-editor-layout.spec.ts` "F11: description sheets", `e2e/courses.spec.ts` "Export → Description sheets…" | the dialog from Export ▾ and from the Courses page's menu → `…_descriptions.pdf` with one A4 page per class (`course-print.md` §9.1) |
| integration | `packages/api/src/__tests__/integration/auto-templates.test.ts` | §6 (`autoSheets` as the editor calls it: a first map with its own layout and its key's anchor, the next course turned to fit, parts as copies of part 1, All controls; `saveLayout`'s token: a stale one is `CONFLICT` with the row, none is last writer wins), §7 `maps.pdf?classes=` on older maps; the migration backfill. K14: a stored override makes no class sheet or template, `autoSheets` leaves an old class row alone and gives it no part row; `?classes=` prints an old row as it is, the course's sheet with a stored override applied on a legacy row, the new course's sheets after the class is moved, `copies=runners` on an old row, `courses=` and the unfiltered export without it, `maps=` with it; an old row refused by `saveLayout` (a stale token too), `update` (a stale token too) and `reorder`, unchanged after, deleted by `delete`; the old row of a removed class stays listed, `?classes=` not finding the class and `maps=` printing the row; an old row without a template is passed over by `?classes=` (the class prints its course's sheet), refused by `maps=`, listed and still read-only; `resolveSheet { classSeq }` a `BAD_REQUEST` |
| integration | `course-map-layout.test.ts` "moved numbers of the all-controls map (K12…)" | §8 "Moved numbers" on All controls: saved by public id and stored by uuid, an unknown id left out, read back, in the job and nothing else of the job moved; omitted keeps, a record replaces, the read sent back changes nothing, `{}` drops the key; an older map takes it with its first whole-layout save, a control without a code is named by its seq, a removed control's entry is not answered; an older setter map's first whole-layout save stores it beside the group with Show names carried over, and props that do not read ignore the field; a stale token and an offset out of bounds write nothing; a course's map ignores the field |
| integration | `setter-maps.test.ts` "moved numbers (K12, §8)…" | §8 "Moved numbers" on a setter map: stored beside the group and Show names, another map's control stored and answered and not drawn, the PDF differs, Show names saved alone keeps the record, a move keeps each map's record (the entry neither follows nor is pruned; moved back, the number is where it was), an adoption, *Recalculate* and a loaded template keep it, *Regenerate* loses it |
| E2E | `e2e/course-editor-layout.spec.ts` "K12: moved control numbers" (2 tests) | §8 "Moved numbers", "In Layout mode". All controls: a click selects a number and sends no `saveLayout` (the Selection line, *Reset position* in place and disabled, one outline on the canvas); a drag is one `saveLayout`, the read answers the one entry, the canvas draws the number there and the print job's sheet carries the same offset (that the PDF differs is K12a's integration test); Ctrl+Z and redo; Delete leaves it; *Reset position* is one write, the button stays where it was, and its undo and the drag's undo are two steps; on a course's map a drag from a number pans and writes nothing and a click selects no number. A setter map: the record is that map's only; *Move to next setter* in the list on the control whose number is selected drops the selection and its outline; the control gone to the other setter map keeps its entry though it is not drawn or printed, a drag of another number sends the whole record and keeps it, and back on the map the number is where it was put |
| unit (web) | `pages/editor/__tests__/layout-bindings.test.ts` "moved numbers (K12…)" | §8 "In Layout mode": the press selects and arms, the grab point kept, one commit; a click writes nothing and the grid does not step the drag; the centre kept inside the frame; Escape during the drag (a release with no point) drops the preview and writes nothing; an own object, a shared one and the block take the press first; no number without the lookup (a course's map), for an unknown id, on a read-only page, with a tool armed; the selected number outlined by its box (around the digits, not over them) and no outline for a number no longer drawn. `shared/src/__tests__/control-label-placement.test.ts` "labelBoxSize": the box is the placer's own |
| unit (web) | `pages/editor/__tests__/layout-model.test.ts` "moved numbers (K12…)", `lib/__tests__/course-layer-request.test.ts` "moved numbers (K12…)" | §8 "In Layout mode", "The record sent": the snapshot holds the read's whole record on All controls and an event's setter map and `{}` elsewhere; `withLabelOffset` sets, replaces and removes one entry and leaves the others; the request carries the drawn sites' entries only (`course-layer.md` §5). `layout-templates.test.ts`: a load's preview, on the map and on all courses, Add and Replace, keeps the record whole |
| unit (api) | `packages/api/src/__tests__/label-offsets.test.ts` | §8 "Moved numbers", the wire and the row: public ids (first code, else seq), unknown keys left out, a control that is gone not answered, the answer stored again is the same record, a shared public id names the control whose code it is, else the first by seq, both ways |
| unit (shared) | `sheet-rows.test.ts` "moved numbers of an all-controls or setter map (K12…)" | §8 "Moved numbers": the props schemas carry the record (a mover that rewrites a setter map's props keeps it), a record that does not parse is no record and the group still reads, `labelOffsetsOfRow` on the two kinds only, a legacy row and the same row with its own layout draw the same |
| integration | `packages/api/src/__tests__/integration/setter-maps.test.ts` "Show names…", "Show names of an older setter map…" | §8 Show names: on a made setter map (its own layout) `saveLayout` stores, keeps and drops `props.controlNames`, never on the all-controls or a course map; Recalculate and Generate keep it; the print path's view options and site names. On an older setter map `overrides.controlNames` (written by the fixture: nothing writes it since K17a) is read by `resolveSheet`, Generate carries it into the new maps' `props`, and the map's first save of its own layout with the key omitted keeps it in `props` and leaves the override as stored |
| unit (web) | `lib/editor/__tests__/maps-list.test.ts` | §2 "The Maps list", "What is shown" (K1): the groups (Setter always since K11, Other only when needed), an old setter map of one course frozen and tagged in the Setter group after the event's, a removed course's in Other (K11), every row once, a course's entry and its nested sheets (own, class, variant courses'), a sheet without a template, the stable keys, the one rule (no pick; a pick under its course; another course picked; the row deleted; a pick lapses, `keptPick`), the arrow-key steps, the canvas view of an entry |
| unit (web) | `lib/editor/__tests__/state.test.ts` "Layout has no view", `url.test.ts` "Layout has no view", `layout.test.ts` "the paper line", `pages/editor/__tests__/layout-bindings.test.ts` | §2 (K1): entering Layout leaves view All, the view action does nothing there; no `view` with `mode=layout`, `layoutAllControls`; the paper line's text shape at the page's own top-left corner, running towards its top-right one however the window is turned, drawn only when given |
| E2E | `e2e/course-editor-layout.spec.ts` "K1: the Maps list" | §2 (K1), regression tests for 11-layout-model §1: issue 1 — a setter map, *All controls* and an old class row (tagged *old class layout*, K14) each give way to the next pick and to a course picked in Course mode, a lapsed pick does not come back with its course (A, B, A), the list, the inspector, the top bar and `sheet=` agreeing after every pick; issue 2 — no template view (K7a): a second sheet and *Setter 2* each show a map with nothing leading into a template and the top bar naming the map, and an old `template=` link opens the course's map and loses the param; issue 4 — the entries' sheets are exactly `courseMap.list`, a second sheet nested, a course without a sheet (*no map yet*) and a sheet without a template (*no layout*); the top bar (no course picker or view group), the Maps toggle (list out of the DOM, the map wider, remembered over a reload, not in the URL), arrows / Home / End / Enter, one entry in the tab order, Tab leaves, a tool key with the focus on an entry |
| unit (web), E2E | `lib/__tests__/map-viewport.test.ts` "text of the UI layer"; `e2e/course-editor-layout.spec.ts` "the paper line on a map with a meridian tilt of …" | §2 the paper line (`docs/bugfixes/layout-paper-line-leans.md`): a UI-layer text undoes the overlay's turn or runs along a line it is given; with a tilt of 3° and of −3° put into the answers that carry one, the paper's top edge is level on the screen and the line runs along it from the paper's top-left corner, 6 px above, on a course's map and a setter map; a setter number's digits (§8) are level |
| unit (web) | `lib/__tests__/course-layer-request.test.ts` "a sheet that prints no course is drawn from its own group (K2)", "a course's sheet draws that course only (K2)"; `pages/editor/__tests__/layout-model.test.ts` "what the sheet prints of the controls (K2)"; `lib/editor/__tests__/maps-list.test.ts` | §1 "What the canvas draws" (K2): a group with a course highlighted (its sites only, by code, no structure, `allControls`, `setterMarks`), every kind in the group, the top-bar course's filters ignored, the all-controls sheet, Show names on the group, `all`-scoped objects only, an empty group, `layoutSiteFilter`; a course's sheet without other courses' starts, and nothing (no setter marks) when its course is not drawn; `sheetSitesOf` per sheet kind; a course's setter map counts as a map that prints no course |
| E2E | `e2e/course-editor-layout.spec.ts` "K2: a setter or all-controls map draws what prints" | §1 "What the canvas draws", §8 (K2), regression test for 11-layout-model §1 item 5, with course A selected throughout: *All controls* draws the print job's site count and no leg (and a start made in the test); *Setter 2* draws its group and the code of a control X is purple ink on the canvas; *Setter 1* draws exactly its group (`courseMap.list`'s `setter.controls`), every label a code of `print-job?maps=<seq>`'s sites, no leg, no ink at X's code; a course's setter map draws its group by code without legs; a course's sheet draws the print job's number of starts, finishes and controls and not a second start the course does not visit |
| unit (web) | `lib/__tests__/map-viewport.test.ts` "contentOrigin" | the pointer's origin is inside the container's border (`docs/bugfixes/map-pointer-border-offset.md`): the border added to the border box's corner, the canvas's centre at the box's centre |
| unit (web) | `lib/__tests__/map-viewport.test.ts` "refitted" | §1 "A fitted page follows the canvas" (K3): the same bounds fitted at the new size while the view is the fit's by value; null after a pan or a zoom, without a fit, without a canvas |
| E2E | `e2e/course-editor-layout.spec.ts` "K3: docked rail and panel" | §2 "The rail and the panel", "Inspector" (K3), regression tests for 11-layout-model §1 item 6: list, rail, canvas and panel side by side on one top and bottom, filling the row, the inspector docked and nothing of the editor inside the map box, Course mode as before; a landscape page opens whole and centred, entered twice, follows the canvas while fitted and a zoomed view is left alone, the viewer not remounted; the four sections in order with their titles and fields (K7a: the page's paper, orientation, scale and margin under Paper, no Template section), Paper alone without a map; every info button closed on load and after a reload, opening its text and a collapsed section; under 900 px the list takes the panel's place, the canvas keeps 288 px at 800 and 660 px and a refused paste's line stands under the list; fullscreen keeps the docks; the graphics library a panel section while `I` is armed, clear of the page, inside the fullscreen element, under the list in a narrow window |
| E2E | `e2e/course-editor-layout.spec.ts` "K2: …" (its K3 step), "J12: …" | §2 (K3): no `description-sheet` and no `map-toggle-descriptions` in Layout mode, the switch's state kept for Course mode; the error line inside `editor-layout-panel`; the paste lands on the pointer's pixel (`docs/bugfixes/map-pointer-border-offset.md`) |
| E2E | `e2e/editor-url.spec.ts` "Layout has no view", `e2e/course-maps.spec.ts`, `e2e/course-editor-status.spec.ts` | §2, §4 (K1): no `view=` in Layout; a `sheet=` of another course wins and `course=` follows; `mode=layout&view=all` opens *All controls*; a class link in Layout shows the course's map; an old `template=` link opens the course's map, or *No map selected* without a course, and the param leaves the URL (K7a); a second layout appears nested and shown, *All controls* created from its entry; part 2 of a map exchange picked from the list |
| E2E | `e2e/course-editor-layout.spec.ts` "Show names on a setter sheet" | §8: the checkbox labels `<code> - <name>` in the preview, is stored, one undo entry, kept by Generate |
| integration | `auto-templates.test.ts` "the all-controls sheet on demand" | §6, §7: the all-controls sheet on demand (E-pages) |
| unit (web) | `lib/editor/__tests__/layout-href.test.ts` | §2, §7: the editor URL for a sheet and the retired page links |
| unit (web) | `lib/editor/__tests__/export-menu.test.ts`, `pages/editor/__tests__/layout-model.test.ts`, `lib/__tests__/shell-tabs.test.ts`, `lib/structured-search/__tests__/new-anchors.test.ts` | §2, §6, §7: the Export menu, the layout model, the shell tabs, the search anchors (the new-template form and the template picker went with K15a) |
| E2E | `e2e/course-maps.spec.ts` "the Courses page and Layout mode (E-pages)" | §2, §6, §7: the Courses page and Layout mode (E-pages) |
| E2E | `e2e/course-maps.spec.ts` "export a course that has no map yet" | §7; `course-print.md` §8.6 (G16): device compose = `maps.pdf`, `deviceMemory` fallback |
| unit (web) | `print/__tests__/imports.test.ts` "mapsPdfTarget", `print/__tests__/client.test.ts` | §7 "Where the PDF is made", `course-print.md` §9.1 (G16) |
| E2E | `e2e/course-maps.spec.ts` "the retired Maps and Map templates pages redirect…" | E-pages: `/maps?course=1` → `/courses?course=1`, `/map-templates` → Layout mode; neither tab is shown |
| E2E | `e2e/course-editor-layout.spec.ts` "Course editor auto templates" | §5, §6, §7: auto templates, export; K14: no *Classes* section, no Class view, Export ▾ lists the course's classes and a class prints one page of its course's map without a class row being made |
| unit (shared, web) | `packages/shared/src/__tests__/sheet-rows.test.ts` "old class rows (K14)"; `lib/editor/__tests__/maps-list.test.ts` "an old class row", "the tag beside a name", `frame-fit.test.ts` `defaultSheetFor`, `url.test.ts` "an old Class view link", `pages/editor/__tests__/layout-bindings.test.ts` "a read-only page" | §6 "Old class rows", §2 "An old class row": `isFrozenMapRow`; the entry's `frozen` flag under its course and in *Other maps*; the tag's order (an old class row without a template is tagged as an old class row); an old class row is never a course's default sheet; `view=class&class=` dropped to Course view; the read-only binding draws the sheet and has no handler |
| E2E | `e2e/course-editor-layout.spec.ts` "K14: old class rows" (seeded by `e2e/helpers/old-class-row.ts`, straight in the database: no API makes one) | §2 "An old class row", §6, §7: the tag in the Maps list; Paper alone with the notice, no name or scale field; the rail disabled and `T` arming nothing; a click, a drag on the row's text, `Delete`, a paste of a page object seeded on the app clipboard and Ctrl+D send no layout write (every procedure of a batch counted) and leave the row as stored (the page has three guards of its own, the read-only binding, the key branch and the write functions, and the API a fourth, so one guard removed alone does not fail the test; with the page's frozen flag off it fails); *This sheet* and the class's Export entry each print one page, the print job carrying the row's own text; *Delete this sheet* removes it and shows the course's map. A second test: an old row without a template keeps its tag, has the "without a template" line and *Delete this sheet*, no *Create sheet*, a disabled rail; its class's print job is answered and the row's own refused; deleted, the course's map is shown. Not tested: a viewer without `courses.edit` (the frozen line without *Delete*) |
| E2E | `e2e/course-editor-layout.spec.ts` "Course editor layout" "graphics: upload an SVG…" | E3 (ported from `course-maps.spec.ts`'s legacy layout editor): the graphics picker uploads an SVG (`graphics.upload`), its Place button arms the image tool, a click on the page places it (one `saveLayout`, an `image` row in the list and in `courseMap.get`); selected from the list and deleted, gone from both; J2: the tile's thumbnail loads at 256 px and shows "4096 × 4096 px", *Save to club* adds a club tile, a confirmed delete removes each; J8: the picker opens from `editor-layout-tool-I` |
| E2E | `e2e/course-editor-layout.spec.ts` "J20: several files picked at once…" | J20: three files picked at once, the middle one a `.txt`: both SVGs get tiles and are listed by `graphics.list`, the error names the `.txt` file only |
| unit (web) | `lib/__tests__/graphics-picker.test.ts` "uploads several files in order…" | J20: `uploadEach` sends in order, reports progress, collects named failures and keeps going |
| Unit | `lib/__tests__/map-layout-editor.test.ts`, `pages/editor/__tests__/layout-model.test.ts`, `layout-bindings.test.ts` | J8: `createImageObjectAt` at the graphic's aspect; a white-out fill drops blend; `styleShowOf` per kind; the y-down adapter round trip; `styleChangeOf` as a whole-object write (a removed key stays removed), a box kept on the page, a rotation kept on the page by its turned box, opacity moving nothing, a typed size capped to the printable area; a crop of a rotated, flipped (and already cropped) page image keeping a source pixel in place through `course.imageCorners`; the lock XOR Shift on an image's corner |
| Unit / E2E | `pages/editor/__tests__/layout-model.test.ts`; `e2e/course-editor-layout.spec.ts` (style fields) | J15: `styleShowOf` gives `knockout` on images only; duplicate and paste keep it; in the browser the page image's checkbox saves `knockout: true`, a white-out has none |
| E2E | `e2e/course-editor-layout.spec.ts` "J8: style fields on page objects…" | J8: `I` without a graphic places nothing; an image placed from the picker at its aspect, drawn in its colour; opacity 0 shows the page and 100 removes the key; Multiply and Normal; rotation; width with the lock and one undo; flip H; a crop to the left half and one undo restoring box and crop (each one `saveLayout`); a white-out without blend or lock, its width alone; a text's rotation |
| Unit | `lib/editor/__tests__/transform-gestures.test.ts`, `lib/editor/__tests__/layout.test.ts`, `pages/editor/__tests__/layout-bindings.test.ts`, `layout-model.test.ts` | J9: `boxRing` as `imageRing` and about a pivot; the knob above the top edge, turned; `resizeBox` keeping the opposite corner at 0° and 30°, the lock, the minimum; `rotationAt` (a quarter turn is +90, no jump at the press, 15° steps, normalised); `cropEdge` moving one side and keeping the pixels in place through `course.imageCorners` at 0°, 30°, flipped; its stops; `rotateVertices` / `flipVertices` with handles; a turned rectangle hit as drawn, handles on its turned corners, a text turned about its anchor; the binding's knob drag (90°, Shift steps, a cancel writes nothing), a turned image's corner keeping its opposite with Shift live, a rectangle's ratio only with Shift, crop mode by double-click with edges only and one write; a locked unturned corner kept on the page with its ratio; a move of a turned box kept on the page as drawn without a jump; a turned text's corner taken into its frame; `cropEdge` on top, bottom and left under both flips on a cropped, turned image; `transformPathOf` on a curved path, a flip, the legacy line, kept on the page, boxes refused |
| E2E | `e2e/course-editor-layout.spec.ts` "J9: transform handles on page objects…" | J9: the knob dragged a quarter turn (one `saveLayout`, undo), Shift in 15° steps, Escape mid-drag writes nothing; a double-click shows four crop edges and hides the knob, the right edge dragged a quarter in crops and shrinks the box in one write, undo restores box and crop, Escape leaves crop mode with the image selected; another selection leaves crop mode for good (reselected, corners and no edges); an `L` line's *Turn 90°* and *Flip ↔* each one write |
| Unit / E2E | `pages/editor/__tests__/layout-model.test.ts` (J12), `e2e/course-editor-layout.spec.ts` "J12: Ctrl+D duplicates a page object…" | J12: `duplicatePageObject` 3 mm right and down with a new id, kept on the page; `pastePageObject` centred on the point and kept on the page; in the browser `Ctrl+D` (one `saveLayout`, the copy at +3, +3), `Ctrl+C` and `Ctrl+V` at the pointer (centred there), `Ctrl+X`, a course object's entry refused on the error line with nothing written |
| E2E | `e2e/course-editor-layout.spec.ts` "Course editor layout" "P draws a polygon…" | D16, F18: `P`, two Alt-clicks (corners), a click-drag and a plain click, closed on the first vertex → one `saveLayout`; `courseMap.get` has a closed path of 4 points whose dragged vertex has `hOut` down-right on the page and `hIn` opposite, the plain click's vertex smooth handles, the Alt-clicks' none; the path selected, `V` armed, 4 handles and 4 grips; a double-click on the top edge → 5 points and a focused handle, `Delete` → 4; `Escape` discards a polygon being drawn (no write, `V` armed), `Enter` closes one of three clicks (one write); the sheet's `maps.pdf?maps=` draws more `c` operators than before |
| E2E | `e2e/course-editor-layout.spec.ts` "Course editor layout" | §2, §3: Layout mode from the Courses page, sheet shapes, page objects |
| E2E | `e2e/course-editor-placing.spec.ts` "P1: …" "Layout mode: a toner saver hides…" | P1: on a probe course sheet in Layout mode a 709 `oob_area` (`courseObject.create`) shows purple on the canvas (`inkIn`); with a `toner_saver` elsewhere on the map, no purple pixels are left inside the 709 square (638 purple pixels with the ring at upper white) |
| E2E | `e2e/course-editor-layout.spec.ts` "P7: a white-out outside crossing the frame…" | P7: two 709 squares, one inside every shape, one outside: a toner saver whose first vertex is left of the frame, then one across the frame's bottom with its first vertex inside — the inside square keeps its purple, the outside one shows none; a page-anchored white-out outside rectangle dragged with `V` past the frame's bottom, then past its left edge (one `saveLayout` each) — the same after each |
| integration | `auto-templates.test.ts` "part sheets of a map exchange (F5)" | §6 |
| unit (web) | `pages/editor/__tests__/layout-model.test.ts` "a course sheet's part…" | `layoutRequestOf` carries `section` for a course sheet |
| unit (shared) | `packages/shared/src/__tests__/setter-groups.test.ts`, `auto-template.test.ts` "fitScale" | §8 |
| unit (web) | `lib/editor/__tests__/setter-maps.test.ts`, `export-menu.test.ts` "setter maps" | §8 (`setterSheetsOf`: the event's setter sheets only, K11; "In the Maps list": `setterToolsOf`, what the group offers an editor and a reader and nothing before the list is read, and `setterGroupListed`, a reader of an event without setter maps does not see the group) |
| unit (shared) | `packages/shared/src/__tests__/sheet-rows.test.ts` "old setter maps of one course (K11)" | §8 "Old setter maps of one course": `isFrozenMapRow` and `frozenKindOf` for a setter row with and without a course, a course's own map, All controls, a row that is both |
| unit (web) | `lib/editor/__tests__/export-menu.test.ts` "of a course with variants" | §7 (F8) |
| integration | `packages/api/src/__tests__/integration/variant-pages.test.ts` | §1 `resolveSheet { variantKey }`, `courseMap.list` per variant, §7 the selection (`course-print.md` §9.1 lists it) |
| integration | `packages/api/src/__tests__/integration/setter-maps.test.ts` | §6, §8 (CRS-002: `unassigned`, the `setter_unassigned` issue, the 400, `adoptToSetters`, also when none of the event's setter maps' props parse). K11: `setterMaps` and `adoptToSetters` refuse a call that names `courseId` and write nothing. "an old setter map of one course": one with its own layout and an older one, written by the test, listed and read with their own group and nothing missing while their course holds a control they lack, the event's setter maps not flagged for it; printed by `maps=` and `setter=1` (before the event's own, the selection's order asserted), left out of `courses=` and the unfiltered export, never blocking `setter=1`; every write refused with the row byte-equal (`update`, `saveLayout` with and without Show names, `addLayout`, `useEventSizes`, `reorder`, `loadTemplate` onto it with and without a stale token, `recalculateSheet`, `moveToSetter` onto it; a stale token gets the same answer); a move between the event's setter maps leaving it alone; *Add to nearest* with a control missing going to the event's setter map and leaving it byte-equal, Generate leaving it as it is and not taking its Show names; a removed course's still listed, printed and deleted; "two first Generates at once": with no setter map in the event the second waits for the first and replaces its rows, so two maps are left, not four (the event's advisory lock) |
| unit (shared) | `packages/shared/src/__tests__/setter-groups.test.ts` | `groupSites`, `nearestGroupIndex`; K19a "assignControls": a control leaves the map that held it and is last in the one it joins, several maps and none in one call, a control in two maps leaves both, one already there is not moved, an emptied map, a move to a sheet that is not among the groups left out whole, the input left as it was; `inverseAssignments` restores the groups as sets and groups by `from` |
| integration | `packages/api/src/__tests__/integration/setter-maps.test.ts` "layout.assignToSetters" (K19a, 8 tests) | §8 "Assign to setter maps": three maps, moves to two of them and to none in one call (only the changed rows written, the third map's version as it was, every row byte-equal but its group and version with a moved window, Show names and a moved number on one, the missing control reported as `unassigned`, the All controls print job the same, the answer turned round restoring the groups, a control already there writing nothing); unknown and removed controls in `skipped`; a control in two maps leaving both, by `assignToSetters` and by `moveToSetter` (sent to one of the two: the other is the `from` and the one row written; sent to a third: both left), an unplaced one joining from none, a key of `props` the schema does not know kept by the write, `moveToSetter` of an unknown control `NOT_FOUND`; every refusal with all rows byte-equal (not a setter map, an unknown seq, a good move beside a refused one, the twelve bad inputs, a sheet number beyond the column among them and for `moveToSetter` too, the bounds themselves passing the input check); a map whose group cannot be read refused as a target by `assignToSetters` and `moveToSetter` and left as it is by a move between the others; an emptied map listed, read and printed; two calls at once losing neither's control; a member without `courses.edit` refused. In "an old setter map of one course": `assignToSetters` onto it refused alone and beside a move to one of the event's, and a move between the event's maps leaving it byte-equal |
| unit (web) | `lib/editor/__tests__/setter-maps.test.ts` "distributing controls between setter maps (K19b)" | §8 "Distributing controls": eight colours by setter number, none the overprint purple, the unassigned grey or black; `setterViewOf` (setter order, each control's map, a control of two maps, an old setter map of one course holding nothing); `moveHereOf` (the controls not there already, the two reasons, a control two maps hold); `toggledControls` (a click and a Shift-click on a control and on nothing); `setterBadgeRadiusPx`; `setterToolsOf` `distribute` for an editor and a reader. K19c: `lassoedControls` (added once, in order), `emphasisOf` (on, off, a control of two maps, no map or a map that is gone), `setterViewOf` `outside` from the list's `control_outside_frame` issues (0 without validation, other codes not counted), `recalculateClick` (arm, send, a double-click's second click, another row) |
| unit (web) | `pages/editor/__tests__/layout-bindings.test.ts` "the distribute view (K19b)" | §8 "Distributing controls": no ring with the view off; a ring and a number disc per control, dashed grey and a dash for one in no setter map; the black ring of a picked control; a click, a click on a number, Shift-click, a click on nothing (no frame selection), a Shift-click on nothing (kept), a site the view does not ring; no gesture from a press; a reader's click; a binding that can move numbers takes no press on a number while it is given the view. K19c: no align drag in the view with the frame selected; the lasso (a Shift-press on nothing taken, the outline reported per move, the release adding the controls inside; not from a ringed control or its number, without Shift, for a reader, with a tool armed, a page object taking the press; fewer than three points, nothing inside and a cancelled drag adding nothing); the outline's shape; the rings of an emphasised map and of the others, discs and the picked ring unchanged |
| E2E | `e2e/course-editor-layout.spec.ts` "K19b: distributing controls between setter maps" (2 tests) | §8 "Distributing controls": the button from a course's map shows All controls with the view on; a ring and a number per control matching the list's groups, the list entries' and the rows' colours; the section first in the panel, *Move here* in place and disabled with its reasons; click and Shift-click; one `layout.assignToSetters` for two controls, counts, rings and the server's groups after; the controls still picked; Ctrl+Z and redo as one entry; Delete; Escape twice; a visit to Course mode and another map each leaving the view. A click on a number picking its control and a drag from it writing nothing; a control in no setter map (dashed ring, dash, its line) taken in by *Move here* and put back in none by the undo. In "F10: setter maps": the button disabled with "Generate setter maps first" before there is a setter map. K19c (a third test, the second setter map's window moved away through the API so that its controls are outside its frame): the rows' `data-outside`, line and *Recalculate* follow the list's count; a row's name emphasising its map's rings and nothing sent; zoomed in, a lasso round one control picking it, a second adding another, Escape in the middle of a third adding nothing and dropping the picked controls with the view still on, no write from any of it; *Move here* and the result line's counts; the row's count after the move; a double-click on *Recalculate* only arming it with its box and *Move here*'s unchanged, the next click sending one `layout.recalculateSheet`, the line and button gone and the focus on the row's name; an undo and a redo of the move each disarming an armed *Recalculate*; Ctrl+Z after the refit sending `assignToSetters` only and dropping the result line, redo showing it again; with nothing picked, Escape in the middle of a lasso leaving the view, and the emphasis and the result line gone with the view |
| unit (api) | `packages/api/src/__tests__/map-refresh.test.ts` "refreshesMapRows" | `layout.assignToSetters` forwarded from a box refreshes its map rows, as every `layout.` write |
| E2E | `e2e/course-editor-layout.spec.ts` "F10: setter maps" "a control added after generation…" | §8: with a course's map shown the warning in the Maps list's group, *Add to nearest setter map* by the keyboard as one call with an empty input, the focus on Generate after |
| E2E | `e2e/course-editor-layout.spec.ts` "F10: setter maps" "the Maps list's Setter maps group…" (K11) | §8 "In the Maps list", with a course's own map shown: the group there without a setter map, no section and none of its ids in the panel; the number field's arrows step the number and move no entry, Enter picks nothing; the field and Generate disabled while the template gallery is open; Generate as one call `{ groups: 2 }` with no question, rows without a course, the first new map shown, Show names in Paper; the controls behind a disclosure closed at first and still open on the next setter map; *Move to next setter* by the keyboard with the focus on the disclosure after, and its undo; Recalculate; Export ▾ → Setter maps; Regenerate after one question; a held Enter on Generate sending one call; the disclosure's `aria-controls` only while its list exists |
| E2E | `e2e/course-editor-layout.spec.ts` "K11: an old setter map of one course" | §2 "An old setter map of one course", §8: after the event's two in the group, under its stored name, tagged and `data-frozen`; Paper alone with its line, none of the name, paper, Show names, Recalculate, *Use the event's sizes* or Template controls, the reason behind the info button; the rail and its keys off, a click, a drag, Delete and Ctrl+D sending no write and the row stored as it was; no controls under its entry and Generate still offered; *This sheet* prints one page; one without a template named as what it is with Delete alone; Delete showing the course's own map |
| E2E | `e2e/field-mode.spec.ts` "Field mode on a desktop" "the setter-map picker…" | `course-editor.md` §9: *None* and the event's setter maps, an old setter map of one course not offered (K11) |
| E2E | `e2e/course-editor-status.spec.ts` "F5: map exchange" | §6, §7: map exchange parts as own sheets, `EXCHANGE_WITHOUT_SHEET` |
| unit (shared) | `packages/shared/src/__tests__/course-maps.test.ts` "shared page objects: scope and paper key", `sheet-rows.test.ts` "shared page objects: scope, paper, order", `resolve-sheet.test.ts` "shared page objects on the sheet" (K5a) | §3 "Shared page objects": the scope's shape, the paper key, which maps draw an object, the order, text filled per map |
| E2E | `e2e/course-editor-live.spec.ts` "Layout mode follows others' changes", "Pages outside the editor follow…" (Q5) | §2: the shown map, a shared object and the Maps list follow; a drag refused when theirs came during it, also when it reached the page before the release, for the map and for a shared object; a shown map deleted elsewhere; §10: the overprint sizes follow |
| unit (web) | `packages/web/src/pages/editor/__tests__/layout-shared.test.ts`, `layout-model.test.ts` "shared page objects are drawn between…", `layout-bindings.test.ts` "shared page objects on the page", `packages/web/src/lib/editor/__tests__/write-client.test.ts` "shared page objects" (with "a row made again by an undone delete…"), `undo-guard.test.ts` "an entry of a page object deleted and made again…"; `packages/shared/src/__tests__/sheet-rows.test.ts` "the rule reads public ids…" (K6a) | §3 "In Layout mode": what the page shows ahead of the read, "Drawn on n of m"; the draw order of the request; a press, a drag, the knob, a crop edge and a vertex on a shared object, one id on both lists; §2 "Version tokens" for a shared row; undo steps of a deleted row sent to the row made in its place on that row's own chain, skipped once it changed elsewhere; a made row shown until a later read lacks it |
| unit (web) | `layout-shared.test.ts` "Drawn with: a page object's scope from the panel's boxes", "a scope change of this client's own takes the row off the page at once"; `write-client.test.ts` "share and unshare" (K6b) | §3 "Drawn with": the first share's scope, the boxes' scopes, the box that would leave no map; a share on the sheet's token with a sheet write behind it waiting for its token, an unshare on both tokens, a stale token as a refresh or a skipped undo, the new row after an undone unshare, the rows tied to their sheet, ties across two maps |
| E2E | `e2e/course-editor-shared.spec.ts` "K6b: Drawn with on a page object"; `e2e/course-editor-tools.spec.ts` "Drawn with: one object's scope" (the Course-mode boxes, written before `ScopeEditor` was extracted) | §3 "Drawn with": *This map only* cleared and set, the scope's boxes, the disabled last box, the object leaving the page with its map's course, undo and redo of each; undo of a share putting the object back in its place, a skipped undo taking the sheet's older step with it; a routed `CLOUD_UNREACHABLE` on a share and on a scope change changing nothing; a held share during which a drag writes nothing and after which a drag is one accepted `saveLayout`; a refused undo of a share and of an unshare (routed 412) after which the older layout step is gone and nothing is written, with Ctrl+Z pressed from a box; an older map's template object has the boxes, and sharing it sends `saveLayout` then `share` with no refresh notice, the older columns unchanged, its undo taking it back as the map's own, the other map of the template still drawing its copy (K7a); on that other, older map a share behind another setter's change: the save refused, no share sent, nothing stored; then a share refused after its save (a routed `CLOUD_UNREACHABLE`): the layout stored, the older columns unchanged, the object still the map's own, nothing shared (K7a); a first share from All controls and the *Setter maps* box; a share behind another setter's change of the sheet refused as a refresh; a drag and a share asked while an undo of a share is held, neither sent; an undo of an unshare whose `update { z }` is refused, the object a shared row once and the next drag accepted |
| E2E | `e2e/course-editor-shared.spec.ts` (K6a) | §3 "In Layout mode": drawn and listed on the maps in scope on the same paper, the line naming the skipped map, an off-page shared object as an issue, `Tab`; a drag as one `pageObject.update` shown on another map and in its print job, one undo step, a stale token as the refresh notice; copy, paste and duplicate as own copies, Delete on every map, undo and redo through a new row; a panel field as one `pageObject.update` and no `saveLayout`, its undo on the row made again, skipped (the `undoSkipped` notice) once another setter changed that row; `Ctrl+X`; a row deleted elsewhere leaves the page after the refused write |
| integration | `packages/api/src/__tests__/integration/page-objects.test.ts` (K5a) | §1 the read's `sharedObjects` and what the sheet draws (the template read has none; a shared object off the page is the map's `object_outside_page`); §3 "Shared page objects" through the print job; "Share and unshare": from a legacy row and from a map with its own layout, a template's object refused, the returning object first and with a new id when the map uses its id, both tokens, the stale tokens writing nothing, the round trip giving the starting job; "two writers on one row": an unshare that waits for another writer takes back the body that writer saved, a row deleted first is `NOT_FOUND` and the map is not written (`course-maps.md` API for the router's own rules) |
| integration | `course-map-layout.test.ts` "Layout mode's first write of a legacy row, every shape (K7a)" | §2 "An older map", the proof, on an event with every legacy shape (a course map with overrides and objects of its own on a template with objects and sizes of its own, a part, a plain course map on another template, All controls, a setter map with Show names; a class; a class with a stored print scale; shared objects on the courses and on All controls). The read's `under` and `controlNames` per shape. The whole-layout save of exactly what the read drew, for every row: `layout` set, `template_id`, `overrides` and `objects` byte-equal, the resolved layout equal, the print job equal for the rows without template objects and equal but for the order of the page's objects for the others (the template's object above the shared one after), the class's print, the template's sizes and Show names carried; the class with a stored scale printing 1:5000 before and its course's map at 1:10 000 after, asserted as it is. A first real edit and its undo: the row stays flat, the frozen columns stay, a later change of the template is not followed. As the web sends it: a map without a stored centre saved with the shown window's centre stores that point and prints the same; a legacy setter map with Show names saved with `controlNames: false` reads and prints without them while its `overrides` column still says true |
| integration | `packages/api/src/__tests__/integration/course-map-add-layout.test.ts` (K7a) | §6 "A second layout of a course": a flat source (copy under new object ids, the same course, centre and anchor, the source not written), the names, a legacy source made flat in the same write with its frozen columns untouched and the copy printing what the source printed, a part's second layout of the same part, the refusals (All controls, a setter map, an old class row, no template, a stale token, an unknown id) writing nothing, an unreadable row named and left |
| integration | `packages/api/src/__tests__/integration/course-clone-maps.test.ts` (Q9) | §6 "A copy of a course with its maps", `course-layer.md` §8.2: nothing without the flags; every part and layout with names, order, centre and new object ids, the source not written; an older map copied as it prints; scopes that name the course and those that do not; an unreadable map copies nothing; a root and a variant; a venue box |
| unit (shared) | `packages/shared/src/__tests__/page-template.test.ts` "a layout on another paper (`layoutOnPaper`, K7a)" | §2 "Paper": the same paper is the same layout; another paper or orientation gives the standard frame inside the margin and the block on the standard spot, with the margin, scale, block visibility, cell size and objects kept; custom sizes carried and dropped |
| unit (web) | `pages/editor/__tests__/layout-model.test.ts` "Layout model: the map's own layout (… K7a)", `layout-bindings.test.ts` "nothing on the page is locked (K7a)…", `lib/editor/__tests__/url.test.ts` "an old template link (K7a)…", `layout-href.test.ts`, `lib/structured-search/__tests__/new-anchors.test.ts`, `hooks/__tests__/course-layout-label.test.ts` | §2 "The map owns its layout", "An older map": the snapshot is the read's document without its sizes whatever form the row has, nothing of the legacy columns or the template reaching it; `older` and `written`; `withPaper`, `withMargin`; Q12's count; the draw order of an older map before and after its first write; Show names from the read; a former template object pressed, dragged and deleted as any other. §4: `template=` invalid wherever it is and never written; `/map-templates?template=` to plain Layout mode. The Courses page's `layout:` search key and the layout's text (a standard and a custom paper) |
| E2E | `e2e/course-editor-layout.spec.ts` "K7a: an older map's template object can be selected, moved and deleted…", "a sheet from the Courses page…" | §2 "An older map", "Paper": an older map opens without a write (`data-own="false"`), its template's object listed as its own; a drag of it is the first write (`layout` stored, the older columns and the template's token as before, the print job following with the object above the shared one), undo puts it back and keeps the layout, Delete removes it from this map only; a turn to landscape is one write that puts the frame on the standard frame and the block on the standard spot with a text where it was, prints 297 × 210, leaves the template alone and undoes in one step; a margin change keeps the frame's distance; the shared object left on the other paper is counted in Paper and gone from the list and the print, and back with the undo; old `/map-templates?template=` and `?template=` links open a map |
| E2E | `e2e/course-maps.spec.ts` "the Courses page and Layout mode (E-pages)", `e2e/course-editor-status.spec.ts` (the paper conflict), `e2e/overprint-sizes.spec.ts` | §2, §4, §6 (K7a): no template picker, no *Edit layout* link and "no map" for a course without one; *Create sheet* in Layout mode, then the course's layout as text on the Courses page; *Add a second layout* (`courseMap.addLayout`: nested, shown, named `… 2`, on the first map's paper), its paper changed to A5 alone, *This sheet* one A5 page, both layouts listed on the Courses page, deleted; no Template field in bulk edit; two setters on one map's paper: the second's write on the older token is refused with the refresh notice, the stored layout the first's, the template unwritten |
| unit (shared) | `packages/shared/src/course/__tests__/symbols.test.ts` "the default sizes are the IOF documents', enlarged with the map" (K13) | §10 "The default" |
| unit (shared) | `packages/shared/src/__tests__/course-maps.test.ts` "the event's overprint sizes: `events.overprint`", `resolve-sheet.test.ts` and `sheet-rows.test.ts` "the event's overprint sizes on a sheet" (K13) | §10 "Stored" (the schema's bounds, a key of 1 dropped, an unparseable value) and "Which sizes a map draws" (own sizes win whole, purple alone is not a size, each kind of map) |
| unit (web) | `lib/__tests__/course-layer-request.test.ts` (the event's value on a canvas, nothing sent at the default), `pages/editor/__tests__/layout-model.test.ts` (Layout draws the answer's `appearance`), `lib/__tests__/overprint-settings.test.ts` (K13) | §10 "On screen", "Where it is set" (per cent to one decimal, the bounds, a field at 100 not stored, an untouched field keeps the stored number) |
| unit (api) | `packages/api/src/__tests__/map-refresh.test.ts`, `event-settings-ownership.test.ts` (K13) | §10 "API and ownership": `course.setOverprint` among the writes that refresh the box's event row, and its column's owner |
| integration | `packages/api/src/__tests__/integration/event-overprint.test.ts` (K13); `lease.test.ts`, `venue-print.test.ts`, `backup-restore-roundtrip.test.ts` | §10: the column's default and check; the job at the default unchanged; a value on a course, an all-controls and a setter sheet in the print job and in `resolveSheet` (sheet and template read); a template with sizes of its own keeps them, legacy and flat; an unparseable stored value prints IOF sizes; the procedures (round trip, normalised, no token moved, `BAD_REQUEST`, a viewer refused, the kiosk reads and cannot write); the value on a venue box after checkout and refresh, the box's print byte-equal, an older cloud's row leaving it alone; a restore |
| E2E | `e2e/overprint-sizes.spec.ts` (K13) | §10 "Where it is set" and "On screen": closed and at IOF, an invalid value not sent, 120 % saved and kept over a reload, in the print job, in Layout's `data-overprint` and in Course mode's circle; back to IOF; no size fields in Layout mode, the own-sizes line and its print, the link from Paper's info; a save refused without the cloud (a routed 412) |
| unit (shared) | `packages/shared/src/__tests__/page-template.test.ts` (K8a) | §9 "The template" (the payload's keys and bounds, custom paper, unknown keys dropped, the references, the paper key), "Built-in templates" (four, on the page, placeholders only, parsed by the schema) and the old payload read as a template (what is carried and dropped, an unparseable one) |
| unit (api, web) | `packages/api/src/__tests__/venueForwarder.test.ts`, `map-refresh.test.ts`; `packages/web/src/lib/__tests__/trpc-links.test.ts` (K8a) | §9 "On a venue box": `clubTemplate.` is cloud-owned and a prefix of its own (`club.` and `clubMap.` do not match it), a write refreshes nothing, the client routes it as a cloud write |
| unit (shared) | `packages/shared/src/__tests__/page-template.test.ts` "a template copied into a layout", "a map's page as a template"; `sheet-rows.test.ts` "ownLayoutOfRow…" (K8b) | §9 "Loading a template": add and replace as own and as a shared set, new ids, the frame, margin and spot per Q1, the block's visibility per Q20, the scale and sizes kept, another paper, a custom paper, every built-in onto every paper; "Saving a map as a template": what is kept and dropped, the shared objects first on a map with its own layout and a legacy row's template objects under them (`under`), an id made unique, the round trip; a legacy row's own layout printing the same sheet (course, All controls, a setter map) |
| integration | `packages/api/src/__tests__/integration/template-load-save.test.ts` (K8b); `lease.test.ts` "forwards layout.loadTemplate and layout.saveAsTemplate…"; unit (api) `map-refresh.test.ts` | §9 "Saving a map as a template": the stored page, the event's graphic copied once and reused, a missing and another event's graphic left out, a taken name leaving no copy, `replace` (also under a name another template holds), the order compared with the print job's, the refusals (a map whose stored layout does not parse, by name), a viewer refused, a flat map, All controls and a setter map, through a forwarded call (a new one saved, `replace` refused). "Loading a template" onto one map: add and replace, the row flat and its legacy columns as they were, the print job's objects, the part of the course, the frame and a hidden block, another paper refused and then confirmed, the same layout of every part and second layouts left alone, a part on another paper refused by name and changed with the confirm, a part without a layout or with one that does not parse skipped and named, a built-in and an old template, Show names kept, images kept and left out, the refusals writing nothing (an unreadable named map among them), four loads onto two parts at once. Onto all courses: one shared set on top, the maps' own kept, the skipped maps, All controls, the setter map, the class's row and the A3 map untouched; replace taking shared objects off the courses (deleted, or kept for All controls) and leaving other papers; no map on the paper; a removed course; a load that changes nothing printing the same sheet, a second set on maps with their own layout, an unreadable map named. A save and a load that run out of time answering `TIMEOUT` and leaving nothing. "On a venue box": both forwarded with their body and the event, the typed 412 offline, the box's rows refreshed after |
| integration | `packages/api/src/__tests__/integration/club-templates.test.ts` (K8a); `router-auth-sweep.test.ts`; `lease.test.ts` "forwards every clubTemplate write…" | §9 "The library": the table (defaults, the two checks, the unique name and `legacy_id`, `updated_at`, `created_by` nulled with its user); any member reaches every procedure and an anonymous caller none; the list's order, an old row as a template, a converted and an unparseable one not listed; each write, the name conflict, an event's graphic refused, `duplicate` from each source with `skippedImages`, `remove` of a converted row taking its old row and of an old row that cannot be read by its number; the bounds (500 objects, the size, NUL) and a name unique as written; an unparseable club row not listed, not renamed, removable; eight removes of one row at once. "On a venue box": a forwarded caller on the real router reads the list and is refused every write; a box forwards each write with its body (a request that names no event), does not forward the list, and answers the typed 412 offline |
| unit (api) | `packages/api/src/__tests__/layout-flatten.test.ts`, `layout-flatten-cli.test.ts` (K16a) | §6 "Carrying existing rows over": a row's own layout and how many of its objects are its template's; the lift (every course and All controls, `z` under existing shared objects, a one-course event, two templates on one paper, a course on both, parts, a flat map, setter maps, a class's map and a setter map of one course, a removed course, rows that cannot be read), each copy reason, the order change of a copied map that draws shared objects, a second plan having nothing to do, every map drawing the same before and after (`flattenDraws`); a row whose layout no row may store (a template's scale, a custom paper without sizes) unreadable with its reason; a map without a template, and one that cannot be read, that a class prints; a left map that still prints, or that a class with a stored template or scale may print, keeping the sizes on the maps (`leftMap`); a map no scope names; no room under the stored `z` range; the sizes (default, one value moved, also beside a flat map that keeps its own, mixed, an event with sizes, the purple). The CLI's arguments (one `--event` only), every line it prints, the summary and the exit code |
| unit (api) | `packages/api/src/__tests__/layout-flatten-print.test.ts` (K16a) | §6 "Carrying existing rows over", 11 §5 "What proves identical print": 2 000 seeded random events (every row form and kind, class and setter rows, removed courses, shared objects at the ends of the `z` range, events with sizes, a template no row can store) planned, the plan carried out on the rows as data, and every map resolved before and after with the print's own helpers (`layoutSourceOfRow`, `resolveMapLayout`, `sharedObjectsOfMapRow`, `sheetObjects`, `sheetOverprintSizes`), not `flattenDraws`: page, objects in order, sizes and Show names equal, but for the order of a map the plan marks `reordered`; the same for a map the run leaves that still prints, and for a left map as a class with a stored template or scale prints it (`rowForClass`); every copy reason but `check` and every sizes outcome is reached. And a matrix: each kind of left map (no template, a scale that does not parse on a template at the default or at the others' sizes, a template no row can store, objects that do not parse) with each class override (none, a scale, a template, both), in an event whose other maps have one set of sizes, printed as itself and for the class. Not modelled: a class's print of a map that is converted (the override stops applying, by design) |
| integration | `packages/api/src/__tests__/integration/layout-flatten.test.ts` (K16a) | §6 "Carrying existing rows over": on an event with every legacy shape the print job of every map equal before and after (the copied map above a shared object asserted as it is), the old columns, templates and classes as stored, what is written, the report (classes, images, unused templates, the guard), a class with a stored override printing its course's map after, a second run changing nothing, a dry run writing nothing and saying what the run does; the plain case with sizes moved to the event and a course added after drawing the furniture once; the copy shapes with the print job equal (a course on two templates of one paper, setter maps on different templates, a map with its own layout on the paper, a removed course's map, objects shared before on one course); an event with sizes of its own and objects shared before (every course, under them, sizes kept); a template whose scale no row may store (dry run and run agree, nothing fails, the preflight's `template_columns` lists it); a left map that prints keeping its sizes (nothing moved to the event); a class with a stored scale (a map unreadable for its scale alone prints for the class as before, the value held, `leftMap`; moved without the class); classes with a stored template (a left map prints for its class as before, `noTemplateMap` and `unreadableMap` through the class's paper, the report and the preflight naming a class by the print's rule); the event's sizes read under the lock (a save in flight is waited for and kept); an event that fails rolled back alone; which events a run takes and a removed event by name; the CLI and the preflight job run as processes before and after; the CLI's refusals (a venue box, an unknown event, an unknown or repeated argument: exit 2, nothing written) |
| unit (shared) | `packages/shared/src/__tests__/new-layout.test.ts` (K7b) | §6 "A new map's layout": the most common layout's two votes (page and scale first, then margin, frame and block), ties to the lowest seq, objects and own sizes never taken; the first map of an event; the turn onto the standard spots with the block's visibility and size kept; a setter map's A4 page, its scale by the group, the common margin, 5 mm cells, its block shown on the standard spot when the common layout hides it |
| integration | `packages/api/src/__tests__/integration/flat-creators.test.ts` (K7b) | §5 (the anchor), §6 "A new map's layout", §8: every creator leaves `layout` set, a valid `template_id`, `overrides` `{}` and `objects` `[]`. `layout.autoSheets`: the event's first map, the next course on the most common layout without its objects or sizes, a page turned to fit, older maps counted as they read, a removed course's maps, old class rows and unreadable maps not counted; parts as copies of part 1 under new object ids, an older part 1 stored as its own layout with its frozen columns unwritten and the new part printing what it prints (through the print job: the same page and the same objects in the same order, also with a shared object on the page, where part 1's template objects end above it); an older map without a template given the page and its layout in one write, an unreadable one left, a map that lost its anchor given one back unwritten. All controls made on the common layout, and both repairs; a made map's print job drawing nothing of an anchor that holds the busiest template's objects and sizes; setter maps on A4 with the common margin and 5 mm cells and their block shown where the courses hide theirs, Show names carried in `props` from both row forms. *Recalculate* on an older All controls and setter map: its own layout after, frozen columns byte-equal, no template made or re-pointed; refused without a template or when unreadable. its answer without `createdTemplate`. `courseMap.create` with and without a template; a made map drawing none of its template's objects where an older map on the same template draws them. And an event with older maps and maps with their own layout: neither `autoSheets` over what exists nor the calls that make maps (a first map, `courseMap.create` with and without a template, `setterMaps`) change a print job or write an existing row |
| unit (api) | `packages/api/src/__tests__/club-template-conversion.test.ts`; `layout-flatten-cli.test.ts` "…the club's old templates (K16b)" | §9 "Converting the old templates": a row becomes a club template with its name, the page it reads as and who saved it; a taken name gets `(old)`, `(old 2)`, names given in the run counted, compared as written; a long name cut with its suffix and never inside a character, a blank one read as `Template`; a payload that does not read, or with a graphic id no key holds, left with the reason and taking no name, and one of 501 objects converted; images of a club graphic, an event's (copied once per picture over templates and events), the club's same picture (oldest, same type and size) and a missing one. `--club`, refused with `--event`, a flag with a value refused; the club block's lines, the summary and the exit code; the job script run as a process: `LAYOUT_FLATTEN_CLUB` with any value but `yes` exits 2 before anything runs, and the command line each setting gives |
| integration | `packages/api/src/__tests__/integration/layout-flatten-club.test.ts` (K16b) | §9 "Converting the old templates": on the suite's database with the file's own old rows (`ids`): the dry run writes nothing and its plan is the run's; each row's `legacy_id`, name and `created_by`; a row of the taken name and a hand duplicate untouched; one club copy per picture with the source's bytes, the club's own graphic used, a gone graphic's image left out, the events' graphics kept; the old table byte-equal; **before and after through the library, not the plan**: `clubTemplate.list` shows each template once with the same page picture by picture, and `layout.loadTemplate` into a map of each of two events gives the same page but for the other event's pictures, which are drawn after; the old reference `NOT_FOUND`; a second run writes nothing; every old row still in its table and `remove` of the converted row takes its old row; a name taken, a row removed, a row converted and a graphic deleted after the plan (an event's to copy, the club's to name) each fail their row alone, and the next run converts it; a copy made for a row that then fails is rolled back with it; a removal under way is waited for (the row lock); two runs at once convert no row twice and name the lost rows in a line, and a twin or the name committed while the row's transaction runs fails it in one line; a template of 501 objects converted, listed, loaded, renamed and duplicated whole, and `update` with its own template refused; a connection whose search path lacks the schema; `--club --dry-run` as a process writes nothing, the plain dry run prints the events, their summary, the club block and its summary in that order and `--event` runs no club half, `--club` with `--event` and a venue box exit 2; the preflight's club lines with `club_long_names` and the graphics to copy counted and sized against an independent query |
| unit (shared) | `packages/shared/src/__tests__/sheet-rows.test.ts` "shared page objects left on another paper (K7c, Q12)" | §3 "Left on another paper": the three conditions; another map in scope on the old paper holds an object, one out of scope does not; a class's map, a course's setter map and a map without a paper never hold one; the two flags; uuids and public ids; a custom paper key |
| unit (api, web) | `packages/api/src/__tests__/venueForwarder.test.ts`, `map-refresh.test.ts` (K7c); `packages/web/src/lib/editor/__tests__/write-client.test.ts` "shared page objects moved to a map's paper"; `packages/web/src/pages/editor/__tests__/layout-shared.test.ts` "shared objects and the page's paper" | `courseMap.useEventSizes`, `pageObject.moveToPaper` and `moveBack` are cloud-owned and refresh the box's layout rows; §2 "Version tokens" for a move (every row's token in one write, ascending, behind the sheet's writes and in each row's queue, no sheet token, a stale token a refresh of that row, the way back with each row's paper, undo and redo on this client's own chain and skipped once a row changed elsewhere, a row made again moved as the row it is now); §3 "Only the rows on the page's paper" and "Moved to this paper" (shown ahead of the read, gone at once when undone, shown again when redone), the list's rows as this client last wrote them, and which objects *Move to this paper* offers (the shown map at the page's paper, another map in scope, the maps that never hold one, a map that draws no shared objects) |
| integration | `packages/api/src/__tests__/integration/event-overprint.test.ts` "courseMap.useEventSizes (K7c…)" | §10 "Use the event's sizes": a map's own layout stored without `appearance`, the rest and the frozen columns byte-equal, the job at the event's sizes; an older map made the map's own with the layout it read as less the sizes, its template untouched; Show names of an older setter map carried; the refusals (stale token, old class row, no template, unreadable, unknown, a viewer) with nothing written; a map without sizes of its own, another purple alone included, refused and left a legacy row |
| integration | `packages/api/src/__tests__/integration/page-objects.test.ts` "pageObject: moveToPaper and moveBack (K7c…)", "moveToPaper waits for a writer on a row…" | §3 "Left on another paper": only `paper` and the token change and the map's row is not written (an older map's neither); the maps on the new paper draw the objects below their own; all or nothing for an object on the map's paper already, out of the map's scope, still drawn on another map, a stale token, an unknown map or object, an id named twice, a map that draws no shared objects, a map whose stored values do not read (also for `create`, `share` and `unshare`); 500 rows in one call and back, each with its own token; a viewer refused; the round trip with `moveBack` gives the print jobs it started with, a paper that is not a key, or a longer one than any paper's, refused; a move behind another writer's edit of a row reads the row under its lock |
| E2E | `e2e/overprint-sizes.spec.ts` "Use the event's sizes: …" (two tests); `e2e/course-editor-layout.spec.ts` "K7c: shared objects left on another paper…" (K7c) | §2 "Use the event's sizes": a dismissed confirm writes nothing, an accepted one is one write, the line and the button go, Layout's `data-overprint` and the print job are the event's, an older map becomes the map's own; no undo entry, and a margin change made before it is undone after it by `Ctrl+Z` with the sizes still the event's; refused without the cloud (a routed 412) with the line and the sizes kept. §2 "Move to this paper": the count of two and the offer of one after the page is turned, the rows off the page at once; refused without the cloud; one click one `moveToPaper` and no `saveLayout`, the object on the page and in the print where it was, the map's token unchanged, the object another course's map still draws not offered and still printed there; `Ctrl+Z` one `moveBack` and the offer back, a second undoing the paper change, redo twice |
| unit (shared, web) | `packages/shared/src/__tests__/page-template.test.ts` "the same layout of a course's other parts"; `packages/web/src/pages/editor/__tests__/layout-templates.test.ts`; `packages/web/src/lib/__tests__/template-card.test.ts`; `packages/web/src/lib/editor/__tests__/write-client.test.ts` "a template loaded onto a map"; `packages/web/src/lib/__tests__/cache-scope.test.ts` (K9a) | §9 "In Layout mode": `sameLayoutOfParts` (one part, two parts, second layouts paired by place, a part with fewer layouts left out, the named map in part 2); the gallery's groups (the page's paper first, the club's then the built-ins, the rest counted), a built-in's name key in both languages, a paper key read; the summary (the shown map from the page, the parts written and left, a paper change, anything to replace, the shared objects kept on the template's paper, the pictures left out); the preview (add under the map's own, replace alone, the frame, margin and spot, another paper, an image left out, an older map, the same page for the same input); the card's shapes (the page, the frame and block only where the template has them, each kind, the fills, the cap); the write (one write on the shown map's token behind its writes, `changePaper` only when asked, a part's save waits for the load, a stale token is a refresh, `since`, the maps of one load tied, a load's tie joined to a share's, what runs before the send, a part's token read just before the send is the one linked from so an older step of that part is not this client's own, a part the summary did not name, the load sent again inside a redo on the undo's token and skipped when the server finds the map changed); the list not persisted |
| unit (web) | `packages/web/src/lib/editor/__tests__/write-client.test.ts` "a template loaded onto all courses", "a map saved as a template"; `packages/web/src/pages/editor/__tests__/layout-templates.test.ts` (`coursesSummaryOf`, `previewOnCoursesOf`, `isNameTaken`); `layout-shared.test.ts` "rows a load onto all courses took off the courses" (K9b) | §9 "In Layout mode" *Use on all courses*: the write (one `layout.loadTemplate` with `courses: "all"`, no token and no `changePaper`, behind the course maps' and the shared rows' writes; a later save on the reply's token; an older step of a written map skipped with nothing sent; another setter's token not bridged; the rows made are this client's; nothing tied; a shown map changed elsewhere is a refresh with nothing sent, what runs before the send, and the load behind a write of the shown map the summary did not name); the summary (the maps written by seq and left out by paper or for no layout, a class's and a removed course's map not counted, the objects made and the pictures left out, what Replace removes and keeps, nothing to replace, the frame line); the preview (the own objects kept or emptied, the placeholders on top of the rows drawn, alone under Replace). §3 "Taken off the courses": read with no course up to the known token, believed after a newer read or an own write, an older reply and a row made on the page and not read yet read the same way, the later load's token for a row named twice. *Save as template*: one `layout.saveAsTemplate` behind the map's and its shared rows' writes, no token sent or noted; a taken name (`isNameTaken`: a `CONFLICT` without a version payload) told from a stale token and from other refusals |
| E2E | `e2e/course-editor-templates.spec.ts` "Use on all courses, Add: …", "Use on all courses, Replace: …", "Save as template: …" (K9b) | §9 "In Layout mode". *Use on all courses*: not offered on All controls or for a card of another paper; the block in the panel with no dialog; the maps written (count, names behind the closed disclosure), the map left out with its paper, the objects made, what Replace removes and keeps, "cannot be undone"; the shared preview with placeholders and Replace under the pointer; the focus on the block's first control as it opens and back on *Use on all courses…* as it is left; nothing sent by a double-click or by a held Enter, Escape disarms and then leaves the block; a shown map another setter wrote since is the refresh notice with nothing sent, and the next confirm loads; refused without the cloud on the error line with the block kept and the confirm over; one write with `courses: "all"`, no token, no `changePaper`; with the page's read held, the made rows drawn (Add) and the old rows gone (Replace) at the reply; the result line; each written map's own objects kept (Add) or gone (Replace), the landscape map untouched; the kept row with no course and still drawn on All controls, the other deleted; the undo button disabled and Ctrl+Z sending nothing and saying nothing for a step from before the load on a written map and on a row taken away; the next gesture one accepted save that undoes; another written map that this session had read before the load, picked in the list with its read held, shows no page until the read and then the load's rows (the cached reads dropped, the same call K9a's load makes). *Save as template*: the button and the form in the section, the focus, Escape, Tab in the form; one write with the trimmed name and no `replace`, the map's token unchanged; the stored objects (shared first, then own) and the event's picture copied once; the card in the reopened gallery; the same name refused at the field with nothing stored; another name reusing the club's picture; refused without the cloud with the name kept |
| unit (web) | `packages/web/src/lib/__tests__/template-load.test.ts` (K15a) | §9 "On the Courses page". The summary with no shown map (every course map read from the list: its paper, its own objects); the papers the courses' maps are on (only a course's own map with a layout counts); the groups (a paper a course map is on first, the club's then the built-ins, the rest counted behind the disclosure); the block's steps (`loadStepOf`): a click picks, a click on the picked card unpicks, another card takes the pick and the confirm; the first click arms and the second sends, Add as `add`, Replace as `replace`, the one button as `add`; a later click of a multi-click neither arms nor confirms, the other button takes the arm over; a confirm on a summary that says something else than when the button was armed takes the confirm back and sends nothing, and `summaryKey` differs for a map more or fewer, a map on another paper, an object more, a shared object made or kept for All controls, a picture left out and a frame, and not for a renamed map or a shared object of another paper; Escape takes back the confirm, then the card, then closes; a refusal starts the confirm over and keeps the card |
| E2E | `e2e/course-maps.spec.ts` "Load template…: a block in the page; …"; `e2e/courses.spec.ts` "Load template… is in the toolbar and off, …" (K15a); `e2e/course-editor-templates.spec.ts` "Use on all courses, Add: …", "… Replace: …" unchanged (the block they drive is the shared component) | §9 "On the Courses page". The opener disabled with its reason on an event with no course map, once the maps are read. With a map for every course, each with objects of its own, one on another paper: the opener, the block above the table with the keyboard on its close button, no dialog and nothing fixed or absolute; `clubTemplate.list` read at the first open and again at the second, not before; the club's card and the built-ins of both papers the maps are on listed first, the rest behind the closed disclosure; the info button; nothing said before a pick; a card of a paper no course map is on with its buttons off, and Escape with that card behind the closed disclosure unpicking it with the keyboard on the close button; a second click unpicks; the three lists read again at a pick; the summary (the maps written, their names behind the disclosure, the map left out with its paper, the objects made, what Replace takes off, "cannot be undone"); Add and Replace with no *Back*; a double-click arms, sends nothing and moves neither button, and only the confirm's words are shown on the armed one; a held Enter arms and sends nothing; Escape disarms, unpicks with the keyboard on the card, then closes with the keyboard on the opener; refused as a box without its cloud on `course-maps-error` with the block and the card kept, the confirm over and `clubTemplate.list` read again; Add: one `layout.loadTemplate { template, target: { courses: "all" }, mode: "add" }` and no other key, the block closed, the result line (maps, the map left out, the rows made), the two shared rows of all courses stored, every map's own objects as they were; the line gone when the block is opened again; a map this session had read in Layout mode before the load, opened with *Edit layout* with its read held, shows no page until the read and then the rows stored, once after the refusal and once after the load (each checked to fail with its drop taken out: the cached page was shown); Replace: one write with `mode: "replace"`, the three shared rows of before gone and two made, the written maps' own objects gone, the landscape map untouched; the line dismissed |
| unit (shared) | `packages/shared/src/__tests__/page-template.test.ts` "a shared page object under a Replace load (`sharedAfterReplace`, K15b)" | §9 "Loading a template", the Replace rule. Onto all courses, as K8b: an object on any course is deleted, or kept with no course for All controls or the setter maps; one on no course is untouched. Onto named courses: an object for all courses becomes one for the live courses not named, in their order, flags unchanged; with every live course named it is deleted or kept with no course; a list that names none is untouched; a list that names some loses them and keeps the others in order, a removed course's id too; a list left without a live course is deleted or kept with no course; public ids as uuids; the scope given is not changed |
| integration | `packages/api/src/__tests__/integration/template-load-save.test.ts` "`layout.loadTemplate` onto ticked courses (K15b)" | §9 "Loading a template", `target: { courses: [ids] }`. Add: every part of the named course written, one set scoped to it on top, the earlier shared object's token unmoved, the other course's print job, its maps, the class's old row, All controls and the setter map as stored, the written row's legacy columns and `props` kept. Replace with one shared row per case of the rule (for all courses, with and without All controls; a list with, without and only the named course, with and without the setter maps; one on no course; one on another paper): the stored scopes and tokens, `narrowedShared` and `removedShared`, the print jobs of the named course, another course, the course on A3 and All controls, and the map without a layout named. Every course named: the all-courses objects leave as under all courses, and the set's scope is the list in the order named. Refusals with every sheet and shared object byte-equal after: an empty list, an id twice, an unknown id, a removed course, a variant's own row, 501 ids, an unknown template, a reader of the courses. A named course whose only map is on another paper (nothing made, narrowed or removed). A named course without a map (in the scope, no map made). An older map made flat, an unparsable and a layoutless one named, a second load adding a second set. `narrowedShared` empty for the other targets, `changePaper` not read. Loads onto named courses and onto all courses sent together all succeed. Two Replace loads onto different courses sent together: the all-courses object's scope names neither after, and a row of both courses is left with none (the scope is read under the row's lock). The bounds are the input's own (`too_small`, `too_big`; 500 unknown ids pass them and are refused as unknown) |
| unit (web) | `packages/web/src/lib/__tests__/template-load.test.ts` "a load onto the ticked courses, said before it is sent (… K15b)", "a change of target, or of the ticked courses, takes the confirm back …" | §9 "On the Courses page", the ticked target. Only the ticked courses' maps written or left out, every layout; each ticked course without a map named; with no target the summary is the all-courses one as before; under Replace the counts of rows narrowed (and of those that were for all courses), deleted and kept, by the server's rule; Replace is a question when it would only narrow; every course ticked; no ticked map on the paper (nothing narrowed or removed) and no course ticked; a class's map, All controls, a setter map and a removed course's map never the load's; `summaryKey` differs between all courses and every course ticked, between two ticked sets that write the same maps, and by what Replace narrows; the `target` step takes the confirm back and keeps the card |
| E2E | `e2e/course-maps.spec.ts` "Load template… onto the ticked courses: …" (K15b), after the K15a test, which passes unedited | §9 "On the Courses page", the ticked target. With no tick the block opens on *All courses* and *Selected courses (0)* is disabled with its reason; with two courses ticked it opens on *Selected courses (2)*; the summary of the picked card (the ticked ids, the one course's maps written, the other's map left out by its paper, "shared by the selected courses", one object narrowed that was for all courses, one deleted, the words of both lines); a tick taken off while Replace is armed takes the confirm back at once and the summary follows (seen failing without the rule); the switch to *All courses* takes an armed confirm back, keeps the card and shows that load's summary, and back; the last tick taken off leaves the target on *Selected courses (0)* with its line and every load button off; Replace by a second click sends one `layout.loadTemplate` with `courses: [the id]`; the result line (`data-target`, the maps, the objects made, narrowed and removed, the narrowed words), the tick cleared; stored: the all-courses object's scope is every other root course, the course's own shared object is gone, the two new rows are scoped to the course; opened again with no tick the block is on *All courses* |
| integration | `packages/api/src/__tests__/integration/club-graphics.test.ts` (K10a) | §9 "The club's page", the club's pictures outside an event. `clubTemplate.graphics`: the club's graphics by id with `graphics.list`'s version, to a member with no grant on any event; no event's graphic; nothing written (an unsized row stays unsized, its version unchanged); refused anonymous. `GET /api/club/graphics/:id/thumb.png`: a PNG at most 256 px with the event route's headers and bytes; an SVG, also an unsized one, with nothing filled; 404 for an event's graphic and an unknown id, 400 for an id that is not decimal digits, not positive or out of range (`1e30`, `0x10`, a leading space; the event's three graphic routes the same); the query answered to a venue box's forwarded call; 401 anonymous whatever the id, with or without a kiosk key; everyone with sign-in off |
| unit (web) | `packages/web/src/lib/__tests__/template-library.test.ts`; `cache-scope.test.ts` (K10a) | §9 "The club's page": the groups (one per paper, A4, A3, A5, custom sizes, portrait first; the list's order; an old template beside the club's row of its name; none for an empty list), what a card offers by its source, what a template holds (objects, pictures, missing pictures, not counted before the graphics are read; the block, the frame, the margin), a copy's first name (numbered, within 120 characters), the thumbnail URL, the names shared with the gallery; neither of the page's reads is persisted |
| E2E | `e2e/map-templates.spec.ts` (K10a) | §9 "The club's page". The tab and its URL; the groups in order, the club's rows, the built-ins under Oxygen by their translated names, a card's shapes, an old template tagged in its paper's group; a picture's thumbnail asked without an event and answering a PNG, a deleted graphic's crossed box; the empty panel, no dialog; a picked card's panel (name, paper, objects, pictures, what it places, the missing count), what a built-in and an old template offer, a second click dropping the pick; the info button; the list read again on focus; nothing written by looking. Rename: the field with the focus, a taken name at the field with nothing changed, one `update` of `{ id, name }` with the template's objects untouched, the page held from the send until the list is read again (the read held: a card and Save off, the field read-only, a second Enter and Escape doing nothing); the same name (also with spaces around it) and Escape sending nothing, the focus back on the button after a save and after Escape; a held Enter on Rename and on Duplicate opening the form and sending nothing (checked to fail without the guard: a held Enter made a copy). Duplicate: the first name, one `duplicate`, the copy picked, a missing picture left out and said, the next free name, a built-in copied into the club's rows; a write refused as a box without its cloud on the error line with the form kept; a row deleted under the page said and the list read again. Delete: a double-click and a held Enter arm and send nothing, another card, Escape and a form (with the focus kept on Delete) disarm, the second separate click sends one `remove`; an old template; a row already gone with no error; Layout mode's gallery listing the renamed row and not the deleted one |
| integration | `packages/api/src/__tests__/integration/template-load-save.test.ts` "`own` (K10b): …", "through a venue box …" | §9 "Saving a map as a template": `own: true` stores the map's own objects and none of the shared ones it draws, with the paper, frame, margin and spot as without it; `own` without `replace` makes a new row; the map is not written; `replace` with `own` through a venue box is `FORBIDDEN` |
| unit (web) | `lib/editor/__tests__/write-client.test.ts` "a save back …", `url.test.ts` "editTemplate …", `layout-href.test.ts` "templateEditHref", `pages/editor/__tests__/layout-template-edit.test.ts`, `lib/__tests__/template-library.test.ts` "a new template and the event it is edited on (K10b)" | §9 "Editing a template on a map", "The club's page"; `course-editor.md` §1 "URL". The write client sends `{ map, name, replace, own }` as given, behind the map's writes, and notes no token. `editTemplate`: a uuid, only with `mode=layout`, after `sheet`, round-trips, dropped and named elsewhere or malformed, never written on a phone. `sessionStateOf`: every state and their order (venue before gone, reader first, a failed read). `saveBackCheckOf`: gone, each reason alone and together, none. `saveBackClickCounts`, `saveBackStepOf`: a later click of a multi-click on an armed button does not count; send, arm, arm anew on other reasons or another map, gone. The page: *Edit on a map* for a club row only, the blank template, the events newest first and the first pick (the next to come, today counts, else the latest) |
| E2E | `e2e/course-editor-templates.spec.ts` "K10b: a club template's edit session" (3 tests); the first gallery test (an ordinary session has no `editor-template-session…` id) | §9 "Editing a template on a map". Opened by URL: the section first in the panel and whole above the gallery, the card picked, no POST, no *Use on all courses*, *Save back* waiting while the gallery is open; *Use* with Add; the shared count; one `layout.saveAsTemplate { map, name, replace, own: true }`, the template then holding the map's three own objects and not the shared one, the map's version unchanged; renamed elsewhere: a double-click arms and sends nothing, the button where and as large as it was, a click of its own sends under the new name; another map arms with `otherMap` and going back disarms; a reload resumes and writes nothing; *Done* removes the section and the parameter. The load undone: a save back asks with `otherMap` and sends nothing; redone: nothing is asked. Deleted meanwhile: said, *Save back* disabled and *Done* where it was; a link naming no template; a venue box (`lease.status` rewritten). An old setter map of one course: `frozen`, no gallery, and the next map gets the one opening; that map deleted elsewhere: the refusal on the error line, the template not called gone |
| E2E | `e2e/map-templates.spec.ts` "New asks the name, the paper and the event…", "Edit on a map is offered for a club row only…" (K10b) | §9 "The club's page". *New*: the form in the panel with no card picked, the keyboard in the name field, A4/A3/A5, every event offered and one picked, no name no write, Escape back to the button; a taken name at the field; a refused create (`refuseAsOfflineBox`) on the error line with the form as filled; then one `clubTemplate.create` with the blank template and the editor open on the event with `mode=layout&editTemplate=<id>` and the session naming the template. *Edit on a map*: not on a built-in or an old template; the event field focused, Cancel back to the button; nothing written and the editor's session open; neither button at a phone's width |
| E2E | `e2e/course-editor-templates.spec.ts` (K9a); `course-editor-layout.spec.ts` "the panel's sections", "explanations under info buttons", "an old class row is tagged…" | §9 "In Layout mode": the Template section second in the panel with its info, none on a map without a layout or on an old class row; the list read when the gallery opens; the gallery in the panel in the sections' place, no dialog; this paper's club templates and the built-in under *Oxygen* by its translated name; a card's shapes; the other papers behind a counted disclosure, each with its paper; the focus on the gallery's close button as it opens and back on *Load template…* when it is closed; nothing written by opening and closing. The preview: the page's state and a pixel of the template's red box, no write and the map's token unchanged, the rail disabled and a tool key ignored; Escape, a second click and another map drop it, and the gallery stays closed on the way back. *Use on <map>*: asked only with own objects, Add previewed and Replace under the pointer; one `layout.loadTemplate` on the page's token without `changePaper`; the template's objects under the map's own in the stored layout and the print job; the result line; the next gesture one accepted save; Ctrl+Z the gesture, Ctrl+Z the load (one save, the map as it was, the result line gone), Ctrl+Y (the load's layout, the same ids); with a card picked the undo button is disabled and Ctrl+Z and Ctrl+Y send nothing; the question's line with several objects; Replace. Another paper: the summary names both maps (a second map made the course's part 2 in the test's database), the first click arms and writes nothing, Escape takes it back, a double-click arms and does not send; refused as an offline box with the preview kept; refused on a stale token with the refresh notice; the second click sends `changePaper`, both maps turned, the older map its own; Ctrl+Z turns both back by one save each, Ctrl+Y forward |

## Pending in this chapter

- **Distributing controls between setter maps: what is left** (§8 "Distributing controls"; asked for by the user on 2026-12-11). Built: the call (K19a), the view, click selection and *Move here* (K19b), the lasso, one setter map emphasised, the *Recalculate* offer on the row of a map with a control outside its frame, and the result line (K19c). Not asked and not planned: adding a setter map without *Regenerate*. The name *Distribute controls* is a working name (the user: "We can think about naming later").
- **The distribute view: known limits** (K19b). (1) Only a control the canvas reports as drawn has a ring and can be picked on the map: one without a position has none, and whether a control outside the All controls map's frame has one was not checked; either is moved from its setter map's list as before. (2) No touch: picking is a mouse click (Layout mode's binding takes no touch presses). (3) A control that answers `skipped` (deleted elsewhere since the list was read) is counted in the result line (K19c) and not named; no browser test deletes a picked control before the move. (4) *Move here* does not wait for a save of a setter map that is still in flight from before the view was opened; such a save can then be answered as stale and shows the page's refresh notice. (5) With more than eight setter maps two share a colour; the number on the disc tells them apart. (6) No browser test for a reader's view (the tools and the binding are unit-tested). (7) Not tested: the button's state without an All controls map, and held; that a move the server made nothing of records no undo entry (and shows the result line with its skipped count only); that the undo after a redo is built from the redo's answer (the three are in `LayoutMode` and `SetterSection`, which have no unit harness); a reader's rows with a line and no *Recalculate*, and a reader's emphasis; the lasso over the block or a selected object's handle (a page object taking the Shift-press is unit-tested; none of the three in a browser); that a held key does not repeat the row's *Recalculate*, and that it is disabled while a move or a refit is on its way; that the next move replaces the result line. (8) An undo after a *Regenerate* names a setter map that is gone: the server answers `NOT_FOUND` ("Setter map not found", English only), the entry is dropped and older entries stay usable, as for *Move to next setter*. (9) `Tab` drops the picked controls (it selects a page object). (10) Escape in the middle of a lasso also drops the picked controls, and with none picked turns the view off, as Escape during any drag runs the page's own step after cancelling the drag (§2 "Keys"); a lasso is also cancelled when the pointer leaves the map, as in Course mode. (11) *Recalculate* from a row refits a map that is not on the screen and, as the Paper section's button, sends no token: a change another editor made to that map's window since this page read it is overwritten. The Paper section's button still sends at the first click, without the second click the row's asks for. (12) The line of a map that no longer fits counts the controls and does not name them, and a control description block that grew off the page after a move is not reported on the row. (13) The rows below shift when a line appears or goes. (14) An undo or a redo of a move that is on its way does not disable the section's buttons (only a move or a refit sent from the section does), so a row's refit can be sent beside it. (15) An armed *Recalculate* is disarmed only by the events §8 names: with one such row, short of those, by leaving the view. (16) The result line is a `role="status"` paragraph that is mounted with its text; whether a screen reader announces it was not checked.
- **Movers against other writers: not tested** (K19a, §8 "The locks"). No test holds a mover behind a *Regenerate* to see it answer `NOT_FOUND` for the replaced map, and none runs `assignToSetters` beside a `saveLayout` of one of its rows. The reasoning is §8's (the event's setter lock, the rows locked in seq order, each row read again under the lock; `saveLayout` reads `props` under its row lock). The deadlock of a mover with a `courseMap.reorder` that names the event's setter rows out of seq order (below, K11) is as it was.
- **An emptied setter map is not flagged** (K19a, §8 "Assign to setter maps"): a map whose last control was moved away is listed, prints a page without a control in `?setter=1`, and no validation issue names it. A single move could leave one already; the row's own default, not asked.

- **Moved numbers: known limits** (K12a, K12b; §8 "Moved numbers"). (1) *Reset position* is per number (the user's pick, 2026-12-10): there is no reset for a whole map, so a map with many moved numbers is put back one number at a time. (2) No touch drag: on a tablet a number is not moved (Layout mode's binding does not ask for touch presses: `touchPress`, `course-editor.md` §6). (3) No numbers on a course's own map in Layout mode: those are the course's and are dragged in Course mode (`course-layer.md` §3.5). (4) The arrow keys do not nudge a selected number, and `Tab` does not reach one. (5) A number under a page object or under the control description cannot be pressed until that object is moved; the frame's inner edge is the limit of a drag, so a number cannot be put in the page's margin. (6) A control that is deleted and then restored (an undone delete) finds its number where it was only if no save sent the record in between: the read does not answer a removed control's entry, and a given record replaces the whole one; since K12b every whole-layout save of All controls or a setter map sends the record, so any Layout mode write on that map in between drops the entry. (7) A moved number keeps its distance in map millimetres, so after the print scale is changed it sits nearer to or farther from its circle on paper. (8) Two controls that share a public id (one's code equal to another's seq) cannot both be named in `labelOffsets`: the one whose code it is is taken, else the first by seq (new writes refuse such a clash, so this is older or imported data). (9) Nothing marks a moved number in the setter map's control list or on the canvas until it is selected (`data-moved` on the Selection section's line). (10) Course mode's *All controls* view and Field mode draw the event's controls from the course request, not from a map row, and show no moved number. (11) The delete-then-restore loss of (6) is accepted, not solved: keeping it would need the read to answer removed controls' entries, a server change K12b does not make (decision log, "K12b: the number drag…" item 10). (12) Between a map switch (or a write) and the canvas's next report the lookup of drawn numbers is the previous drawing's, for one worker round trip; a press in that window reads the same drawing the hit test does. (13) No browser test for: a number drag or a reset made while the page is held (dropped) or behind a write in flight (queued), *Number 31 - K* with Show names, a template load's undo and redo on a map with moved numbers (the previews keep the record: `layout-templates.test.ts`), a user without `courses.edit`, a frozen row and a previewed template (each is the binding's `numbers` being absent, unit-tested in `layout-bindings.test.ts`; the gate itself, `takesNumbers` in `LayoutMode.tsx`, is not).

- **Layout mode on the simpler model (slice K).** One layout per map with nothing inherited or locked, templates as club page furniture that is copied in, shared page objects, setter maps for the event only, no class layouts, event-wide overprint sizes: decided by the user on 2026-12-07. Built: the Maps list as the only picker (K1, §2), the canvas drawing what a setter or all-controls map prints (K2, §1), the docked rail and panel (K3, §2), shared page objects (K5a to K6b, §3), no class layouts (K14, §6), the event's overprint sizes (K13, §10), the club's template library without a screen (K8a, K8b, §9), the flatten (K16a, K16b, §6, §9) and **the map's own layout in Layout mode (K7a, §2): whole-layout saves, paper and margin on the map, nothing locked, a second layout, no template view**. Also built: the server half (K7b, §5, §6, §8): every map the server makes has its own layout, chosen from the event's most common course layout, and the event's template writes refuse. Also built: the two Paper actions (K7c, §2, §3, §10) and the template gallery for one map (K9a, §9 "In Layout mode"). Also built: *Use on all courses* and *Save as template* (K9b, §9 "In Layout mode") and the club's Map templates page in Settings (K10a, §9 "The club's page"). Also built: setter maps for the event only, made in the Maps list, with the panel's *Setter maps* section gone and an old setter map of one course read-only (K11, §8, §2). Also built: *New* and *Edit on a map* from that page and a template's edit session in Layout mode (K10b, §9 "Editing a template on a map"). Also built: *Load template* on the Courses page (K15a, §9 "On the Courses page"). Also removed: the event's template procedures with the old club library's four, `layout.setClassOverride`, the fields form of `courseMap.saveLayout`, `courseMap.update`'s three legacy keys and `resolveSheet`'s template input (K17a, §5 "The template writes are gone"). Also done: the guides say what is, the demo's *Showcase* map holds its own layout with one shared page object, and the public shots are retaken from the demo (K17c; the fixture carries that map's anchor until K18, below). Also built: a load onto the ticked courses from the Courses page (K15b, §9 "Loading a template", "On the Courses page"; that the page has this target, and its Replace rule for all-courses objects, are the user's picks of 2026-12-10). Not built: the rest of the removal (K18: the reading of older rows and of the club's old templates; K17b built nothing, since the user's two picks of 2026-12-10 keep the reading rule until K18 and keep the old links). `docs/research/vector-map-pipeline/11-layout-model.md`, `SLICES.md` "Slice K".
- **What K17a left for K18** (§5 "The template writes are gone"; decision log, "K17a: what goes and what stays"). Still served or read: `courseMap.create`'s `templateId`, `overrides` and `objects` (no screen sends them; the test fixtures make their maps with them); the reading of an older map from its template with its overrides and objects, and every refusal that guards it ("No map template is assigned"); the keyed lookup of an anchor (`anchorFor`, `ensureAutoTemplate`) and `template_id` on every row; the answer fields `templateSeq` (`recalculateSheet`), `createdTemplates` (`autoSheets`, `setterMaps`), and `scope` / `template` / `sheet.overrides` on `resolveSheet`; `saveLayout`'s parse of the row's stored overrides before it writes; `clubTemplate.remove`'s delete of the old club row; the sync mirror of `map_templates`. An older map cannot be re-pointed at another template or given one any more: no write does that since K17a.
- **The old club templates' reading rule** (§9 "The library"; the user's pick of 2026-12-10: "Keep reading it until a later cleanup"). The club's old templates that were never converted are still listed and loaded through `pageTemplateOfLegacy`, and `layout-flatten --club` converts them. The rule stays through the release that carries slice K (K17a removed nothing of it and K17b removes nothing of it) and is removed in K18's release, with the reading of the maps' old columns: the `legacy` template reference, `pageTemplateOfLegacy`, `clubTemplate`'s listing and reading of `club_map_templates` and the *old* tag. The conversion must have been run before that release (`docs/migrations/2026-layout-model.md`, "The order of the releases").
- **Old links into the editor** (the user's pick of 2026-12-10: "Keep them working"): `template=`, `class=`, `mode=layout&view=all` and the `/maps` and `/map-templates` redirects are still understood as §2 and `course-editor.md` say, so a bookmark from before slice K opens the editor. Nothing removes them: K17b built nothing, and no later row is planned to.

- **A new map takes no furniture and no sizes from the courses before it** (K7b, §6 "A new map's layout"; research 11 §7 Q6). On an event whose maps are still older maps on a furnished template (before the flatten has run, or on an event the flatten left), a course made now gets the common page without the template's logos, texts and sizes: they are not shared page objects yet. Running the flatten lifts them for the maps that had them; a map made in between is a map with its own layout on that paper without them, which narrows the lift from "every course" to a list of the courses that had them (§6 "Carrying existing rows over"), so the new course stays without until someone ticks it. `docs/migrations/2026-layout-model.md` therefore runs the flatten right after the deploy. The same holds for a new All controls or setter map: it draws furniture only where a shared object ticks it.

- **An anchor is not kept in step with its map** (K7b, §5). A map's anchor is chosen when the map is made (the auto template of its layout's key; part 1's for a new part and the source's for a second layout; the named template for `courseMap.create { templateId }`), so already then it need not have the map's page: a part copied from a part 1 whose paper was changed keeps part 1's first anchor. A later paper or scale change, or *Recalculate*, does not re-point it either (nothing of this image reads it). An image from before slice K that is rolled back to reads such a map through its anchor: at the anchor's page and scale, with the anchor's objects and sizes, a setter map with the anchor's description cells (6 mm on an anchor made with the standard look, else the busiest template's) and without Show names. The release notes say so.

- **Two creating calls at once can make two maps, or fail one of them untyped** (older than K7b and unchanged by it; found in its review). `layout.autoSheets` reads a course's maps and then writes without a lock on the course, so two exports of a course without a map at the same moment can each make its first map (the second is then a second layout nobody asked for; delete it). Two `{ allControls: true }` at the same moment end with one map: the index `course_maps_one_all_controls_per_event` refuses the second, which answers an untyped 500 and succeeds when called again. The repair of a course none of whose maps has a template is not under a row lock either. No test runs two creators at once.
- **A base map beyond 1:100 000 gives a first map that cannot be read** (as before K7b, where it gave an auto template no row could resolve on). The first layout of an event is at the map's scale, a stored layout takes a print scale up to 1:100 000, and `autoSheets` (a course's first map and All controls) stores what the rule gives without parsing it, so on such a map the row it makes is listed as unreadable and prints nothing until it is deleted. A setter map is not affected (its scale is one of the standard five), and `courseMap.create` without a template refuses instead (`BAD_REQUEST`). `setterMaps` stores without parsing too, which cannot fail on scale. No orienteering map has such a scale; `autoSheets` should refuse the same way if one ever does.

- **A map's own sizes cannot be brought back** (K7c, §10): *Use the event's sizes* is final behind a confirm, since no procedure writes a map's own sizes. The user's pick (2026-12-10, "Ask first, then final"), against an undo with `Ctrl+Z`.
- **The count of shared objects on another paper does not name them** (K7a, K7c; §2): the Paper section says how many, and offers to move the ones no map draws. One that another map still draws on the old paper is changed only from that map, and nothing says which map that is.
- **What "still drawn on the old paper" does not see** (K7c, §3 "Left on another paper"): the rule reads the event's maps as stored. A class with a stored template of its own (from before K14) that prints its course's older map on the old paper is not counted, so an object can be moved away from that class's print; production holds no such class. And a map of a removed course on the old paper still counts as drawing (it stays listed until it is deleted): an *All courses* object is then not offered, and one whose scope lists the removed course is offered and refused by the server, which names the map (a removed course drops out of a scope on the wire). Delete that map first.
- **A move is all of the offered objects, to the shown map's paper** (K7c): one of several cannot be moved alone. An offered object is on no page, so it cannot be selected to be narrowed or deleted either; the route is to undo the paper change (or put a map back on the old paper), change the objects there, and change the paper again.
- **No browser test for some of K7c's smaller states**: the move button and *Use the event's sizes* disabled while their write is on its way, the info paragraph of the count, an object left outside the new page after a move (`object_outside_page`), a viewer seeing neither button, and the tokens seeded from `pageObject.list` are covered by the rule's unit tests and the integration tests, not in a browser.
- **The map frame has no handles** (K7a, §2): it follows the margin and the paper. A frame of another size (a title strip above the map, say) is made by loading a template that has one (the gallery, §9 "In Layout mode") or through the API.
- **A custom paper size cannot be entered** (K7a): the Paper field lists A3, A4 and A5, and a custom size only when the map already has it.
- **The order of an older map's objects changes at its first write, and nothing says so** (K7a, §2 "An older map"): an object its template drew under a shared object is over it afterwards. Since K7b two server calls are such a first write too: *Recalculate* on an older All controls or setter map, and `layout.autoSheets` adding a part to a course whose part 1 is an older map (Export ▾ runs it), which changes part 1 without the setter having opened it (§6). Maps flattened by the command are lifted instead where every map of the template agrees (§6), so this is for a map edited before the flatten is run: the release note says to run the flatten right after the deploy.
- **A class with a stored print override prints its course's map from that map's first Layout write** (K7a, §2 "An older map"; §6 "Printing a class"): its own scale or template applied on the older row only. The same holds from the `layout.autoSheets` call that adds a part to a course whose part 1 is an older map (K7b, §6). Nothing in the editor says so at the write; the flatten's report names such classes, and production has none (survey of 2026-12-08). Whether stored overrides are converted or dropped is the gate's (Q14).
- **On an older map a press picks a template's object before a shared one it is drawn under** (K7a, §2 "An older map"): the hit test's order is the new one (own over shared) while the drawing is still the older one. It ends with the map's first write.
- **A control description with cells over 6 mm can reach past the page after a paper change** (K7a, §2 "Paper"): the standard spot leaves room for 6 mm cells. The issue `description_outside_page` says so and the block is dragged in.
- **A map whose template was deleted is offered by neither *Edit layout* nor Layout's default** (K7a; `course-maps.md`), also when it stores its layout and so still prints: a save of it is refused (the anchor rule). No procedure deletes a template since K7b (§5), so this is a row from an older image or a restore; `layout.autoSheets` gives a course none of whose maps has a template its anchors back (§6 step 1), and the all-controls map the same, but a course with one map on a template and one without is not repaired, and neither is a setter map.
- **A course without a map has no *Edit layout* link on the Courses page** (K7a, §4): its first map is made by an export or by *Create sheet* in Layout mode. The picker that made one from the Courses page went with the templates.
- **A tab open from before the release** (K7a, K17a) still shows the template view and sends the old forms, none of which is served: every save it sends (the fields form) and its read of a template are `BAD_REQUEST`, on every map, and its template list and writes are unknown procedures (404), until the tab is reloaded (release note). The typed answers of the rows between (the conflict answer of K4a for a map that had got its own layout, the refusals of K7b and K14) are reached by nobody if slice K goes out as one release: the client that would have met them is the one from before the slice.
- **The Courses page's search key `template:` is `layout:`** (K7a): a saved or typed `template:` filter no longer matches anything; the value is the layout's text (`A4 · Portrait · 1:10000`).
- **Club page templates: what has no screen** (K8a to K10b; §9). Layout mode loads a template onto the shown map (K9a) or onto all courses and saves a map as a new template (K9b); the club's page renames, duplicates and deletes (K10a), makes a blank template and opens a club template's edit session, whose *Save back* stores the map's own objects over the template (K10b). Through the API only: `clubTemplate.create` with anything but a blank template, `clubTemplate.update { template }`, `layout.saveAsTemplate { replace }` without `own`, and saving an old class row.
- **An edit session's limits** (K10b; §9 "Editing a template on a map"). (1) A template has no version token, so *Save back*'s read, compare and write are not one step: a template stored elsewhere between the read and the write is overwritten without the confirm (a deleted one or a taken name is caught by the write). (2) Nothing says whether the map's page differs from what was last saved back, and leaving the editor with changes not saved back asks nothing. (3) The map keeps what the session put on it and nothing marks it; *Done* does not put it back (the user's pick of 2026-12-10, "Keep the map as edited", §9; no row offers to put the map back). (4) The session's section is in Layout mode's panel only: in another mode the session lasts but shows nothing, and the URL carries it with `mode=layout` only, so a reload from another mode ends it. (5) The gallery's one opening is per page load, not per session. (6) `otherMap` knows the loads and saves of this page load only: after a reload the first save back from any map asks. (7) *New* stores the blank template before the editor opens, so a session that is abandoned leaves a blank template in the library. (8) The club's page offers every event of `competition.list`, also one whose courses the member may not edit. (9) The page is held during a save back's write, not during its read of the list: a gesture made in that window is stored by the save that follows it. (10) *Done* removes the section, so a double-click's second click lands on what moves up (the Paper section's name field: the focus, no write), and after *Done* by the keyboard the focus is on nothing. An armed *Save back* is not disarmed by Escape or by the focus leaving it. (11) On a narrow window with the Maps list open the panel is not shown, and the section with it (K9a's limit for the gallery). (12) Not in a browser test, and unit-tested only where a pure rule holds it (`sessionStateOf`, `saveBackCheckOf`, `saveBackClickCounts`, `saveBackStepOf`): the session as a reader; the `pick`, `noLayout` and `unread` lines; the `paper` reason; a confirm that arms anew when the reasons change; the `-failed` line; the list read again after a template deleted or a name taken at the write; a click dropped because the map changed while the list was read; held Enter or Space on the two buttons; the page and the Setter maps group held during the write; the picture counts on the saved line; the session through a mode switch; Escape on the *Edit on a map* form; the opening kept through a key change on a course with variations; no false `gone` after *New* with the club's list cached (the tests open the tab by a full load).
- **Use on all courses has no undo: the user's pick** (K9b, §9 "In Layout mode"; the undo card of 2026-12-10, "Undo one map, ask before all courses"). Its limits as built: the steps dropped are those of the rows the reply names and of the rows tied to them (more than the load touched: dropping too much loses an undo, dropping too little would write back an old page), so an undo entry that names no row survives (a shared object deleted before the load is made again by Ctrl+Z after it, on top of the loaded page); a step of another tab or another setter on a written map is skipped by D6 as after any write; and a load that went through behind a lost reply drops nothing, so the older steps of the written maps are then skipped one by one with the notice.
- **A load from the Courses page: known limits** (K15a, §9 "On the Courses page"). (1) The page's three questions are answered by the user (cards of 2026-12-10), each as built: the load writes to all courses or to the ticked ones as one shared set (row K15b), a template is shown before the load by its card's sketch and the summary, and Replace onto ticked courses narrows a shared object for all courses to the other courses ("A load onto ticked courses: known limits" below). (2) No preview on a real page and no undo: every load is final behind a second click. (3) A course map on another paper is left out and named; nothing on this page changes a map's paper (the bulk *Template* field did, until K7a). (4) A map open in another tab is not told: its next save is refused on a stale token (the refresh notice) and its older undo steps for that map are skipped (D6), as after any other client's write; a shared object a Replace removed is gone under that tab. (5) On an event that has not been flattened, Replace removes the objects of a map's old template too, since they are the map's own once its layout is stored (as for *Use on all courses*; `docs/migrations/2026-layout-model.md`). (6) The page's older floating pieces (the bulk bar, the confirms of bulk apply and delete, the export menu, the import and description dialogs) are as they were. (7) No browser test for: a user without `courses.edit` (the opener's other disabled state), the venue line, the list's loading and failed states, a map left out for having no layout, a picture left out, a `TIMEOUT` or a lost reply, the one *Use* button of an event with nothing to replace (the steps are unit-tested), a phone's width. The hook `useCoursesTemplateLoad` has no unit test of its own: its rules are the pure functions of `lib/template-load.ts` and the browser test. Not asserted anywhere: the buttons off while a load is on its way, the opener doing nothing then, and the browser's half of "a confirm is for the words it was armed on" (the rule is unit-tested; the suite has no cheap way to change a list between two clicks). (8) The summary is the page's reading of the lists it has just read, as in Layout mode ("The all-courses summary is the editor's reading…" below): the server decides under its locks and the result line says what it did. (9) Escape reaches the block only while the keyboard is in it: in a browser that does not focus a button on a click (Safari), Escape after a card picked with the mouse does nothing, and the close button and a second click on the card remain. (10) The block can move once under the pointer: a refusal's line appears above it (the confirm has started over by then, so no click aimed at the old place sends anything), and on a venue box the venue line can arrive after the cards. (11) A failed read of `pageObject.list` is not said: the summary then counts no shared objects (and offers one *Use* button when no written map has objects of its own), as in Layout mode. (12) The load's buttons do not wait for `graphics.list`: until it has answered, no picture is counted as left out.
- **A load onto ticked courses: known limits** (K15b, §9 "Loading a template", "On the Courses page"). (1) The target itself is the user's pick (2026-12-10, "All courses, or the ticked ones"), and so is that Replace narrows an object for all courses to the other courses (2026-12-10). What Replace does to an object for a list of courses (it loses the ticked ones) was on neither card and is the row's own choice. (2) A shared object that was for all courses and is narrowed is a list from then on: a course added or restored later does not draw it, and nothing puts it back on all courses but an edit of its scope in Layout mode. The page says so before the load. (3) The new set is for the ticked courses as a list, also when every course is ticked. (4) The target is chosen in the block, not in the bulk bar (`11-layout-model.md` §5 names a bulk *Load template*): the bulk bar floats, and the block already holds the cards and the summary. This is the row's choice. (5) A map on a variant's own course row is not written by a ticked load (the list cannot name that row) though a load onto all courses writes it, should one exist; under Replace such a map stops drawing an all-courses object that was narrowed, since the narrowed list holds root courses only. (6) An editor open in another tab is not told that a shared row was narrowed (§3 "Narrowed by a load from the Courses page"). (7) The live courses a narrowed scope lists are read in the load's transaction without a lock: a course added while the load runs may be missing from the list. (8) The ticked ids are checked against the courses read just before the transaction: a course removed in between is not refused; its maps are not written and its id stays in the new set's scope, where it draws nothing. (9) No browser test for: a ticked course without a map (the line is unit-tested), Add onto ticked courses, a refusal of a ticked load, a tick changed by another setter's deleted course, a phone's width. Layout mode has no ticked target. (10) While a course is ticked the page's bulk bar floats at the bottom of the window, as it did before this row (K15a's limit 6): with the block open it lies over the block's lower edge or the table's first rows until the page is scrolled. (11) With no course ticked and the target on *Selected courses (0)*, a picked card still shows its summary with no map written and its one button off, as a card of a paper no course map is on does. (12) Two Add loads onto different ticked courses sent together lock no row in common, so their two sets can get the same draw order (`z`); no map draws both sets, so nothing shows. (13) *Selected courses (n)* counts the ticks among the courses that still exist; the bulk bar's count also holds the tick of a course another setter removed meanwhile, so the two numbers can differ until the ticks are cleared. (14) The page does not stop a load onto more than 500 ticked courses: the server refuses it and its words are on the page's error line. (15) The browser test runs in its file's serial group and starts from the maps the tests before it leave (it asserts that state first), as the K15a test does.
- **Only cards of the page's paper offer *Use on all courses*: the user's pick** (K9b; card of 2026-12-10, "Only cards for this map's paper"). A template of another paper is put on all courses from a map of that paper, or from the Courses page, which offers cards of every paper (K15a, §9 "On the Courses page").
- **The all-courses block's smaller rules are K9b's own, not asked of the user** (§9 "In Layout mode"): the confirm is a second click in the panel for every such load; the written maps are a count with their names behind a disclosure while a map left out is always named; one line when the template carries a frame, a margin or a spot; the lists are read again as the block opens; Add or Replace is asked only with something to replace; the reply's tokens are heard and not linked; the cached reads of the maps not shown are dropped after a load. For *Save as template*: the name field starts empty and *Save* waits for a name; a taken name is said at the field in the user's language; *Save as template* never stores over a template (an edit session's *Save back* does, K10b); the saved line on a venue box says where the template is.
- **The all-courses summary is the editor's reading of the lists it has just read** (K9b): the server decides under its locks. A map another setter turned, made or deleted between that read and the write is written or left out by the server's rule, and the result line says what happened, which can differ from what the block said. The block cannot tell a map whose layout no map may store (`unreadable`, §6) from one it writes: it counts such a map as written, the server leaves it out, and the result line names it. The shown map alone is checked just before the send; a change another setter makes to it between that read and the server's write is not seen (on a venue box the read is the box's mirror and the load is the cloud's, so the window is as wide as the mirror is behind), and when the page's read after the load then fails too, the next gesture saves this client's page over that change on the load's token.
- **No browser test for some of K9b's states**: a template that carries a frame (the line is unit-tested as a flag only); a map left out for having no layout; a picture left out by a load or a save; the venue line after a save (the suite runs no box); a lost reply; *Save as template* on All controls or a setter map (the same section and write); the kept row on All controls between the reply and the read (unit-tested; the browser test opens All controls by a fresh read); the dropped cached reads after K9a's load onto a map with parts (the same call, tested through the all-courses load); a save asked for while a share is in flight (it is not sent and the form keeps the name, with no message).
- **The gallery's smaller rules are K9a's own, not asked of the user** (§9 "In Layout mode"): the gallery takes the panel's place while it is open; a card is picked and previewed before *Use*; Add or Replace is asked only when a map to be written holds objects (Q5's "asks each time" read as "each time there is something to replace"); the paper confirm is a second click on the same button, in the panel (Q2 asks for a confirm and names no form), and a double-click is not that confirm; undo and redo are held while a card is picked; the keyboard's focus goes to the gallery's close button and back, and Tab is the panel's while the gallery is open; the cards are sketches in SVG, not rendered pages (Q15); the section is hidden from a user who may not edit; a server refusal is shown in the server's English.
- **Undo of a load onto one map: the user's pick** (K9a, §9 "In Layout mode" "Undo"; card of 2026-12-10, "Undo one map, ask before all courses"). Its limits as built: the undo of a load onto several maps is one save a map, so a save refused part-way leaves the maps before it written back and the rest as loaded (the entry and the older steps of all of them are then dropped); a part is written back as the list held it just before the load, with no token of its own at that read, so a change another setter made to a part in that moment is taken as the state to go back to; and an older map is not made an older map again.
- **A part carries no token into a load** (K8b, K9a): only the shown map's token is sent. A part another setter changed between the editor's read and the load is written anyway (the template goes on top of their change with `add`; `replace` removes the objects they added). The editor reads the list inside the load's queue just before the send, so an undo of the load writes back what the part held then, their change included, and an older undo step of this client for that part is skipped (D6); a change that lands in the one round trip between that read and the server's lock is still bridged as this client's own (`course-editor.md` Pending "D6 edges"). On a venue box that read is the box's mirror of the cloud's maps (only writes are forwarded), so there the window is as wide as the mirror is behind: a part changed on the cloud since the box last mirrored it is linked as this client's own, and an undo of the load writes the mirror's older layout over that change.
- **The summary is the editor's reading of the lists it has** (K9a): the maps a load will write, the paper changes and the shared objects that stay are worked out from `courseMap.list` and `pageObject.list` as last read, by the server's own functions. A list that is behind can name other maps than the server then writes; the result line says what the server did, and a paper change the editor did not see is refused by the server unconfirmed. Not said before the load: with `pageObject.list` not read yet the summary counts no shared objects that stay; a template with a frame or a margin changes those on every part, and the preview shows the shown map only; on a paper change the shared objects of the old paper that stop being drawn are counted only afterwards, by the Paper section's line (§3 "Left on another paper").
- **The preview is not the print** (K9a): it is the page as the editor draws any page, with the template applied by the server's function. Not shown: a picture the event cannot draw is left out of the preview only once `graphics.list` has answered; a template with a margin and no frame keeps the map's frame on the same paper (`applyPageTemplate`, true of the load too; only a template made through the API is like that, a saved one always has both).
- **A card does not draw everything** (K9a, Q15): first line of a text in a generic font, images as uncropped thumbnails, no opacity or blend, at most 500 objects, a fixed eight rows for the block. In Layout mode a club graphic's thumbnail is read through the event (`graphics.list`); on the club's page through `clubTemplate.graphics` and the club's thumbnail route (K10a, §9 "The club's page").
- **No browser test for some of K9a's states**: the section hidden from a user without `courses.edit`; the venue line (the suite runs no box; `refuseAsOfflineBox` stands in for the refusal only); the failed and loading states of the list; a template deleted between the list and the load (`NOT_FOUND`); `TIMEOUT`; a picture left out; the parts left alone line; the redo that sends the load again after a failed read; a load's undo skipped under D6 and the tied maps' steps dropped (unit-tested in `write-client.test.ts`); the gallery in a narrow window, where the open Maps list takes the panel's place and the gallery with it; a held Enter on the paper confirm; Escape from the Add or Replace question, another card taking the confirm back, Replace previewed on focus; another paper's shared objects drawn in the preview; leaving Layout mode with a card picked. No test of any kind for: the section hidden without `courses.edit`, the list's loading and failed states, `NOT_FOUND`, `TIMEOUT`, the redo's re-send from the page (the write client's half is unit-tested), the page's half of the tokens read before a load (the list read and the seeding in `LayoutMode`'s load; the write client's order is unit-tested) and the put-back of a part the summary did not name.
- **Undo is held at the key, not in the queue** (K9a): a step asked for before a card was picked and still waiting behind a write runs under the preview, so "nothing is written while a card is picked" is true of what is asked for then, not of what was already on its way. A load asked for while such a step is in flight is built on the page from before it, as any gesture is.
- **The gallery for someone who does not use a pointer** (K9a): the Replace preview needs hover or focus, so on a touch screen it is not seen before the tap; the summary under a picked card is not announced as it changes (the result line is a status, the failed list an alert). Reopened, the gallery shows the list it read last while it reads again, and a failed re-read then shows that older list without saying so.
- **Which maps *Use on A* writes when a course has parts and second layouts** (K8b, §9 "Loading a template"): the same layout of every part, by the rows' places. That every part is written is Q10's answer and the confirm for the named map Q2's; **which layout of a part is written and the confirm for a part on another paper are K8b's own rules, not asked of the user**. Nothing links one part's layouts to another's, so they are paired by place: a course whose parts have different numbers of layouts loads the parts that have a row at that place, which can be a layout the user thinks of as another one, and one part cannot be loaded alone while another is on a different paper. The gallery names the maps a load will write, the parts it leaves alone and the papers that change before it sends anything (K9a, §9 "In Layout mode").
- **A load can meet `layout.autoSheets` on the same maps** (K8b): that locks the sheets in course order, a load in seq order. Postgres then ends one of the two with an error and nothing of it is written; it is not retried.
- **A load or a save through a venue box has half the time** (K8b): the box's forward gives up after 30 s, the cloud's transaction has 60. On a very large event the box can answer a timeout for a load the cloud then finishes; the box's next refresh shows it. A save the cloud finishes after the box gave up has stored the template, and saving again under that name is then a name conflict.
- **A save with many large images can run out of time** (K8b): the copies are made in the save's transaction (a minute). Measured in the cloud thread: four 16 MiB graphics in about 3 s. A save or a load that runs out on the cloud answers `TIMEOUT` and leaves nothing.
- **The API has no inverse of a load** (K8b): `layout.loadTemplate` writes several maps and shared objects in one call. Layout mode undoes a load onto a map itself, with whole-layout saves (K9a, §9 "In Layout mode" "Undo"); a load onto all courses makes and removes shared objects, which no save puts back, so Layout mode has no undo of it and drops the written maps' older steps (K9b, "Use on all courses has no undo" above).
- **A load onto all courses changes each map's frame and spot** (K8b): with a template that carries them, every course map on that paper gets the template's frame, margin and block spot, also with `add`. A map whose frame was set by hand loses it.
- **A map made flat by a load draws its old template's objects above the shared ones** (K8b, §9): on a legacy row they were under them. The flatten (K16a, §6) lifts a template's objects under the shared ones where it can, and has the same order change for a map it must copy into, which it names (the user's pick, 2026-12-09, §6 "Carrying existing rows over").
- **The flatten is not run by anything** (K16a, §6 "Carrying existing rows over"): an operator runs `layout-flatten` once per instance after the release that carries both halves of K7 (`docs/migrations/2026-layout-model.md`). It is run right after that release is deployed, before maps are made or edited: a map made in between is not converted wrong, but it takes no part in the lift (the item "A new map takes no furniture" above).
- **A copied map that already draws shared objects changes its draw order** (K16a, §6): the map is converted and named in the report (the user's pick, 2026-12-09, "Convert it and list it"). Nothing restores the old order; running the flatten right after the deploy avoids the case.
- **The club's conversion is not run by anything** (K16b, §9 "Converting the old templates"): an operator runs `layout-flatten` (or `layout-flatten --club`) on the cloud; it is safe from the release that carries it, and must have been run before the release that removes the reading rule (which release that is, is with the user: "The old club templates' reading rule" above). Nothing saves to the old library any more (K17a), so one run converts all there is; nothing tells anyone that an unconverted old row exists but the preflight and the dry run.
- **A converted template draws its pictures in every event** (K16b, §9): an old template's image of an event's graphic drew nothing in another event; the converted template names a club copy. This is 11 §5's promotion, and it is not shown to anyone but in the run's report.
- **The converted template and a hand-made copy of the same old template both stay** (K16b): the run adopts nothing, so a library where someone duplicated old templates by hand has each twice after it, one named `(old)`. Removing one is by hand.
- **The club copies the conversion makes are not removed with their template** (K16b), as a save's (K8b).
- **An old template that cannot be read stays in the old table** (K16b): it is named at every run (exit 1) until it is removed. No screen shows it: the new library never did, and the old library, which listed it, is gone (K17a). `clubTemplate.remove` with its number (`{ ref: { source: "legacy", id } }`, the number the run prints) deletes it, by an API call only; otherwise it goes at the drop.
- **A converted template may be larger than the library takes from a caller** (K16b, §9 "Converting the old templates"): an old template of more than 500 objects or 1 000 000 characters is converted as it is, since it was listed and loaded already. `duplicate` copies it whole (as it did the old row: it never checked a bound on what it reads); `update` with a template, and `layout.saveAsTemplate` with `replace`, refuse a template beyond the bounds, so such a row can be renamed, loaded, copied and removed but its page is only replaced by a smaller one.
- **Two runs at once** (K16b): each old row's transaction checks for a twin and the unique `legacy_id` refuses a second one, so no row is converted twice; the later run names the row as failed. Two runs may each make a club copy of one picture (the plan is read before either writes).
- **A venue box is not flattened in place** (K16a): the command refuses there; the box's rows follow the cloud at its next refresh, and a box on an image from before slice K must be checked out again (11 §5 risk 5). Nothing tells a box that its cloud was flattened.
- **A map made while its event is being flattened is not in the plan** (K16a, §6): the locks hold the rows that exist. The next run has nothing to convert on it: a map made since K7b has its own layout. It draws the furniture the run lifted for every course of its paper, once, as any map of that paper (`layout-flatten.test.ts` makes one through `layout.autoSheets` after a run).
- **A left map that does not print today follows the event's sizes once repaired** (K16a, §6, §10): the sizes rule counts the maps that print. A map that cannot be read at all, at the default sizes, draws a moved value after it is repaired, where its template had the default. The lift does guard a repaired map (no set reaches it).
- **A map that was flat before the run keeps sizes of its own** (K16a, §6, §10) even when the same value moves to the event: it is not written, draws what it drew, and does not follow a later change of the event's sizes until *Use the event's sizes* (K7c, §10) drops them, map by map.
- **Show names on a setter map whose `props` do not parse is not carried** (K16a): such a map draws no controls, so its page is the same.
- **The flatten's report is text** (K16a): the CLI prints lines; there is no machine-readable output and no record of a run in the database.
- **The copy of a graphic made by a save is never removed by the library** (K8b): deleting the template leaves the club graphic; club graphics are deleted where they are listed (`graphics.delete`). The old club templates are converted by K16b's run (§9 "Converting the old templates"); until it is run they are listed through the reading rule and each can be duplicated into the new table by hand. The `legacy` reference and the reading rule must be removed a release before `club_map_templates` is dropped (K-drop; the row that removes them is K17b or K18, as the user picks).
- **An old club template's event images are not carried by `duplicate`** (K8a, §9 "The library"): it leaves out an image that is not a club graphic. Copying such a graphic into the club's needs an event the caller may read (the save, K8b) or an operator (the conversion, K16b, which does copy them).
- **A venue box does not show the club's library and cannot change it** (K8a, §9 "On a venue box"): its list is the built-ins, and the cloud refuses a write a box forwards. The refusal is the user's pick (2026-12-09, "No, only on the cloud"). The gallery says so on a box and lists the built-ins only (K9a, this row's choice, as its row says). The club's page lists the same on a box (K10a): a box does not read the cloud's library, by that row's choice, and the page cannot tell that it is on a box until a write is refused. No test sends a forward that names an event through a real box for this router.
- **A club graphic deleted after a template names it** (K8a): the stored template keeps the image, which draws nothing; `duplicate` drops it, and an `update` that still holds it is refused whole. The club's page draws such a picture as a crossed box and counts the missing ones in its panel (K10a); nothing warns when a club graphic that templates name is deleted. An edit session (K10b) takes it out by itself: a load leaves the image out, and *Save back* stores the map's page.
- **Every signed-in member reads a thumbnail of any club graphic: the user's pick** (K10a, §9 "The club's page"; 2026-12-10, "Yes, small thumbnails"). `clubTemplate.graphics` lists the id and version of every club graphic, whether or not a template names it (the version is the byte count and the time of the last change), and `GET /api/club/graphics/:id/thumb.png` answers a copy of at most 256 px to a user with no grant on any event; the full picture, its name and its pixel size stay behind an event. This is wider than `11-layout-model.md` §4. As built: the route rasterises under the print gate for any member (an SVG in a print worker), with no limit of its own; a graphic whose size was never filled is sized on every request (nothing is written, unlike `graphics.list`); on a venue box both reads answer from the box's own table.
- **The club's page: its smaller rules are K10a's own, not asked of the user** (§9 "The club's page"): a tab of Settings, not a route of its own; a panel docked beside the cards and no dialog (the Settings page's other tabs confirm a delete in a dialog); Delete on a second click of the same button, with no way back; a rename sends the name only; a copy's first name; an old template is tagged and stands beside the club's row of its name; the groups' paper order; the error line says a deleted row in the user's language and anything else in the server's words.
- **The club's page: known limits** (K10a). The last rename wins, with no version token (K8a's rule; a version token for the library is closed as not built). A delete says the template's name only: nothing tells which maps were made from it, since a map keeps no link to a template. Any signed-in member can delete any template, and a deleted one cannot be brought back (the club's maps have an owner check; the library has none, by `11-layout-model.md` §7). The list is read on window focus, not pushed: a change in another browser shows at the next focus or write. The page does not say that it is on a venue box. The keyboard: on a wide screen the panel is before the cards in the page's order and shown after them, so from a picked card its buttons are reached by Shift+Tab; after a delete the focus is on no control; a double-click on a card picks and drops it (as in the gallery). An armed Delete is disarmed by the focus leaving it only where a click focuses a button (not Safari, nor Firefox on macOS): there it stays armed until Escape, another card or a form, and still takes a second click. A re-read that fails while a list is shown is not said.
- **No browser test for some of K10a's states**: a member without a grant on any event (integration-tested on both reads), a venue box (a refused write is a routed stand-in), two browsers at once, the phone's layout (the panel above the cards and brought into view by a pick; the first test's assertions hold there, the writes are desktop-only), the failed read of the club's graphics, a focus target that is no longer on the page after a write (dropped, not kept for a later card), no scroll on a pick beside a docked panel, a custom paper's group (unit-tested), the tab in Swedish, an SVG's thumbnail on a card (integration-tested), a taken name when duplicating (the same field and line as a rename's).
- **The built-ins' names are English constants on the server** (K8a, §9 "Built-in templates"): the gallery translates them by id (K9a, English and Swedish), and the result line names a built-in as the gallery showed it. A refusal is in the server's English.
- **Two people editing one template** (K8a): no version token; the last write wins without a notice.
- **Exports and stored lengths do not follow the setting** (K13): the course exports (IOF XML, OCAD, Purple Pen) carry no overprint sizes, and a course's stored length is measured between control centres, so neither changes with it.
- **No size in millimetres beside the per cent** (K13, §10 "Where it is set"): the setting shows per cent of the IOF size only; what that is in mm depends on each map's scale.
- **MTBO and ski maps are not at their IOF sizes** (K13, §10 "The default"): Oxygen draws the ISOM or ISSprOM course symbols on them, and ISMTBOM 2022 and ISSkiOM 2019 ask for a larger circle and a wider line at 1:15 000 and enlarge in steps, not proportionally. A course symbol set per specification is not built and not planned: the user chose to leave it and keep it noted (2026-12-09). The event's setting can bring one scale nearer. The figures of both documents were read from extracted text and should be read from the drawings before a set is built.
- **A changed size reaches another device late** (K13, §10 "On screen"): no push; a canvas open elsewhere follows on its next mount, focus or reconnect after a minute.
- **No browser test for a course setter without event rights** (K13): that the section shows and saves with `courses.edit` alone is covered by the integration test of the procedures, not in a browser.
- **A shared object's paper follows no map by itself** (§3). When a map changes paper (K7a, §2), its shared objects stay on the old one and stop being drawn on it; the Paper section counts them (Q12) and *Move to this paper* (K7c) moves the ones no map draws there. Nothing moves them automatically, and `pageObject.update` cannot change a paper.
- **No mark on the canvas for a shared object** (K6a, K6b): the panel says it (the *shared* mark in On this page, *Drawn with*, *Drawn on n of m maps*, *Delete on all maps*); the handles are the same as an own object's.
- **The page waits for a share or an unshare** (K6b, §3 "Drawn with"): a gesture, a field or a key of the page made before it has answered is dropped, not queued, where every other gesture is shown at once and queued. On a venue box that is the round trip to the cloud.
- **A failed second write of an undo** (K6b): undo of a share is an unshare and then, when needed, a `saveLayout`; undo of an unshare is a share and then, when needed, an update of `z`. If the second write is refused the first has happened: the object is the map's own but first in its order, or shared but on top of the shared objects. The page shows which (it follows the first write). The step is gone from the stack, with the older steps of the map and the object (below).
- **A share or an unshare clicked behind an undo of a plain gesture** (K6b): the count that drops a stale write counts shares and unshares only. A box cleared or set while an undo of a layout or body gesture is on its way is sent after it, and the page then shows the layout from before that undo without or with the object; nothing is duplicated or lost, but the next gesture can store what the undo took back.
- **The boxes lose the keyboard's place during a scope write** (K6b; not checked in a browser): the set is disabled until the write has answered, and a disabled box cannot keep the focus.
- **A failed undo of a share or an unshare costs the map's undo history** (K6b, §3 "Drawn with"): the steps of the sheet and the object are dropped whatever the failure was, also when nothing was written (a box without its cloud). Keeping the step for a retry needs an undo stack that can tell a write that did not happen from one whose answer was lost.
- **A shared object's colour field writes on every step** (K6a, §3 "In Layout mode"): a colour picker dragged through its values sends one `pageObject.update` per value, as an own object sends one `saveLayout` per value. The writes queue per row; no debounce.
- **Undo after a delete on another map** (K6a): undo of a shared object's delete makes the row through the map it was deleted on. If that map was deleted meanwhile the undo fails with the server's error and the object stays deleted. The same when a course its scope named was deleted meanwhile: the undo sends the scope the object had, and the server refuses a scope that names a course that is gone.
- **Recalculate on a map with its own layout** (K4a, §6): the block goes back to the page's standard spot (the user's pick, 2026-12-10). Objects are not moved when Recalculate turns the page.
- **The viewer's own controls over the canvas** (K3): the zoom, fit and measure buttons and the scale bar sit in the canvas's corners, over the page when it is zoomed under them. Not moved.
- **The showcase fixture carries one row of the old template table** (K17c): the *Showcase* map's anchor (§5), because the editor opens no map without one in this image. `scripts/lib/showcase-course.mjs` writes only the anchors the exported maps name. When K18 stops requiring an anchor (the server's checks and the web's `noLayout`, `lib/editor/maps-list.ts`) the fixture is exported again without it, at the latest before the table is dropped. The fixture also needs this schema: it writes `page_objects`, so `scripts/load-showcase.sh` refuses a database without that table before it loads anything.
- **A variant's numbers on the Layout mode canvas and on the printed page differ in the demo** (seen in K17c, not diagnosed, not this slice's): with *Showcase AAB* shown, the canvas numbers the controls after the butterfly loop 10 to 13 where the description block beside them and the exported PDF have 12 to 15 (`docs/screenshots/course-editor-layout.png`, `course-map-print.png`; the shots of November 2026 show the same). §1 "What the canvas draws" says the canvas draws what prints; for a variant of a course with a loop that does not hold. A row of its own, when the user asks for it.
- **`maps=` seqs of setter sheets are not blocked** when controls are in no setter map (§8 "Controls added after generation"); only `?setter=1` is.
- **With the Maps list hidden nothing in Layout mode says that controls are in no setter map** (K11, §8 "In the Maps list"): the warning moved into the list with the rest of the group. Export ▾ → Setter maps still refuses and names them, and Field mode still shows its line.
- **An old setter map of one course is not checked for controls added to its course** (K11, §8): it reports nothing and `setter=1` prints it as it is. Its info text says so. Until K11 it was flagged and blocked the export.
- **No constraint stops a setter row with a course** (K11, §8): the API makes none and refuses every write of one, but a restore of an older backup, a venue box's sync from an older cloud, or a hand-written row can still hold one. It is then an old setter map.
- **`courseMap.reorder { courseId: null }` takes no ordered lock** (found in K11's review, older than it): it updates the rows in the caller's order, so against a generator or mover that holds the event's setter rows one of the two can get the database's deadlock error, untyped. Nothing in the web calls it with setter rows.
- **A refused write of the Setter maps group says so in the panel, not in the list** (K11, §8): Generate, *Add to nearest* and *Move to next setter* go through the page's one write wrapper, whose error line is the panel's. With the panel in view that is next to nothing; a line in the group itself is not built.
- **No browser test for some of K11's states**: a reader's view of the Setter maps group (entries and the warning without its button, no group without entries: the rule is unit-tested, `setterToolsOf` and `setterGroupListed`, and no browser test signs in as a reader); the group held while a share is on its way (the gallery's hold is tested); a removed course's old setter map in *Other maps* (the list's unit test and the integration test cover the two halves); a refused Generate's error line.
- **Stale members of a setter group**: a removed control stays in the group's `controlIds`; only missing controls are reported.

- **A per-runner named map** (the runner's name on her map): F8 prints
  the per-variant stack sized by the assigned runners
  (`copies=runners`) but no names; a separate feature if wanted. A
  spare count in the menus (the route takes `spare=`) is not offered.
- **A fitted description placement** (08 §4.6 "compute … description
  placement"): *Recalculate* (F10, §6, §8) fits scale and orientation and
  puts the block back on the template's spot; a placement that avoids the
  controls is not computed. The all-controls sheet's *creation* still
  takes the busiest key's scale (only *Recalculate* fits one).
- **Class sub-rows on the Courses page's overview**: not planned (decided
  in the split); ClassesPage shows no override fields.
- **What is left of class layouts** (K14, §6): the columns
  `classes.print_scale` / `classes.sheet_template_id` and the old class
  rows stay until the drop (K16a
  flattens the course rows, after which a stored override is read by
  nothing; the refusing procedure `layout.setClassOverride` went with
  K17a; K18 and
  K-drop remove the read and the columns, `class_id` among them; whether
  an instance's class rows are converted or dropped is decided at the
  gate, Q14). Until then: a stored override without a class row still
  applies while its course's sheet is a legacy row and stops when that
  row is flattened; an old class row gets no part row when its course
  gets a map exchange, so its class then prints the one old page (delete
  the old row to print the course's parts); an old class row has no
  shared page objects; the old row of a removed class or course stays
  listed until someone deletes it (nothing cleans up after a removal).
- **Where a class is picked for printing** (K14, §7): Export ▾ lists the
  selected course's classes (the user's pick, 2026-12-09). A course
  with many classes makes the menu long; no grouping is built.
- **Print-preview toggle** (05 §5.12): waits for print profiles.
- **Canvas editing beyond move / resize / rotate and the path gestures**:
  multi-select, frame handles, edge snapping.
- **Crop mode's finer steps and content pan** (J9): an edge drag steps
  in whole per cent, as the fields; a body drag in crop mode moves the
  image, not the content under the crop.
- **Transform handles on touch** (user answer 5): mouse only.
- **Rectangles by outline?** Layout closed paths hit by outline (D16);
  rectangles, text and images still by bounds — flagged for the user
  (feedback 2026-11-04, "Flagged for the morning").

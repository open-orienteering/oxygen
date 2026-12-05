# Course elevation

Normative specification of **heights along a course**: the height profile
of a polyline over a map's height field and the climb read from it (§1–2),
which field is read (§3), what the course editor shows (§4–5), the course's
stored climb (§6), leg routes with computed alternatives (§7) and the course in the lists sent to Eventor (§8). The height fields themselves are
`docs/map-terrain.md` (§4–7); the course's stored length is
`docs/course-controls-and-matching.md` "Course length".

Implementation: `packages/shared/src/terrain/profile/` — pure TypeScript,
no Node APIs, no randomness; it imports the field's client entry
(`terrain/field/read.js`) only, never the derivation. Consumers import by
subpath, `@oxygen/shared/src/terrain/profile/index.js`.

Units: **paper millimetres, x right, y up** for positions (the frame of
`controls.xpos/ypos` and of the fields); **ground metres** for distances
and heights (`groundMPerMm` of the field read).

## 0. Decided with the user

2026-11-21 (the plan: project thread "Research course elevation features
plan"):

1. **Length and climb stay two numbers.** Climb never changes
   `courses.length_m` (IOF rule 16.3 and 16.4 state them separately).
2. **Climb is computed along the leg's drawn line** — the course layer's
   `DerivedLeg.points`, centre to centre through bends and the crossing
   point, the polyline the stored length is measured on — until a leg has
   a route (§7). IOF 16.4 states climb "along the shortest sensible
   route", and the line overstates it; a leg with a route states its
   climb along the route. (Superseded in part by 8: the number is not
   named apart.)
3. **No per-leg climb in exports.** IOF XML 3.0 has no element for it and
   Oxygen adds no extension.
4. **Maps without a ground model show numbers from the contour field,
   with a disclaimer** (§3, §4).
5. **Noise is handled by a threshold** (§2): a rise counts once it is at
   least 1 m above the last low point.

Decided in implementation (2026-11-21, the slice plan's review; told to
the user):

6. **The rule runs once over the whole course**, not per leg (§2 "A
   course"): with a reset at every control a steady slope cut into short
   legs — a sprint — would lose up to the threshold per leg and could
   state no climb at all. Each leg shows its share of the course's rises.
7. **This chapter's §0 is its decision record.** The feature is not a row
   of `docs/research/vector-map-pipeline/SLICES.md`.

2026-11-21, 22:55 (the user, in the thread, on the first editor build):

8. **One number, called climb / stigning.** The editor does not show a
   computed "climb along the line" beside a stated climb. The computed
   climb **is** the course's climb — in the editor, on the description
   sheet and in exports (§6) — "to calculate the official value as
   correctly as possible". A climb someone typed (Courses page, an
   import) is the course's climb instead, marked manual, with a way back
   to the computed one: the rule of the stored length
   (`course-controls-and-matching.md` "Course length").
9. **Route alternatives are the target of §7**: a leg selected shows its
   computed top alternatives with metres, climb and estimated time, and
   the course the same summed; stored per control pair in running order.

Decided in implementation of §6 (2026-11-22; told to the user, open to
change):

10. **The stored computed climb is the whole metre**, not rounded to
    5 m: the editor, the sheet and the export state one number.
11. **A partial profile stores no climb** (it would be a lower bound).
12. **`file` and `manual` are distinct sources** that win alike; an
    import without a climb leaves a typed climb alone.
13. **Courses that exist are filled on their next edit** or when opened
    in the editor; there is no job over all events.
14. **Every ordered course on a map with heights now prints and exports
    a climb**, the contour-based approximate ones included. (Superseded
    in part by 43: a contour-based climb is stored only with a confirmed
    contour interval.)

2026-11-21, 23:58 (the user, in the thread, on the plan for routes):

15. **The official climb follows the shortest legal alternative**,
    computed automatically, and the setter can pin another route per
    leg. Course length stays as it is measured.
16. **Estimated times are shown before calibration**, from a simple
    speed model (pace by terrain type and slope), marked uncalibrated.
17. **One expected winner pace per course** (min/km, typed);
    alternatives are ranked relative to it.

Decided in implementation of §7.1–7.4 (2026-11-22; told to the user):

18. **A route belongs to the directed control pair**, shared by every
    course running it, and only a **chosen** route changes a climb
    (§0.2's "a leg with a route" is "a leg with a chosen route").
19. **Routes are not journaled**: they travel with the backup and the
    checkout snapshot only.
20. **A marked-route leg ignores routes**; route writes are not undoable.
21. **The search is a cost grid with Dijkstra, in the browser** (a web
    worker), not a visibility graph: area speeds and slope are per-cell
    costs, which a visibility graph does not model. §1's "a later cost
    surface has the same shape" is a separate `CostModel` over classes
    and slope.
22. **An alternative changes the climb only once someone uses it.**
    (Alternatives were found on demand, by *Find routes*, until row 39.)

Decided in implementation of §7.5 (2026-11-22; told to the user, open
to change):

23. **The automatic shortest legal route is searched on the server**,
    in a worker thread after the edit has committed — not in the
    browser (§0.21 holds for the alternatives a person asks for): the
    official climb must not depend on someone opening the editor, and
    imports get it too. Until a route lands the climb is read as
    before; when it lands the climb is computed again.
24. **A person's choice is the pin** (§0.15): choosing another route,
    or the drawn line, takes the choice from the automatic route, and
    a refresh never gives it back. The automatic route stays in the
    list to be chosen again.
25. **An out-of-bounds object closes a pair's way for the automatic
    route when every course running the pair is drawn with it**
    (scope *all*, or each of those courses named); an object scoped by
    class is not read.
26. **Map corrections do not start a search by themselves**: the routes
    are brought up to date by the next course edit or the next opening
    of the editor (as §0.13).
27. **The winner pace is minutes per km of the course's length**
    (§0.17). The winner's time — pace × length — is shared over the
    legs by their costs under the model, which gives the pace on flat
    forest that the alternatives are timed at. The course's time is
    therefore pace × length by definition; metres and times are
    derived in the editor, not stored (§0.9's "stored per control
    pair" is the routes).

Decided in implementation of §7.9 (2026-11-22; told to the user, open
to change):

28. **The cost model is calibrated outside the server**, by a local
    command from neutral track records and the map file (§7.9). The
    repository holds no tracks, names no track provider, and keeps
    only a fitted model's numbers; the command's report is aggregates
    only. Selecting whose tracks count (the user's "top 10 %") is done
    before the command: it fits what it is given.
29. **Calibration is per terrain class**: a model can be partly
    measured, and the editor's note names the measured classes (this
    replaces §0.16's single "marked uncalibrated"). A class counts as
    measured from 2000 m of track, 10 runs and 30 legs holding 20 m or
    more of it **between 8 different control pairs** (a pair run both
    ways is one), when its 90 % interval — over runs and control pairs
    drawn again — is within ±15 % of the factor. A model holds measured
    numbers only: a factor that was fitted but did not settle is the
    rule of thumb's in the model, as the note says.
30. **Factors are relative to forest; without forest in the data, to
    the class with the most track**, which keeps its rule-of-thumb
    factor. Classes without enough track keep theirs.
31. **A model per map family**: sprint maps (ISSprOM) and forest maps
    each have their current model (`currentCostModel`), since a sprint
    is run differently from a forest race.
32. **The course's time stays pace × length after calibration**
    (§0.27): calibration changes how the time is shared over legs and
    alternatives. The paces fitted are those of one event's finishers
    and say nothing of another course's winner.
33. **A model is data** — class factors and the slope's four numbers
    of a fixed shape (`CostModelData`) — kept under an id; `default-1`
    stays. This narrows §0.21's seam from any function to that shape.
    Calibration does not change the automatic route or its basis
    (§7.5): the shortest legal route reads no factor.
34. **Slope is fitted against the contour field**, and only where the
    tracks climb and descend enough on it; otherwise the rule of
    thumb stays.
35. **What "measured" also needs, and what is never cut** (after two
    independent reviews of the tool, 2026-11-22): 8 different control
    pairs per class and intervals over runs and pairs (in §0.29); a
    fit that settled, with every interval's fits started off the fit
    (§7.9.4); no leg left out for being slow (§7.9.2); and at least
    five runs with a usable leg on each map, or no report (§7.9.6).

36. **Tracks are put on the way they follow** on forest maps (§7.9.3),
    after the first runs on real tracks (2026-11-22: 256 runs on two
    maps) put paths at the lowest allowed factor: within 10 m for 40 m.
    A fitted number whose interval touches a bound is not measured.

37. **Forest maps run under `forest-2026-1`** (§7.9.7): the three
    numbers the first calibration settled. Decided with the user on
    2026-11-22: adopt the three; the uphill number waits until the
    slope settles.

38. **Length and climb reach Eventor with the start list and the
    results** (§8), not as a course file: Eventor's API has no import
    for course data (its documentation, read 2026-11-22, lists none;
    the two list imports are the only ones Oxygen uses). The user asked
    for the upload on 2026-11-22. Not yet tried against Test-Eventor:
    whether Eventor keeps and shows the climb is not known.

39. **Alternatives are searched when a leg is selected** (§7.8), not on
    a button: the user's review of 2026-11-23. Supersedes row 22's
    *Find routes*; **Use** still decides what the climb is read along.

40. **The winner pace is typed with the course** (the course-info
    popover, §7.8), not in the Leg section: same review. It was always
    stored per course.

41. **The profile is found at the end of the sequence list**, in small,
    and a click there opens the panel (§5); the leg's climb stands in
    each row of the list and on the label of a leg being placed or
    dragged: same review.

42. **A selected leg is the leg lit, and its routes labelled on the
    map** (§7.8; `course-editor.md` §6.7): no ring at the click and no
    bar over the map; a bend is made by dragging the leg's line. The
    user chose this on 2026-11-23 over a docked bar and over a
    double-click menu. A press on an alternative's label picks it and
    **Use** stores it: one press does not rewrite a climb.

2026-11-27 (review package 23, PR #254 before it merges; Marcus took the
recommended defaults):

43. **The official climb rests on a confirmed contour interval** (D7;
    `docs/research/vector-map-pipeline/decisions/slice-h.md`). Supersedes
    in part 14's "the contour field serves": a computed climb **on the
    contours** is stored only when the map's interval has been confirmed
    by a person; with the guessed interval (5 m, 2.5 m for ISSprOM) the
    editor still shows the number, as an estimate, and nothing is stored,
    printed, exported or pushed. A ground model's climb needs no
    interval. The interval is stored **per map** (`club_maps` and
    `map_files.contour_interval_m`, NULL = not confirmed), is asked
    once through a dismissible editor banner and the map info dialog (not
    a blocking modal in the upload flow), accepts any value above 0 up to
    100 m with at most two decimals, and follows every event that uses a
    club map. A new map upload starts unconfirmed. Changing a confirmed
    interval clears and recomputes every computed climb of every event on
    that map; typed and file climbs are untouched. The anchor's
    `intervalSuspect` warning is shown in the dialog and is never a
    source of the value. A value can be returned to *not confirmed*
    (`intervalM: null`) from the dialog row and the club card. Who may
    change it: for a map of the club library the interval is the club
    map's, and it changes every event's climbs, so it takes what deleting
    the map takes (`canRemoveClubMap`: its uploader or an admin; FORBIDDEN
    otherwise), both through `clubMap.setContourInterval` and through
    `course.setContourInterval` on an event whose map comes from the
    library; an event's own map is confirmed by anyone who may edit its
    courses. `course.mapMetadata.contourInterval` and `clubMap.list` return
    `mayChange`; the editor and the card hide the banner, Confirm, Save
    and Mark as not confirmed when it is false (the "follows the club map"
    note stays). The recompute of the climbs runs in the background, one run at
    a time per event (`enqueueContourInterval`, as the route refresh), on
    the events that are not removed: the mutation returns once the value is
    stored. The banner shows on a desktop in course mode only and is
    dismissed per browser session and map; a phone setter sees the
    estimate note in the climb row instead.
44. **Background route and climb jobs respect the lease** (D8): a node
    that does not hold an event's lease neither searches leg routes nor
    clears or computes climbs for it. The holder refreshes its routes
    after a forwarded `courseObject.*` write and clears and recomputes
    its climbs when a map refresh replaces the map's rows. A failed pair
    of a route search is logged and not searched again until its basis
    changes (in memory); it no longer blocks its chunk.
45. **The organiser may leave the `Course` element out of an Eventor
    push** (§8): a switch beside the two push buttons, on by default,
    remembered per browser and event. No Test-Eventor push is possible
    from here, so this is the way to push without it if Eventor rejects
    the element (§0.38 stays open).
46. **A route keeps to its leg's corridor** (2026-11-27, Marcus: "in a
    corridor the suggested route should follow the centre of the
    corridor, or at least stay inside it"). A corridor leg's automatic
    route is its centre line — the drawn leg, bends included — wherever
    that crosses nothing uncrossable, else the shortest way inside the
    corridor; the computed alternatives are searched inside it (§7.6). A
    pair whose courses differ (one with a corridor, one without, or two
    widths) is **each course on its own** (Marcus chose it on a card the
    same day): the pair is searched inside the corridor only when every
    leg running it has the same corridor, and a corridor leg reads a
    chosen route only while the route stays inside its own corridor, else
    its line (§7.3).

## 1. The profile

```ts
interface TerrainSampler {
  /** Height in metres at a paper point; null outside the field or in a no-data cell. */
  heightAt(p: PaperPoint): number | null;
  /** The field's confidence bit at p (false outside). */
  confidentAt(p: PaperPoint): boolean;
  /** Ground metres per paper mm. */
  groundMPerMm: number;
  /** The field cell on the ground, metres. */
  cellM: number;
  datum: "relative" | "absolute";
  /** The field's `source` (`contours`, `contours.<id>`, `ground.<id>`). */
  source: string;
  provider?: HeightFieldProvider;
}
function fieldSampler(field: HeightField): TerrainSampler;

interface ProfileSample { dM: number; zM: number | null; confident: boolean }
interface PolylineProfile {
  /** Along the polyline on the ground, metres (unrounded). */
  lengthM: number;
  samples: ProfileSample[];
  climbM: number;      // §2, unrounded
  descentM: number;    // §2 mirrored
  /** Height at the last sample minus the first; null unless both have data. */
  netM: number | null;
  /** Share of lengthM with data, 0..1. */
  coverage: number;
  /** Share of lengthM whose samples have data and are confident, 0..1 (≤ coverage). */
  confidence: number;
}
function profileAlong(points: readonly PaperPoint[], sampler: TerrainSampler, opts?: ProfileOptions): PolylineProfile;
function pointAtDistance(points: readonly PaperPoint[], groundMPerMm: number, dM: number): PaperPoint | null;
function distanceAtPoint(points: readonly PaperPoint[], groundMPerMm: number, p: PaperPoint): { dM: number; offMm: number } | null;
```

Every reader of heights along a course goes through a `TerrainSampler`,
never a `HeightField` directly: the choice of field (§3) is made once, and
a later cost surface has the same shape (§7).

**Sampling.** Each segment of the polyline is sampled at its two ends and
at equal steps between, the step the largest that is at most
`stepM = max(1, sampler.cellM / 2)` ground metres (a positive
`opts.stepM` overrides it; tests). `dM` runs along the polyline from its
first point; a vertex is sampled once and a zero-length segment adds
nothing, so a curved leg (flattened into many vertices by the course
layer) has at most `length / step` + its vertex count samples. A polyline of fewer than two points, or of zero length, has
no samples, `lengthM` 0, climb and descent 0, `netM` null, coverage and
confidence 0. `zM` is `sampler.heightAt` (bilinear, `map-terrain.md`
§5.3).

**Coverage and confidence** weigh each sample by the half-steps beside it
(trapezoid), so they are shares of length, not of sample count; both are
clamped to 1, and a sample without data is never confident. `netM` is the
height at the polyline's end minus its start — control to control for a
leg — and null when either end has no data. Climb, descent and net need
not reconcile: a steady rise below the threshold has a net and no climb.

**Distance and place.** `pointAtDistance` gives the paper point a ground
distance along a polyline (clamped to its ends), `distanceAtPoint` the
nearest place on it to a point and how far off the point lies. The graph
marks its pointer's place on the map with the first (§5); the second is
for the map pointing back at the graph, which is pending.

## 2. Climb

Climb is read from the samples with data, in order, by **hysteresis** with
threshold `T = 1 m` (`opts.thresholdM`; `CLIMB_THRESHOLD_M`):

- Walking the samples, the reader holds the last **low** and is either
  *flat* or *rising*.
- *Flat*: a lower sample becomes the low; a sample at least `T` above the
  low starts a rise (the **high** is that sample).
- *Rising*: a higher sample becomes the high; a sample at least `T` below
  the high ends the rise — `high − low` is added to the climb, and that
  sample becomes the new low.
- At the end a rise in progress is added.

Descent is the same rule on the negated heights. A stretch without data
(`zM` null) is skipped: the samples on either side follow each other, so a
height step across a gap counts as any other.

`climbRises(heights, T)` returns the counted rises as index pairs; the
climb is the sum of `high − low` over them.

The rule is nearly independent of the sampling step (the unit test allows
2 % between 0.5 m and 5 m steps), which is why it is used instead of
summing every rise: at 1 m steps a sum counts each bump of
model noise. Measured on the o-kartan original (400 random legs, 199 km,
synthetic independent noise on a 2 m grid, against the sum of every rise
on the clean field):

| Method | clean | σ 0.1 m | σ 0.2 m | σ 0.3 m |
|---|---|---|---|---|
| sum of every rise, 1 m steps | 0 | +12 % | +34 % | +59 % |
| sum of every rise, 10 m steps | −3 % | −2 % | 0 % | +2 % |
| threshold 0.5 m | −2 % | 0 % | +6 % | +24 % |
| **threshold 1 m** | **−4 %** | **−2 %** | **0 %** | **+5 %** |
| threshold 2 m | −7 % | −6 % | −4 % | −2 % |

**A course.** `courseProfile(legs, sampler)` profiles each leg's polyline
and runs the rule **once over the whole course's heights in order** (§0,
6): a rise that spans a control counts. Per leg it gives the leg's
`PolylineProfile`, its offset along the course and its **share** of the
course's climb and descent: of each rise, the gain of the rise's running
maximum inside the leg (`climbShares`), so a share is never negative and
the legs' shares sum to the course's climb exactly. The totals are length,
climb, descent, coverage and confidence over the legs. A leg whose
coverage is 0 has no climb (`null`); the course is flagged `partial`
when less than 99.5 % of its length has data (`PARTIAL_COVERAGE`), and
its totals are then a lower bound.

**Rounding.** The functions return unrounded metres. A number is shown as
`Math.round` of it (a `-0` shown as 0); a course's climb is rounded once
from the unrounded total, so rounded legs need not sum to it (the rule of
the stored length).

## 3. Which field

`pickClimbField(terrain): { url, basis, provider } | null` over the
event's terrain descriptor (`course.mapMetadata.terrain`,
`docs/map-storage.md` §4.7; read structurally as `ClimbTerrainLike`),
first match:

| Order | Field | When | Basis shown |
|---|---|---|---|
| 1 | `dem.ground` | `dem.state` is `ready`, and the provider's `grade` is `anchor` | `ground` |
| 2 | `dem.anchored` | `dem.state` is `ready` (in practice a coarse provider: a ready anchor-grade DEM has its ground row) | `contours` |
| 3 | the `contours` field | `terrain.state` is `ready` or `pending` | `contours` |
| — | none | no pin, `none`, `over-cap` | — |

**The interval** (§0.43). The descriptor carries
`terrain.interval: { assumedM, confirmedM | null }`: the interval the
contour field was derived at (the scale guess) and the one a person
confirmed. `pickClimbField` returns for basis `contours` the interval to
read at, `{ m: confirmedM ?? assumedM, confirmed }`. Row 2 is taken only
when the interval is unconfirmed or equals the assumed one (an anchored
field is not linear in the interval); otherwise the plain contour field
is read and its heights scaled by `confirmedM / assumedM`
(`fieldSampler(field, { intervalM })`, exact for the relative contour
field). A descriptor without `interval` is read as unconfirmed. The
server stores a contour-based climb only when `confirmed`; the basis
`ground` is unaffected. The stored field, its key and `TERRAIN_VERSION`
do not change. Confirming an interval different from the assumed one
therefore drops the DEM-anchored field from the pick: if the plain contour
field is not ready (pending, over-cap), the course gets no computed climb
until it exists, which is when the editor is opened (the field is derived
on request).

Mapterhorn's ground (`mapterhorn-2m`, map-terrain §7.0d) is anchor grade
and is read for climb like Lantmäteriet's; the editor shows its
attribution. A coarse ground model (`glo30-30m`: a 30 m surface model) is never read
for climb. Climb needs only height differences, so the relative
`contours` field serves (§0, 4) — within one connected set of contours:
sets no chain joins float independently (`map-terrain.md` §4.8), and a
leg from one to another sees an arbitrary step. Such regions are weak and
so not confident (`map-terrain.md` §4.7), which the confidence share
shows. There is no `decided` gate (the 3D viewer's 80 %), on the anchored
field either: low confidence is shown, not hidden (§4). A `pending`
contour field is derived by the first fetch of its URL (up to the
derive's limit, `map-storage.md` §4.7); the reader waits (§4).

The **basis** and the interval travel with every number: `ground` (a ground model) or
`contours` (the map's contours). With `contours` the UI shows the
disclaimer *From the map's contours: approximate* (§0, 4). When a field's
provider carries an attribution (`HeightFieldProvider.attribution`,
"© Lantmäteriet"), it is shown wherever that field's heights are drawn or
stated (`map-terrain.md` §7.1).

## 4. The editor's numbers

Implementation: `packages/web/src/pages/editor/useCourseElevation.ts`
(the hook), `lib/editor/elevation.ts` (what is shown), `lib/editor/status.ts`
(the climb row), `pages/editor/EditorStatus.tsx`, `StatusBar.tsx`,
`modes/LegSection.tsx`.

### 4.1 Which course

The editor computes heights for **the selected course in Course mode's
Course view, when its order is `ordered` and the viewer draws it alone
and whole**:
the legs are the layer's `DerivedLeg.points` of that one course
(`useCourseChecks` `legs`, the derivation the length is read from,
`course-editor.md` §8). There is nothing to read in the all-controls and all-variations views,
in the Class and Variant views (their drawn path is not the inspector's
rows, by which a leg is found), for a free-order course, while a part of
the course is drawn (Layout mode on a part sheet) and for a course
without legs; the field is asked for only while a course of the first
kind is selected.

A course with variation groups (`course-editor.md` §12) is read along
**the path the Course view shows**: the alternatives picked in the
inspector. Its climb is that path's, and changes with the pick.

### 4.2 The field

`pickClimbField` (§3) over `course.mapMetadata.terrain`; the field is
fetched by `useHeightField` (`docs/map-rendering.md` §5.4 "Field": one
request per URL, kept in memory and in Cache Storage, so the editor and
the 3D viewer share it and it reads offline once fetched). The profile is
`courseProfile(legs, fieldSampler(field))`, recomputed when the legs
change — a control moved, a bend dragged — never the field.

### 4.3 States

| State | When | Shown |
|---|---|---|
| `none` | §4.1 does not hold, or §3 picks no field | nothing new: the stored climb as before |
| `loading` | the field is being fetched (a `pending` contour field is derived by this request) | the stored climb if there is one, else *Climb: reading heights…* |
| `unavailable` | the fetch failed (`offline`, `pending`, `failed`, `missing`, `unauthorised`) | the stored climb if there is one, else *Climb: heights not available* and **Try again** (`editor-stats-elevation-retry`), which asks once more |
| `ready` | the field is read | §4.4, §4.5 |

A course whose profile has no length or no data at all (coverage 0)
shows as `none`.

### 4.4 The climb row

The course-info popover has **one** climb row (`editor-stats-climb`,
§0 decision 8), by the first that applies:

1. **A typed climb** — the course's stored climb when its source is
   `manual`, `file` or none (§6 "Read rule"): `85 m climb`, `data-m`,
   `data-source="manual"`. Nothing about
   the computed climb is shown with it.
2. **The computed climb** (`ready`): `135 m climb · 3.1 %` — the
   course's climb (§2 "A course", rounded once) and its share of the
   profile's length in percent to one decimal. `data-m`,
   `data-source="computed"`, `data-state="ready"`, `data-share`,
   `data-basis` (`ground` / `contours`), `data-partial`, `data-approx`.
3. **The stored climb** while the field loads or cannot be read
   (`data-source="stored"`, `data-state`).
4. The state's words (§4.3; `data-state`), or no row in state `none`
   without a stored climb.

**Approximate.** The computed number is written `≈ 135` (`data-approx`)
when the course is `partial` (§2) or less than 80 % of its length is
confident (`ELEVATION_CONFIDENT_MIN`, the 3D gate's share); the data
attributes carry the bare number.

**Unconfirmed interval** (§0.43). With basis `contours` and no confirmed
interval the computed number is always `≈`, carries
`data-interval-confirmed="false"` and is followed by the note *Estimate:
the map's contour interval is not confirmed (5 m assumed). It is not
stored, printed or exported.* (`editor-stats-interval-note`) with a
**Confirm** button (`editor-stats-interval-confirm`, people who can edit
only) that opens the map info dialog's interval row. The Leg section
carries the same note. The estimate is read at the assumed interval; a
confirmed other interval scales the heights (§3) in the editor too, so
the numbers agree with what is stored.

**Under the rows**, for the computed climb only: with basis `contours`
the disclaimer *From the map's contours: approximate*
(`editor-stats-elevation-note`; §0, 4); when partial, *Part of the course
has no height data: at least this much* (`editor-stats-elevation-partial`);
the field provider's attribution when it has one
(`editor-stats-elevation-attribution`, `map-terrain.md` §7.1).

**Phone.** The sheet's peek line (`editor-status`, `course-editor.md`
§10) shows the same row without the share (`135 m climb`;
`data-climb` on the line); the words of `loading` / `unavailable` are
left off it, as are the notes.

### 4.5 The selected leg

With a leg selected (`course-editor.md` §6.7) and the state `ready`, the
Leg section shows, read-only, on a phone too
(`editor-leg-elevation`, `data-basis`, `data-approx`): **Length**
(`editor-leg-length`), **Climb** (`editor-leg-climb`: the leg's share of
the course's climb, §2), **Descent** (`editor-leg-descent`) and **Net**
(`editor-leg-net`: the end's height minus the start's, signed), each
in whole metres with `data-m`; a dash where the leg has no data. `≈`
on climb and descent when less than 99.5 % of the leg has data or less
than 80 % is confident. With basis `contours` the disclaimer
(`editor-leg-elevation-note`) is one of the notes under the section's
**About this panel** (`course-editor.md` §6.7). The leg is found among the
course's derived legs by its insert position
(`insertIndexForLeg`). These numbers are shown under a typed course
climb too: they are the leg's, not the course's stated value.

## 5. The profile graph

Implementation: `packages/web/src/lib/editor/profile-graph.ts` (the
model), `pages/editor/ProfilePanel.tsx` (the panel, plain SVG),
`components/MapPanel.tsx` `bottomPanel`.

**Where.** A panel under the map, inside the map's fullscreen subtree,
144 px high (`PROFILE_PANEL_HEIGHT`); the map gives it its height, and
the tool rail scrolls when the window is too short for both. Desktop and
tablet only: the phone has no panel. It is shown when it is **open** and
§4's state is `ready`. The profile follows a drag one render behind
(`useDeferredValue`). It is opened and closed by a click on the profile
in small at the end of the sequence list (below), by *Show / Hide
elevation profile* in the course-info popover
(`editor-stats-profile-toggle`, `aria-pressed`; offered only in state
`ready`, under a typed climb too) and closed by its ✕
(`editor-profile-close`). Open or closed is kept on
the device (`localStorage` `oxygen.editor.profilePanel`, `open` /
`closed`; closed by default).

**What** (`editor-profile`: `data-basis`, `data-datum`,
`data-length-m`):

- A header: the title, the summary `1.7 km · ↑ 38 m · ↓ 37 m`
  (`editor-profile-summary`: the profile's length, climb and descent,
  §2 — the computed values, also under a typed climb), what the height
  axis counts, and with basis `contours` the disclaimer
  (`editor-profile-note`).
- The graph (`editor-profile-graph`): height against distance along the
  course, one line (`editor-profile-line`, the course purple, 2 px) over
  a light area down to the baseline. The line breaks where there is no
  data. **One axis**: a field with datum `relative` is drawn as *metres
  above the course's lowest point*, an `absolute` one as *metres above
  sea level*; the range is at least 10 m (`MIN_SPAN_M`) and ends on round
  ticks (`niceStep`: 1, 2, 5 × 10ⁿ). Distance ticks in km, in metres on a
  course under 1 km.
- The controls (`editor-profile-control`, `data-index`, `data-d`): a
  dashed vertical mark where each leg starts and where the last ends,
  labelled along the top by what stands there (`routeMarks` over the
  inspector's positioned rows): `S` for a start, `F` for a finish (`M` in
  Swedish), a control's number on the course; labels closer than 16 px thin
  out, the first and last stay (`boundLabels`).
- The selected leg (§4.5) is shaded (`editor-profile-selected`,
  `data-leg`).

A long course is drawn with about two points per pixel column — the
column's lowest and highest, so peaks stay, and the ends of every run of
data (`decimate`).

**The pointer.** Over the graph it reads a place: a crosshair
(`editor-profile-crosshair`) with a dot on the line, and a readout
(`editor-profile-tooltip`: `data-d`, `data-z`, `data-leg`) — the height,
the distance along the course and the leg by its controls' codes
(*36 m · at 0.87 km · Leg 87 → 86*), or *No height data here*. The same
place is marked on the map by a dot (`editor-profile-map-dot` in the
viewer's marker layer, `data-x` / `data-y` paper mm, `data-leg`;
`pointAtDistance` over the leg's drawn line). The place is held in a
store the viewer's dot subscribes to (`lib/editor/hover-dot.ts`), so a
moving pointer redraws the dot and the readout, not the page. A
**click** selects the leg under the pointer, as a click on the leg on
the map does (the Leg section). **The map follows only when it has
to**: if every point of the leg's line is already at least 32 px inside
the map's frame, nothing moves; otherwise the view is centred on the
leg at the same zoom, and zoomed out only as far as a leg longer than
the frame needs (`revealView`, the viewer's `viewRequest.reveal`). The
dot is 7 px with a white ring and a shadow, so it reads on any map
colour. The pointer leaving removes the readout and the dot.

**In small** (`ProfileMini`, `editor-profile-mini`, `aria-pressed`):
at the end of the sequence list (`course-editor.md` §4), 40 px high,
the course's line over its area, the selected leg shaded
(`editor-profile-mini-selected`), and *↑ 38 m · ↓ 37 m*
(`editor-profile-mini-summary`). A click opens and closes the panel
under the map: this is where the profile is found (§0.41). Desktop and
tablet, in state `ready`.

**In the sequence list** each row shows the climb of the leg into it
beside the leg's metres (`editor-seq-climb`, `data-m`: *↑18*, `≈` as
above, a dash where the leg has no data), in state `ready`
(`sequenceLegClimbs`): the leg's share of the course's climb (§2),
read along its chosen route where it has one (§7.3), under a typed
course climb too. While heights load or cannot be read the rows show
metres only.

**While a control is placed or dragged** the leg's length label on the
map (`editor-leg-length`, `course-editor.md` §6.1) carries the climb of
that leg alone along its line: *123 m · ↑ 8 m* (`legLengthLabel`,
`routeNumbers` over the straight line or the bends; `≈` as above), in
state `ready`. It is the leg's own climb, which can differ from its
later share of the course's climb by up to the threshold (§2), and from
its climb along a route.

## 6. The course's stored climb

Implementation: `packages/api/src/course-climb.ts` (the compute),
`course-geometry.ts` `rebuildCourseLengths` (the invalidation), the
writers in `routers/course.ts`; migration
`20261122010000_course_climb_source`.

`courses.climb_m` is the course's climb in metres — printed in the
description sheet's header, exported as IOF `Climb`, shown on the
Courses page and in the editor (§4.4). Who wrote it is
`courses.climb_source` (TEXT NULL, CHECK `manual` | `file` | `computed`):

| `climb_source` | Written by | Overwritten by a compute |
|---|---|---|
| `manual` | a climb above 0 typed on the Courses page (`course.create`, `course.update`, `course.bulkUpdate`) | never |
| `file` | `course.importCourses` when the file states a climb above 0 | never |
| `computed` | `refreshComputedClimbs` (below) | yes: cleared by every re-derivation of the course's geometry, written again after it |
| NULL | no climb (`climb_m` = 0) — or a climb written before this column or by an older image | only while `climb_m` is 0 |

**Read rule.** A climb is a typed one when `climb_m` ≠ 0 and its source
is not `computed` (`isTypedClimb`): nothing computed replaces it. That
covers source NULL with a climb (the migration backfills `manual` for
these; an older API image or a peer that knows no source writes them,
AGENTS §7). `manual` and `file` win alike; they are kept apart as
`length_source` keeps `file`. A row with `climb_m` 0 has **no climb**
whatever its source says, and the compute fills it. A `course.upserted`
applied from the journal carries the source (since review package 23),
and the apply writes it with the climb: a computed climb stays computed
here, an incoming 0 is none. Only an entry that carries `climbM` without
`climbSource` (an older sender) sets the source to NULL: an incoming climb
is then a typed one.

**The way back.** Clearing the Courses page's climb field (or typing 0)
writes `climb_m` 0 with source NULL, and the computed climb is stored in
its place when there is one. There is no stated "0 m": a flat course's
computed 0 is stored as no climb.

**The compute** (`refreshComputedClimbs(db, eventId, courseUuids?)`): for
every live **ordered** course of the event with no climb (`climb_m` 0,
source not `computed`), the
climb is `Math.round(courseProfile(legs, sampler).climbM)` (§2; whole
metres, the number the editor shows) over

- the legs' drawn polylines of the stored course layer
  (`editorCourseLayer` → `derivation.courses[0].legs[].points`: the
  polylines the stored length is measured on and the editor draws), and
- the field §3 picks from the event's terrain descriptor, **read as
  stored** (`readHeightfield`): a field that is `pending` or has no
  stored bytes gives no climb. The server never derives a field to
  compute a climb.

Nothing is stored when the field's basis is `contours` and the map's
interval is not confirmed (§3, §0.43), when the profile is `partial` (§2:
the total would be a lower bound), has no length, or rounds to 0; low confidence alone
does not stop it (the editor's `≈` says so, §4.4). Free-order courses
are never computed. A variant has its own computed climb; a root's
typed climb reaches its variants as before (`syncVariants`), a computed
one does not, and a root whose typed climb is cleared takes the copies
back from its variants. A clone copies a typed climb with its source and
computes its own otherwise.

**When.** Every change of what a climb rests on resets a `computed`
climb to 0 / NULL **inside the edit's transaction**
(`clearComputedClimbs`), so a stored computed climb is never stale, and
marks the course:

- `rebuildCourseLengths` — every re-derivation of a course's stored
  geometry: create, update, sequence and leg edits, control moves, copy,
  a position-less import;
- `course.update` and `course.bulkUpdate` moving the courses' ends
  (`firstAsStart`, `lastAsFinish`);
- a change of the map's contour interval (`course.setContourInterval`,
  `clubMap.setContourInterval`): every computed climb of every event on
  the map that is not removed, in the background after the value is
  stored, one run at a time per event (§0.43);
- a leg route chosen or changed (`legRoute.choose`, the automatic
  refresh): the courses running the pair;
- a map upload, a library map or a rotation change
  (`refreshDerivedCourses`): **every** course of the event, whatever its
  length source — the climb rested on the previous map's heights;
- `course.importCourses`: every course of the event (the import moves
  shared controls), so an imported course whose file states no climb
  gets a computed one and a re-imported course does not keep an old one.

A file that states a climb overwrites the course's climb with source
`file`, a typed one included; a file without one leaves a typed climb
alone. Oxygen's own IOF export writes the stored climb, so exporting a
course with a computed climb and importing that file back makes it a
`file` climb.

The marks are **the request's own** (`course-climb-pending.ts`: an
`AsyncLocalStorage` scope opened by `eventProcedure` around every
mutation), so no other request — an open editor's presence heartbeat,
a readout — can take them before the edit has committed, and a request
that marked nothing computes nothing. The compute runs **after the
transaction commits**, outside it (a field read never runs inside an
edit's transaction): a mutation that succeeded computes the courses it
marked, **one short transaction per course** that locks that course's
row only (an edit of several courses cannot deadlock with it), and
fails soft — an error is logged, the mutation's result stands and the
course has no climb until its next edit or `course.refreshClimbs`. A
mark made outside a request scope is dropped the same way. The computed
climb is journaled
(`course.upserted`, the course's concurrency token not advanced: an
editor's next write is not refused for it), so each geometry edit of
such a course journals it twice — cleared, then computed. A clear that
is not part of an edit which journals the course itself (a route choice,
the automatic refresh, an interval change, a map refresh on the lease
holder) **journals the cleared row itself** (`clearComputedClimbs` with
`emit`), so a peer never keeps the old climb. `course.refreshClimbs`
runs the same compute for every such course of the event on demand; the
editor calls it once per course opened when it shows a computed climb
and the stored one is empty (heights that arrived after the last edit),
and again after a failure.

**During a lease** (§0.44). The compute and the clears that follow a
map change run on the node that holds the event's lease: a node that
does not hold it computes nothing, clears nothing and journals nothing
(it does not throw). A venue box that holds the lease clears and
recomputes the climbs when its map refresh replaces the map's rows, so
a cloud-side map change or interval change reaches them. Derived
lengths are not re-derived there (`docs/bugfixes/venue-shipping-and-lease.md`).

Within one compute the event's chosen routes are read once; each
course's transaction re-reads only a stamp (count and latest update of
the chosen rows) and reloads them when a route was chosen meanwhile.

**Readers.** The description sheet, the course-map header and the IOF /
Purple Pen exports read `climb_m` as stored, whatever its source
(unlike a `derived` length, nothing is recomputed at export). Eventor's
sync never writes climb. `course.list` and `course.detail` state the source
(`climbSource`: `manual` | `file` | `computed` | null, a climb without
a stored source read as `manual`). `climbSource` and `winnerPaceSPerKm`
travel in the `course.upserted` payload since review package 23 (only
`length_source` is still stripped as derived): a climb computed on the
lease holder stays a computed one on the peer, is cleared there by an
interval change or a geometry edit and computed again, and a winner pace
typed on a box reaches the cloud. A receiver drops keys it does not know
(since review package 3, 2026-11-25), so an older peer ignores them; an
entry that carries `climbM` without `climbSource` (an older sender) is
held as a typed climb, whatever this node's row said before. The
checkout snapshot is read through the importer's own columns
(`sync/knownFields.ts`), so a box that does not know `climb_source` or
`winner_pace_s_per_km` checks out from a cloud that has them and drops
what it does not know.

**The Courses page** (`CoursesPage.tsx`, the course's detail): a *Climb
(m)* field (`course-detail-climb`, `data-source`) holding a typed climb,
empty with the computed climb as its placeholder otherwise, and a line
under the fields saying which it is (`course-detail-climb-hint`).
Emptying the field (or 0) writes `climb: null`.

**The editor** (§4.4) takes "typed" from the source: `manual`, `file`,
or NULL with a climb. A stored `computed` climb is shown only while the
field loads or cannot be read (rule 3 there); with the field read the
live value is shown, which is the stored one once the edit is saved.

## 7. Leg routes

A **route** is a polyline between two controls of an event, in the
direction it is run. `profileAlong` takes it as it takes the drawn line.

### 7.1 Model

Table `leg_routes` (migration `20261122020000_leg_routes`), one row per
route:

| Column | |
|---|---|
| `event_id`, `from_control_id`, `to_control_id` | the directed pair; both controls cascade |
| `points` | the route's **interior** vertices, paper mm (`[{ x, y }]`, 1 to 2000): the ends are the controls' centres and follow a moved control, as a leg's bends do |
| `source` | `drawn` (by hand) or `computed` (an alternative the search of §7.5 found and someone kept) |
| `model` | the cost model a computed route was found with; NULL for a drawn one |
| `auto_basis` | non-NULL: the pair's **automatic** route (§7.5) and a digest of what it was searched on; NULL: a person's route. A partial unique index allows one automatic row per pair. Its `points` may be empty: the drawn line is the shortest legal route |
| `chosen` | the route the pair's climb is read along; a partial unique index allows one per pair. Two writers choosing for one pair at once: the second gets `CONFLICT` and tries again |

A route belongs to the **pair, not to a course**: every course of the
event that runs `from` → `to` as a leg shares it (§0.9; the terrain
between two controls is the same for every course, and a course's
variants are copies that would otherwise each need their own). It is
directed: the pair run the other way has its own routes. A pair may
hold several routes; at most one is chosen.

Routes are not journaled. They are in the event's backup
(`BACKUP_TABLES`) and travel with the checkout snapshot
(`SNAPSHOT_TABLES`).

### 7.2 API

`legRoute.*` (`packages/api/src/routers/legRoute.ts`); controls by their
public id, a route by its UUID:

- `list` (`courses.view`): every route of the event between live
  controls, a pair's routes together, oldest first.
- `save` (`courses.edit`, lease-guarded): a new route for a pair, or new
  points for route `id` (a route keeps its pair). A new route is chosen
  unless `chosen: false`; choosing takes the choice from the pair's
  other routes.
- `choose { id, chosen }`: choose the route for its pair, or take the
  choice away — the pair is read along its drawn line again.
- `delete { id }`.

Every write that changes what a pair is read along (a chosen route
saved, chosen, unchosen or deleted) clears the computed climb of
**every live ordered course running the pair** in its transaction
(`clearComputedClimbs`, §6 "When") and they are computed again after
the commit. A write to a route that is not the chosen one changes no
climb.

### 7.3 What is read along a route

`routedLegs` (`packages/shared/src/course/leg-routes.ts`): a leg whose
pair has a chosen route is read along the route from the leg's first
point to its last; every other leg along its drawn line (§0.2). The
rule of §2 still runs once over the whole course (§0.6). This is the
polyline list of

- the stored computed climb (`computeMissingClimbs` through
  `climbLegsOf`, `packages/api/src/leg-routes.ts`), and
- the editor's climb, its selected leg's numbers, the profile graph
  and the graph's dot on the map (§4, §5).

Unchanged by a route: the course's **length** (§0.1; it stays the
drawn line's), the drawn and printed leg, the description sheet's
distances and every export — a route is never printed or exported
(§0.3). A leg with style `marked_route` ignores routes: its drawn line
is the route the runner must follow. A leg with a **corridor** reads
its pair's chosen route only while the route stays inside the corridor —
every point of it within half the width of the drawn leg, 0.3 mm of
paper to spare for the search's cells (`routeInsideCorridor`,
`CORRIDOR_EDGE_TOLERANCE_MM`) — and its drawn line otherwise (§0.46):
a route searched for another course of the pair, drawn by hand, or kept
from before the corridor was added. `climbLegsOf` and the editor give
each leg its own half width: the server at the pinned map's scale
(`legCorridorHalfMm`), the editor at the document header's, which
the editor's search reads too. The tolerance covers the search's cells
up to 0.42 mm (whose half diagonal is 0.3 mm), so a corridor window up
to about 400 mm square. The style is the leg's own: where
a control is run to twice, one leg to it can be marked and the other
read along its pair's route. A leg through a crossing point is
read along the chosen route as any other; the setter draws the route
through the crossing.

### 7.4 The editor

Course mode's Course view, an ordered course, a leg selected: the
inspector's *Leg* section shows a **Routes** block
(`editor-leg-routes`) under the leg's numbers, on a map with or
without heights.

- The list (`editor-leg-route`, `data-id`, `data-source`,
  `data-chosen`, `data-m`, `data-climb`): the **drawn line** first
  (`data-id="line"`), then the pair's routes. The automatic route
  (§7.5) is `data-source="auto"`, named *Shortest legal route
  (automatic)* and has no ✕; where it is the line itself it is not
  listed and the line says so. The list is asked again every 8 s
  while a course is open, so a route the server wrote appears, and
  the course's climb with it. Each states its metres
  on the ground and, when the field is read, its own climb
  (`profileAlong` over that polyline alone, `≈` as in §4.4). A radio
  (`editor-leg-route-choose`) chooses one; choosing the drawn line
  takes the choice from the routes. ✕ (`editor-leg-route-remove`)
  deletes a route.
- **Draw route** (`editor-leg-route-draw`) takes the map: every click
  adds a vertex from the first control towards the second
  (`editor-route-draft`, `editor-route-draft-rest`,
  `editor-route-draft-point`), nothing else is hit and the leg stays
  selected. **Save route** (`editor-leg-route-done`), Enter or a
  double click stores it as the pair's chosen route; **Cancel**,
  Escape or a right click gives it up; Backspace takes the last vertex
  back. The draft ends when the selection leaves the leg. The keys are
  the draft's only bare: with Ctrl, Cmd or Alt they are the browser's,
  and Enter on a focused button or link presses it. Nothing is saved
  while a route write is under way. While drawing, the block says
  only *n points · Enter saves · Esc cancels*; what a route is and
  how it is shared is one of the notes under **About this panel**
  (`editor-leg-routes-hint`, `course-editor.md` §6.7).
- The selected leg's stored routes are drawn on the map, screen only
  (`editor-route-line`, `data-chosen`), over a white casing: the
  chosen one solid and 4 px, the others dashed and 2.5 px.
- With a chosen route the leg's numbers (§4.5) are the route's: the
  first cell is labelled **Route** instead of **Length**
  (`editor-leg-elevation` `data-routed="true"`).
- Route writes are not on the undo stack. On a phone the block is
  read-only, as the section is.

A chosen route's own climb in the list can differ from the leg's share
of the course's climb (§4.5) by up to the threshold: the list reads the
route alone, the course in one pass.

### 7.5 The automatic route and computed alternatives

**The automatic route** (`packages/api/src/leg-routes-auto.ts`,
`leg-routes-auto-worker.ts`; §0.15, §0.23). Every directed pair that a
live ordered course runs as a leg — a marked-route leg aside (§7.3) —
has one automatic route: the **shortest way that crosses nothing
uncrossable** (`shortestLegRoute`: the `shortest` model of §7.7 on the
grid of §7.6, without heights). Where the straight line between the
controls is legal the line is that route and the row has no points;
without any way the row has none either.

- **When.** After a mutation whose geometry rebuild marked climbs
  (§6 "When") has committed and its climbs are written, after any
  `courseObject.*` write, and from `course.refreshClimbs` (the
  editor's catch-up): `enqueueAutoRoutes(event)`. One refresh per
  event runs at a time, in the background; an event asked for again
  meanwhile is refreshed once more after. The queue is in memory — a
  restart loses it and the next edit asks again. **During a lease**
  (§0.44) a node that does not hold the event's lease searches nothing
  and writes nothing; the holder searches after a forwarded
  `courseObject.*` write. A cloud-side edit reaches the holder's routes
  at its next course edit or opening of the editor.
- **What is searched.** The pair's **basis** is a digest of the
  document hash, the map patch's version, the map scale, the two
  controls' positions, the leg's crossing point, the out-of-bounds
  objects that apply (§0.25), the corridor when the pair is searched in
  one (below; a pair without one digests as before) and
  `AUTO_ROUTE_VERSION` (2 since the window grows, §7.6: every pair is
  searched once more). A pair whose
  stored basis is the current one is not searched. The others are
  searched by **one worker per refresh**: the document is decoded,
  patched and classified once, then one job at a time, each with its own
  60 s limit (a long leg takes a few seconds), so no search holds the
  request or the event loop. Rows are written after every 20 pairs.
  A pair that fails (or runs out of time) is logged with its controls
  and **not searched again until its basis changes** (in memory: a
  restart tries it once more); the other pairs of its chunk are
  written. A search that cannot start at all fails its chunk and the
  others go on.
- **The row.** `source = 'computed'`, `model = 'shortest'` — `'none'`
  where the pair has no legal way at all (`AUTO_ROUTE_NO_WAY_MODEL`; the
  row has no points and the leg is read along its line, Marcus
  2026-11-29: the editor says so, the drawn line's row reads *Drawn line
  (no legal route found)*, `data-no-way`, instead of *the shortest legal
  route*) —
  `auto_basis` the basis. A new row is **chosen unless a person chose
  a route for the pair**; a refresh rewrites points and basis and
  never `chosen` (§0.24). A chosen row whose vertices changed clears
  the computed climb of the courses running the pair (read again from the
  database when the chunk is written, so a course that gained the pair
  during the search is cleared too) and the climbs are computed again
  after each 20 pairs written, also when the refresh ends in an error
  (§7.3). A new row without vertices, or a row searched again to
  the same vertices, clears nothing.
- **By hand.** `legRoute.list` marks the row `auto`. `legRoute.save`
  on it and `legRoute.delete` of it are `BAD_REQUEST`; `choose` works
  as for any route.
- `AUTO_LEG_ROUTES=off` in the environment turns the refresh off
  (`docs/ops/deploy-gcp-cloud-run.md`); the integration tests run with
  it off, except the file that tests it.
- **The editor's catch-up.** The course mode asks once per opening
  (`course.refreshClimbs`), so routes searched on a map or a map
  correction that changed since are searched again (§0.26).

**A corridor pair** (§0.46, §7.6). When every leg that runs the pair
— over every course, a pair run twice counted twice — has a corridor of
the same width along the same line, the pair is searched inside it: its
route is the centre line where that is legal (a row without points,
as for a legal straight line), else the shortest way inside, and no
route when the corridor holds no way (the leg reads its line). A bent
corridor whose centre is not legal never gets a row without points,
which would read as the bent line: where the way inside is the
straight one, its middle is the row's one vertex. Where
the legs differ the pair is searched as without a corridor, and each
corridor leg keeps its line where the route leaves its corridor (§7.3).
A corridor added, removed, widened or bent changes the basis, so the
next refresh searches the pair again.

Between an edit and the route's landing the climb is read along what
is stored: a moved control's automatic route keeps its vertices with
the ends moved, for the seconds the search takes.

**Alternatives.** A leg selected can be **searched** by hand: the
editor finds the fastest route between its two controls under a cost
model, up to two others that are nearly as fast and run somewhere
else, and the shortest legal route — each with metres, climb and an
estimated time (§0.9). An alternative can be kept as the pair's chosen
route (§7.1 `source = 'computed'`, `model` the cost model's id). The
search is `packages/shared/src/route/` (pure, no DOM); §7.6–7.8
describe it.

### 7.6 Cost classes and the grid

**Classes** (`cost-model.ts`). A map symbol is one of sixteen cost
classes by its code — the applied match's canonical code, else the
source code, as the checks read it (`course-layer.md` §9.3) — or says
nothing about running (contours, point symbols):

| Class | ISOM 2017-2 / ISSprOM 2019-2 codes |
|---|---|
| `forest` (also every unmapped cell) | 405 |
| `open` · `roughOpen` | 401, 402, 412, 413, 214 · 403, 404, 213 |
| `slow` · `walk` · `fight` | 406, 407, 414, 210 · 408, 409, 211 · 410, 212 |
| `marsh` · `water` | 308, 310 · 302 |
| `boulders` · `denseBoulders` | 208 · 209 |
| `paved` · `road` · `path` · `smallPath` | 501 · 502, 503 · 504, 505 · 506, 507, 508 |
| `blockedSoft` | 301, 307 (uncrossable water and marsh) |
| `blocked` | 201, 411, 515, 518, 520, 521, 529, 708, 709, and the course's `oob_area` / 708 `oob_line` objects |

The uncrossable set is the checks' `UNCROSSABLE_CODES` and `OOB_CODES`.

**Grid** (`grid.ts`, `leg.ts`). A leg is searched in a window of the
map: the box of its ends (and its crossing point) grown by half the
leg's length, at least 10 mm, in square cells of 0.25 mm of paper
(2.5 m at 1:10 000) — coarser when the window would hold more than
1.2 million cells. **A search that finds no way is run again** with
the pad 3 and then 9 times as wide (`ROUTE_WINDOW_GROWTH`): the way
round a lake can leave a short leg's window
(`docs/bugfixes/route-window-too-small.md`). A grown window keeps the
cell size of the leg's own and grows in whole cells, so it is the
leg's own grid with a ring of cells round it (inside, every cell is
classed as before); its pad stops where it would pass the cell limit
at that size: coarser cells would let a path beside thin
water open it, or reach a control across a barrier. A way found in a
grown window that is the straight line is not taken (the line was
illegal in the leg's own). Only no way after the widest window is no
route; a corridor leg's window (step 5) does not grow. Each cell has one class and, with a height field,
the height at its centre (the field §3 picks, the one the climb is
read from):

1. **Areas** fill the cells whose centre is inside (even-odd over the
   object's rings, so a hole is left out; curves cut into chords). Where
   areas overlap, the cell takes the higher rank: forest < open <
   green < boulders, marsh, water < paved < uncrossable water <
   uncrossable.
2. **Thin outlines and banks.** Where an uncrossable area is thinner
   than 1.5 cells — a point that far in from its outline is outside
   it again — the outline marks the cells it touches too, so a wall
   drawn as an area narrower than a cell (which holds no cell centre),
   or a lake's thin arm, still closes the way. Where the area is wider
   it is its filled cells alone: the passage between two buildings
   stays as wide as it is drawn. Line objects of `blockedSoft` (a bank
   drawn as a 301 line) mark their cells as well.
3. **Ways** — line objects of the path classes — then mark every cell
   they touch, over anything but `blocked`: a path over uncrossable
   water and its banks is a bridge, a path into a building opens
   nothing.
4. **Uncrossable lines** of `blocked` mark every cell they touch
   `blocked`, after the ways: a fence closes a path.

A line is walked cell by cell without a diagonal step, and the search
moves diagonally only when both cells beside the step are passable, so
nothing slips through a barrier or past its corner.

5. **A corridor** (`LegRouteRequest.corridor`, `confineToCorridor`):
   a leg searched in its corridor makes every cell uncrossable whose
   centre lies farther than half the corridor's width from its centre
   line, except the cells the line passes through, so a corridor
   narrower than a cell stays connected. What is inside keeps its
   class: an obstacle in the corridor is still one. The window is then
   the corridor's box and 1 mm beyond its edge
   (`ROUTE_CORRIDOR_PAD_MM`), with the cell size the same rule gives.
   The control symbols at its mouths are not part of it (the controls
   are on its line). A crossing point's opening (§7.7) opens nothing
   outside the corridor (`RouteGrid.outside`).

Line objects of other classes mean nothing. Objects a map patch hides
and hidden symbols are skipped.

### 7.7 The search

**Cost** (`cost-model.ts`, `search.ts`). Costs are in **flat-forest
metres**: a metre of flat, runnable forest costs 1. A move between
neighbouring cells costs its ground length × the mean of the two
cells' class factors × the slope factor of the height difference in
the running direction. `CostModel { id, calibrated, classFactor,
slopeFactor, calibratedClasses?, slopeCalibrated? }` is the seam for calibration (§0.16): `default-1` is an
uncalibrated first guess —

| | factor |
|---|---|
| paved 0.62 · road 0.65 · path 0.72 · small path 0.85 | |
| open 0.8 · rough open 0.92 · forest 1 | |
| slow 1.3 · marsh 1.5 · boulders 1.7 · walk 1.8 · water 2.2 · dense boulders 2.6 · fight 3.2 | |
| slope up | 1 + 7.5 × grade (100 m of climb ≈ 750 m of flat) |
| slope down | 1 − 1.5 × grade to −10 %, then 0.85 + 3 × (grade − 10 %) |

— and `shortest` costs every passable cell its length, whatever its
class or slope.

**The early stop.** A field that is only traced to one target ends when
that cell is settled (`costField(…, stopAt)`): its cost and path are
final then. A search without alternatives stops its fastest field at the
target, and the shortest route's own field is the fastest field when the
model is `shortest`; routes found are the same, so
`AUTO_ROUTE_VERSION` is unchanged.

**Alternatives** (`alternatives.ts` `findRoutes`). Dijkstra over the
eight neighbours gives the cost from the first control to every cell,
and a second, reversed field the cost from every cell to the second
control (each move costed in its running direction).

1. The **fastest** route is the path of least cost.
2. An **alternative** is the cheapest route through a cell that no
   route tried so far comes near; it is kept when it costs at most
   1.3 × the fastest and shares at most half of its length with the
   routes already kept. "Near" is a corridor of 6 % of the leg's
   straight length (at least 3 cells). Up to two are kept; 40 tries.
3. The **shortest legal** route is the least-cost path under
   `shortest`. When it runs where a kept route runs, that route is
   marked shortest too; else it is one more entry.
4. Each path is straightened: from each vertex the straight run to the
   farthest later vertex that costs no more than the path between
   them, so the grid's staircase does not lengthen a route. A route's
   metres are its polyline's; its cost is re-read along the polyline,
   with the height read between the cell centres, so a straight run
   down an even slope costs what the model says.
5. Straightening can lay two routes on one line (open terrain: every
   detour straightens to the leg). An alternative that shares more
   than half of its length with a route already kept is dropped after
   straightening too. The shortest route is dropped only when the
   route it runs along is as short, and that route is then marked
   shortest. The list is by cost after straightening: its first route
   is marked fastest, the one of least length shortest.

A control standing on an uncrossable cell is run to from the passable
cell nearest to the control itself (up to 12 cells away; a control
beside a fence, in the fence's cell, from its own side): the route is searched and
straightened from that cell, never across the obstacle, and the stub
between the control and the cell is added as it is, costed by its
length. A leg through a **crossing
point** is searched in two stretches through it, with the obstacle
opened within 1 mm of the point (`course-layer.md` §9.3); it gets the
fastest and the shortest, without other alternatives. No way at all
gives no route. The same input gives the same routes.

### 7.8 The editor

Under the Routes list (§7.4), on a desktop or tablet
(`editor-leg-alternatives`, `data-status` `idle` / `running` / `done` /
`error`):

- **The search starts by itself** (§0.39) 300 ms after a leg is
  selected or its ends settle, in a web worker (`lib/route/finder.ts`,
  `route-worker-entry.ts`; the worker keeps the document's classified
  features and the height field between searches). Not on a phone,
  not for a marked-route leg, and not before the map document is
  loaded. The worker cannot be interrupted: one search runs and the
  latest one asked waits behind it, replacing any other that waited;
  a result that is no longer the selected leg's is not shown. The last
  20 results are kept, so a leg selected again shows its routes at
  once. While it runs the block says *Searching…*
  (`editor-leg-alternatives-searching`); ↻
  (`editor-leg-alternatives-find`) searches again, past the kept
  result. The course's out-of-bounds objects in view are obstacles.
  Without a height field the search runs without slopes. A result
  belongs to the leg as it stood — its ends, its crossing point, the
  document, the patch, the field, the out-of-bounds objects — and is
  dropped when any of them changes.
- The list (`editor-leg-alternative`, `data-kind` `fastest` /
  `shortest` / `fastestShortest` / `alternative`, `data-m`,
  `data-climb`, `data-time`, `data-active`): a dot in the route's
  colour, metres, the route's own climb as in §7.4, and the estimated
  time `~m:ss` = cost × pace.
- **On the map**, screen only: each alternative is a solid line 4 px
  wide over a white casing, in its own colour (orange, blue, green,
  brown, in the list's order; `editor-route-alternative`,
  `data-index`, `data-kind`, `data-active`), with a label
  (`editor-route-alternative-label`, `data-index`, `data-m`,
  `data-climb`, `data-time`, `data-active`) reading
  *412 m · ↑ 18 m · ~3:05* — the climb only when heights are read, the
  time only once the costs are known. A label sits on its own route,
  in its middle part (20–80 % along), where it is farthest from the
  other alternatives (`alternativeLabelAnchors`); labels that would
  still overlap on screen are moved apart, and one off screen is not
  shown. Pointing at a label or a list row, or pressing one, makes
  that alternative **active**: its line is 6 px and drawn last, the
  others fade to 45 %. A press keeps it active until it is pressed
  again or the leg changes. The active label carries **Use**
  (`editor-route-alternative-label-use`). The lines themselves take no
  press: the map under them stays the map.
- **Use** (the label's, or the row's `editor-leg-alternative-use`)
  stores the alternative as the pair's chosen route (`legRoute.save`,
  `source: "computed"`, `model` the id of the model it was found
  under: `shortest` for the route that is only the shortest, else the
  id of the model the search ran under, §7.9.6). An alternative that
  is the straight line cannot be stored: the drawn line is that route.
- No route found says so (`editor-leg-alternatives-none`); a failed
  search says so (`editor-leg-alternatives-error`) and ↻ tries again.
- What the times rest on (`editor-leg-alternatives-note`,
  `data-calibrated`) is one of the notes under the section's
  **About this panel** (`course-editor.md` §6.7).
- A phone has no alternatives: its Leg section is read-only.

**Winner pace** is the course's, not the leg's (§0.40): the course-info
popover (`course-editor.md` §2) has a row *Winner pace* `m:ss` *min/km*
(`editor-stats-pace`, `data-default`; the field
`editor-stats-pace-input`, `m:ss` or decimal minutes per km,
2:00–30:00; §0.17, §0.27) for an ordered course in Course view. It is
the expected winner's pace over the course's length, stored with the
course (`courses.winner_pace_s_per_km`, `course.update`
`winnerPaceSPerKm`, with the course's version token; not journaled, as
`climb_source`); 6:00 and marked *(default)* while none is typed. The
worker costs every leg of the course along the polyline it is read
along (`legPolylineCost`, the `costs` message); the pace on flat forest
is pace × length ÷ the sum of those costs (`flatPaceSPerKm`), and an
alternative's time is its cost at that pace. Until the costs are known
no times are shown. Under the row, **the course along its routes**
(`editor-course-route-totals`, `data-m`, `data-time`, `data-routed`):
the sum of the legs' metres along the routes they are read along and
the winner's time, pace × length.

### 7.9 Calibration from GPS tracks

The cost model's numbers can be **measured**: fitted to GPS tracks of
finishers on maps whose files are at hand (§0.28). The fit is a local
command, `route:calibrate` (`packages/api/src/cli/calibrate-cost-model.ts`,
runbook `docs/dev/route-calibration.md`), over the pure modules of
`packages/shared/src/route/calibration/`. It needs no database and no
server and sends nothing anywhere.

#### 7.9.1 The track record

The command reads a map file (OCAD or Mapper, imported as the server
imports it, `map-import.md` §2) and **track records**, JSON
(`trackRecordSchema`):

- `courses[]`: `id` and `controls[]` in running order, each `code`,
  `type` (`start` | `control` | `finish`) and `lat`, `lng` (WGS 84);
- `tracks[]` (or `kept[]`): `courseId`, `raceStartMs`, `waypoints[]`
  of `timeMs`, `lat`, `lng`, and `result` with `status`, `timeMs` and
  `splitTimes[]` of `controlCode`, `timeMs`. `waypoints.timeMs` and
  `raceStartMs` are on one clock; `result.timeMs` and the split times
  are elapsed from the start. A track whose status is not `ok` is left
  out; a track without `result` counts as ok and is cut without punch
  times. A track naming a course the record lacks is left out with
  the warning `track-without-course`.
- `projectionEpsgCode` and `map.mapScale` are optional cross-checks: a
  difference from the map file is a warning in the report.

Any other key is dropped unread. A record says nothing of where it
came from, and nothing in the repository knows. Points go onto the
map's paper by the document's own georeference (`wgs84ToPaper`,
`map-gps-tracks.md` §3.2); a map without a CRS proj4 knows cannot take
tracks (`not-georeferenced`).

#### 7.9.2 Legs

A track is cut where it passes its course's controls (`splitTrack`):

- **The pass** of a control is the track's nearest approach to it — a
  point on a segment between two fixes, with its interpolated time —
  within 20 s of the punch (the start, a split time, the finish), after
  one clock offset per track: the median, over the controls, of pass
  time minus punch time, each looked for within 60 s of the punch (a
  watch further off loses its legs as `control-missed`). Without punch times the passes are found in
  course order, each after the one before. A pass further than 15 m
  (ground) from its control is no pass, and the two legs it bounds are
  left out.
- **The leg's time** is the track's own time between two passes, so
  distance and time come from one clock; the punch only picks the pass.
- **Cleaning**, in this order: a fix whose time does not increase is
  dropped; a fix that needs more than 9 m/s from both neighbours is
  dropped, and a leg that lost over 10 % of its fixes is left out; a
  leg with more than 20 s between two fixes, or a fix outside the
  map's bounds, is left out; **standing** (under 3 m of movement over
  10 s or more) is taken out of the leg's time, and a leg standing
  over a fifth of its time is left out. Positions are not smoothed.
  Two wild fixes in a row are dropped like one, when the fixes either
  side of them agree.
- **No leg is left out for being slow.** Slow ground and a mistake look
  alike in one leg's time, and a rule on time would cut off exactly the
  slow terrain the fit is to measure; the fit weighs down what its
  model cannot explain (§7.9.4) and counts it.
- **Where a runner waits** — on the start line, at the finish — the
  track is equally near the control for a while: among approaches
  within 3 m of the nearest, the pass is the one closest to the punch.

Each reason's count is in the report.

#### 7.9.3 Attribution

A kept leg is read on **the finder's grid** (§7.6): `legGridCovering`,
the leg's own cell size with the bounds grown to hold every track of
that control pair — over all of the map's records, so classes sharing a
pair share its grid and it counts as one pair. A leg with a fix beyond
the leg's window (§7.6) grown once more by its pad is left out as
**wandered**: it is not a route of that leg, and the grid stays
bounded. The track
is walked as the cost is (§7.7): half-cell steps, each step's metres
halved between the classes of its two ends, the grade from the heights
at its ends (`attributeLeg`). Per class the leg keeps its metres and
three slope terms — metres × grade uphill, downhill to the knee, and
beyond the knee — so that, weighted by a model's numbers, they are that
polyline's cost under the model (the same walk as `routeCost`; the
finder's own search differs where it refuses a diagonal squeezed
between two uncrossable cells, which a track may take). Heights are the contour field
of the map file (§3; §0.34); a step without a height is flat.

**On the way it follows.** A watch puts a runner some metres beside
where they ran (the median pass is about 4 m from its control), and a
path is a cell wide: read where it lies, most path running is forest
and the few metres that land on the path carry all its speed — the
first runs on real tracks put paths at the lower bound. So on a forest
map a stretch of track that stays within **10 m** of a road or path
(paved, road, path, small path) for **40 m or more** is that way's,
each sample taking the nearest way's class (`attributeLeg`'s `snapM`,
`snapMinRunM`; §0.36). A crossing is too short to count. On a sprint
map (ISSprOM), where the ways are areas, nothing is snapped. A route's
cost is read without snapping, so the equality above holds for routes.

A step in an uncrossable cell takes the class of the nearest passable
cell and is counted; a leg with over a quarter of its metres there is
left out (a georeference that is off, or a bridge or stairs the grid
does not hold).

#### 7.9.4 The fit

The model: **a leg's time = the runner's pace × Σ metres × class
factor × slope factor** (§7.7). The error fitted is in **log time**,
log(actual) − log(predicted): a leg run 20 % slow and one run 20 % fast
pull alike, and the noisy time is on one side only, so noise does not
pull the factors down. `fitCostModel` solves, a Gauss–Newton step a
round until nothing moves by 10⁻⁴ (at most 50 rounds):

- the **class factors** of the classes with enough track (§0.29) and
  the slope's **up**, **down** and **steep down** together — each
  slope number only when there is an anchor and the tracks hold 1000 m
  steeper than 5 % that way (500 m beyond the knee for steep down);
  the knee stays 10 %. An unknown's regressor is the derivative of the
  leg's log cost by it;
- each run's **pace** is an intercept of its own in log time and is
  taken out inside the step: every leg's row less its run's weighted
  mean. Pace and factors are not fitted in turn — where one class is
  most of every leg the two are nearly one thing and turns crawl;
- **Huber weights** (1.345 × the scaled median deviation) from each
  leg's distance to its run's median, so a blown leg weighs little.

One class is the **anchor** and keeps its factor (§0.30). Factors stay
within 0.4–6, the slope's numbers within 0 and their tops (up 25, down
0.6 ÷ the knee, steep down 15); one at a bound is held there and the
others solved again. Steps are full for eight rounds and halved after
(a full step between bounds can go round in circles). An unknown whose
regressor is the same on every leg of each run that has it cannot be
told from those runs' pace: it is **loose**, stays where it is, and is
not measured. Two unknowns the data cannot tell apart stay near where
they stand (a pull of 10⁻⁶ of the diagonal). A class without
enough track keeps the base model's factor throughout. Each fitted
number gets a **90 % interval** (a class's is reported; the slope's
only decide whether it is measured) from 200 fits on **runs and
control pairs** both drawn again with replacement (pairs that disagree
about a class show it as runners that disagree do). Each of the 200
starts a random way off the fit — every unknown times e^±0.3 — and runs
to the same criterion: what the data pins down comes back to one
value, what it cannot tell (maps sharing no class or runner, an ascent
and a descent that always come together) stays spread and fails the
interval. The generator is seeded: the same input gives the same
output. A class is **measured** when its interval is within
±15 % of its factor and neither the factor nor its interval is at a
bound; the anchor is
measured when another class is; the slope when up, down and (where
fitted) steep down are each within ±30 % and none is at a bound or
loose. A fit that has not settled within its rounds, or more than a
twentieth of whose 200 have not, says so (`converged` false) and
measures nothing; a system that cannot be solved counts as not
settled. A 90 % interval is what it says: with pair-to-pair
differences in the data, about one measured factor in ten lies outside
its interval. Legs the fitted model misses by more than a factor
of two are counted (`outliers`).

#### 7.9.5 Validation

- **Along the track.** Control pairs are held out a fifth at a time
  (by sorted order, a pair run both ways as one, so no ground is on
  both sides and nothing is random),
  the model fitted on the rest, and each held-out leg's time predicted
  from its runner's pace on that runner's other legs. Each fold is
  scored as the emitted model would be (§7.9.6): its fitted numbers
  for what the full fit measured, the base model's for the rest.
  Reported: the
  median and 90th percentile of the absolute relative error and its
  bias, for the fitted model and for the base model.
- **Against the finder.** Per control pair (at most 400 a map, evenly
  picked) the fastest route under the
  fitted model (§7.7); reported is each leg's actual time over that
  route's time at the runner's pace — its median and the share under
  0.95 (runners who found something faster than the finder did). The
  finder's route is the cheapest under the model, so the ratio is at
  least about 1 by construction: it cannot show a model to be right,
  only that the grid lacks a way runners took (well under 1) or that
  runners do not take the routes the model calls fastest (well over).

#### 7.9.6 The report and the model

The command writes one JSON report (`calibrationReportSchema`, strict)
and prints the same summary. It holds **aggregates only**: the model's
numbers; per class the metres (to 10 m), seconds, runs, legs and
control pairs it rests on, the factor, the base factor, the interval and why a factor
was kept; metres per grade bin; the validation; counts of maps,
courses, tracks, legs kept, legs the model misses by a factor of two
and legs left out per reason (a fixed list of reasons); per map — by
its position on the command line — the median distance between a
control and its pass and the share of metres on uncrossable cells; the
slope numbers the fit found with their intervals, measured or not. No
coordinate, no time of day, no id, no name, no file name; a map's
warnings and the reasons are fixed words. It says whether the fit
settled (`converged`). Under five runs with a usable leg on any one
map no report is written, and that map's line is not printed. The
model's `id` is the `--id` given: it should not name an event or a
club. The command prints each
line as it is known and names maps and records by their position only:
an unreadable file is "map 1: unreadable" or "map 1, record 3:
unreadable", never its path or its parser's message; a record of the
wrong shape is named with the schema key and the kind of fault, never
a value. In a `--tracks` directory other JSON files are passed over and
counted; a file named itself must be a record. A map file in which no
terrain is recognised, and a run whose track all lies on one class
(a course-setting file without its base map), are said so.

A model is **data** (`CostModelData`, §0.33): an id, the class factors,
the slope's four numbers, the measured classes, the anchor. It holds
measured numbers only (`modelDataOf`, §0.29): a class that is not
measured has the base model's factor, and the slope is the base
model's unless it is measured; what the fit found for the rest is in
the report's `classes[].factor`. The
repository keeps its models in `COST_MODELS`; `currentCostModel(header)`
picks the map family's (§0.31), and the editor's search and leg costs
run under it. A fitted model is adopted by adding the report's `model`
under a new id and naming it in `CURRENT_COST_MODEL_IDS`; `default-1`
stays, so a kept route's `model` keeps its meaning. The adopted models
are in §7.9.7.

The editor's note under the alternatives says how much is measured
(`data-calibrated` = `none` | `partial` | `full`): the rule-of-thumb
text; or that speeds on the named terrain are measured from GPS tracks
of top finishers and the rest is rule of thumb; or that all of it is.

#### 7.9.7 Adopted models

| id | maps | measured | from |
|---|---|---|---|
| `default-1` | sprint (ISSprOM) | nothing | rule of thumb |
| `forest-2026-1` | every other map | path 0.556 (0.53–0.62), small path 0.802 (0.76–0.84), marsh 1.073 (0.89–1.22), against forest 1 | 256 runs, 2565 legs of the best tenth of each class at four events on two forest maps, 2026-11-22 |

`forest-2026-1` differs from `default-1` in those three factors only.
What the same fit found and did not settle, and so is not in the model:
uphill about 3.7 (2.9–4.4) against the rule of thumb's 7.5, downhill no
gain (at its bound), open 0.86, rough open 0.95, slow 1.25, road 0.62,
each with a range over ±15 %. The best quarter of each class gave the
same three numbers within 0.02; leaving the night event out moved path
and small path by under 0.02 and left marsh just unsettled. On
held-out legs the model's median error equals the rule of thumb's
(9.2 % against 9.1 %) and its 90th percentile is lower (25.8 % against
27.8 %): what it changes is how routes rank against each other on
paths and marsh, not a leg's time in forest. One sprint (49 runs)
settled nothing: fixes every 5 s cut through buildings at 1:4000
(11.5 % of the metres on uncrossable cells) and there was little
forest to measure against.

## 8. The course in the lists sent to Eventor

Eventor takes no course file. A class's length and climb reach it
inside the two lists Oxygen already uploads (`eventor.pushStartList`,
`eventor.pushResults`; `uploadStartList` / `uploadResults` in
`packages/api/src/eventor.ts`): each `ClassStart` and `ClassResult`
carries one IOF 3.0 `Course` between its `Class` and its first person:

```xml
<Course><Name>Long</Name><Length>8420</Length><Climb>265</Climb></Course>
```

- **Which course**: the course the class is assigned to
  (`classes.course_id`), removed courses apart. A class on a forked
  course states the root, as the lists do; its variants are not sent.
- **Length**: `length_m` as stored, in metres; left out when 0.
- **Climb**: `climb_m` as stored, whatever its source (§6 "Readers"),
  in whole metres; left out when 0. Length and climb stay two numbers
  (§0.1).
- **Name**: the course's name. No `Id`: Eventor has no course ids to
  match.
- A class without a course, or whose course has neither a length nor a
  climb, has no `Course` element and its list is as before.
- **The organiser can leave the element out** (§0.45): both pushes take
  `includeCourse` (default `true`); with `false` no class carries a
  `Course`. The Event page's checkbox (`eventor-push-include-course`,
  *Send course length and climb*) is remembered per browser and event.

Nothing else of the course is sent: no controls, no positions, no leg
routes, no times.

**The way back.** Eventor's start list is where the sync reads a
class's published length from (`course-controls-and-matching.md`
"Course length"). If Eventor keeps the pushed `Course` (§0.38), the
pushed length is therefore what the next sync reads:

- a `derived` length is left alone, as before;
- a `file` length or one without a source is set to the length last
  pushed. A length changed here after a push (a file imported again, a
  number typed on a course without positions) goes back to the pushed
  one at the next sync unless the list is pushed again first;
- a push made before any sync puts Oxygen's length in place of the one
  the organiser published in Eventor, and that is what comes back.

The sync still never writes climb.
Both pushes go to the environment the event is linked to and happen
only when a person presses the button.

## Tests

| Test | Covers |
|---|---|
| `packages/shared/src/terrain/profile/__tests__/profile.test.ts` | §3: a relative field read at a confirmed interval (half the heights and the climb at 2.5 m instead of 5 m; an absolute field ignores it). §1: the sampler, sampling step, vertices once, lengths, no-data and confidence shares, net, degenerate polylines, `pointAtDistance` / `distanceAtPoint`; §2 "A course": offsets, a rise across a control, shares summing to the total, a leg without data, `partial` |
| `packages/shared/src/terrain/profile/__tests__/climb.test.ts` | §2: the hysteresis rule on hand-made heights, descent, step independence, a noise bound against a plain sum, `climbRises`, `climbShares` |
| `packages/shared/src/terrain/profile/__tests__/pick.test.ts` | §3: the order over every descriptor state; the interval on each contour row (confirmed, unconfirmed, absent), the anchored row skipped at another confirmed interval, a ground model unaffected |
| `packages/web/src/lib/editor/__tests__/elevation.test.ts` | §4.3–4.5: what a state shows, rounding, the share, approximate, a leg's numbers and a leg without data; the estimate on an unconfirmed contour interval |
| `packages/web/src/lib/editor/__tests__/status.test.ts` "the climb row is one number" | §4.4: the order typed · computed · stored · words, the phone's short text |
| `e2e/eventor-push.spec.ts` | §8: the switch leaves the `Course` element out of the start list, remembered per event; on, it is sent |
| `e2e/course-editor-status.spec.ts`, `e2e/club-map-library.spec.ts` | §0.43: confirming the contour interval against the server (the map info row, the club card), still confirmed after a reload |
| `e2e/course-editor-elevation.spec.ts` | §0.43, §4.4: an unconfirmed interval (≈, the note with Confirm, the banner), 2.5 m halving the climb. §4 in the browser on a synthetic plane field: the computed climb and its notes, a leg's numbers, a moved control, a ground model's attribution, the sequence row's climb (§5), the climb on the placing label (§4.5), the notes under the info disclosure, a failed read and **Try again**, a typed climb, free order and the all-controls view, a map without a field |
| `e2e/course-editor-phone.spec.ts` "the computed climb on a phone" | §4.4 "Phone" |
| `packages/api/src/__tests__/course-climb.test.ts` | §6: a stated climb's source, the read rule, the field's row source, the climb to store (partial, flat, no legs) |
| `packages/api/src/__tests__/integration/course-climb.test.ts` | §6: `course.update` moving the ends, a clear that journals the cleared row itself, the compute under a foreign lease (nothing computed, journaled or cleared; a `courseObject` write goes ahead), the chosen routes read once for an all-courses compute and again when one was chosen between two courses. §0.43: an unconfirmed interval stores nothing, confirming stores and journals, 2.5 m halves it, null clears, a typed climb untouched, refused values, a club map's interval reaching two events and the exporter's resolved value, a foreign lease. Computed after a create commits, cleared and recomputed by a move, the journal payload and token, both journal entries of an edit, typed wins and clears back, a climb without a source, a typed source over an empty climb, clone, free order, bulk end moves and bulk climb, `refreshClimbs`, marks not taken by another request while the edit is open, a climb applied from the journal, a field not stored, the column's constraint |
| `packages/api/src/__tests__/leg-routes-auto-worker.test.ts` | §7.5: the search's results per job, a job that throws failing alone; a job's corridor reaching the search (§0.46) |
| `packages/api/src/__tests__/background-lease.test.ts`, `packages/shared/src/terrain/profile/__tests__/interval.test.ts` | §0.44: the skip is logged once an hour; §0.43: the rule for a confirmable interval (0, -5, 100, 101, 2.5, 2.55, 2.555, NaN, "2,5") |
| `packages/api/src/__tests__/known-fields.test.ts` | §6 "Readers": a course row keeps `climbSource` and `winnerPaceSPerKm` and drops a column this schema lacks |
| `packages/api/src/__tests__/map-refresh.test.ts` | §7.5: a forwarded `courseObject.*` write makes the holder refresh its routes, a patch write does not |
| `packages/api/src/__tests__/integration/lease.test.ts` (map refresh) | §6 "During a lease": a map refresh that replaces the rows clears and journals the box's computed climbs; the holder's route refresh after a forwarded object write |
| `packages/api/src/__tests__/course-climb-pending.test.ts` | §6: marks are per request scope, concurrent scopes apart, `all`, a mark outside a scope dropped |
| `e2e/courses.spec.ts` "climb" | §6 "The Courses page": typing and clearing a climb, a computed climb as the placeholder with its hint |
| `packages/web/src/lib/editor/__tests__/sequence.test.ts` "an insert position names its drawn leg's index" | §4.5, §5: the selected leg's index, the route's marks, a repeated control |
| `packages/web/src/lib/editor/__tests__/hover-dot.test.ts` | §5: the pointer's store |
| `packages/shared/src/course/__tests__/leg-routes.test.ts` | §7.1, §7.3: a leg along its chosen route between its own ends, direction, a pair run twice, a marked route, the polyline's length, the stored points' bounds; a corridor leg's route inside or outside its corridor (§0.46) |
| `packages/api/src/__tests__/integration/leg-routes.test.ts` | §7.2, §7.3: a saved route chosen and every course of the pair read along it, the length unchanged, direction, choose and unchoose, one chosen route per pair (and the index), new points, a typed climb and a marked route untouched, a control run to twice with one marked leg, a moved control, refusals, another event, a removed control, delete, the backup, the checkout snapshot |
| `packages/web/src/lib/editor/__tests__/leg-routes.test.ts` | §7.4: the chosen routes by leg key, a pair's routes, a route's metres and climb, the list with the drawn line, the automatic route and the line as that route, no legal route (§7.5), the map's shapes, a draft's shapes |
| `e2e/course-editor-routes.spec.ts` | §7.4 in the browser: a route drawn and saved, its numbers, the leg and the course read along it, the drawn line chosen back, removal; a draft's keys (Backspace, Enter, Escape). §7.5: the automatic route round an out-of-bounds area, chosen and not removable, unchosen once a person uses another. §7.8: alternatives found on selecting the leg, their lines and labels on the map (a press picks one), their times, the winner pace typed in the course popover and saved with the course, the course along its routes, **Use** on the picked route's label (the list row's **Use** is the same handler, not pressed here). §0.46: a bent corridor leg's alternatives and automatic route along the bend |
| `packages/shared/src/route/__tests__/route.test.ts` | §7.7: the early stop at the target (same cost and path, farther cells unreached, the same routes from `findRoutes`). §7.6: codes to classes, the default model, slope; the grid's fill, holes, ranks, bridge, barrier, heights, `openDisc`, `nearestPassable`. §7.7: the cost field (distance, a gap, enclosed, slope and the reversed field); alternatives (straight, straightened, round a lake on both sides, a path against thick forest, a hill, the bounds, no way, a crossing point, a control on an obstacle, determinism); at the search's cell size: one route in open terrain, a control on a building or a cliff with a wall between, an uncrossable area thinner than a cell, a passage between two buildings, the marks after straightening, a control beside a fence, the cost of a run downhill, a bridge over drawn banks. §7.6 step 5: a corridor's outside closed, its obstacles and bend kept, a corridor narrower than a cell connected |
| `packages/shared/src/route/__tests__/leg.test.ts` | §7.6: a way round outside the leg's window found in a wider one, no way after every growth, the grown window at the leg's cell size, thin water beside a path on a long leg; a document's features by match or source code, a patch-hidden object, the course's out-of-bounds area, a leg's window and cell size. §7.5: the shortest legal route (the line, round a lake, no way). §7.8: a leg's cost along a polyline. §0.46: a corridor's half width, the centre line as the route, round an obstacle inside, no way, alternatives inside though a faster way runs outside, the corridor's window |
| `packages/api/src/__tests__/integration/leg-routes-auto.test.ts` | §7.5: the worker's search, a course's pairs after its edit (chosen, shortest, the line as a row without points, the climb), nothing searched while the basis holds, the basis, a moved control, not edited or deleted by hand, a person's choice over a refresh, an out-of-bounds area, a marked-route leg, a free-order course. §7.8: the winner pace stored, listed, cleared, its bounds; an object drawn with named courses (§0.25), a leg through its crossing point, two edits in a row, one pair that fails (the others of its chunk written, their climbs computed, the pair not searched again until its basis changes), a search that cannot run (its chunk lost, the pair tried again), one worker for two chunks, a course that gains the pair during the search, climbs computed after each chunk, a node that does not hold the lease (nothing searched or written; a lease taken mid-chunk), a route saved by hand while the search runs. no legal way stored as `model` none and back once a way opens; §0.46: a corridor leg's centre line, the basis changed by its width, a pair run without the corridor searched as before, the corridor leg's climb read along its line |
| `packages/shared/src/route/calibration/__tests__/calibration.test.ts` | §7.9 on made-up terrain and runners (`world.ts`): the record (shape, `kept`, paper positions, warnings, no CRS); legs (2, 5 and 10 s fixes, a clock offset, no punch times, a control passed twice, each reason a leg is left out, a stop taken out, one and two wild fixes, a slow leg kept, a track from before the start to after the finish, a near miss); attribution (equal to the route's cost, the covering grid, a track beside a path, across one and leaving one, uncrossable metres); the fit (the linear solve, factors recovered across paces and under ±20 % leg noise, a class three times slower, blown legs, a class that is most of every leg (settling, its interval, a fit cut short), control pairs that disagree, a class on one control pair, a wandered track, records sharing pairs, too little track, an anchor without forest, the slope, determinism); held-out legs, the finder check, a model of measured numbers only, the model as data, the report's strictness and that no input number is in it |
| `packages/api/src/__tests__/calibrate-cost-model.test.ts` | §7.9: the command's arguments; a run on `e2e/test.ocd` with made-up runners from a directory of records, its report and its lines as they come; a file that is no map, a record that does not parse, a missing map or record and a record that is not JSON named by position only; under five runs on a map no report |
| `packages/web/src/lib/route/__tests__/finder.test.ts` | §7.8: the worker's state (a search needs its document), the document sent once and again when it changes, a message the worker cannot take, the legs' costs, dispose; §7.9: the model a search ran under |
| `packages/web/src/lib/editor/__tests__/leg-alternatives.test.ts` | §7.8: the pace as typed, the clock, the pace on flat forest, the course along its routes, the list's kinds and times, the map's shapes (colours, the picked one on top), the labels' text and anchors, out-of-bounds objects as obstacles |
| `packages/web/src/lib/editor/__tests__/profile-graph.test.ts` | §5: points and bounds, the leg at a distance, ticks, an axis that ends on ticks, the scale and its minimum span, the paths and their breaks, decimation, the height at a distance, label thinning, the kept preference |
| `packages/api/src/__tests__/eventor-upload.test.ts` "states each class's course with its length and climb" | §8: the element in both lists, its place and order, the class's first runner, a missing length, a missing climb, a rounded climb, no element; the pushed start list read back by the sync's parser |
| `packages/api/src/__tests__/integration/eventor-push-courses.test.ts` | §8: `includeCourse: false` in both pushes, the class's course from the database in both pushes, a computed and a typed climb, no climb, an empty course, a removed course, a class without a course, a forked class stating its root whatever its runner's variant, a dry run of each |
| `packages/web/src/lib/editor/__tests__/elevation.test.ts` "the climb of the leg into each row of the sequence" | §4.5, §5: a climb per sequence row, a row without a leg, a leg without data |
| `packages/web/src/lib/editor/__tests__/leg-length.test.ts` | §4.5: the placing and dragging label with the climb ("123 m · ↑ 8 m"), approximate, the leg out read in its own direction |
| `packages/web/src/lib/__tests__/map-labels.test.ts` | §7.8: the labels on the map kept apart, the first in its place, moved off a handle or grip, one off screen left out |
| `packages/web/src/lib/__tests__/map-viewport.test.ts` "revealView" | §5: no view change when the segment is inside the viewport, a pan when it is outside, a zoom out when it does not fit |
| `e2e/course-editor-profile.spec.ts` | §5 in the browser: the toggle, the panel under the map and above the rail's end, the controls, the summary, the kept preference, ✕; the pointer's readout, the dot on the map, a click selecting the leg; the mini profile at the end of the sequence, its summary, opening and closing the panel, the selected leg marked |

## Pending in this chapter

- §8: not tried against Test-Eventor or Eventor: the lists follow the
  IOF 3.0 schema, but whether Eventor keeps the climb, and whether it
  shows the pushed length before its own start list is published, is
  not known (§0.38). A forked class states its root course's numbers,
  not each variant's.
- §7.5: the lease holder refreshes the routes after a forwarded
  `courseObject.*` write, but not after a
  cadence map refresh (an out-of-bounds edit made in the cloud UI during a
  lease): that reaches its routes at its next course edit or opening of
  the course mode (§0.26, §0.44). Any map correction still makes every pair stale (the
  basis digests the event-wide patch version; follow-ups F2). The
  refreshes of several events are not capped together. A refresh cut off
  by a restart between a clear and its compute leaves those climbs empty
  until the next edit or opening. An edit that commits between a chunk's
  read of the courses per pair and the pair's own transaction can keep an
  old climb on a course that gained the pair in that instant (the
  residual window of CRS-048). A failed pair's memo is per process: a
  restart tries it once more. An out-of-bounds object scoped by class is not an obstacle
  for them (§0.25); the refresh queue does not survive a restart; the
  editor learns of a landed route by asking again, not by a push. A
  pair no course runs any more keeps its automatic row until a
  control of it is removed.
- §7.8: an alternative's line on the map is not pressable (its label
  and its list row are); the search runs on a selected leg only, not
  for the whole course; a phone has no alternatives (§7.8). A
  search that never answers leaves the list at *Searching…* (there is no
  time limit), and a leg selected twice while its search runs is
  searched twice. The labels are placed as if all were 150 px wide and
  are only moved down (off each other and off the tool's handles and
  grips, which a label must not cover); a leg under the profile panel's or the
  inspector's edge counts as in sight for the reveal (§5). The winner pace is typed in the editor only: the Courses page
  has no field for it.
- §4.5, §5: the sequence has no climb in its footer (the course's is
  in the popover and on the mini profile); the placing label states the
  climb of the straight leg, not of a route; revealing a leg picked in
  the profile is not tested in the browser.
- §7.8: the winner pace is the root course's; a variant or a copy of a
  course does not get it. Per-leg and per-course times are not stored or exported; the
  course's time is pace × length by definition (§0.32).
- §7.6: a grown window may reach beyond the map's edge, where there are
  no features: a lake or out-of-bounds area that runs to the edge can be
  passed round off the paper.
- §7.6 (§0.46): a corridor's mouths (the control symbols) are not part
  of it for the search; a pair whose courses have different corridors is
  searched without one, so the corridor legs read their lines; the editor
  does not say that a route was confined, nor that a corridor leg of a
  mixed pair reads its line while the list shows the automatic route as
  chosen. Against a corridor only a few
  cells wide a route steps along the cells (a corridor at least 1 mm of
  paper wide is several cells at the finest size).
- §7.6: bridges, underpasses, stairs and multi-level sprint areas are
  not modelled; passable cliffs, fences and walls cost nothing to
  cross; a symbol without a recognised code is unmapped forest; a
  passage narrower than a cell between two barriers is closed.
- §7.7: sprint maps run under the rule of thumb (`default-1`): the one
  sprint calibrated settled nothing (§7.9.7). Forest maps' slope, open
  ground, slow and walk vegetation, roads, boulders and water are rule
  of thumb too.
- §7.9: a class with too little track is held at the rule of thumb
  during the fit, which leans on the classes sharing its legs; on a
  short sprint leg (under 80 m at 1:4000) a legal way round a long
  fence can pass the `wandered` bound and is left out though it is a
  route of the leg; two visits of one control closer in time than the
  clock offset's error can be cut at the wrong one; without punch times a control the track passes before it is
  due (a course crossing itself) is cut at the first pass after the
  control before it, which can be the wrong one; a mistake is not told
  from slow ground in one leg, only weighed down across many; tracks
  are put on a way only by nearness (§7.9.3): running in the forest
  10 m beside a path for 40 m reads as the path, a chord between two
  fixes still cuts corners, and on a sprint map (no snapping) a track
  a few metres off reads the lawn or the building beside the street;
  slope
  rests on the contour field only, not a ground model; the finder
  check does not say how far a runner's line was from the finder's
  routes, nor whether runners' choice between two routes follows the
  model's order; a route kept under an older model is not marked; the
  note does not say how much of one route is unmeasured terrain; the
  note's partly and fully measured texts have no test until a model is
  adopted; the thresholds of §0.29 are not settings of the command.
- §6: a climb is not recomputed when heights arrive later (a contour
  field derived, a DEM job done), on a Height data settings change or a
  `TERRAIN_VERSION` bump — until the course's next edit or its next
  opening in the editor. The printed and exported climb does not say
  that it rests on contours.
- §6: a climb computed before the journal carried `climbSource`
  (an entry from an older sender) is held as a typed one on the peer.
- §0.43: the contour interval is confirmed, but the fields are still
  derived at the assumed one: the 3D view's vertical scale, the height
  under the pick, the DEM anchor's level vote and its misalignment gate use
  the guess. A map whose true interval differs may be refused a ground
  model as `misaligned`, and a coarse-DEM anchored field is not read for
  climb while the confirmed interval differs from the assumed one
  (follow-ups F3). The Courses page says nothing when a course has no
  computed climb because the interval is unconfirmed; the printed and
  exported climb does not say it rests on contours. `clubMap.setContourInterval` is not
  forwarded from the cloud to a box: the box learns the value with its map
  refresh. A restored event backup, or an event whose club map version was
  deleted, uses its own file row's value (NULL asks again).
- §7: routes are not journaled, so a route drawn on a node that holds
  the event's lease does not come back with the journal; route writes
  have no concurrency token (the last write wins) and no undo; the
  profile graph does not mark which legs are read along a route; a
  control's hard delete takes its routes, a soft delete hides them.
- §4.1: the Class and Variant views state no climb and show no profile;
  a forked course's climb is the shown path's, not each variant's.
- §5: the map does not point back at the graph (hovering a leg on the map
  marks nothing on the profile); stretches of low confidence are not
  drawn apart; there is no table view of the profile and no keyboard
  reading of it; the phone has no profile.
- §4.4: a typed climb is cleared back to the computed one on the Courses
  page (§6), not in the editor.
- §2: the threshold was chosen on synthetic noise over the contour field;
  a comparison of `ground.lantmateriet-2m` against the contour field on
  real courses is not made (the ground field is in no test database).
- §2: a height step across a stretch without data counts as any other
  (the only case where a gap adds climb), and on the plain contour field
  a step between floating components counts too (§3); neither is
  removed, both lower the coverage or confidence share shown.
- §3: sprint maps — bridges, stairs and multi-level areas are in no
  height model; the number is shown as on any map.

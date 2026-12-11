# 2026: Every map gets a layout of its own

Slice K (`docs/research/vector-map-pipeline/11-layout-model.md`) replaces
the layout model of the course maps. A map used to be read through an
event template, its own overrides and its own objects (a **legacy** row);
it now has one layout of its own (`course_maps.layout`, a **flat** row),
and page furniture that several maps draw is a **shared page object**
(`page_objects`). The specification is `docs/course-layout.md` and
`docs/course-maps.md`.

Deploying a slice K release rewrites no layout: a legacy row keeps
reading through its template. Existing maps are carried over by a
command, `layout-flatten`, that an operator runs once per instance. This
document is what that operator reads. It is written with rows K16a (the
maps) and K16b (the club's old templates) and grows with the rows after
them: the release that stops reading the old columns (K18) and the drop
(K-drop) add their sections.

The same command also carries the club's old templates into the club's
new template library ("The club's old templates" below). That half is
safe from the release that carries it and does not wait for K7.

> **Run it right after the release that carries K7 is deployed, before
> maps are made or edited.** K7 came in halves (K7a, the web; K7b, the
> server) and the release carries both: Layout mode edits a flattened
> map, every map the server makes has its own layout, and no procedure
> writes or deletes an event's template any more, so no anchor is lost.
> On an image from **before** that release only `--dry-run` is safe for
> the maps: its Layout mode shows lifted furniture twice and refuses to
> save a flattened map, and its creators make maps on the old template,
> which draw lifted furniture twice in print too. (`--club` alone
> touches no map and may run on any image that has it.)
>
> Why "right after": a map made between the deploy and the run is a map
> with its own layout that has none of its template's logos, texts and
> sizes (a new map takes the common page and nothing else,
> `docs/course-layout.md` §6 "A new map's layout"). It prints, and the
> run does not touch it; but on its paper the run can then no longer
> lift the furniture for "every course": it lifts it for a list of the
> courses that had it, and the new course stays without until someone
> ticks it in *Drawn with*. The dry run says so (`shared set n:` names
> the courses, where it would have said "every course").

## What the flatten does

For every legacy map of an event that has a template
(`docs/course-layout.md` §6 "Carrying existing rows over"):

- The map's layout as it resolves today (the template's paper, frame,
  margin and block with the map's overrides on them, the print scale) is
  stored on the row. From then on the row is read from that alone.
- The template's page objects become **shared page objects** where every
  map then draws exactly what it drew: maps on one paper whose templates
  hold the same objects are one group, and the group's objects are stored
  once, drawn on the group's maps. Where that is not exact, the objects
  are **copied** into the map as its own. The dry run says which, and why.
- Overprint sizes a template stored: when every map of the event has the
  same, they become the event's (`events.overprint`); when the maps
  differ, each keeps its own. They also stay on the maps when a map the
  run leaves can still print (as itself, or for a class with a stored
  scale or template) without those sizes. A
  template's purple is never kept (it never printed).
- Show names of a setter map moves from the row's overrides to its props.

It writes `course_maps.layout`, `props` (Show names only) and `version`,
new `page_objects` rows and `events.overprint`. It never writes the old
columns (`template_id`, `overrides`, `objects`, `class_id`), a template,
a class or an old club template: those are what the previous image reads,
and what a rollback goes back to (below).

It leaves alone, and names:

- a map that already has its own layout (never written again, so a second
  run changes nothing);
- a map without a template ("no layout yet");
- a map whose stored values cannot be read: JSON that does not parse, or
  a template whose columns give a layout no map may store (a print scale
  above 1:100 000, a custom paper without both sizes). The line names the
  map and what it fails on. The run exits 1 while there is one. Repair
  the row or the template, or delete the map, and run again. A map left
  for its template's columns still prints, exactly as before the run.

**One print changes by design.** A class with a stored print override
(its own scale or template, from before class layouts were retired) that
prints its course's maps (it has no map of its own for the course it
runs, or none that can print) stops getting that override once its
course's map is flat: it prints its course's map. The dry run names every
such class.

**One order can change.** A map whose template objects are copied, and
which already draws shared page objects, had the template's objects
under the shared ones and has them above afterwards. This only arises
when someone shared an object between the deploy and the flatten, and
the dry run names such a map ("order changed"). Running the flatten right
after the deploy avoids it. Converting such a map and listing it is the
user's pick (2026-12-09), against leaving the map unconverted and
stopping its event.

## The club's old templates

The club's old template library (`club_map_templates`, what *Save to
club* wrote) is replaced by the club's page templates
(`club_page_templates`; `docs/course-layout.md` §9 "The library"). Until
the conversion an old template is shown in the new library through a
reading rule. The conversion makes it a real row there:

- Every old template that is not converted yet becomes a club template
  with the page it shows today: the paper, the page objects, the frame,
  the margin and the control description's spot. Its print scale, its
  overprint sizes and whether the description is shown are not part of a
  page template and are not carried. The new row remembers the old one
  (`legacy_id`) and who saved it.
- **Its name** is the old name. When the library already has a template
  of that name, the converted one is named `<name> (old)`, then
  `(old 2)` and so on; a name longer than 120 characters is cut. Nothing
  in the library is replaced or adopted: a copy someone made by hand
  with *Duplicate* stays as it is, and the old template is converted
  beside it under the `(old)` name. Delete the one that is not wanted.
- **Its images.** A club template may only draw the club's graphics. An
  image of a club graphic is kept. An image of an event's graphic gets a
  copy of that graphic in the club's graphics, one per picture: the same
  picture in two templates, or uploaded to two events, is copied once,
  and when the club already has the picture that graphic is used. An
  image whose graphic no longer exists is left out; it drew nothing.
  **This changes what an event sees:** an old template loaded into
  another event than the one its picture was uploaded to drew no picture
  there, and the converted template draws it in every event.
- An old template that cannot be read (its stored values do not parse)
  is left and named, with what it fails on. The run exits 1 while there
  is one. Such a template never showed in the new library and cannot be
  loaded there, and no screen lists it (the old library, which did, is
  gone since K17a). Leave it for the drop, or remove it by its number,
  which the run prints, with one call of `clubTemplate.remove
  { ref: { source: "legacy", id: "<number>" } }`. Every template the new library
  lists is converted, also one with more objects than the library takes
  from a user (500): it stays as usable as it was.

It writes new `club_page_templates` rows and the club copies in
`graphics`. It never writes `club_map_templates`, and nothing else
writes that table's templates either: the old library's own procedures
are gone (K17a). Each old template is one transaction; one that
fails is rolled back alone, named, and converted by the next run. A
second run converts nothing twice. Two runs at the same time convert no
template twice either: the later one names the template as failed.

After the conversion the new library shows each template once, as the
converted row; removing that row there removes the old row with it. The
old row itself stays in its table, read by nothing. No new old row can
appear (nothing saves to the old library any more), so one run converts
all there is. **It must have been run before the release that stops
reading old templates that were never converted**: from then on such a
row is not shown anywhere. **That release is a later one, K18's**, the
cleanup release that also stops reading the maps' old columns (the
project owner's pick of 2026-12-10, "Keep reading it until a later
cleanup"). The release that carries the flatten keeps the reading rule:
an old template that is not converted yet is still listed and still
loads there. So the conversion can be run with the flatten, as the
steps below do, or at any time before K18's release, and no template
is hidden by deploying this one (`docs/course-layout.md` Pending, "The
old club templates' reading rule").

## The steps

On Cloud Run the database is reached through jobs
(`docs/ops/deploy-gcp-cloud-run.md`); locally the same commands run with
`pnpm`.

**The order of the releases** (the project owner's pick of 2026-12-10
for the club's old templates; the maps' order is 11 §5's):

1. *This release*, which carries the new layout model and the flatten:
   deploy it and do the steps below, the club's conversion among them.
   It still reads a map that was not flattened and an old club template
   that was not converted.
2. *A later release, K18's*: it stops reading the maps' old columns and
   the club's old templates. Before it is deployed the preflight must
   show `legacy: 0` for every event and `to_convert: 0` under
   `club_old_templates` (step 7). Its own section is added to this
   document with that row.
3. *The drop* (K-drop), after that: the old tables and columns go.

1. **Deploy the release** that carries K7 (K7a and K7b) and the flatten. Its migrations
   only add tables and columns. Deploy the cloud before any venue box is
   updated or checked out again. Do steps 2 to 5 straight after, before
   courses are exported or maps are made (the note at the top).
2. **Preflight** (read-only):

   ```bash
   cd scripts/gcp && ./db-job.sh jobs/layout-flatten-preflight.js --tag <release>
   ```

   (`db-job.sh` reads the script relative to `scripts/gcp`, so the path
   is `jobs/…` whichever directory it is called from.)
   `k_migrations` must list four applied migrations and
   `unfinished_migrations` must be empty. `map_json_types`,
   `template_json_types` and `template_columns` list some of the rows the
   flatten will leave as unreadable (what SQL can see: JSON of the wrong
   top-level type, a template's scale or custom sizes out of range); the
   dry run names every one, with the reason. `active_leases` lists venue
   boxes that hold an event (step 7). The club's lines:
   `club_old_templates` (how many old templates there are, converted and
   still to convert), `club_name_taken` (some of the old templates that
   will get the `(old)` name: the dry run names every one),
   `club_payload_types` and `club_long_names` (some of the rows that
   will be left as unreadable, or have their name cut) and
   `club_images` (the images of the templates still to convert, by where
   their graphic lives; `event_graphics` is at most how many club
   graphics the run adds, `event_graphic_bytes_at_most` the size of
   those graphics together).
3. **Back up** the database (`docs/ops/backup-restore.md`).
4. **Dry run**, and read it (next section):

   ```bash
   cd scripts/gcp
   ./db-job.sh jobs/layout-flatten.js --tag <release>
   ./db-job.sh jobs/layout-flatten.js --tag <release> --env LAYOUT_FLATTEN_EVENT=<nameId>
   ./db-job.sh jobs/layout-flatten.js --tag <release> --env LAYOUT_FLATTEN_CLUB=yes
   ```

   The first is every live event and then the club's old templates; the
   second one event's maps only; the third the club's old templates
   only. An event and the club together are refused (exit 2), and so is
   `LAYOUT_FLATTEN_CLUB` with any value but `yes`: a mistyped value must
   not run the events.

   `db-job.sh` prints the first 200 lines of the job's log. An instance
   with many events prints more: read the rest in Cloud Logging (the job
   `<service>-db-layout-flatten`, that execution), or run one event at a
   time.

5. **Save one `maps.pdf` per event with maps** (the course editor's
   Export, or `GET /api/maps/<nameId>/maps.pdf`), to compare after.
6. **Run it**, right after the deploy and before maps are edited:

   ```bash
   cd scripts/gcp && ./db-job.sh jobs/layout-flatten.js --tag <release> --env LAYOUT_FLATTEN_WRITE=yes
   ```

   The Cloud Run job keeps the environment it was last deployed with, so
   after this step the job `<service>-db-layout-flatten` is defined as a
   writing run. Run the dry-run command of step 4 once more when done
   (it redeploys the job without `LAYOUT_FLATTEN_WRITE` and shows that
   nothing is left), or delete the job, so that nobody executes a write
   from the console by accident.

   Add `--env LAYOUT_FLATTEN_CLUB=yes` (or `LAYOUT_FLATTEN_EVENT`) to
   run that part only. On an image from before K7 the club's part is
   the only one to run for real:
   `--env LAYOUT_FLATTEN_CLUB=yes --env LAYOUT_FLATTEN_WRITE=yes`.

   Each event is one transaction. While it runs, the event's maps, its
   shared page objects and its overprint sizes are locked: an editor's
   save waits for it. An event that fails is rolled back
   whole and named, and the run goes on; the exit code is then 1. Run it
   again after fixing the cause: events already done have nothing left.
7. **Check.** Run the preflight again: `maps_by_form` shows `legacy: 0`
   for every event (but for maps named as unreadable or without a
   template). Print `maps.pdf` per event again and compare with step 5.
   A venue box that holds an event gets the new rows at its next refresh;
   a box on an image from before slice K must be checked out again on the
   new image (11 §5 risk 5). For the club: `club_old_templates` shows
   `to_convert: 0` (but for templates named as unreadable), and the
   library (the gallery, from K9; `clubTemplate.list` before) shows each
   template once.

Locally, and inside the image:

```bash
pnpm layout:flatten --dry-run
pnpm layout:flatten --event <nameId>
pnpm layout:flatten --club --dry-run
docker exec <api> node packages/api/dist/cli/layout-flatten.js --dry-run
```

With neither `--event` nor `--club` the run takes every live event that
has maps, then the club's old templates. `--event` is that event's maps
only; a removed event is flattened only when it is named. `--club` is
the club's old templates only. The two together are refused. The command
refuses to run on a venue box (`NODE_ROLE=venue`): a box's rows are the
cloud's mirror, and a box has no club library.

## Reading the dry run

One block per event, then a summary line:

```
event vinterserien "Vinterserien" (dry run)
  maps: 5 to convert, 1 with a layout of its own already
  shared set 1: A4-portrait, 3 objects, on every course, All controls; from maps 1, 2, 3, 5
  copied: map 4 "Blå A3", 1 object: the only map with these objects on its paper
  would write: 5 maps, 3 shared objects
layout-flatten dry run: 1 event, nothing written, 0 failed, 0 maps unreadable
```

| Line | Meaning | What to do |
|---|---|---|
| `maps:` | How many maps are converted, already have their own layout, have no template, or cannot be read | Unreadable maps: repair or delete, run again |
| `shared set n:` | One template's objects become shared page objects: the paper, how many, which maps draw them ("every course" also reaches courses added later), and the maps they came from | Nothing |
| `copied:` | A map keeps its template's objects as its own, with the reason | Nothing; the objects can be shared by hand later (*Drawn with*) |
| `order changed:` | A copied map already drew shared objects; its template's objects are now above them | Look at that map's page after the run |
| `left as it is:` | A map without a template, or one that cannot be read | A map without a template that "holds objects or overrides" is refused by the later guard: give it a layout or delete it |
| `overprint sizes:` | The sizes became the event's, or the maps differ and each keeps its own, or the converted maps agree but a map that is left can still print without those sizes (as itself, or for a class with a stored scale or template), or the event had sizes already | Mixed sizes: a map that keeps its own says so in Layout mode's Paper section. Held for a left map: repair or delete that map; the sizes stay on a map until *Use the event's sizes* in its Paper section drops them (K7c, one map at a time, final) |
| `purple:` | A template had a purple of its own, which is not kept | Nothing: it never printed |
| `class override stops applying:` | Classes that had their own print scale or template and print their course's maps (no map of their own for the course they run that can print) | Tell the organiser: the class prints its course's map. A course can have a second layout (Layout mode, *Add a second layout*, K7a) |
| `images:` | The graphics the pages draw. One that is another event's or missing draws nothing today either | Replace the image in Layout mode if it matters |
| `unused templates with objects` | Templates no map is laid out with. They go with the old tables | Save one to the club's library first if it is worth keeping |
| `still refused by the guard…` | What the release that stops reading the old columns will refuse to start on | Decide before that release (maps without a template that hold data, unreadable maps, class overrides, class maps) |

After the events and their summary line, one block for the club's old
templates and its own summary line (with `--club`, only these):

```
club templates (dry run)
  old templates: 3 to convert, 0 converted already, 1 unreadable
  renamed: old template 4 "Standard" becomes "Standard (old)": the library has a template of its name
  images of "Sprint": graphic 40 is an event's and is copied into the club's graphics; graphic 99 is missing, 1 image left out
  left as it is: old template 6 "Trasig" cannot be read (paper: Invalid option: …)
  would write: 3 club templates, 1 club graphic
layout-flatten club templates dry run: 3 to convert, nothing written, 0 failed, 1 old template unreadable
```

| Line | Meaning | What to do |
|---|---|---|
| `old templates:` | How many old templates are converted by this run, were converted before, or cannot be read | Nothing |
| `renamed:` | The converted template gets another name than the old one: the library has a template of its name (it gets `(old)`), or the name had spaces at its ends or was longer than 120 characters | After the run, rename or delete the one that is not wanted |
| `images of …:` | What happens to each image that is not a club graphic already: copied into the club's graphics, the club's same picture used, the same picture as another graphic (one copy), or missing and left out | Nothing; a missing image drew nothing before |
| `left as it is:` | An old template that cannot be read, with what it fails on | Leave it: it goes with the old table. Or remove it with `clubTemplate.remove` and its number (above) |
| `FAILED, nothing of it was kept:` | A template's transaction failed (the run only): its name was taken, it was removed or converted, or a graphic it draws was deleted, since the run began; it was converted, or its name taken, at the same moment (another run, or a save in the library); or the database refused | Run again |

Exit codes: 0, every event and every old template went through and
could be read; 1, an event or a template failed, or a map or an old
template is unreadable (a dry run too); 2, bad arguments.

## Rollback

Until the old columns are dropped (K-drop), rolling back is deploying the
previous image. Nothing the flatten writes is read by it, and nothing it
reads is written by the flatten: every map opens and prints as it did
before the run. Furniture that was lifted is still on its template, so
the old image draws it as before. Shared page objects, an event's
overprint sizes and edits made after the deploy are not seen by an image
from before the row that added them (11 §5 risk 2).

A map **made** after the deploy (K7b) has no old columns of its own: an
image from before slice K reads it through its anchor. That is the auto
template of the page it was made on for a course's first map, *All
controls* and a setter map; the template of part 1 for a new part and
of the source for a second layout; and the named template for a map
made through `courseMap.create { templateId }`. It then prints on that template's paper
and scale (a later paper or scale change of the map, or of the part 1
it was copied from, is in its layout only), with that template's
objects and sizes where it has any, a setter map with that template's
description cells (6 mm on a standard one) instead of 5 and without
*Show names*. The map is not lost and
prints right again on the new image.

Rolling the *data* back (making a flat row legacy again) is not a
command: restore the backup of step 3, or set `layout` to NULL on the
rows and delete the `page_objects` rows the run made, by hand, which
loses every edit made since.

The club's conversion writes nothing an older image reads: the old
library reads `club_map_templates`, which is as it was. An image from
before the club's page templates (K8a) does not know the converted rows;
one from K8a on shows them. To undo the conversion by hand, delete the
`club_page_templates` rows whose `legacy_id` is set (the old templates
are then listed through the reading rule again) and, if wanted, the club
graphics the run made (the run's log names the graphics they were copied
from; a club graphic another template draws must stay).

## For the release note of the release that carries the flatten

- The flatten is a manual step, run once right after the deploy (the
  steps above), before maps are made or edited.
- The club's old templates that were never converted are still listed
  and still load in this release. Convert them with the same command
  (the steps above) before the later release that stops reading them
  (K18's): from that release an old template that was not converted is
  shown nowhere.
- A new course's map and a new *All controls* map take the event's most
  common course layout (paper, scale, margin, frame, description block)
  and nothing else; a new setter map takes its margin and, where it is
  an A4 of the same orientation, its frame and block spot: logos and texts come from shared
  page objects or a loaded template, symbol sizes from the event. A map
  made between the deploy and the flatten therefore has neither its old
  template's furniture nor its sizes, and makes the flatten lift that
  paper's furniture for a list of courses instead of every course.
- A new *All controls* or setter map draws page furniture only where a
  shared page object ticks it; until now it took the busiest template's.
- A new part of a course copies part 1's layout.
- An event's templates can no longer be listed, created, changed,
  copied, deleted or put under courses through the API, and the club's
  old template library has no API left (K17a; no screen used either
  since the Layout mode change). A map's template cannot be changed or
  removed.
- For API clients: `courseMap.create` makes a map with its own layout.
  With a template it takes the template's page and sizes and none of
  its objects, and without one it takes the event's usual page; it no
  longer makes a map without a template. Removed (K17a), each answering
  as an unknown procedure (HTTP 404): `mapTemplate.list`, `create`,
  `update`, `duplicate`, `delete`, `applyToCourses`, `listClub`,
  `saveToClub`, `loadFromClub`, `deleteClub`, and
  `layout.setClassOverride`. Inputs that are refused (`BAD_REQUEST`,
  HTTP 400) and write nothing: `courseMap.update` with `templateId`,
  `overrides` or `objects` (it takes a name, a window centre and a
  place in the list); `courseMap.saveLayout` without a whole `layout`
  (the form that sent a scale, a description and objects alone);
  `courseMap.resolveSheet` with `templateSeq` (it reads a map, `{ seq }`).
  `layout.recalculateSheet` no longer answers `createdTemplate`. What
  replaces the old club library: `clubTemplate.list`,
  `layout.saveAsTemplate`, `layout.loadTemplate`, `clubTemplate.remove`.
  A venue box no longer forwards `mapTemplate.*` to the cloud: it
  answers the unknown procedure itself.
- A new setter map is made with its control list shown, also in an
  event whose course maps hide their description block.
- Adding a part to a course whose first part is a map from before the
  release (a map exchange added, then Export) makes that first part the
  map's own layout, with the two effects of a first edit: logos and
  texts of its old template are drawn over shared objects instead of
  under them, and a class's stored print override stops applying.
- *Recalculate* on an older *All controls* or setter map makes it the
  map's own layout; on one without a template it is refused.
- After a rollback to an image from before this release, a map made
  since the deploy prints on its anchor template's values (above).
- A class's stored print override stops applying (above); the dry run
  lists the classes.
- A venue box is checked out again after the flatten on an image from
  before slice K.
- The club's old templates are converted by the same command; a
  converted template now draws its pictures in every event, and one
  whose name the library had is named `(old)`.
- A tab open from before the release must be reloaded.
- Setter maps are the event's only (K11): `layout.setterMaps` and
  `layout.adoptToSetters` refuse a call that names `courseId`
  (`BAD_REQUEST`), so a tab or a script from before the release that
  generates setter maps for one course gets an error and writes nothing.
  A setter map made for one course before the release stays: listed
  (tagged *old setter map*), printed by `maps=` and `setter=1`,
  deletable, and refused by every write. It is no longer checked for
  controls added to its course, never blocks `setter=1`, and Field mode
  does not offer it. Generate, the warning and *Move to next setter*
  are in the Maps list; the panel's *Setter maps* section is gone. The
  production survey of 2026-12-08 found no setter map on the club's
  instance, so nothing there changes hands.
- A control's number can be moved on *All controls* and on a setter
  map (K12): the place is stored in the map's `props` (no migration, no
  new column), and the print job's version is 11. A tab or an offline
  print page from before the release refuses the newer job and must be
  reloaded. After a rollback to an image from before K12 a moved number
  prints where it is placed automatically, and *Move to next setter* or
  *Add to nearest setter map* on that image drops the stored places of
  the maps it rewrites.
- Controls can be sent to setter maps in one call (K19a,
  `layout.assignToSetters`; no migration, no new column, the print
  job's version stays 11). `layout.moveToSetter` now refuses a setter
  map whose stored group cannot be read (`PRECONDITION_FAILED`) where it
  wrote an empty group over it, and takes a control that two setter maps
  hold out of both.
- *Distribute controls* (K19b) in Layout mode's Maps list shows the
  *All controls* map with every control in its setter map's colour and
  sends the picked controls to a setter map in one step. It is a view
  on screen only: nothing is stored for it and nothing prints
  differently. A reader of an event with setter maps now sees the
  button under the *Setter maps* heading. Since K19c a Shift-drag
  lassoes controls, a setter map's row can highlight its controls, and
  a setter map that has a control outside its frame offers
  *Recalculate* on its row (asked by a second click; it sends the
  same `layout.recalculateSheet` as the Paper section's button).
- The Courses page has *Load template…* again (K15a), in the copy-in
  model: one `layout.loadTemplate` onto the maps of all courses, the
  write Layout mode's *Use on all courses* sends. No migration, no new
  procedure and no change to the print job. Unlike the bulk *Template*
  field of before K7a it never changes a map's paper (a map on another
  paper is left out and named) and it cannot be undone.
- `layout.loadTemplate` takes a third target, `{ courses: [ids] }`
  (K15b; 1 to 500 public ids of live root courses), which the Courses
  page sends for the ticked courses, and its answer has one more
  field, `narrowedShared`: the shared page objects a Replace took off
  the named courses and left on others (empty for the other targets).
  A client that sends the earlier targets needs no change. No
  migration and no change to the print job (version 11). A shared
  object that was for all courses and is narrowed is stored with a
  list of courses from then on, which an image from before this change
  reads as it reads any such list.
- The Demo Competition's fixture changed (K17c): its *Showcase* course
  comes with a map that holds its own layout (A4 portrait, 1:10 000) and
  one shared page object. A demo loaded from an earlier release keeps
  its *Showcase* map as it was, a map without a template ("no layout
  yet"), which the flatten leaves as it is and Layout mode offers
  *Create sheet* for. To get the laid-out map, load the demo again
  (`pnpm showcase:load` replaces the event). The fixture writes a shared
  page object, so it loads only into a database at this release's schema
  or later: the loader refuses an older one before it loads anything,
  and `scripts/demo.sh` with `OXYGEN_IMAGE` set to an older release
  needs that release's checkout too.

## Verified path

The flatten is exercised by
`packages/api/src/__tests__/integration/layout-flatten.test.ts` on events
with every legacy shape and the reasons for a copy that data can hold
(all but a map no scope can name and a full `z` range, which the unit
tests cover): the print job of
every map is equal before and after (but for the two cases above, which
are asserted as they are), the
old columns, templates and classes are byte-equal, a second run changes
nothing, a dry run writes nothing, an event that fails is rolled back
alone, and the CLI and the preflight are run as processes.
`packages/api/src/__tests__/layout-flatten-print.test.ts` carries the plan
out on 2 000 generated events and compares each map with the print's own
rules. The production
survey of 2026-12-08 (11 §5) found only the plain case on the club's
instance: eleven maps, two or three shared sets, no class override, no
class map, no setter map of one course, default sizes.

The club's conversion is exercised by
`packages/api/src/__tests__/integration/layout-flatten-club.test.ts`: old
templates with a free and a taken name, one duplicated by hand, images
of the club's graphic, of two events' graphics (the same picture twice)
and of a graphic that is gone, and a payload that does not read. The
library's list and a load of the template into a map of each event are
compared before and after, picture by picture, read from the tables and
not from the conversion's plan; the dry run writes nothing and plans
what the run does; the old table is byte-equal; a second run converts
nothing; a row whose name was taken, that was removed or converted, or
whose graphic (an event's or the club's) was deleted after the plan
fails alone, and a copy made for it is rolled back with it; a removal
under way is waited for; two runs at once convert no row twice; a
template of 501 objects is converted; the run works on a connection
whose search path lacks the schema; `--club --dry-run`, the plain dry
run and the preflight are run as processes. The command is never run
for real by the suite (the library is the database's, not an event's).

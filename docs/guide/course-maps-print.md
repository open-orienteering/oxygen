# Course maps and printing

Laying out course-map sheets and exporting print-ready PDFs. This page is the detail behind the [feature tour](../features.md).

## Course maps and export for printing

An event has no Maps or Map templates page of its own (links to those
pages redirect; the club's templates are listed under **Settings → Map
templates**, see [the course editor guide](course-editor.md)): the
**Courses** page shows, per course, the layout of its map
as text (paper, orientation and print scale, such as *A4 · Portrait ·
1:10000*; a second line when the course has a second layout on another
paper or scale), whether its maps
are ready to print, **Edit layout** and the course's PDF, and its export
menu prints all maps or the all-controls map. A map's layout is the map's
own and is changed in Layout mode.
**Load template…** in the Courses page's toolbar puts one of the club's
templates on the maps of all courses at once, or of the courses you have
ticked in the table, without opening a map. **Load onto** at the top of
the block says which: it starts on **Selected courses** when you have
ticked any, otherwise on **All courses**, and you can switch. It
opens a block above the table with the templates as cards: first the ones
for a paper your courses' maps are on, the rest behind one line you can
open. Click a card and the block tells you what loading it will do: how
many course maps get it (open the line for their names), which are left
out because they are on another paper, how many objects become shared by
all courses, and what **Replace** would remove. Nothing is saved until you
click **Add** or **Replace** and then click the same button once more to
confirm (a double-click does not count as both), because a load from this
page cannot be undone. Afterwards one line says what was done. The
template's objects become one shared set, so a later change to one of them
in Layout mode shows on all those maps. Onto ticked courses the set is
shared by those courses only, and **Replace** takes the shared objects that
were there off the ticked courses and leaves them on the others (the block
says how many; one that was for all courses is then for the other courses
only, so a course you add later does not get it). The ticks are taken off
after the load. A map's paper is never changed
from here, and All controls and the setter maps are not touched; to see a
template on a real page first, open a map with **Edit layout** and use
Load template there. The button is greyed out, with the reason when you
point at it, while no course has a map yet or when you may not edit
courses. Escape steps back: the confirm, then the card, then the block.
**Edit layout** opens the course editor's Layout mode (above): the sheet on
the map canvas exactly as it prints, with shared fill modes (none / solid /
white-out / white-out outside for ink saving / ISOM 709 out-of-bounds hatch
with a purple-locked 0.4 mm border), solid or dashed strokes and uploaded
SVG/PNG graphics from a per-event or club library (a picker with thumbnails and pixel sizes; uploads up to 16 MB, several files at once if wanted, a PNG larger than 4096 px is scaled down to it, transparency kept; in the PDF a graphic keeps its transparency, opacity, Multiply, rotation, flips and crop, a large photographic or painted picture is written into the PDF compressed (as a JPEG, its transparency kept exactly) unless the export asks for Original quality, while logos and flat-colour art stay lossless, and an image course object prints under the control circles and numbers so a frame graphic such as a lucka can sit around a control; in the course editor's Course mode the `I` tool places a picked graphic as an image object (30 mm on its longer side), a click inside an image selects it while a control inside it stays clickable, a selected image moves by its body and resizes by its corners with an aspect lock, and the inspector sets opacity, Multiply, rotation, flips, size and crop — also opacity, blend and rotation on map texts and opacity on white-outs; in Layout mode the `I` key opens the same picker as the first section of the panel, a picked graphic is placed at its own aspect, and the inspector gives page images, texts and rectangles the same style fields (opacity everywhere, Multiply except on white-outs, rotation on texts, rectangles and images, flips, size with the aspect lock and crop on images, size on rectangles), each change one undo step; on the page a selected text, rectangle or image shows its turned box with corner handles and a rotate knob above it (drag to turn, Shift for 15° steps; a text turns about its anchor), corners resize in the object's own frame with the opposite corner fixed (the aspect lock keeps an image's ratio, Shift inverts it), a double-click on an image enters crop mode where its edges crop it and the picture stays put, and lines and polygons turn by an angle, a quarter turn or flip from the inspector; in Course mode the same knob turns a selected image or map text (a text about its anchor), Shift inverts the aspect lock on an image's corners, a double-click on an image enters crop mode, and out-of-bounds areas and lines, white-outs, marked routes and filter regions turn by an angle, a quarter turn or flip from the inspector; any course object but the toner saver can be **attached to a control** from the inspector (the nearest control, or one you click), centred on it, or detached, and an attached object — a lucka around its control, say — moves with the control on screen and in print without being edited, shows only where its control is drawn, and stays put, detached, when its control is deleted (undo attaches it again); **Ctrl+D** duplicates the selected object 3 mm down-right, and **Ctrl+C** / **Ctrl+X** / **Ctrl+V** copy, cut and paste one object through the editor's own clipboard, which survives a reload and works across sheets, templates, events and tabs — a paste lands at the pointer (or the view's centre), and with controls selected one copy goes onto each, attached, in one undo step; course objects paste in Course mode and page objects in Layout mode, and a graphic the event and club do not have is refused with a message; an image marked **Cut out graphics below** (in the inspector in Course and Layout mode) cuts the images below it in the same layer by its box, so hatches placed over one whole-map overlay graphic (an advent calendar) show the map through their openings and can be moved freely, on screen and in print, while white-outs and the course's purple are never cut — a course hatch cuts along its own drawn outline (traced from the graphic's transparency), so a borderless hatch leaves no square corners; a filter region or a white-out marked **Keep clear of cut-outs** leaves those hatches alone and follows them when they move, so with the overlay on Multiply a whole-sheet region that shows only the tracks (cut away, inverted) puts tracks over the picture while each hatch shows the whole map, and a translucent white-out over the sheet fades them to a faint trace outside the hatches; **Fit to the map frame** on a selected image sets it to cover the map frame of the course's sheet exactly, turned with the north lines so it stands upright on the page — the quick way to lay a whole-sheet picture over the map; an image attached to a control can hide that control's circle and number; Ctrl- or Shift-click selects several course objects to move, duplicate, delete or restyle together, or to choose which courses and classes they all appear on (a box ticked for some of them shows a dash, and a click puts that course on all of them or, when ticked, takes it off all of them); an SVG stays sharp when cropped or zoomed in, since only the part shown is rendered, at print resolution in the PDF and at screen resolution (up to 4096 px) on the map, and an uploaded SVG whose bounds are much larger than its drawing is trimmed to the drawing; an SVG is refused when it contains a script, an embedded page or object, an event handler, an `@import`, or a link to anything outside the file (only `#id` references and embedded PNG, JPEG, GIF or WebP pictures are allowed), even when that text sits in a comment or in the file's metadata — export a plain SVG, or a PNG, from the drawing program instead; on screen the map renderer draws the same graphics, with the same opacity, Multiply and transforms, in the editor, the viewer and the kiosk, a grey outline standing in while a graphic loads, and in the editor also where one is missing); both preview and PDF are
rotated so meridian lines stand vertical on the page. Course overprint
follows the IOF specifications: circles, numbers and lines are the ISOM (or,
on a sprint map, ISSprOM) size for the print scale, so they enlarge with the
map (an ISOM map printed at 1:7500 gets 10 mm circles). An event can make
them larger or smaller for all its maps at once, in the **Map print** section
of the event's page (per cent of the IOF size; see the course editor guide,
"Overprint sizes are set once for the event").
Layout mode lists what would print outside the page. Layout objects are fixed to the page; anything that belongs to
the terrain (white-outs, out-of-bounds areas, marked routes, map text) is a course object, drawn in Course mode and
shown in Layout mode with the course. Objects that older versions anchored to the map on a sheet or template were
moved into course objects on upgrade, scoped to the sheet's course (a template's to every course). Export produces one map, a whole course, all
controls, or the complete event as vector PDF, printed straight from the
event's map document: print-ready CMYK, the course drawn with the map's own
symbols in IOF layer order, no conversion step. A map whose colours cannot
take the course layer is refused with the reason rather than printed wrong.
The PDF is put together in the browser whenever the device can — the
same file, byte for byte in content, as the server would make — so a
large export does not wait on the server; a phone with little memory,
or a very large export, is printed by the server.
See
[course-maps.md](../course-maps.md) and [course-print.md](../course-print.md).

**Print quality and club printers.** The top of Export ▾ and of the
Courses page's export menu sets the event's **print quality**: *Draft*
(small files, 300 dpi pictures), *High* (the default, 600 dpi) or
*Original* (pictures exactly as uploaded). It is saved for the event, so
every device and the venue box print at it; only someone who may edit
courses can change it. Below it, **Flatten transparency (recommended for
club printers)** prints each page where something transparent lies over a
large picture (an artwork on Multiply, say) as one picture of the whole
page, for printers that stall on transparency. The tick is for this page
only and starts off each time; the server makes those files (not the
device, and not with no network), and a flattened page is often larger,
not smaller.

**Print the maps with no network.** *Make maps available offline* (Export
▾, the Courses page's export menu, or the sync panel) stores every map
export of the event on the device — the print jobs, their logos, the fonts
and the map — and opening Layout mode refreshes them quietly. With no
network, Export ▾ and the Courses page's exports still make the PDF, from
the stored maps, and say when they were stored. The sync panel's *Maps on
this device* shows whether the map and the print jobs are stored and
whether the browser keeps the storage; opening an event stores its map in
the background, so a device that has opened the event shows it offline.

**Description sheets.** Export ▾ in the course editor and the Courses page's
export menu offer **Description sheets…**: pick the classes, how many copies
(the class's entries plus its vacancies, one full sheet, or a number) and the
cell size (5, 6 or 7 mm), and Oxygen prints each class's control descriptions —
the same block as on its map, header naming the class — tiled on A4 to cut
apart at the start, one class per page run. A class on a course with
variants (a butterfly or a loop) prints one block per variant, each on its
own page and labelled with the variant (*H21 AB*), with the copies counted
from the runners on that variant and the vacancies spread over the variants
with the fewest. No map upload is needed. See
[course-print.md](../course-print.md) §6.4.

**Setter maps and new controls.** If you add a control after the setter maps were made, the setter maps do not hold it: Layout mode's Maps list, under *Setter maps*, (and Field mode) warns that it is on no setter map, and *Export ▾ → Setter maps* refuses to print until it is. **Add to nearest setter map**, beside the warning in the Maps list, puts each such control on the nearest setter's map; the map windows stay as they were until you press *Recalculate*. To choose the setter yourself, press **Distribute controls** under the same heading: the control has a dashed grey ring on the *All controls* map, and *Move here* on a setter's row puts it there (see [the course editor](course-editor.md), "Setter maps").

**A graphic that hides a control.** A picture attached to a control with *hide the control's circle* or *number* replaces them on paper. If that picture cannot be loaded when printing (it was deleted, or belongs to another event), the print stops with a message naming the picture and the control instead of printing the control bare; restore the picture or untick the hide options. A missing logo only gives a warning in the log.

The Courses page also keeps its format **Export** dropdown. It writes the whole course set — controls with paper-millimetre positions, course sequences with leg lengths, and (for IOF) class assignments — as either an IOF 3.0 CourseData file or a native Purple Pen `.ppen`. Open the IOF file in Condes, Purple Pen or OCAD, or import either format into another Oxygen event; the round-trip through Oxygen's own importer is lossless for the punchable course model. Export derives legs from the current coordinates and OCAD CRS scale — along a leg's bends and through its crossing point, so the file's leg lengths are the ones Oxygen shows; edited courses also get a freshly-derived total, while untouched imports retain deliberate OCAD/IOF extra distance. A course with variations is written as its variants ("Long AC", …), each a course of the family named after the root, and a class on it is assigned to every variant; a crossing point is written as an IOF crossing point on its leg, a marked route as a taped route with its length, and a map exchange carries a marker Oxygen reads back (IOF 3.0 has no field for it). Purple Pen gets each variant as an ordinary course and the legs' bends. Importing an IOF file brings its crossing points, taped routes and course families back (the family's courses stay separate courses), and a Purple Pen file its legs' bends. For Eventor-linked events, sync can repair an untouched imported total from Eventor's published class-course length but never overwrites a course edited in Oxygen. See [system/iof-coursedata-export.md](../system/iof-coursedata-export.md), [system/ppen-import-export.md](../system/ppen-import-export.md), [bugfixes/ocad-course-scale-and-export-lengths.md](../bugfixes/ocad-course-scale-and-export-lengths.md), and [bugfixes/eventor-course-lengths.md](../bugfixes/eventor-course-lengths.md).

# Hide other controls left hidden controls clickable

**Reported:** 2026-12-05, course editor on a local stack: with *Hide other controls* on while editing course 2, a
control that is only in course 1 was "not completely hidden".

## What happened

*Hide other controls* (`H`, `editor-hide-others`) makes `MapPanel` mark every control off the selected course
`visible: false`. The UI layer's faded circles, the GL course layer's sites and the `editor-sites` mirror all skip
such a control, so it disappeared from the canvas. The editor's hit test did not: `MapViewer` built its list of
UI-drawn targets (`uiSites`, the faded off-course circles of the Course view) from every control off the course,
visible or not. So a click on the empty spot where a hidden control stood selected it (its ring, action bar and
inspector came back), and an armed placing tool hovering there showed the reuse ghost of the hidden control, with its
circle and number.

A second thing that also stays is not the editor's: when the event map is the same OCAD file the courses were
imported from, its own course symbols (circles, numbers, legs) are part of the map document and are drawn whatever the
editor hides. The editor's test fixture (`e2e/test.ocd`) is such a file.

## Fix

`uiSites` in `MapViewer.tsx` skips controls with `visible === false`, the same rule every drawing path uses, so a
hidden control is not a target either (`docs/course-editor.md` §5).

## Test

`e2e/course-editor.spec.ts` "H hides an other course's control completely": with `H` on, an off-course control is not
faded, not in `editor-sites`, and a click where it stood selects nothing; with `H` off it is selectable again. The
click assertion failed before the fix (the hidden control was selected).

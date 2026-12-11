# Bugfix: the line above the paper leaned with the map in Layout mode

## Symptoms

On a map whose meridians are not square to its paper (a meridian tilt, as
most real orienteering maps have by a few degrees), the line that names
the page in Layout mode ("A4 · Landscape · 1:7 500", above the paper's
top-left corner) leaned by that tilt, while the paper under it stood
level on the screen. Reported by the user on 2026-12-11.

Also found while fixing it, leaning by the same angle: the setter number
on its disc in the *Distribute controls* view, the leg-length label in
Course mode, and the label and the description beside an armed tool's
ghost (`editor-ghost-label`, `editor-ghost-description`).

## Cause

The viewer turns the map so that its meridians stand vertical
(`viewportRotationDeg`, `lib/map-viewport.ts`): the canvas by its view
matrix, and the SVG of the UI layer by a CSS `rotate` on the element
that holds it, so that the two agree. A sheet's window is turned the
other way by the same angle (`resolve-layout.ts`), which is why the
paper stands level on the screen.

`MapViewer.toolShapeNode` set a `text` shape straight into that turned
SVG with no turn of its own. Its anchor was projected like every other
point and was right; its baseline was the SVG's, so the text ran along
the map's horizontal and not the screen's. Shapes made of points (the
paper, the frame, a ring) cannot lean, and the punch-count badge already
undid the turn. The editor's text shapes and the setter number's disc
did not.

The anchor had a second fault that the lean hid. It was "the paper's
corner highest in the view", read in the viewer's paper millimetres, not
on the screen. With the paper level on the screen that is the top-left
corner for a tilt of one sign and the top-right corner for the other,
where the text would have started at the paper's right edge and run off
it.

## Fix

- `uiTextTurnDeg(at, towards, rotDeg)` (`lib/map-viewport.ts`): the turn
  of a UI-layer text about its anchor. Without `towards` it undoes the
  overlay's turn, so the text reads level on the screen; with it the
  text runs along the line from the anchor to that point.
- A `text` tool shape may carry `along` (paper mm). `toolShapeNode`
  turns the text by `uiTextTurnDeg`; `dxPx` / `dyPx` now shift along and
  across the text's own baseline. The disc's setter number is turned
  back the same way.
- The paper line (`sheetShapes`, `lib/editor/layout.ts`) is anchored at
  the page's own top-left corner and runs `along` towards its top-right
  one: it sits on the paper's top edge however the window is turned.
- The leg-length label and the ghost's label and description have no
  `along` and read level on the screen.

## Not changed

- The measure tool's distance pills (`MapViewer.tsx`, `mleg-*`) are set
  into the same turned SVG and still lean by the tilt. They are the
  viewer's own, not an editor shape, and are left as they were.
- The ghost's label is anchored on paper (0.75 radius up and right of
  the ring's centre) and now runs level on the screen. With the map's
  tilt alone the difference is under a pixel. With the view turned far
  round by hand (two-finger rotation on a touch screen) the anchor is no
  longer up and right of the ring on the screen, and the level text can
  cross the ring (`course-editor.md` §6.1).

## Tests

- `lib/__tests__/map-viewport.test.ts` "text of the UI layer": the turn
  without and with a line, and that an edge level on the screen carries
  level text for a tilt of either sign.
- `lib/editor/__tests__/layout.test.ts` "the paper line": the anchor is
  the page's corner (0, 0) and `along` its top-right corner for windows
  turned 0°, 25° and −25°.
- `e2e/course-editor-layout.spec.ts` "the paper line on a map with a
  meridian tilt of …": the test map has no tilt, so the two answers that
  carry one (`course.mapMetadata`, `courseMap.resolveSheet`) are given
  3°, and in a second run −3°, on their way to the page. The paper's top
  edge and the line are then measured on the screen (`getScreenCTM`) on
  a course's map and a setter map: the edge level, the line along it,
  starting at the paper's top-left corner and 6 px above it. The digits
  of a setter number in the *Distribute controls* view are level too.
  Seen failing before the fix at both tilts.
- Not covered in the browser: the leg-length label and the ghost's
  texts on a tilted map (the unit test of `uiTextTurnDeg` is their
  cover; they take the same path as the paper line without `along`).

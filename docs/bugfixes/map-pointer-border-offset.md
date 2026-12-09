# The map read the pointer one pixel off

**Added:** 2026-12-09 (slice K, K3)

## What happened

Every pointer position the map viewer turned into a map position was one pixel too far right and one pixel too far down: a click, a hover, a drag, the wheel's zoom anchor and the touch loupe. At the usual zooms that is a fraction of a millimetre on the page, so nobody saw it; a paste "at the pointer" in Layout mode landed about 0.6 mm off at a fitted A4.

## Why

The viewer's container has a 1 px border (it is drawn as a card in `MapPanel`). `getBoundingClientRect` gives the border box, while the canvas, the measured container size and every viewport calculation start inside the border. The viewer subtracted the border box's corner from the pointer, so its origin was one border width up and left of the canvas's.

It came out in K3: with Layout mode's rail and panel docked the canvas has another width, and the paste test of J12 (which had been inside its 0.5 mm tolerance by the luck of a rounding) failed by a constant 0.52 mm.

## Fix

`contentOrigin(el)` in `packages/web/src/lib/map-viewport.ts` adds the element's `clientLeft` and `clientTop` to the border box's corner, and the six places in `MapViewer.tsx` that read a pointer (the drag cursor, `screenToMapMm`, the wheel, the two touch loupe updates and the pinch gesture) use it. The two places that take the container's centre from the border box are right as they were: the border is the same on both sides.

## Tests

- `packages/web/src/lib/__tests__/map-viewport.test.ts` "contentOrigin": the border is added to the border box's corner; without a border it is the corner; the canvas's centre is the box's centre.
- `e2e/course-editor-layout.spec.ts` "J12: Ctrl+D duplicates a page object…": the pointer is now put on a whole pixel, so the 0.5 mm tolerance is under one pixel at that view and the test fails with the offset back.

# Bugfix: a map was never drawn, only black

**Date:** 2026-12-30 · **Issue:** [#376](https://github.com/open-orienteering/oxygen/issues/376)

## What happened

A club map imported without a complaint and its review page showed pictures
of it, but the map viewer stayed black for ever, with no message.

## Why

An area with holes is drawn by sorting its outlines into containers and holes
(`triangulateEvenOdd`, `packages/web/src/map-gl/prepare.ts`): an outline whose
first point lies in another one is inside it, and a hole looks outwards from
container to container until it finds one that is filled.

A file can hold an area whose outlines cross, for example a hole drawn past
the area's edge, or the same outline twice. Then each of the two can hold the
other's first point, each became the other's container, and the walk outwards
went round between them for ever. That runs in the drawing worker while it
loads the map, so the worker never answered, and one such area anywhere kept
the whole map from being drawn. The server's pictures use another renderer,
which has no such walk.

Two things made it look worse than it was:

- the canvas has no transparency, so it is black until its first frame;
- nothing on the page said that the map was still loading.

The reporter's file was not available (it is a club map), so this is the
fault found from the symptoms and reproduced with a synthetic map, not one
confirmed on that file. Size alone is an unlikely cause: synthetic documents with
almost four times as many objects drew when tried by hand. A drawing worker
stuck in some other way would now show as an endless "Loading map...".

## Fix

- A container is always the larger outline, in one strict order (bounding box,
  then area, then position in the object), so the walk always ends. What is drawn
  where two such outlines cross stays a best effort, as before
  (`docs/map-rendering.md` §5.2).
- The canvas is paper white from the start (`MapGlRenderer`'s constructor).
- A load that takes over a second shows "Loading map..." (`VectorMapLayer`).
- An error while the loaded map is handed to the graphics card fails the load,
  with the usual message and "Try again" (`MapGlEngine`); it used to leave the
  load unanswered.

## Tests

- `e2e/map-vector-layer.spec.ts`: a Mapper file with such an area, imported and
  drawn (it stayed `loading` before the fix); a worker that never answers shows
  the loading text on white.
- `packages/web/src/map-gl/__tests__/strip.test.ts`: crossing outlines and an
  outline given twice. `engine.test.ts`: an upload that throws.

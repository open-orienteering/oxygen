# A course's sheet on screen drew other courses' starts and finishes

**Added:** 2026-12-08 (slice K, K2)

## What happened

In Layout mode a course's map showed every start and finish of the event, not only the course's own. The printed page never had them: `resolveSheet` builds a course sheet from the course's sites alone.

## Why

`MapPanel`'s course filter keeps every start and finish visible (wire status 4 and 5) so that the map has anchor points while a course is picked. The editor's layer request (`courseLayerRequest`) took every visible control as a site and turned on `allControls` as soon as one of them was on no highlighted course, so the layer drew the other courses' starts and finishes as plain symbols. Nothing told the request that the view was a sheet and should draw what prints.

## Fix

The layout request now says what the sheet prints of the event's controls (`LayoutRequest.sites`, K2). For a sheet of a course it is `"course"`: the request keeps only the sites the course visits (and the crossing and map-issue points, which the layer draws only where the course's legs name them) and never sets `allControls`. The template view passes no `sites` and is unchanged. Course mode is unchanged too, Class view included: its tools are live there, and an armed `S` or `F` reuses another course's start or finish by hit-testing it, which needs it drawn.

The question whether to fix this in K2 or leave it as a known gap was put to the user on a decision card on 2026-12-08, with the fix recommended. It is built as recommended; the user's pick was still pending when this note was written (see the K2 rows of `docs/research/vector-map-pipeline/decisions/slice-k.md` for the outcome).

## Tests

- `packages/web/src/lib/__tests__/course-layer-request.test.ts` "a course's sheet draws that course only (K2)".
- `e2e/course-editor-layout.spec.ts` "K2: a setter or all-controls map draws what prints": on a course's sheet the drawn starts, finishes and controls are the print job's, and a second start made in the test is not drawn there (it is on *All controls*).

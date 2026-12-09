# A shared page object read while it was being shared: drawn twice, or not at all

## What happened

Found by the K5b spec review (2026-12-09) with a probe, before any
screen could share an object: a print job built at the moment a page
object was shared came out with the object twice on the map it was
shared from, once as the map's own and once as the shared row. In the
other direction (an unshare) the job had no object at all. The editor's
two reads, `courseMap.list` and `courseMap.resolveSheet`, did the same:
an object missing from the page for one read, or an "outside the page"
issue counted twice.

Nothing was stored wrongly. The next read was right.

## Why

`pageObject.share` and `pageObject.unshare` move an object between a
map's own objects (`course_maps`) and the shared rows (`page_objects`)
in one transaction, and a venue box's refresh mirrors both tables in
one transaction. The three readers took the sheets and the shared rows
in separate statements with no transaction around them (K5a's code,
`buildPrintJob` in `api/course-maps/routes.ts`, `list` and
`resolveSheet` in `api/routers/courseMap.ts`). A move that committed
between the two statements was read half done: the sheet from before
and the rows from after (twice), or the rows from before and the sheet
from after (not at all).

## Fix

The three readers read the sheets and everything a sheet draws
(controls, course objects, shared page objects) in one repeatable-read
snapshot: `inOneSnapshot` in `api/page-objects.ts`. A move that commits
meanwhile is seen whole or not yet. The pinned document and the
graphics' bytes are read outside it: they are content-addressed or
looked up by the ids the sheets name, and holding a snapshot over them
would hold a transaction over megabytes.

Readers hold no locks, so a writer never waits for a reader and the
readers never fail a serialisation check (they write nothing).

## Tests

- `packages/api/src/__tests__/integration/page-objects.test.ts` "a print
  job built while a share or an unshare commits draws the object once":
  a hooked client commits the write right after the job read the sheets.
- `packages/api/src/__tests__/integration/page-objects-read.test.ts`: the
  same for `courseMap.list` and `courseMap.resolveSheet`, with the write
  committed before and after the shared rows are read.

All of them failed on the code before the fix (twice, or not at all).

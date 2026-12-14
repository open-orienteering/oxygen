# A filter region's clip path written hundreds of times in a print PDF

**Added:** 2026-12-14 · **Area:** print PDFs (`packages/shared/src/print/operators.ts`) · **Slice:** M, row M1

## What happened

The Lusseloppet advent `maps.pdf` (2026-12-12) was 52.6 MB and the club
printer stopped at "receiving". Besides two large lossless backdrop
images (rows M2–M4), each advent sheet's content stream held about
1.2 million line operators, of which the map itself used about 10 000 to
28 000. The rest was one clip path, the whole-sheet filter region
(about 2 000 segments), written about 600 times per page: 17.0 of the
18.6 MB of page 1's raw stream. A printer's RIP intersects every one.

## Why

The sheet's filter region keeps clear of the door cut-outs (J21). Where
door outlines overlap they enclose pockets of the sheet, and the
subtraction returns each pocket as a region of its own. Objects near a
pocket were masked by {sheet, pocket}, the others by {sheet}, so within
one colour the masks alternated from object to object. The operators
closed the clip and wrote every region of the next mask at each change
(`if (m !== open)` in `passStreamOperators`), so the whole-sheet region
was written again at each change.

## Fix

`filterMaskLevels` plans nested clip levels: a region that two
consecutive masked runs share is written once in a `q` level of its own
and stays open while the masks change; only the levels the next mask
lacks are closed. Clips intersect, so the picture is the same. Streams in
which consecutive masks share nothing, including every golden scene,
write exactly what they wrote before. At most `MASK_NEST_LIMIT` (8)
clip levels are open at once, kept and new together. Spec: `map-rendering.md` §5.3 "Filter masks", §4.11
"Keeping clear of cut-outs"; `course-print.md` §4.3 item 2.

Tests: `print/__tests__/operators.test.ts` (shared region written once,
level order, graphics-state mirror, byte identity without shared
regions, `filterMaskLevels`, a size check),
`course/__tests__/keep-clear-masks.test.ts` (the cause reproduced),
`api/src/render/__tests__/pdf-golden.test.ts` (alternating masks within
the golden budget).

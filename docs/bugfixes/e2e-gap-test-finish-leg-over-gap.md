# `course-editor-tools.spec.ts`: "stored gaps … are what the layer draws" failed when the finish lay in line

## What happened

In the cloud run of K6b (2026-12-09) the E2E test "stored gaps and a
hidden number are what the layer draws" failed once: after a leg gap was
dragged from 35 % to 55 % of the leg between its two controls, the test
still found a drawn leg at 45 %. Repeated alone it failed 1 time in 8.
The gap was stored and drawn each time (the failure's screenshot shows
it).

## Why

The test makes a course of two controls picked at random
(`regularCodes`) and asked whether **any** drawn leg piece of the course
covers the point. The fixture's controls stand in rows, and the course's
finish is on one of them. When both picked controls were on the finish's
row with the finish behind the first, the leg from the second control to
the finish ran back along the same line, over the gap, and covered the
point the gap had opened.

Nothing in the editor was wrong; the test read the wrong leg.

## Fix

`covered` reads the pieces of the leg between the two controls only
(`legBetween`, the helper the other leg tests use). 16 of 16 repeats pass
after the change.

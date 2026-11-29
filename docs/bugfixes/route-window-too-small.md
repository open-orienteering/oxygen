# A short leg across a lake got the straight line as its route

**Reported** 2026-11-29 by Marcus on a test map: between the last control
and the finish the automatic "shortest legal route" was the drawn line,
straight across an uncrossable lake. After moving the finish, a good
route round the lake showed for a moment and then disappeared.

## What happened

A leg is searched in a window round it: its ends' box grown by half
the leg's length, at least 10 mm of paper (`legWindow`,
`packages/shared/src/route/leg.ts`). On that leg (250 m at 1:15 000,
the lake 117 m of it) the lake parted the two controls completely inside
the window. The way round its end, about 790 m, ran just outside. The
search found no way, so `shortestLegRoute` returned null and the server
stored the pair's automatic route without points. A row without points
reads as the drawn line (§7.3), and the editor names it the shortest
legal route. The editor's own search found no route either.

The route that showed for a moment was the old stored route with its
ends moved to the new finish (§7.5 keeps it until the new search lands).
When the search on the moved finish landed with no way, it was replaced
by the line.

## Fix

A search that finds no way is run again with the pad 3 and then 9 times
as wide (`ROUTE_WINDOW_GROWTH`), in `shortestLegRoute` and
`findLegRoutes`. A grown window keeps the cell size of the leg's own
window, and its pad stops at `ROUTE_MAX_CELLS` cells of that size. A
first version let the cells coarsen instead, and review found that
coarse cells let a path beside a thin channel open it, and let a
control be reached across a fence. A corridor leg's window does not grow,
because its routes stay inside the corridor. `AUTO_ROUTE_VERSION` is 2,
so every stored automatic route is searched once more, the empty ones
included.

Spec: `docs/course-elevation.md` §7.5, §7.6. Tests:
`packages/shared/src/route/__tests__/leg.test.ts` "a way round outside
the leg's window".

A pair with truly no legal way is no longer shown as a legal straight
line. Its automatic row is stored with `model` `none`, and the drawn
line's row in the editor reads *Drawn line (no legal route found)*.

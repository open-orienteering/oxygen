# Free-order description sheets printed a meaningless finish length

**Seen:** Lusseloppet 2026 (12 Dec). Both courses are free order (*Controls may be taken in any order*). Their description sheets printed `1335 m` (Vuxen) and `852 m` (Gul) on the finish row, a length nobody had typed and that matched no distance a runner would run.

**Why:** with no length typed in the course's description instructions, the finish row shows the measured distance from the last control to the finish (`buildDescriptionSheet`, `finishLengthM`, measured in `resolveMapLayout` and in the course editor's on-map sheet). On a free-order course there is no last control. The measurement ran from whichever control happened to be listed last, so the number meant nothing.

**Fix:** `buildDescriptionSheet` ignores the measured distance when the course's order mode is `free_order`. A finish length the setter typed (`finish.lengthM`, the inspector's *finish length*) still prints, because the setter chose it. Ordered courses are unchanged. One change covers every sheet: print, the map page's block and the editor's on-map sheet, since they all build their rows through the same function.

**Test:** `packages/shared/src/__tests__/description-rows.test.ts`, "free order prints no measured finish length (no last control), but keeps an explicit one".

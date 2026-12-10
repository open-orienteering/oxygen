# Bugfix: Layout mode crashed on the browser's saved answers of an older build

## Symptoms

After the web app was updated to a build with slice K (2026-12-10, a local
stack), pressing *Layout* in the course editor showed the error boundary:
`TypeError: Cannot read properties of undefined (reading 'map')`. It came
back at every try, after a hard reload, and after *Clear site data*. A
browser that had never opened the event did not crash.

## Cause

Three things together.

1. **The persisted query cache is not tied to a build.** The browser keeps
   the tRPC answers of an event in IndexedDB (`oxygen-query-cache:<event>`,
   `docs/system/offline-architecture.md` "Station resilience") and a page
   renders a saved answer before the fresh one arrives. `courseMap.resolveSheet`
   gained `sharedObjects` in slice K; an answer saved by a build from before
   it has none, and Layout mode calls `.map` on it.
2. **A page that throws on a saved answer never replaces it.** Layout mode
   threw on its first render, so the query's observer never mounted and the
   fresh answer was never fetched. The saved one stayed in the live cache.
3. **The live cache is written back.** The blob's age is the time of its
   last write, not of its answers, so a saved answer never ages out while
   the event is opened once a day (the crashing browser held sheets fetched
   four days earlier). An open tab also writes its cache back after the
   site data was cleared, as soon as any query changes (a refetch on window
   focus is enough), which is why clearing did not help.

## Fix

Answers of the course editor's maps, layouts and page objects are read only
by the build that saved them (`lib/offline/cache-scope.ts`).

- The live cache holds a marker query with the build that runs
  (`CACHE_BUILD_KEY`, set at start by `claimCacheBuild`; the build is the
  bundle's `__BUILD_VERSION__`). It is persisted with the answers, like the
  owner marker.
- A restore (`readableBy`, used by the persister's `restoreClient` at start
  and by `restoreBlobFor` on an event switch) of a blob whose marker is not
  this build's, or that has none, leaves out every query under
  `courseMap.`, `pageObject.`, `layout.` and `mapTemplate.`
  (`isSameBuildOnly`), and the other build's marker. Everything else is
  restored as before, and **paused offline mutations are always kept**.
- The next write of the cache carries this build's marker, so the left-out
  answers are gone from the blob too.

No station reads the left-out answers. What a station needs with its node
unreachable (runners, classes, courses, controls, the dashboard) is restored
across builds as before, so an update does not empty a station's cache.

## Not changed, and still possible

An answer outside those four namespaces whose shape changes between builds
can still be rendered once from an older build's blob. Dropping every saved
answer at a build change would close that, and would also leave a station
that reloads into a new build with its node unreachable without its saved
data. Which of the two is wanted is the project owner's decision and is not
made here.

## Tests

`packages/web/src/lib/__tests__/cache-scope.test.ts`, "answers only their own
build reads": which paths are named; the marker is written and never
collected; a same-build blob is handed over whole; a blob of another build
or without a marker loses those answers and keeps the rest, its mutations
and the stored blob itself; the persister's restore applies it; an event
switch does not bring them back and the next blob carries this build's
marker.

Seen in the reporting browser before the fix: the blob of the event held
`courseMap.resolveSheet` answers without `sharedObjects`, last fetched on
2026-12-06 and 2026-12-09, in a blob written seconds earlier.

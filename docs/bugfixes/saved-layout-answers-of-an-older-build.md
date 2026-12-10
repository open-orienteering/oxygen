# Bugfix: Layout mode crashed on the browser's saved answers of an older build

## Symptoms

After the web app was updated to a build with slice K (2026-12-10, a local
stack), pressing *Layout* in the course editor showed the error boundary:
`TypeError: Cannot read properties of undefined (reading 'map')`. It came
back at every try, after a hard reload, and after *Clear site data*. A
new browser profile on the same stack did not crash on any of the event's
maps.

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

- Every blob is stored with the build that wrote it: a field `build` of the
  stored object (`stampedWith`, in the persister's `persistClient`; the
  build is the bundle's `__BUILD_VERSION__`, the time it was built). It is
  a field of the blob and not a query inside it, because a build from
  before the field restores and saves again every query it finds, and so
  would carry a marker query into the blobs it writes itself; it makes a
  new blob object at every save, so it cannot carry a field.
- A restore (`readableBy`, used by the persister's `restoreClient` at start
  and by `restoreBlobFor` on an event switch) of a blob whose build is not
  this one, or that has none, leaves out every query under `courseMap.`,
  `pageObject.`, `layout.` and `mapTemplate.` (`isSameBuildOnly`;
  `mapTemplate.` has no procedure any more, older blobs still hold its
  answers). Everything else is restored as before, and **paused offline
  mutations are always kept**.
- The next write of the cache is stamped with this build, so the left-out
  answers are gone from the blob too.

No station reads the left-out answers. What a station needs with its node
unreachable (runners, classes, courses, controls, the dashboard) is restored
across builds as before, so an update does not empty a station's cache.

**What is lost offline at an update.** Two pages outside the stations read
`courseMap.list` from the saved answers, and have none after an update
until the server is reached once: Field mode's setter picker
(`pages/editor/modes/FieldMode.tsx`) offers no setter maps, and the Courses
page (`hooks/useCourseMapsOverview.tsx`) shows every course as without a
map, so a user without `courses.edit` cannot export from it. Nothing
throws. Dropping the list is the fix working: an older build's rows lack
fields these pages read.

## Not changed, and still possible

- An answer outside those four namespaces whose shape changes between
  builds is still restored from the older build's blob, and if the page
  throws on it, at every load (cause 2 is not changed). Dropping every
  saved answer at a build change would close that, and would also leave a
  station that reloads into a new build with its node unreachable without
  its saved data. Which of the two is wanted is the project owner's
  decision and is not made here.
- The build named is the web bundle's; the shape is the server's. A new
  web build that talks to an older server (a venue node on an older image)
  saves that server's older-shaped answer under its own name, and Layout
  mode cannot open against such a server in any case.
- A build from before this fix does the reverse unprotected: going back to
  it in the same browser, it restores this build's saved answers.

## Tests

- Unit, `packages/web/src/lib/__tests__/cache-scope.test.ts`, "answers
  only their own build reads": which paths are named; the build is a field
  of the stored blob and not a query in it; a same-build blob is handed
  over whole; a blob of another build or without the field loses those
  answers and keeps the rest, its mutations, its age and the stored blob
  itself; the persister stamps what it writes and filters what it
  restores; a build from before the field cannot carry this build's name
  into a blob it writes; an event switch reads through the same filter
  (`createBlobReader`) and writes this build's name.
- E2E, `e2e/course-editor-layout.spec.ts` "a sheet answer saved by an older
  build is not read…": the event's blob is rewritten as a build from before
  `sharedObjects` left it (`e2e/helpers/query-blob.ts`
  `savedByAnOlderBuild`), then Layout is opened from Course mode and by
  its link: no error boundary, and the blob is stamped and whole again.
  Seen failing with the filter taken out, with the reported error.

Seen in the reporting browser before the fix: the blob of the event held
`courseMap.resolveSheet` answers without `sharedObjects`, last fetched on
2026-12-06 and 2026-12-09, in a blob written seconds earlier.

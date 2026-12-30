import { router } from "../trpc.js";
import { eventRouter } from "./event.js";
import { runnerRouter } from "./runner.js";
import { listsRouter } from "./lists.js";
import { raceRouter } from "./race.js";
import { cardReadoutRouter } from "./cardReadout.js";
import { controlRouter } from "./control.js";
import { courseRouter } from "./course.js";
import { classRouter } from "./classRouter.js";
import { clubRouter } from "./clubRouter.js";
import { mapImportRouter } from "./mapImport.js";
import { mapStorageRouter } from "./mapStorage.js";
import { eventorRouter } from "./eventor.js";
import { drawRouter } from "./drawRouter.js";
import { testLabRouter } from "./testLab.js";
import { liveresultsRouter } from "./liveresults.js";
import { onlineInputRouter } from "./onlineInput.js";
import { externalRouter } from "./external.js";
import { tracksRouter } from "./tracks.js";
import { eventsRouter } from "./events.js";
import { leaseRouter } from "./lease.js";
import { registrationTrendsRouter } from "./registrationTrends.js";
import { usersRouter } from "./users.js";
import { permissionRouter } from "./permission.js";
import { clubMapRouter } from "./clubMap.js";
import { clubTemplateRouter } from "./clubTemplate.js";
import { controlSeriesRouter } from "./controlSeries.js";
import { classPresetRouter } from "./classPreset.js";
import { courseMapRouter } from "./courseMap.js";
import { courseObjectRouter } from "./courseObject.js";
import { pageObjectRouter } from "./pageObject.js";
import { legRouteRouter } from "./legRoute.js";
import { mapPatchRouter } from "./mapPatch.js";
import { mapTrackRouter } from "./mapTrack.js";
import { fieldMarkRouter } from "./fieldMark.js";
import { layoutRouter } from "./layout.js";
import { graphicsRouter } from "./graphics.js";
import { restorePointRouter } from "./restorePoint.js";
import { demSettingsRouter } from "./demSettings.js";
import { connectedAppsRouter } from "./connectedApps.js";

export const appRouter = router({
  // The active orienteering event. Kept under the `competition` namespace
  // for one release so existing web clients with cached bundles still work;
  // a follow-up renames to `event` once we know nothing pre-cutover is
  // still talking to us.
  competition: eventRouter,
  event: eventRouter,

  runner: runnerRouter,
  lists: listsRouter,
  race: raceRouter,
  cardReadout: cardReadoutRouter,
  control: controlRouter,
  course: courseRouter,
  class: classRouter,
  club: clubRouter,
  eventor: eventorRouter,
  draw: drawRouter,
  testLab: testLabRouter,
  liveresults: liveresultsRouter,
  onlineInput: onlineInputRouter,
  external: externalRouter,
  tracks: tracksRouter,
  events: eventsRouter,
  lease: leaseRouter,
  registrationTrends: registrationTrendsRouter,
  users: usersRouter,
  permission: permissionRouter,
  clubMap: clubMapRouter,
  clubTemplate: clubTemplateRouter,
  mapImport: mapImportRouter,
  mapStorage: mapStorageRouter,
  controlSeries: controlSeriesRouter,
  classPreset: classPresetRouter,
  courseMap: courseMapRouter,
  courseObject: courseObjectRouter,
  pageObject: pageObjectRouter,
  legRoute: legRouteRouter,
  mapPatch: mapPatchRouter,
  mapTrack: mapTrackRouter,
  fieldMark: fieldMarkRouter,
  layout: layoutRouter,
  graphics: graphicsRouter,
  restorePoint: restorePointRouter,
  demSettings: demSettingsRouter,
  connectedApps: connectedAppsRouter,
});

export type AppRouter = typeof appRouter;

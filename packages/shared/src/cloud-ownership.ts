/**
 * Cloud-owned tRPC mutations (docs/system/offline-architecture.md "Ownership
 * follows the journal").
 *
 * On a venue node these are forwarded to the cloud and executed there
 * (`packages/api/src/sync/venueForwarder.ts`); the venue never writes
 * them locally. The list lives in shared because the web sends these
 * mutations in a batch of their own (`packages/web/src/lib/trpc-links.ts`):
 * the forwarder forwards a batch only when every procedure in it is
 * cloud-owned, and refuses a batch that mixes them with local ones.
 * Everything not listed executes locally, so an ambiguous endpoint degrades
 * to "works offline" rather than "breaks at the venue".
 */

/** Mutation path prefixes that always belong to the cloud. */
export const CLOUD_OWNED_MUTATION_PREFIXES: readonly string[] = [
  "club.",
  "eventor.",
  "tracks.",
  "liveresults.",
  // The event's map patch (docs/map-patches.md §3.4; slice G answer 1).
  "mapPatch.",
  // Layout and print data (slice G answer 4, row G18; docs/map-storage.md
  // §7.2): the box prints from its checkout copy, edits go to the cloud.
  "courseMap.",
  "layout.",
  "graphics.",
  "courseObject.",
  // The page objects several maps share (`page_objects`, row K5b; docs/map-storage.md §7.2 "Writes during a
  // lease"): the table travels to the box, its writes go to the cloud. `share` and `unshare` write a sheet too.
  "pageObject.",
  // The club's page templates (`club_page_templates`, row K8a; docs/course-layout.md §9): a venue box has no
  // club library, so no write lands in its own table. The forward is refused by the cloud (a box may not
  // change the club's library). Not an event's rows: nothing on the box is refreshed after.
  // (`club.` above does not cover it: the prefix ends in the dot. `clubMap.` stays local.)
  "clubTemplate.",
  // Restore points (docs/system/restore-points.md): kept where the event is kept. The cloud refuses a restore
  // while the event is checked out.
  "restorePoint.",
  // The event's GPS tracks (docs/map-gps-tracks.md §1.3; row G24): not
  // journaled, not in the checkout snapshot.
  "mapTrack.",
  // Field marks, a control put out or collected (docs/course-editor.md §9 "Field tasks"; slice L, row L1): not
  // journaled, not in the checkout snapshot, so they can be made while the event is checked out to a box.
  "fieldMark.",
];

/** Exact cloud-owned mutation paths (event lifecycle is cloud admin, plus single event-row settings). */
export const CLOUD_OWNED_MUTATIONS: ReadonlySet<string> = new Set([
  "event.create",
  "event.delete",
  "event.purgeDeleted",
  "competition.create",
  "competition.delete",
  "competition.purgeDeleted",
  // Cloud-owned columns of the event row (review MC-08;
  // docs/system/offline-architecture.md "The event row during a lease").
  "event.updateType",
  "event.setTestEvent",
  "competition.updateType",
  "competition.setTestEvent",
  "course.setOverprintCuts",
  // The event's overprint sizes (K13, docs/course-layout.md §10).
  "course.setOverprint",
  // The event's export quality (M2b, docs/course-print.md §6.3).
  "course.setPrintQuality",
  // The map's contour interval lives on the map rows the cloud owns (docs/course-elevation.md §0.43).
  "course.setContourInterval",
]);

/** True when a tRPC procedure path is a cloud-owned mutation. */
export function isCloudOwnedMutation(path: string): boolean {
  if (CLOUD_OWNED_MUTATIONS.has(path)) return true;
  return CLOUD_OWNED_MUTATION_PREFIXES.some((p) => path.startsWith(p));
}

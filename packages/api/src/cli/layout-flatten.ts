/**
 * Give every existing map a layout of its own (slice K, K16a; docs/migrations/2026-layout-model.md;
 * docs/course-layout.md §6 "Carrying existing rows over"): a map that is still read through its template
 * (a legacy row) gets its resolved layout stored on the row, and a template's page objects become shared page
 * objects where every map then draws what it drew, else copies in the map. And (K16b; §9 "The library") each of
 * the club's old templates becomes a template of the club's library.
 *
 *   pnpm layout:flatten [--event <nameId> | --club] [--dry-run]
 *   docker exec <api> node packages/api/dist/cli/layout-flatten.js …   (inside the image)
 *
 * Reads DATABASE_URL (from .env in packages/api when present). One transaction per event and one per old club
 * template; one that fails is rolled back whole and the run goes on. With neither flag every live event that
 * has maps, then the club's old templates; `--event` is that event's maps only (it may name a removed one);
 * `--club` is the club's old templates only. Prints what happens to each and a summary; exits 1 if an event or
 * a template failed or a map or an old template could not be read, 2 on bad arguments. A second run finds
 * nothing left to do. Run it on the cloud: a venue box's rows are the cloud's mirror and are refreshed from
 * it, and a box has no club library.
 */

import "dotenv/config";
import { prisma } from "../db.js";
import { convertLegacyClubTemplates } from "../club-template-conversion.js";
import { runLayoutFlatten } from "../course-maps/flatten-run.js";
import { nodeRole } from "../sync/nodeIdentity.js";
import { flattenExitCode, formatClubConversion, formatClubSummary, formatFlattenEvent, formatFlattenSummary, parseFlattenArgs } from "./layout-flatten-args.js";

const parsed = parseFlattenArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.error);
  console.error("usage: layout-flatten [--event <nameId> | --club] [--dry-run]");
  process.exit(2);
}
const args = parsed.value;
if (nodeRole() === "venue") {
  console.error("layout-flatten runs on the cloud: a venue box mirrors the cloud's maps and gets them at its next refresh");
  process.exit(2);
}
const db = prisma();

let eventIds: bigint[] | null = null;
if (args.event) {
  const event = await db.event.findUnique({ where: { nameId: args.event }, select: { id: true } });
  if (!event) {
    console.error(`event ${args.event} not found`);
    process.exit(2);
  }
  eventIds = [event.id];
}

const run = args.club
  ? null
  : await runLayoutFlatten(db, {
      eventIds,
      dryRun: args.dryRun,
      onEvent: (report) => {
        for (const line of formatFlattenEvent(report)) console.log(line);
      },
    });
// The events' summary before the club's half: a real run of the events is on record whatever the club's half does.
if (run) console.log(formatFlattenSummary(run, args.dryRun));
const club = args.event ? null : await convertLegacyClubTemplates(db, { dryRun: args.dryRun });
if (club) {
  for (const line of formatClubConversion(club)) console.log(line);
  console.log(formatClubSummary(club));
}
await db.$disconnect();
process.exit(flattenExitCode(run, club));

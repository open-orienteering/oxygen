// Run `layout-flatten` (slice K, K16a and K16b; docs/migrations/2026-layout-model.md) from the image this job
// runs on. WRITES unless it is a dry run, and a dry run is the default:
//   ./db-job.sh jobs/layout-flatten.js --tag <release>                                   # dry run: every live event, then the club's old templates
//   ./db-job.sh jobs/layout-flatten.js --tag <release> --env LAYOUT_FLATTEN_EVENT=<nameId>  # dry run, one event's maps
//   ./db-job.sh jobs/layout-flatten.js --tag <release> --env LAYOUT_FLATTEN_CLUB=yes        # dry run, the club's old templates only
//   ./db-job.sh jobs/layout-flatten.js --tag <release> --env LAYOUT_FLATTEN_WRITE=yes       # the run (with either of the two above, that part only)
// A Cloud Run job keeps the environment of its last deploy: after the run, call the dry run once more (or delete
// the job) so that it is not left defined as a writing run.
// The CLI prints what happens to each event and to the club's old templates; its exit code is this job's (1: an
// event or a template failed, or a map or an old template could not be read; 2: bad arguments, such as an event
// and the club together). The image must be one that has the CLI (the release that carries K16a and K16b).
const { spawnSync } = require("node:child_process");
const args = [];
if (process.env.LAYOUT_FLATTEN_EVENT) args.push("--event", process.env.LAYOUT_FLATTEN_EVENT);
// "yes" or not set: any other value would have run the events too, for real with LAYOUT_FLATTEN_WRITE.
const club = process.env.LAYOUT_FLATTEN_CLUB;
if (club !== undefined && club !== "" && club !== "yes") {
  console.error('LAYOUT_FLATTEN_CLUB must be "yes" or not set; nothing was run');
  process.exit(2);
}
if (club === "yes") args.push("--club");
if (process.env.LAYOUT_FLATTEN_WRITE !== "yes") args.push("--dry-run");
console.log("layout-flatten " + args.join(" "));
const run = spawnSync(process.execPath, ["dist/cli/layout-flatten.js", ...args], { stdio: "inherit", env: process.env });
if (run.error) { console.error(run.error.message); process.exit(1); }
process.exit(run.status === null ? 1 : run.status);

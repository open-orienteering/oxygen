// Run `layout-flatten` (slice K, K16a; docs/migrations/2026-layout-model.md) from the image this job runs on.
// WRITES unless it is a dry run, and a dry run is the default:
//   ./db-job.sh jobs/layout-flatten.js --tag <release>                                   # dry run, every live event
//   ./db-job.sh jobs/layout-flatten.js --tag <release> --env LAYOUT_FLATTEN_EVENT=<nameId>  # dry run, one event
//   ./db-job.sh jobs/layout-flatten.js --tag <release> --env LAYOUT_FLATTEN_WRITE=yes       # the run
// A Cloud Run job keeps the environment of its last deploy: after the run, call the dry run once more (or delete
// the job) so that it is not left defined as a writing run.
// The CLI prints what happens to each event; its exit code is this job's (1: an event failed or a map could
// not be read; 2: bad arguments). The image must be one that has the CLI (the release that carries K16a).
const { spawnSync } = require("node:child_process");
const args = [];
if (process.env.LAYOUT_FLATTEN_EVENT) args.push("--event", process.env.LAYOUT_FLATTEN_EVENT);
if (process.env.LAYOUT_FLATTEN_WRITE !== "yes") args.push("--dry-run");
console.log("layout-flatten " + args.join(" "));
const run = spawnSync(process.execPath, ["dist/cli/layout-flatten.js", ...args], { stdio: "inherit", env: process.env });
if (run.error) { console.error(run.error.message); process.exit(1); }
process.exit(run.status === null ? 1 : run.status);

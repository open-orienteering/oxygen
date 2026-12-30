// v0.14.0 preflight survey (docs/releases/v0.14.0.md §2): read-only.
// Checks that production is on v0.13.2's schema, and reads what decides
// whether the heal migration 20261215120000 has anything to do: the delete
// rule of course_controls.control_id (c = CASCADE, nothing to do; r = RESTRICT,
// the key is rebuilt) and rows that would make the rebuild fail.
const { Client } = require(require.resolve("pg", { paths: [process.cwd()] }));
const u = new URL(process.env.DATABASE_URL);
u.searchParams.delete("schema");
const c = new Client({ connectionString: u.toString() });
let failed = false;
const q = async (label, sql) => {
  try { const r = await c.query(sql); console.log(label + " " + JSON.stringify(r.rows)); }
  catch (e) { failed = true; console.log(label + " ERR " + e.message); }
};
(async () => {
  await c.connect();
  await c.query("SET default_transaction_read_only = on");
  await q("server_version", "SHOW server_version");
  console.log("── must be 20261211120000_control_field_marks, and no unfinished migration");
  await q("last_migration", `SELECT migration_name FROM oxygen._prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1`);
  await q("unfinished_migrations", `SELECT migration_name FROM oxygen._prisma_migrations
    WHERE finished_at IS NULL AND rolled_back_at IS NULL`);
  console.log("── the key the heal migration looks at: c = nothing to do, r or no row = rebuilt");
  await q("course_controls_key", `SELECT conname, confdeltype, convalidated FROM pg_constraint
    WHERE conrelid = 'oxygen.course_controls'::regclass AND contype = 'f'`);
  console.log("── orphans must be 0, or the rebuild fails");
  await q("course_controls_orphans", `SELECT count(*)::int AS orphans FROM oxygen.course_controls cc
    WHERE cc.control_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM oxygen.controls k WHERE k.id = cc.control_id)`);
  console.log("── sizes of what is locked for a moment, and transactions open for more than a minute (must be none)");
  await q("rows", `SELECT (SELECT count(*)::int FROM oxygen.course_controls) AS course_controls,
    (SELECT count(*)::int FROM oxygen.controls) AS controls,
    (SELECT count(*)::int FROM oxygen.events) AS events,
    (SELECT count(*)::int FROM oxygen.users) AS users`);
  await q("long_transactions", `SELECT pid, state, (now() - xact_start)::text AS open_for FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid()
      AND xact_start < now() - interval '1 minute'`);
  console.log("── connections: the services may use 16 (docs/ops/deploy-gcp-cloud-run.md)");
  await q("max_connections", "SHOW max_connections");
  console.log("── information: upcoming events (do not deploy on the day of one)");
  await q("upcoming_events", `SELECT e.name, e.date::text, e.time_zone FROM oxygen.events e
    WHERE NOT e.removed AND e.date >= (now() AT TIME ZONE e.time_zone)::date ORDER BY e.date LIMIT 10`);
  await c.end();
  if (failed) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });

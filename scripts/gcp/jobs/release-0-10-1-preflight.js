// v0.10.1 preflight survey (docs/releases/v0.10.1.md §2): read-only.
// v0.10.1 has no migration; this checks that production is on v0.10.0's
// schema and lists the events whose courses the course release (PR #283)
// hides from instance admins who hold no explicit grant.
const { Client } = require(require.resolve("pg", { paths: [process.cwd()] }));
const u = new URL(process.env.DATABASE_URL);
u.searchParams.delete("schema");
const c = new Client({ connectionString: u.toString() });
const q = async (label, sql) => {
  try { const r = await c.query(sql); console.log(label + " " + JSON.stringify(r.rows)); }
  catch (e) { console.log(label + " ERR " + e.message); }
};
(async () => {
  await c.connect();
  await c.query("SET default_transaction_read_only = on");
  await q("server_version", "SHOW server_version");
  // Prisma keeps its table in the URL's schema (oxygen on the club's
  // instance; public when the URL names none).
  const t = await c.query(`SELECT table_schema FROM information_schema.tables
    WHERE table_name = '_prisma_migrations' ORDER BY table_schema = 'oxygen' DESC LIMIT 1`);
  const m = t.rows[0] ? `"${t.rows[0].table_schema}"._prisma_migrations` : "_prisma_migrations";
  console.log("── must be 20261127140000_map_contour_interval, and no unfinished migration");
  await q("last_migration", `SELECT migration_name FROM ${m}
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1`);
  await q("unfinished_migrations", `SELECT migration_name FROM ${m}
    WHERE finished_at IS NULL AND rolled_back_at IS NULL`);
  console.log("── information");
  await q("instance_admins", `SELECT count(*)::int AS n FROM oxygen.users WHERE is_admin AND active`);
  // Events whose courses are not released yet (today or later at the venue),
  // with their course count and the explicit grants that hold courses.view.
  await q("unreleased_events", `SELECT e.id::text, e.name, e.date::text, e.time_zone, e.is_test_event,
      (SELECT count(*)::int FROM oxygen.courses co WHERE co.event_id = e.id AND NOT co.removed) AS courses,
      (SELECT count(*)::int FROM oxygen.controls ct WHERE ct.event_id = e.id AND NOT ct.removed) AS controls,
      (SELECT count(*)::int FROM oxygen.event_permissions p JOIN oxygen.permission_groups g ON g.id = p.group_id
        WHERE p.event_id = e.id AND g.capabilities ? 'courses.view') AS course_grants
    FROM oxygen.events e
    WHERE NOT e.removed AND e.date >= (now() AT TIME ZONE e.time_zone)::date
    ORDER BY e.date, e.id`);
  await c.end();
})().catch((e) => { console.error(e); process.exit(1); });

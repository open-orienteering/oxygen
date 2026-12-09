// v0.11.0 preflight survey (docs/releases/v0.11.0.md §2): read-only.
// v0.11.0 has no migration; this checks that production is on v0.10.1's
// schema and shows what Settings → Height data has saved, which decides
// whether Mapterhorn (on by default from v0.11.0) turns on by itself.
// It prints which map_dem.* keys exist and the saved provider list only;
// never the account or the sealing key.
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
  const t = await c.query(`SELECT table_schema FROM information_schema.tables
    WHERE table_name = '_prisma_migrations' ORDER BY table_schema = 'oxygen' DESC LIMIT 1`);
  const m = t.rows[0] ? `"${t.rows[0].table_schema}"._prisma_migrations` : "_prisma_migrations";
  console.log("── must be 20261127140000_map_contour_interval, and no unfinished migration");
  await q("last_migration", `SELECT migration_name FROM ${m}
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1`);
  await q("unfinished_migrations", `SELECT migration_name FROM ${m}
    WHERE finished_at IS NULL AND rolled_back_at IS NULL`);
  console.log("── height data: saved keys (values hidden) and the saved provider list");
  await q("map_dem_keys", `SELECT key, value IS NOT NULL AS has_value FROM oxygen.settings
    WHERE key LIKE 'map_dem.%' ORDER BY key`);
  await q("map_dem_providers", `SELECT value FROM oxygen.settings WHERE key = 'map_dem.providers'`);
  console.log("── information: upcoming events (do not deploy on the day of one)");
  await q("upcoming_events", `SELECT e.name, e.date::text, e.time_zone FROM oxygen.events e
    WHERE NOT e.removed AND e.date >= (now() AT TIME ZONE e.time_zone)::date ORDER BY e.date LIMIT 10`);
  await c.end();
})().catch((e) => { console.error(e); process.exit(1); });

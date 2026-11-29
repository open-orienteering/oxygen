// v0.10.0 preflight survey (docs/releases/v0.10.0.md §1): read-only.
// "must be zero" has to be zero before ./deploy.sh v0.10.0, or the migration
// 20261126230000_liveresults_tavid_unique stops the migrate job.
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
  await q("server_version", "SHOW server_version");
  console.log("── must be zero");
  await q("liveresults_tavid_shared", `SELECT liveresults_tavid, string_agg(id::text || ' ' || name, '; ' ORDER BY id) AS events
    FROM oxygen.events WHERE liveresults_tavid IS NOT NULL GROUP BY 1 HAVING count(*) > 1`);
  console.log("── information");
  // Rows the data migration 20261126150100_fix_backup_punch_time_base rewrites.
  await q("backup_punches_to_rebase", `SELECT e.name_id, count(*)::int AS n FROM oxygen.punches p JOIN oxygen.events e ON e.id = p.event_id
    WHERE p.source = 'backup_memory' AND p.time <> 0 GROUP BY 1 ORDER BY 1`);
  await q("courses_with_climb", `SELECT count(*) FILTER (WHERE climb_m <> 0)::int AS typed_or_imported, count(*)::int AS courses
    FROM oxygen.courses WHERE NOT removed`);
  await c.end();
})().catch((e) => { console.error(e); process.exit(1); });

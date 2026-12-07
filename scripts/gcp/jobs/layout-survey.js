// Layout-model survey (the 2026-12 rethink of Layout mode, sheets and templates): read-only.
// Counts what the simpler layout model (one layout per map, templates as
// page furniture) would have to convert or drop: class print overrides,
// class sheets, setter maps of a single course, second sheets of a course,
// event templates that hold objects, and the paper and overprint settings
// in use. Only SELECTs; live events only unless a line says otherwise.
const { Client } = require(require.resolve("pg", { paths: [process.cwd()] }));
const u = new URL(process.env.DATABASE_URL);
u.searchParams.delete("schema");
const c = new Client({ connectionString: u.toString() });
const q = async (label, sql) => {
  try { const r = await c.query(sql); console.log(label + " " + JSON.stringify(r.rows)); }
  catch (e) { console.log(label + " ERR " + e.message); }
};
const LIVE = "JOIN oxygen.events e ON e.id = t.event_id AND NOT e.removed";
const LEN = (col) => `CASE WHEN jsonb_typeof(${col}) = 'array' THEN jsonb_array_length(${col}) ELSE 0 END`;
(async () => {
  await c.connect();
  console.log("── totals");
  await q("events", `SELECT count(*)::int AS live_events,
      (SELECT count(DISTINCT t.event_id)::int FROM oxygen.course_maps t ${LIVE}) AS with_sheets,
      (SELECT count(DISTINCT t.event_id)::int FROM oxygen.map_templates t ${LIVE}) AS with_templates
    FROM oxygen.events WHERE NOT removed`);
  await q("sheets_by_kind", `SELECT t.kind, (t.class_id IS NOT NULL) AS class_sheet, (t.course_id IS NOT NULL) AS has_course,
      (t.section_index > 0) AS part, count(*)::int AS n, count(DISTINCT t.event_id)::int AS events
    FROM oxygen.course_maps t ${LIVE} GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`);

  console.log("── class print overrides (dropped in the new model)");
  await q("class_overrides", `SELECT e.name_id, t.name AS class, t.print_scale, (t.sheet_template_id IS NOT NULL) AS own_template
    FROM oxygen.classes t ${LIVE} WHERE NOT t.removed AND (t.print_scale IS NOT NULL OR t.sheet_template_id IS NOT NULL) ORDER BY 1, 2`);
  await q("class_sheets", `SELECT e.name_id, count(*)::int AS sheets, count(DISTINCT t.class_id)::int AS classes
    FROM oxygen.course_maps t ${LIVE} WHERE t.class_id IS NOT NULL GROUP BY 1 ORDER BY 1`);

  console.log("── setter maps");
  await q("setter_scope", `SELECT e.name_id, (t.course_id IS NOT NULL) AS for_one_course, count(*)::int AS sheets,
      count(DISTINCT t.course_id)::int AS courses
    FROM oxygen.course_maps t ${LIVE} WHERE t.kind = 'setter' GROUP BY 1, 2 ORDER BY 1, 2`);
  await q("all_controls_per_event", `SELECT e.name_id, count(*)::int AS sheets
    FROM oxygen.course_maps t ${LIVE} WHERE t.kind = 'all_controls' GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`);

  console.log("── second layouts of a course (own sheets, same part)");
  await q("second_layouts", `SELECT e.name_id, co.name AS course, t.section_index AS part, count(*)::int AS sheets,
      json_agg(json_build_object('paper', mt.paper, 'orientation', mt.orientation, 'scale', mt.print_scale) ORDER BY t.sort_order, t.seq) AS layouts
    FROM oxygen.course_maps t ${LIVE}
    JOIN oxygen.courses co ON co.id = t.course_id AND NOT co.removed
    LEFT JOIN oxygen.map_templates mt ON mt.id = t.template_id
    WHERE t.kind = 'course' AND t.class_id IS NULL GROUP BY 1, 2, 3 HAVING count(*) > 1 ORDER BY 1, 2, 3`);
  await q("sheets_without_template", `SELECT t.kind, count(*)::int AS n FROM oxygen.course_maps t ${LIVE} WHERE t.template_id IS NULL GROUP BY 1`);

  console.log("── event templates");
  await q("templates", `SELECT count(*)::int AS templates, count(*) FILTER (WHERE t.is_extra)::int AS extra,
      count(*) FILTER (WHERE t.auto_key IS NULL)::int AS no_key,
      count(*) FILTER (WHERE ${LEN("t.objects")} > 0)::int AS with_objects,
      count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM oxygen.course_maps m WHERE m.template_id = t.id)
                         AND NOT EXISTS (SELECT 1 FROM oxygen.classes k WHERE k.sheet_template_id = t.id))::int AS unused
    FROM oxygen.map_templates t ${LIVE}`);
  await q("templates_with_objects", `SELECT e.name_id, t.name, t.paper, t.orientation, t.print_scale, t.is_extra,
      ${LEN("t.objects")} AS objects,
      (SELECT json_agg(DISTINCT x.obj->>'kind') FROM jsonb_array_elements(t.objects) x(obj)) AS kinds,
      (SELECT count(*)::int FROM oxygen.course_maps m WHERE m.template_id = t.id) AS sheets
    FROM oxygen.map_templates t ${LIVE} WHERE ${LEN("t.objects")} > 0 ORDER BY 1, 2`);
  await q("template_setting_keys", `SELECT k AS key, count(*)::int AS templates
    FROM oxygen.map_templates t ${LIVE}, jsonb_object_keys(CASE WHEN jsonb_typeof(t.settings) = 'object' THEN t.settings ELSE '{}'::jsonb END) k
    GROUP BY 1 ORDER BY 1`);
  await q("appearance_per_event", `SELECT e.name_id, count(DISTINCT t.settings->'appearance')::int AS distinct_appearances,
      json_agg(DISTINCT t.settings->'appearance') AS appearances
    FROM oxygen.map_templates t ${LIVE}
    WHERE EXISTS (SELECT 1 FROM oxygen.course_maps m WHERE m.template_id = t.id)
    GROUP BY 1 HAVING count(DISTINCT t.settings->'appearance') > 1 ORDER BY 1`);
  await q("appearance_values", `SELECT t.settings->'appearance' AS appearance, count(*)::int AS templates
    FROM oxygen.map_templates t ${LIVE} GROUP BY 1 ORDER BY 2 DESC LIMIT 20`);

  console.log("── sheets: own objects and overrides");
  await q("sheet_objects", `SELECT t.kind, count(*) FILTER (WHERE ${LEN("t.objects")} > 0)::int AS with_objects, count(*)::int AS sheets
    FROM oxygen.course_maps t ${LIVE} GROUP BY 1 ORDER BY 1`);
  await q("sheet_override_keys", `SELECT t.kind, k AS key, count(*)::int AS sheets
    FROM oxygen.course_maps t ${LIVE}, jsonb_object_keys(CASE WHEN jsonb_typeof(t.overrides) = 'object' THEN t.overrides ELSE '{}'::jsonb END) k
    GROUP BY 1, 2 ORDER BY 1, 2`);

  console.log("── paper mix per event (course sheets; matters for shared page objects)");
  await q("paper_mix", `SELECT e.name_id, json_agg(DISTINCT mt.paper || ' ' || mt.orientation) AS papers,
      json_agg(DISTINCT mt.print_scale) AS scales, count(*)::int AS sheets
    FROM oxygen.course_maps t ${LIVE} JOIN oxygen.map_templates mt ON mt.id = t.template_id
    WHERE t.kind = 'course' GROUP BY 1 ORDER BY 1`);

  console.log("── club library");
  await q("club_templates", `SELECT count(*)::int AS templates,
      count(*) FILTER (WHERE ${LEN("payload->'objects'")} > 0)::int AS with_objects FROM oxygen.club_map_templates`);
  await q("club_template_list", `SELECT name, payload->>'paper' AS paper, payload->>'orientation' AS orientation,
      payload->>'printScale' AS scale, ${LEN("payload->'objects'")} AS objects FROM oxygen.club_map_templates ORDER BY 1`);
  await c.end();
})().catch((err) => { console.error(err); process.exit(1); });

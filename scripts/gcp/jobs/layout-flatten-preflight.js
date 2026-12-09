// Preflight for the layout flatten (slice K, K16a and K16b; docs/migrations/2026-layout-model.md): read-only.
// What `layout-flatten` will meet on this database: that the slice K tables and columns are there, the maps by
// form, stored JSON of the wrong type (a map the flatten would leave as unreadable), what is frozen (class maps,
// setter maps of one course, class overrides), overprint sizes, shared page objects made already, where the
// graphics of the pages' images live, venue boxes that hold an event, the club's old templates (how many are
// converted, names the library has, payloads that are not objects, where their images' graphics live), and what
// the guard of the release that stops reading the old columns (K18) would refuse today. Run it before the
// flatten and again after it.
// Only SELECTs, in a read-only session; live events only unless a line says otherwise.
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
const ARR = (col) => `CASE WHEN jsonb_typeof(${col}) = 'array' THEN ${col} ELSE '[]'::jsonb END`;
const PAPER = `(CASE WHEN mt.paper = 'custom' THEN 'custom' || round(coalesce(mt.paper_width_mm, 0)) || 'x' || round(coalesce(mt.paper_height_mm, 0)) ELSE mt.paper END || '-' || mt.orientation)`;
const SIZES = `((mt.settings->'appearance') - 'purple')`;
const DEFAULT_SIZES = `'{"circleRadiusMm": 2.5, "lineWidthMm": 0.35, "numberHeightMm": 4}'::jsonb`;
// Every image object an event's pages hold, in any of the four places, with the graphic id it names.
const IMAGES = `(
    SELECT t.event_id, (o->>'graphicId') AS graphic FROM oxygen.map_templates t, jsonb_array_elements(${ARR("t.objects")}) o WHERE o->>'kind' = 'image'
    UNION ALL SELECT t.event_id, (o->>'graphicId') FROM oxygen.course_maps t, jsonb_array_elements(${ARR("t.objects")}) o WHERE o->>'kind' = 'image'
    UNION ALL SELECT t.event_id, (o->>'graphicId') FROM oxygen.course_maps t, jsonb_array_elements(${ARR("t.layout->'objects'")}) o WHERE t.layout IS NOT NULL AND o->>'kind' = 'image'
    UNION ALL SELECT t.event_id, (t.object->>'graphicId') FROM oxygen.page_objects t WHERE t.object->>'kind' = 'image'
  )`;
(async () => {
  await c.connect();
  await c.query("SET default_transaction_read_only = on");

  console.log("── the schema the flatten needs");
  await q("k_migrations", `SELECT migration_name, (finished_at IS NOT NULL) AS applied FROM oxygen._prisma_migrations
    WHERE migration_name ~ '(course_maps_layout|page_objects|events_overprint|club_page_templates)$' AND rolled_back_at IS NULL ORDER BY 1`);
  await q("unfinished_migrations", `SELECT migration_name FROM oxygen._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL ORDER BY 1`);

  console.log("── maps by form (flat = has its own layout; legacy = read through its template)");
  await q("maps_by_form", `SELECT e.name_id,
      count(*) FILTER (WHERE t.layout IS NOT NULL)::int AS flat,
      count(*) FILTER (WHERE t.layout IS NULL AND t.template_id IS NOT NULL)::int AS legacy,
      count(*) FILTER (WHERE t.layout IS NULL AND t.template_id IS NULL)::int AS without_template
    FROM oxygen.course_maps t ${LIVE} GROUP BY 1 ORDER BY 1`);
  await q("legacy_in_removed_events", `SELECT e.name_id, count(*)::int AS legacy
    FROM oxygen.course_maps t JOIN oxygen.events e ON e.id = t.event_id AND e.removed WHERE t.layout IS NULL GROUP BY 1 ORDER BY 1`);

  console.log("── stored values the flatten cannot read, as far as SQL sees them: JSON of the wrong type, template columns out of range (the dry run names every such map and why)");
  await q("map_json_types", `SELECT e.name_id, t.seq, t.name, jsonb_typeof(t.overrides) AS overrides, jsonb_typeof(t.objects) AS objects
    FROM oxygen.course_maps t ${LIVE} WHERE t.layout IS NULL AND (jsonb_typeof(t.overrides) <> 'object' OR jsonb_typeof(t.objects) <> 'array') ORDER BY 1, 2`);
  await q("template_json_types", `SELECT e.name_id, t.name, jsonb_typeof(t.settings) AS settings, jsonb_typeof(t.objects) AS objects
    FROM oxygen.map_templates t ${LIVE} WHERE jsonb_typeof(t.settings) <> 'object' OR jsonb_typeof(t.objects) <> 'array' ORDER BY 1, 2`);

  // A template in use whose columns give a layout no map may store: its maps are left and named too.
  await q("template_columns", `SELECT DISTINCT e.name_id, mt.name, mt.print_scale, mt.paper, mt.paper_width_mm, mt.paper_height_mm
    FROM oxygen.course_maps t ${LIVE} JOIN oxygen.map_templates mt ON mt.id = t.template_id
    WHERE t.layout IS NULL AND (mt.print_scale IS NULL OR mt.print_scale <= 0 OR mt.print_scale > 100000
      OR (mt.paper = 'custom' AND (mt.paper_width_mm IS NULL OR mt.paper_height_mm IS NULL))
      OR mt.paper_width_mm <= 0 OR mt.paper_width_mm > 2000 OR mt.paper_height_mm <= 0 OR mt.paper_height_mm > 2000) ORDER BY 1, 2`);

  console.log("── frozen forms: class maps, setter maps of one course, class overrides");
  await q("class_maps", `SELECT e.name_id, count(*)::int AS maps FROM oxygen.course_maps t ${LIVE} WHERE t.class_id IS NOT NULL GROUP BY 1 ORDER BY 1`);
  await q("setter_maps_of_one_course", `SELECT e.name_id, count(*)::int AS maps FROM oxygen.course_maps t ${LIVE} WHERE t.kind = 'setter' AND t.course_id IS NOT NULL GROUP BY 1 ORDER BY 1`);
  await q("class_overrides_without_map", `SELECT e.name_id, t.name AS class, t.print_scale, (t.sheet_template_id IS NOT NULL) AS own_template
    FROM oxygen.classes t ${LIVE} WHERE NOT t.removed AND (t.print_scale IS NOT NULL OR t.sheet_template_id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM oxygen.course_maps m WHERE m.class_id = t.id AND m.course_id = t.course_id AND (m.layout IS NOT NULL OR m.template_id IS NOT NULL)) ORDER BY 1, 2`);

  console.log("── overprint sizes");
  // Every event whose templates in use are not all at the default sizes: one value moves to the event, several stay on the maps.
  await q("sizes_by_event", `SELECT e.name_id, count(DISTINCT ${SIZES})::int AS distinct_sizes, json_agg(DISTINCT ${SIZES}) AS sizes
    FROM oxygen.course_maps t ${LIVE} JOIN oxygen.map_templates mt ON mt.id = t.template_id WHERE t.layout IS NULL
    GROUP BY 1 HAVING bool_or(${SIZES} IS DISTINCT FROM ${DEFAULT_SIZES}) ORDER BY 1`);
  await q("events_with_overprint", `SELECT name_id, overprint FROM oxygen.events WHERE NOT removed AND overprint <> '{}'::jsonb ORDER BY 1`);

  console.log("── shared page objects made already (the flatten places its own under them)");
  await q("page_objects", `SELECT e.name_id, t.paper, count(*)::int AS objects, min(t.z) AS min_z FROM oxygen.page_objects t ${LIVE} GROUP BY 1, 2 ORDER BY 1, 2`);

  console.log("── the lift: a course with maps on two templates of one paper gets copies");
  await q("same_paper_templates", `SELECT e.name_id, coalesce(co.name, t.kind) AS map, ${PAPER} AS paper, count(DISTINCT mt.id)::int AS templates,
      count(DISTINCT mt.objects)::int AS distinct_object_lists
    FROM oxygen.course_maps t ${LIVE} JOIN oxygen.map_templates mt ON mt.id = t.template_id
    LEFT JOIN oxygen.courses co ON co.id = t.course_id
    WHERE t.layout IS NULL AND t.class_id IS NULL GROUP BY e.name_id, co.id, co.name, t.kind, ${PAPER} HAVING count(DISTINCT mt.objects) > 1 ORDER BY 1, 2`);

  console.log("── images on the pages, by where their graphic lives (another event's or a missing one draws nothing)");
  await q("images", `SELECT e.name_id,
      count(*) FILTER (WHERE g.event_id = i.event_id)::int AS the_events,
      count(*) FILTER (WHERE g.id IS NOT NULL AND g.event_id IS NULL)::int AS the_clubs,
      count(*) FILTER (WHERE g.event_id IS NOT NULL AND g.event_id <> i.event_id)::int AS another_events,
      count(*) FILTER (WHERE g.id IS NULL)::int AS missing
    FROM ${IMAGES} i JOIN oxygen.events e ON e.id = i.event_id AND NOT e.removed
    LEFT JOIN oxygen.graphics g ON g.id = CASE WHEN i.graphic ~ '^[0-9]{1,18}$' THEN i.graphic::bigint END GROUP BY 1 ORDER BY 1`);

  console.log("── venue boxes that hold an event (refresh or check out again after the flatten)");
  await q("active_leases", `SELECT e.name_id, t.holder_node_id, t.acquired_at FROM oxygen.event_lease t ${LIVE} WHERE t.released_at IS NULL ORDER BY 1`);

  console.log("── the club's old templates (converted = a club template names it in legacy_id)");
  const TWIN = "EXISTS (SELECT 1 FROM oxygen.club_page_templates p WHERE p.legacy_id = t.id)";
  await q("club_old_templates", `SELECT count(*)::int AS old_templates, count(*) FILTER (WHERE ${TWIN})::int AS converted,
      count(*) FILTER (WHERE NOT ${TWIN})::int AS to_convert FROM oxygen.club_map_templates t`);
  // An old template the library already has a template named as: it is converted as "<name> (old)". As far as SQL sees it:
  // the run also counts a name it gave earlier, a name cut to 120 characters, and trims every kind of space.
  await q("club_name_taken", `SELECT t.id::text AS id, t.name FROM oxygen.club_map_templates t
    WHERE NOT ${TWIN} AND EXISTS (SELECT 1 FROM oxygen.club_page_templates p WHERE p.name = btrim(t.name)) ORDER BY t.id`);
  // As far as SQL sees it: a payload or its parts of the wrong JSON type, or a name the library cannot hold whole (the dry run names every unreadable one and why).
  await q("club_payload_types", `SELECT t.id::text AS id, t.name, jsonb_typeof(t.payload) AS payload, jsonb_typeof(t.payload->'settings') AS settings, jsonb_typeof(t.payload->'objects') AS objects
    FROM oxygen.club_map_templates t WHERE NOT ${TWIN} AND (jsonb_typeof(t.payload) <> 'object' OR jsonb_typeof(t.payload->'settings') IS DISTINCT FROM 'object' OR jsonb_typeof(t.payload->'objects') IS DISTINCT FROM 'array') ORDER BY t.id`);
  await q("club_long_names", `SELECT t.id::text AS id, char_length(btrim(t.name))::int AS length FROM oxygen.club_map_templates t WHERE NOT ${TWIN} AND char_length(btrim(t.name)) > 120 ORDER BY t.id`);
  // Images of the old templates still to convert: a club graphic is kept, an event's is copied into the club's (or stands for the club's same picture), a missing one is left out.
  await q("club_images", `WITH i AS (
      SELECT g.id, g.event_id, g.size_bytes
      FROM oxygen.club_map_templates t, jsonb_array_elements(${ARR("t.payload->'objects'")}) o
      LEFT JOIN oxygen.graphics g ON g.id = CASE WHEN (o->>'graphicId') ~ '^[0-9]{1,18}$' THEN (o->>'graphicId')::bigint END
      WHERE NOT ${TWIN} AND o->>'kind' = 'image')
    SELECT count(*) FILTER (WHERE id IS NOT NULL AND event_id IS NULL)::int AS the_clubs,
      count(*) FILTER (WHERE event_id IS NOT NULL)::int AS an_events,
      (SELECT count(*)::int FROM (SELECT DISTINCT id FROM i WHERE event_id IS NOT NULL) d) AS event_graphics,
      (SELECT coalesce(sum(size_bytes), 0)::bigint FROM (SELECT DISTINCT id, size_bytes FROM i WHERE event_id IS NOT NULL) d) AS event_graphic_bytes_at_most,
      count(*) FILTER (WHERE id IS NULL)::int AS missing
    FROM i`);

  console.log("── what the guard of the release that stops reading the old columns would refuse today");
  await q("blocked_for_k18_maps", `SELECT e.name_id,
      count(*) FILTER (WHERE t.layout IS NULL AND (t.template_id IS NOT NULL OR ${LEN("t.objects")} > 0 OR t.overrides <> '{}'::jsonb))::int AS legacy_maps,
      count(*) FILTER (WHERE t.class_id IS NOT NULL)::int AS class_maps
    FROM oxygen.course_maps t ${LIVE} GROUP BY 1
    HAVING count(*) FILTER (WHERE t.class_id IS NOT NULL OR (t.layout IS NULL AND (t.template_id IS NOT NULL OR ${LEN("t.objects")} > 0 OR t.overrides <> '{}'::jsonb))) > 0 ORDER BY 1`);
  await q("blocked_for_k18_class_overrides", `SELECT e.name_id, count(*)::int AS classes
    FROM oxygen.classes t ${LIVE} WHERE NOT t.removed AND (t.print_scale IS NOT NULL OR t.sheet_template_id IS NOT NULL) GROUP BY 1 ORDER BY 1`);
  await c.end();
})().catch((e) => { console.error(e); process.exit(1); });

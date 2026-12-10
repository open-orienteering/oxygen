/**
 * K7b, K17a (docs/course-layout.md §5, §6): the server makes no map that is read from a template, and the
 * event's template procedures are gone. A template is still
 * what an older map is read from and what `courseMap.create { templateId }` takes its page from, so an E2E that
 * needs one writes the row itself, straight in the E2E database, as `old-class-row.ts` does for a class's row.
 * The same for an older map (a legacy row: `layout` NULL, read as its template with its overrides and objects),
 * which only a row from before the change is.
 */
import { Client } from "pg";

const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  `postgresql://oxygen:oxygen@localhost:5433/${process.env.E2E_DB_NAME ?? "oxygen_e2e"}?schema=oxygen`;

/** The editor's event (`EDITOR_EVENT` of `helpers/editor.ts`, which imports this file). */
const EVENT = "itest";

async function withDb<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

export interface TemplateRow {
  name: string;
  paper?: "A3" | "A4" | "A5";
  orientation?: "portrait" | "landscape";
  printScale: number;
  /** `mapTemplateSettingsSchema`: margin, map frame, description block, symbol sizes. */
  settings: object;
  objects?: object[];
}

/** One of the event's templates, written as a row. No key (`auto_key` NULL): nothing picks it for a new map. */
export async function insertTemplate(t: TemplateRow, event = EVENT): Promise<{ seq: number }> {
  return withDb(async (client) => {
    const { rows } = await client.query<{ seq: number }>(
      `INSERT INTO oxygen.map_templates (event_id, name, paper, orientation, print_scale, settings, objects)
       SELECT e.id, $2, $3, $4, $5, $6::jsonb, $7::jsonb FROM oxygen.events e WHERE e.name_id = $1
       RETURNING seq`,
      [event, t.name, t.paper ?? "A4", t.orientation ?? "portrait", t.printScale, JSON.stringify(t.settings), JSON.stringify(t.objects ?? [])],
    );
    if (rows.length !== 1) throw new Error(`no event ${event}`);
    return { seq: rows[0].seq };
  });
}

export interface StoredTemplate {
  seq: number;
  /** The row's concurrency token, as text: it changes with every write of the row. */
  version: string;
  paper: string;
  orientation: string;
}

/**
 * The event's templates as stored, by seq. No procedure lists them (the event's template procedures went with
 * K17a), so a test that proves "the template was not written" reads the rows.
 */
export async function readTemplates(event = EVENT): Promise<StoredTemplate[]> {
  return withDb(async (client) => {
    const { rows } = await client.query<StoredTemplate>(
      `SELECT t.seq, t.version::text AS version, t.paper, t.orientation
         FROM oxygen.map_templates t JOIN oxygen.events e ON e.id = t.event_id
        WHERE e.name_id = $1 ORDER BY t.seq`,
      [event],
    );
    return rows;
  });
}

/** One of the event's templates as stored; fails when there is none with that seq. */
export async function readTemplate(seq: number, event = EVENT): Promise<StoredTemplate> {
  const row = (await readTemplates(event)).find((t) => t.seq === seq);
  if (!row) throw new Error(`no template ${seq} in ${event}`);
  return row;
}

/**
 * Best-effort removal of a template in a `finally`: never fails the test it closes (the next `reseed()` drops
 * the rows anyway). A map still on it keeps its own layout and loses its anchor (`ON DELETE SET NULL`), so
 * delete the maps first.
 */
export async function dropTemplate(seq: number, event = EVENT): Promise<void> {
  try {
    await withDb((client) =>
      client.query(`DELETE FROM oxygen.map_templates t USING oxygen.events e WHERE e.name_id = $1 AND t.event_id = e.id AND t.seq = $2`, [event, seq]),
    );
  } catch {
    /* best effort */
  }
}

export interface LegacySheetRow {
  kind?: "course" | "all_controls";
  /** The course's public id (its seq); a course's map needs one. */
  courseId?: number;
  /** The template's seq, or null for a row without one (it cannot print). */
  templateId: number | null;
  name?: string;
  overrides?: object;
  objects?: object[];
}

/** An older map: a row read from its template, with `layout` NULL, as every map made before K7b's release was. */
export async function insertLegacySheet(s: LegacySheetRow, event = EVENT): Promise<{ seq: number }> {
  const kind = s.kind ?? "course";
  return withDb(async (client) => {
    const { rows } = await client.query<{ seq: number }>(
      `INSERT INTO oxygen.course_maps (event_id, name, kind, course_id, template_id, overrides, objects)
       SELECT e.id,
              COALESCE($3, c.name, 'All controls'),
              $2,
              c.id,
              (SELECT t.id FROM oxygen.map_templates t WHERE t.event_id = e.id AND t.seq = $5),
              $6::jsonb,
              $7::jsonb
         FROM oxygen.events e
         LEFT JOIN oxygen.courses c ON c.event_id = e.id AND c.seq = $4
        WHERE e.name_id = $1
       RETURNING seq`,
      [event, kind, s.name ?? null, s.courseId ?? null, s.templateId, JSON.stringify(s.overrides ?? {}), JSON.stringify(s.objects ?? [])],
    );
    if (rows.length !== 1) throw new Error(`no event ${event}`);
    return { seq: rows[0].seq };
  });
}

/**
 * A map made a course's part `sectionIndex` (K9a's parts rule). Only `layout.autoSheets` makes a part's map, for
 * a course with map exchanges; a test that needs "the same layout of another part" writes the column itself.
 */
export async function setMapPart(seq: number, sectionIndex: number, event = EVENT): Promise<void> {
  await withDb(async (client) => {
    const res = await client.query(
      `UPDATE oxygen.course_maps m SET section_index = $3
         FROM oxygen.events e
        WHERE e.id = m.event_id AND e.name_id = $1 AND m.seq = $2`,
      [event, seq, sectionIndex],
    );
    if (res.rowCount !== 1) throw new Error(`no map ${seq} in ${event}`);
  });
}

/**
 * An old club template (`club_map_templates`), as the old library's save wrote it before the club's page
 * templates (K8a): the club's library lists it as an old row until it is converted (docs/course-layout.md §9).
 * The table is the club's, so a reseed does not clear it: remove what a test made with `dropOldClubTemplates`.
 */
export async function insertOldClubTemplate(name: string, payload: object): Promise<{ id: string }> {
  return withDb(async (client) => {
    const { rows } = await client.query<{ id: string }>(`INSERT INTO oxygen.club_map_templates (name, payload) VALUES ($1, $2::jsonb) RETURNING id::text AS id`, [name, JSON.stringify(payload)]);
    return { id: rows[0].id };
  });
}

/** Best-effort removal of the old club templates whose name starts with `prefix`. */
export async function dropOldClubTemplates(prefix: string): Promise<void> {
  try {
    await withDb((client) => client.query(`DELETE FROM oxygen.club_map_templates WHERE starts_with(name, $1)`, [prefix]));
  } catch {
    /* best effort */
  }
}

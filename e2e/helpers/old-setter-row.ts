/**
 * K11 (docs/course-layout.md §8 "Old setter maps of one course"): a setter map made for one course before
 * setter maps became the event's only. Nothing in the API makes one any more (`layout.setterMaps` takes no
 * course), so an E2E that needs one copies one of the event's setter maps under a course, straight in the E2E
 * database: the same page and group, `course_id` set, named as `setterMaps { courseId }` named them.
 */
import { Client } from "pg";

const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  `postgresql://oxygen:oxygen@localhost:5433/${process.env.E2E_DB_NAME ?? "oxygen_e2e"}?schema=oxygen`;

export interface OldSetterRowOptions {
  /** The stored name; default `<course> · Setter 1`. */
  name?: string;
  /** An older map (read from its template, `layout` NULL) instead of one with its own layout. */
  legacy?: boolean;
}

/**
 * A copy of the event's setter map `fromSheetSeq` as an old setter map of course `courseSeq`. Answers the new
 * row's seq; it goes with the next reseed, or with `courseMap.delete`.
 */
export async function insertOldSetterRow(nameId: string, fromSheetSeq: number, courseSeq: number, opts: OldSetterRowOptions = {}): Promise<{ seq: number; name: string }> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ seq: number; name: string }>(
      `INSERT INTO oxygen.course_maps (event_id, name, kind, course_id, template_id, layout, overrides, objects, props, sort_order)
       SELECT m.event_id,
              COALESCE($4, c.name || ' · Setter 1'),
              'setter',
              c.id,
              m.template_id,
              CASE WHEN $5 THEN NULL ELSE m.layout END,
              CASE WHEN $5 THEN '{"description":{"cellSizeMm":5}}'::jsonb ELSE m.overrides END,
              m.objects,
              m.props,
              (SELECT COALESCE(MAX(o.sort_order), -1) + 1 FROM oxygen.course_maps o WHERE o.course_id = c.id)
         FROM oxygen.course_maps m
         JOIN oxygen.events e ON e.id = m.event_id
         JOIN oxygen.courses c ON c.event_id = e.id AND c.seq = $3
        WHERE e.name_id = $1 AND m.seq = $2 AND m.kind = 'setter' AND m.course_id IS NULL
       RETURNING seq, name`,
      [nameId, fromSheetSeq, courseSeq, opts.name ?? null, opts.legacy === true],
    );
    if (rows.length !== 1) throw new Error(`no setter map ${fromSheetSeq} of the event or course ${courseSeq} in ${nameId}`);
    return rows[0];
  } finally {
    await client.end();
  }
}

/**
 * K14 (docs/course-layout.md §6 "Old class rows"): a class's own sheet from
 * before class layouts were retired. Nothing in the API makes one any more
 * (`layout.setClassOverride` refuses, `courseMap.create` takes no class), so
 * an E2E that needs one marks an existing course sheet as the class's,
 * straight in the E2E database: `class_id` set, nothing else touched.
 */
import { Client } from "pg";

const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  `postgresql://oxygen:oxygen@localhost:5433/${process.env.E2E_DB_NAME ?? "oxygen_e2e"}?schema=oxygen`;

/** Turn the event's sheet `sheetSeq` (a course's own sheet) into an old class row of class `classSeq`. */
export async function markOldClassRow(nameId: string, sheetSeq: number, classSeq: number): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rowCount } = await client.query(
      `UPDATE oxygen.course_maps m
          SET class_id = c.id
         FROM oxygen.events e, oxygen.classes c
        WHERE e.name_id = $1 AND m.event_id = e.id AND m.seq = $2 AND c.event_id = e.id AND c.seq = $3 AND m.kind = 'course'`,
      [nameId, sheetSeq, classSeq],
    );
    if (rowCount !== 1) throw new Error(`no course sheet ${sheetSeq} or class ${classSeq} in ${nameId}`);
  } finally {
    await client.end();
  }
}

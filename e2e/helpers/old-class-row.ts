/**
 * K14 (docs/course-layout.md §6 "Old class rows"): a class's own sheet from
 * before class layouts were retired. Nothing in the API makes one any more
 * (the procedure that set one is gone, `courseMap.create` takes no class), so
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

/**
 * Take the template from the event's sheet `sheetSeq`, as deleting its template did (`ON DELETE SET NULL`):
 * an old class row is read-only at the API, so the E2E clears the column itself.
 */
export async function clearSheetTemplate(nameId: string, sheetSeq: number): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rowCount } = await client.query(
      `UPDATE oxygen.course_maps m
          SET template_id = NULL
         FROM oxygen.events e
        WHERE e.name_id = $1 AND m.event_id = e.id AND m.seq = $2`,
      [nameId, sheetSeq],
    );
    if (rowCount !== 1) throw new Error(`no sheet ${sheetSeq} in ${nameId}`);
  } finally {
    await client.end();
  }
}

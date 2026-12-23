/**
 * The sheet "Fit to the map frame" (J23) and the Maps list go by (docs/course-editor.md §7, docs/course-layout.md §2).
 * The fit itself is shared with the server: `course.fitPatch` (`packages/shared/src/course/frame-fit.ts`).
 */

/** A sheet row as `courseMap.list` gives it, the fields the default needs. */
export interface SheetRow {
  seq: number;
  kind: string;
  courseId: number | null;
  class: { seq: number } | null;
  templateId: number | null;
  sortOrder: number;
}

/**
 * The sheet a view prints on (docs/course-layout.md §2): the Maps list's primary sheet of a course (K1) and J23's
 * fit: view All → the all-controls sheet; otherwise the course's first own sheet by `sortOrder`, `seq` (never an
 * old class row, K14). Only sheets with a template; null when there is none.
 */
export function defaultSheetFor(rows: readonly SheetRow[], a: { view: string; courseId: number | null }): number | null {
  if (a.view === "all") return rows.find((r) => r.kind === "all_controls" && r.templateId !== null)?.seq ?? null;
  if (a.courseId === null) return null;
  const byOrder = (x: SheetRow, y: SheetRow) => x.sortOrder - y.sortOrder || x.seq - y.seq;
  return rows.filter((r) => r.kind === "course" && r.courseId === a.courseId && r.class === null && r.templateId !== null).sort(byOrder)[0]?.seq ?? null;
}

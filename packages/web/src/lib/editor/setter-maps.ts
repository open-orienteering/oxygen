/**
 * Setter maps in the editor (docs/course-layout.md §8, docs/course-editor.md
 * §9; research 08 §4.6, §5.5): the event's setter sheets in setter order
 * (setter maps are the event's only, K11: an old setter map of one course
 * is not one of them), the *next* setter of *Move to next setter*
 * (wrapping), and the Field-mode list of a setter's controls.
 */

import type { FieldRowInput } from "./field";

type Pt = { x: number; y: number };

/** A `courseMap.list` row as these helpers read it. */
export interface SetterSheetRow {
  seq: number;
  name: string;
  kind: string;
  /** Null for the event's setter maps; a course (its seq) on an old setter map of one course (K11). */
  courseId: number | null;
  sortOrder: number;
  setter: { index: number; controls: number[]; /** Controls of the event in no setter map (CRS-002); always empty on an old setter map of one course. */ unassigned: number[] } | null;
}

/**
 * The event's setter sheets, by setter number (then seq): what *Generate* replaces, *Move to next setter* cycles
 * through and Field mode's picker offers.
 */
export function setterSheetsOf<T extends SetterSheetRow>(rows: readonly T[]): T[] {
  return rows
    .filter((r) => r.kind === "setter" && r.setter !== null && r.courseId === null)
    .sort((a, b) => a.setter!.index - b.setter!.index || a.seq - b.seq);
}

/** What the Maps list's *Setter maps* group offers above its entries (docs/course-layout.md §8 "In the Maps list"). */
export interface SetterTools {
  /** The event's setter maps now: *Generate* with none, *Regenerate* (after a confirm) with some. */
  count: number;
  /** The number field and *Generate* / *Regenerate*: for who may edit courses. */
  generate: boolean;
  /** Controls of the event in no setter map (CRS-002), by public id: the warning, shown to a reader too. */
  unassigned: number[];
  /** *Add to nearest setter map* under the warning. */
  adopt: boolean;
}

/**
 * The tools of the *Setter maps* group (K11): null for none. Nothing is offered before `courseMap.list` has
 * answered (`rows` undefined, also after a failed read: *Regenerate* would then go out as *Generate*, without
 * its question). A reader gets the warning without its button, and nothing while no control is missing.
 */
export function setterToolsOf(rows: readonly SetterSheetRow[] | undefined, canEdit: boolean): SetterTools | null {
  if (rows === undefined) return null;
  const sheets = setterSheetsOf(rows);
  const unassigned = sheets[0]?.setter?.unassigned ?? [];
  if (!canEdit && unassigned.length === 0) return null;
  return { count: sheets.length, generate: canEdit, unassigned, adopt: canEdit && unassigned.length > 0 };
}

/** Whether the Maps list shows its *Setter maps* group: with a setter map in it, or with tools to show above them. */
export function setterGroupListed(entries: number, tools: SetterTools | null): boolean {
  return entries > 0 || tools !== null;
}

/** *Move to next setter*: the sheet after `currentSeq` among `sheets` (setter order), the last one's next is the first; null with fewer than two. */
export function nextSetterSheet<T extends { seq: number }>(sheets: readonly T[], currentSeq: number): T | null {
  if (sheets.length < 2) return null;
  const at = sheets.findIndex((s) => s.seq === currentSeq);
  return at < 0 ? null : sheets[(at + 1) % sheets.length];
}

/** What the Field list reads of a control (`control.list` / `course.controlCoordinates`, by public id). */
export interface FieldControlInfo {
  code: string;
  kind: string;
  pt: Pt | null;
}

/**
 * A setter's controls as Field-mode rows (course-editor.md §9): in the
 * sheet's code order; start and finish as such, every other kind (a
 * control, an exchange, a crossing or map-issue point) a control row the
 * setter checks off. A control the editor no longer knows is left out.
 */
export function setterRowInputs(controls: readonly number[], info: ReadonlyMap<number, FieldControlInfo>): FieldRowInput[] {
  return controls.flatMap((id) => {
    const c = info.get(id);
    if (!c) return [];
    const kind: FieldRowInput["kind"] = c.kind === "start" || c.kind === "finish" ? c.kind : "control";
    return [{ id, code: c.code, kind, pt: c.pt }];
  });
}

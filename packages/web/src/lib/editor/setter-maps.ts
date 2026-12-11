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
  /** The list's validation of the row (absent in a caller that does not read it): one `control_outside_frame` issue per control of the map outside its frame. */
  validation?: { issues: ReadonlyArray<{ code: string }> };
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
  /** *Distribute controls* (K19b): for a reader only with a setter map to look at; an editor always has the button (disabled, with why, without one). */
  distribute: boolean;
}

/**
 * The tools of the *Setter maps* group (K11): null for none. Nothing is offered before `courseMap.list` has
 * answered (`rows` undefined, also after a failed read: *Regenerate* would then go out as *Generate*, without
 * its question). A reader gets the warning without its button and, with a setter map in the event, *Distribute
 * controls* to look at the groups (K19b); nothing while the event has no setter map and no control is missing.
 */
export function setterToolsOf(rows: readonly SetterSheetRow[] | undefined, canEdit: boolean): SetterTools | null {
  if (rows === undefined) return null;
  const sheets = setterSheetsOf(rows);
  const unassigned = sheets[0]?.setter?.unassigned ?? [];
  if (!canEdit && unassigned.length === 0 && sheets.length === 0) return null;
  return { count: sheets.length, generate: canEdit, unassigned, adopt: canEdit && unassigned.length > 0, distribute: canEdit || sheets.length > 0 };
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

// ─── Distributing controls between setter maps (K19b; docs/course-layout.md §8 "Distributing controls") ───

/**
 * The setter maps' colours in the distribute view, by setter number (the ninth takes the first's again). None is
 * the overprint purple, the grey of a control in no setter map, or the black of the selection mark.
 */
export const SETTER_COLOURS = ["#2563eb", "#ea580c", "#16a34a", "#dc2626", "#0891b2", "#854d0e", "#65a30d", "#db2777"] as const;
/** A control in no setter map: a dashed grey ring. */
export const UNASSIGNED_COLOUR = "#64748b";

export const setterColour = (index: number): string => SETTER_COLOURS[(Math.max(1, Math.round(index)) - 1) % SETTER_COLOURS.length];

/** One of the event's setter maps as the distribute view shows it. */
export interface SetterViewSheet {
  seq: number;
  /** The setter's number. */
  index: number;
  name: string;
  colour: string;
  /** Its group, public control ids as listed. */
  controls: number[];
  /** How many of its controls are outside its frame, as the list's validation reports it (K19c): the row then offers *Recalculate*. */
  outside: number;
}

export interface SetterView {
  /** The event's setter maps in setter order. */
  sheets: SetterViewSheet[];
  /** The setter map of a control (public id): the first in setter order that holds it. Absent: in none. */
  of: ReadonlyMap<number, SetterViewSheet>;
  /** The event's controls in no setter map (public ids), as the list reports them. */
  unassigned: number[];
}

/** What the distribute view reads of `courseMap.list`: the event's setter maps with a colour each, and which map holds which control. */
export function setterViewOf(rows: readonly SetterSheetRow[]): SetterView {
  const sheets = setterSheetsOf(rows).map((r) => ({
    seq: r.seq, index: r.setter!.index, name: r.name, colour: setterColour(r.setter!.index), controls: [...r.setter!.controls],
    outside: (r.validation?.issues ?? []).filter((i) => i.code === "control_outside_frame").length,
  }));
  const of = new Map<number, SetterViewSheet>();
  for (const s of sheets) for (const id of s.controls) if (!of.has(id)) of.set(id, s);
  return { sheets, of, unassigned: [...(setterSheetsOf(rows)[0]?.setter?.unassigned ?? [])] };
}

/** Why *Move here* cannot be pressed: nothing is selected, or every selected control is in this map already. */
export type MoveHereBlock = "none" | "allHere";

/**
 * *Move here* on a setter map's row for the selected controls: the controls it would send (those not in that
 * map and no other already, in the order selected), or why it is disabled. The server would leave the others
 * where they are too; the button says so before the press. A control that two setter maps hold (an old fault
 * of stored groups) is sent also to one of its own maps: the move takes it out of the other.
 */
export function moveHereOf(view: SetterView, selected: readonly number[], sheet: number): { controls: number[] } | { blocked: MoveHereBlock } {
  if (selected.length === 0) return { blocked: "none" };
  const only = (id: number) => view.sheets.every((s) => (s.seq === sheet) === s.controls.includes(id));
  const controls = selected.filter((id) => !only(id));
  return controls.length === 0 ? { blocked: "allHere" } : { controls };
}

/**
 * A click in the distribute view. On a control: it alone (again: nothing), or with Shift added to or taken out
 * of the selection. On nothing (`null`): the selection is dropped, and kept with Shift, so a Shift-click that
 * misses a control does not lose a long pick.
 */
export function toggledControls(selected: readonly string[], id: string | null, shift: boolean): string[] {
  if (id === null) return shift ? [...selected] : [];
  if (!shift) return selected.length === 1 && selected[0] === id ? [] : [id];
  return selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
}

/**
 * A lasso in the distribute view (K19c): the controls inside it are added to the picked ones, in the order
 * picked then found, each once. (Course mode's lasso replaces its selection; here Shift means "add", and an
 * empty lasso must not lose a long pick.)
 */
export function lassoedControls(selected: readonly string[], inside: readonly string[]): string[] {
  const out = [...selected];
  for (const id of inside) if (!out.includes(id)) out.push(id);
  return out;
}

/**
 * One setter map emphasised in the distribute view (K19c): a control of that map is "on" (its ring filled),
 * every other one "off" (an outline), the controls in no setter map too. A control that two setter maps hold is
 * on for either. With no map emphasised, or one that is no longer a setter map of the event: null (rings as in
 * K19b).
 */
export function emphasisOf(view: SetterView, sheet: number | null, control: number): "on" | "off" | null {
  const s = sheet === null ? undefined : view.sheets.find((x) => x.seq === sheet);
  if (!s) return null;
  return s.controls.includes(control) ? "on" : "off";
}

/**
 * A click on a row's *Recalculate* in the distribute view (K19c). The refit has no undo and the map is not the
 * one on the screen, so it asks by a second click on the same button: the first click arms it, a later click
 * sends, and the second click of a double-click (`again`) never confirms.
 */
export function recalculateClick(armed: number | null, sheet: number, again: boolean): "arm" | "send" | "ignore" {
  if (armed !== sheet) return "arm";
  return again ? "ignore" : "send";
}

/**
 * The radius of the setter number's disc on the screen, px: 8 at working zooms, smaller as the page is zoomed
 * out (2.2 mm of the map), never under 5.5.
 */
export const setterBadgeRadiusPx = (pxPerMm: number): number => Math.max(5.5, Math.min(8, 2.2 * pxPerMm));

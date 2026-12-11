/**
 * Field marks (docs/course-editor.md §9 "Field tasks"; slice L, row L1): a control put out in the forest
 * (`out`) or collected (`collected`). The server keeps one append-only row per tap or GPS mark
 * (`control_field_marks`); the state is computed here, the same on the server and the device.
 *
 * - `out` is the newest `out` row's value (set or cleared).
 * - `collected` is the newest `collected` row's value, and only when that row is not older than the newest
 *   `out` that set the mark: putting a control out again after it was collected shows it out, not collected.
 * - The two are otherwise independent (the user's pick, 2026-12-11: a collect needs no recorded put-out).
 *
 * "Newest" is by `at` (the device's time); a tie goes to the row written last (`seq`, the order given).
 */

export const FIELD_MARKS = ["out", "collected"] as const;
export type FieldMarkKind = (typeof FIELD_MARKS)[number];

export const FIELD_MARK_VIAS = ["tap", "gps"] as const;
export type FieldMarkVia = (typeof FIELD_MARK_VIAS)[number];

/** One stored row, as the state function needs it. */
export interface FieldMarkRow {
  controlId: number;
  mark: FieldMarkKind;
  isSet: boolean;
  /** ISO time. */
  at: string;
  via: FieldMarkVia;
  by?: string | null;
}

/** A mark that is set: when, how, by whom. */
export interface FieldMarkInfo {
  at: string;
  via: FieldMarkVia;
  by: string | null;
}

export interface FieldMarkState {
  controlId: number;
  out: FieldMarkInfo | null;
  collected: FieldMarkInfo | null;
}

/** The state per control from its rows (any order of controls; rows of one control in write order). */
export function fieldMarkStates(rows: readonly FieldMarkRow[]): FieldMarkState[] {
  const newest = new Map<string, FieldMarkRow>();
  for (const r of rows) {
    const key = `${r.controlId}:${r.mark}`;
    const cur = newest.get(key);
    if (!cur || Date.parse(r.at) >= Date.parse(cur.at)) newest.set(key, r);
  }
  const ids = [...new Set(rows.map((r) => r.controlId))].sort((a, b) => a - b);
  const info = (r: FieldMarkRow | undefined): FieldMarkInfo | null => (r && r.isSet ? { at: r.at, via: r.via, by: r.by ?? null } : null);
  return ids
    .map((controlId) => {
      const out = newest.get(`${controlId}:out`);
      const col = newest.get(`${controlId}:collected`);
      const outInfo = info(out);
      const colInfo = info(col);
      const collected = colInfo && !(outInfo && Date.parse(outInfo.at) > Date.parse(colInfo.at)) ? colInfo : null;
      return { controlId, out: outInfo, collected };
    })
    .filter((s) => s.out || s.collected);
}

/** True when the control's `mark` is set in `state`. */
export function fieldMarkIsSet(state: Pick<FieldMarkState, "out" | "collected"> | undefined, mark: FieldMarkKind): boolean {
  return !!state?.[mark];
}

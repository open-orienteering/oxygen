/**
 * Field mode's pure parts (docs/course-editor.md §9, §10; 08 §5.5): the GPS
 * fix on paper through `mapGeo` (never a second coordinate system, 04 §7),
 * distance and bearing from it, the nudge pad's steps, the bottom sheet's
 * detents and the editor's initial mode.
 */

import type { mapGeo } from "@oxygen/shared";
import type { GeolocationFix } from "../../hooks/useGeolocationWatch";
import { geoToMm } from "../map-viewport";
import { AUTO_MARK } from "./auto-mark";
import type { EditorMode } from "./state";

type Pt = { x: number; y: number };

/** A fix on paper: mm, y-up, and its accuracy radius in paper mm. */
export interface PaperFix extends Pt {
  accuracyMm: number;
}

/** WGS 84 → paper mm through the document's frame; null without a CRS. */
export function fixToPaper(frame: mapGeo.PaperFrame | null, fix: GeolocationFix): PaperFix | null {
  const p = geoToMm(frame, fix.lat, fix.lng);
  if (!p || !frame) return null;
  return { x: p.x, y: p.y, accuracyMm: (fix.accuracy * 1000) / frame.mapScale };
}

/** Metres on the ground between two paper points at 1:`mapScale`, rounded to the metre. */
export function distanceM(a: Pt, b: Pt, mapScale: number): number {
  return Math.round((Math.hypot(b.x - a.x, b.y - a.y) * mapScale) / 1000);
}

/** Degrees clockwise from paper north (the map's north lines, what the compass reads), 0–359. */
export function bearingDeg(from: Pt, to: Pt): number {
  const deg = Math.round((Math.atan2(to.x - from.x, to.y - from.y) * 180) / Math.PI);
  return ((deg % 360) + 360) % 360;
}

export interface FieldRowInput {
  id: number;
  code: string;
  kind: "control" | "start" | "finish";
  pt: Pt | null;
}

export interface FieldRow extends FieldRowInput {
  distanceM: number | null;
  bearingDeg: number | null;
  checked: boolean;
  /** Put out in the forest (§9 "Field tasks"). */
  out: boolean;
  collected: boolean;
}

/** The field marks set per control (`fieldMark.list`), by the control's public id. */
export type FieldMarksById = ReadonlyMap<number, { out: unknown; collected: unknown }>;

/** The control list (§9): course order, distance and bearing from the fix (blank without one or without a position). */
export function fieldRows(rows: readonly FieldRowInput[], fix: Pt | null, mapScale: number | null, checked: ReadonlySet<number>, marks: FieldMarksById = new Map()): FieldRow[] {
  return rows.map((r) => {
    const far = fix && r.pt && mapScale ? { distanceM: distanceM(fix, r.pt, mapScale), bearingDeg: bearingDeg(fix, r.pt) } : { distanceM: null, bearingDeg: null };
    const m = marks.get(r.id);
    return { ...r, ...far, checked: checked.has(r.id), out: !!m?.out, collected: !!m?.collected };
  });
}

// ─── Field tasks (§9 "Field tasks", slice L) ─────────────────

/** What the setter is out doing: checking sites, putting controls out, or collecting them. */
export type FieldTask = "check" | "out" | "collected";
export const FIELD_TASKS: readonly FieldTask[] = ["check", "out", "collected"];
/** Kept per browser, like the placement loupe: not editor state, no undo. */
export const FIELD_TASK_KEY = "oxygen.editor.fieldTask";
/** With a setter map picked, the map draws only its controls (true, the default) or all (§9 "Setter map on the map"). */
export const FIELD_SETTER_ONLY_KEY = "oxygen.editor.fieldSetterOnly";
/** The picked setter map, per event, kept for the tab (`sessionStorage`): a reload keeps the scope. */
export const FIELD_SETTER_PICK_KEY = "oxygen.editor.fieldSetter";

/** The row's state for the task: what its one toggle shows. */
export const markedFor = (r: Pick<FieldRow, "checked" | "out" | "collected">, task: FieldTask): boolean =>
  task === "check" ? r.checked : task === "out" ? r.out : r.collected;

/** The task's count over the list's controls (start and finish are not counted, as for check-offs). */
export function taskCount(rows: readonly FieldRow[], task: FieldTask): { done: number; count: number } {
  const controls = rows.filter((r) => r.kind === "control");
  return { done: controls.filter((r) => markedFor(r, task)).length, count: controls.length };
}

// ─── Nudge pad (§9 "Precision") ──────────────────────────────

export type NudgeDir = "up" | "down" | "left" | "right";

/** The fine step: a tenth of a paper millimetre. */
export const NUDGE_FINE_MM = 0.1;

/** One metre on the ground in paper mm. */
export const metreStepMm = (mapScale: number): number => 1000 / mapScale;

/** `pt` moved by `stepMm` along the paper axes (y up), rounded to µm. */
export function nudge(pt: Pt, dir: NudgeDir, stepMm: number): Pt {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  switch (dir) {
    case "up": return { x: pt.x, y: r(pt.y + stepMm) };
    case "down": return { x: pt.x, y: r(pt.y - stepMm) };
    case "left": return { x: r(pt.x - stepMm), y: pt.y };
    case "right": return { x: r(pt.x + stepMm), y: pt.y };
  }
}

// ─── Bottom sheet (§10) ──────────────────────────────────────

export type Detent = "peek" | "half" | "full";
export type DetentHeights = Record<Detent, number>;

/** Peek: the handle, the KPI line and one row of ≥ 44 px targets. */
export const PEEK_PX = 120;
/** Full leaves the top bar's height of map above the sheet. */
const FULL_GAP_PX = 56;

/** The sheet's heights in a panel `panelPx` tall; always peek ≤ half ≤ full. */
export function detentHeights(panelPx: number): DetentHeights {
  const full = Math.max(0, panelPx - FULL_GAP_PX);
  const peek = Math.min(PEEK_PX, full);
  const half = Math.min(full, Math.max(peek, Math.round(panelPx * 0.45)));
  return { peek, half, full };
}

/** Where a released drag of the handle settles: the nearest detent. */
export function nearestDetent(px: number, h: DetentHeights): Detent {
  const order: Detent[] = ["peek", "half", "full"];
  return order.reduce((best, d) => (Math.abs(h[d] - px) < Math.abs(h[best] - px) ? d : best), "peek");
}

/** Where a centred point should sit relative to the view centre so it lands mid-way in the band above a sheet `sheetPx` tall. */
export function bandCentreOffsetPx(sheetPx: number): Pt {
  return { x: 0, y: sheetPx > 0 ? -sheetPx / 2 : 0 };
}

/** The editor opens in Field mode on a phone (< 640 px), in Course mode otherwise (08 §5.5). */
/** The mode the editor opens in: the URL's (F31, docs/course-editor.md §1 "URL") — but Layout and Map (§13) are not phone modes — else the device's. */
export const initialModeFor = (o: { phone: boolean; url?: EditorMode | null }): EditorMode =>
  o.url && !(o.phone && (o.url === "layout" || o.url === "map")) ? o.url : o.phone ? "field" : "course";

/**
 * The "Next" line while placing or collecting (§9 "Field tasks", row L4): the nearest control of the list not done
 * for the task; without a fix (no distances), the first in list order. `allDone` when every control is done.
 */
export function nextForTask(rows: readonly FieldRow[], task: FieldTask): { row: FieldRow; allDone: false } | { row: null; allDone: true } | null {
  if (task === "check") return null;
  const todo = rows.filter((r) => r.kind === "control" && !markedFor(r, task));
  if (todo.length === 0) return rows.some((r) => r.kind === "control") ? { row: null, allDone: true } : null;
  const near = todo.filter((r) => r.distanceM !== null).sort((a, b) => a.distanceM! - b.distanceM!)[0];
  return { row: near ?? todo[0], allDone: false };
}

/**
 * The control the setter stands at (§9 "At a control"): the nearest control of the list within the GPS-mark
 * radius `R = clamp(accuracy, minRadiusM, maxRadiusM)`, marked or not, so the card can name it and its distance.
 * It stays until the fix is more than `R + hysteresisM` from it (the GPS mark's numbers, `AUTO_MARK`), so a
 * wobbling fix does not flicker. `prevId` is the last answer's id. Null without a fix.
 */
export function hereFor(rows: readonly FieldRow[], accuracyM: number | null, prevId: number | null): FieldRow | null {
  if (accuracyM === null) return null;
  const r = Math.min(AUTO_MARK.maxRadiusM, Math.max(AUTO_MARK.minRadiusM, accuracyM));
  const controls = rows.filter((c) => c.kind === "control" && c.distanceM !== null);
  const prev = prevId === null ? undefined : controls.find((c) => c.id === prevId);
  const near = controls.filter((c) => c.distanceM! <= r).sort((a, b) => a.distanceM! - b.distanceM!)[0];
  if (prev && prev.distanceM! <= r + AUTO_MARK.hysteresisM && (!near || near.id === prev.id || near.distanceM! >= prev.distanceM!)) return prev;
  return near ?? null;
}

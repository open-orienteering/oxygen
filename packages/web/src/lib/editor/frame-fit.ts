/**
 * Fit an image to the sheet's map frame (J23, docs/course-editor.md §7
 * "Fit to the map frame"): the image course object's box becomes the
 * sheet's print window (paper mm at the map's scale, y-up) and its rotation
 * minus the window's, so it covers the frame exactly and stands upright on
 * the page however far the map is turned to its north lines. The inverse
 * use of the window `mapToPage` draws the map through (course-layout.md §1
 * "Space"). Pure.
 */

import { windowRotationDeg, type MapWindow } from "@oxygen/shared";
import { boxAbout } from "./image-box";
import { stylePatch, type StyleValue } from "./style-fields";
import { windowCentre } from "./layout";

type Pt = { x: number; y: number };

/** The box (two corners) and the rotation that fill `window`'s frame, upright on the page. */
export function frameFit(window: MapWindow): { geometry: [Pt, Pt]; rotationDeg: number } {
  const turn = windowRotationDeg(window);
  return { geometry: boxAbout(windowCentre(window), window.width, window.height), rotationDeg: turn === 0 ? 0 : -turn };
}

/** Within this, a stored corner already sits on the frame's (mm). */
const SAME_MM = 1e-6;

/**
 * The write that fits an image `{ geometry, props }` to `window`: the new corners and props (rotation set, a 0
 * rotation's key removed; crop, flips, opacity, blend, knockout and the hide flags kept), or null when it is fitted
 * already, which writes nothing.
 */
export function fitPatch<P extends StyleValue>(o: { geometry: readonly Pt[]; props: P }, window: MapWindow): { geometry: [Pt, Pt]; props: P } | null {
  const fit = frameFit(window);
  const [p, q] = o.geometry;
  const box = { x0: Math.min(p.x, q.x), y0: Math.min(p.y, q.y), x1: Math.max(p.x, q.x), y1: Math.max(p.y, q.y) };
  const [a, b] = fit.geometry;
  const sameBox = Math.abs(box.x0 - a.x) < SAME_MM && Math.abs(box.y0 - a.y) < SAME_MM && Math.abs(box.x1 - b.x) < SAME_MM && Math.abs(box.y1 - b.y) < SAME_MM;
  const sameTurn = Math.abs((o.props.rotationDeg ?? 0) - fit.rotationDeg) < 1e-9;
  if (sameBox && sameTurn) return null;
  return { geometry: fit.geometry, props: stylePatch(o.props, { rotationDeg: fit.rotationDeg }) };
}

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
 * The sheet Layout mode opens by default for the editor's view (docs/course-layout.md §2 "Scope"), shared with J23's
 * fit: view All → the all-controls sheet; Class view → the class's own first sheet, else its course's; otherwise the
 * course's first own sheet by `sortOrder`, `seq`. Only sheets with a template; null when there is none.
 */
export function defaultSheetFor(rows: readonly SheetRow[], a: { view: string; courseId: number | null; classSeq: number | null }): number | null {
  if (a.view === "all") return rows.find((r) => r.kind === "all_controls" && r.templateId !== null)?.seq ?? null;
  if (a.courseId === null) return null;
  const byOrder = (x: SheetRow, y: SheetRow) => x.sortOrder - y.sortOrder || x.seq - y.seq;
  const classSheet = a.view === "class" && a.classSeq !== null ? rows.filter((r) => r.class?.seq === a.classSeq && r.templateId !== null).sort(byOrder)[0] : undefined;
  if (classSheet) return classSheet.seq;
  return rows.filter((r) => r.kind === "course" && r.courseId === a.courseId && r.class === null && r.templateId !== null).sort(byOrder)[0]?.seq ?? null;
}

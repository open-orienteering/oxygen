/**
 * Fit an image to a map frame (J23, docs/course-editor.md §7 "Fit to the map frame"): the image course object's
 * box becomes the map's print window (paper mm at the map's scale, y-up) and its rotation minus the window's, so
 * it covers the frame exactly and stands upright on the page however far the map is turned to its north lines. The
 * inverse use of the window `mapToPage` draws the map through (course-layout.md §1 "Space"). The editor and
 * `courseObject.fitToFrame` fit with this one rule. Pure.
 */

import { windowRotationDeg } from "../course-maps/geometry.js";
import type { MapPoint, MapWindow } from "../course-maps/schema.js";

/** The box (two corners) and the rotation that fill `window`'s frame, upright on the page. */
export function frameFit(window: MapWindow): { geometry: [MapPoint, MapPoint]; rotationDeg: number } {
  const turn = windowRotationDeg(window);
  const c = { x: window.minX + window.width / 2, y: window.minY + window.height / 2 };
  return {
    geometry: [{ x: c.x - window.width / 2, y: c.y - window.height / 2 }, { x: c.x + window.width / 2, y: c.y + window.height / 2 }],
    rotationDeg: turn === 0 ? 0 : -turn,
  };
}

/** Within this, a stored corner already sits on the frame's (mm). */
const SAME_MM = 1e-6;

/**
 * The write that fits an image `{ geometry, props }` to `window`: the new corners and props (rotation set, a 0
 * rotation's key removed; crop, flips, opacity, blend, knockout and the hide flags kept), or null when it is fitted
 * already, which writes nothing.
 */
export function fitPatch<P extends { rotationDeg?: number }>(o: { geometry: readonly MapPoint[]; props: P }, window: MapWindow): { geometry: [MapPoint, MapPoint]; props: P } | null {
  const fit = frameFit(window);
  const [p, q] = o.geometry;
  const box = { x0: Math.min(p.x, q.x), y0: Math.min(p.y, q.y), x1: Math.max(p.x, q.x), y1: Math.max(p.y, q.y) };
  const [a, b] = fit.geometry;
  const sameBox = Math.abs(box.x0 - a.x) < SAME_MM && Math.abs(box.y0 - a.y) < SAME_MM && Math.abs(box.x1 - b.x) < SAME_MM && Math.abs(box.y1 - b.y) < SAME_MM;
  const sameTurn = Math.abs((o.props.rotationDeg ?? 0) - fit.rotationDeg) < 1e-9;
  if (sameBox && sameTurn) return null;
  const { rotationDeg: _old, ...props } = o.props;
  return { geometry: fit.geometry, props: (fit.rotationDeg === 0 ? props : { ...props, rotationDeg: fit.rotationDeg }) as P };
}

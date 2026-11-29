/**
 * Route alternatives for a leg of a course (docs/course-elevation.md
 * §7.6–7.7): the map document's objects as classified features, the
 * window of the map a leg is searched in, and the search itself.
 */

import { OBJECT_TYPE } from "../map-document/index.js";
import type { EffectiveDocument } from "../map-document/patch.js";
import { isAppliedMatch } from "../map-document/render-bridge.js";
import { flattenObject } from "../terrain/graph/flatten.js";
import { findRoutes, polylineCost, routeCost, segmentCost, type RouteAlternative } from "./alternatives.js";
import { SHORTEST_COST_MODEL, costClassOfCode, costModelNote, type CostModel, type CostModelNote } from "./cost-model.js";
import { buildRouteGrid, confineToCorridor, type RouteFeature, type RoutePoint } from "./grid.js";

/** A feature with its bounds, paper mm. */
export interface BoxedRouteFeature extends RouteFeature {
  box: readonly [minX: number, minY: number, maxX: number, maxY: number];
}

function boxOf(parts: readonly ArrayLike<number>[]): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of parts) {
    for (let i = 0; i + 1 < p.length; i += 2) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 1] > maxY) maxY = p[i + 1];
    }
  }
  return [minX, minY, maxX, maxY];
}

export const boxedFeature = (cls: number, kind: "area" | "line", parts: readonly ArrayLike<number>[]): BoxedRouteFeature => ({ cls, kind, parts, box: boxOf(parts) });

/**
 * The document's line and area objects whose symbol has a cost class —
 * the applied match's code, else the source code, as the checks read
 * it (course-layer.md §9.3) — with curves cut into chords and an area's
 * holes kept. Hidden symbols and objects a patch hides are skipped.
 */
export function routeFeaturesOfDocument(doc: Pick<EffectiveDocument, "header" | "attrs" | "coords" | "flags" | "coordStart" | "hidden">): BoxedRouteFeature[] {
  const classes = doc.header.symbols.map((s): number | null => {
    if (s.hidden) return null;
    return costClassOfCode(isAppliedMatch(s.match) ? s.match!.canonicalId!.slice(s.match!.canonicalId!.indexOf(":") + 1) : s.code);
  });
  const out: BoxedRouteFeature[] = [];
  for (let i = 0; i < doc.attrs.symbolIdx.length; i++) {
    const type = doc.attrs.type[i];
    if ((type !== OBJECT_TYPE.line && type !== OBJECT_TYPE.area) || doc.hidden?.[i]) continue;
    const cls = classes[doc.attrs.symbolIdx[i]];
    if (cls === null || cls === undefined) continue;
    const parts = flattenObject(doc as Parameters<typeof flattenObject>[0], i).filter((p) => p.length >= 4);
    if (parts.length > 0) out.push(boxedFeature(cls, type === OBJECT_TYPE.area ? "area" : "line", parts));
  }
  return out;
}

export interface LegRouteRequest {
  from: RoutePoint;
  to: RoutePoint;
  /** The leg's crossing point, when it has one. */
  via?: readonly RoutePoint[];
  groundMPerMm: number;
  /** Features beside the document's: the course's out-of-bounds objects. */
  extra?: readonly BoxedRouteFeature[];
  /** The leg's corridor (§7.6): its centre line (the drawn leg, bends flattened) and half its width, paper mm. Routes stay inside. */
  corridor?: LegCorridor;
  alternatives?: number;
}

/** A corridor as the search reads it: the inside is every point within `halfMm` of `line`. */
export interface LegCorridor {
  line: readonly RoutePoint[];
  halfMm: number;
}

/** A corridor's half width in paper mm from its width in metres on the ground; null for a width that is not positive. */
export const corridorHalfMm = (widthM: number, groundMPerMm: number): number | null =>
  Number.isFinite(widthM) && widthM > 0 && groundMPerMm > 0 ? widthM / groundMPerMm / 2 : null;

export interface LegRouteResult {
  routes: RouteAlternative[];
  cellMm: number;
  cells: number;
  /** The model the routes were found under, and how much of it is measured (§7.9). */
  model: CostModelNote;
}

/** The finest cell, paper mm. */
export const ROUTE_CELL_MM = 0.25;
/** The window's cell count is kept under this by coarser cells. */
export const ROUTE_MAX_CELLS = 1_200_000;
/** The window reaches this share of the leg's length beyond its ends, and at least `ROUTE_MIN_PAD_MM`. */
export const ROUTE_PAD_SHARE = 0.5;
export const ROUTE_MIN_PAD_MM = 10;

/** Beyond a corridor's edge the window reaches this far, paper mm: nothing outside is searched. */
export const ROUTE_CORRIDOR_PAD_MM = 1;

/**
 * A search that finds no way in the leg's window is run again with the
 * window's pad this many times as wide (§7.6): the way round a lake can
 * leave a short leg's window. A corridor leg's window does not grow.
 */
export const ROUTE_WINDOW_GROWTH = [1, 3, 9] as const;

/**
 * The window a leg is searched in and its cell size; a corridor leg's is the corridor's, so its cells are finer.
 * `grow` widens the pad (`ROUTE_WINDOW_GROWTH`) but never the cells: a grown window keeps the cell size of the
 * leg's own window, and its pad stops where the window would pass `ROUTE_MAX_CELLS` at that size. Coarser cells
 * would let a path beside thin water open it, and reach a control across a barrier.
 */
export function legWindow(req: Pick<LegRouteRequest, "from" | "to" | "via" | "corridor">, grow = 1): { bounds: { minX: number; minY: number; maxX: number; maxY: number }; cellMm: number; pad: number } {
  const pts = [req.from, ...(req.via ?? []), req.to, ...(req.corridor?.line ?? [])];
  const minX = Math.min(...pts.map((p) => p.x)), minY = Math.min(...pts.map((p) => p.y));
  const maxX = Math.max(...pts.map((p) => p.x)), maxY = Math.max(...pts.map((p) => p.y));
  const w = maxX - minX, h = maxY - minY;
  const basePad = req.corridor
    ? req.corridor.halfMm + ROUTE_CORRIDOR_PAD_MM
    : Math.max(ROUTE_MIN_PAD_MM, Math.hypot(req.to.x - req.from.x, req.to.y - req.from.y) * ROUTE_PAD_SHARE);
  const cellMm = Math.max(ROUTE_CELL_MM, Math.sqrt(((w + 2 * basePad) * (h + 2 * basePad)) / ROUTE_MAX_CELLS));
  let pad = basePad;
  if (grow > 1 && !req.corridor) {
    // The widest pad whose window holds at most ROUTE_MAX_CELLS cells of `cellMm`: (w + 2p)(h + 2p) = A.
    const A = ROUTE_MAX_CELLS * cellMm * cellMm;
    const most = (-(w + h) + Math.sqrt((w - h) ** 2 + 4 * A)) / 4;
    // In whole cells: the grown grid is the leg's own plus a ring of cells, its centres where the leg's are,
    // so inside the leg's window every cell is classed as it was and any way found must leave it.
    pad = basePad + Math.max(0, Math.floor((Math.min(basePad * grow, most) - basePad) / cellMm + 1e-9)) * cellMm;
  }
  return { bounds: { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }, cellMm, pad };
}

/**
 * The grid a leg is searched and costed on: `legWindow`'s cell size, its
 * bounds grown to hold `cover` (a GPS track of the leg, §7.9) with 2 mm
 * to spare. Without `cover` it is the leg's window.
 */
export function legGridCovering(
  features: readonly BoxedRouteFeature[],
  heightAt: ((p: RoutePoint) => number | null) | null,
  req: Pick<LegRouteRequest, "from" | "to" | "via" | "groundMPerMm" | "extra" | "corridor">,
  cover?: { minX: number; minY: number; maxX: number; maxY: number },
  grow = 1,
) {
  const { bounds: window, cellMm } = legWindow(req, grow);
  const bounds = cover
    ? { minX: Math.min(window.minX, cover.minX - 2), minY: Math.min(window.minY, cover.minY - 2), maxX: Math.max(window.maxX, cover.maxX + 2), maxY: Math.max(window.maxY, cover.maxY + 2) }
    : window;
  const inWindow = (f: BoxedRouteFeature) => f.box[2] >= bounds.minX && f.box[0] <= bounds.maxX && f.box[3] >= bounds.minY && f.box[1] <= bounds.maxY;
  const grid = buildRouteGrid({ bounds, cellMm, groundMPerMm: req.groundMPerMm, features: [...features, ...(req.extra ?? [])].filter(inWindow), heightAt });
  if (req.corridor && req.corridor.line.length > 0) confineToCorridor(grid, req.corridor.line, req.corridor.halfMm);
  return grid;
}

const legGrid = (features: readonly BoxedRouteFeature[], heightAt: ((p: RoutePoint) => number | null) | null, req: LegRouteRequest, grow = 1) =>
  legGridCovering(features, heightAt, req, undefined, grow);

/** The window growths a leg is searched with, in order, until one finds a way; a growth the cell limit stops adds nothing. */
function growthsOf(req: Pick<LegRouteRequest, "from" | "to" | "via" | "corridor">): number[] {
  if (req.corridor) return [1];
  const out: number[] = [];
  let last = -Infinity;
  for (const grow of ROUTE_WINDOW_GROWTH) {
    const { pad } = legWindow(req, grow);
    if (pad > last + 1e-9) out.push(grow);  // a clamp that adds less than a cell adds nothing
    last = pad;
  }
  return out;
}

/**
 * The shortest legal route of a leg (docs/course-elevation.md §7.5): its
 * interior vertices — none when the straight line crosses nothing
 * uncrossable, the line being that route — or null when there is no way.
 * Heights are not read: the shortest route is the same on any slope.
 * A corridor leg (§7.6) follows its centre: where the centre line crosses
 * nothing uncrossable it is the route (no vertices); else the shortest way
 * inside the corridor; null when the corridor holds no way. A search that
 * finds no way is run again in a wider window (`ROUTE_WINDOW_GROWTH`).
 */
export function shortestLegRoute(features: readonly BoxedRouteFeature[], req: Omit<LegRouteRequest, "alternatives">): RoutePoint[] | null {
  const grid = legGrid(features, null, req);
  const stops = [req.from, ...(req.via ?? []), req.to];
  if (req.corridor && req.corridor.line.length >= 2 && Number.isFinite(polylineCost(grid, SHORTEST_COST_MODEL, req.corridor.line))) return [];
  // No vertices reads as the drawn leg (§7.3): a bent corridor leg whose centre is not legal needs its route's own.
  const bent = !!req.corridor && req.corridor.line.length > 2;
  // The line itself, where it is legal: no search. Through a crossing point the obstacle is opened by the search.
  if (!bent && stops.length === 2 && Number.isFinite(segmentCost(grid, SHORTEST_COST_MODEL, req.from, req.to))) return [];
  let route: RouteAlternative | undefined;
  for (const grow of growthsOf(req)) {
    const routes = findRoutes(grow === 1 ? grid : legGrid(features, null, req, grow), req.from, req.to, { model: SHORTEST_COST_MODEL, alternatives: 0, via: req.via });
    route = routes.find((r) => r.shortest) ?? routes[0];
    // The straight line was found illegal on the leg's own window: a wider one cannot make it legal.
    if (route && grow !== 1 && route.points.length <= 2) route = undefined;
    if (route) break;
  }
  if (!route) return null;
  const interior = route.points.slice(1, -1);
  // The straight way inside the corridor: its middle as the one vertex, so it is not read as the bent centre line.
  if (bent && interior.length === 0) return [{ x: (req.from.x + req.to.x) / 2, y: (req.from.y + req.to.y) / 2 }];
  return interior;
}

/**
 * What a leg costs along a given polyline (its drawn line or its chosen
 * route), in the model's flat-forest metres (§7.7); a stretch over an
 * uncrossable cell counts its length. The window is the polyline's.
 */
export function legPolylineCost(
  features: readonly BoxedRouteFeature[],
  heightAt: ((p: RoutePoint) => number | null) | null,
  leg: { points: readonly RoutePoint[]; groundMPerMm: number; extra?: readonly BoxedRouteFeature[] },
  model: CostModel,
): number {
  if (leg.points.length < 2) return 0;
  const req = { from: leg.points[0], to: leg.points[leg.points.length - 1], via: leg.points.slice(1, -1), groundMPerMm: leg.groundMPerMm, extra: leg.extra };
  return routeCost(legGrid(features, heightAt, req), model, leg.points);
}

export function findLegRoutes(
  features: readonly BoxedRouteFeature[],
  heightAt: ((p: RoutePoint) => number | null) | null,
  req: LegRouteRequest,
  model: CostModel,
): LegRouteResult {
  let grid = legGrid(features, heightAt, req);
  let routes: RouteAlternative[] = [];
  // No way in the leg's window: a wider one (§7.6).
  for (const grow of growthsOf(req)) {
    if (grow !== 1) grid = legGrid(features, heightAt, req, grow);
    routes = findRoutes(grid, req.from, req.to, { model, alternatives: req.alternatives, via: req.via });
    if (routes.length > 0) break;
  }
  return { routes, cellMm: grid.cellMm, cells: grid.cols * grid.rows, model: costModelNote(model) };
}

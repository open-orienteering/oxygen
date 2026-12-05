/**
 * Keep clear of cut-outs (J21, J22; docs/course-layer.md §8.1, §8.3,
 * docs/map-rendering.md §4.11 "Keeping clear of cut-outs"): a flagged filter
 * region or white-out loses the footprints of the knockout images drawn in
 * the same course layer. Pure, in the layer's paper-µm frame, on integer µm
 * so polygon-clipping's sweep stays stable (as `corridor.ts`).
 */

import * as polygonClippingModule from "polygon-clipping";
import type { MultiPolygon, Polygon, Ring } from "polygon-clipping";
import { COORD_FLAG, type ImagePass, makePath, type RenderPath } from "../render/pass-stream.js";
import { knockoutFootprints, REGION_FLATTEN_UM } from "../render/filter-region.js";
import { flattenRings } from "../render/geometry.js";
import { type Bounds, pathBounds } from "../render/path.js";
import type { CourseRenderObject } from "./types.js";

// Both the CJS and the ESM build export only `default`; the bundled d.ts declares named exports.
const pc = (polygonClippingModule as unknown as { default: typeof polygonClippingModule }).default;

/** A knockout footprint with its bounds (stream µm). */
export interface Cutout {
  path: RenderPath;
  bounds: Bounds;
}

/**
 * The footprints of the knockout images among the layer's render objects, as `applyKnockouts` cuts with them:
 * the quad from the object's four corners (as `symbolise` builds it), its crop and traced outline through
 * `knockoutFootprints`. Attached images are already at their drawn place; images not drawn are not in the list.
 */
export function knockoutCutouts(objects: readonly CourseRenderObject[]): Cutout[] {
  const out: Cutout[] = [];
  for (const o of objects) {
    if (!o.knockout || !o.image) continue;
    const c = o.path.coords;
    if (c.length !== 8) continue;
    const quad: ImagePass["quad"] = [c[2] - c[0], c[3] - c[1], c[6] - c[0], c[7] - c[1], c[0], c[1]];
    for (const path of knockoutFootprints(quad, o.image.crop, o.image.outline)) out.push({ path, bounds: pathBounds(path) });
  }
  return out;
}

const meets = (a: Bounds, b: Bounds) => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

/** Integer µm, consecutive repeats dropped, closed. */
function integral(flat: readonly number[]): Ring {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const p: [number, number] = [Math.round(flat[i]), Math.round(flat[i + 1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  if (out.length > 1 && (out[0][0] !== out[out.length - 1][0] || out[0][1] !== out[out.length - 1][1])) out.push(out[0]);
  return out;
}

/** One output polygon → one closed path, outer ring first, holes flagged; the closing points dropped. */
function polygonPath(poly: Polygon): RenderPath | null {
  const coords: number[] = [];
  const flags: number[] = [];
  let k = 0;
  for (const ring of poly) {
    const pts = ring.slice(0, ring.length - 1).map(([x, y]) => [Math.round(x), Math.round(y)]);
    if (pts.length < 3) {
      if (k === 0) return null; // the outer ring collapsed: the polygon goes with its holes
      continue;
    }
    pts.forEach(([x, y], i) => {
      coords.push(x, y);
      flags.push(k > 0 && i === 0 ? COORD_FLAG.hole : 0);
    });
    k++;
  }
  return k ? makePath(coords, flags, true) : null;
}

/**
 * `path` (closed, holes as hole rings, curves allowed) minus the cut-outs that meet it: one path per remaining
 * polygon (a hole stays a hole ring; a split region becomes several), none when wholly covered. A path no cut-out
 * meets comes back as itself, so an unflagged look is byte-identical. Curves are flattened at `REGION_FLATTEN_UM`.
 * The subject is read non-zero by polygon-clipping (even-odd only differs for a ring wound twice over itself).
 */
export function keepClearOfCutouts(path: RenderPath, cutouts: readonly Cutout[]): RenderPath[] {
  if (cutouts.length === 0) return [path];
  const b = pathBounds(path);
  const hit = cutouts.filter((c) => meets(b, c.bounds));
  if (hit.length === 0) return [path];
  const rings = flattenRings(path, REGION_FLATTEN_UM).map(integral).filter((r) => r.length >= 4);
  if (rings.length === 0) return [path];
  const subject: Polygon = rings;
  const clip: Polygon[] = hit.map((c) => [integral(Array.from(c.path.coords))]).filter((p) => p[0].length >= 4);
  // The sweep costs milliseconds per call with traced outlines; a layer rebuilt with the same shape and hatches
  // (a control dragged, a leg edited) reuses the last results, as `corridorGeometry` does.
  const key = JSON.stringify([subject, clip]);
  const hitMemo = memo.get(key);
  if (hitMemo) return hitMemo;
  const result: MultiPolygon = pc.difference(subject, ...clip);
  const out = result.flatMap((poly) => {
    const p = polygonPath(poly);
    return p ? [p] : [];
  });
  memo.set(key, out);
  if (memo.size > MEMO_SIZE) memo.delete(memo.keys().next().value!);
  return out;
}

/** The last results of `keepClearOfCutouts` (a region and a veil per layer, a few layers on screen). */
const MEMO_SIZE = 8;
const memo = new Map<string, RenderPath[]>();

/** Several closed paths as one even-odd path (each ring after the first starts at a hole point), as `ringsPath` in `layer.ts`. */
export function joinPaths(paths: readonly RenderPath[]): RenderPath {
  const coords: number[] = [];
  const flags: number[] = [];
  for (const p of paths) {
    const at = flags.length;
    coords.push(...p.coords);
    flags.push(...p.flags);
    if (at > 0) flags[at] |= COORD_FLAG.hole;
  }
  return makePath(coords, flags, true);
}

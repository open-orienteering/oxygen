/**
 * The Mapterhorn check (docs/map-terrain.md §7.0d answer 20, §7.7) — run by
 * the operator on a machine that reaches the tile host, never by tests or
 * CI. It fetches Mapterhorn's tiles under one club map, in memory only,
 * and prints what the anchor makes of them: the tiles and bytes read, the
 * accepted share of the contour length the model covers and the along-
 * contour spread. With `MAP_DEM_LANTMATERIET_AUTH` set it also reads
 * Lantmäteriet's 2 m overview over the same map and prints both side by
 * side with the height difference between the two (Mapterhorn − LM).
 *
 *   pnpm --filter @oxygen/api dem:mapterhorn-check -- --map /path/to/club-map.ocd [--zoom 15] [--template https://…/{z}/{x}/{y}.webp]
 *
 * Exit 0 on a result, 1 when Mapterhorn has no tile at that zoom there, 2 on a usage error.
 */

import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { mapDocument, type mapGeo } from "@oxygen/shared";
import { anchorLevels } from "@oxygen/shared/src/terrain/anchor/index.js";
import { buildContourGraph } from "@oxygen/shared/src/terrain/graph/index.js";
import { contourIntervalM } from "@oxygen/shared/src/terrain/index.js";
import { importMapToDocument } from "../src/import/ocad.js";
import type { RangeFetch } from "../src/map-store/dem-cog.js";
import { lantmaterietProvider, mapterhornProvider, type DemProvider } from "../src/map-store/dem-providers.js";
import { documentDemExtent, fetchDemMosaic, paperGrid, paperGridSampler } from "../src/map-store/dem.js";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const path = opt("--map");
if (!path) {
  console.error("usage: dem-mapterhorn-check --map <club-map.ocd|.omap> [--zoom 15] [--template https://host/{z}/{x}/{y}.webp]");
  process.exit(2);
}
const zoom = Number(opt("--zoom") ?? "15");
const template = opt("--template");
const credential = (process.env.MAP_DEM_LANTMATERIET_AUTH ?? "").trim();

const kind = [".omap", ".xmap"].includes(extname(path).toLowerCase()) ? "omap" : "ocad";
const imported = await importMapToDocument(readFileSync(path), basename(path), kind);
const doc = mapDocument.decodeMapDocument(imported.bytes);
const { header } = mapDocument.readMapDocumentHeader(imported.bytes);
const frame: mapGeo.PaperFrame = { unitsPerMm: header.unitsPerMm, mapScale: header.mapScale, georeferencing: header.georeferencing };
const extent = documentDemExtent(frame, header);
const graph = buildContourGraph(doc);
if (!extent || !graph) {
  console.error("the map needs a georeference proj4 knows and contours");
  process.exit(2);
}
const intervalM = contourIntervalM(header);

function counting(): { fetch: RangeFetch; requests: number; bytes: number } {
  const c = { requests: 0, bytes: 0, fetch: (async () => new Response(null)) as RangeFetch };
  c.fetch = async (url, init) => {
    const res = await fetch(url, init);
    c.requests++;
    const buf = await res.arrayBuffer();
    c.bytes += buf.byteLength;
    return new Response(buf, { status: res.status, headers: res.headers });
  };
  return c;
}

async function measure(p: DemProvider, f: ReturnType<typeof counting>) {
  const t0 = performance.now();
  const m = await fetchDemMosaic(p, frame, extent!);
  if (m === "no-coverage") return null;
  const grid = paperGrid(frame, extent!.paper, m.windows, m.resolutionM);
  const a = anchorLevels(graph!, paperGridSampler(grid), { intervalM, source: p.info.id, grade: "anchor", demCellM: m.resolutionM });
  return {
    grid,
    row: {
      provider: p.info.id,
      readAtM: m.resolutionM,
      stepped: m.stepped,
      tiles: m.tilesRead,
      requests: f.requests,
      mb: Number((f.bytes / 1e6).toFixed(1)),
      seconds: Number(((performance.now() - t0) / 1000).toFixed(1)),
      acceptedOfCovered: a.report.coverage > 0 ? Number(((100 * a.report.share.accepted) / a.report.coverage).toFixed(1)) : 0,
      halfIqrP50M: Number(a.report.alongContour.halfIqrP50.toFixed(3)),
      attribution: m.provider?.attribution ?? p.info.attribution,
    },
  };
}

const mf = counting();
const mt = await measure(mapterhornProvider({ fetch: mf.fetch, zoom, template }), mf);
if (!mt) {
  console.log(`Mapterhorn has no zoom-${zoom} tile over this map: the job would end no-coverage and GLO-30 would serve it.`);
  process.exit(1);
}
const rows = [mt.row];
if (/^[^:]+:.+$/s.test(credential)) {
  const lf = counting();
  const lm = await measure(lantmaterietProvider({ fetch: lf.fetch, credential, resolutionM: 2 }), lf);
  if (lm) {
    rows.push(lm.row);
    // Mapterhorn − LM on LM's grid (the same extent; the grids match when both read 2 m)
    const g = lm.grid, s = paperGridSampler(mt.grid), d: number[] = [];
    for (let j = 0; j < g.height; j++)
      for (let i = 0; i < g.width; i++) {
        const v = g.data[j * g.width + i], w = s(g.x0 + (i + 0.5) * g.cellMm, g.y0 + (j + 0.5) * g.cellMm);
        if (!Number.isNaN(v) && !Number.isNaN(w)) d.push(w - v);
      }
    const abs = d.map(Math.abs).sort((a, b) => a - b);
    const q = (p: number) => abs[Math.min(abs.length - 1, Math.floor(p * abs.length))] ?? NaN;
    const mean = d.reduce((a, b) => a + b, 0) / d.length;
    const rmse = Math.sqrt(d.reduce((a, b) => a + b * b, 0) / d.length);
    console.log(`height difference, Mapterhorn − LM over ${d.length} cells: bias ${mean.toFixed(3)} m, RMSE ${rmse.toFixed(3)} m, p95 |d| ${q(0.95).toFixed(3)} m, p99 |d| ${q(0.99).toFixed(3)} m, max ${q(1).toFixed(2)} m`);
  }
}
console.table(rows);

/**
 * Reading a DEM from XYZ Terrarium tiles (docs/map-terrain.md §7.0d, §7.2b):
 * Mapterhorn's 512-pixel lossless WebP tiles in Web Mercator, height
 * `R·256 + G + B/256 − 32768` m. The tiles over the extent's box at one
 * zoom are decoded and assembled into one EPSG:3857 `CogWindow`, so the
 * paper grid, the anchor and the ground field downstream are the COG
 * path's (`dem.ts`).
 *
 * - **Zoom.** The provider's zoom (15); when that window is over §7.2's
 *   cell cap, one zoom coarser (§7.0d answer 16); over the cap there too,
 *   `over-cap` (`window-cells`). Cells are counted from tile maths before
 *   any request.
 * - **Coverage.** A 404 tile is no data. When every tile is 404 the map
 *   has no tile at that zoom: `no-coverage` (answer 14), and the next
 *   provider serves it. Lower zooms never fill a gap, so grades never mix.
 * - **Caps.** 400 tiles, 1 MiB a tile body, four requests at a time, 30 s
 *   a request. Only 512 × 512 WebP with 3 or 4 channels is decoded.
 */

import sharp from "sharp";
import { COG_RULES, DemFetchError, hostOf, overCapError, type CogWindow, type RangeFetch } from "./dem-cog.js";
import type { PaperBox } from "./dem.js";

export const XYZ_RULES = {
  tileSize: 512,
  maxTiles: 400,
  maxTileBytes: 1_048_576,
  concurrency: 4,
} as const;

/** Half the Web Mercator world's width, metres. */
export const MERC_HALF = 20_037_508.342789244;

/** Web Mercator metres per pixel at a zoom (at the equator; the ground cell is this × cos(lat)). */
export function mercatorCell(z: number, tileSize: number = XYZ_RULES.tileSize): number {
  return (2 * MERC_HALF) / (tileSize * 2 ** z);
}

/** Ground metres per pixel at a zoom and latitude. */
export function groundCellM(z: number, latDeg: number, tileSize: number = XYZ_RULES.tileSize): number {
  return mercatorCell(z, tileSize) * Math.cos((latDeg * Math.PI) / 180);
}

/** Terrarium: metres from one pixel's R, G, B. */
export function terrariumHeight(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** The pixel span (global pixel indices, end exclusive) of a Web Mercator box at a zoom, one pixel of margin each side, clamped to the world. */
export function pixelSpan(box: PaperBox, z: number, tileSize: number = XYZ_RULES.tileSize): { px0: number; py0: number; px1: number; py1: number } {
  const cell = mercatorCell(z, tileSize), world = tileSize * 2 ** z;
  const clamp = (v: number) => Math.max(0, Math.min(world, v));
  return {
    px0: clamp(Math.floor((box.minX + MERC_HALF) / cell) - 1),
    px1: clamp(Math.ceil((box.maxX + MERC_HALF) / cell) + 1),
    py0: clamp(Math.floor((MERC_HALF - box.maxY) / cell) - 1),
    py1: clamp(Math.ceil((MERC_HALF - box.minY) / cell) + 1),
  };
}

export const spanCells = (s: { px0: number; py0: number; px1: number; py1: number }): number => Math.max(0, s.px1 - s.px0) * Math.max(0, s.py1 - s.py0);

/** The tiles (x, y) a pixel span touches. */
export function spanTiles(s: { px0: number; py0: number; px1: number; py1: number }, tileSize: number = XYZ_RULES.tileSize): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  if (s.px1 <= s.px0 || s.py1 <= s.py0) return out;
  for (let y = Math.floor(s.py0 / tileSize); y <= Math.floor((s.py1 - 1) / tileSize); y++)
    for (let x = Math.floor(s.px0 / tileSize); x <= Math.floor((s.px1 - 1) / tileSize); x++) out.push({ x, y });
  return out;
}

/** Whether a body is a WebP file (RIFF … WEBP). */
export function isWebp(body: Uint8Array): boolean {
  const tag = (o: number) => String.fromCharCode(body[o], body[o + 1], body[o + 2], body[o + 3]);
  return body.byteLength >= 12 && tag(0) === "RIFF" && tag(8) === "WEBP";
}

/** Decodes one Terrarium tile into metres, row-major from the north-west. Throws `format` on anything but a 512² 3- or 4-channel WebP. */
export async function decodeTerrarium(body: Uint8Array, tileSize: number = XYZ_RULES.tileSize): Promise<Float32Array> {
  // a lossy or other format would turn into wrong heights, silently (§7.0d answer 21)
  if (!isWebp(body)) throw new DemFetchError("format", "a terrain tile is not a WebP image");
  let raw: { data: Buffer; info: { width: number; height: number; channels: number } };
  try {
    raw = await sharp(body, { limitInputPixels: tileSize * tileSize, failOn: "error" }).raw().toBuffer({ resolveWithObject: true });
  } catch {
    throw new DemFetchError("format", "a terrain tile is not an image of the expected size");
  }
  const { width, height, channels } = raw.info;
  if (width !== tileSize || height !== tileSize || (channels !== 3 && channels !== 4)) throw new DemFetchError("format", `a terrain tile is ${width}×${height}×${channels}, not ${tileSize}×${tileSize} RGB`);
  const out = new Float32Array(tileSize * tileSize);
  const d = raw.data;
  for (let i = 0; i < out.length; i++) {
    const k = i * channels;
    // a transparent pixel (an alpha channel at 0) is no data
    out[i] = channels === 4 && d[k + 3] === 0 ? NaN : terrariumHeight(d[k], d[k + 1], d[k + 2]);
  }
  return out;
}

/** `{z}`, `{x}`, `{y}` filled in. */
export function tileUrl(template: string, z: number, x: number, y: number): string {
  return template.replaceAll("{z}", String(z)).replaceAll("{x}", String(x)).replaceAll("{y}", String(y));
}

/** A body read as a stream, cancelled past `max` bytes (a chunked answer has no length to check first). */
async function readCapped(res: Response, max: number, url: string): Promise<Uint8Array> {
  const over = () => new DemFetchError("format", `a terrain tile from ${hostOf(url)} is over ${max} bytes`);
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel();
      throw over();
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.byteLength));
  return out;
}

/** One tile's body, or null on 404 / 204. Throws `DemFetchError`. */
async function fetchTile(fetch: RangeFetch, url: string, stop: AbortSignal): Promise<Uint8Array | null> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: "image/webp" }, signal: AbortSignal.any([stop, AbortSignal.timeout(COG_RULES.requestTimeoutMs)]) });
  } catch (err: unknown) {
    if (err instanceof DemFetchError) throw err;
    const name = err instanceof Error ? err.name : "";
    throw new DemFetchError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "http", `a terrain tile request to ${hostOf(url)} failed`);
  }
  if (res.status === 404 || res.status === 204) {
    await res.body?.cancel();
    return null;
  }
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel();
    throw new DemFetchError("auth", `${hostOf(url)} refused a terrain tile (${res.status})`, res.status);
  }
  if (res.status !== 200) {
    await res.body?.cancel();
    throw new DemFetchError("http", `${hostOf(url)} answered ${res.status} for a terrain tile`, res.status);
  }
  const len = Number(res.headers.get("content-length") ?? "0");
  if (len > XYZ_RULES.maxTileBytes) {
    await res.body?.cancel();
    throw new DemFetchError("format", `a terrain tile from ${hostOf(url)} is over ${XYZ_RULES.maxTileBytes} bytes`);
  }
  return readCapped(res, XYZ_RULES.maxTileBytes, url);
}

export interface XyzSource {
  fetch: RangeFetch;
  /** https URL template with `{z}`, `{x}`, `{y}`. */
  template: string;
  zoom: number;
  tileSize?: number;
}

export interface XyzMosaic {
  window: CogWindow;
  zoom: number;
  stepped: boolean;
  tiles: number;
  tilesRead: number;
  bytes: number;
}

/**
 * §7.2b: the tiles over `box` (EPSG:3857) at the source's zoom, or one
 * coarser over the cap, as one window. `no-coverage` when every tile is
 * missing. Throws `DemFetchError`.
 */
export async function readXyzWindow(src: XyzSource, box: PaperBox, opts: { maxCells: number; coarser?: boolean }): Promise<XyzMosaic | "no-coverage"> {
  const ts = src.tileSize ?? XYZ_RULES.tileSize;
  let z = src.zoom;
  let span = pixelSpan(box, z, ts);
  const first = spanCells(span);
  if (first === 0) return "no-coverage";
  let stepped = false;
  if (first > opts.maxCells) {
    const m = (n: number) => `${(n / 1e6).toFixed(1)} M`;
    if (opts.coarser === false || z === 0) throw overCapError("window-cells", `the window needs ${m(first)} cells at zoom ${z}, over the cap of ${m(opts.maxCells)}`);
    const next = pixelSpan(box, z - 1, ts);
    if (spanCells(next) > opts.maxCells) throw overCapError("window-cells", `the window needs ${m(first)} cells at zoom ${z} and ${m(spanCells(next))} at zoom ${z - 1}, over the cap of ${m(opts.maxCells)}`);
    z -= 1;
    span = next;
    stepped = true;
  }
  const tiles = spanTiles(span, ts);
  if (tiles.length > XYZ_RULES.maxTiles) throw overCapError("tiles", `the extent needs ${tiles.length} terrain tiles, over the cap of ${XYZ_RULES.maxTiles}`);
  const W = span.px1 - span.px0, H = span.py1 - span.py0;
  const data = new Float32Array(W * H).fill(NaN);
  let read = 0, bytes = 0, next = 0;
  // the first failure stops the other workers: no tile is fetched for a mosaic that has failed
  const stop = new AbortController();
  let failure: unknown = null;
  const worker = async () => {
    while (next < tiles.length && !stop.signal.aborted) {
      const t = tiles[next++];
      let body: Uint8Array | null;
      try {
        body = await fetchTile(src.fetch, tileUrl(src.template, z, t.x, t.y), stop.signal);
      } catch (err: unknown) {
        if (!stop.signal.aborted) (failure = err, stop.abort());
        return;
      }
      if (!body) continue;
      bytes += body.byteLength;
      let px: Float32Array;
      try {
        px = await decodeTerrarium(body, ts);
      } catch (err: unknown) {
        if (!stop.signal.aborted) (failure = err, stop.abort());
        return;
      }
      if (stop.signal.aborted) return;
      read++;
      // copy the tile's part of the span
      const tx0 = t.x * ts, ty0 = t.y * ts;
      const c0 = Math.max(span.px0, tx0), c1 = Math.min(span.px1, tx0 + ts);
      const r0 = Math.max(span.py0, ty0), r1 = Math.min(span.py1, ty0 + ts);
      for (let r = r0; r < r1; r++) {
        const from = (r - ty0) * ts + (c0 - tx0);
        data.set(px.subarray(from, from + (c1 - c0)), (r - span.py0) * W + (c0 - span.px0));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(XYZ_RULES.concurrency, tiles.length) }, worker));
  if (failure !== null) throw failure;
  if (read === 0) return "no-coverage";
  const cell = mercatorCell(z, ts);
  return {
    window: { epsg: 3857, width: W, height: H, originX: span.px0 * cell - MERC_HALF, originY: MERC_HALF - span.py0 * cell, cellX: cell, cellY: cell, data },
    zoom: z,
    stepped,
    tiles: tiles.length,
    tilesRead: read,
    bytes,
  };
}

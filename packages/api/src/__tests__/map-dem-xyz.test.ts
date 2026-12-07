import { describe, expect, it } from "vitest";
import { mapDocument, mapGeo } from "@oxygen/shared";
import { decodeHeightField, sampleHeight } from "@oxygen/shared/src/terrain/field/index.js";
import { DemFetchError } from "../map-store/dem-cog.js";
import { documentDemExtent, fetchDemMosaic, paperGrid, paperGridSampler } from "../map-store/dem.js";
import { demProvidersFromConfig, mapterhornProvider, type DemProvider } from "../map-store/dem-providers.js";
import { effectiveDemConfig, NO_SAVED_DEM_SETTINGS } from "../map-store/dem-settings.js";
import { deriveDemFields } from "../map-store/dem-worker.js";
import { decodeTerrarium, groundCellM, isWebp, mercatorCell, pixelSpan, readXyzWindow, spanCells, spanTiles, terrariumHeight, tileUrl, XYZ_RULES } from "../map-store/dem-xyz.js";
import { CONE_TOP, demFixture, LM_ORIGIN, lmCone, mapterhornFixture, terrariumRgb, terrariumTile } from "./helpers/dem-fixture.js";
import { HILL, encodeTerrainDoc, sweref99 } from "./helpers/terrain-doc.js";

const frameOf = (bytes: Uint8Array): mapGeo.PaperFrame => {
  const { header } = mapDocument.readMapDocumentHeader(bytes);
  return { unitsPerMm: header.unitsPerMm, mapScale: header.mapScale, georeferencing: header.georeferencing };
};

describe("Terrarium tiles (map-terrain.md §7.2b)", () => {
  it("decodes R·256 + G + B/256 − 32768 and round-trips a height to 1/256 m", () => {
    expect(terrariumHeight(128, 0, 0)).toBe(0);
    expect(terrariumHeight(129, 166, 153.6)).toBeCloseTo(422.6, 6);
    for (const h of [-12.25, 0, 0.5, 422.6, 2469.9]) expect(terrariumHeight(...terrariumRgb(h))).toBeCloseTo(h, 2);
  });

  it("decodes a lossless WebP tile, and refuses one of another size or not an image", async () => {
    const tile = await terrariumTile(15, 18_000, 9_000, () => 123.25);
    const px = await decodeTerrarium(tile);
    expect(px.length).toBe(512 * 512);
    expect(px[0]).toBeCloseTo(123.25, 3);
    expect(px[512 * 512 - 1]).toBeCloseTo(123.25, 3);
    const { default: sharp } = await import("sharp");
    const small = await sharp(Buffer.alloc(256 * 256 * 3, 128), { raw: { width: 256, height: 256, channels: 3 } }).webp({ lossless: true }).toBuffer();
    await expect(decodeTerrarium(small)).rejects.toMatchObject({ reason: "format" });
    await expect(decodeTerrarium(new TextEncoder().encode("<html>nope</html>"))).rejects.toMatchObject({ reason: "format" });
  });

  it("decodes WebP only: a PNG or a lossy JPEG of the right size is refused before decoding (§7.0d answer 21)", async () => {
    const { default: sharp } = await import("sharp");
    const raw = sharp(Buffer.alloc(512 * 512 * 3, 128), { raw: { width: 512, height: 512, channels: 3 } });
    for (const body of [await raw.clone().png().toBuffer(), await raw.clone().jpeg().toBuffer()]) {
      await expect(decodeTerrarium(new Uint8Array(body))).rejects.toMatchObject({ reason: "format", message: "a terrain tile is not a WebP image" });
    }
    expect(isWebp(await terrariumTile(15, 0, 0, () => 1))).toBe(true);
  });

  it("does the tile maths: cells, pixel spans with one pixel of margin, the tiles they touch", () => {
    expect(mercatorCell(0)).toBeCloseTo(78_271.517, 2);
    expect(groundCellM(15, 60)).toBeCloseTo(1.194, 3);
    const c = mercatorCell(15);
    // ten cells from the middle of one pixel: 11 pixels touched, and one of margin on each side
    const box = { minX: -5.5 * c, minY: -5.5 * c, maxX: 4.5 * c, maxY: 4.5 * c };
    const s = pixelSpan(box, 15);
    expect(s.px1 - s.px0).toBe(13);
    expect(spanCells(s)).toBe(169);
    // the box straddles the tile corner at the world's centre: four tiles
    expect(spanTiles(s)).toHaveLength(4);
    expect(tileUrl("https://h/{z}/{x}/{y}.webp", 15, 1, 2)).toBe("https://h/15/1/2.webp");
    expect(tileUrl("https://h/{z}/{x}/{y}.webp?z={z}", 15, 1, 2)).toBe("https://h/15/1/2.webp?z=15");
  });
});

describe("readXyzWindow (§7.2b)", () => {
  const hill = encodeTerrainDoc(HILL, "dem-xyz", undefined, sweref99(LM_ORIGIN.e, LM_ORIGIN.n));
  const frame = frameOf(hill);
  const extent = documentDemExtent(frame, mapDocument.readMapDocumentHeader(hill).header)!;

  it("assembles zoom-15 tiles into one EPSG:3857 window the paper grid reads to the cone", async () => {
    const fx = mapterhornFixture();
    const m = await fetchDemMosaic(mapterhornProvider({ fetch: fx.fetch }), frame, extent);
    if (m === "no-coverage") throw new Error("no coverage");
    expect(m.windows).toHaveLength(1);
    expect(m.windows[0]).toMatchObject({ epsg: 3857 });
    expect(m.windows[0].cellX).toBeCloseTo(mercatorCell(15), 6);
    expect(m.stepped).toBe(false);
    expect(m.resolutionM).toBe(2);
    expect(m.tilesRead).toBe(m.tiles);
    expect(fx.requests.every((u) => u.includes("/15/"))).toBe(true);
    // Sweden: the Lantmäteriet credit (§7.0d answer 18)
    expect(m.provider).toMatchObject({ attribution: "© Lantmäteriet, © Mapterhorn and its data sources", verticalDatum: "RH 2000" });
    const s = paperGridSampler(paperGrid(frame, extent.paper, m.windows, 2));
    for (const [x, y] of [[30, 30], [37.5, 30], [30, 42.5], [15, 20]]) {
      const [e, n] = mapGeo.paperToProjected(frame, x * frame.unitsPerMm, y * frame.unitsPerMm)!;
      expect(Math.abs(s(x, y) - lmCone(e, n))).toBeLessThan(0.1);
    }
  });

  it("is no-coverage when the zoom has no tile there, and leaves a partly missing zoom as no data", async () => {
    const fx = mapterhornFixture();
    fx.missing.add(15);
    expect(await fetchDemMosaic(mapterhornProvider({ fetch: fx.fetch }), frame, extent)).toBe("no-coverage");
    // only zoom 15 was asked for: lower zooms never fill a gap
    expect(fx.requests.every((u) => u.includes("/15/"))).toBe(true);
    // transparent pixels in a served tile are no data
    const half = mapterhornFixture((e) => (e < LM_ORIGIN.e + 450 ? lmCone(e, 0) : NaN));
    const m = await fetchDemMosaic(mapterhornProvider({ fetch: half.fetch }), frame, extent);
    if (m === "no-coverage") throw new Error("no coverage");
    expect(Array.from(m.windows[0].data).some(Number.isNaN)).toBe(true);
  });

  it("leaves a single missing (404) tile as no data beside the tiles that are there", async () => {
    const probe = mapterhornFixture();
    const full = await fetchDemMosaic(mapterhornProvider({ fetch: probe.fetch }), frame, extent);
    if (full === "no-coverage") throw new Error("no coverage");
    expect(full.tiles).toBeGreaterThan(1);
    const first = /\/(15\/\d+\/\d+)\.webp$/.exec(probe.requests[0])![1];
    const fx = mapterhornFixture();
    fx.missingTiles.add(first);
    const m = await fetchDemMosaic(mapterhornProvider({ fetch: fx.fetch }), frame, extent);
    if (m === "no-coverage") throw new Error("no coverage");
    expect(m.tilesRead).toBe(m.tiles - 1);
    const d = Array.from(m.windows[0].data);
    expect(d.some(Number.isNaN)).toBe(true);
    expect(d.some((v) => !Number.isNaN(v))).toBe(true);
  });

  it("reads one zoom coarser over the cell cap, and is over-cap when that is over too or the step is off", async () => {
    const fx = mapterhornFixture();
    const box = { minX: 2_000_000, minY: 8_200_000, maxX: 2_000_000 + mercatorCell(15) * 300, maxY: 8_200_000 + mercatorCell(15) * 300 };
    const at15 = spanCells(pixelSpan(box, 15)), at14 = spanCells(pixelSpan(box, 14));
    const r = await readXyzWindow({ fetch: fx.fetch, template: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", zoom: 15 }, box, { maxCells: at15 - 1 });
    if (r === "no-coverage") throw new Error("no coverage");
    expect(r).toMatchObject({ zoom: 14, stepped: true });
    expect(fx.requests.every((u) => u.includes("/14/"))).toBe(true);
    await expect(readXyzWindow({ fetch: fx.fetch, template: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", zoom: 15 }, box, { maxCells: at14 - 1 })).rejects.toMatchObject({ reason: "over-cap", cap: "window-cells" });
    await expect(readXyzWindow({ fetch: fx.fetch, template: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", zoom: 15 }, box, { maxCells: at15 - 1, coarser: false })).rejects.toMatchObject({ reason: "over-cap" });
  });

  it("refuses more tiles than the cap, an oversized tile, a refused or failing host, and plain http", async () => {
    const big = { minX: 0, minY: 0, maxX: mercatorCell(15) * 512 * 21, maxY: mercatorCell(15) * 512 * 21 };
    const never = async () => {
      throw new Error("no request expected");
    };
    await expect(readXyzWindow({ fetch: never, template: "https://h/{z}/{x}/{y}", zoom: 15 }, big, { maxCells: 1e12 })).rejects.toMatchObject({ reason: "over-cap", cap: "tiles" });
    expect(XYZ_RULES.maxTiles).toBe(400);
    const box = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    const answer = (res: () => Response) => async () => res();
    await expect(readXyzWindow({ fetch: answer(() => new Response(new Uint8Array(XYZ_RULES.maxTileBytes + 1), { status: 200 })), template: "https://h/{z}/{x}/{y}", zoom: 15 }, box, { maxCells: 1e9 })).rejects.toMatchObject({ reason: "format" });
    // a stated length over the cap, refused before the body is read
    await expect(readXyzWindow({ fetch: answer(() => new Response("x", { status: 200, headers: { "content-length": String(XYZ_RULES.maxTileBytes + 1) } })), template: "https://h/{z}/{x}/{y}", zoom: 15 }, box, { maxCells: 1e9 })).rejects.toMatchObject({ reason: "format" });
    // a chunked answer without a length is cancelled once past the cap, not read whole
    let pulled = 0;
    const endless = () =>
      new Response(new ReadableStream<Uint8Array>({ pull: (c) => void ((pulled += 65_536), c.enqueue(new Uint8Array(65_536))) }), { status: 200 });
    await expect(readXyzWindow({ fetch: answer(endless), template: "https://h/{z}/{x}/{y}", zoom: 15 }, box, { maxCells: 1e9 })).rejects.toMatchObject({ reason: "format" });
    expect(pulled).toBeLessThan(XYZ_RULES.maxTileBytes * 2 * XYZ_RULES.concurrency);
    await expect(readXyzWindow({ fetch: answer(() => new Response(null, { status: 403 })), template: "https://h/{z}/{x}/{y}", zoom: 15 }, box, { maxCells: 1e9 })).rejects.toMatchObject({ reason: "auth" });
    await expect(readXyzWindow({ fetch: answer(() => new Response(null, { status: 500 })), template: "https://h/{z}/{x}/{y}", zoom: 15 }, box, { maxCells: 1e9 })).rejects.toMatchObject({ reason: "http", status: 500 });
    const p = mapterhornProvider({ fetch: answer(() => new Response(null, { status: 302, headers: { location: "http://plain.example/t.webp" } })) });
    await expect(fetchDemMosaic(p, frame, extent)).rejects.toBeInstanceOf(DemFetchError);
  });

  it("stops fetching once one tile has failed", async () => {
    const big = { minX: 0, minY: 0, maxX: mercatorCell(15) * 512 * 9.5, maxY: mercatorCell(15) * 512 * 9.5 };
    const tile = await terrariumTile(15, 0, 0, () => 1);
    let calls = 0;
    const fetch = async () => {
      calls++;
      if (calls === 2) return new Response(null, { status: 500 });
      await new Promise((r) => setTimeout(r, 5));
      return new Response(tile, { status: 200 });
    };
    await expect(readXyzWindow({ fetch, template: "https://h/{z}/{x}/{y}", zoom: 15 }, big, { maxCells: 1e12 })).rejects.toMatchObject({ reason: "http", status: 500 });
    const atFailure = calls;
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toBe(atFailure);
    expect(calls).toBeLessThan(10);
  });

  it("credits only Mapterhorn and its sources outside Sweden", async () => {
    const fx = mapterhornFixture(() => 50);
    // a Web Mercator map near Rome
    const rome: mapGeo.PaperFrame = { unitsPerMm: 100, mapScale: 10_000, georeferencing: { crs: { authority: "EPSG", code: 3857, name: "WGS 84 / Pseudo-Mercator" }, paperOrigin: { x: 1_389_000, y: 5_145_000 }, gridRotationDeg: 0, gridScaleFactor: 1 } };
    const e = documentDemExtent(rome, { unitsPerMm: 100, bounds: { minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 } })!;
    const m = await fetchDemMosaic(mapterhornProvider({ fetch: fx.fetch }), rome, e);
    if (m === "no-coverage") throw new Error("no coverage");
    expect(m.provider).toBeUndefined();
    expect(mapterhornProvider({ fetch: fx.fetch }).info).toMatchObject({ id: "mapterhorn-2m", grade: "anchor", attribution: "© Mapterhorn and its data sources" });
  });
});

describe("the derive from Mapterhorn (§7.4–7.5)", () => {
  it("anchors the hill as the Lantmäteriet tile does", async () => {
    const hill = encodeTerrainDoc(HILL, "dem-xyz-derive", undefined, sweref99(LM_ORIGIN.e, LM_ORIGIN.n));
    const frame = frameOf(hill);
    const extent = documentDemExtent(frame, mapDocument.readMapDocumentHeader(hill).header)!;
    const run = async (p: DemProvider) => {
      const m = await fetchDemMosaic(p, frame, extent);
      if (m === "no-coverage") throw new Error("no coverage");
      const out = deriveDemFields({ bytes: hill, frame, paper: extent.paper, windows: m.windows, provider: { ...p.info, ...m.provider, resolutionM: m.resolutionM } });
      if (out.type !== "done") throw new Error(out.type);
      return out;
    };
    const mt = await run(mapterhornProvider({ fetch: mapterhornFixture().fetch }));
    const [lm] = demFixture().providers();
    const ref = await run(lm);
    expect(mt.ground.header).toMatchObject({ source: "ground.mapterhorn-2m", provider: { id: "mapterhorn-2m", grade: "anchor", attribution: "© Lantmäteriet, © Mapterhorn and its data sources" } });
    expect(mt.anchored.report.share.decided).toBeCloseTo(ref.anchored.report.share.decided, 2);
    expect(mt.anchored.report.heights.share.dem).toBeCloseTo(ref.anchored.report.heights.share.dem, 2);
    const ground = decodeHeightField(mt.ground.bytes);
    for (const r of [7.5, 12.5, 17.5]) expect(Math.abs(sampleHeight(ground, { x: 30 + r, y: 30 })! - (CONE_TOP - r))).toBeLessThan(0.15);
  });
});

describe("the order (§7.0d answer 13)", () => {
  it("puts Mapterhorn between Lantmäteriet and GLO-30 with its configured template", () => {
    const c = effectiveDemConfig({ MAP_DEM_PROVIDERS: "glo30,mapterhorn,lantmateriet", MAP_DEM_LANTMATERIET_AUTH: "u:p" }, NO_SAVED_DEM_SETTINGS);
    expect(demProvidersFromConfig(c, async () => new Response(null)).map((p) => p.name)).toEqual(["lantmateriet", "mapterhorn", "glo30"]);
  });
});

/**
 * `writePage` and the writer's document-level parts (docs/course-print.md
 * §4.3, §7): operator order (sheet, frame clip, `T_map`, page layer),
 * colour mode, resources shared by many pages, images, page labels,
 * outlines and the `/Measure /GEO` viewport.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, decodePDFRawStream, type PDFObject } from "@cantoo/pdf-lib";
import { describe, expect, it } from "vitest";
import type { PaperFrame } from "../../geo/projection.js";
import { liberation } from "../../render/__tests__/fonts.js";
import { type Pass, makePath } from "../../render/pass-stream.js";
import { pageScene } from "../__fixtures__/pages.js";
import { encodeRgbaPng, luckaPng } from "../__fixtures__/png.js";
import { composePage, writePage } from "../compose.js";
import type { ColourMode } from "../colour.js";
import type { PageInput } from "../page.js";
import { PdfWriter } from "../writer.js";

const fontsDir = fileURLToPath(new URL("../../../fonts/", import.meta.url));
const faces = [
  { family: "liberation-sans" as const, data: new Uint8Array(readFileSync(fontsDir + "LiberationSans-Regular.ttf")) },
  { family: "liberation-sans-narrow" as const, data: new Uint8Array(readFileSync(fontsDir + "LiberationSansNarrow-Regular.ttf")) },
];
const fonts = () => [liberation().sans, liberation().narrow];
/** A 1 × 1 PNG. */
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const geo: PaperFrame = { unitsPerMm: 1000, mapScale: 10000, georeferencing: { crs: { authority: "EPSG", code: 3006, name: "SWEREF99 TM" }, paperOrigin: { x: 500000, y: 6500000 } } };

/** SHA-256 (first 16 hex) of each image-less scene's deterministic PDF on the commit before J5. */
const BASELINE_DIGESTS: Record<string, string> = {
  "page-objects-alpha cmyk": "d78e3fbb79a3e7b1",
  "page-objects-alpha rgb": "7fde054d52e0c823",
  "page-ring cmyk": "ba0091325e18c231",
  "page-ring rgb": "8a4fcd3eaa330017",
  "page-rotated cmyk": "46f1fa4b6750e65a",
  "page-rotated rgb": "b3afcf12d2dcb72c",
  "page-sprint-a4 cmyk": "2a5980f0fead5319",
  "page-sprint-a4 rgb": "d563c84c601df8b4",
};

async function build(inputs: PageInput[], mode: ColourMode = "cmyk"): Promise<Uint8Array> {
  const w = await PdfWriter.create({ faces, deterministic: true, info: { title: "Test · maps" } });
  for (const input of inputs) await writePage(w, composePage(input, fonts()), { mode, images: new Map([[7, PNG]]) });
  return w.save();
}

/** A 4 × 2 baseline JPEG (PIL, quality 90). */
const JPEG_4X2 = Uint8Array.from(atob("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCt8PfB2gf8Iva/8STTf/ASP0HtRRRX9H4r+PP1Z+x5B/yKsN/gj+SP/9k="), (c) => c.charCodeAt(0));

const lookup = <T extends PDFObject>(doc: PDFDocument, o: PDFObject | undefined): T => (o instanceof PDFRef ? doc.context.lookup(o) : o) as T;

function content(doc: PDFDocument, pageIdx: number): string {
  const page = doc.getPage(pageIdx).node;
  const c = page.Contents();
  const streams = c instanceof PDFArray ? c.asArray().map((r) => lookup<PDFRawStream>(doc, r)) : [c as unknown as PDFRawStream];
  return streams.map((s) => new TextDecoder().decode(decodePDFRawStream(s).decode())).join("\n");
}

const withLogo = (input: PageInput): PageInput => ({ ...input, objects: [...input.objects, { id: "logo", anchor: "page", kind: "image", graphicId: 7, x: 10, y: 10, width: 20, height: 10 }] });

describe("writePage", () => {
  it("sheet, frame clip, T_map, map passes, then the page layer under µm → pt", async () => {
    const doc = await PDFDocument.load(await build([pageScene("page-sprint-a4")]));
    const ops = content(doc, 0);
    const sheet = ops.indexOf("0 0 0 0 k 0 0 595.276 841.89 re f");
    const clip = ops.indexOf("28.346 28.346 538.583 785.197 re W n");
    expect(sheet).toBe(0);
    expect(clip).toBeGreaterThan(sheet);
    const mapCm = ops.indexOf(" cm", clip);
    // T_map: 4/3 × µm → pt in the layer unit (10/3 µm, 4.4 µm printed), no rotation, the frame
    // centre (105, 148.5) mm less the origin's move onto the 10 µm grid (≤ 5 µm × 4/3).
    const tMap = ops.slice(clip, mapCm + 3).split("\n").at(-1)!.split(" ");
    expect(tMap.slice(0, 4)).toEqual(["0.012598425", "0", "0", "0.012598425"]);
    expect(Math.abs(Number(tMap[4]) - 297.637795276)).toBeLessThan(5 * (4 / 3) * (72 / 25400));
    expect(Math.abs(Number(tMap[5]) - 420.94488189)).toBeLessThan(5 * (4 / 3) * (72 / 25400));
    // Page layer: page µm in 5 µm units → pt.
    const pageCm = ops.lastIndexOf("0.014173228 0 0 0.014173228 0 0 cm");
    expect(pageCm).toBeGreaterThan(mapCm);
    // The frame clip is restored before the page layer starts.
    expect(ops.slice(mapCm, pageCm)).toMatch(/Q\nQ\nq\n$/);
    expect(ops).toMatch(/\/F\d+ [\d.]+ Tf/);
    expect(ops).toMatch(/\/G\d+ Do/);
  });

  it("a marked-route leg (707, F1) prints as dashes: one subpath per dash, no d operator, in the map layer after black", async () => {
    const base = pageScene("page-ring");
    const items = [{ siteId: "S" }, { siteId: "31" }, { siteId: "32", leg: { style: "marked_route" as const, bends: [{ x: 10, y: 0 }] } }, { siteId: "F" }];
    const routed: PageInput = { ...base, course: { ...base.course, structure: { version: 1, id: "c", orderMode: "ordered", items } } };
    const mapOps = (ops: string) => ops.slice(ops.indexOf(" cm", ops.indexOf(" re W n")), ops.lastIndexOf("0.014173228 0 0 0.014173228 0 0 cm"));
    const plain = mapOps(content(await PDFDocument.load(await build([base])), 0)).split("\n");
    const ops = mapOps(content(await PDFDocument.load(await build([routed])), 0)).split("\n");
    const subpaths = (l: string) => l.match(/ m /g)?.length ?? 0;
    const dashedIn = (lines: string[]) => lines.filter((l) => subpaths(l) >= 3 && l.endsWith(" S Q"));
    // The map's own dashed lines (505, 106) are in both; the route is the one more.
    const route = dashedIn(ops).filter((l) => !plain.includes(l));
    expect(route).toHaveLength(1);
    expect(ops.join("\n")).not.toMatch(/\] [\d.]+ d\b/);
    const at = ops.indexOf(route[0]);
    // 707's 0.35 mm in the map layer's 5 µm unit; purple (the circles' colour), drawn after black.
    expect(ops.slice(0, at).reverse().find((l) => / w( |$)/.test(l))).toMatch(/^70 w/);
    const colour = ops.slice(0, at).reverse().find((l) => / K$/.test(l));
    expect(colour).toBe(ops.find((l) => / K$/.test(l)));
    expect(ops.lastIndexOf("0 0 0 1 K")).toBeLessThan(at);
    expect(ops.lastIndexOf("0 0 0 1 K")).toBeGreaterThan(ops.indexOf(colour!));
  });

  it("a corridor leg (F2, F14: no 705 along it): the band a W* clip round the map passes only, never a course pass; the edge a closed 705 stroke", async () => {
    const base = pageScene("page-ring");
    const corridor = { widthM: 120, edge: true, whiteMm: 4, whiteOpacity: 1 };
    const items = [{ siteId: "S" }, { siteId: "31" }, { siteId: "32", leg: { corridor } }, { siteId: "F" }];
    const withCorridor: PageInput = { ...base, course: { ...base.course, structure: { version: 1, id: "c", orderMode: "ordered", items } } };
    const mapOps = (ops: string) => ops.slice(ops.indexOf(" cm", ops.indexOf(" re W n")), ops.lastIndexOf("0.014173228 0 0 0.014173228 0 0 cm"));
    const plain = mapOps(content(await PDFDocument.load(await build([base])), 0)).split("\n");
    const ops = mapOps(content(await PDFDocument.load(await build([withCorridor])), 0)).split("\n");
    expect(plain.some((l) => l.endsWith("W* n"))).toBe(false);
    // The band: each mask a `q <frame + band rings> W* n … Q` block — the frame, the band's outer ring and its hole.
    const clips = ops.filter((l) => l.endsWith("W* n"));
    expect(clips.length).toBeGreaterThan(0);
    for (const c of clips) expect(c.match(/ m /g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    // Course strokes (the circles' and legs' purple, 705's 70 w in 5 µm units) are never inside a clip block.
    const purple = ops.find((l) => / K$/.test(l))!;
    let inClip = false, colour = "", masked = 0, unmasked = 0;
    ops.forEach((l, i) => {
      if (l.endsWith("W* n") && ops[i - 1] === "q") inClip = true;
      else if (l === "Q" && inClip) inClip = false;
      if (/ K$/.test(l)) colour = l;
      if (/ S Q$/.test(l) || / S$/.test(l)) {
        if (inClip) masked++;
        if (colour === purple) expect(inClip, `a purple stroke inside the band's clip: ${l.slice(0, 60)}`).toBe(false);
        if (colour === purple) unmasked++;
      }
    });
    expect(masked).toBeGreaterThan(0);
    expect(unmasked).toBeGreaterThan(0);
    // The edge: one more closed stroke than the plain page, in the circles' purple at 705's width.
    const edges = ops.filter((l) => !plain.includes(l) && l.endsWith(" h S Q"));
    expect(edges).toHaveLength(1);
    const at = ops.indexOf(edges[0]);
    expect(ops.slice(0, at).reverse().find((l) => / K$/.test(l))).toBe(purple);
    expect(ops.slice(0, at).reverse().find((l) => / w( |$)/.test(l))).toMatch(/^70 w/);
    // F14: no 705 along the corridor leg — one open purple stroke fewer than the plain page (31 → 32 gone).
    const openPurple = (lines: string[]) => {
      let c = "", n = 0;
      for (const l of lines) {
        if (/ K$/.test(l)) c = l;
        if ((/ S Q$/.test(l) || / S$/.test(l)) && !/ h S( Q)?$/.test(l) && c === purple) n++;
      }
      return n;
    };
    expect(openPurple(plain)).toBeGreaterThan(0);
    expect(openPurple(ops)).toBe(openPurple(plain) - 1);
  });

  it("a translucent corridor band (J13): no W* clip; one white fill under an ExtGState in a page group; an opaque one has neither", async () => {
    const base = pageScene("page-ring");
    const page = (whiteOpacity: number): PageInput => ({ ...base, course: { ...base.course, structure: { version: 1, id: "c", orderMode: "ordered", items: [{ siteId: "S" }, { siteId: "31" }, { siteId: "32", leg: { corridor: { widthM: 120, edge: true, whiteMm: 4, whiteOpacity } } }, { siteId: "F" }] } } });
    const half = await PDFDocument.load(await build([page(0.5)]));
    const opaque = await PDFDocument.load(await build([page(1)]));
    const ops = content(half, 0);
    expect(ops.split("\n").some((l) => l.endsWith("W* n"))).toBe(false);
    expect(content(opaque, 0).split("\n").some((l) => l.endsWith("W* n"))).toBe(true);
    expect(ops).toMatch(/\/GS\d+ gs/);
    expect(content(opaque, 0)).not.toMatch(/\/GS\d+ gs/);
    expect(half.getPage(0).node.get(PDFName.of("Group"))).toBeDefined();
    expect(opaque.getPage(0).node.get(PDFName.of("Group"))).toBeUndefined();
  });

  it("a narrow edged corridor (F19): round-capped open edge pieces ending on the opened circles; the circles drawn open", async () => {
    // 40 m at 1:10 000 = 4 mm: h 2 < R 3.75, so 31 and 32 open towards the leg and the edge ends on them.
    const base = pageScene("page-ring");
    const corridor = { widthM: 40, edge: true, whiteMm: 4, whiteOpacity: 1 };
    const items = [{ siteId: "S" }, { siteId: "31" }, { siteId: "32", leg: { corridor } }, { siteId: "F" }];
    const withCorridor: PageInput = { ...base, course: { ...base.course, structure: { version: 1, id: "c", orderMode: "ordered", items } } };
    const mapOps = (ops: string) => ops.slice(ops.indexOf(" cm", ops.indexOf(" re W n")), ops.lastIndexOf("0.014173228 0 0 0.014173228 0 0 cm"));
    const plain = mapOps(content(await PDFDocument.load(await build([base])), 0)).split("\n");
    const ops = mapOps(content(await PDFDocument.load(await build([withCorridor])), 0)).split("\n");
    const purple = ops.find((l) => / K$/.test(l))!;
    /** Purple strokes by kind, with the line cap in force at each. */
    const strokes = (lines: string[]) => {
      let c = "", cap = "0";
      const out: { line: string; closed: boolean; cap: string }[] = [];
      for (const l of lines) {
        if (/ K$/.test(l)) c = l;
        const j = / (\d) J( |$)/.exec(` ${l}`);
        if (j) cap = j[1];
        if ((/ S Q$/.test(l) || / S$/.test(l)) && c === purple) out.push({ line: l, closed: / h S( Q)?$/.test(l), cap });
      }
      return out;
    };
    const before = strokes(plain), after = strokes(ops);
    expect(before.filter((x) => x.closed).length).toBeGreaterThanOrEqual(2);
    // 31 and 32 are no longer closed circles: each one open arc.
    expect(after.filter((x) => x.closed).length).toBe(before.filter((x) => x.closed).length - 2);
    // The edge: two open pieces, round-capped (1 J), at 705's 70 w; no closed edge.
    const edges = after.filter((x) => !x.closed && !plain.includes(x.line) && x.cap === "1");
    expect(edges).toHaveLength(2);
    for (const e of edges) expect(ops.slice(0, ops.indexOf(e.line)).reverse().find((l) => / w( |$)/.test(l))).toMatch(/^70 w/);
    // Open purple: the 31 → 32 line gone (F14), the two edge pieces and the two opened circles added.
    expect(after.filter((x) => !x.closed).length).toBe(before.filter((x) => !x.closed).length - 1 + 2 + 2);
    // The circles keep their flat caps.
    expect(after.filter((x) => !x.closed && x.cap !== "1").length).toBe(before.filter((x) => !x.closed).length - 1 + 2);
  });

  it("cmyk writes no rg, rgb no k", async () => {
    const cmyk = content(await PDFDocument.load(await build([pageScene("page-ring")], "cmyk")), 0);
    const rgb = content(await PDFDocument.load(await build([pageScene("page-ring")], "rgb")), 0);
    expect(cmyk).not.toMatch(/ (rg|RG)\b/);
    expect(cmyk).toMatch(/ k\b/);
    expect(rgb).not.toMatch(/ (k|K)\b/);
    expect(rgb).toMatch(/ rg\b/);
  });

  it("rotated window: T_map carries −20° (counter-clockwise on the y-up page)", async () => {
    const ops = content(await PDFDocument.load(await build([pageScene("page-rotated")])), 0);
    // 1:1 → 5 µm units.
    const a = (-20 * Math.PI) / 180, s = (5 * 72) / 25400;
    const f = (v: number) => String(Number(v.toFixed(9)));
    expect(ops).toContain(`${f(Math.cos(a) * s)} ${f(Math.sin(a) * s)} ${f(-Math.sin(a) * s)}`);
  });

  it("two pages share one font object, glyph forms and one image XObject", async () => {
    const doc = await PDFDocument.load(await build([withLogo(pageScene("page-sprint-a4")), withLogo(pageScene("page-sprint-a4"))]));
    expect(doc.getPageCount()).toBe(2);
    const res = [0, 1].map((i) => doc.getPage(i).node.Resources()!);
    const fontRefs = res.map((r) => (r.lookup(PDFName.of("Font"), PDFDict).values() as PDFRef[]).map(String).sort());
    expect(fontRefs[0]).toEqual(fontRefs[1]);
    const xo = res.map((r) => r.lookup(PDFName.of("XObject"), PDFDict));
    const refs = xo.map((d) => d.entries().map(([k, v]) => `${k}=${v}`).sort());
    expect(refs[0]).toEqual(refs[1]);
    const im = xo[0].get(PDFName.of("Im0"));
    expect(lookup<PDFRawStream>(doc, im).dict.get(PDFName.of("Subtype"))).toEqual(PDFName.of("Image"));
    // Page µm under the page layer's cm: (10, 10) mm from the top-left, 20 × 10 mm → lower-left (10, 277) mm.
    // J5: an image pass in the page layer's last row, `page:graphics`, in the layer's 5 µm unit: (10, 10) mm from
    // the top-left, 20 × 10 mm → lower-left (10, 277) mm; it is the layer's last painting operator.
    const ops = content(doc, 0);
    expect(ops).toContain("q 4000 0 0 2000 2000 55400 cm /Im0 Do Q");
    expect(ops.trimEnd().split("\n").slice(-2)).toEqual(["q 4000 0 0 2000 2000 55400 cm /Im0 Do Q", "Q"]);
  });

  it("page labels and one outline item per page", async () => {
    const doc = await PDFDocument.load(await build([pageScene("page-ring"), pageScene("page-rotated")]));
    const labels = doc.catalog.lookup(PDFName.of("PageLabels"), PDFDict);
    const nums = labels.lookup(PDFName.of("Nums"), PDFArray).asArray();
    expect(nums.length).toBe(4);
    const outlines = doc.catalog.lookup(PDFName.of("Outlines"), PDFDict);
    expect(outlines.lookup(PDFName.of("Count"), PDFNumber).asNumber()).toBe(2);
    const first = outlines.lookup(PDFName.of("First"), PDFDict);
    expect(first.lookup(PDFName.of("Title"))!.toString()).toContain("FEFF"); // UTF-16 hex string
    expect(first.get(PDFName.of("Next"))).toBeInstanceOf(PDFRef);
  });

  it("a georeferenced frame gets a /Measure /GEO viewport; none without georeferencing", async () => {
    const doc = await PDFDocument.load(await build([{ ...pageScene("page-rotated"), geo }, pageScene("page-ring")]));
    const vp = doc.getPage(0).node.lookup(PDFName.of("VP"), PDFArray);
    const v = vp.lookup(0, PDFDict);
    expect(v.lookup(PDFName.of("BBox"), PDFArray).asArray().map((n) => (n as PDFNumber).asNumber())).toEqual([22.677, 22.677, 317.48, 232.441]);
    const m = v.lookup(PDFName.of("Measure"), PDFDict);
    expect(m.get(PDFName.of("Subtype"))).toEqual(PDFName.of("GEO"));
    const gpts = m.lookup(PDFName.of("GPTS"), PDFArray).asArray().map((n) => (n as PDFNumber).asNumber());
    expect(gpts).toHaveLength(8);
    // SWEREF99 TM easting 500 000 is the central meridian 15° E; northing 6 500 000 ≈ 58.6° N.
    for (let i = 0; i < 8; i += 2) {
      expect(gpts[i]).toBeCloseTo(58.6, 0);
      expect(gpts[i + 1]).toBeCloseTo(15, 1);
    }
    // Rotated: the frame's lower-left and lower-right corners differ in latitude.
    expect(Math.abs(gpts[0] - gpts[6])).toBeGreaterThan(1e-5);
    expect(doc.getPage(1).node.get(PDFName.of("VP"))).toBeUndefined();
  });

  it("deterministic: equal pages give equal bytes", async () => {
    const a = await build([withLogo(pageScene("page-sprint-a4")), pageScene("page-rotated")]);
    const b = await build([withLogo(pageScene("page-sprint-a4")), pageScene("page-rotated")]);
    expect(Array.from(a).join(",")).toBe(Array.from(b).join(","));
  });

  it("image-less pages keep their bytes (J5 baseline, recorded before images became passes)", async () => {
    const { createHash } = await import("node:crypto");
    const digest = async (name: Parameters<typeof pageScene>[0], mode: ColourMode) => createHash("sha256").update(await build([pageScene(name)], mode) as unknown as string).digest("hex").slice(0, 16);
    const got: Record<string, string> = {};
    for (const name of ["page-sprint-a4", "page-ring", "page-rotated", "page-objects-alpha"] as const) {
      for (const mode of ["rgb", "cmyk"] as const) got[`${name} ${mode}`] = await digest(name, mode);
    }
    expect(got).toEqual(BASELINE_DIGESTS);
  });

  it("J5: a PNG with alpha is embedded with an /SMask, an opaque one without; equal bytes are one XObject", async () => {
    const w = await PdfWriter.create({ faces, deterministic: true });
    const lucka = luckaPng(16);
    const opaque = encodeRgbaPng(2, 2, new Uint8Array(12).fill(90), 3);
    const input = { ...pageScene("page-ring"), objects: [
      { id: "a", anchor: "page" as const, kind: "image" as const, graphicId: 1, x: 10, y: 10, width: 10, height: 10 },
      { id: "b", anchor: "page" as const, kind: "image" as const, graphicId: 2, x: 30, y: 10, width: 10, height: 10 },
      { id: "c", anchor: "page" as const, kind: "image" as const, graphicId: 3, x: 50, y: 10, width: 10, height: 10 },
    ] };
    await writePage(w, composePage(input, fonts()), { mode: "cmyk", images: new Map([[1, lucka], [2, opaque], [3, lucka]]) });
    const doc = await PDFDocument.load(await w.save());
    const xo = doc.getPage(0).node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
    expect(xo.keys().map(String).filter((k) => k.startsWith("/Im")).sort()).toEqual(["/Im0", "/Im1"]);
    const dict = (n: string) => lookup<PDFRawStream>(doc, xo.get(PDFName.of(n))).dict;
    expect(dict("Im0").get(PDFName.of("SMask"))).toBeInstanceOf(PDFRef);
    expect(dict("Im1").get(PDFName.of("SMask"))).toBeUndefined();
    expect(content(doc, 0).match(/\/Im0 Do/g)).toHaveLength(2);
  });

  it("M3: a JPEG is /DCTDecode; with its grey alpha a lossless /SMask whose samples are the alpha; equal JPEG + alpha is one XObject, another alpha another", async () => {
    const w = await PdfWriter.create({ faces, deterministic: true });
    const alphaA = encodeRgbaPng(4, 2, Uint8Array.from([0, 64, 128, 255, 255, 200, 100, 10]), 1);
    const alphaB = encodeRgbaPng(4, 2, new Uint8Array(8).fill(77), 1);
    const input = { ...pageScene("page-ring"), objects: [1, 2, 3, 4].map((g, i) => (
      { id: `i${g}`, anchor: "page" as const, kind: "image" as const, graphicId: g, x: 10 + 20 * i, y: 10, width: 10, height: 5 })) };
    const out = await writePage(w, composePage(input, fonts()), {
      mode: "rgb",
      images: new Map([[1, JPEG_4X2], [2, JPEG_4X2], [3, JPEG_4X2], [4, JPEG_4X2]]),
      alphas: new Map([[1, alphaA], [2, alphaA], [3, alphaB]]),
    });
    expect(out.warnings).toEqual([]);
    const doc = await PDFDocument.load(await w.save());
    const xo = doc.getPage(0).node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
    expect(xo.keys().map(String).filter((k) => k.startsWith("/Im")).sort()).toEqual(["/Im0", "/Im1", "/Im2"]);
    const img = (n: string) => lookup<PDFRawStream>(doc, xo.get(PDFName.of(n)));
    const im0 = img("Im0").dict;
    expect(String(im0.get(PDFName.of("Filter")))).toBe("/DCTDecode");
    expect(String(im0.get(PDFName.of("ColorSpace")))).toBe("/DeviceRGB");
    const smask = lookup<PDFRawStream>(doc, im0.get(PDFName.of("SMask")));
    expect(String(smask.dict.get(PDFName.of("ColorSpace")))).toBe("/DeviceGray");
    // Decoded through Flate and the PNG predictor: one filter byte (0) per row, then the alpha.
    const rows = decodePDFRawStream(smask).decode();
    expect(Array.from(rows)).toEqual([0, 0, 64, 128, 255, 0, 255, 200, 100, 10]);
    expect(lookup<PDFRawStream>(doc, img("Im1").dict.get(PDFName.of("SMask"))).dict).toBeDefined();
    // The JPEG with no alpha: no /SMask.
    expect(img("Im2").dict.get(PDFName.of("SMask"))).toBeUndefined();
    expect(content(doc, 0).match(/\/Im0 Do/g)).toHaveLength(2);
  });

  it("M3: a JPEG whose alpha is unreadable or another size is left out (IMAGE_MISSING), never drawn without it", async () => {
    const w = await PdfWriter.create({ faces, deterministic: true });
    const input = { ...pageScene("page-ring"), objects: [1, 2].map((g) => (
      { id: `i${g}`, anchor: "page" as const, kind: "image" as const, graphicId: g, x: 10 * g, y: 10, width: 10, height: 5 })) };
    const out = await writePage(w, composePage(input, fonts()), {
      mode: "rgb",
      images: new Map([[1, JPEG_4X2], [2, JPEG_4X2]]),
      alphas: new Map([[1, Uint8Array.from([1, 2, 3])], [2, encodeRgbaPng(2, 2, new Uint8Array(4), 1)]]),
    });
    expect(out.warnings.filter((m) => m.startsWith("IMAGE_MISSING"))).toHaveLength(2);
    const doc = await PDFDocument.load(await w.save());
    expect(content(doc, 0)).not.toMatch(/\/Im\d+ Do/);
  });

  it("J15: a knockout page image cuts the page image below by a W* clip; its own Do is outside the clip; without it no clip", async () => {
    const opaque = encodeRgbaPng(2, 2, new Uint8Array(12).fill(90), 3);
    const lucka = luckaPng(16);
    const page = (knockout?: boolean) => ({ ...pageScene("page-ring"), objects: [
      { id: "overlay", anchor: "page" as const, kind: "image" as const, graphicId: 1, x: 0, y: 0, width: 100, height: 100 },
      { id: "lucka", anchor: "page" as const, kind: "image" as const, graphicId: 2, x: 40, y: 40, width: 20, height: 20, ...(knockout ? { knockout } : {}) },
    ] });
    const ops = async (knockout?: boolean) => {
      const w = await PdfWriter.create({ faces, deterministic: true });
      await writePage(w, composePage(page(knockout), fonts()), { mode: "cmyk", images: new Map([[1, opaque], [2, lucka]]) });
      return content(await PDFDocument.load(await w.save()), 0);
    };
    const cut = await ops(true);
    // The overlay (Im0) inside `q … W* n … Q`, the lucka (Im1) after the clip is restored.
    expect(cut).toMatch(/W\* n\nq [^\n]* cm \/Im0 Do Q\nQ\n(?:[^\n]*\n)*?q [^\n]* cm \/Im1 Do Q/);
    const plain = await ops(false);
    expect(plain).not.toMatch(/W\* n\nq [^\n]* cm \/Im0/);
    // A translucent overlay is cut the same way: its ExtGState and Do both inside the clip block.
    const w = await PdfWriter.create({ faces, deterministic: true });
    const translucent = { ...page(true), objects: page(true).objects.map((o) => (o.id === "overlay" ? { ...o, opacity: 0.5 } : o)) };
    await writePage(w, composePage(translucent, fonts()), { mode: "cmyk", images: new Map([[1, opaque], [2, lucka]]) });
    const alpha = content(await PDFDocument.load(await w.save()), 0);
    expect(alpha).toMatch(/W\* n\n(?:q\n)?\/GS\d+ gs\nq [^\n]* cm \/Im0 Do Q\nQ\n(?:Q\n)?q [^\n]* cm \/Im1 Do Q/);
  });

  it("an image object without bytes is skipped with a warning", async () => {
    const w = await PdfWriter.create({ faces, deterministic: true });
    const page = composePage({ ...pageScene("page-ring"), objects: [{ id: "x", anchor: "page", kind: "image", graphicId: 99, x: 0, y: 0, width: 5, height: 5 }] }, fonts());
    const { warnings } = await writePage(w, page, { mode: "cmyk" });
    expect(warnings).toEqual(["IMAGE_MISSING: graphic 99 has no image data; not drawn"]);
  });
});

describe("writePage frame culling (C13)", () => {
  it("an object far outside the frame is absent from the content stream; the page is otherwise unchanged", async () => {
    const page = composePage(pageScene("page-sprint-a4"), fonts());
    const stream = page.mapLayer.stream;
    const colour = stream.passes[0].colour;
    const far: Pass = { kind: "fill", rule: "evenodd", colour, path: makePath([9e6, 9e6, 9e6 + 5000, 9e6, 9e6 + 5000, 9e6 + 5000, 9e6, 9e6 + 5000], undefined, true) };
    const withFar = { ...page, mapLayer: { ...page.mapLayer, stream: { ...stream, passes: [far, ...stream.passes], objectIdx: Uint32Array.from([0, ...stream.objectIdx]), symbolIdx: Uint32Array.from([0, ...stream.symbolIdx]), maskIdx: stream.maskIdx && Int32Array.from([-1, ...stream.maskIdx]) } } };
    const write = async (p: typeof page) => {
      const w = await PdfWriter.create({ faces, deterministic: true, info: { title: "t" } });
      await writePage(w, p, { mode: "cmyk" });
      return content(await PDFDocument.load(await w.save()), 0);
    };
    expect(await write(withFar)).toBe(await write(page));
  });
});

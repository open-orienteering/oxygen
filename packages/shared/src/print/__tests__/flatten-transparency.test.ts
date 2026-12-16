/**
 * Flatten transparency (slice M, M4; docs/course-print.md §6.3 "Flatten
 * transparency"): which pages qualify (answer 5), the raster size and its
 * cap, the flat page's structure through `renderCoursePages` with a fake
 * page rasteriser, and that an export with flatten off, or with nothing
 * qualifying, keeps its bytes. The server's poppler binding is tested in
 * the API (`flatten-transparency.test.ts`, `print-flatten-transparency.test.ts`).
 */

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "@cantoo/pdf-lib";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { defaultMapAppearance } from "../../course-maps/schema.js";
import { resolveSheet, type SheetInput } from "../../course-maps/resolve-sheet.js";
import { type ImagePass, type Pass, makePath } from "../../render/pass-stream.js";
import { encodeRgbaPng, luckaPng, stripesPng } from "../__fixtures__/png.js";
import { JPEG_4X2 } from "../__fixtures__/jpeg.js";
import { type PrintFonts, renderCoursePages } from "../course-pages.js";
import { FLATTEN_MAX_PIXELS, flattenPixels, flattenReason } from "../flatten-transparency.js";
import type { ComposedPage } from "../page.js";
import { type PreparedDocument, prepareDocument } from "../prepared-document.js";
import { pngHasAlpha } from "../writer.js";
import { bundledFontsForTest, printDocumentBytes } from "./print-document.js";

// ---- flattenReason on hand-made pages: A4 paper, frame the whole page, map layer at scale ratio 1 ----

const A4 = { widthMm: 210, heightMm: 297 };
const A4_UM2 = 210_000 * 297_000;
/** An image pass placed as a w × h µm box (axis-aligned quad). */
function image(graphicId: number, wUm: number, hUm: number, alpha: Partial<ImagePass> = {}): Pass {
  return { kind: "image", colour: 0, graphicId, quad: [wUm, 0, 0, hUm, 0, 0], ...alpha };
}
const fill = (alpha: Partial<Pass> = {}): Pass => ({ kind: "fill", colour: 0, path: makePath([0, 0, 10, 0, 10, 10], undefined, true), rule: "evenodd", ...alpha }) as Pass;
function page(map: Pass[], pageLayer: Pass[] = [], scaleRatio = 1, frame = { x: 0, y: 0, width: 210_000, height: 297_000 }): ComposedPage {
  return {
    paper: A4,
    frameUm: frame,
    colours: [],
    mapLayer: { stream: { passes: map } as never, transform: { scaleRatio } as never },
    pageLayer: { stream: { passes: pageLayer } as never },
    marksLayer: null,
    images: [],
    geo: null,
    label: "P",
    warnings: [],
  } as ComposedPage;
}
const opaque = () => ({ bytes: true, alpha: false });
// A quarter of A4 exactly, and a little more.
const QUARTER: [number, number] = [105_000, 148_500];
const MORE: [number, number] = [105_000, 149_000];

describe("flattenReason (answer 5, M4)", () => {
  it("a Multiply image over the whole sheet qualifies", () => {
    expect(flattenReason(page([], [image(1, 210_000, 297_000, { blend: "multiply" })]), opaque)).toMatch(/graphic 1 has a blend/);
  });
  it("an opaque large image under a later 50 % pass qualifies, in either layer order", () => {
    expect(flattenReason(page([image(1, ...MORE)], [fill({ opacity: 0.5 })]), opaque)).toMatch(/transparent pass over graphic 1/);
    expect(flattenReason(page([image(1, ...MORE), fill({ opacity: 0.5 })]), opaque)).toMatch(/over graphic 1/);
  });
  it("a large image with no transparency anywhere does not", () => {
    expect(flattenReason(page([image(1, 210_000, 297_000)], [fill()]), opaque)).toBeNull();
  });
  it("transparency on small images only does not", () => {
    expect(flattenReason(page([image(1, 50_000, 50_000, { opacity: 0.5 })], [image(2, 20_000, 20_000, { blend: "multiply" }), fill({ opacity: 0.3 })]), opaque)).toBeNull();
  });
  it("a transparent pass drawn before the large image does not", () => {
    expect(flattenReason(page([fill({ opacity: 0.5 }), image(1, 210_000, 297_000)]), opaque)).toBeNull();
  });
  it("an image of exactly a quarter of the paper is not large", () => {
    expect(flattenReason(page([], [image(1, ...QUARTER, { blend: "multiply" })]), opaque)).toBeNull();
    expect(flattenReason(page([], [image(1, ...MORE, { blend: "multiply" })]), opaque)).not.toBeNull();
    expect(QUARTER[0] * QUARTER[1]).toBe(A4_UM2 / 4);
  });
  it("a map-layer image counts at scaleRatio², at most the frame's area", () => {
    // 100 × 100 mm on the map, printed at ratio 1.5: 150 × 150 mm on paper, over a quarter of A4.
    expect(flattenReason(page([image(1, 100_000, 100_000, { opacity: 0.5 })], [], 1), opaque)).toBeNull();
    expect(flattenReason(page([image(1, 100_000, 100_000, { opacity: 0.5 })], [], 1.5), opaque)).toMatch(/opacity/);
    // A huge map image in a small frame (100 × 100 mm) is capped at the frame: not large.
    expect(flattenReason(page([image(1, 900_000, 900_000, { opacity: 0.5 })], [], 1, { x: 0, y: 0, width: 100_000, height: 100_000 }), opaque)).toBeNull();
  });
  it("an image without bytes never qualifies a page", () => {
    expect(flattenReason(page([], [image(1, 210_000, 297_000, { blend: "multiply" })]), () => undefined)).toBeNull();
    expect(flattenReason(page([], [image(1, 210_000, 297_000, { blend: "multiply" })]), () => ({ bytes: false, alpha: true }))).toBeNull();
  });
  it("an image with an alpha of its own drawn over a large opaque image qualifies; one drawn before it does not", () => {
    const own = (id: number) => (id === 2 ? { bytes: true, alpha: true } : { bytes: true, alpha: false });
    expect(flattenReason(page([image(1, 210_000, 297_000)], [image(2, 20_000, 20_000)]), own)).toMatch(/graphic 2 has its own transparency over graphic 1/);
    expect(flattenReason(page([image(2, 20_000, 20_000), image(1, 210_000, 297_000)]), own)).toBeNull();
  });

  it("a large image with an alpha of its own qualifies (card 3)", () => {
    expect(flattenReason(page([], [image(1, 210_000, 297_000)]), () => ({ bytes: true, alpha: true }))).toMatch(/its own transparency/);
  });
});

describe("flattenPixels", () => {
  it("is round(mm / 25.4 × dpi); A3 at 600 dpi fits the cap", () => {
    expect(flattenPixels(A4, 600)).toEqual({ width: 4961, height: 7016, dpi: 600, capped: false });
    expect(flattenPixels(A4, 300)).toEqual({ width: 2480, height: 3508, dpi: 300, capped: false });
    expect(flattenPixels({ widthMm: 297, heightMm: 420 }, 600).capped).toBe(false);
  });
  it("keeps the long side within cairo's 32 767 px on a long narrow paper", () => {
    const strip = flattenPixels({ widthMm: 2000, heightMm: 100 }, 600);
    expect(strip.capped).toBe(true);
    expect(strip.width).toBeLessThanOrEqual(32_767);
    expect(strip.dpi).toBe(416);
  });

  it("lowers the dpi of a larger page to stay under the cap", () => {
    const a2 = flattenPixels({ widthMm: 420, heightMm: 594 }, 600);
    expect(a2.capped).toBe(true);
    expect(a2.width * a2.height).toBeLessThanOrEqual(FLATTEN_MAX_PIXELS);
    expect(a2.dpi).toBeGreaterThan(400);
    expect(a2.dpi).toBeLessThan(600);
  });
});

describe("pngHasAlpha", () => {
  it("reads the colour type and tRNS from the header", () => {
    expect(pngHasAlpha(luckaPng(8))).toBe(true);
    expect(pngHasAlpha(stripesPng())).toBe(false);
    expect(pngHasAlpha(encodeRgbaPng(1, 1, new Uint8Array([0]), 1))).toBe(false);
    expect(pngHasAlpha(JPEG_4X2)).toBe(false);
  });
});

// ---- the flat page through renderCoursePages ----

/** A baseline-JPEG header of `w × h` (SOI, SOF0, EOI): enough for the writer, which reads the frame header only. */
function fakeJpeg(w: number, h: number): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
}

let doc: PreparedDocument;
let fonts: PrintFonts;
beforeAll(async () => {
  doc = await prepareDocument("flatten", printDocumentBytes);
  fonts = bundledFontsForTest();
});

/** An A5 landscape course sheet, as course-pages.test.ts makes it, with extra page objects. */
function sheet(label: string, objects: SheetInput["objects"] = []): SheetInput {
  const start = { id: "S1", codes: "", name: "Start 1", status: "start", kind: "start", xpos: -30, ypos: -20 };
  const finish = { id: "F1", codes: "", name: "Mål 1", status: "finish", kind: "finish", xpos: 30, ypos: 20 };
  const controls = [{ id: "c31", codes: "31", xpos: -10, ypos: 5 }];
  const { sheet: out } = resolveSheet({
    kind: "course",
    template: {
      paper: "A5", orientation: "landscape", paperWidthMm: null, paperHeightMm: null, printScale: 10000,
      settings: { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 132 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 5 }, appearance: defaultMapAppearance },
      objects: [],
    },
    course: { name: label, lengthM: 1200, climbM: 10, start, finish, classes: [{ name: "H21" }], controls },
    mapScale: 10000, meridianTiltDeg: 0, event: { name: "Test", date: new Date("2026-10-24T00:00:00Z") }, mapName: label,
  });
  return { ...out, objects: [...out.objects, ...objects] };
}
const ART = 7;
const art = { id: "art", anchor: "page" as const, kind: "image" as const, graphicId: ART, x: 0, y: 0, width: 210, height: 148, blend: "multiply" as const };
const graphics = new Map([[ART, { mime: "image/png", data: stripesPng() }]]);

async function pageDict(bytes: Uint8Array, i: number) {
  const pdf = await PDFDocument.load(bytes);
  return { pdf, node: pdf.getPage(i).node };
}
async function content(pdf: PDFDocument, i: number): Promise<string> {
  const c = pdf.getPage(i).node.Contents();
  const streams = c instanceof PDFArray ? c.asArray().map((r) => pdf.context.lookup(r) as PDFRawStream) : [c as unknown as PDFRawStream];
  return streams.map((s) => new TextDecoder().decode(decodePDFRawStream(s).decode())).join("\n");
}

describe("renderCoursePages with flatten (M4)", () => {
  it("writes a qualifying page as one DeviceRGB JPEG, keeps its boxes, label, outline and copies; other pages keep their bytes", async () => {
    const rasterisePage = vi.fn(async (pdf: Uint8Array, w: number, h: number) => {
      const one = await PDFDocument.load(pdf);
      expect(one.getPageCount()).toBe(1);
      // Written in rgb: no CMYK operators on the page fed to the rasteriser.
      expect(await content(one, 0)).not.toMatch(/\bk\b|\bK\b/);
      return fakeJpeg(w, h);
    });
    const sheets = [{ ...sheet("Flat", [art]), copies: 2 }, sheet("Plain")];
    const out = await renderCoursePages({ document: doc, sheets, fonts, graphics, deterministic: true, quality: "draft", flatten: true, rasterisePage });
    expect(out.pageCount).toBe(3);
    expect(rasterisePage).toHaveBeenCalledTimes(1);
    // A5 landscape at Draft's 300 dpi.
    expect(rasterisePage.mock.calls[0].slice(1)).toEqual([2480, 1748, "draft"]);

    const { pdf, node } = await pageDict(out.bytes, 0);
    const res = node.Resources()!;
    const xobjects = res.lookup(PDFName.of("XObject"), PDFDict);
    const keys = xobjects.keys();
    expect(keys).toHaveLength(1);
    const img = xobjects.lookup(keys[0]) as PDFRawStream;
    expect(img.dict.get(PDFName.of("Filter"))).toBe(PDFName.of("DCTDecode"));
    expect(img.dict.get(PDFName.of("ColorSpace"))).toBe(PDFName.of("DeviceRGB"));
    expect(img.dict.get(PDFName.of("SMask"))).toBeUndefined();
    // pdf-lib gives every page empty /Font and /ExtGState dicts: the flat page fills neither.
    expect(res.lookupMaybe(PDFName.of("ExtGState"), PDFDict)?.keys() ?? []).toEqual([]);
    expect(res.lookupMaybe(PDFName.of("Font"), PDFDict)?.keys() ?? []).toEqual([]);
    expect(node.get(PDFName.of("Group"))).toBeUndefined();
    expect(node.get(PDFName.of("TrimBox"))?.toString()).toBe(node.get(PDFName.of("MediaBox"))?.toString());
    expect(await content(pdf, 0)).toMatch(/^q 595\.276 0 0 419\.528 0 0 cm \/\S+ Do Q$/);
    // The copy shares the content; the plain page is vector.
    expect(String(pdf.getPage(1).node.get(PDFName.of("Contents")))).toBe(String(node.get(PDFName.of("Contents"))));
    expect(await content(pdf, 2)).toMatch(/ re W n/);
    expect(pdf.catalog.get(PDFName.of("PageLabels"))).toBeDefined();
    expect(pdf.catalog.get(PDFName.of("Outlines"))).toBeDefined();

    // The plain page alone, flattened or not, is the same file.
    const plainOff = await renderCoursePages({ document: doc, sheets: [sheet("Plain")], fonts, graphics, deterministic: true, quality: "draft" });
    const plainOn = await renderCoursePages({ document: doc, sheets: [sheet("Plain")], fonts, graphics, deterministic: true, quality: "draft", flatten: true, rasterisePage });
    expect(plainOn.bytes).toEqual(plainOff.bytes);
    expect(rasterisePage).toHaveBeenCalledTimes(1);
  });

  it("flatten off gives the bytes of before, and the rasteriser is never called", async () => {
    const rasterisePage = vi.fn();
    const a = await renderCoursePages({ document: doc, sheets: [sheet("Flat", [art])], fonts, graphics, deterministic: true });
    const b = await renderCoursePages({ document: doc, sheets: [sheet("Flat", [art])], fonts, graphics, deterministic: true, flatten: false, rasterisePage });
    expect(b.bytes).toEqual(a.bytes);
    expect(rasterisePage).not.toHaveBeenCalled();
  });

  it("rasterises at the quality's dpi: High and Original at 600", async () => {
    for (const quality of ["high", "original"] as const) {
      const rasterisePage = vi.fn(async (_pdf: Uint8Array, w: number, h: number) => fakeJpeg(w, h));
      await renderCoursePages({ document: doc, sheets: [sheet("Flat", [art])], fonts, graphics, deterministic: true, quality, flatten: true, rasterisePage });
      expect(rasterisePage.mock.calls[0].slice(1)).toEqual([4961, 3496, quality]);
    }
  });

  it("fails the print, naming the page, when the page cannot be flattened", async () => {
    const base = { document: doc, sheets: [sheet("Flat", [art])], fonts, graphics, deterministic: true, quality: "draft" as const, flatten: true };
    await expect(renderCoursePages(base)).rejects.toThrow("Flat: the page could not be flattened: no page rasteriser on this host");
    await expect(renderCoursePages({ ...base, rasterisePage: async () => { throw new Error("pdftocairo timed out"); } })).rejects.toMatchObject({ name: "PrintFlattenError", message: "Flat: the page could not be flattened: pdftocairo timed out" });
    await expect(renderCoursePages({ ...base, rasterisePage: async () => stripesPng() })).rejects.toThrow(/did not answer a JPEG/);
    await expect(renderCoursePages({ ...base, rasterisePage: async () => fakeJpeg(10, 10) })).rejects.toThrow(/the raster is 10×10, not 2480×1748/);
  });
});

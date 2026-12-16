/**
 * Flatten transparency compared as rasters (slice M, M4; docs/course-print.md
 * §6.3, the user's answer 11): a test.ocd A4 sheet under a painted
 * whole-sheet artwork on Multiply (the Lusseloppet shape), flattened, looks
 * like the vector page through `pdftocairo` — also in a `cmyk` export, whose
 * flattened page is the `rgb` page's raster (answer 7). Skipped where
 * poppler or qpdf is missing, required under CI (§9.3).
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { resolveSheet, type SheetInput } from "@oxygen/shared";
import { type PreparedDocument, prepareDocument } from "@oxygen/shared/print";
import { importMapToDocument } from "../import/ocad.js";
import { renderCoursePages } from "../course-maps/pdf-page.js";
import { hasTool, qpdfCheck, rasterisePdf } from "../render/pdf-golden.js";
import { printSheetFor, syntheticCourse } from "./helpers/print-sheet.js";

const tools = (await hasTool("pdftocairo")) && (await hasTool("qpdf"));
const ART = 41;

let doc: PreparedDocument;
let sheet: SheetInput;
let graphics: Map<number, { mime: string; data: Uint8Array }>;

/** A seeded painted artwork, 1000 × 1400, alpha 188–255 with a clear band (print-size.test.ts at half size). */
async function artwork(): Promise<Uint8Array> {
  const w = 1000, h = 1400, px = Buffer.alloc(w * h * 4);
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 15;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    px[i] = 200 + ((x >> 3) % 40) + rnd();
    px[i + 1] = 150 + (y * 80) / h + rnd();
    px[i + 2] = 120 + ((x + y) % 97) / 2 + rnd();
    px[i + 3] = y < 150 ? 0 : 188 + (x * 67) / w;
  }
  return new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
}

beforeAll(async () => {
  const imported = await importMapToDocument(readFileSync(resolve(__dirname, "../../../../e2e/test.ocd")), "test.ocd", "ocad");
  doc = await prepareDocument(imported.documentHash, () => imported.bytes);
  const spec = printSheetFor(doc.header, { paper: { size: "A4", orientation: "portrait" } });
  const frame = (spec.template.settings as { mapFrame: { width: number; height: number } }).mapFrame;
  const ratio = spec.mapScale / spec.printScale;
  const resolved = resolveSheet({
    kind: "course", template: spec.template,
    course: syntheticCourse(spec.centre, { width: frame.width / ratio, height: frame.height / ratio }, spec.mapScale),
    windowCenter: spec.centre, mapScale: spec.mapScale, meridianTiltDeg: 0,
    event: { name: "Flatten", date: new Date(Date.UTC(2026, 11, 13)) }, mapName: "Lucka", courseId: "Lucka",
  }).sheet;
  const art = { id: "art", anchor: "page" as const, kind: "image" as const, graphicId: ART, x: 0, y: 0, width: 210, height: 297, blend: "multiply" as const };
  sheet = { ...resolved, label: "Lucka", objects: [...resolved.objects, art] };
  graphics = new Map([[ART, { mime: "image/png", data: await artwork() }]]);
}, 120_000);

/** Share of pixels whose largest channel difference is over `levels`. */
function offShare(a: { pixels: Uint8Array }, b: { pixels: Uint8Array }, levels: number): number {
  let off = 0;
  for (let i = 0; i < a.pixels.length; i += 4) {
    if (Math.max(Math.abs(a.pixels[i] - b.pixels[i]), Math.abs(a.pixels[i + 1] - b.pixels[i + 1]), Math.abs(a.pixels[i + 2] - b.pixels[i + 2])) > levels) off++;
  }
  return off / (a.pixels.length / 4);
}

describe.skipIf(!tools && !process.env.CI)("a flattened page compared as a raster (M4, answer 11)", () => {
  it("looks like the vector page, in rgb and in cmyk, and passes qpdf --check", async () => {
    const print = (mode: "rgb" | "cmyk", flatten: boolean) => renderCoursePages({ document: doc, sheets: [sheet], graphics, deterministic: true, quality: "high", mode, flatten });
    const vector = await print("rgb", false);
    const flatRgb = await print("rgb", true);
    const flatCmyk = await print("cmyk", true);
    for (const f of [flatRgb, flatCmyk]) {
      expect(await qpdfCheck(f.bytes)).toMatch(/No syntax or stream encoding errors/);
      const text = Buffer.from(f.bytes).toString("latin1");
      expect(text).not.toMatch(/\/SMask|\/DeviceCMYK/);
    }
    // The flattened page is rasterised from the page written in rgb: a cmyk export's flat page is the same file.
    expect(Buffer.from(flatCmyk.bytes).equals(Buffer.from(flatRgb.bytes))).toBe(true);
    // Both supersampled, so thin lines are area-averaged alike (the flat page is a 600 dpi raster scaled down).
    const v = await rasterisePdf(vector.bytes, 420, 594, 4);
    const f = await rasterisePdf(flatRgb.bytes, 420, 594, 4);
    const share = offShare(v, f, 16), far = offShare(v, f, 64);
    console.log(`M4 flatten: vector ${(vector.bytes.length / 1e6).toFixed(2)} MB, flattened at High ${(flatRgb.bytes.length / 1e6).toFixed(2)} MB, ${(share * 100).toFixed(2)} % of pixels off by > 16, ${(far * 100).toFixed(3)} % by > 64`);
    // Measured 2026-12-16 (poppler 24.02): 1.90 % over 16 levels, all of them at line edges (antialiasing and
    // JPEG ringing), none over 32. The budget leaves room for another poppler; a wrong page is off by far more.
    expect(share).toBeLessThan(0.03);
    expect(far).toBeLessThan(0.001);
  }, 180_000);
});

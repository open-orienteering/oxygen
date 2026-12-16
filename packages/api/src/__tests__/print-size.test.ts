/**
 * Encoding by content on a Lusseloppet-like page (M3, docs/course-print.md §6.3 "Encoding by content",
 * the user's answers 1–3 and 11): a painted whole-sheet RGBA artwork on Multiply over the map, written as the
 * route prepares it. At High it is a JPEG with a lossless /SMask, under half of Original's size, and the
 * page rasterised looks the same (answer 11: such pages are compared as rasters, not bytes).
 */
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { PdfWriter, composePage, pageScene, writePage } from "@oxygen/shared/print";
import { printImage } from "../course-maps/graphics.js";
import { bundledPdfFaces } from "../render/fonts.js";
import { goldenFonts } from "../render/golden.js";
import { hasTool, qpdfCheck, rasterisePdf } from "../render/pdf-golden.js";

const ART = 900_001;

/** A seeded painted artwork, 2000 × 2800: soft gradients, brush noise, alpha 188–255 with a clear band. */
async function artwork(): Promise<Uint8Array> {
  const w = 2000, h = 2800, px = Buffer.alloc(w * h * 4);
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 15;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    px[i] = 200 + ((x >> 4) % 40) + rnd();
    px[i + 1] = 150 + ((y * 80) / h) + rnd();
    px[i + 2] = 120 + ((x + y) % 97) / 2 + rnd();
    px[i + 3] = y < 300 ? 0 : 188 + ((x * 67) / w);
  }
  return new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
}

async function pagePdf(art: Uint8Array, quality: "high" | "original"): Promise<Uint8Array> {
  const base = pageScene("page-sprint-a4");
  const input = { ...base, objects: [{ id: "art", anchor: "page" as const, kind: "image" as const, graphicId: ART, x: 0, y: 0, width: base.paper.widthMm, height: base.paper.heightMm, blend: "multiply" as const }] };
  const page = composePage(input as never, await goldenFonts());
  const prepared = await printImage(art, undefined, quality);
  const writer = await PdfWriter.create({ faces: await bundledPdfFaces(), deterministic: true, info: { title: "size" } });
  const out = await writePage(writer, page, { mode: "rgb", images: new Map([[ART, prepared.data]]), alphas: prepared.alpha ? new Map([[ART, prepared.alpha]]) : undefined });
  expect(out.warnings).toEqual([]);
  return writer.save();
}

const tools = (await hasTool("qpdf")) && (await hasTool("pdftocairo"));

describe("a painted whole-sheet artwork (M3)", () => {
  let high: Uint8Array, original: Uint8Array;

  it("High is a JPEG with /SMask under half of Original's size", async () => {
    const art = await artwork();
    high = await pagePdf(art, "high");
    original = await pagePdf(art, "original");
    const text = Buffer.from(high).toString("latin1");
    expect(text).toMatch(/\/DCTDecode/);
    expect(text).toMatch(/\/SMask/);
    expect(Buffer.from(original).toString("latin1")).not.toMatch(/\/DCTDecode/);
    expect(high.length).toBeLessThan(original.length / 2);
  }, 120_000);

  // §9.3: skipped when a tool is missing, required under CI.
  it.skipIf(!tools && !process.env.CI)("High passes qpdf --check and rasterises like Original (answer 11)", async () => {
    expect(await qpdfCheck(high)).toMatch(/No syntax or stream encoding errors/);
    const a = await rasterisePdf(high, 300, 420);
    const b = await rasterisePdf(original, 300, 420);
    let off = 0;
    for (let i = 0; i < a.pixels.length; i += 4) {
      if (Math.max(Math.abs(a.pixels[i] - b.pixels[i]), Math.abs(a.pixels[i + 1] - b.pixels[i + 1]), Math.abs(a.pixels[i + 2] - b.pixels[i + 2])) > 16) off++;
    }
    expect(off / (a.pixels.length / 4)).toBeLessThan(0.02);
  }, 120_000);
});

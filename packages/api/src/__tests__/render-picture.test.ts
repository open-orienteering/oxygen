/** A page as a PNG (docs/course-print.md §8.8). Needs poppler; required under CI. */
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { PdfWriter } from "@oxygen/shared/print";
import { renderBox } from "../course-maps/render-limits.js";
import { LIMITS, pagePng } from "../course-maps/render-picture.js";
import { hasTool } from "../render/pdf-golden.js";

const tool = await hasTool("pdftocairo");
const bytes = LIMITS.bytes;
afterEach(() => {
  LIMITS.bytes = bytes;
});

/** A 100 × 50 mm page: white, its top left quarter black. */
async function onePage(): Promise<Uint8Array> {
  const writer = await PdfWriter.create({ deterministic: true });
  const [w, h] = [(100 * 72) / 25.4, (50 * 72) / 25.4];
  writer.addPage({ widthPt: w, heightPt: h }).addContent(`1 1 1 rg 0 0 ${w} ${h} re f 0 0 0 rg 0 ${h / 2} ${w / 2} ${h / 2} re f`);
  return writer.save();
}
const paper = { widthMm: 100, heightMm: 50 };

async function pixels(png: Uint8Array) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { info, red: (x: number, y: number) => data[(y * info.width + x) * info.channels] };
}

describe.skipIf(!tool && !process.env.CI)("pagePng", () => {
  it("is a PNG of exactly the box, the page's content in place", async () => {
    const box = renderBox(paper, {});
    const { png, dpi, notes } = await pagePng(await onePage(), box);
    const { info, red } = await pixels(png);
    expect([info.width, info.height, dpi, notes]).toEqual([591, 295, 150, []]);
    expect([red(20, 20), red(280, 130), red(310, 20), red(20, 160)]).toEqual([0, 0, 255, 255]);
  }, 60_000);

  it("a region is the same part of the whole page", async () => {
    const pdf = await onePage();
    // 20 mm around the black quarter's corner at (50, 25).
    const { png } = await pagePng(pdf, renderBox(paper, { region: { x: 40, y: 15, width: 20, height: 20 }, dpi: 254 }));
    const { info, red } = await pixels(png);
    expect([info.width, info.height]).toEqual([200, 200]);
    expect([red(90, 90), red(110, 90), red(90, 110), red(110, 110)]).toEqual([0, 255, 255, 255]);
  }, 60_000);

  it("a picture over the limit gets 256 colours, then fewer pixels, and says so; else it fails", async () => {
    const pdf = await onePage();
    const box = renderBox(paper, {});
    LIMITS.bytes = 700;
    const small = await pagePng(pdf, box);
    expect(small.png.byteLength).toBeLessThanOrEqual(700);
    expect(small.notes).toEqual([expect.stringContaining("256 colours")]);
    expect((await sharp(small.png).metadata()).width).toBe(small.widthPx);
    expect(small.dpi).toBeCloseTo((small.widthPx / 100) * 25.4, 0);
    LIMITS.bytes = 10;
    await expect(pagePng(pdf, box)).rejects.toThrow("too large");
  }, 60_000);
});

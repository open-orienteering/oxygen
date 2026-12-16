/**
 * The server's page rasteriser for flatten transparency (slice M, M4;
 * docs/course-print.md §6.3, §8.2): poppler in a child process, the JPEG
 * at exactly the asked size and the quality's settings, a clear error when
 * poppler is missing, and the child killed at the timeout. Skipped where
 * pdftocairo is missing, required under CI (§9.3).
 */

import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { PdfWriter } from "@oxygen/shared/print";
import { FLATTEN_RASTERISER, rasterisePageWithPoppler } from "../course-maps/flatten-transparency.js";
import { hasTool } from "../render/pdf-golden.js";

const tool = await hasTool("pdftocairo");

/** A one-page PDF of `wMm × hMm`: white with a black square in the top-left quarter. */
async function onePage(wMm: number, hMm: number): Promise<Uint8Array> {
  const writer = await PdfWriter.create({ deterministic: true });
  const W = (wMm * 72) / 25.4, H = (hMm * 72) / 25.4;
  const page = writer.addPage({ widthPt: W, heightPt: H });
  page.addContent(`1 1 1 rg 0 0 ${W} ${H} re f 0 0 0 rg 0 ${H / 2} ${W / 2} ${H / 2} re f`);
  return writer.save();
}

describe.skipIf(!tool && !process.env.CI)("rasterisePageWithPoppler (M4)", () => {
  it("answers a baseline JPEG of exactly the asked size, the page's content in place", async () => {
    const pdf = await onePage(210, 148);
    const jpeg = await rasterisePageWithPoppler(pdf, 497, 350, "draft");
    const meta = await sharp(jpeg).metadata();
    expect([meta.format, meta.width, meta.height, meta.channels, meta.isProgressive]).toEqual(["jpeg", 497, 350, 3, false]);
    expect(meta.chromaSubsampling).toBe("4:2:0");
    const { data } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => data[(y * 497 + x) * 3];
    expect(at(50, 50)).toBeLessThan(30);
    expect(at(400, 300)).toBeGreaterThan(225);
  }, 60_000);

  it("uses High's settings at High and at Original", async () => {
    const pdf = await onePage(50, 50);
    for (const q of ["high", "original"] as const) expect((await sharp(await rasterisePageWithPoppler(pdf, 100, 100, q)).metadata()).chromaSubsampling).toBe("4:4:4");
  }, 60_000);

  it("kills the child at the timeout", async () => {
    const pdf = await onePage(420, 594);
    await expect(rasterisePageWithPoppler(pdf, 9933, 14043, "high", 1)).rejects.toThrow("pdftocairo took longer than 1 s");
  }, 60_000);
});

describe("rasterisePageWithPoppler when the child dies", () => {
  it("rejects when the rasteriser is killed by a signal (a crash or the OOM killer), and leaves no directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4-crash-"));
    const script = join(dir, "crash.sh");
    writeFileSync(script, "#!/bin/sh\nkill -SEGV $$\n");
    chmodSync(script, 0o755);
    const was = FLATTEN_RASTERISER.command;
    FLATTEN_RASTERISER.command = script;
    const before = readdirSync(tmpdir()).filter((n) => n.startsWith("oxygen-flatten-")).length;
    try {
      await expect(rasterisePageWithPoppler(new Uint8Array([1]), 10, 10, "high")).rejects.toThrow(`${script} was killed`);
      expect(readdirSync(tmpdir()).filter((n) => n.startsWith("oxygen-flatten-")).length).toBeLessThanOrEqual(before);
    } finally {
      FLATTEN_RASTERISER.command = was;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("rasterisePageWithPoppler without poppler", () => {
  it("says poppler is not installed", async () => {
    const was = FLATTEN_RASTERISER.command;
    FLATTEN_RASTERISER.command = "pdftocairo-not-here";
    try {
      await expect(rasterisePageWithPoppler(new Uint8Array([1]), 10, 10, "high")).rejects.toThrow("pdftocairo-not-here is not installed (poppler-utils)");
    } finally {
      FLATTEN_RASTERISER.command = was;
    }
  });
});

/**
 * The server's page rasteriser for flatten transparency (slice M, M4;
 * docs/course-print.md §6.3 "Flatten transparency", §8.2): poppler's
 * `pdftocairo` renders a one-page PDF the shared composer wrote in `rgb`
 * to an uncompressed TIFF in a temporary directory (in a child process,
 * off the event loop and outside the worker's heap), and sharp encodes it
 * as a baseline JPEG at the quality's settings (§6.3
 * `PRINT_JPEG_QUALITY`; Original uses High's, M4 card 2).
 *
 * Measured (M4 step 1, 4 cores): A4 at 600 dpi about 1 s to raster and
 * 0.5 s to encode, A3 at 600 dpi peaks at about 290 MB in the child.
 * PNG output costs 8× the time, so the raster goes through an uncompressed
 * TIFF (TIFF cannot be written to stdout: libtiff seeks).
 */

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import type { PrintQuality } from "@oxygen/shared/print";
import { PRINT_JPEG_QUALITY } from "./graphics.js";

/** A page that takes longer is killed and the print fails (M4; measured about 1.5 s for A4 at 600 dpi). */
export const FLATTEN_PAGE_TIMEOUT_MS = 120_000;
/** The binary; tests point it elsewhere to prove the missing-binary error. */
export const FLATTEN_RASTERISER = { command: "pdftocairo" };

function run(command: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 2000) stderr += d.toString();
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${command} took longer than ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(err.code === "ENOENT" ? `${command} is not installed (poppler-utils)` : err.message));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else if (!signal) reject(new Error(`${command} failed (exit ${code})${stderr ? `: ${stderr.trim().split("\n")[0]}` : ""}`));
    });
  });
}

/**
 * One page PDF to a JPEG of exactly `widthPx × heightPx` (the shared
 * composer's `rasterisePage`). Throws when poppler is missing, fails or
 * runs past the timeout; the composer turns that into the print's 400.
 */
export async function rasterisePageWithPoppler(
  pdf: Uint8Array,
  widthPx: number,
  heightPx: number,
  quality: PrintQuality,
  timeoutMs = FLATTEN_PAGE_TIMEOUT_MS,
): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "oxygen-flatten-"));
  try {
    const input = join(dir, "page.pdf");
    await writeFile(input, pdf);
    await run(
      FLATTEN_RASTERISER.command,
      ["-tiff", "-tiffcompression", "none", "-singlefile", "-scale-to-x", String(widthPx), "-scale-to-y", String(heightPx), input, join(dir, "page")],
      timeoutMs,
    );
    const raster = await readFile(join(dir, "page.tif"));
    let image = sharp(raster, { limitInputPixels: false }).removeAlpha();
    const meta = await sharp(raster, { limitInputPixels: false }).metadata();
    // pdftocairo can round a side up by a pixel: crop the overrun so the box is exact.
    if ((meta.width ?? 0) > widthPx || (meta.height ?? 0) > heightPx) image = image.extract({ left: 0, top: 0, width: Math.min(widthPx, meta.width!), height: Math.min(heightPx, meta.height!) });
    const q = quality === "draft" ? "draft" : "high";
    const jpeg = await image
      .toColourspace("srgb")
      .jpeg({ quality: PRINT_JPEG_QUALITY[q], chromaSubsampling: q === "high" ? "4:4:4" : "4:2:0", progressive: false, mozjpeg: false, optimiseCoding: true })
      .toBuffer({ resolveWithObject: true });
    if (jpeg.info.width !== widthPx || jpeg.info.height !== heightPx) {
      throw new Error(`pdftocairo made ${jpeg.info.width}×${jpeg.info.height}, not ${widthPx}×${heightPx}`);
    }
    return new Uint8Array(jpeg.data);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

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
 *
 * The child outlives nothing: coreutils `timeout` kills it at the limit
 * even when the print worker that started it was terminated (its own timer
 * dies with it), and directories an earlier run left behind are removed.
 */

import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrintQuality } from "@oxygen/shared/print";
import { PRINT_JPEG_QUALITY } from "./graphics.js";

/** A page that takes longer is killed and the print fails (M4; measured about 1.5 s for A4 at 600 dpi). */
export const FLATTEN_PAGE_TIMEOUT_MS = 120_000;
/** The binary; tests point it elsewhere to prove the missing-binary and crash errors. */
export const FLATTEN_RASTERISER = { command: "pdftocairo" };
const DIR_PREFIX = "oxygen-flatten-";
/** A leftover directory older than this is an earlier run's (a worker terminated mid-page). */
const STALE_DIR_MS = 15 * 60_000;

/** The child's environment: enough to run poppler, nothing of the API's (no database URL, no secrets). */
function childEnv(): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", HOME: tmpdir(), LANG: "C.UTF-8" };
}

/** Runs `command` under coreutils `timeout` (a hard limit that holds without this thread), and a timer of our own. */
function run(command: string, args: string[], timeoutMs: number, dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const hardSeconds = Math.ceil(timeoutMs / 1000) + 5;
    const child = spawn("timeout", ["-s", "KILL", String(hardSeconds), command, ...args], { stdio: ["ignore", "ignore", "pipe"], env: childEnv() });
    let stderr = "";
    let timedOut = false;
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 2000) stderr += d.toString();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      // `timeout` passes TERM on to the command (a KILL here would orphan it).
      child.kill("SIGTERM");
    }, timeoutMs);
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(err.code === "ENOENT" ? "timeout (coreutils) is not installed" : err.message));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      // Never the temp path in a message that reaches the user (the 400's body).
      const detail = stderr.trim().split("\n")[0]?.split(dir).join("…") ?? "";
      if (timedOut || code === 137 || code === 124) reject(new Error(`${command} took longer than ${Math.max(1, Math.round(timeoutMs / 1000))} s`));
      else if (code === 127) reject(new Error(`${command} is not installed (poppler-utils)`));
      else if (signal || (code !== null && code > 128)) reject(new Error(`${command} was killed (${signal ?? `signal ${code! - 128}`})`));
      else reject(new Error(`${command} failed (exit ${code})${detail ? `: ${detail}` : ""}`));
    });
  });
}

/** Removes `oxygen-flatten-*` directories older than `STALE_DIR_MS`: what a terminated worker left. */
async function removeStaleDirs(): Promise<void> {
  const root = tmpdir();
  const names = await readdir(root).catch(() => [] as string[]);
  await Promise.all(
    names
      .filter((n) => n.startsWith(DIR_PREFIX))
      .map(async (n) => {
        const path = join(root, n);
        const info = await stat(path).catch(() => null);
        if (info && Date.now() - info.mtimeMs > STALE_DIR_MS) await rm(path, { recursive: true, force: true }).catch(() => {});
      }),
  );
}

/**
 * The first page of `pdf` as an uncompressed TIFF, for as long as `use`
 * runs. `args` say which pixels (`-scale-to-*`, or `-r -x -y -W -H`).
 * Throws when poppler is missing, fails, is killed or runs past the
 * timeout.
 */
export async function withPopplerTiff<T>(pdf: Uint8Array, args: string[], timeoutMs: number, use: (tiffPath: string) => Promise<T>): Promise<T> {
  await removeStaleDirs();
  const dir = await mkdtemp(join(tmpdir(), DIR_PREFIX));
  try {
    const input = join(dir, "page.pdf");
    await writeFile(input, pdf);
    await run(FLATTEN_RASTERISER.command, ["-tiff", "-tiffcompression", "none", "-singlefile", ...args, input, join(dir, "page")], timeoutMs, dir);
    return await use(join(dir, "page.tif"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * One page PDF to a JPEG of exactly `widthPx × heightPx` (the shared
 * composer's `rasterisePage`). Throws when poppler is missing, fails, is
 * killed or runs past the timeout; the composer turns that into the
 * print's 400.
 */
export async function rasterisePageWithPoppler(
  pdf: Uint8Array,
  widthPx: number,
  heightPx: number,
  quality: PrintQuality,
  timeoutMs = FLATTEN_PAGE_TIMEOUT_MS,
): Promise<Uint8Array> {
  return withPopplerTiff(pdf, ["-scale-to-x", String(widthPx), "-scale-to-y", String(heightPx)], timeoutMs, async (tiff) => {
    const sharp = (await import("sharp")).default;
    // From the file: on Cloud Run /tmp is memory already, so no second copy in this heap.
    const raster = sharp(tiff, { limitInputPixels: false });
    const meta = await raster.metadata();
    let image = raster.removeAlpha();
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
  });
}

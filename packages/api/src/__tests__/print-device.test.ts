/**
 * The device's PDF is the server's (docs/course-print.md §8.6, G16; slice G
 * answer 3): the browser's print worker (`packages/web/src/print/worker.ts`,
 * driven as its main thread drives it — the faces in `lib/map-fonts.ts`'s
 * order, the document's bytes, each graphic as `print.png` serves it) and
 * the server's print worker (`renderCoursePagesInWorker`: `worker_threads`,
 * the bundled faces, resvg) compose the fixture job — every sheet kind, a
 * rotated window, a PNG and two SVG graphics — to the same bytes, both
 * `deterministic` (equal writer options, §8.5).
 *
 * Here because only this package holds both workers: the web package's
 * build type-checks its tests and cannot import API code. The engine and
 * the bundle are `e2e/course-maps.spec.ts`'s comparison against `maps.pdf`.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resetPreparedDocuments } from "@oxygen/shared/print";
import { FIXTURE_HASH, fixtureGraphics, fixturePatchedPrintJob, fixturePrintJob, printDocumentBytes } from "../../../shared/src/print/__tests__/print-job-fixture.js";
import type { PrintJob } from "@oxygen/shared/print";
import { createPrintWorker } from "../../../web/src/print/worker.js";
import type { PrintWorkerResponse } from "../../../web/src/print/protocol.js";
import { rasteriseSvgGraphic } from "../course-maps/pdf-page.js";
import { printAlpha, printImage, printPng } from "../course-maps/graphics.js";
import { printJobGraphics } from "../course-maps/routes.js";
import sharp from "sharp";
import { renderCoursePagesInWorker, resetPrintWorkers } from "../course-maps/print-worker-host.js";

const fontsDir = resolve(__dirname, "../../../shared/fonts");
const face = (file: string): ArrayBuffer => new Uint8Array(readFileSync(resolve(fontsDir, file))).buffer as ArrayBuffer;
const own = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;

/** The browser's worker, its main side answering as `print/client.ts` does: the document by hash, `print.png` per graphic and box. */
async function composeOnDevice(job: PrintJob = fixturePrintJob(), graphicsById: ReadonlyMap<number, { mime: string; data: Uint8Array }> = fixtureGraphics): Promise<{ bytes: Uint8Array; pageCount: number; warnings: string[] }> {
  resetPreparedDocuments();
  return new Promise((done, fail) => {
    const worker = createPrintWorker((msg: PrintWorkerResponse) => {
      if (msg.type === "need") {
        void (async () => {
          let bytes: Uint8Array;
          if (msg.what === "document") {
            expect(msg.hash).toBe(FIXTURE_HASH);
            bytes = printDocumentBytes();
          } else {
            const g = graphicsById.get(msg.graphicId)!;
            // print.png: a PNG as stored or resampled to its box (M2), at `quality=` its prepared image and at `alpha=1`
            // that JPEG's alpha, empty for a 204 (M3); an SVG rasterised by resvg at exactly the asked box (§8.5).
            const ask = msg.ask;
            if (g.mime !== "image/png") bytes = await rasteriseSvgGraphic(g.data, msg.box![0], msg.box![1]);
            else if (ask && "alpha" in ask) bytes = (await printAlpha(g.data, msg.box)) ?? new Uint8Array(0);
            else if (ask && "quality" in ask) bytes = (await printImage(g.data, msg.box, ask.quality)).data;
            else bytes = await printPng(g.data, msg.box);
          }
          worker.handle({ type: "reply", reqId: msg.reqId, bytes: own(bytes) });
        })().catch(fail);
      } else if (msg.type === "done") done({ bytes: new Uint8Array(msg.bytes), pageCount: msg.pageCount, warnings: msg.warnings });
      else if (msg.type === "error") fail(new Error(msg.message));
    });
    worker.handle({
      type: "init",
      faces: [
        { family: "liberation-sans", data: face("LiberationSans-Regular.ttf") },
        { family: "liberation-sans-narrow", data: face("LiberationSansNarrow-Regular.ttf") },
        { family: "liberation-sans", data: face("LiberationSans-Bold.ttf") },
      ],
    });
    worker.handle({ type: "compose", id: 1, job, deterministic: true });
  });
}

afterAll(() => resetPrintWorkers());

describe("the device's PDF is the server's (§8.6)", () => {
  it("M4: the browser's worker answers an error for a flatten job, never an unflattened PDF", async () => {
    await expect(composeOnDevice({ ...fixturePrintJob(), flatten: true })).rejects.toThrow("This host cannot flatten transparency; the server prints this export");
  });

  it("the browser's print worker composes the fixture job to the server print worker's bytes", async () => {
    const job = fixturePrintJob();
    const server = await renderCoursePagesInWorker({
      document: { hash: job.document.hash, bytes: async () => printDocumentBytes() },
      rotationCorrectionDeg: job.document.rotationCorrectionDeg,
      sheets: job.sheets,
      graphics: new Map([...fixtureGraphics].map(([id, g]) => [id, { mime: g.mime, data: g.data }])),
      mode: job.mode,
      info: job.info,
      deterministic: true,
    });
    const device = await composeOnDevice();
    expect(server.warnings).toEqual([]);
    expect(device.warnings).toEqual(server.warnings);
    expect(device.pageCount).toBe(server.pageCount);
    expect(device.pageCount).toBe(6);
    expect(Buffer.from(device.bytes).equals(Buffer.from(server.bytes))).toBe(true);
  }, 120_000);

  it("with the event's patch in the job (G14), the device's bytes are the server's, and not the unpatched ones", async () => {
    const job = fixturePatchedPrintJob();
    const server = await renderCoursePagesInWorker({
      document: { hash: job.document.hash, bytes: async () => printDocumentBytes(), patch: job.document.patch },
      rotationCorrectionDeg: job.document.rotationCorrectionDeg,
      sheets: job.sheets,
      graphics: new Map([...fixtureGraphics].map(([id, g]) => [id, { mime: g.mime, data: g.data }])),
      mode: job.mode,
      info: job.info,
      deterministic: true,
    });
    const device = await composeOnDevice(job);
    expect(server.warnings).toEqual([]);
    expect(device.warnings).toEqual(server.warnings);
    expect(device.pageCount).toBe(server.pageCount);
    expect(Buffer.from(device.bytes).equals(Buffer.from(server.bytes))).toBe(true);
    const unpatched = await composeOnDevice();
    expect(Buffer.from(unpatched.bytes).equals(Buffer.from(device.bytes))).toBe(false);
  }, 120_000);
});

describe("the device's PDF is the server's at every export quality (M2, §8.6)", () => {
  it("draft, high and original: the job's PNG box and SVG density give equal bytes on both sides; Draft differs from High", async () => {
    const meta = await sharp(fixtureGraphics.get(7)!.data).metadata();
    const half: [number, number] = [Math.max(1, Math.floor(meta.width! / 2)), Math.max(1, Math.floor(meta.height! / 2))];
    const out: Record<string, Uint8Array> = {};
    for (const quality of ["draft", "high", "original"] as const) {
      const base = fixturePrintJob();
      const job: PrintJob = { ...base, quality, graphics: base.graphics.map((g) => (g.mime === "image/png" && quality !== "original" ? { ...g, box: half } : g)) };
      const graphics = await printJobGraphics(job, new Map([...fixtureGraphics].map(([id, g]) => [id, { mime: g.mime, data: g.data }])));
      const server = await renderCoursePagesInWorker({
        document: { hash: job.document.hash, bytes: async () => printDocumentBytes() },
        rotationCorrectionDeg: job.document.rotationCorrectionDeg,
        sheets: job.sheets,
        graphics,
        mode: job.mode,
        quality: job.quality,
        info: job.info,
        deterministic: true,
      });
      const device = await composeOnDevice(job);
      expect(device.warnings, quality).toEqual(server.warnings);
      expect(Buffer.from(device.bytes).equals(Buffer.from(server.bytes)), quality).toBe(true);
      out[quality] = server.bytes;
    }
    expect(Buffer.from(out.draft).equals(Buffer.from(out.high))).toBe(false);
  }, 180_000);
});

describe("the device's PDF is the server's with encoding by content (M3, §6.3, §8.6)", () => {
  it("a photo with alpha in place of the fixture's PNG: draft, high and original equal on both sides; High a JPEG with /SMask, Original none", async () => {
    // A seeded painted artwork, 800 × 500, transparent on its left edge.
    const w = 800, h = 500, px = Buffer.alloc(w * h * 4);
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 31;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      px[i] = (x * 255) / w + rnd(); px[i + 1] = (y * 255) / h + rnd(); px[i + 2] = 90 + rnd() * 3; px[i + 3] = x < 60 ? 0 : x < 120 ? 140 : 255;
    }
    const photo = new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
    const graphicsById = new Map([...fixtureGraphics].map(([id, g]) => [id, g.mime === "image/png" ? { mime: g.mime, data: photo } : { mime: g.mime, data: g.data }]));
    const out: Record<string, string> = {};
    for (const quality of ["draft", "high", "original"] as const) {
      const job: PrintJob = { ...fixturePrintJob(), quality };
      const graphics = await printJobGraphics(job, graphicsById);
      const server = await renderCoursePagesInWorker({
        document: { hash: job.document.hash, bytes: async () => printDocumentBytes() },
        rotationCorrectionDeg: job.document.rotationCorrectionDeg,
        sheets: job.sheets,
        graphics,
        mode: job.mode,
        quality: job.quality,
        info: job.info,
        deterministic: true,
      });
      const device = await composeOnDevice(job, graphicsById);
      expect(device.warnings, quality).toEqual(server.warnings);
      expect(Buffer.from(device.bytes).equals(Buffer.from(server.bytes)), quality).toBe(true);
      out[quality] = Buffer.from(server.bytes).toString("latin1");
    }
    expect(out.high).toMatch(/\/DCTDecode/);
    expect(out.draft).toMatch(/\/DCTDecode/);
    expect(out.original).not.toMatch(/\/DCTDecode/);
    expect(out.high.length).toBeLessThan(out.original.length);
  }, 180_000);
});

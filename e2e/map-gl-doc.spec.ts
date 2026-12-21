/**
 * Whole-document WebGL2 load test (docs/map-rendering.md §5.2 / §6.2).
 *
 * `/dev/map-gl-doc` runs the full pipeline on an OCAD file — read →
 * normalise → encode on the page; decode (docs/map-document-format.md) →
 * render bridge → `symbolise` → mesh atlas → buckets → always-resident
 * layers in the worker; upload → visible set → first frame → the visible
 * cells' detail → complete frame on the page — and publishes a
 * `LoadReport` and a `BenchReport` on `window.__mapGlDoc`. This spec feeds
 * it the synthetic `e2e/test.ocd` (and `e2e/test.xmap`) and checks that
 * every stage runs, that the visible set really merges passes into a draw
 * per (colour, kind) (≤ 300 per frame, 04 §9), that the worker and the
 * inline handler agree, that a tiny budget evicts and still draws, that
 * the arena path draws what the per-pass golden path draws, that the
 * document path and the S1 reader path agree, that a native `.oxvm` loads
 * without the OCAD reader, and that the pixels are not blank. Timings are
 * reported as annotations only: headless Chromium draws with SwiftShader,
 * so they are not comparable with the measured budgets.
 */

import { test, expect } from "@playwright/test";
import { PNG } from "pngjs";

interface Scenario {
  frames: number;
  fps: number;
  drawCalls: number;
  maxDrawCalls: number;
  cpuMs: { avg: number };
  maxResidentBytes?: number;
  evictions?: number;
  overBudgetFrames?: number;
}

interface DocWindow {
  __mapGlDoc?: {
    documentBytes?: Uint8Array;
    load?: {
      mode: "source" | "pilot" | "envelope";
      via: "document" | "reader";
      document?: {
        bytes: number;
        headerBytes: number;
        sections: { attrs: number; bboxes: number; geometry: number };
        ms: { decode: number; encode: number; match: number; normalise: number; hash: number };
        hash: string;
        objects: number;
        symbols: number;
        canonicalSymbols: number;
        colours: number;
        native: boolean;
      };
      objects: { total: number; matched: number; proxied: number; dropped: number; coordinates: number };
      passes: number;
      colours: number;
      arena?: {
        worker: boolean;
        detailCells: number;
        largeObjects: number;
        grid: { cols: number; rows: number };
        engine: { drawnCells: number; residentDetail: number; pending: number; overBudget: boolean };
      };
      ms: { total: number; firstFrame: number; complete: number };
      firstFrame: { drawCalls: number };
      completeFrame: { drawCalls: number };
      gpuBytes: number;
      text: { pages: string[]; glyphs: number; missing: number };
      warnings: Record<string, number>;
    };
    bench?: Scenario & { paper1x?: Scenario };
    terrainBench?: {
      field: { width: number; height: number; fieldBytes: number; prepareMs?: { fill: number; normals: number } };
      orbit: TerrainScenario;
      close: TerrainScenario;
    };
    compare?: { fraction: number; differing: number; total: number; target: "canvas" | "fbo" };
    error?: string;
    pick?: {
      seq: number;
      hits: { objectIndex: number; ref: { source: number } | { added: string } | null; code: string | null; type: number; distanceUm: number }[];
      edit?: { selected: number[]; highlighted: number };
    };
  };
  __mapGlDocLines?: () => { sourceIndex: number; code: string; x: number; y: number }[];
}

interface TerrainScenario {
  frames: number;
  seconds: number;
  meshCpuMs: { p50: number; p95: number };
  maxMeshDraws: number;
  drapeRenders: number;
  drapeWallMs?: { p50: number; max: number };
  layers: { role: string; widthPx: number; heightPx: number; ratio: number }[];
  drapeBytes: number;
  maxResidentBytes: number;
}

const notBlank = async (page: import("@playwright/test").Page) => {
  const dataUrl = await page.getByTestId("map-gl-doc-canvas").evaluate((c) => (c as HTMLCanvasElement).toDataURL("image/png"));
  const png = PNG.sync.read(Buffer.from(dataUrl.split(",")[1], "base64"));
  const seen = new Set<number>();
  for (let i = 0; i < png.data.length; i += 4 * 97) seen.add((png.data[i] << 16) | (png.data[i + 1] << 8) | png.data[i + 2]);
  expect(seen.size).toBeGreaterThan(1);
};

test.describe("WebGL2 map backend — whole document", () => {
  for (const mode of ["pilot", "envelope"] as const) {
    test(`loads e2e/test.ocd in ${mode} mode, buckets it, draws the visible set and benchmarks`, async ({ page }, testInfo) => {
      await page.goto(`/dev/map-gl-doc?mode=${mode}&via=reader`);
      await page.getByTestId("map-gl-doc-file").setInputFiles("e2e/test.ocd");

      const canvas = page.getByTestId("map-gl-doc-canvas");
      await expect(canvas).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
      await expect(page.getByTestId("map-gl-doc-error")).toHaveCount(0);

      const load = await page.evaluate(() => (window as unknown as DocWindow).__mapGlDoc?.load);
      expect(load).toBeDefined();
      if (!load) return;
      testInfo.annotations.push({ type: "map-gl-doc", description: JSON.stringify(load) });

      expect(load.objects.total).toBeGreaterThan(0);
      expect(load.objects.matched + load.objects.proxied).toBeGreaterThan(0);
      if (mode === "envelope") {
        // Envelope mode draws every object; nothing but empty geometry may be dropped.
        expect(load.objects.matched + load.objects.proxied + load.objects.dropped).toBe(load.objects.total);
        expect(load.objects.proxied).toBeGreaterThan(0);
      }
      expect(load.passes).toBeGreaterThan(0);
      expect(load.arena?.worker).toBe(true);
      if (mode === "envelope") {
        // Buckets: the fixture's objects span several 50 mm cells; at the fit view every cell's detail is
        // resident, and the complete frame adds it to the first (base layers + large bucket).
        expect(load.arena!.grid.cols * load.arena!.grid.rows).toBeGreaterThan(1);
        expect(load.arena!.detailCells).toBeGreaterThan(0);
        expect(load.completeFrame.drawCalls).toBeGreaterThan(load.firstFrame.drawCalls);
      } else {
        // The pilot family matches only the fixture's long lines: all in the large-object bucket
        // (bounds > 2 × 2 cells), resident from the load, so the first frame is already complete.
        expect(load.arena!.largeObjects).toBeGreaterThan(0);
        expect(load.completeFrame.drawCalls).toBe(load.firstFrame.drawCalls);
      }
      expect(load.arena!.engine.pending).toBe(0);
      expect(load.arena!.engine.overBudget).toBe(false);
      // The visible set is the point: one draw per (colour, kind), well below one per pass, ≤ 300 (04 §9).
      expect(load.completeFrame.drawCalls).toBeLessThan(load.passes);
      expect(load.completeFrame.drawCalls).toBeLessThanOrEqual(300);
      expect(load.gpuBytes).toBeGreaterThan(0);

      await expect(page.getByTestId("map-gl-doc-stats")).toContainText(`passes ${load.passes}`);
      await expect(page.getByTestId("map-gl-doc-arena")).toContainText("with detail");
      await notBlank(page);

      await page.getByTestId("map-gl-doc-bench").click();
      await expect(canvas).toHaveAttribute("data-bench", "done", { timeout: 90_000 });
      const bench = await page.evaluate(() => (window as unknown as DocWindow).__mapGlDoc?.bench);
      expect(bench).toBeDefined();
      if (!bench) return;
      testInfo.annotations.push({ type: "map-gl-doc-bench", description: JSON.stringify(bench) });
      for (const sc of [bench, bench.paper1x!]) {
        expect(sc.frames).toBe(240);
        expect(sc.fps).toBeGreaterThan(0);
        expect(sc.maxDrawCalls).toBeGreaterThan(0);
        expect(sc.maxDrawCalls).toBeLessThanOrEqual(300);
        expect(sc.maxResidentBytes).toBeGreaterThan(0);
      }
      await expect(page.getByTestId("map-gl-doc-bench-result")).toContainText("fps");
    });
  }

  test("terrain=1: the 3D bench drapes the document over a field, re-rendering only when the camera settles (§5.6, H6)", async ({ page }, testInfo) => {
    test.setTimeout(180_000); // 480 software-rendered 3D frames
    // the event budget: the drape may take a third of it, or more on a large canvas (issue 363)
    await page.goto("/dev/map-gl-doc?mode=envelope&terrain=1&budget=30");
    await page.getByTestId("map-gl-doc-file").setInputFiles("e2e/test.ocd");
    const canvas = page.getByTestId("map-gl-doc-canvas");
    await expect(canvas).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
    await page.getByTestId("map-gl-doc-bench").click();
    await expect(canvas).toHaveAttribute("data-bench", "done", { timeout: 120_000 });
    const t = await page.evaluate(() => (window as unknown as DocWindow).__mapGlDoc?.terrainBench);
    const size = await canvas.evaluate((c) => ({ w: (c as HTMLCanvasElement).width, h: (c as HTMLCanvasElement).height }));
    expect(t).toBeDefined();
    if (!t) return;
    testInfo.annotations.push({ type: "map-gl-doc-terrain-bench", description: JSON.stringify(t) });
    expect(t.field.fieldBytes).toBe(t.field.width * t.field.height * 5);
    expect(t.field.prepareMs).toBeDefined(); // prepared in the worker
    for (const sc of [t.orbit, t.close]) {
      expect(sc.frames).toBe(240);
      // the first frame and once after each of the three pauses, plus detail arrivals at most every
      // DRAPE_ARRIVAL_MS (500 ms) while they stream: never once per frame as the camera turns
      expect(sc.drapeRenders).toBeGreaterThanOrEqual(1);
      expect(sc.drapeRenders).toBeLessThanOrEqual(4 + Math.ceil((sc.seconds * 1000) / 500));
      expect(sc.drapeRenders).toBeLessThan(sc.frames / 4);
      expect(sc.maxMeshDraws).toBeGreaterThan(0);
      expect(sc.maxMeshDraws).toBeLessThanOrEqual(7);
      expect(sc.layers.length).toBeGreaterThan(0);
      // the drape's allowance: 3 texels per canvas pixel (at most 16 M), at least the budget's third (issue 363)
      expect(sc.drapeBytes).toBeLessThanOrEqual(Math.max((30 * 1024 * 1024) / 3, Math.min(16_000_000, 3 * size.w * size.h) * (16 / 3)));
      // the budget counts the drape only up to its third (issue 363)
      expect(sc.maxResidentBytes).toBeGreaterThan(Math.min(sc.drapeBytes, (30 * 1024 * 1024) / 3));
    }
    await expect(page.getByTestId("map-gl-doc-terrain-bench-result")).toContainText("bench 3D orbit");
  });

  test("the worker and the inline handler agree; a tiny budget evicts and still draws", async ({ page }, testInfo) => {
    const run = async (query: string, bench: boolean) => {
      await page.goto(`/dev/map-gl-doc?mode=envelope&${query}`);
      await page.getByTestId("map-gl-doc-file").setInputFiles("e2e/test.ocd");
      await expect(page.getByTestId("map-gl-doc-canvas")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
      await expect(page.getByTestId("map-gl-doc-error")).toHaveCount(0);
      if (bench) {
        await page.getByTestId("map-gl-doc-bench").click();
        await expect(page.getByTestId("map-gl-doc-canvas")).toHaveAttribute("data-bench", "done", { timeout: 90_000 });
      }
      return (await page.evaluate(() => (window as unknown as DocWindow).__mapGlDoc))!;
    };
    const worker = await run("worker=1", false);
    const inline = await run("worker=0", false);
    expect(inline.load!.arena!.worker).toBe(false);
    expect(inline.load!.passes).toBe(worker.load!.passes);
    expect(inline.load!.completeFrame.drawCalls).toBe(worker.load!.completeFrame.drawCalls);
    expect(inline.load!.arena!.detailCells).toBe(worker.load!.arena!.detailCells);

    // 0.05 MB is below the always-resident layers alone: the drawn set is kept (reported over budget),
    // everything else is evicted as the bench zooms in and pans.
    const tiny = await run("budget=0.05", true);
    testInfo.annotations.push({ type: "map-gl-doc-tiny-budget", description: JSON.stringify({ load: tiny.load!.arena!.engine, bench: tiny.bench }) });
    expect(tiny.bench!.evictions! + tiny.bench!.paper1x!.evictions!).toBeGreaterThan(0);
    expect(tiny.bench!.overBudgetFrames).toBeGreaterThan(0);
    await notBlank(page);
  });

  test("the arena path draws what the per-pass golden path draws", async ({ page }, testInfo) => {
    // The per-pass path is the one the golden spec checks against the reference raster (§6.2).
    // The canvas target, and an offscreen framebuffer passed as the render target (§5.2 Drawing).
    // test.xmap carries text (MSDF on the arena path, outlines on the per-pass path; §5.2 "Text atlas").
    for (const [mode, target, file] of [["envelope", "canvas", "test.ocd"], ["source", "canvas", "test.ocd"], ["envelope", "fbo", "test.ocd"], ["source", "canvas", "test.xmap"]]) {
      await page.goto(`/dev/map-gl-doc?mode=${mode}&compare=1&target=${target}`);
      await page.getByTestId("map-gl-doc-file").setInputFiles(`e2e/${file}`);
      await page.waitForFunction(() => (window as unknown as DocWindow).__mapGlDoc?.compare || (window as unknown as DocWindow).__mapGlDoc?.error, null, { timeout: 60_000 });
      const cmp = await page.evaluate(() => (window as unknown as DocWindow).__mapGlDoc?.compare);
      testInfo.annotations.push({ type: `map-gl-doc-compare-${file}-${mode}-${target}`, description: JSON.stringify(cmp) });
      expect(cmp).toBeDefined();
      expect(cmp!.target).toBe(target);
      // 04 §9: ≤ 0.5 % of pixels differing beyond the AA tolerance.
      expect(cmp!.fraction).toBeLessThanOrEqual(0.005);
    }
  });

  test("the document path agrees with the reader path and a native .oxvm skips the reader", async ({ page }, testInfo) => {
    const load = async (query: string, file: string | { name: string; mimeType: string; buffer: Buffer }) => {
      await page.goto(`/dev/map-gl-doc?${query}`);
      await page.getByTestId("map-gl-doc-file").setInputFiles(file);
      await expect(page.getByTestId("map-gl-doc-canvas")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
      await expect(page.getByTestId("map-gl-doc-error")).toHaveCount(0);
      const w = await page.evaluate(() => {
        const d = (window as unknown as DocWindow).__mapGlDoc;
        return { load: d?.load, bytes: d?.documentBytes ? Array.from(d.documentBytes) : undefined };
      });
      expect(w.load).toBeDefined();
      return w as { load: NonNullable<DocWindow["__mapGlDoc"]>["load"] & object; bytes?: number[] };
    };

    const viaReader = await load("mode=envelope&via=reader", "e2e/test.ocd");
    expect(viaReader.load.via).toBe("reader");
    expect(viaReader.load.document).toBeUndefined();

    const viaDocument = await load("mode=envelope&via=document", "e2e/test.ocd");
    expect(viaDocument.load.via).toBe("document");
    const doc = viaDocument.load.document!;
    testInfo.annotations.push({ type: "map-document", description: JSON.stringify(doc) });
    expect(doc.native).toBe(false);
    expect(doc.bytes).toBeGreaterThan(doc.headerBytes);
    expect(doc.bytes).toBe(doc.headerBytes + doc.sections.attrs + doc.sections.bboxes + doc.sections.geometry);
    expect(doc.sections.attrs).toBe(doc.objects * 24);
    expect(doc.sections.bboxes).toBe(doc.objects * 16);
    expect(doc.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.symbols).toBeGreaterThan(0);
    expect(doc.colours).toBeGreaterThan(0);
    await expect(page.getByTestId("map-gl-doc-document")).toContainText("decode");
    // Same drawable content as the reader path (envelope draws every non-hidden object).
    expect(viaDocument.load.objects.coordinates).toBe(viaReader.load.objects.coordinates);
    expect(viaDocument.load.objects.matched + viaDocument.load.objects.proxied).toBe(viaReader.load.objects.matched + viaReader.load.objects.proxied);
    expect(viaDocument.load.passes).toBe(viaReader.load.passes);
    expect(viaDocument.bytes).toBeDefined();
    expect(viaDocument.bytes!.length).toBe(doc.bytes);

    // Feed the encoded document back in: no OCAD reader, identical hash and content.
    const native = await load("mode=envelope", { name: "test.oxvm", mimeType: "application/octet-stream", buffer: Buffer.from(viaDocument.bytes!) });
    expect(native.load.via).toBe("document");
    expect(native.load.document!.native).toBe(true);
    expect(native.load.document!.hash).toBe(doc.hash);
    expect(native.load.document!.ms.encode).toBe(0);
    expect(native.load.passes).toBe(viaDocument.load.passes);
    expect(native.load.objects.coordinates).toBe(viaDocument.load.objects.coordinates);
    await expect(page.getByTestId("map-gl-doc-document")).toContainText("native");
  });

  test("source mode draws the fixture through the matcher: canonical where matched, its own definitions otherwise, no proxies", async ({ page }, testInfo) => {
    // Default mode: the OCAD → IR conversion (docs/map-import.md §3.3) plus stages 6–7 (docs/map-symbols.md §8–9) in the browser.
    await page.goto("/dev/map-gl-doc");
    await page.getByTestId("map-gl-doc-file").setInputFiles("e2e/test.ocd");
    await expect(page.getByTestId("map-gl-doc-canvas")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
    await expect(page.getByTestId("map-gl-doc-error")).toHaveCount(0);
    await expect(page.getByTestId("map-gl-doc-stats")).toContainText("proxied 0");
    const load = await page.evaluate(() => (window as unknown as DocWindow).__mapGlDoc?.load);
    expect(load).toBeDefined();
    testInfo.annotations.push({ type: "map-gl-doc-source", description: JSON.stringify({ objects: load!.objects, warnings: load!.document?.warnings }) });
    expect(load!.mode).toBe("source");
    expect(load!.via).toBe("document");
    expect(load!.objects.matched).toBeGreaterThan(0);
    expect(load!.objects.proxied).toBe(0);
    expect(load!.objects.dropped).toBe(0);
    expect(load!.passes).toBeGreaterThan(0);
    expect(load!.document?.warnings ?? {}).not.toHaveProperty("SYMBOL_COLOUR_UNKNOWN");
    expect(load!.document?.warnings ?? {}).not.toHaveProperty("SYMBOL_EMPTY");
    // Stages 6–7 ran: some fixture symbols are drawn from the ISOM library, and the fixture's
    // non-standard colour order is drawn on the IOF colour layers (the default since row I5): the
    // pairs its table orders the other way round are listed as dropped deviations, not as §9.2 conflicts.
    expect(load!.document!.canonicalSymbols).toBeGreaterThan(0);
    expect(load!.document!.canonicalSymbols).toBeLessThan(load!.document!.symbols);
    expect(load!.document!.warnings).toHaveProperty("COLOUR_DEVIATION_DROPPED");
    expect(load!.document!.warnings).not.toHaveProperty("COLOUR_ORDER_CONFLICT");
    expect(load!.document!.warnings).not.toHaveProperty("SYMBOL_UNMATCHED");
    await expect(page.getByTestId("map-gl-doc-document")).toContainText("canonical");
    // Something was drawn: the canvas is not uniformly the paper colour.
    await notBlank(page);
  });

  test("loads the synthetic Mapper fixture e2e/test.xmap client-side without the OCAD reader", async ({ page }, testInfo) => {
    // The OMAP path (docs/map-import.md §3.4): readOmap → omapToDocumentInput → stages 6–8 unchanged.
    await page.goto("/dev/map-gl-doc");
    await page.getByTestId("map-gl-doc-file").setInputFiles("e2e/test.xmap");
    await expect(page.getByTestId("map-gl-doc-canvas")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
    await expect(page.getByTestId("map-gl-doc-error")).toHaveCount(0);
    // The fixture's one dangling-symbol object is drawn as a proxy; its two hidden-symbol objects are not drawn.
    await expect(page.getByTestId("map-gl-doc-stats")).toContainText("proxied 1, dropped 2");
    const load = await page.evaluate(() => (window as unknown as DocWindow).__mapGlDoc?.load);
    expect(load).toBeDefined();
    testInfo.annotations.push({ type: "map-gl-doc-omap", description: JSON.stringify({ objects: load!.objects, warnings: load!.document?.warnings }) });
    expect(load!.mode).toBe("source");
    expect(load!.via).toBe("document");
    expect(load!.document!.native).toBe(false);
    expect(load!.objects.matched).toBe(21);
    expect(load!.objects.proxied).toBe(1);
    expect(load!.objects.dropped).toBe(2);
    expect(load!.passes).toBeGreaterThan(0);
    expect(load!.document!.canonicalSymbols).toBeGreaterThan(0);
    // OMAP-specific normalisation warnings surfaced through the same document header.
    expect(load!.document!.warnings).toHaveProperty("TEMPLATES_DROPPED");
    expect(load!.document!.warnings).toHaveProperty("PARTS_MERGED");
    expect(load!.document!.warnings).toHaveProperty("MISSING_SYMBOL");
    expect(load!.document?.warnings ?? {}).not.toHaveProperty("SYMBOL_COLOUR_UNKNOWN");
    // Its text is drawn from the Latin atlas page only (no Cyrillic in its strings), every glyph found.
    expect(load!.text.pages).toEqual(["latin"]);
    expect(load!.text.glyphs).toBeGreaterThan(0);
    expect(load!.text.missing).toBe(0);
    expect(load!.warnings).not.toHaveProperty("TEXT_ATLAS_MISSING");
    await notBlank(page);
  });

  test("reports a decode error for a file that is not OCAD", async ({ page }) => {
    await page.goto("/dev/map-gl-doc");
    await page.getByTestId("map-gl-doc-file").setInputFiles({ name: "junk.ocd", mimeType: "application/octet-stream", buffer: Buffer.from("not an ocad file") });
    await expect(page.getByTestId("map-gl-doc-error")).toBeVisible({ timeout: 15_000 });
    const err = await page.evaluate(() => (window as unknown as DocWindow).__mapGlDoc?.error);
    expect(err).toBeTruthy();
  });

  // docs/map-rendering.md §5.5 "Document objects" (row G5): the hit-test over the document through the worker,
  // and the selected object highlighted through the edit part, in the frame.
  test("a click on the fixture's path reports its object, and the highlight is in the frame", async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/dev/map-gl-doc?mode=source&pick=1");
    await page.getByTestId("map-gl-doc-file").setInputFiles("e2e/test.ocd");
    const canvas = page.getByTestId("map-gl-doc-canvas");
    await expect(canvas).toHaveAttribute("data-ready", "true", { timeout: 30_000 });

    const lines = () => page.evaluate(() => (window as unknown as DocWindow).__mapGlDocLines!());
    // The canvas runs below the viewport: only points on screen can be clicked.
    const viewport = page.viewportSize()!;
    const onScreen = async (p: { x: number; y: number }) => {
      const box = (await canvas.boundingBox())!;
      return p.x > box.x + 20 && p.x < Math.min(viewport.width, box.x + box.width) - 20 && p.y > box.y + 20 && p.y < Math.min(viewport.height, box.y + box.height) - 20;
    };
    // A Path (505) of the fixture on screen: at its first segment's mid-point it is the topmost object, over an area.
    const all = await lines();
    let path: (typeof all)[number] | undefined;
    for (const l of all) if (!path && l.code.startsWith("505") && (await onScreen(l))) path = l;
    expect(path, JSON.stringify(all)).toBeDefined();
    const source = path!.sourceIndex;
    const pathOf = async () => (await lines()).find((l) => l.sourceIndex === source)!;
    // Zoom in on it (the wheel keeps the point under the cursor).
    await page.mouse.move(path!.x, path!.y);
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -500);
    path = await pathOf();
    expect(await onScreen(path)).toBe(true);

    // The highlight blue (#2563eb) near a client point, from the drawing buffer (preserveDrawingBuffer).
    const blueNear = async (p: { x: number; y: number }, radiusPx: number) => {
      const box = (await canvas.boundingBox())!;
      const dataUrl = await canvas.evaluate((c) => (c as HTMLCanvasElement).toDataURL("image/png"));
      const png = PNG.sync.read(Buffer.from(dataUrl.split(",")[1], "base64"));
      const k = png.width / box.width;
      const cx = Math.round((p.x - box.x) * k), cy = Math.round((p.y - box.y) * k), r = Math.round(radiusPx * k);
      let n = 0;
      for (let y = Math.max(0, cy - r); y <= Math.min(png.height - 1, cy + r); y++) {
        for (let x = Math.max(0, cx - r); x <= Math.min(png.width - 1, cx + r); x++) {
          const i = 4 * (y * png.width + x);
          if (Math.abs(png.data[i] - 0x25) < 40 && Math.abs(png.data[i + 1] - 0x63) < 40 && Math.abs(png.data[i + 2] - 0xeb) < 40) n++;
        }
      }
      return n;
    };
    const pickReport = async (seq: number) => {
      await expect(canvas).toHaveAttribute("data-pick", String(seq), { timeout: 15_000 });
      return (await page.evaluate(() => (window as unknown as DocWindow).__mapGlDoc?.pick))!;
    };

    expect(await blueNear(path, 8), "no highlight before the click").toBe(0);
    await page.mouse.click(path.x, path.y);
    const pick = await pickReport(1);
    // Reports its object: the path on top (by its source index and symbol), the area under it next.
    expect(pick.hits[0], JSON.stringify(pick.hits)).toMatchObject({ ref: { source: path.sourceIndex }, code: path.code, type: 2 });
    expect(pick.hits.length).toBeGreaterThan(1);
    expect(pick.edit).toMatchObject({ selected: [pick.hits[0].objectIndex], highlighted: 1 });
    // The highlight is in the frame: the path's passes redrawn in the highlight colour.
    expect(await blueNear(path, 8), "the highlight around the clicked path").toBeGreaterThan(10);

    // A click on another line moves the highlight there: the path's blue goes.
    let spot: { x: number; y: number } | undefined;
    for (const l of await lines()) if (!spot && l.sourceIndex !== source && Math.hypot(l.x - path.x, l.y - path.y) > 80 && (await onScreen(l))) spot = l;
    // No other line on screen: a point well away from the path.
    spot ??= { x: path.x, y: path.y > viewport.height / 2 ? path.y - 150 : path.y + 150 };
    await page.mouse.click(spot.x, spot.y);
    const second = await pickReport(2);
    expect(second.hits[0]?.ref).not.toEqual({ source });
    await expect.poll(() => blueNear(path, 8)).toBe(0);
  });
});

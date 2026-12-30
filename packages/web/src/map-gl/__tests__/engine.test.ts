import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mapDocument, render } from "@oxygen/shared";
import { MapGlEngine, type Transport } from "../engine";
import { createMapGlWorker, type WorkerReply, type WorkerRequest } from "../worker";
import { CELL_UM, type PreparedPart, type ResidentPart, type VisibleSet, type ViewRect } from "../buckets";
import type { DocumentRenderOptions, InsetBox, MapGlRenderer, TextAtlasImage } from "../renderer";
import { loupeView, type RenderTarget } from "../view";
import { parseTextAtlasPage } from "../text-atlas";
import type { MeshAtlas } from "../mesh-atlas";
import { documentBytes, indexOf, request } from "./course-fixture";
import { vi } from "vitest";
import type { HeightField } from "@oxygen/shared/src/terrain/field/read.js";
import { DRAPE_ARRIVAL_MS, DRAPE_BUDGET_SHARE, DRAPE_MAX_TEXELS, DRAPE_SCREEN_FACTOR, DRAPE_SETTLE_MS } from "../engine";
import { aboveZoomGate } from "../buckets";
import { drapeTextureBytes } from "../renderer";
import type { GraphicTextures } from "../../lib/graphic-textures";
import { assembleTerrainMesh, type TerrainMesh } from "../terrain/mesh";
import type { PreparedField, TerrainFrame } from "../terrain/program";
import type { TerrainLine } from "../terrain/lines";
import type { TerrainLinesPass } from "../renderer";
import { DRAPE_MAX_SIDE, DRAPE_TEXEL_BYTES } from "../terrain/footprint";
import { distanceForPxPerUm, type TerrainCamera } from "../terrain/camera";
import { fieldFromGrid } from "../terrain/synthetic";
import { viewMatrix as twoDMatrix } from "../view";
import { CELL_UM as PATCH_CELL_UM, cell, discSym, documentBytes as patchDocumentBytes, index, moveLine1, patchOf } from "./patch-fixture";

const fontsDir = resolve(import.meta.dirname, "../../../../shared/fonts");
const fontBytes = () => {
  const b = readFileSync(resolve(fontsDir, "LiberationSans-Regular.ttf"));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

/** The pilot scene tiled over a 5 × 5 block of cells. */
function objects(): render.RenderObject[] {
  const out: render.RenderObject[] = [];
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      for (const o of render.pilotScene) {
        const c = Int32Array.from(o.path.coords);
        for (let k = 0; k < c.length; k += 2) { c[k] = Math.round(c[k] * 0.6) + i * CELL_UM; c[k + 1] = Math.round(c[k + 1] * 0.6) + j * CELL_UM; }
        out.push({ ...o, path: { ...o.path, coords: c } });
      }
    }
  }
  return out;
}

/** A renderer that records what the engine asks of it. */
class FakeRenderer {
  parts = new Map<string, PreparedPart>();
  released: string[] = [];
  visibleSets: VisibleSet[] = [];
  textAtlas: TextAtlasImage[][] = [];
  private next = 0;
  atlases: MeshAtlas[] = [];
  setDocument(): void {
    this.parts.clear();
  }
  setAtlas(atlas: MeshAtlas): void {
    this.atlases.push(atlas);
  }
  setTextAtlas(pages: TextAtlasImage[]): void {
    this.textAtlas.push(pages);
  }
  get textAtlasBytes() {
    return this.textAtlas.at(-1)?.reduce((n, p) => n + p.page.width * p.page.height * 4, 0) ?? 0;
  }
  uploadPart(key: string, part: PreparedPart): ResidentPart {
    this.parts.set(key, part);
    const base = { fill: this.next, hatch: this.next, stroke: this.next };
    this.next += 1000;
    return { part, base };
  }
  releasePart(key: string): void {
    this.parts.delete(key);
    this.released.push(key);
  }
  setVisibleSet(vs: VisibleSet): void {
    this.visibleSets.push(vs);
  }
  renderOpts: DocumentRenderOptions[] = [];
  renderViews: ViewRect[] = [];
  renderTargets: (RenderTarget | undefined)[] = [];
  renderDocument(view: ViewRect, opts: DocumentRenderOptions, target?: RenderTarget) {
    this.renderOpts.push(opts);
    this.renderViews.push(view);
    this.renderTargets.push(target);
    return { drawCalls: 1, cpuMs: 0 };
  }
  readonly inset: RenderTarget = { framebuffer: {} as WebGLFramebuffer, width: 0, height: 0 };
  composites: InsetBox[] = [];
  insetReleases = 0;
  insetTarget(size: number): RenderTarget {
    this.inset.width = this.inset.height = size;
    return this.inset;
  }
  compositeInset(box: InsetBox): void {
    this.composites.push(box);
  }
  releaseInset(): void {
    this.insetReleases++;
  }
  get documentBytes() {
    return { arenas: 0, arenasUsed: 0, atlas: 0, text: 0, visibleSet: 0, total: 0 };
  }
  // ---- terrain (§5.6 "Engine API") ----
  /** Every renderer call of a 3D frame, in order. */
  log: string[] = [];
  fields: { header: HeightField["header"]; origin: { x: number; y: number }; prepared: unknown }[] = [];
  drapeRenders: { slot: number; view: ViewRect; opts: DocumentRenderOptions }[] = [];
  terrainFrames: TerrainFrame[] = [];
  drapeSizes: ({ w: number; h: number } | undefined)[] = [];
  private fieldNow: HeightField | null = null;
  private meshNow: TerrainMesh | null = null;
  readonly maxTextureSize = 4096;
  readonly terrain = {
    setField: (field: HeightField, origin: { x: number; y: number }, prepared?: PreparedField) => {
      this.fields.push({ header: field.header, origin, prepared });
      this.fieldNow = field;
      this.meshNow = assembleTerrainMesh(field.header, prepared!.terrain, origin);
      return this.meshNow;
    },
    setOrigin: (origin: { x: number; y: number }) => {
      this.meshNow = assembleTerrainMesh(this.fieldNow!.header, this.meshNow!, origin);
      return this.meshNow;
    },
    clearField: () => {
      this.log.push("clearField");
      this.fieldNow = this.meshNow = null;
    },
  };
  /** Texels per layer above which the fake GPU is out of memory (issue 363). */
  oomAbove = Infinity;
  renderDrape(slot: number, view: ViewRect, opts: DocumentRenderOptions) {
    this.log.push(`drape${slot}`);
    if (view.widthPx * view.heightPx > this.oomAbove) {
      this.drapeSizes[slot] = undefined;
      return { drawCalls: 0, tiles: 0, cpuMs: 0, outOfMemory: true };
    }
    this.drapeRenders.push({ slot, view, opts });
    this.drapeSizes[slot] = { w: view.widthPx, h: view.heightPx };
    return { drawCalls: 3, tiles: 1, cpuMs: 0 };
  }
  drape(slot: number) {
    return this.drapeSizes[slot] ? ({ slot } as unknown as WebGLTexture) : undefined;
  }
  releaseDrapes(from = 0) {
    this.log.push(`release${from}`);
    this.drapeSizes.length = Math.min(this.drapeSizes.length, from);
  }
  get drapeBytes() {
    return this.drapeSizes.reduce((n, d) => n + (d ? drapeTextureBytes(d.w, d.h) : 0), 0);
  }
  readonly drapeScratchBytes = 0;
  readonly terrainLines: (TerrainLinesPass | undefined)[] = [];
  drawTerrain(frame: TerrainFrame, _target?: unknown, lines?: TerrainLinesPass) {
    this.log.push("mesh");
    this.terrainFrames.push(frame);
    this.terrainLines.push(lines);
    return { chunks: 1, culled: 0, triangles: 2, perLevel: [1, 0, 0, 0, 0, 0, 0], draws: 1, matrix: new Float32Array(16), drawCalls: 1, cpuMs: 0 };
  }
}

/** The worker's handler behind a transport whose messages are delivered only when `flush()` runs. */
function manualTransport() {
  const tasks: (() => void)[] = [];
  const posted: WorkerRequest[] = [];
  const t: Transport & { flush(): void; step(n: number): void; posted: WorkerRequest[] } = {
    posted,
    onMessage: undefined,
    terminate: () => undefined,
    post: (msg) => {
      posted.push(msg);
      tasks.push(() => handler.handle(msg));
    },
    flush: () => {
      for (let guard = 0; tasks.length && guard < 10_000; guard++) tasks.shift()!();
    },
    /** Runs the next `n` tasks only (a message handled, a prepare slice, a reply delivered). */
    step: (n) => {
      for (let i = 0; i < n && tasks.length; i++) tasks.shift()!();
    },
  };
  const handler = createMapGlWorker((msg: WorkerReply) => tasks.push(() => t.onMessage?.(msg)), (fn) => tasks.push(fn), 1e9);
  return t;
}

const latin = parseTextAtlasPage(JSON.parse(readFileSync(resolve(fontsDir, "msdf/text-atlas.latin.json"), "utf8")));

async function loaded(budgetBytes: number, textAtlas?: TextAtlasImage[]) {
  const renderer = new FakeRenderer();
  const transport = manualTransport();
  const engine = new MapGlEngine(renderer as unknown as MapGlRenderer, transport, { budgetBytes });
  const p = engine.load({ source: { kind: "objects", objects: objects(), symbols: render.pilotSymbols }, fonts: [{ family: "liberation-sans", bytes: fontBytes() }], textAtlas });
  transport.flush();
  const summary = await p;
  return { renderer, transport, engine, summary };
}

/** A view of one cell's neighbourhood: 0.02 px/µm (above the gate), 500 px ≈ 25 mm. */
const cellView = (col: number, row: number): ViewRect => ({ centreX: (col + 0.5) * CELL_UM, centreY: (row + 0.5) * CELL_UM, pxPerUm: 0.02, widthPx: 500, heightPx: 500 });
const prepares = (t: { posted: WorkerRequest[] }) => t.posted.filter((m) => m.type === "prepare") as Extract<WorkerRequest, { type: "prepare" }>[];

describe("MapGlEngine residency (docs/map-rendering.md §5.2)", () => {
  it("requests the drawn + prefetch cells' detail, uploads it and draws the drawn cells", async () => {
    const { engine, transport, renderer, summary } = await loaded(1 << 30);
    expect(summary.detailCells.length).toBe(25);
    engine.setView(cellView(2, 2));
    expect(prepares(transport).at(-1)!.ids.length).toBe(25); // prefetch margin 2 covers the 5 × 5 block
    transport.flush();
    engine.render({ colour: () => [0, 0, 0] });
    const st = engine.stats();
    expect(st.pending).toBe(0);
    expect(st.drawnCells).toBe(9); // draw margin 1
    expect(st.drawnDetail).toBe(9);
    expect(st.residentDetail).toBe(25);
    expect([...renderer.parts.keys()].filter((k) => k.startsWith("d"))).toHaveLength(25);
  });

  it("never evicts a drawn part: over budget is reported instead", async () => {
    const { engine, transport } = await loaded(1);
    engine.setView(cellView(2, 2));
    transport.flush();
    const st = engine.stats();
    expect(st.overBudget).toBe(true);
    expect(st.drawnDetail).toBe(9);
    expect(st.residentDetail).toBe(9); // the prefetch ring was evicted, the drawn set kept
    expect(st.evictions).toBe(16);
  });

  it("does not re-request the ring the budget just refused while the view stays put", async () => {
    const { engine, transport } = await loaded(1);
    for (let i = 0; i < 5; i++) {
      engine.setView(cellView(2, 2));
      transport.flush();
    }
    expect(prepares(transport)).toHaveLength(1);
    expect(engine.stats().prepareMs).toHaveLength(25); // each cell prepared once
    // A new view sends a new want list.
    engine.setView(cellView(3, 3));
    expect(prepares(transport)).toHaveLength(2);
  });

  it("rebuilds the visible set when the drawn cells change, not when zooming within them", async () => {
    const { engine, transport, renderer } = await loaded(1 << 30);
    engine.setView(cellView(2, 2));
    transport.flush();
    engine.render({ colour: () => [0, 0, 0] });
    const n = renderer.visibleSets.length;
    engine.setView({ ...cellView(2, 2), pxPerUm: 0.021 });
    engine.render({ colour: () => [0, 0, 0] });
    expect(renderer.visibleSets.length).toBe(n);
    engine.setView(cellView(0, 0));
    engine.render({ colour: () => [0, 0, 0] });
    expect(renderer.visibleSets.length).toBe(n + 1);
  });

  it("below the zoom gate draws base parts + large only and cancels the queue", async () => {
    const { engine, transport, renderer } = await loaded(1 << 30);
    engine.setView(cellView(2, 2));
    // Zoom out past the gate before anything arrived: pending cleared, an empty prepare replaces the queue.
    engine.setView({ ...cellView(2, 2), pxPerUm: 1e-4 });
    expect(prepares(transport).at(-1)!.ids).toEqual([]);
    expect(engine.stats().gated).toBe(true);
    expect(engine.stats().pending).toBe(0);
    transport.flush();
    engine.render({ colour: () => [0, 0, 0] });
    const vs = renderer.visibleSets.at(-1)!;
    expect(vs.stroke.draws).toHaveLength(0);
    expect(vs.glyph.draws.length + vs.clips.groups.length).toBe(0);
    expect(vs.fill.draws.length).toBeGreaterThan(0);
  });

  it("skips hidden objects and rebuilds when the hidden set changes", async () => {
    const { engine, transport, renderer } = await loaded(1 << 30);
    engine.setView(cellView(2, 2));
    transport.flush();
    engine.render({ colour: () => [0, 0, 0] });
    const before = renderer.visibleSets.at(-1)!.fill.indices.length;
    engine.setHidden(new Set(Array.from({ length: 5000 }, (_, i) => i)));
    engine.render({ colour: () => [0, 0, 0] });
    const after = renderer.visibleSets.at(-1)!;
    expect(after.fill.indices.length).toBeLessThan(before);
    expect(after.fill.indices.length).toBe(0);
  });

  it("hands the text atlas images to the renderer and the same pages to the worker; their bytes are resident", async () => {
    const image = {} as TexImageSource;
    const { engine, transport, renderer, summary } = await loaded(1 << 30, [{ page: latin, image }]);
    expect(renderer.textAtlas.at(-1)).toEqual([{ page: latin, image }]);
    const load = transport.posted[0] as Extract<WorkerRequest, { type: "load" }>;
    expect(load.textAtlas).toEqual([latin]);
    expect(summary.text.pages).toEqual(["latin"]);
    expect(engine.stats().residentBytes).toBeGreaterThanOrEqual(latin.width * latin.height * 4);
    engine.setView(cellView(2, 2));
    transport.flush();
    engine.render({ colour: () => [0, 0, 0] });
    expect(renderer.visibleSets.at(-1)!.text.draws.length).toBeGreaterThan(0);
  });

  it("without pages: the renderer's atlas is cleared and the worker gets none", async () => {
    const { transport, renderer, summary } = await loaded(1 << 30);
    expect(renderer.textAtlas.at(-1)).toEqual([]);
    expect((transport.posted[0] as Extract<WorkerRequest, { type: "load" }>).textAtlas).toBeUndefined();
    expect(summary.warnings.TEXT_ATLAS_MISSING).toBeGreaterThan(0);
  });
});

describe("MapGlEngine dynamic bucket (docs/map-rendering.md §5.2 Dynamic bucket)", () => {
  async function courseEngine(budgetBytes = 1 << 30) {
    const renderer = new FakeRenderer();
    const transport = manualTransport();
    const engine = new MapGlEngine(renderer as unknown as MapGlRenderer, transport, { budgetBytes });
    const infos: unknown[] = [];
    engine.onCourse = (i) => infos.push(i);
    let changes = 0;
    engine.onChange = () => changes++;
    const p = engine.load({
      source: { kind: "document", bytes: documentBytes(), options: { unmatched: "proxy" } },
      fonts: [{ family: "liberation-sans", bytes: fontBytes() }],
      textAtlas: [{ page: latin, image: {} as ImageBitmap }],
      courseLayer: true,
    });
    transport.flush();
    const summary = await p;
    return { renderer, transport, engine, summary, infos, changes: () => changes };
  }
  const courseParts = (vs: VisibleSet, colour: number) => vs.stroke.draws.filter((d) => d.colour === colour);

  it("uploads the course part, draws it in every visible set (also below the zoom gate) and rebuilds at once", async () => {
    const { engine, transport, renderer, summary, infos, changes } = await courseEngine();
    // Far below the gate: no detail, but the course is always resident.
    engine.setView({ centreX: 30_000, centreY: 30_000, pxPerUm: 0.0001, widthPx: 500, heightPx: 500 });
    engine.render({ colour: () => [0, 0, 0] });
    const before = renderer.visibleSets.length;
    engine.setCourse(request());
    transport.flush();
    expect(renderer.parts.has("C")).toBe(true);
    expect(infos).toHaveLength(1);
    expect(changes()).toBeGreaterThan(0);
    engine.render({ colour: () => [0, 0, 0] });
    expect(renderer.visibleSets.length).toBe(before + 1);
    const lower = indexOf(summary.colourStack!, "purple-lower");
    expect(courseParts(renderer.visibleSets.at(-1)!, lower).length).toBe(1);
    expect(renderer.atlases).toHaveLength(1);
    expect(engine.colours).toBe((infos[0] as { colours: unknown }).colours);
    // The editor's hit index reaches the host with the derivation (§5.5).
    expect((infos[0] as { hit: { refs: unknown[] } | null }).hit?.refs.length).toBeGreaterThan(0);
  });

  const courses = (t: { posted: WorkerRequest[] }) => t.posted.filter((m) => m.type === "course") as Extract<WorkerRequest, { type: "course" }>[];
  const derivedCourses = (info: unknown) => (info as { derivation: { courses: unknown[] } | null }).derivation?.courses.length;

  it("one request in flight, latest wins: the inputs made meanwhile wait, only the last is sent once the reply is in (docs/bugfixes/course-drag-redraw.md)", async () => {
    const { engine, transport, infos } = await courseEngine();
    const before = courses(transport).length;
    const a = request(), b = request({ viewOptions: { labelMode: "code" } }), c = request({ structure: null });
    engine.setCourse(a);
    engine.setCourse(b);
    engine.setCourse(c);
    // A drag's pointer moves: one request reaches the worker, the others only replace the waiting input.
    expect(courses(transport).slice(before).map((m) => m.input)).toEqual([a]);
    transport.flush();
    // A's reply is the latest posted generation, so it is drawn; then C (not B) is sent and drawn.
    expect(courses(transport).slice(before).map((m) => m.input)).toEqual([a, c]);
    expect(infos.map(derivedCourses)).toEqual([1, 0]);
    transport.flush();
    expect(courses(transport).slice(before)).toHaveLength(2);
    // Nothing in flight: the next input goes at once.
    engine.setCourse(a);
    expect(courses(transport).slice(before)).toHaveLength(3);
  });

  it("null counts as an input: it waits like any, and releases the part", async () => {
    const { engine, transport, renderer, infos } = await courseEngine();
    engine.setCourse(request());
    engine.setCourse(null);
    transport.flush();
    expect(courses(transport).at(-1)!.input).toBeNull();
    expect(infos).toHaveLength(2);
    expect((infos[1] as { derivation: unknown }).derivation).toBeNull();
    expect(renderer.parts.has("C")).toBe(false);
    expect(renderer.released).toContain("C");
  });

  it("a stale reply is dropped: a load re-sends the course at once, the reply of the one in flight before it is ignored", async () => {
    const { engine, transport, infos } = await courseEngine();
    engine.setCourse(request());
    const p = engine.load({ source: { kind: "document", bytes: documentBytes(), options: { unmatched: "proxy" } }, fonts: [{ family: "liberation-sans", bytes: fontBytes() }], courseLayer: true });
    expect(transport.posted.slice(-3).map((m) => m.type)).toEqual(["course", "load", "course"]);
    const [stale, current] = courses(transport).slice(-2).map((m) => m.generation);
    expect(current).toBe(stale + 1);
    transport.flush();
    await p;
    // The first reply answered the document the load replaced: only the re-sent one is drawn.
    expect(infos).toHaveLength(1);
    expect(courses(transport).at(-1)!.generation).toBe(current);
  });

  it("an error reply ends the request in flight, so a waiting input is not stuck behind it", async () => {
    const { engine, transport, infos } = await courseEngine();
    const before = courses(transport).length;
    engine.setCourse(request());
    engine.setCourse(request({ structure: null }));
    expect(courses(transport).length).toBe(before + 1);
    transport.onMessage!({ type: "error", message: "course failed" });
    expect(courses(transport).length).toBe(before + 2);
    transport.flush();
    // The first request's reply is now stale; the waiting input's is drawn.
    expect(infos.map(derivedCourses)).toEqual([0]);
  });

  it("a course error names its generation (F20b): it ends that request only, and leaves a load in flight alone", async () => {
    const { engine, transport, infos } = await courseEngine();
    const before = courses(transport).length;
    engine.setCourse(request());
    engine.setCourse(request({ structure: null }));
    const g = courses(transport).at(-1)!.generation;
    let failed: unknown;
    const p = engine.load({ source: { kind: "document", bytes: documentBytes(), options: { unmatched: "proxy" } }, fonts: [{ family: "liberation-sans", bytes: fontBytes() }], courseLayer: true });
    p.catch((e) => (failed = e));
    // The load re-sent the course at g + 1; an error of the overtaken request g ends nothing.
    const current = courses(transport).at(-1)!.generation;
    expect(current).toBe(g + 1);
    transport.onMessage!({ type: "error", message: "course failed", generation: g });
    expect(courses(transport).length).toBe(before + 2);
    // The load re-sent the latest input: nothing waits. Still in flight, a new input waits behind it.
    engine.setCourse(request({ viewOptions: { labelMode: "code" } }));
    expect(courses(transport).length).toBe(before + 2);
    // The matching error ends the request in flight: the waiting input goes, the load still stands.
    transport.onMessage!({ type: "error", message: "course failed", generation: current });
    expect(courses(transport).length).toBe(before + 3);
    transport.flush();
    await p;
    expect(failed).toBeUndefined();
    // The ended request's late reply is stale; only the waiting input's is drawn.
    expect(infos.map(derivedCourses)).toEqual([1]);
  });

  it("a course error of a request no longer in flight is ignored: the one in flight is still drawn", async () => {
    const { engine, transport, infos } = await courseEngine();
    engine.setCourse(request());
    const g = courses(transport).at(-1)!.generation;
    transport.onMessage!({ type: "error", message: "old", generation: g - 1 });
    engine.setCourse(request({ structure: null }));
    // Still one in flight: the second input waits behind it.
    expect(courses(transport).at(-1)!.generation).toBe(g);
    transport.flush();
    expect(infos.map(derivedCourses)).toEqual([1, 0]);
  });

  it("filter regions: the reply's hidden objects join setHidden's, masks reach the visible set, null clears both", async () => {
    const { engine, transport, renderer, summary } = await courseEngine();
    engine.setView({ centreX: 30_000, centreY: 30_000, pxPerUm: 0.02, widthPx: 2000, heightPx: 2000 });
    transport.flush();
    const square = [{ x: 20, y: 5 }, { x: 30, y: 5 }, { x: 30, y: 15 }, { x: 20, y: 15 }];
    const black = indexOf(summary.colourStack!, "black100");
    const draw = () => { engine.render({ colour: () => [0, 0, 0] }); return renderer.visibleSets.at(-1)!; };
    const blackDraws = (vs: VisibleSet) => vs.stroke.draws.filter((d) => d.colour === black);
    expect(blackDraws(draw()).map((d) => d.mask)).toEqual([undefined]);

    engine.setCourse(request({ regions: [{ rings: [square], mode: "clip", symbols: "all" }] }));
    transport.flush();
    const clipped = draw();
    expect(blackDraws(clipped).map((d) => d.mask)).toEqual([0]);
    expect(clipped.filter?.masks).toHaveLength(1);

    const hitLine = async () => {
      const h = engine.hitDocument(25_000, 10_000, 0);
      transport.flush();
      return (await h).map((x) => x.ref);
    };
    expect(await hitLine()).toEqual([{ source: 0 }]);
    engine.setCourse(request({ regions: [{ rings: [square], mode: "hide", symbols: "all" }] }));
    transport.flush();
    expect(blackDraws(draw())).toEqual([]);
    // What a hide region removes is not hit either (§5.5 "Document objects").
    expect(await hitLine()).toEqual([]);
    engine.setHidden(new Set([1]));
    expect(draw().stroke.draws.filter((d) => d.colour !== black && d.mask === undefined).length).toBeGreaterThan(0);

    engine.setHidden(new Set());
    engine.setCourse(null);
    transport.flush();
    const cleared = draw();
    expect(blackDraws(cleared).map((d) => d.mask)).toEqual([undefined]);
    expect(cleared.filter).toBeUndefined();
  });

  it("a page: its part drawn after the course part, the map clipped to the frame, both released on clear (docs/course-layout.md §1)", async () => {
    const { engine, transport, renderer } = await courseEngine();
    engine.setView({ centreX: 30_000, centreY: 30_000, pxPerUm: 0.002, widthPx: 800, heightPx: 800 });
    const frame = { x: 10, y: 10, width: 190, height: 277 };
    const window = { minX: -65, minY: -128.5, width: 190, height: 277 };
    engine.setCourse(request({
      page: { paper: { heightMm: 297 }, frame, window, objects: [
        { id: "t", kind: "text", anchor: "page", x: 105, y: 20, text: "Bana", fontSizeMm: 6, color: "#000000" },
        { id: "w", kind: "rectangle", anchor: "page", x: 150, y: 250, width: 30, height: 20, fillMode: "whiteout" },
      ],
      description: null,
    },
    }));
    transport.flush();
    expect(renderer.parts.has("P")).toBe(true);
    const fixed = engine.stats().residentBytes;
    engine.render({ colour: () => [0, 0, 0] });
    const opts = renderer.renderOpts.at(-1)!;
    const base = opts.pageClip!.fromColour;
    expect(base * 2).toBe(engine.colours.length);
    expect(opts.pageClip!.ringUm).toHaveLength(4);
    const vs = renderer.visibleSets.at(-1)!;
    expect(vs.text.draws.some((d) => d.colour >= base)).toBe(true);
    expect(vs.layers.at(-1)!.colour).toBeGreaterThanOrEqual(base);

    engine.setCourse(request());
    transport.flush();
    expect(renderer.released).toContain("P");
    expect(renderer.parts.has("P")).toBe(false);
    expect(engine.stats().residentBytes).toBeLessThan(fixed);
    engine.render({ colour: () => [0, 0, 0] });
    expect(renderer.renderOpts.at(-1)!.pageClip).toBeUndefined();
  });

  it("the loupe: one more draw of the visible set render built, into the inset target, composited at the box (docs/map-rendering.md §5.5)", async () => {
    const { engine, transport, renderer } = await courseEngine();
    const view = { centreX: 30_000, centreY: 30_000, pxPerUm: 0.002, widthPx: 800, heightPx: 800 };
    engine.setView(view);
    engine.setCourse(request({ page: { paper: { heightMm: 297 }, frame: { x: 10, y: 10, width: 190, height: 277 }, window: { minX: -65, minY: -128.5, width: 190, height: 277 }, objects: [], description: null } }));
    transport.flush();
    const opts = { colour: () => [0, 0, 0] as [number, number, number] };
    engine.render(opts);
    const { rebuilds } = engine.stats();
    const posted = transport.posted.length;
    const draws = renderer.renderViews.length;
    const lv = loupeView(view, { x: 31_000, y: 29_500 }, 2.5, 300);
    engine.renderInset(lv, opts, { x: 250, y: 100, size: 300 });
    expect(renderer.renderViews.length).toBe(draws + 1);
    expect(renderer.renderViews.at(-1)).toEqual(lv);
    expect(renderer.renderTargets.at(-1)).toBe(renderer.inset);
    expect(renderer.inset.width).toBe(300);
    expect(renderer.renderOpts.at(-1)!.pageClip).toEqual(renderer.renderOpts.at(-2)!.pageClip);
    expect(renderer.renderOpts.at(-1)!.pageClip).toBeDefined();
    expect(renderer.composites).toEqual([{ x: 250, y: 100, size: 300 }]);
    // Over the resident visible set: no rebuild, no request to the worker.
    expect(engine.stats().rebuilds).toBe(rebuilds);
    expect(transport.posted.length).toBe(posted);
    engine.releaseInset();
    expect(renderer.insetReleases).toBe(1);
  });

  it("the loupe before the load draws nothing", () => {
    const renderer = new FakeRenderer();
    const engine = new MapGlEngine(renderer as unknown as MapGlRenderer, manualTransport(), {});
    const v = { centreX: 0, centreY: 0, pxPerUm: 0.01, widthPx: 100, heightPx: 100 };
    expect(engine.renderInset(v, { colour: () => [0, 0, 0] }, { x: 0, y: 0, size: 100 })).toEqual({ drawCalls: 0, cpuMs: 0 });
    expect(renderer.renderViews).toHaveLength(0);
    expect(renderer.composites).toHaveLength(0);
  });

  it("a request before the load waits for it; the course counts as fixed bytes", async () => {
    const renderer = new FakeRenderer();
    const transport = manualTransport();
    const engine = new MapGlEngine(renderer as unknown as MapGlRenderer, transport, {});
    engine.setCourse(request({ structure: null }));
    const latest = request();
    engine.setCourse(latest);
    expect(transport.posted).toHaveLength(0);
    const p = engine.load({ source: { kind: "document", bytes: documentBytes(), options: { unmatched: "proxy" } }, fonts: [{ family: "liberation-sans", bytes: fontBytes() }], courseLayer: true });
    // Only the last input made before the load, right after the load message.
    expect(transport.posted.map((m) => m.type)).toEqual(["load", "course"]);
    expect((transport.posted[1] as Extract<WorkerRequest, { type: "course" }>).input).toBe(latest);
    transport.flush();
    await p;
    expect(renderer.parts.has("C")).toBe(true);
    const fixed = engine.stats().residentBytes;
    engine.setCourse(null);
    transport.flush();
    expect(engine.stats().residentBytes).toBeLessThan(fixed);
  });
});

describe("MapGlEngine patch (docs/map-rendering.md §5.2 \"Patch\")", () => {
  /** All five cells of the patch fixture in view, above the gate. */
  const whole: ViewRect = { centreX: 25_000, centreY: 5_000, pxPerUm: 0.02, widthPx: 1500, heightPx: 600 };
  const patchLoad = () => ({ source: { kind: "document" as const, bytes: patchDocumentBytes(), options: { unmatched: "proxy" as const } }, fonts: [], cellUm: PATCH_CELL_UM });
  async function patchEngine(before?: ReturnType<typeof patchOf> | null) {
    const renderer = new FakeRenderer();
    const transport = manualTransport();
    const engine = new MapGlEngine(renderer as unknown as MapGlRenderer, transport, { budgetBytes: 1 << 30 });
    let changes = 0;
    engine.onChange = () => changes++;
    const early = before !== undefined ? engine.setPatch(before) : undefined;
    const p = engine.load(patchLoad());
    transport.flush();
    const summary = await p;
    engine.setView(whole);
    transport.flush();
    engine.render({ colour: () => [0, 0, 0] });
    return { renderer, transport, engine, summary, early, changes: () => changes };
  }
  const strokes = (r: FakeRenderer) => r.visibleSets.at(-1)!.stroke.indices.length;
  const fills = (r: FakeRenderer) => r.visibleSets.at(-1)!.fill.indices.length;
  const loads = (t: { posted: WorkerRequest[] }) => t.posted.filter((m) => m.type === "load").length;
  const patches = (t: { posted: WorkerRequest[] }) => t.posted.filter((m) => m.type === "patch") as Extract<WorkerRequest, { type: "patch" }>[];

  it("a patch before the load goes with it: the first frame hides the object", async () => {
    const plain = await patchEngine();
    const { transport, renderer, early, engine } = await patchEngine(patchOf([{ op: "hide", sourceIndex: 3 }]));
    const load = transport.posted.find((m) => m.type === "load")!;
    expect(load.type === "load" && load.source.kind === "document" && load.source.patch?.ops["hide:3"]).toBeTruthy();
    expect(Array.from((await early!).hidden)).toEqual([index(3)]);
    expect(engine.patchState?.hidden.length).toBe(1);
    expect(fills(renderer)).toBeLessThan(fills(plain.renderer));
    expect(patches(transport)).toHaveLength(0);
  });

  it("a change redraws without reloading: hide skips the object's ranges, the toggle off restores the same visible set", async () => {
    const { engine, transport, renderer, changes } = await patchEngine();
    const before = { strokes: strokes(renderer), fills: fills(renderer) };
    const c0 = changes();
    const done = engine.setPatch(patchOf([{ op: "hide", sourceIndex: 2 }, { op: "hide", sourceIndex: 3 }]));
    transport.flush();
    expect(Array.from((await done).hidden).sort()).toEqual([index(2), index(3)].sort());
    expect(changes()).toBeGreaterThan(c0);
    engine.render({ colour: () => [0, 0, 0] });
    expect(strokes(renderer)).toBeLessThan(before.strokes);
    expect(fills(renderer)).toBeLessThan(before.fills);
    const off = engine.setPatch(null);
    transport.flush();
    await off;
    engine.render({ colour: () => [0, 0, 0] });
    expect({ strokes: strokes(renderer), fills: fills(renderer) }).toEqual(before);
    expect(loads(transport)).toBe(1);
  });

  it("a touched cell's resident detail is swapped in the same reply; a cell that left the detail set is released", async () => {
    const { engine, transport, renderer } = await patchEngine();
    const old0 = renderer.parts.get(`d${cell(0)}`)!;
    expect(old0).toBeDefined();
    engine.setPatch(patchOf([moveLine1(7)]));
    const req = patches(transport).at(-1)!;
    expect(req.detail.sort()).toEqual([0, 1, 3]); // the cells with detail, all resident
    transport.flush();
    const new0 = renderer.parts.get(`d${cell(0)}`)!;
    expect(new0).not.toBe(old0);
    expect(new Float32Array(new0.stroke!.verts)[0]).not.toBe(new Float32Array(old0.stroke!.verts)[0]);
    // Into cell 1: cell 0 has no detail any more and nothing is asked for it.
    engine.setPatch(patchOf([moveLine1(15.5)]));
    transport.flush();
    expect(renderer.parts.has(`d${cell(0)}`)).toBe(false);
    expect(prepares(transport).at(-1)!.ids).not.toContain(cell(0));
    expect(engine.stats().pending).toBe(0);
    expect(loads(transport)).toBe(1);
  });

  it("a touched cell's detail that arrived after the request was sent is dropped and asked for again", async () => {
    const renderer = new FakeRenderer();
    const transport = manualTransport();
    const engine = new MapGlEngine(renderer as unknown as MapGlRenderer, transport, { budgetBytes: 1 << 30 });
    const p = engine.load(patchLoad());
    transport.flush();
    await p;
    // The view's detail is prepared (the worker's slice runs) but not yet delivered when the patch is posted.
    engine.setView(whole);
    transport.step(2);
    engine.setPatch(patchOf([moveLine1(7)]));
    expect(patches(transport).at(-1)!.detail).toEqual([]);
    const asked = prepares(transport).length;
    const uploads: PreparedPart[] = [];
    const upload = renderer.uploadPart.bind(renderer);
    renderer.uploadPart = (key, part) => {
      if (key === `d${cell(0)}`) uploads.push(part);
      return upload(key, part);
    };
    transport.flush();
    // The old part arrived first and was dropped by the reply; the cell was asked for again and came back new.
    expect(prepares(transport).length).toBeGreaterThan(asked);
    expect(prepares(transport).at(-1)!.ids).toContain(cell(0));
    expect(uploads.map((u) => Math.round(new Float32Array(u.stroke!.verts)[0] + engine.summary!.originX))).toEqual([5000, 7000]);
    expect(renderer.parts.get(`d${cell(0)}`)).toBe(uploads[1]);
  });

  it("an upload that throws fails the load instead of leaving it open (issue #376)", async () => {
    const renderer = new FakeRenderer();
    renderer.uploadPart = () => {
      throw new RangeError("Array buffer allocation failed");
    };
    const transport = manualTransport();
    const engine = new MapGlEngine(renderer as unknown as MapGlRenderer, transport, { budgetBytes: 1 << 30 });
    const patched = engine.setPatch(null);
    const load = engine.load(patchLoad());
    transport.flush();
    await expect(load).rejects.toThrow("Array buffer allocation failed");
    await expect(patched).rejects.toThrow("Array buffer allocation failed");
    expect(engine.summary).toBeUndefined();
  });

  it("a reply grows the atlas, replaces the large part and its bytes", async () => {
    const { engine, transport, renderer } = await patchEngine();
    const atlases = renderer.atlases.length;
    engine.setPatch(patchOf([
      { op: "resymbol", sourceIndex: 4, symbol: { patch: "K:1" } },
      { op: "add", id: "00000000-0000-7000-8000-0000000000aa", type: 2, symbol: { doc: 0 }, coords: [[500, 5000], [900, 5000]] },
    ], { "K:1": mapDocument.patchSymbolSchema.parse(discSym("K:1", 1500)) }));
    transport.flush();
    expect(renderer.atlases.length).toBe(atlases + 1);
    expect(renderer.parts.has("L")).toBe(true);
    expect(engine.summary!.bytes.large).toBe(renderer.parts.get("L")!.gpuBytes);
    engine.setPatch(null);
    transport.flush();
    expect(renderer.parts.has("L")).toBe(false);
    expect(engine.summary!.bytes.large).toBe(0);
  });

  it("a reply re-posts the course: its cuts and filter read the effective document", async () => {
    const renderer = new FakeRenderer();
    const transport = manualTransport();
    const engine = new MapGlEngine(renderer as unknown as MapGlRenderer, transport, { budgetBytes: 1 << 30 });
    const p = engine.load({ source: { kind: "document", bytes: documentBytes(), options: { unmatched: "proxy" } }, fonts: [{ family: "liberation-sans", bytes: fontBytes() }], courseLayer: true });
    transport.flush();
    await p;
    engine.setCourse(request());
    transport.flush();
    const courses = transport.posted.filter((m) => m.type === "course").length;
    engine.setPatch(patchOf([{ op: "hide", sourceIndex: 0 }]));
    transport.flush();
    expect(transport.posted.filter((m) => m.type === "course").length).toBe(courses + 1);
  });

  it("a worker error without a generation ends the patch request in flight; the next input is sent", async () => {
    const { engine, transport } = await patchEngine();
    const a = engine.setPatch(patchOf([{ op: "hide", sourceIndex: 1 }]));
    const b = engine.setPatch(patchOf([{ op: "hide", sourceIndex: 2 }]));
    const posted = patches(transport).length;
    transport.onMessage!({ type: "error", message: "worker failed" });
    await expect(a).rejects.toThrow("worker failed");
    expect(patches(transport)).toHaveLength(posted + 1);
    transport.flush();
    expect(Array.from((await b).hidden)).toEqual([index(2)]);
  });

  it("one request in flight, the latest input next; a failed one rejects only its own callers", async () => {
    const { engine, transport } = await patchEngine();
    const before = patches(transport).length;
    const a = engine.setPatch(patchOf([{ op: "hide", sourceIndex: 1 }]));
    const b = engine.setPatch(patchOf([{ op: "hide", sourceIndex: 2 }]));
    const c = engine.setPatch(patchOf([{ op: "hide", sourceIndex: 3 }]));
    expect(patches(transport)).toHaveLength(before + 1);
    transport.flush();
    expect(patches(transport)).toHaveLength(before + 2);
    expect(Array.from((await a).hidden)).toEqual([index(1)]);
    expect(Array.from((await b).hidden)).toEqual([index(3)]);
    expect(Array.from((await c).hidden)).toEqual([index(3)]);
    // The worker throws on a request it cannot apply (a patch op object it cannot read): only that promise rejects.
    const bad = engine.setPatch({ ...patchOf([]), ops: { "hide:1": null } } as unknown as ReturnType<typeof patchOf>);
    transport.flush();
    await expect(bad).rejects.toThrow();
    const ok = engine.setPatch(null);
    transport.flush();
    expect((await ok).hidden.length).toBe(0);
  });
});

describe("MapGlEngine document objects (docs/map-rendering.md §5.5 \"Document objects\")", () => {
  const whole: ViewRect = { centreX: 25_000, centreY: 5_000, pxPerUm: 0.02, widthPx: 1500, heightPx: 600 };
  async function editEngine(opts: { highlight?: [number, number, number]; edit?: Parameters<MapGlEngine["setEdit"]>[0] } = {}) {
    const renderer = new FakeRenderer();
    const transport = manualTransport();
    const engine = new MapGlEngine(renderer as unknown as MapGlRenderer, transport, { budgetBytes: 1 << 30, ...(opts.highlight ? { highlight: opts.highlight } : {}) });
    const infos: unknown[] = [];
    let changes = 0;
    engine.onEdit = (i) => infos.push(i);
    engine.onChange = () => changes++;
    if (opts.edit !== undefined) engine.setEdit(opts.edit);
    const p = engine.load({ source: { kind: "document", bytes: patchDocumentBytes(), options: { unmatched: "proxy" } }, fonts: [], cellUm: PATCH_CELL_UM });
    transport.flush();
    await p;
    engine.setView(whole);
    transport.flush();
    engine.render({ colour: () => [0, 0, 0] });
    return { renderer, transport, engine, infos, changes: () => changes };
  }
  const edits = (t: { posted: WorkerRequest[] }) => t.posted.filter((m) => m.type === "edit") as Extract<WorkerRequest, { type: "edit" }>[];
  const strokes = (r: FakeRenderer) => r.visibleSets.at(-1)!.stroke.indices.length;
  const drawnColours = (r: FakeRenderer) => r.visibleSets.at(-1)!.stroke.draws.map((d) => d.colour);

  it("hitDocument: the worker's hits, topmost first; before the load []", async () => {
    const bare = new MapGlEngine(new FakeRenderer() as unknown as MapGlRenderer, manualTransport());
    expect(await bare.hitDocument(0, 0, 0)).toEqual([]);
    const { engine, transport } = await editEngine();
    const h = engine.hitDocument(5000, 5000, 0);
    transport.flush();
    expect((await h).map((x) => x.ref)).toEqual([{ source: 1 }]);
  });

  it("hitDocument drops objects the engine does not draw: setHidden's and an object under edit's static copy", async () => {
    const { engine, transport } = await editEngine();
    engine.setHidden(new Set([index(1)]));
    const a = engine.hitDocument(5000, 5000, 0);
    transport.flush();
    expect(await a).toEqual([]);
    engine.setHidden(new Set());
    engine.setEdit({ selected: [], draft: { ops: [moveLine1(7)] } });
    transport.flush();
    const b = engine.hitDocument(5000, 5000, 0);
    transport.flush();
    expect(await b).toEqual([]);
  });

  it("several hit-tests in flight are answered by id; a worker error rejects them", async () => {
    const { engine, transport } = await editEngine();
    const a = engine.hitDocument(5000, 5000, 0), b = engine.hitDocument(25_000, 5000, 0);
    transport.flush();
    expect((await a)[0].ref).toEqual({ source: 1 });
    expect((await b)[0].ref).toEqual({ source: 3 });
    const c = engine.hitDocument(5000, 5000, 0);
    transport.onMessage?.({ type: "error", message: "worker died" });
    await expect(c).rejects.toThrow("worker died");
    // One in flight when the engine goes is settled too.
    const d = engine.hitDocument(5000, 5000, 0);
    engine.dispose();
    await expect(d).rejects.toThrow("disposed");
  });

  it("setEdit uploads E, draws it in every visible set with the highlight colour resolved, its bytes fixed", async () => {
    const { engine, transport, renderer, infos } = await editEngine({ highlight: [0.1, 0.2, 0.3] });
    const before = strokes(renderer);
    engine.setEdit({ selected: [{ source: 1 }] });
    transport.flush();
    expect(renderer.parts.has("E")).toBe(true);
    expect(infos.at(-1)).toEqual({ selected: [index(1)], highlighted: 1, issues: [] });
    engine.render({ colour: () => [0, 0, 0] });
    expect(strokes(renderer)).toBeGreaterThan(before);
    expect(drawnColours(renderer).at(-1)).toBe(0xffff);
    const opts = renderer.renderOpts.at(-1)!;
    expect(opts.colour(0xffff)).toEqual([0.1, 0.2, 0.3]);
    expect(opts.colour(1)).toEqual([0, 0, 0]);
    expect(engine.stats().residentBytes).toBeGreaterThan(0);
    engine.setEdit(null);
    transport.flush();
    expect(renderer.parts.has("E")).toBe(false);
    engine.render({ colour: () => [0, 0, 0] });
    expect(strokes(renderer)).toBe(before);
  });

  it("a draft hides its target's static copy through the range table and draws it from E", async () => {
    const { engine, transport, renderer } = await editEngine();
    const plain = renderer.visibleSets.at(-1)!;
    engine.setEdit({ selected: [], draft: { ops: [moveLine1(7)] } });
    transport.flush();
    engine.render({ colour: () => [0, 0, 0] });
    // Same stroke count (the line drawn once, from E), nothing re-prepared: no patch, no load.
    expect(strokes(renderer)).toBe(plain.stroke.indices.length);
    expect(transport.posted.filter((m) => m.type === "patch" || m.type === "load")).toHaveLength(1);
    expect(engine.editState?.selected).toEqual([]);
  });

  it("one edit request in flight, the latest input next; an input before the load goes right after it", async () => {
    const early = await editEngine({ edit: { selected: [{ source: 3 }] } });
    const kinds = early.transport.posted.map((m) => m.type);
    expect(kinds.indexOf("edit")).toBe(kinds.indexOf("load") + 1);
    expect(early.engine.editState?.selected).toEqual([index(3)]);

    const { engine, transport } = await editEngine();
    const n = edits(transport).length;
    engine.setEdit({ selected: [{ source: 1 }] });
    engine.setEdit({ selected: [{ source: 2 }] });
    engine.setEdit({ selected: [{ source: 4 }] });
    expect(edits(transport)).toHaveLength(n + 1);
    transport.flush();
    expect(edits(transport)).toHaveLength(n + 2);
    expect(edits(transport).at(-1)!.input?.selected).toEqual([{ source: 4 }]);
    expect(engine.editState?.selected).toEqual([index(4)]);
  });

  it("an edit error ends that request only; the part stays as it was", async () => {
    const { engine, transport, renderer } = await editEngine();
    engine.setEdit({ selected: [{ source: 1 }] });
    transport.flush();
    const shown = renderer.parts.get("E");
    engine.setEdit({ selected: [{ source: 2 }] });
    const g = edits(transport).at(-1)!.generation;
    engine.setEdit({ selected: [{ source: 4 }] });
    const n = edits(transport).length;
    // The answer to the one in flight is an error: it ends that request, the waiting input is posted.
    transport.onMessage?.({ type: "error", message: "x", edit: g });
    expect(edits(transport)).toHaveLength(n + 1);
    expect(edits(transport).at(-1)!.input?.selected).toEqual([{ source: 4 }]);
    expect(renderer.parts.get("E")).toBe(shown);
    // An error of a generation no longer in flight ends nothing.
    transport.onMessage?.({ type: "error", message: "x", edit: g });
    transport.flush();
    expect(engine.editState?.selected).toEqual([index(4)]);
  });

  it("a patch reply carries the edit state: hidden ids and part replaced in the same step", async () => {
    const { engine, transport, infos } = await editEngine();
    engine.setEdit({ selected: [{ source: 1 }] });
    transport.flush();
    const n = infos.length;
    const done = engine.setPatch(patchOf([{ op: "hide", sourceIndex: 1 }]));
    transport.flush();
    await done;
    expect(infos.length).toBe(n + 1);
    expect(engine.editState).toEqual({ selected: [-1], highlighted: 0, issues: [] });
  });
});

describe("MapGlEngine terrain (docs/map-rendering.md §5.6 \"Engine API\", \"Settling\")", () => {
  /** A 2 mm field over the 5 × 5 block of cells, a gentle dome. */
  const field = () => fieldFromGrid(126, 126, (cx, cy) => 20 - Math.hypot(cx - 63, cy - 63) * 0.2, { cellMm: 2 });
  const opts = { colour: () => [0, 0, 0] as [number, number, number], background: [1, 1, 1] as [number, number, number] };

  async function withTerrain(budget = 1 << 30) {
    const h = await loaded(budget);
    const p = h.engine.setTerrain(field());
    h.transport.flush();
    const mesh = (await p)!;
    const cam = (x: number, y: number, over: Partial<TerrainCamera> = {}, pxPerUm = 0.02): TerrainCamera => {
      const c: TerrainCamera = { target: { x: x - h.summary.originX, y: y - h.summary.originY, z: 0 }, distanceUm: 0, bearingDeg: 0, pitchDeg: 0, widthPx: 500, heightPx: 500, ...over };
      c.distanceUm = distanceForPxPerUm(c, pxPerUm);
      return c;
    };
    return { ...h, mesh, cam };
  }

  it("prepares the field in the worker and uploads it in the document's model space", async () => {
    const { renderer, transport, mesh, summary, engine } = await withTerrain();
    expect(transport.posted.filter((m) => m.type === "terrain")).toHaveLength(1);
    expect(renderer.fields).toHaveLength(1);
    expect(renderer.fields[0].origin).toEqual({ x: summary.originX, y: summary.originY });
    expect(renderer.fields[0].prepared).toMatchObject({ terrain: { chunksX: 2 }, normals: expect.any(Int8Array) });
    expect(engine.terrainMesh).toBe(mesh);
    // the caller's field keeps its heights (the request sent a copy)
    expect(engine.terrainField!.z.length).toBe(126 * 126);
  });

  it("renders the map into the drape first, then the mesh through the layer's matrix", async () => {
    const { engine, renderer, cam, summary } = await withTerrain();
    const st = engine.renderTerrain({ camera: cam(125_000, 125_000, { bearingDeg: 30 }), exaggeration: 2 }, opts);
    expect(renderer.log.filter((l) => !l.startsWith("release"))).toEqual(["drape0", "mesh"]);
    expect(st.drape).toMatchObject({ layers: 1, drawCalls: 3 });
    const v = renderer.drapeRenders[0].view;
    // the 2D view at pitch 0 (the hand-over), turned by the bearing
    expect(v.pxPerUm).toBeCloseTo(0.02, 9);
    expect(v.rotationDeg).toBe(30);
    expect(v.centreX).toBeCloseTo(125_000, 3);
    const f = renderer.terrainFrames[0];
    expect(f.exaggeration).toBe(2);
    expect(f.background).toEqual([1, 1, 1]);
    expect(f.drapes).toHaveLength(1);
    expect([...f.drapes[0].matrix]).toEqual([...twoDMatrix(v, summary.originX, summary.originY)]);
  });

  it("a graphic arriving or released re-renders the drape (J6); pending graphics are reported", async () => {
    const { engine, renderer, cam } = await withTerrain();
    const released: unknown[] = [];
    (renderer as unknown as { releaseGraphic: (b: unknown) => void }).releaseGraphic = (b) => released.push(b);
    const g = { onChange: undefined as (() => void) | undefined, onRelease: undefined as ((b: ImageBitmap) => void) | undefined, pending: 1, bytes: 0, get: () => undefined, dispose: () => undefined };
    engine.setGraphics(g as unknown as GraphicTextures);
    const frame = { camera: cam(125_000, 125_000), exaggeration: 1 };
    expect(engine.renderTerrain(frame, opts).imagesPending).toBe(1);
    engine.renderTerrain(frame, opts);
    expect(renderer.drapeRenders).toHaveLength(1);
    g.pending = 0;
    g.onChange!();
    expect(engine.renderTerrain(frame, opts).imagesPending).toBeUndefined();
    expect(renderer.drapeRenders).toHaveLength(2);
    const bitmap = {} as ImageBitmap;
    g.onRelease!(bitmap);
    expect(released).toEqual([bitmap]);
    engine.renderTerrain(frame, opts);
    expect(renderer.drapeRenders).toHaveLength(3);
  });

  it("passes the lines to the mesh draw (§5.6 \"Lines\"); new lines re-render no drape", async () => {
    const { engine, renderer, cam } = await withTerrain();
    const a: TerrainLine[] = [{ points: [{ x: 120, y: 120 }, { x: 130, y: 125 }], colour: [1, 0, 0], opacity: 0.8, widthPx: 4.5 }];
    engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1, lines: a, pxRatio: 2 }, opts);
    expect(renderer.terrainLines[0]).toEqual({ lines: a, pxRatio: 2 });
    const b = [...a];
    engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1, lines: b }, opts);
    expect(renderer.terrainLines[1]).toEqual({ lines: b, pxRatio: 1 });
    expect(renderer.drapeRenders).toHaveLength(1);
    engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
    expect(renderer.terrainLines[2]).toBeUndefined();
  });

  it("draws only the mesh while the camera moves and re-renders the drape once it settled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const { engine, renderer, cam } = await withTerrain();
      let changes = 0;
      engine.onChange = () => changes++;
      engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
      for (let i = 1; i <= 5; i++) {
        vi.advanceTimersByTime(16);
        engine.renderTerrain({ camera: cam(125_000 + i * 2000, 125_000, { pitchDeg: i * 5 }), exaggeration: 1 }, opts);
      }
      expect(renderer.drapeRenders).toHaveLength(1);
      expect(renderer.terrainFrames).toHaveLength(6);
      expect(changes).toBe(0);
      vi.advanceTimersByTime(DRAPE_SETTLE_MS);
      expect(changes).toBe(1); // the settle timer asks the host for a frame
      engine.renderTerrain({ camera: cam(135_000, 125_000, { pitchDeg: 25 }), exaggeration: 1 }, opts);
      expect(renderer.drapeRenders).toHaveLength(2);
      // a tilted camera's footprint reaches further ahead than behind its target
      const v = renderer.drapeRenders[1].view;
      expect(v.centreY).toBeGreaterThan(125_000);
      // the same settled camera does not render again
      vi.advanceTimersByTime(DRAPE_SETTLE_MS);
      engine.renderTerrain({ camera: cam(135_000, 125_000, { pitchDeg: 25 }), exaggeration: 1 }, opts);
      expect(renderer.drapeRenders).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-renders the drape at once when the content changes, over the layers it has", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const { engine, renderer, cam } = await withTerrain();
      engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
      vi.advanceTimersByTime(16);
      engine.renderTerrain({ camera: cam(140_000, 125_000), exaggeration: 1 }, opts);
      expect(renderer.drapeRenders).toHaveLength(1);
      engine.setHidden(new Set([3]));
      vi.advanceTimersByTime(16);
      engine.renderTerrain({ camera: cam(141_000, 125_000), exaggeration: 1 }, opts);
      expect(renderer.drapeRenders).toHaveLength(2);
      expect(renderer.drapeRenders[1].view).toEqual(renderer.drapeRenders[0].view);
      // so does the host's invalidation (e.g. other colours)
      engine.invalidateDrape();
      engine.renderTerrain({ camera: cam(141_000, 125_000), exaggeration: 1 }, opts);
      expect(renderer.drapeRenders).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("requests and draws the drape layers' cells, gated per layer", async () => {
    const { engine, renderer, transport, cam } = await withTerrain();
    engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
    // 500 px at 0.02 px/µm (+ margin) = 27.5 mm about the centre cell; the draw margin adds a ring
    expect([...prepares(transport).at(-1)!.ids].sort((a, b) => a - b)).toHaveLength(9);
    transport.flush();
    let st = engine.stats();
    expect(st.drawnDetail).toBe(9);
    // the arrivals re-render the drape (coalesced, as 2D rebuilds)
    engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
    expect(renderer.drapeRenders.length).toBeGreaterThanOrEqual(2);
    const vs = renderer.visibleSets.at(-1)!;
    expect(vs.stroke.draws.length).toBeGreaterThan(0);
    // far out: below the zoom gate, base parts only and the queue cancelled
    const n = prepares(transport).length;
    engine.setTerrain(field());
    transport.flush();
    await Promise.resolve();
    engine.renderTerrain({ camera: cam(125_000, 125_000, {}, 1e-4), exaggeration: 1 }, opts);
    st = engine.stats();
    expect(st.gated).toBe(true);
    expect(prepares(transport).length).toBe(n + 1);
    expect(prepares(transport).at(-1)!.ids).toEqual([]);
  });

  it("re-renders the drape for arrivals at most every DRAPE_ARRIVAL_MS while detail streams in, and at once for the last", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const { engine, renderer, transport, cam } = await withTerrain();
      let changes = 0;
      engine.onChange = () => changes++;
      engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
      expect(renderer.drapeRenders).toHaveLength(1);
      transport.step(2); // the prepare request handled, the slice run: nine part replies queued
      transport.step(3); // three arrive
      vi.advanceTimersByTime(200);
      engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
      expect(renderer.drapeRenders).toHaveLength(1); // held
      expect(renderer.terrainFrames).toHaveLength(2); // the mesh still drawn
      const before = changes;
      vi.advanceTimersByTime(DRAPE_ARRIVAL_MS);
      expect(changes).toBeGreaterThan(before); // the hold's timer asks for a frame
      engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
      expect(renderer.drapeRenders).toHaveLength(2);
      transport.flush(); // the rest: complete
      vi.advanceTimersByTime(16);
      engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
      expect(renderer.drapeRenders).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sizes the drape's allowance from the screen, at least the budget's third, at most DRAPE_MAX_TEXELS (issue 363)", async () => {
    const event = 30 * 1024 * 1024, club = 150 * 1024 * 1024;
    const third = (b: number) => Math.floor((b * DRAPE_BUDGET_SHARE) / DRAPE_TEXEL_BYTES);
    const small = { widthPx: 897, heightPx: 1146 }, wide = { widthPx: 3439, heightPx: 1439 }, wide2 = { widthPx: 6878, heightPx: 2878 };
    const e = (await loaded(event)).engine, c = (await loaded(club)).engine;
    // a small window: 3 × its pixels (3.08 M) is more than an event map's third (1.97 M)…
    expect(third(event)).toBe(1_966_080);
    expect(e.drapeLimits(small).maxPixels).toBe(3_083_886);
    // …and less than a club map's (9.83 M), which is the floor
    expect(c.drapeLimits(small).maxPixels).toBe(9_830_400);
    // the reporter's ultrawide at 1×: three texels per pixel, whatever the map's budget
    expect(DRAPE_SCREEN_FACTOR).toBe(3);
    expect(e.drapeLimits(wide).maxPixels).toBe(14_846_163);
    expect(c.drapeLimits(wide).maxPixels).toBe(14_846_163);
    // at 2× the ceiling holds
    expect(DRAPE_MAX_TEXELS).toBe(16_000_000);
    expect(e.drapeLimits(wide2).maxPixels).toBe(DRAPE_MAX_TEXELS);
    // no screen, or a size that is not a number: the third, as before
    expect(e.drapeLimits().maxPixels).toBe(third(event));
    expect(e.drapeLimits({ widthPx: Number.NaN, heightPx: 600 }).maxPixels).toBe(third(event));
    expect(e.drapeLimits({ widthPx: 0, heightPx: 0 }).maxPixels).toBe(third(event));
    // the side cap, lowered to MAX_TEXTURE_SIZE (the fake renderer's 4096)
    expect(e.drapeLimits(wide).maxSide).toBe(Math.min(DRAPE_MAX_SIDE, 4096));
  });

  it("draws the reporter's ultrawide at an event map's budget at what the screen needs (issue 363)", async () => {
    const budget = 30 * 1024 * 1024;
    const { engine, renderer, cam } = await withTerrain(budget);
    Object.defineProperty(renderer, "maxTextureSize", { value: 16384 });
    engine.renderTerrain({ camera: cam(125_000, 125_000, { widthPx: 3439, heightPx: 1439 }), exaggeration: 1 }, opts);
    const t = engine.stats().terrain!;
    expect(t.layers).toHaveLength(1);
    expect(t.layers[0].ratio).toBeCloseTo(1, 9);
    // before issue 363 the third (1.97 M texels) held it to 0.57
    const texels = t.layers.reduce((n, l) => n + l.widthPx * l.heightPx, 0);
    expect(texels).toBeGreaterThan(budget / 3 / DRAPE_TEXEL_BYTES);
  });

  it("counts the field and the drape in the budget, the drape only up to a third", async () => {
    const budget = 2 * 1024 * 1024;
    const { engine, renderer, cam } = await withTerrain(budget);
    const before = engine.stats().residentBytes;
    engine.renderTerrain({ camera: cam(125_000, 125_000, { widthPx: 1600, heightPx: 1200 }), exaggeration: 1 }, opts);
    const t = engine.stats().terrain!;
    expect(t.fieldBytes).toBe(126 * 126 * 5);
    expect(t.drapeBytes).toBe(renderer.drapeBytes);
    // the screen's allowance, not the 2 MB budget's: the drape is as sharp as the screen
    const texels = t.layers.reduce((n, l) => n + l.widthPx * l.heightPx, 0);
    expect(texels).toBeLessThanOrEqual(DRAPE_SCREEN_FACTOR * 1600 * 1200);
    expect(t.layers[0].ratio).toBeCloseTo(1, 9);
    expect(t.drapeBytes).toBeGreaterThan(budget / 3);
    // the budget counts the drape's third (the field was in `before`), not the rest of the drape
    expect(engine.stats().residentBytes - before).toBe(Math.min(t.drapeBytes, Math.floor(budget / 3)));
  });

  it("frees the old layers before making new ones of another size (issue 363)", async () => {
    const { engine, renderer, cam } = await withTerrain();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
      renderer.log.length = 0;
      // a bigger canvas, settled: the layer is remade, the old one freed first
      const bigger = cam(125_000, 125_000, { widthPx: 900, heightPx: 700 });
      engine.renderTerrain({ camera: bigger, exaggeration: 1 }, opts);
      vi.advanceTimersByTime(DRAPE_SETTLE_MS);
      engine.renderTerrain({ camera: bigger, exaggeration: 1 }, opts);
      const at = renderer.log.indexOf("drape0");
      expect(at).toBeGreaterThan(0);
      expect(renderer.log.slice(0, at)).toContain("release0");
    } finally {
      vi.useRealTimers();
    }
  });

  it("halves the allowance when the GPU cannot hold the layers, not below the budget's third (issue 363)", async () => {
    const budget = 30 * 1024 * 1024;
    const { engine, renderer, cam } = await withTerrain(budget);
    Object.defineProperty(renderer, "maxTextureSize", { value: 16384 });
    renderer.oomAbove = 2_000_000;
    const camera = cam(125_000, 125_000, { widthPx: 3439, heightPx: 1439 });
    const changes = vi.fn();
    engine.onChange = changes;
    let t: ReturnType<MapGlEngine["renderTerrain"]> | undefined;
    for (let i = 0; i < 4; i++) {
      t = engine.renderTerrain({ camera, exaggeration: 1 }, opts);
      await Promise.resolve();
    }
    expect(changes).toHaveBeenCalled();
    const layers = engine.stats().terrain!.layers;
    const texels = layers.reduce((n, l) => n + l.widthPx * l.heightPx, 0);
    expect(texels).toBeLessThanOrEqual(2_000_000);
    expect(texels).toBeGreaterThan(1_900_000); // the third (1.97 M), as before issue 363
    expect(renderer.drape(0)).toBeDefined();
    expect(t?.mesh).not.toBeNull();
  });

  it("drops the field and the drape with setTerrain(null); a 2D render draws the 2D view again", async () => {
    const { engine, renderer, cam } = await withTerrain();
    engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
    await engine.setTerrain(null);
    expect(renderer.log).toContain("clearField");
    expect(renderer.drapeBytes).toBe(0);
    expect(engine.stats().terrain).toBeUndefined();
    expect(engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts).mesh).toBeNull();
    engine.setView(cellView(0, 0));
    engine.render(opts);
    expect(engine.stats().drawnCells).toBe(4); // the corner cell and its ring, clamped to the grid
  });

  it("returns to the 2D view's cells on a 2D render after a 3D frame", async () => {
    const { engine, cam, transport, renderer } = await withTerrain();
    engine.setView(cellView(4, 4));
    transport.flush();
    engine.renderTerrain({ camera: cam(25_000, 25_000), exaggeration: 1 }, opts);
    expect(engine.stats().drawnCells).toBe(4);
    const before = renderer.visibleSets.length;
    engine.render(opts);
    // the 2D view's cells around (4, 4) again, rebuilt, their detail resident from the 2D request
    expect(engine.stats().drawnCells).toBe(4);
    expect(engine.stats().drawnDetail).toBe(4);
    expect(renderer.visibleSets.length).toBe(before + 1);
  });

  it("gates each layer by its own density: the near layer's detail drawn and requested, the far one's not", async () => {
    const { engine, transport, cam } = await withTerrain();
    // a small canvas low over the field: near above the zoom gate, far below it
    engine.renderTerrain({ camera: cam(126_000, 66_000, { pitchDeg: 70, widthPx: 150, heightPx: 150 }, 0.0012), exaggeration: 1 }, opts);
    const t = engine.stats().terrain!;
    expect(t.layers.map((l) => [l.role, aboveZoomGate(l.pxPerUm)])).toEqual([["near", true], ["far", false]]);
    transport.flush();
    const st = engine.stats();
    expect(st.gated).toBe(false);
    expect(st.drawnDetail).toBeGreaterThan(0);
    expect(st.drawnDetail).toBeLessThan(st.drawnCells);
    expect(prepares(transport).at(-1)!.ids.length).toBeLessThan(st.drawnCells);
    // and whenComplete waits for the near layer's detail only
    await engine.whenComplete();
  });

  it("moves the mesh to a new document's origin and re-selects the drape after a load", async () => {
    const { engine, renderer, transport, cam } = await withTerrain();
    engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
    const n = renderer.drapeRenders.length;
    const p = engine.load({ source: { kind: "objects", objects: objects().map((o) => ({ ...o, path: { ...o.path, coords: Int32Array.from(o.path.coords, (v) => v + 40_000) } })), symbols: render.pilotSymbols }, fonts: [{ family: "liberation-sans", bytes: fontBytes() }] });
    transport.flush();
    const s2 = await p;
    expect(engine.terrainMesh!.originUm).toEqual({ x: s2.originX, y: s2.originY });
    engine.renderTerrain({ camera: cam(125_000, 125_000), exaggeration: 1 }, opts);
    expect(renderer.drapeRenders.length).toBe(n + 1);
  });

  it("rejects a setTerrain the worker fails, keeping the field and mesh it had", async () => {
    const { engine, transport, mesh } = await withTerrain();
    const bad = field();
    bad.z = new Int16Array(5);
    const p = engine.setTerrain(bad);
    transport.flush();
    await expect(p).rejects.toThrow(/heights for/);
    expect(engine.terrainMesh).toBe(mesh);
    expect(engine.terrainField!.z.length).toBe(126 * 126);
  });

  it("rejects a setTerrain in flight on dispose", async () => {
    const { engine } = await loaded(1 << 30);
    const p = engine.setTerrain(field());
    engine.dispose();
    await expect(p).rejects.toThrow(/disposed/);
  });

  it("does not count re-renders for a camera that sees no mesh", async () => {
    const { engine, renderer, cam } = await withTerrain();
    const away = cam(125_000, -2_000_000, { pitchDeg: 60, bearingDeg: 180 });
    for (let i = 0; i < 3; i++) engine.renderTerrain({ camera: away, exaggeration: 1 }, opts);
    expect(engine.stats().terrain!.layers).toEqual([]);
    expect(renderer.drapeRenders).toHaveLength(0);
    expect(engine.stats().terrain!.drapeRenders).toBeLessThanOrEqual(1);
  });

  it("rejects a setTerrain overtaken by a later one", async () => {
    const { engine, transport } = await loaded(1 << 30);
    const a = engine.setTerrain(field());
    const b = engine.setTerrain(field());
    transport.flush();
    await expect(a).rejects.toThrow(/superseded/);
    await expect(b).resolves.toBeTruthy();
  });
});

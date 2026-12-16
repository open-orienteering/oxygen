/**
 * The print job (docs/course-print.md §8.5, G15): `GET …/print-job`
 * answers what `maps.pdf` composes, and a host composing it through the
 * shared `renderPrintJob` — the document from `/api/map-documents/:hash`,
 * the graphics from `print.png` — writes `maps.pdf`'s exact bytes (equal
 * writer options: `deterministic` on both sides; slice G answer 3). Same
 * selection, order, caps and auth as `maps.pdf`.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import sharp from "sharp";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, type PDFRef, decodePDFRawStream } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_GROUP_IDS, defaultMapAppearance } from "@oxygen/shared";
import { type PrintJob, type PrintJobHost, printFontsFromFaces, renderPrintJob, svgRasterBox, windowParam } from "@oxygen/shared/print";
import { buildPrintJob, registerCourseMapRoutes, MAX_COMPOSED_PAGES } from "../../course-maps/routes.js";
import { printAlpha, printImage } from "../../course-maps/graphics.js";
import { rasteriseSvgGraphic } from "../../course-maps/pdf-page.js";
import { rasterisePageWithPoppler } from "../../course-maps/flatten-transparency.js";
import { hasTool, qpdfCheck } from "../../render/pdf-golden.js";
import { renderCoursePagesInWorker } from "../../course-maps/print-worker-host.js";
import { registerMapDocumentRoutes, resetDocumentAccessCache } from "../../map-store/routes.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { writeCourseObject } from "../../course-objects.js";
import { bundledPdfFaces } from "../../render/fonts.js";
import { grantSystemGroup } from "../../permissions.js";
import type { AuthUser } from "../../auth.js";
import { makeCaller } from "../helpers/caller.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const fixture = resolve(__dirname, "../../../../../e2e/test.ocd");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#c00"/><circle cx="10" cy="5" r="3" fill="#fff"/></svg>');
const suffix = randomBytes(4).toString("hex");

let vec: TestEventContext;
let unpinned: TestEventContext;
let server: FastifyInstance;
let pngId: number;
let svgId: number;
let objectSvgId: number;
let clubId: number;
let otherEventGraphicId: number;
let courseSeq: number;
let h21Seq: number;
let a4TemplateId: string;
let sheetSeqs: number[];

/** `maps.pdf` and every route a host reads, `deterministic` like the host below (equal writer options, §8.5). */
function makeServer(): FastifyInstance {
  const s = Fastify({ logger: false });
  registerCourseMapRoutes(s, { renderCoursePages: (o) => renderCoursePagesInWorker({ ...o, deterministic: true }) });
  registerMapDocumentRoutes(s);
  return s;
}

const get = (url: string, headers: Record<string, string> = {}) => server.inject({ method: "GET", url, headers });
const jobUrl = (nameId: string, query = "") => `/api/maps/${nameId}/print-job${query}`;
const pdfUrl = (nameId: string, query = "") => `/api/maps/${nameId}/maps.pdf${query}`;

/** A host as G16's worker will be: everything over HTTP, the bundled faces in their order. */
async function composeOverHttp(nameId: string, job: PrintJob, rasterisePage?: PrintJobHost["rasterisePage"]) {
  const fonts = printFontsFromFaces(await bundledPdfFaces());
  const fetched: string[] = [];
  return {
    fetched,
    out: await renderPrintJob(job, {
      fonts,
      deterministic: true,
      ...(rasterisePage ? { rasterisePage } : {}),
      document: async (hash) => {
        const res = await get(`/api/map-documents/${hash}?event=${nameId}`, { "accept-encoding": "identity" });
        expect(res.statusCode).toBe(200);
        return new Uint8Array(res.rawPayload);
      },
      graphic: async (id, box, window, ask) => {
        const params = [
          ...(box ? [`w=${box[0]}`, `h=${box[1]}`, ...(window ? [`crop=${windowParam(window)}`] : [])] : []),
          ...(ask && "quality" in ask ? [`quality=${ask.quality}`] : []),
          ...(ask && "alpha" in ask ? ["alpha=1"] : []),
        ];
        const url = `/api/maps/${nameId}/graphics/${id}/print.png${params.length ? `?${params.join("&")}` : ""}`;
        fetched.push(url);
        const res = await get(url);
        // M3: an opaque JPEG's alpha is a 204 (empty bytes = opaque).
        if (res.statusCode === 204) return new Uint8Array(0);
        if (res.statusCode !== 200) throw new Error(`print.png ${res.statusCode}`);
        return new Uint8Array(res.rawPayload);
      },
    }),
  };
}

/** No `undefined` value, non-finite number, Map, Set, Date or typed array anywhere (§8.5 "JSON-safe"). */
function jsonUnsafe(value: unknown, path = "$"): string[] {
  if (value === undefined) return [path];
  if (typeof value === "number") return Number.isFinite(value) ? [] : [path];
  if (value === null || typeof value !== "object") return [];
  if (value instanceof Map || value instanceof Set || value instanceof Date || ArrayBuffer.isView(value)) return [path];
  if (Array.isArray(value)) return value.flatMap((v, i) => jsonUnsafe(v, `${path}[${i}]`));
  return Object.entries(value).flatMap(([k, v]) => jsonUnsafe(v, `${path}.${k}`));
}

beforeAll(async () => {
  vec = await createTestEvent("print_job");
  unpinned = await createTestEvent("print_job_unpinned");
  const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`print-job-${suffix}`)]);
  const applied = await applyEventMap(vec.db, vec.eventId, "test.ocd", bytes);
  expect(applied.documentHash).toMatch(/^[0-9a-f]{64}$/);
  clearEventDocumentCaches();

  const db = vec.db;
  const PNG = await sharp({ create: { width: 4, height: 2, channels: 4, background: "#00a000" } }).png().toBuffer();
  const graphic = async (eventId: bigint | null, name: string, mime: string, data: Buffer) =>
    Number((await db.graphic.create({ data: { eventId, name, mime, data, sizeBytes: data.length } })).id);
  pngId = await graphic(vec.eventId, "logo.png", "image/png", PNG);
  svgId = await graphic(vec.eventId, "logo.svg", "image/svg+xml", SVG);
  objectSvgId = await graphic(vec.eventId, "object.svg", "image/svg+xml", SVG);
  clubId = await graphic(null, `club-${suffix}.png`, "image/png", PNG);
  otherEventGraphicId = await graphic(unpinned.eventId, "theirs.png", "image/png", PNG);

  const mk = (codes: string, xpos: number, ypos: number, extra: Record<string, unknown> = {}) => db.control.create({ data: { eventId: vec.eventId, codes, xpos, ypos, ...extra } });
  const c31 = await mk("31", -80, 0, { description: { d: "2.004" } });
  const c32 = await mk("32", -60, 15);
  await mk("", -95, -10, { status: "start" });
  const template = await db.mapTemplate.create({
    data: {
      eventId: vec.eventId,
      name: "A4",
      printScale: 7500,
      settings: { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance: defaultMapAppearance },
      objects: [
        { id: "title", anchor: "page", kind: "text", x: 12, y: 284, text: "{event} · {course}", fontSizeMm: 5, color: "#000000" },
        { id: "logo", anchor: "page", kind: "image", graphicId: pngId, x: 12, y: 260, width: 20, height: 10 },
        { id: "svg", anchor: "page", kind: "image", graphicId: svgId, x: 40, y: 260, width: 20, height: 10 },
        { id: "club", anchor: "page", kind: "image", graphicId: clubId, x: 70, y: 260, width: 8, height: 4 },
        // Another event's graphic is not this event's: absent from the job, IMAGE_MISSING on both paths.
        { id: "theirs", anchor: "page", kind: "image", graphicId: otherEventGraphicId, x: 90, y: 260, width: 8, height: 4 },
      ],
    },
  });
  a4TemplateId = template.id;
  const a5 = await db.mapTemplate.create({
    data: { eventId: vec.eventId, name: "A5", paper: "A5", printScale: 10000, settings: { printMarginMm: 3, mapFrame: { x: 5, y: 5, width: 138, height: 200 }, description: { visible: false, x: 0, y: 0, cellSizeMm: 5 }, appearance: defaultMapAppearance } },
  });
  const blue = await db.course.create({
    data: { eventId: vec.eventId, name: "Blå", lengthM: 2300, climbM: 45, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } },
  });
  courseSeq = blue.seq;
  const maps = [
    await db.courseMap.create({ data: { eventId: vec.eventId, name: "Blå A4", kind: "course", courseId: blue.id, templateId: template.id, windowCenter: { x: -70, y: 5 } } }),
    await db.courseMap.create({ data: { eventId: vec.eventId, name: "Blå A5", kind: "course", courseId: blue.id, templateId: a5.id, windowCenter: { x: -70, y: 5 }, sortOrder: 1 } }),
    await db.courseMap.create({ data: { eventId: vec.eventId, name: "Alla", kind: "all_controls", templateId: template.id, windowCenter: { x: -70, y: 5 } } }),
  ];
  sheetSeqs = maps.map((m) => m.seq);
  // A map-anchored image course object with a crop: its SVG box is the placed size × scaleRatio over the crop (§6.3).
  await writeCourseObject(db, vec.eventId, {
    body: { kind: "image", geometry: [{ x: -90, y: -5 }, { x: -78, y: 1 }], props: { graphicId: objectSvgId, crop: { x: 0.25, y: 0, width: 0.5, height: 1 } } },
    scope: { courses: [blue.id], classes: [] },
  });

  const caller = makeCaller(vec.event);
  const h21 = (await caller.class.create({ name: "H21", courseId: blue.seq })).id;
  h21Seq = h21;
  for (let i = 0; i < 2; i++) await caller.runner.create({ name: `Runner ${i}`, classId: h21 });

  server = makeServer();
  await server.ready();
}, 120_000);

afterAll(async () => {
  await server?.close();
  await vec?.db.graphic.deleteMany({ where: { id: BigInt(clubId) } });
  await vec?.cleanup();
  await unpinned?.cleanup();
  await disconnect();
});

describe("GET /api/maps/:nameId/print-job (§8.5)", () => {
  it("answers the job: version, document, sheets in print order, graphics by id, cmyk, info, filename; JSON-safe, no-store", async () => {
    const res = await get(jobUrl(vec.nameId));
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.headers["cache-control"]).toBe("no-store");
    const job = res.json() as PrintJob;
    const pin = await vec.db.mapFile.findFirstOrThrow({ where: { eventId: vec.eventId } });
    expect(job.version).toBe(14);
    expect(job.quality).toBe("high");
    expect(job.document).toEqual({ hash: pin.documentHash, rotationCorrectionDeg: pin.rotationCorrection ?? 0, patch: null });
    expect(job.mode).toBe("cmyk");
    expect(job.sheets.map((s) => s.label)).toEqual(["Blå", "Blå", "Alla"]);
    expect(job.sheets.map((s) => s.paper)).toEqual([{ widthMm: 210, heightMm: 297 }, { widthMm: 148, heightMm: 210 }, { widthMm: 210, heightMm: 297 }]);
    // Ascending id; the course object's graphic too; another event's graphic absent.
    expect(job.graphics).toEqual([
      { id: pngId, mime: "image/png" },
      { id: svgId, mime: "image/svg+xml" },
      { id: objectSvgId, mime: "image/svg+xml" },
      { id: clubId, mime: "image/png" },
    ]);
    const event = await vec.db.event.findUniqueOrThrow({ where: { id: vec.eventId } });
    expect(job.info.title).toBe(`${event.name} maps`);
    expect(job.filename).toBe(`${vec.nameId}_maps.pdf`);
    // The builder's object itself — what maps.pdf composes without a JSON round trip — holds nothing JSON would change.
    const built = await buildPrintJob(vec.db, event, {}, { graphicBytes: false });
    expect(jsonUnsafe(built.job)).toEqual([]);
    expect(JSON.parse(JSON.stringify(built.job))).toEqual(built.job);
    expect(JSON.parse(res.body)).toEqual(built.job);
  });

  it("composed over HTTP, the job writes maps.pdf's exact bytes — PNG as stored, SVG at the composer's box", async () => {
    const pdf = await get(pdfUrl(vec.nameId));
    expect(pdf.statusCode).toBe(200);
    const job = (await get(jobUrl(vec.nameId))).json() as PrintJob;
    const { out, fetched } = await composeOverHttp(vec.nameId, job);
    expect(out.pageCount).toBe(3);
    expect(Buffer.from(out.bytes).equals(pdf.rawPayload)).toBe(true);
    // Only the other event's graphic is missing; the course object's SVG is drawn (it printed as IMAGE_MISSING before G15).
    const missing = out.warnings.filter((w) => w.includes("IMAGE_MISSING"));
    expect(missing.length).toBeGreaterThan(0);
    expect(missing.every((w) => w.includes(`graphic ${otherEventGraphicId}`))).toBe(true);
    expect(out.warnings.filter((w) => w.includes("SVG_RASTER"))).toEqual([]);
    const [w, h] = svgRasterBox(20, 10);
    expect(fetched).toContain(`/api/maps/${vec.nameId}/graphics/${svgId}/print.png?w=${w}&h=${h}`);
    expect(fetched).toContain(`/api/maps/${vec.nameId}/graphics/${pngId}/print.png?quality=high`);
    // The course object's SVG is cropped: asked over its crop's window (§6.3).
    expect(fetched.some((u) => u.startsWith(`/api/maps/${vec.nameId}/graphics/${objectSvgId}/print.png?w=`) && u.endsWith("&crop=0.25,0,0.5,1"))).toBe(true);
  }, 120_000);

  it("the same selection, order and copies as maps.pdf, byte for byte, for one sheet and for copies=runners&spare", async () => {
    for (const query of [`?maps=${sheetSeqs[1]}`, `?courses=${courseSeq}&copies=runners&spare=1`, "?allControls=1", `?classes=${h21Seq}`]) {
      const pdf = await get(pdfUrl(vec.nameId, query));
      expect(pdf.statusCode, query).toBe(200);
      const job = (await get(jobUrl(vec.nameId, query))).json() as PrintJob;
      expect(pdf.headers["content-disposition"]).toBe(`attachment; filename="${job.filename}"`);
      const { out } = await composeOverHttp(vec.nameId, job);
      expect(Buffer.from(out.bytes).equals(pdf.rawPayload), query).toBe(true);
      expect(out.pageCount).toBe((await PDFDocument.load(pdf.rawPayload)).getPageCount());
    }
    const one = (await get(jobUrl(vec.nameId, `?maps=${sheetSeqs[1]}`))).json() as PrintJob;
    expect(one.filename).toBe(`${vec.nameId}_Bla_A5.pdf`);
    expect(one.graphics).toEqual([{ id: objectSvgId, mime: "image/svg+xml" }]);
    // Two runners + one spare on each of the course's two sheets.
    const stack = (await get(jobUrl(vec.nameId, `?courses=${courseSeq}&copies=runners&spare=1`))).json() as PrintJob;
    expect(stack.sheets.map((s) => s.copies)).toEqual([3, 3]);
  }, 180_000);

  it("the caps and every selection 400 are maps.pdf's, word for word", async () => {
    const capCourse = await vec.db.course.create({ data: { eventId: vec.eventId, name: "Cap" } });
    const extra = await vec.db.courseMap.createManyAndReturn({
      data: Array.from({ length: MAX_COMPOSED_PAGES }, (_, i) => ({ eventId: vec.eventId, name: `Cap ${i}`, kind: "course", courseId: capCourse.id, windowCenter: { x: 0, y: 0 } })),
      select: { id: true, seq: true },
    });
    try {
      for (const query of [`?maps=${extra.map((m) => m.seq).join(",")},${sheetSeqs[0]}`, "?spare=1", "?courses=1&copies=runners&spare=501", "?maps=99999", "?maps=1&courses=1", "?copies=all"]) {
        const job = await get(jobUrl(vec.nameId, query));
        const pdf = await get(pdfUrl(vec.nameId, query));
        expect(job.statusCode, query).toBe(400);
        expect(pdf.statusCode, query).toBe(400);
        expect(job.json(), query).toEqual(pdf.json());
      }
      expect((await get(jobUrl(vec.nameId, `?maps=${extra.map((m) => m.seq).join(",")},${sheetSeqs[0]}`))).json()).toEqual({ error: `A single export is limited to ${MAX_COMPOSED_PAGES} map pages` });
      expect((await get(jobUrl(vec.nameId, "?courses=1&copies=runners&spare=501"))).json()).toEqual({ error: "spare must be an integer 0–500" });
    } finally {
      await vec.db.courseMap.deleteMany({ where: { id: { in: extra.map((m) => m.id) } } });
      await vec.db.course.delete({ where: { id: capCourse.id } });
    }
  }, 60_000);

  it("a hiding image whose graphic is another event's fails maps.pdf with 400 naming the control (CRS-010); the job still lists", async () => {
    const c31 = await vec.db.control.findFirstOrThrow({ where: { eventId: vec.eventId, codes: "31" } });
    const hide = await vec.db.course.create({ data: { eventId: vec.eventId, name: "Hide", lengthM: 1000, climbM: 0, courseControls: { create: [{ position: 1, controlId: c31.id }] } } });
    const map = await vec.db.courseMap.create({ data: { eventId: vec.eventId, name: "Hide A4", kind: "course", courseId: hide.id, templateId: a4TemplateId, windowCenter: { x: -70, y: 5 } } });
    const obj = await writeCourseObject(vec.db, vec.eventId, {
      body: { kind: "image", geometry: [{ x: -90, y: -5 }, { x: -78, y: 1 }], props: { graphicId: otherEventGraphicId, hideControlCircle: true } },
      scope: { courses: [hide.id], classes: [] },
      attach: { controlId: c31.id, at: { x: -80, y: 0 } },
    });
    try {
      const pdf = await get(pdfUrl(vec.nameId, `?maps=${map.seq}`));
      expect(pdf.statusCode).toBe(400);
      expect((pdf.json() as { error: string }).error).toMatch(/graphic \d+ could not be loaded and it replaces the circle or number of control 31/);
      expect((await get(jobUrl(vec.nameId, `?maps=${map.seq}`))).statusCode).toBe(200);
    } finally {
      await vec.db.courseObject.delete({ where: { id: obj.id } });
      await vec.db.courseMap.delete({ where: { id: map.id } });
      await vec.db.course.delete({ where: { id: hide.id } });
    }
  }, 60_000);

  it("no pin is a 400 'No base map uploaded'; an unknown event a 404", async () => {
    const mapRow = await unpinned.db.courseMap.create({ data: { eventId: unpinned.eventId, name: "x", kind: "all_controls", windowCenter: { x: 0, y: 0 } } });
    expect(mapRow.seq).toBeGreaterThan(0);
    const res = await get(jobUrl(unpinned.nameId));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "No base map uploaded" });
    expect((await get(jobUrl(`missing-${suffix}`))).statusCode).toBe(404);
  });
});

describe("a course with variations: the job of every variant selection is maps.pdf's bytes (§4.6, §8.5)", () => {
  let rootSeq: number;

  beforeAll(async () => {
    const caller = makeCaller(vec.event);
    const site = async (data: Parameters<typeof caller.control.create>[0]) => (await caller.control.create(data)).id;
    const S = await site({ status: 4, xpos: -95, ypos: -12 });
    const F = await site({ status: 5, xpos: -50, ypos: -12 });
    const [a, b, c, d] = [await site({ codes: "41", xpos: -85, ypos: 2 }), await site({ codes: "42", xpos: -75, ypos: 17 }), await site({ codes: "43", xpos: -65, ypos: 17 }), await site({ codes: "44", xpos: -60, ypos: 2 })];
    rootSeq = (await caller.course.create({ name: "Long" })).id;
    // A butterfly: variants AB and BA, numbered alike (F15 labels on the all-variations page).
    await caller.course.setStructure({
      courseId: rootSeq,
      structure: {
        version: 1,
        id: "x",
        orderMode: "ordered",
        items: [
          { siteId: S }, { siteId: a },
          { kind: "variation", id: "b", loop: true, alternatives: [{ label: "A", items: [{ siteId: b }] }, { label: "B", items: [{ siteId: c }] }] },
          { siteId: d }, { siteId: F },
        ],
      },
    });
    const root = await vec.db.course.findFirstOrThrow({ where: { eventId: vec.eventId, seq: rootSeq } });
    await vec.db.courseMap.create({ data: { eventId: vec.eventId, name: "Long A4", kind: "course", courseId: root.id, templateId: a4TemplateId, windowCenter: { x: -70, y: 5 } } });
  }, 60_000);

  it("variants=, allVariations= and courses= of the root", async () => {
    for (const query of [`?courses=${rootSeq}`, `?variants=${rootSeq}:BA`, `?allVariations=${rootSeq}`]) {
      const pdf = await get(pdfUrl(vec.nameId, query));
      expect(pdf.statusCode, `${query} ${pdf.body.slice(0, 200)}`).toBe(200);
      const job = (await get(jobUrl(vec.nameId, query))).json() as PrintJob;
      const { out } = await composeOverHttp(vec.nameId, job);
      expect(Buffer.from(out.bytes).equals(pdf.rawPayload), query).toBe(true);
    }
    const all = (await get(jobUrl(vec.nameId, `?courses=${rootSeq}`))).json() as PrintJob;
    expect(all.sheets.map((s) => s.label)).toEqual(["Long AB", "Long BA"]);
    expect((await get(jobUrl(vec.nameId, `?allVariations=${rootSeq}`))).json().filename).toBe(`${vec.nameId}_Long_A4_AB_BA.pdf`);
  }, 180_000);
});

describe("GET /api/maps/:nameId/graphics/:id/print.png (§8.5)", () => {
  it("an SVG is resvg at exactly w × h — the bytes a print embeds; a PNG as stored at no box or one at least its size", async () => {
    const res = await get(`/api/maps/${vec.nameId}/graphics/${svgId}/print.png?w=473&h=236`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toBe("private, max-age=3600");
    expect(res.rawPayload.equals(Buffer.from(await rasteriseSvgGraphic(SVG, 473, 236)))).toBe(true);
    const meta = await sharp(res.rawPayload).metadata();
    expect([meta.width, meta.height]).toEqual([473, 236]);

    const stored = await vec.db.graphic.findUniqueOrThrow({ where: { id: BigInt(pngId) } });
    for (const q of ["", "?w=10&h=10", "?w=4&h=2"]) {
      const png = await get(`/api/maps/${vec.nameId}/graphics/${pngId}/print.png${q}`);
      expect(png.statusCode, q).toBe(200);
      expect(png.headers["content-type"]).toBe("image/png");
      expect(png.rawPayload.equals(Buffer.from(stored.data))).toBe(true);
    }
  });

  it("an SVG needs w and h, integers 1–4096", async () => {
    for (const q of ["", "?w=10", "?w=0&h=10", "?w=4097&h=10", "?w=1.5&h=2", "?w=-3&h=2", "?w=ten&h=2"]) {
      const res = await get(`/api/maps/${vec.nameId}/graphics/${svgId}/print.png${q}`);
      expect(res.statusCode, q).toBe(400);
      expect(res.json().error).toBe("w and h must be integers 1–4096 for an SVG graphic");
    }
    expect((await get(`/api/maps/${vec.nameId}/graphics/${svgId}/print.png?w=4096&h=1`)).statusCode).toBe(200);
  });

  it("an SVG with `crop` is resvg over that window at w × h (§6.3); a bad crop is 400; a PNG ignores it", async () => {
    const window = { x: 0.25, y: 0, width: 0.5, height: 1 };
    const res = await get(`/api/maps/${vec.nameId}/graphics/${svgId}/print.png?w=200&h=100&crop=0.25,0,0.5,1`);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(Buffer.from(await rasteriseSvgGraphic(SVG, 200, 100, window)))).toBe(true);
    expect(res.rawPayload.equals(Buffer.from(await rasteriseSvgGraphic(SVG, 200, 100)))).toBe(false);
    for (const q of ["0,0,0,1", "0.5,0,0.6,1", "x"]) {
      const bad = await get(`/api/maps/${vec.nameId}/graphics/${svgId}/print.png?w=200&h=100&crop=${q}`);
      expect(bad.statusCode, q).toBe(400);
      expect(bad.json().error).toMatch(/^crop must be/);
    }
    const stored = await vec.db.graphic.findUniqueOrThrow({ where: { id: BigInt(pngId) } });
    const png = await get(`/api/maps/${vec.nameId}/graphics/${pngId}/print.png?crop=bad`);
    expect(png.rawPayload.equals(Buffer.from(stored.data))).toBe(true);
  });

  it("a club graphic is served; another event's and an unknown one are 404; a bad id 400", async () => {
    expect((await get(`/api/maps/${vec.nameId}/graphics/${clubId}/print.png`)).statusCode).toBe(200);
    expect((await get(`/api/maps/${vec.nameId}/graphics/${otherEventGraphicId}/print.png`)).statusCode).toBe(404);
    expect((await get(`/api/maps/${vec.nameId}/graphics/999999999/print.png`)).statusCode).toBe(404);
    expect((await get(`/api/maps/${vec.nameId}/graphics/0/print.png`)).statusCode).toBe(400);
  });
});

describe("auth: courses.view on the event, as maps.pdf (§8.5)", () => {
  let previousAuthMode: string | undefined;
  let member: AuthUser;
  let stranger: AuthUser;

  beforeAll(async () => {
    const mkUser = (name: string, isAdmin = false) =>
      vec.db.user.create({ data: { email: `${name}@print-job-${suffix}.example`, displayName: name, isAdmin, active: true } });
    const admin = await mkUser("admin", true);
    member = await mkUser("member");
    stranger = await mkUser("stranger");
    await grantSystemGroup(vec.db, { eventId: vec.eventId, userId: member.id, groupId: SYSTEM_GROUP_IDS.courseSetter, grantedBy: admin.id });
    // A future date: a completed event grants courses.view to every signed-in user.
    await vec.db.event.update({ where: { id: vec.eventId }, data: { date: new Date("2099-06-01T00:00:00Z") } });
    previousAuthMode = process.env.AUTH_MODE;
    process.env.AUTH_MODE = "proxy";
    resetDocumentAccessCache();
  });

  afterAll(async () => {
    if (previousAuthMode === undefined) delete process.env.AUTH_MODE;
    else process.env.AUTH_MODE = previousAuthMode;
  });

  it("anonymous 401, signed in without the capability 403, a course setter 200 — on the job and on print.png", async () => {
    for (const url of [jobUrl(vec.nameId), `/api/maps/${vec.nameId}/graphics/${pngId}/print.png`, `/api/maps/${vec.nameId}/graphics/${svgId}/print.png?w=20&h=10`]) {
      expect((await get(url)).statusCode, url).toBe(401);
      expect((await get(url, { "x-forwarded-email": stranger.email })).statusCode, url).toBe(403);
      expect((await get(url, { "x-forwarded-email": member.email })).statusCode, url).toBe(200);
    }
  });
});

describe("export quality (M2, §6.3, §8.5)", () => {
  // The page logo (20 × 10 mm) as a 1200 × 600 PNG with alpha: 1524 dpi on paper.
  let stored: { data: Uint8Array; widthPx: number | null; heightPx: number | null };
  beforeAll(async () => {
    const row = await vec.db.graphic.findUniqueOrThrow({ where: { id: BigInt(pngId) } });
    stored = { data: row.data, widthPx: row.widthPx, heightPx: row.heightPx };
    const big = await sharp({ create: { width: 1200, height: 600, channels: 4, background: { r: 0, g: 160, b: 0, alpha: 0.5 } } }).png().toBuffer();
    await vec.db.graphic.update({ where: { id: BigInt(pngId) }, data: { data: big, sizeBytes: big.length, widthPx: 1200, heightPx: 600 } });
  });
  afterAll(async () => {
    await vec.db.graphic.update({ where: { id: BigInt(pngId) }, data: { data: Buffer.from(stored.data), sizeBytes: stored.data.byteLength, widthPx: stored.widthPx, heightPx: stored.heightPx } });
  });

  it("the job carries the quality and the PNG's box at it; Original and an SVG carry none", async () => {
    const box = async (query: string) => {
      const job = (await get(jobUrl(vec.nameId, query))).json() as PrintJob;
      return { quality: job.quality, png: job.graphics.find((g) => g.id === pngId)?.box, svg: job.graphics.find((g) => g.id === svgId)?.box };
    };
    expect(await box("")).toEqual({ quality: "high", png: [472, 236], svg: undefined });
    expect(await box("?quality=high")).toEqual({ quality: "high", png: [472, 236], svg: undefined });
    expect(await box("?quality=draft")).toEqual({ quality: "draft", png: [236, 118], svg: undefined });
    expect(await box("?quality=original")).toEqual({ quality: "original", png: undefined, svg: undefined });
  });

  it("composed over HTTP at each quality, the job writes maps.pdf's exact bytes; the PNG is asked at its box", async () => {
    const sizes: number[] = [];
    for (const quality of ["draft", "high", "original"]) {
      const pdf = await get(pdfUrl(vec.nameId, `?quality=${quality}`));
      expect(pdf.statusCode, quality).toBe(200);
      const job = (await get(jobUrl(vec.nameId, `?quality=${quality}`))).json() as PrintJob;
      const { out, fetched } = await composeOverHttp(vec.nameId, job);
      expect(Buffer.from(out.bytes).equals(pdf.rawPayload), quality).toBe(true);
      const box = job.graphics.find((g) => g.id === pngId)?.box;
      const q = quality === "original" ? "" : `quality=${quality}`;
      const params = [...(box ? [`w=${box[0]}`, `h=${box[1]}`] : []), ...(q ? [q] : [])];
      expect(fetched).toContain(`/api/maps/${vec.nameId}/graphics/${pngId}/print.png${params.length ? `?${params.join("&")}` : ""}`);
      sizes.push(pdf.rawPayload.length);
    }
    // Draft < High < Original for this page.
    expect(sizes[0]).toBeLessThan(sizes[1]);
    expect(sizes[1]).toBeLessThan(sizes[2]);
  }, 180_000);

  it("print.png resamples a PNG to a smaller box, alpha kept; the same bytes twice", async () => {
    const a = await get(`/api/maps/${vec.nameId}/graphics/${pngId}/print.png?w=472&h=236`);
    expect(a.statusCode).toBe(200);
    const meta = await sharp(a.rawPayload).metadata();
    expect([meta.width, meta.height, meta.channels]).toEqual([472, 236, 4]);
    const b = await get(`/api/maps/${vec.nameId}/graphics/${pngId}/print.png?w=472&h=236`);
    expect(b.rawPayload.equals(a.rawPayload)).toBe(true);
    const bad = await get(`/api/maps/${vec.nameId}/graphics/${pngId}/print.png?w=bad`);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("w and h must be integers 1–4096 for a resampled PNG");
  });

  it("a PNG that cannot be resampled is left out alike on both sides (IMAGE_MISSING); the PDF is still written", async () => {
    const row = await vec.db.graphic.findUniqueOrThrow({ where: { id: BigInt(pngId) } });
    // The PNG signature and IHDR of a 1200 × 600 image, then nothing: sharp cannot decode it.
    const broken = Buffer.from(row.data).subarray(0, 33);
    await vec.db.graphic.update({ where: { id: BigInt(pngId) }, data: { data: broken, sizeBytes: broken.length } });
    try {
      const pdf = await get(pdfUrl(vec.nameId));
      expect(pdf.statusCode).toBe(200);
      const job = (await get(jobUrl(vec.nameId))).json() as PrintJob;
      expect(job.graphics.find((g) => g.id === pngId)?.box).toEqual([472, 236]);
      const { out } = await composeOverHttp(vec.nameId, job);
      expect(out.warnings.some((w) => w.includes(`IMAGE_MISSING: graphic ${pngId}`))).toBe(true);
      expect(Buffer.from(out.bytes).equals(pdf.rawPayload)).toBe(true);
    } finally {
      await vec.db.graphic.update({ where: { id: BigInt(pngId) }, data: { data: Buffer.from(row.data), sizeBytes: row.data.byteLength } });
    }
  }, 120_000);

  it("the event's stored quality (M2b): High by default, set and read back; an export without `quality=` prints at it, a query wins", async () => {
    const caller = makeCaller(vec.event);
    expect(await caller.course.getPrintQuality()).toEqual({ quality: "high" });
    await caller.course.setPrintQuality({ quality: "draft" });
    try {
      expect(await caller.course.getPrintQuality()).toEqual({ quality: "draft" });
      const stored = (await get(jobUrl(vec.nameId))).json() as PrintJob;
      expect(stored.quality).toBe("draft");
      expect(stored.graphics.find((g) => g.id === pngId)?.box).toEqual([236, 118]);
      const asked = (await get(jobUrl(vec.nameId, "?quality=original"))).json() as PrintJob;
      expect(asked.quality).toBe("original");
      // maps.pdf follows the stored setting too: the same bytes as an explicit Draft.
      const plain = await get(pdfUrl(vec.nameId));
      const draft = await get(pdfUrl(vec.nameId, "?quality=draft"));
      expect(plain.statusCode).toBe(200);
      expect(plain.rawPayload.equals(draft.rawPayload)).toBe(true);
      await expect(caller.course.setPrintQuality({ quality: "ultra" as "high" })).rejects.toThrow();
    } finally {
      await caller.course.setPrintQuality({ quality: "high" });
    }
  }, 120_000);

  it("the write takes courses.edit: a viewer reads it and is refused the write; a kiosk key is refused both", async () => {
    const key = `k-m2b-${suffix}`;
    await vec.db.event.update({ where: { id: vec.eventId }, data: { kioskKey: key } });
    const kiosk = makeCaller({ ...vec.event, kioskKey: key }, { user: null, authEnabled: true, authMode: "proxy", kioskKey: key });
    const viewer = await vec.db.user.create({ data: { email: `viewer@m2b-${suffix}.example`, displayName: "Viewer", isAdmin: false, active: true } });
    const group = await vec.db.permissionGroup.create({ data: { name: `Viewer m2b ${suffix}`, capabilities: ["event.view", "courses.view"] } });
    await vec.db.eventPermission.create({ data: { eventId: vec.eventId, userId: viewer.id, groupId: group.id } });
    const asViewer = makeCaller(vec.event, { user: viewer, authEnabled: true, identityEmail: viewer.email });
    try {
      expect(await asViewer.course.getPrintQuality()).toEqual({ quality: "high" });
      await expect(asViewer.course.setPrintQuality({ quality: "draft" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(kiosk.course.getPrintQuality()).rejects.toThrow();
      await expect(kiosk.course.setPrintQuality({ quality: "draft" })).rejects.toThrow();
      expect((await vec.db.event.findUniqueOrThrow({ where: { id: vec.eventId } })).printQuality).toBe("high");
    } finally {
      await vec.db.eventPermission.deleteMany({ where: { groupId: group.id } });
      await vec.db.permissionGroup.delete({ where: { id: group.id } });
      await vec.db.user.delete({ where: { id: viewer.id } });
      await vec.db.event.update({ where: { id: vec.eventId }, data: { kioskKey: null } });
    }
  });

  it("the column refuses a value that is not one of the three (CHECK)", async () => {
    await expect(vec.db.event.update({ where: { id: vec.eventId }, data: { printQuality: "ultra" } })).rejects.toThrow(/events_print_quality_check/);
  });

  it("a quality that is not one of the three is a 400, word for word on both routes", async () => {
    for (const url of [jobUrl(vec.nameId, "?quality=ultra"), pdfUrl(vec.nameId, "?quality=ultra"), jobUrl(vec.nameId, "?quality=")]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(400);
      expect(res.json().error).toBe("quality must be draft, high or original");
    }
  });
});

describe("encoding by content: print.png's quality and alpha (M3, §6.3, §8.5)", () => {
  // A seeded painted artwork, 800 × 500, half-transparent on its left edge.
  let stored: { data: Uint8Array; widthPx: number | null; heightPx: number | null };
  let photo: Uint8Array;
  beforeAll(async () => {
    const row = await vec.db.graphic.findUniqueOrThrow({ where: { id: BigInt(pngId) } });
    stored = { data: row.data, widthPx: row.widthPx, heightPx: row.heightPx };
    const w = 800, h = 500, px = Buffer.alloc(w * h * 4);
    let seed = 5;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 31;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      px[i] = (x * 255) / w + rnd(); px[i + 1] = (y * 255) / h + rnd(); px[i + 2] = 90 + rnd() * 3; px[i + 3] = x < 80 ? 128 : 255;
    }
    photo = new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
    await vec.db.graphic.update({ where: { id: BigInt(pngId) }, data: { data: Buffer.from(photo), sizeBytes: photo.length, widthPx: w, heightPx: h } });
  });
  afterAll(async () => {
    await vec.db.graphic.update({ where: { id: BigInt(pngId) }, data: { data: Buffer.from(stored.data), sizeBytes: stored.data.byteLength, widthPx: stored.widthPx, heightPx: stored.heightPx } });
  });
  const url = (q: string) => `/api/maps/${vec.nameId}/graphics/${pngId}/print.png${q}`;

  it("quality=high answers printImage's JPEG with its content type, alpha=1 printAlpha's grey PNG; equal bytes twice", async () => {
    const high = await get(url("?quality=high"));
    expect(high.statusCode).toBe(200);
    expect(high.headers["content-type"]).toBe("image/jpeg");
    expect(high.rawPayload.equals(Buffer.from((await printImage(photo, undefined, "high")).data))).toBe(true);
    expect((await get(url("?quality=high"))).rawPayload.equals(high.rawPayload)).toBe(true);
    const alpha = await get(url("?alpha=1"));
    expect(alpha.statusCode).toBe(200);
    expect(alpha.headers["content-type"]).toBe("image/png");
    expect(alpha.rawPayload.equals(Buffer.from((await printAlpha(photo, undefined))!))).toBe(true);
    const draft = await get(url("?quality=draft"));
    expect(draft.headers["content-type"]).toBe("image/jpeg");
    expect(draft.rawPayload.length).toBeLessThan(high.rawPayload.length);
  });

  it("a boxed ask under 0.25 MP is the lossless PNG; quality=original is the M2 answer; an opaque image's alpha is a 204", async () => {
    const small = await get(url("?w=400&h=250&quality=high"));
    expect(small.headers["content-type"]).toBe("image/png");
    const original = await get(url("?quality=original"));
    expect(original.headers["content-type"]).toBe("image/png");
    expect(original.rawPayload.equals(Buffer.from(photo))).toBe(true);
    const opaque = new Uint8Array(await sharp(Buffer.from(photo)).removeAlpha().png().toBuffer());
    await vec.db.graphic.update({ where: { id: BigInt(pngId) }, data: { data: Buffer.from(opaque), sizeBytes: opaque.length } });
    try {
      const res = await get(url("?alpha=1"));
      expect(res.statusCode).toBe(204);
      expect(res.rawPayload.length).toBe(0);
    } finally {
      await vec.db.graphic.update({ where: { id: BigInt(pngId) }, data: { data: Buffer.from(photo), sizeBytes: photo.length } });
    }
  });

  it("the 400s: a bad quality, an alpha other than 1, an alpha on an SVG; an SVG ignores quality", async () => {
    const bad = await get(url("?quality=ultra"));
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("quality must be draft, high or original");
    const a = await get(url("?alpha=yes"));
    expect(a.statusCode).toBe(400);
    expect(a.json().error).toBe("alpha must be 1");
    const svgAlpha = await get(`/api/maps/${vec.nameId}/graphics/${svgId}/print.png?w=20&h=10&alpha=1`);
    expect(svgAlpha.statusCode).toBe(400);
    expect(svgAlpha.json().error).toBe("alpha is for a PNG graphic");
    const svg = await get(`/api/maps/${vec.nameId}/graphics/${svgId}/print.png?w=20&h=10`);
    const svgQ = await get(`/api/maps/${vec.nameId}/graphics/${svgId}/print.png?w=20&h=10&quality=high`);
    expect(svgQ.headers["content-type"]).toBe("image/png");
    expect(svgQ.rawPayload.equals(svg.rawPayload)).toBe(true);
  });

  it("maps.pdf equals the job composed over HTTP at each quality with the photo in the page", async () => {
    for (const quality of ["draft", "high", "original"]) {
      const pdf = await get(pdfUrl(vec.nameId, `?quality=${quality}`));
      expect(pdf.statusCode, quality).toBe(200);
      const job = (await get(jobUrl(vec.nameId, `?quality=${quality}`))).json() as PrintJob;
      const { out } = await composeOverHttp(vec.nameId, job);
      expect(Buffer.from(out.bytes).equals(pdf.rawPayload), quality).toBe(true);
    }
  }, 180_000);
});

// §9.3: skipped where poppler is missing, required under CI.
const poppler = (await hasTool("pdftocairo")) && (await hasTool("qpdf"));

describe.skipIf(!poppler && !process.env.CI)("flatten transparency (M4, §6.3, §8.5)", () => {
  // One sheet under a whole-sheet artwork on Multiply (qualifies), one plain sheet (does not).
  let flatSeq: number;
  let artId: number;
  let mapIds: string[] = [];
  let templateId: string;
  beforeAll(async () => {
    const db = vec.db;
    const art = await sharp({ create: { width: 64, height: 90, channels: 4, background: { r: 230, g: 180, b: 40, alpha: 0.7 } } }).png().toBuffer();
    artId = Number((await db.graphic.create({ data: { eventId: vec.eventId, name: "art.png", mime: "image/png", data: art, sizeBytes: art.length, widthPx: 64, heightPx: 90 } })).id);
    const template = await db.mapTemplate.create({
      data: {
        eventId: vec.eventId,
        name: "Flat A4",
        printScale: 7500,
        settings: { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: false, x: 0, y: 0, cellSizeMm: 5 }, appearance: defaultMapAppearance },
        objects: [{ id: "art", anchor: "page", kind: "image", graphicId: artId, x: 0, y: 0, width: 210, height: 297, blend: "multiply" }],
      },
    });
    templateId = template.id;
    const course = await db.course.findFirstOrThrow({ where: { eventId: vec.eventId, seq: courseSeq } });
    const flat = await db.courseMap.create({ data: { eventId: vec.eventId, name: "Lucka", kind: "course", courseId: course.id, templateId: template.id, windowCenter: { x: -70, y: 5 }, sortOrder: 9 } });
    flatSeq = flat.seq;
    mapIds = [flat.id];
  });
  afterAll(async () => {
    await vec.db.courseMap.deleteMany({ where: { id: { in: mapIds } } });
    await vec.db.mapTemplate.deleteMany({ where: { id: templateId } });
    await vec.db.graphic.deleteMany({ where: { id: BigInt(artId) } });
  });
  const both = () => `?maps=${flatSeq},${sheetSeqs[0]}`;

  /** Page `i`'s XObject filters and its decoded content. */
  async function pageOf(bytes: Uint8Array, i: number) {
    const pdf = await PDFDocument.load(bytes);
    const node = pdf.getPage(i).node;
    const res = node.Resources()!;
    const xo = res.lookup(PDFName.of("XObject"), PDFDict);
    const filters = xo.keys().map((k) => String((xo.lookup(k) as PDFRawStream).dict.get(PDFName.of("Filter"))));
    const c = node.Contents()!;
    const refs = c instanceof PDFArray ? c.asArray() : [c];
    const content = refs.map((r) => Buffer.from(decodePDFRawStream(pdf.context.lookup(r as PDFRef) as PDFRawStream).decode()).toString("latin1")).join("\n");
    return { filters, content, group: node.get(PDFName.of("Group")), vp: String(node.get(PDFName.of("VP")) ?? "") };
  }

  it("the job carries flatten only when asked, at version 14; the 400s are the same on both routes", async () => {
    const on = (await get(jobUrl(vec.nameId, `${both()}&flatten=1`))).json() as PrintJob;
    expect(on.version).toBe(14);
    expect(on.flatten).toBe(true);
    const off = (await get(jobUrl(vec.nameId, `${both()}&flatten=0`))).json() as PrintJob;
    expect("flatten" in off).toBe(false);
    expect(off).toEqual((await get(jobUrl(vec.nameId, both()))).json());
    for (const url of [jobUrl(vec.nameId, "?flatten=yes"), pdfUrl(vec.nameId, "?flatten=2")]) {
      const res = await get(url);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("flatten must be 0 or 1");
    }
  });

  it("maps.pdf flattens the qualifying page to one JPEG, keeps the plain page and the unflagged bytes, and passes qpdf --check", async () => {
    const plain = await get(pdfUrl(vec.nameId, both()));
    const zero = await get(pdfUrl(vec.nameId, `${both()}&flatten=0`));
    expect(zero.rawPayload.equals(plain.rawPayload)).toBe(true);
    const flat = await get(pdfUrl(vec.nameId, `${both()}&flatten=1`));
    expect(flat.statusCode).toBe(200);
    // Sheets print in the maps' order: the plain "Blå A4" first, then "Lucka".
    const page = await pageOf(flat.rawPayload, 1);
    expect(page.filters).toEqual(["/DCTDecode"]);
    expect(page.content).toMatch(/^q 595\.276 0 0 841\.89 0 0 cm \/\S+ Do Q$/);
    expect(page.group).toBeUndefined();
    const before = await pageOf(plain.rawPayload, 1);
    // `/Measure /GEO` kept (test.ocd is georeferenced).
    expect(page.vp).toMatch(/GEO/);
    expect(page.vp).toBe(before.vp);
    expect(before.content).toMatch(/\/BM \/Multiply|\/GS\d+ gs/);
    // The plain sheet keeps its content stream.
    expect((await pageOf(flat.rawPayload, 0)).content).toBe((await pageOf(plain.rawPayload, 0)).content);
    // Nothing qualifies: the unflagged bytes.
    const onlyPlain = `?maps=${sheetSeqs[0]}`;
    expect((await get(pdfUrl(vec.nameId, `${onlyPlain}&flatten=1`))).rawPayload.equals((await get(pdfUrl(vec.nameId, onlyPlain))).rawPayload)).toBe(true);
    expect(await qpdfCheck(flat.rawPayload)).toMatch(/No syntax or stream encoding errors/);
  }, 180_000);

  it("maps.pdf?flatten=1 equals the job composed over HTTP with the server's page rasteriser", async () => {
    const pdf = await get(pdfUrl(vec.nameId, `${both()}&flatten=1`));
    const job = (await get(jobUrl(vec.nameId, `${both()}&flatten=1`))).json() as PrintJob;
    await expect(composeOverHttp(vec.nameId, job)).rejects.toThrow("This host cannot flatten transparency");
    const { out } = await composeOverHttp(vec.nameId, job, rasterisePageWithPoppler);
    expect(Buffer.from(out.bytes).equals(pdf.rawPayload)).toBe(true);
  }, 180_000);
});

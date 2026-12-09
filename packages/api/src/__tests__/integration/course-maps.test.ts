import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { course, defaultMapAppearance } from "@oxygen/shared";
import { registerCourseMapRoutes } from "../../course-maps/routes.js";
import {
  createTestEvent,
  disconnect,
  type TestEventContext,
} from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { applyEventMap } from "../../event-map.js";
import { getBaseMapInfo, getBaseMapInfoOrNull } from "../../course-maps/map-source.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { hasTool, qpdfCheck } from "../../render/pdf-golden.js";

const hasQpdf = await hasTool("qpdf");

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let server: FastifyInstance;
let courseId: number;
let courseSeq: number;
let startControlId: string;
let finishControlId: string;
let mapBytes: Buffer;
const clubTemplateName = `Course-map-${randomUUID()}`;
const fixture = resolve(__dirname, "../../../../../e2e/test.ocd");

const settings = {
  printMarginMm: 3,
  mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
  appearance: defaultMapAppearance,
};

/**
 * An older map of the course: a row read from its template (`layout` NULL), as every row made before slice K's
 * K7b. No procedure makes one any more, so the fixture writes it; `templateId` null leaves it without a template.
 */
async function olderMap(name: string, templateId: string | null) {
  const course = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: courseSeq } });
  const last = await ctx.db.courseMap.findFirst({ where: { eventId: ctx.eventId, courseId: course.id }, orderBy: { sortOrder: "desc" } });
  return ctx.db.courseMap.create({ data: { eventId: ctx.eventId, name, kind: "course", courseId: course.id, templateId, sortOrder: (last?.sortOrder ?? -1) + 1 } });
}

beforeAll(async () => {
  ctx = await createTestEvent("course_maps");
  caller = makeCaller(ctx.event);
  const control1 = await ctx.db.control.create({
    data: {
      eventId: ctx.eventId,
      codes: "31",
      xpos: -20,
      ypos: 0,
      description: { d: "2.004" },
    },
  });
  const control2 = await ctx.db.control.create({
    data: {
      eventId: ctx.eventId,
      codes: "32",
      xpos: 20,
      ypos: 0,
    },
  });
  const start = await ctx.db.control.create({
    data: {
      eventId: ctx.eventId,
      status: "start",
      codes: "",
      xpos: -30,
      ypos: 0,
    },
  });
  startControlId = start.id;
  const finish = await ctx.db.control.create({
    data: {
      eventId: ctx.eventId,
      status: "finish",
      codes: "",
      xpos: 30,
      ypos: 0,
    },
  });
  finishControlId = finish.id;
  const course = await ctx.db.course.create({
    data: {
      eventId: ctx.eventId,
      name: "Blue",
      lengthM: 2_300,
      climbM: 45,
      // No `structure` and no geometry: the course reads its start and
      // finish from the columns (the event's first start / finish), as the
      // editor does (docs/course-print.md §5.2).
      courseControls: {
        create: [
          { position: 1, controlId: control1.id },
          { position: 2, controlId: control2.id },
        ],
      },
    },
  });
  courseId = course.seq;
  courseSeq = course.seq;
  // A real upload: the readers read the pinned document (docs/map-storage.md
  // §4.6). Per-run trailer: content-addressed rows are global.
  mapBytes = Buffer.concat([readFileSync(fixture), Buffer.from(`maps-${randomBytes(4).toString("hex")}`)]);
  const uploaded = await applyEventMap(ctx.db, ctx.eventId, "test.ocd", mapBytes);
  expect(uploaded.documentHash).toMatch(/^[0-9a-f]{64}$/);

  server = Fastify({ logger: false });
  registerCourseMapRoutes(server);
  await server.ready();
}, 60_000);

afterAll(async () => {
  await server.close();
  await ctx.db.clubMapTemplate.deleteMany({
    where: { name: clubTemplateName },
  });
  await ctx.cleanup();
  await disconnect();
});

describe("map file info and metadata", () => {
  // `size` is the source row's `size_bytes` (E5: map_files carries no
  // bytes), so the query never ships the blob to the API.
  it("reports the uploaded file's exact byte size without fetching it", async () => {
    const info = await caller.course.mapFileInfo();
    expect(info).not.toBeNull();
    expect(info!.fileName).toBe("test.ocd");
    expect(info!.size).toBe(mapBytes.byteLength);
    expect(Number.isInteger(info!.id)).toBe(true);
  });

  // The colour-stack fields and the render key went with the raster
  // (E4a); their columns with the drops (E5).
  it("answers without the colour-stack fields or the render key", async () => {
    const meta = await caller.course.mapMetadata();
    expect(meta).not.toBeNull();
    for (const gone of ["colorProfile", "colorOverrides", "northLinesBelow", "resolvedProfile", "resolvedBy", "renderKey"]) {
      expect(meta).not.toHaveProperty(gone);
    }
  });
});

describe("map templates and course maps", () => {
  it("an event's templates are not written any more: create, update, duplicate and delete refuse and write nothing (K7b)", async () => {
    // The event's templates are rows from before slice K: no procedure makes one, so the fixture writes them.
    const title = { id: "title", kind: "text", anchor: "page", x: 12, y: 20, text: "{course}", fontSizeMm: 4, color: "#000000" };
    const fields = { name: "A4 1:7500", paper: "A4" as const, orientation: "portrait" as const, printScale: 7500, settings, objects: [title] as never };
    const template = await ctx.db.mapTemplate.create({ data: { eventId: ctx.eventId, ...fields, autoKey: "A4-portrait-7500" } });
    await ctx.db.mapTemplate.create({ data: { eventId: ctx.eventId, ...fields, name: "A4 copy", autoKey: "A4-portrait-7500", isExtra: true } });
    const before = JSON.stringify(await ctx.db.mapTemplate.findMany({ where: { eventId: ctx.eventId }, orderBy: { seq: "asc" } }), (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    for (const refused of [
      caller.mapTemplate.create({ ...fields, name: "New" }),
      caller.mapTemplate.update({ id: template.seq, name: "Renamed" }),
      caller.mapTemplate.duplicate({ id: template.seq, name: "Another copy" }),
      caller.mapTemplate.delete({ id: template.seq }),
      // Also for a template that does not exist: nothing is read.
      caller.mapTemplate.delete({ id: 9999 }),
    ]) {
      await expect(refused).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    }
    expect(JSON.stringify(await ctx.db.mapTemplate.findMany({ where: { eventId: ctx.eventId }, orderBy: { seq: "asc" } }), (_k, v) => (typeof v === "bigint" ? v.toString() : v))).toBe(before);
  });

  it("applyToCourses gives a course without a map one with its own layout on the template's page, and refuses a course whose map has one", async () => {
    const [template, duplicate] = await caller.mapTemplate.list();
    await expect(
      caller.mapTemplate.applyToCourses({
        templateId: template.seq,
        courseIds: [courseId],
      }),
    ).resolves.toEqual({ created: 1, updated: 0, sheets: [] });
    const made = await ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId } });
    // The template's page, none of its objects; the template is only the row's anchor.
    expect(made.layout).toEqual({ paper: "A4", orientation: "portrait", printScale: 7500, printMarginMm: 3, mapFrame: settings.mapFrame, description: settings.description, objects: [] });
    expect([made.templateId, made.overrides, made.objects]).toEqual([template.id, {}, []]);
    // A map with its own layout reads no template: the call is refused whole and writes nothing.
    await expect(caller.mapTemplate.applyToCourses({ templateId: duplicate.seq, courseIds: [courseId] })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId } })).toMatchObject({ templateId: template.id, version: made.version });

    const maps = await caller.courseMap.list();
    expect(maps).toHaveLength(1);
    expect(maps[0]).toMatchObject({
      name: "Blue",
      courseId,
      templateId: template.seq,
    });
    expect(maps[0].validation.valid).toBe(true);
    // The list answers the sheet rows and their validation, not the overlay
    // (E-pages: Layout mode reads it through resolveSheet).
    expect(maps[0]).not.toHaveProperty("controls");
    expect(maps[0]).not.toHaveProperty("legs");
    expect(maps[0]).not.toHaveProperty("labelMode");
    expect(maps[0]).not.toHaveProperty("descriptionRows");
    expect(maps[0]).not.toHaveProperty("descriptionHeader");
    expect(maps[0].resolved?.window.width).toBeGreaterThan(0);
    const sheet = await caller.courseMap.resolveSheet({ seq: maps[0].seq });
    expect(sheet.controls.map((control) => control.id)).toEqual([startControlId, expect.any(String), expect.any(String), finishControlId]);
    // Print sheet = the course editor's sheet: header + start + controls +
    // finish (with the measured last-control → finish distance).
    expect(sheet.block.header).toMatchObject({ courseName: "Blue" });
    const rows = sheet.block.rows;
    expect(rows.map((row) => row.kind)).toEqual(["start", "control", "control", "finish"]);
    expect(rows[1]).toMatchObject({ sequence: 1, code: "31", description: { d: "2.004" } });
    expect(rows[2]).toMatchObject({ sequence: 2, code: "32", description: null });
    expect(rows[3]).toMatchObject({ kind: "finish", symbolKey: "14.3" });
  });

  it("supports several maps per course and a single all-controls map", async () => {
    const template = (await caller.mapTemplate.list())[0];
    const second = await caller.courseMap.create({
      name: "Blue part 2",
      courseId,
      templateId: template.seq,
      kind: "course",
      overrides: {},
      objects: [],
    });
    expect(second.sortOrder).toBe(1);
    // A made map has its own layout: it is saved whole.
    const label = { id: "map-label", kind: "text" as const, anchor: "page" as const, x: 10, y: 20, text: "{course}", fontSizeMm: 4, color: "#000000" };
    await caller.courseMap.saveLayout({
      id: second.seq,
      windowCenter: { x: 12, y: 34 },
      layout: { ...second.layout!, printScale: 8000, description: { visible: false, x: 10, y: 10, cellSizeMm: 5 }, objects: [label] },
    });
    const saved = await ctx.db.courseMap.findUniqueOrThrow({
      where: { id: second.id },
      include: { template: true },
    });
    expect(saved.windowCenter).toEqual({ x: 12, y: 34 });
    expect(saved.layout).toMatchObject({ printScale: 8000, objects: [label] });
    expect([saved.overrides, saved.objects]).toEqual([{}, []]);
    // saveLayout writes the map only; its anchor keeps its own objects, and the map draws none of them.
    expect((saved.template?.objects as Array<{ id: string }>).map((o) => o.id)).toEqual(["title"]);

    const allControlsMap = await caller.courseMap.create({
      name: "All controls",
      kind: "all_controls",
      courseId: null,
      templateId: template.seq,
      overrides: {},
      objects: [],
    });
    const listed = await caller.courseMap.list();
    const resolvedAllControls = listed.find(
      (map) => map.seq === allControlsMap.seq,
    );
    expect(resolvedAllControls?.validation.valid).toBe(true);
    const allSheet = await caller.courseMap.resolveSheet({ seq: allControlsMap.seq });
    expect(allSheet.controls.map((control) => control.id)).toEqual(
      expect.arrayContaining([startControlId, finishControlId]),
    );
    expect(allSheet.block.rows.map((row) => row.code)).toEqual(["31", "32"]);
    await expect(
      caller.courseMap.create({
        kind: "all_controls",
        courseId: null,
        templateId: template.seq,
        overrides: {},
        objects: [],
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("update: CONFLICT on a stale baseVersion, last writer wins without one (course-layout.md §2)", async () => {
    const template = (await caller.mapTemplate.list())[0];
    const sheet = await caller.courseMap.create({ name: "Rename me", courseId: courseSeq, templateId: template.seq, kind: "course", overrides: {}, objects: [] });
    const renamed = await caller.courseMap.update({ id: sheet.seq, name: "Renamed", baseVersion: sheet.version });
    expect(renamed.name).toBe("Renamed");
    expect(renamed.version).not.toBe(sheet.version);
    await expect(caller.courseMap.update({ id: sheet.seq, name: "Stale", baseVersion: sheet.version })).rejects.toMatchObject({
      code: "CONFLICT",
      cause: expect.objectContaining({ data: expect.objectContaining({ kind: "sheet", id: sheet.seq, version: renamed.version, differing: null }) }),
    });
    expect((await ctx.db.courseMap.findUniqueOrThrow({ where: { id: sheet.id } })).name).toBe("Renamed");
    await expect(caller.courseMap.update({ id: sheet.seq, name: "LWW" })).resolves.toMatchObject({ name: "LWW" });
    await caller.courseMap.delete({ id: sheet.seq });
  });

  it("resolveSheet: a sheet as Layout mode reads it — page, window, text values, block, template / sheet split (course-layout.md §1)", async () => {
    const template = (await caller.mapTemplate.list())[0];
    const stored = await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: template.seq } });
    // An older map (a row read from its template), as rows made before K7b: the fields form of saveLayout is theirs.
    const sheet = await olderMap("Layout read", stored.id);
    const label = { id: "sheet-label", kind: "text" as const, anchor: "page" as const, x: 20, y: 30, text: "{course}", fontSizeMm: 4, color: "#000000" };
    await caller.courseMap.saveLayout({
      id: sheet.seq,
      windowCenter: { x: 5, y: -7 },
      printScale: 10000,
      description: { visible: true, x: 140, y: 12, cellSizeMm: 6 },
      objects: [label],
    });
    const r = await caller.courseMap.resolveSheet({ seq: sheet.seq });
    expect(r.scope).toBe("sheet");
    expect(r.sheet).toMatchObject({ seq: sheet.seq, courseSeq, windowCenter: { x: 5, y: -7 }, objects: [label] });
    expect(r.sheet!.overrides.printScale).toBe(10000);
    expect(r.template.seq).toBe(template.seq);
    expect(r.template.objects).toEqual(stored.objects);
    expect(r.courseSeq).toBe(courseSeq);
    expect(r.window.minX + r.window.width / 2).toBeCloseTo(5, 6);
    expect(r.window.minY + r.window.height / 2).toBeCloseTo(-7, 6);
    expect(r.page.window).toEqual(r.window);
    expect(r.page.frame).toEqual(settings.mapFrame);
    expect(r.page.paper.widthMm).toBeGreaterThan(0);
    expect(r.page.objects).toEqual([...(stored.objects as unknown[]), label]);
    expect(r.page.textValues).toMatchObject({ course: "Blue", scale: "1:10000" });
    expect(r.page.description).toMatchObject({ x: 140, y: 12, cellSizeMm: 6, title: "Blue" });
    expect(r.page.description!.rows.map((row) => row.code)).toEqual(expect.arrayContaining(["31", "32"]));
    expect(r.descriptionRowCount).toBe(r.page.description!.rows.length);
    expect(r.block).toEqual({ rows: r.page.description!.rows, header: r.page.description!.header, title: "Blue" });
    expect(r.descriptionHeaderRows).toBe(3);
    // Base map 1:7 500 printed at 1:10 000; the enlargement is the editor's to compute (no map-anchored objects read it, F12).
    expect(r.mapScale).toBe(7500);
    expect(r).not.toHaveProperty("overprintScale");
    expect(r.labelMode).toBe("sequence");
    expect(r.controls.map((c) => c.code)).toEqual(expect.arrayContaining(["31", "32"]));
    // The course's other sheets count for "outside every sheet".
    expect(r.windows.length).toBeGreaterThan(1);
    expect(r.windows[0]).toEqual(r.window);
    // saveLayout never writes the template (Layout mode's sheet scope).
    await caller.courseMap.saveLayout({ id: sheet.seq, windowCenter: { x: 6, y: -7 }, printScale: 10000, description: { visible: true, x: 140, y: 12, cellSizeMm: 6 }, objects: [] });
    const kept = await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: template.seq } });
    expect(kept.objects).toEqual(stored.objects);
    await caller.courseMap.delete({ id: sheet.seq });
    // A sheet without a template has nothing to lay out.
    const bare = await olderMap("No template", null);
    await expect(caller.courseMap.resolveSheet({ seq: bare.seq })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    // And no write takes an older map's template away (K7b): it could not be read without it.
    const kept2 = await olderMap("Keeps its template", stored.id);
    await expect(caller.courseMap.update({ id: kept2.seq, templateId: null })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect((await ctx.db.courseMap.findUniqueOrThrow({ where: { id: kept2.id } })).templateId).toBe(stored.id);
    await caller.courseMap.delete({ id: kept2.seq });
    await caller.courseMap.delete({ id: bare.seq });
  });

  it("resolveSheet: a template previewed with a course, and NOT_FOUND for unknown rows", async () => {
    const template = (await caller.mapTemplate.list())[0];
    const r = await caller.courseMap.resolveSheet({ templateSeq: template.seq, courseSeq });
    expect(r.scope).toBe("template");
    expect(r.sheet).toBeNull();
    expect(r.courseSeq).toBe(courseSeq);
    expect(r.page.textValues).toMatchObject({ course: "Blue" });
    expect(r.window.minX + r.window.width / 2).toBeCloseTo(0, 6);
    const bare = await caller.courseMap.resolveSheet({ templateSeq: template.seq });
    expect(bare.courseSeq).toBeNull();
    expect(bare.controls).toEqual([]);
    // Base map and print scale are both 1:7500: the window matches the frame
    // in millimetres, centred on the map origin (was previewLayout's case).
    expect(bare.window.width).toBeCloseTo(settings.mapFrame.width);
    expect(bare.window.height).toBeCloseTo(settings.mapFrame.height);
    expect(bare.window.minX + bare.window.width / 2).toBeCloseTo(0);
    expect(bare.page.textValues).toMatchObject({ course: "", controls: "0", scale: `1:${template.printScale}`, date: "2026-01-01" });
    await expect(caller.courseMap.resolveSheet({ seq: 900_001 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.courseMap.resolveSheet({ templateSeq: 900_001 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.courseMap.resolveSheet({ templateSeq: template.seq, courseSeq: 900_001 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("description instructions written by course.update reach Layout mode's block and the print rows, anchored by public id (E3b)", async () => {
    const template = (await caller.mapTemplate.list())[0];
    const { version } = await caller.course.detail({ id: courseSeq });
    // After control 31 (its punch code; its seq differs), and a finish variant.
    await caller.course.update({
      id: courseSeq,
      descriptionInstructions: { specials: [{ afterControlId: 31, kind: "13.2", lengthM: 120 }], finish: { kind: "14.1", lengthM: 80 } },
      baseVersion: version,
    });
    try {
      const expected = [
        { kind: "start" },
        { kind: "control", code: "31" },
        { kind: "special", symbolKey: "13.2", lengthM: 120 },
        { kind: "control", code: "32" },
        { kind: "finish", symbolKey: "14.1", lengthM: 80 },
      ];
      const r = await caller.courseMap.resolveSheet({ templateSeq: template.seq, courseSeq });
      expect(r.block!.rows).toMatchObject(expected);
      const printed = (await caller.courseMap.list()).find((m) => m.courseId === courseSeq)!;
      expect((await caller.courseMap.resolveSheet({ seq: printed.seq })).block.rows).toMatchObject(expected);
    } finally {
      await caller.course.update({ id: courseSeq, descriptionInstructions: null });
    }
  });

  it("round-trips templates through the club library", async () => {
    const template = (await caller.mapTemplate.list())[0];
    const saved = await caller.mapTemplate.saveToClub({
      templateId: template.seq,
      name: clubTemplateName,
    });
    await expect(caller.mapTemplate.listClub()).resolves.toContainEqual({
      id: saved.id,
      name: clubTemplateName,
      paper: template.paper,
      orientation: template.orientation,
      printScale: template.printScale,
    });
    const loaded = await caller.mapTemplate.loadFromClub({
      clubTemplateId: saved.id,
      name: "Loaded from club",
    });
    expect(Object.keys(loaded)).toEqual(["template"]);
    expect(loaded.template).toMatchObject({
      paper: template.paper,
      printScale: template.printScale,
      settings: template.settings,
      objects: template.objects,
    });
  });

  it("refuses a map-anchored layout object on every write: F12 made them course objects (course-layer.md §3.6)", async () => {
    const template = (await caller.mapTemplate.list())[0];
    // `anchor: "map"` is not in the schema any more: refused at the boundary (as from a client of an older image).
    const mapMark = { id: "map-mark", kind: "rectangle", anchor: "map", x: 10, y: 10, width: 5, height: 5, fillMode: "outOfBounds" } as never;
    const sheet = (await caller.courseMap.list()).find((m) => m.kind === "course")!;
    await expect(caller.mapTemplate.update({ id: template.seq, objects: [mapMark] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.courseMap.saveLayout({
      id: sheet.seq,
      windowCenter: { x: 0, y: 0 },
      printScale: 10000,
      description: { visible: false, x: 10, y: 10, cellSizeMm: 5 },
      objects: [mapMark],
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.courseMap.saveLayout({ id: sheet.seq, windowCenter: null, layout: { ...sheet.layout!, objects: [mapMark] } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await caller.mapTemplate.list())[0].objects.map((o) => o.anchor)).not.toContain("map");
  });
});

describe("course map REST rendering", () => {
  it("serves no window.png (the layout editor's raster went in E4a)", async () => {
    const response = await server.inject({
      method: "GET",
      url: `/api/maps/${ctx.nameId}/window.png?cx=0&cy=0&wMm=60&hMm=60&printScale=7500&dpi=72`,
    });
    expect(response.statusCode).toBe(404);
  });

  it("returns one composed PDF page per map for a selected course", async () => {
    const response = await server.inject({
      method: "GET",
      url: `/api/maps/${ctx.nameId}/maps.pdf?courses=${courseSeq}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/pdf");
    expect(response.headers["x-print-pipeline"]).toBeUndefined();
    const pdf = await PDFDocument.load(response.rawPayload);
    expect(pdf.getPageCount()).toBe(2);
    // The composer draws the overprint (docs/course-print.md §8;
    // course-print.test.ts asserts the page content).
  });

  it("exports the all-controls map as one composed page", async () => {
    const allControlsMap = (await caller.courseMap.list()).find(
      (map) => map.kind === "all_controls",
    );
    if (!allControlsMap) throw new Error("Expected an all-controls map");
    const response = await server.inject({
      method: "GET",
      url: `/api/maps/${ctx.nameId}/maps.pdf?maps=${allControlsMap.seq}`,
    });
    expect(response.statusCode).toBe(200);
    expect((await PDFDocument.load(response.rawPayload)).getPageCount()).toBe(1);
  });

});

describe("getBaseMapInfo under a pinned document", () => {
  let vec: TestEventContext;
  let documentHash: string;

  beforeAll(async () => {
    vec = await createTestEvent("course_maps_vec");
    // Per-run trailer: content-addressed rows are global (see map-documents.test.ts).
    const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`base-${randomBytes(4).toString("hex")}`)]);
    const applied = await applyEventMap(vec.db, vec.eventId, "test.ocd", bytes);
    expect(applied.documentHash).toMatch(/^[0-9a-f]{64}$/);
    documentHash = applied.documentHash!;
  }, 60_000);

  afterAll(async () => {
    await vec?.cleanup();
  });

  it("getBaseMapInfo: every pinned event carries its document hash", async () => {
    const other = await getBaseMapInfo(ctx.db, ctx.eventId);
    const doc = await getBaseMapInfo(vec.db, vec.eventId);
    expect(other.document).toEqual({ hash: other.version });
    expect(doc.scale).toBe(other.scale);
    expect(doc.meridianTiltDeg).toBeCloseTo(other.meridianTiltDeg, 3);
    expect(doc.document).toEqual({ hash: documentHash });
    expect(doc.version).toBe(documentHash);
  });

  it("an event without a pinned document has no base map (no OCAD fallback, docs/map-storage.md §4.6)", async () => {
    await vec.db.mapFile.updateMany({ where: { eventId: vec.eventId }, data: { documentHash: null } });
    clearEventDocumentCaches();
    try {
      await expect(getBaseMapInfo(vec.db, vec.eventId)).rejects.toThrow("No base map uploaded");
      expect(await getBaseMapInfoOrNull(vec.db, vec.eventId)).toBeNull();
    } finally {
      await vec.db.mapFile.updateMany({ where: { eventId: vec.eventId }, data: { documentHash } });
      clearEventDocumentCaches();
    }
  });
});

describe("maps.pdf through the composer", () => {
  // docs/course-print.md §8.1: every event prints its pinned document
  // through the composer (E3). Without a pin there is no base map
  // (slice E1); a composer error, an unaligned colour stack included, is
  // a 400 with the reason.
  let vec: TestEventContext;
  let documentHash: string;
  let courseMapSeqs: number[];
  const pdfUrl = (nameId: string, query = "") => `/api/maps/${nameId}/maps.pdf${query}`;

  beforeAll(async () => {
    vec = await createTestEvent("course_maps_pdf");
    const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`pdf-${randomBytes(4).toString("hex")}`)]);
    const applied = await applyEventMap(vec.db, vec.eventId, "test.ocd", bytes);
    documentHash = applied.documentHash!;
    clearEventDocumentCaches();
    const db = vec.db;
    const mk = (codes: string, xpos: number, ypos: number, extra: Record<string, unknown> = {}) =>
      db.control.create({ data: { eventId: vec.eventId, codes, xpos, ypos, ...extra } });
    const c31 = await mk("31", -80, 0, { description: { d: "2.004" } });
    const c32 = await mk("32", -60, 15);
    await mk("", -95, -10, { status: "start" });
    const a4 = await db.mapTemplate.create({ data: { eventId: vec.eventId, name: "A4", printScale: 7500, settings } });
    const a5 = await db.mapTemplate.create({ data: { eventId: vec.eventId, name: "A5", paper: "A5", printScale: 7500, settings: { ...settings, mapFrame: { x: 5, y: 5, width: 138, height: 200 }, description: { ...settings.description, visible: false } } } });
    const course = await db.course.create({
      data: { eventId: vec.eventId, name: "Röd", lengthM: 2100, climbM: 30, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } },
    });
    const maps = [
      await db.courseMap.create({ data: { eventId: vec.eventId, name: "Röd A4", kind: "course", courseId: course.id, templateId: a4.id, windowCenter: { x: -70, y: 5 } } }),
      await db.courseMap.create({ data: { eventId: vec.eventId, name: "Röd A5", kind: "course", courseId: course.id, templateId: a5.id, windowCenter: { x: -70, y: 5 }, sortOrder: 1 } }),
      await db.courseMap.create({ data: { eventId: vec.eventId, name: "Alla", kind: "all_controls", templateId: a4.id, windowCenter: { x: -70, y: 5 } } }),
    ];
    courseMapSeqs = maps.map((m) => m.seq);
  }, 90_000);

  afterAll(async () => {
    await vec?.cleanup();
  });

  it("one composed PDF, one page per map at the template's paper size", async () => {
    const res = await server.inject({ method: "GET", url: pdfUrl(vec.nameId) });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/pdf");
    expect(res.headers["x-print-pipeline"]).toBeUndefined();
    expect(res.headers["content-disposition"]).toContain("_maps.pdf");
    const pdf = await PDFDocument.load(res.rawPayload);
    expect(pdf.getPageCount()).toBe(3);
    const sizes = pdf.getPages().map((p) => [p.getWidth(), p.getHeight()].map((v) => Math.round((v * 25.4) / 72)));
    expect(sizes).toEqual([[210, 297], [148, 210], [210, 297]]);
    const event = await vec.db.event.findUniqueOrThrow({ where: { id: vec.eventId } });
    expect(pdf.getTitle()).toBe(`${event.name} maps`);
    expect(pdf.getCreator()).toBe("Oxygen");
  }, 60_000);

  it("a single map keeps the legacy file name; the selection query works as before", async () => {
    const res = await server.inject({ method: "GET", url: pdfUrl(vec.nameId, `?maps=${courseMapSeqs[1]}`) });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toContain(`${vec.nameId}_Ro_d_A5.pdf`);
    const pdf = await PDFDocument.load(res.rawPayload);
    expect(pdf.getPageCount()).toBe(1);
    const event = await vec.db.event.findUniqueOrThrow({ where: { id: vec.eventId } });
    expect(pdf.getTitle()).toBe(`${event.name} · Röd A5`);
    const missing = await server.inject({ method: "GET", url: pdfUrl(vec.nameId, "?maps=99999") });
    expect(missing.statusCode).toBe(400);
  }, 60_000);

  it.skipIf(!hasQpdf && !process.env.CI)("qpdf --check is clean", async () => {
    const res = await server.inject({ method: "GET", url: pdfUrl(vec.nameId) });
    expect(await qpdfCheck(res.rawPayload)).toMatch(/No syntax or stream encoding errors/);
  }, 60_000);

  it("a readout-path request is answered while a large print composes (print worker, §8.2)", async () => {
    // 150 more pages on top of the three: composing them takes a while, none of it on this event loop.
    const a4 = await vec.db.mapTemplate.findFirstOrThrow({ where: { eventId: vec.eventId, name: "A4" } });
    const course = await vec.db.course.findFirstOrThrow({ where: { eventId: vec.eventId } });
    const extra = await Promise.all(
      Array.from({ length: 150 }, (_, i) =>
        vec.db.courseMap.create({ data: { eventId: vec.eventId, name: `Extra ${i}`, kind: "course", courseId: course.id, templateId: a4.id, windowCenter: { x: -70, y: 5 }, sortOrder: 10 + i } }),
      ),
    );
    try {
      const vecCaller = makeCaller(vec.event);
      await vecCaller.race.recentActivity(); // warm the path
      const started = performance.now();
      let printDoneAt = 0;
      const print = server.inject({ method: "GET", url: pdfUrl(vec.nameId) }).then((r) => {
        printDoneAt = performance.now();
        return r;
      });
      // Ask for a readout-path answer repeatedly while it composes.
      const latencies: number[] = [];
      while (!printDoneAt && latencies.length < 200) {
        const t = performance.now();
        await vecCaller.race.recentActivity();
        latencies.push(performance.now() - t);
        await new Promise((r) => setTimeout(r, 10));
      }
      const res = await print;
      expect(res.statusCode).toBe(200);
      expect((await PDFDocument.load(res.rawPayload)).getPageCount()).toBe(153);
      // The print outlasted the probes (otherwise this proves nothing) and every probe was prompt.
      expect(latencies.length).toBeGreaterThanOrEqual(3);
      expect(printDoneAt - started).toBeGreaterThan(latencies.length * 10);
      expect(Math.max(...latencies)).toBeLessThan(500);
    } finally {
      await vec.db.courseMap.deleteMany({ where: { id: { in: extra.map((m) => m.id) } } });
    }
  }, 180_000);

  it("an event without a pinned document has no base map to print (slice E1: no OCAD fallback)", async () => {
    await vec.db.mapFile.updateMany({ where: { eventId: vec.eventId }, data: { documentHash: null } });
    clearEventDocumentCaches();
    try {
      const res = await server.inject({ method: "GET", url: pdfUrl(vec.nameId) });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("No base map uploaded");
    } finally {
      await vec.db.mapFile.updateMany({ where: { eventId: vec.eventId }, data: { documentHash } });
      clearEventDocumentCaches();
    }
  }, 60_000);

  it("any composer error is a 400; there is no other path to fall back to", async () => {
    const failing = Fastify({ logger: false });
    registerCourseMapRoutes(failing, {
      renderCoursePages: async () => {
        throw new Error("composer bug");
      },
    });
    await failing.ready();
    try {
      const res = await failing.inject({ method: "GET", url: pdfUrl(vec.nameId) });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("composer bug");
    } finally {
      await failing.close();
    }
  }, 60_000);

  it("an unaligned colour stack is a 400 with the reason", async () => {
    const unaligned = Fastify({ logger: false });
    registerCourseMapRoutes(unaligned, {
      renderCoursePages: async () => {
        throw new course.CourseStackError("document colour stack is not aligned");
      },
    });
    await unaligned.ready();
    try {
      const res = await unaligned.inject({ method: "GET", url: pdfUrl(vec.nameId) });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("document colour stack is not aligned");
      expect(res.headers["x-print-pipeline"]).toBeUndefined();
    } finally {
      await unaligned.close();
    }
  }, 60_000);
});

describe("graphics library", () => {
  const svgUpload = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" fill="#336699"/></svg>`,
  );
  let eventGraphicId: number;
  let clubGraphicId: number;

  it("uploads, lists and serves an event graphic", async () => {
    const uploaded = await caller.graphics.upload({
      name: "Club logo",
      scope: "event",
      fileDataBase64: svgUpload.toString("base64"),
    });
    eventGraphicId = uploaded.id;
    expect(uploaded).toMatchObject({
      name: "Club logo",
      mime: "image/svg+xml",
      sizeBytes: svgUpload.byteLength,
      club: false,
    });

    const listed = await caller.graphics.list();
    expect(listed.find((row) => row.id === eventGraphicId)).toMatchObject({
      name: "Club logo",
      club: false,
    });

    const served = await server.inject({
      method: "GET",
      url: `/api/maps/${ctx.nameId}/graphics/${eventGraphicId}`,
    });
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toContain("image/svg+xml");
    expect(served.rawPayload.equals(svgUpload)).toBe(true);
  });

  it("rejects active SVG content and unknown formats", async () => {
    await expect(
      caller.graphics.upload({
        name: "Evil",
        scope: "event",
        fileDataBase64: Buffer.from(
          `<svg viewBox="0 0 1 1"><script>x()</script></svg>`,
        ).toString("base64"),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.graphics.upload({
        name: "Not an image",
        scope: "event",
        fileDataBase64: Buffer.from("plain text").toString("base64"),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("copies an event graphic to the club library", async () => {
    const copy = await caller.graphics.saveToClub({ id: eventGraphicId });
    clubGraphicId = copy.id;
    expect(copy).toMatchObject({ name: "Club logo", club: true });

    const listed = await caller.graphics.list();
    expect(listed.find((row) => row.id === clubGraphicId)).toMatchObject({
      club: true,
    });
    // Event graphics sort before club graphics.
    expect(
      listed.findIndex((row) => row.id === eventGraphicId),
    ).toBeLessThan(listed.findIndex((row) => row.id === clubGraphicId));
  });

  it("embeds placed graphics into the exported PDF page", async () => {
    const maps = await caller.courseMap.list();
    const map = maps.find((row) => row.kind === "course");
    if (!map) throw new Error("Expected a course map");
    const logo = { id: "logo", kind: "image" as const, anchor: "page" as const, graphicId: eventGraphicId, x: 10, y: 10, width: 30, height: 30, knockout: true };
    await caller.courseMap.saveLayout({
      id: map.seq,
      windowCenter: { x: 0, y: 0 },
      layout: { ...map.layout!, printScale: 7500, description: { visible: false, x: 10, y: 10, cellSizeMm: 5 }, objects: [logo] },
    });
    // J15: the knockout flag is stored on the page object.
    const stored = await ctx.db.courseMap.findUniqueOrThrow({ where: { id: map.id } });
    expect((stored.layout as { objects: unknown[] }).objects).toEqual([expect.objectContaining({ id: "logo", knockout: true })]);
    const response = await server.inject({
      method: "GET",
      url: `/api/maps/${ctx.nameId}/maps.pdf?maps=${map.seq}`,
    });
    expect(response.statusCode).toBe(200);
    // The composer embeds the graphic as an image XObject on the page
    // (course-print.test.ts "images" checks the bytes).
    const pdf = await PDFDocument.load(response.rawPayload);
    expect(pdf.getPageCount()).toBe(1);
  });

  it("deletes graphics and reports missing ones", async () => {
    await expect(
      caller.graphics.delete({ id: eventGraphicId }),
    ).resolves.toEqual({ ok: true });
    await expect(
      caller.graphics.delete({ id: clubGraphicId }),
    ).resolves.toEqual({ ok: true });
    await expect(
      caller.graphics.delete({ id: eventGraphicId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const served = await server.inject({
      method: "GET",
      url: `/api/maps/${ctx.nameId}/graphics/${eventGraphicId}`,
    });
    expect(served.statusCode).toBe(404);
  });
});

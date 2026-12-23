/**
 * Integration tests for the course-editor API groundwork:
 *
 *   - control.create / control.update with map positions (xpos/ypos in
 *     paper mm) and WGS84 derivation via the uploaded map's CRS
 *   - IOF control descriptions stored on the control row
 *   - control.restore (undo of soft delete)
 *   - the course as drawn (its layer over the stored sequence, the shape
 *     `courses.geometry` held until E5) and its derived legs / length
 *     (`length_source: "derived"`) when a control moves or a course's
 *     control sequence changes
 *
 * Uses the synthetic OCAD fixture `e2e/test.ocd` as the event map so the
 * CRS/scale-dependent paths (lat/lng derivation, length computation) run
 * for real.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import {
  createTestEvent,
  disconnect,
  type TestEventContext,
} from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { uploadEventMap } from "../helpers/upload-map.js";
import { drawnCourse } from "../helpers/course-drawn.js";
import { publicControlId } from "../../control-id.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(__dirname, "../../../../../e2e/test.ocd");

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let mapScale: number;

beforeAll(async () => {
  ctx = await createTestEvent("control_editor");
  caller = makeCaller(ctx.event);

  const buf = readFileSync(FIXTURE);
  await uploadEventMap(caller, ctx.nameId, buf);
  const meta = await caller.course.mapMetadata();
  expect(meta).not.toBeNull();
  mapScale = meta!.scale;
});

afterAll(async () => {
  await ctx.cleanup();
  await disconnect();
});

describe("control.create with position + description", () => {
  it("persists xpos/ypos, derives lat/lng from the map CRS, stores the description", async () => {
    const created = await caller.control.create({
      codes: "101",
      xpos: 50,
      ypos: -40,
      description: { d: "2.001", g: "11.143" },
    });
    expect(created.id).toBe(101);

    const row = await ctx.db.control.findFirst({
      where: { eventId: ctx.eventId, codes: "101" },
    });
    expect(row?.xpos).toBe(50);
    expect(row?.ypos).toBe(-40);
    // The fixture is georeferenced — WGS84 must resolve to real values.
    expect(row?.lat).not.toBeNull();
    expect(row?.lng).not.toBeNull();
    expect(row?.lat).not.toBe(0);
    expect(row?.description).toEqual({ d: "2.001", g: "11.143" });

    const detail = await caller.control.detail({ id: 101 });
    expect(detail.description).toEqual({ d: "2.001", g: "11.143" });

    const coords = await caller.course.controlCoordinates();
    const c = coords.find((x) => x.id === 101);
    expect(c?.mapX).toBe(50);
    expect(c?.mapY).toBe(-40);
    expect(c?.description).toEqual({ d: "2.001", g: "11.143" });
  });

  it("rejects xpos without ypos", async () => {
    await expect(
      caller.control.create({ codes: "102", xpos: 10 }),
    ).rejects.toThrow(/xpos and ypos/i);
  });

  it("creates without position (unplaced) — lat/lng stay null", async () => {
    await caller.control.create({ codes: "103" });
    const row = await ctx.db.control.findFirst({
      where: { eventId: ctx.eventId, codes: "103" },
    });
    expect(row?.xpos).toBe(0);
    expect(row?.lat).toBeNull();
  });
});

describe("control.update position / description", () => {
  it("moves a control and re-derives lat/lng", async () => {
    await caller.control.create({ codes: "111", xpos: 10, ypos: 10 });
    const before = await ctx.db.control.findFirst({
      where: { eventId: ctx.eventId, codes: "111" },
    });
    await caller.control.update({ id: 111, xpos: 20, ypos: 30 });
    const after = await ctx.db.control.findFirst({
      where: { eventId: ctx.eventId, codes: "111" },
    });
    expect(after?.xpos).toBe(20);
    expect(after?.ypos).toBe(30);
    expect(after?.lat).not.toBe(before?.lat);
  });

  it("updates and clears the description", async () => {
    await caller.control.create({ codes: "112" });
    await caller.control.update({ id: 112, description: { d: "1.009" } });
    let detail = await caller.control.detail({ id: 112 });
    expect(detail.description).toEqual({ d: "1.009" });

    await caller.control.update({ id: 112, description: null });
    detail = await caller.control.detail({ id: 112 });
    expect(detail.description).toBeNull();
  });
});

describe("course geometry regeneration", () => {
  it("course.create with controls generates straight-leg editor geometry + length", async () => {
    await caller.control.create({ codes: "121", xpos: 0, ypos: 10 });
    await caller.control.create({ codes: "122", xpos: 30, ypos: 50 }); // 50 mm leg
    const course = await caller.course.create({
      name: "EditorGeom-A",
      controlIds: [121, 122],
    });

    const row = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
    });
    // E6: the length provenance the export and the Eventor sync read.
    expect(row?.lengthSource).toBe("derived");
    const geom = await drawnCourse(ctx.db, ctx.eventId, row!.id);
    const legs = geom.features.filter((f) => f.geometry.type === "LineString");
    const points = geom.features.filter((f) => f.geometry.type === "Point");
    expect(legs.length).toBeGreaterThanOrEqual(1);
    expect(points.length).toBeGreaterThanOrEqual(2);
    // 50 mm × scale / 1000 → meters for the 121→122 leg; total length must
    // be at least that.
    expect(row?.lengthM).toBeGreaterThanOrEqual(
      Math.round((50 * mapScale) / 1000),
    );
    expect(row?.legs).toMatch(/^\d+(;\d+)*;$/);
  });

  it("course.setStructure with bends measures the legs along them; style never changes a length (F1)", async () => {
    await caller.control.create({ codes: "171", xpos: 10, ypos: 10 });
    await caller.control.create({ codes: "172", xpos: 40, ypos: 10 });
    await caller.control.create({ codes: "173", xpos: 40, ypos: 50 });
    const straight = await caller.course.create({ name: "Bends-straight" });
    const bent = await caller.course.create({ name: "Bends-bent" });
    await caller.course.setStructure({
      courseId: straight.id,
      structure: { version: 1, id: "s", orderMode: "ordered", items: [{ siteId: 171 }, { siteId: 172 }, { siteId: 173 }] },
    });
    await caller.course.setStructure({
      courseId: bent.id,
      structure: {
        version: 1,
        id: "b",
        orderMode: "ordered",
        // 171 → (10, 50) → 172: 40 + 50 mm instead of 30; 172 → 173 drawn as nothing, still 40 mm.
        items: [{ siteId: 171 }, { siteId: 172, leg: { style: "marked_route", bends: [{ x: 10, y: 50 }] } }, { siteId: 173, leg: { style: "none" } }],
      },
    });
    const rowOf = (seq: number) => ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });
    const s = await rowOf(straight.id);
    const b = await rowOf(bent.id);
    const m = (mm: number) => Math.round((mm * mapScale) / 1000);
    const sl = s.legs!.split(";").filter(Boolean).map(Number);
    const bl = b.legs!.split(";").filter(Boolean).map(Number);
    expect(bl).toHaveLength(sl.length);
    const i = sl.indexOf(m(30));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(sl[i + 1]).toBe(m(40));
    expect(bl[i]).toBe(m(90));
    expect(bl[i + 1]).toBe(m(40));
    expect(b.lengthM! - s.lengthM!).toBeGreaterThanOrEqual(m(60) - 1);
    expect(b.lengthM! - s.lengthM!).toBeLessThanOrEqual(m(60) + 1);
    expect(b.lengthSource).toBe("derived");

    // A pair the course runs twice: each visit's own leg (the first bent, the second straight).
    const twice = await caller.course.create({ name: "Bends-twice" });
    await caller.course.setStructure({
      courseId: twice.id,
      structure: {
        version: 1,
        id: "t",
        orderMode: "ordered",
        items: [{ siteId: 171 }, { siteId: 172, leg: { bends: [{ x: 10, y: 50 }] } }, { siteId: 171 }, { siteId: 172 }],
      },
    });
    const tl = (await rowOf(twice.id)).legs!.split(";").filter(Boolean).map(Number);
    const k = tl.indexOf(m(90));
    expect(k).toBeGreaterThanOrEqual(0);
    expect(tl.slice(k, k + 3)).toEqual([m(90), m(30), m(30)]);
  });

  it("course.setStructure with handles stores them and measures the leg along the curve (F13)", async () => {
    // 176 (40,10) → (30,10) ⌒ quarter circle r 20 ⌒ (10,30) → 177 (10,40): 20 + 10π mm; as corners 20 + √800.
    await caller.control.create({ codes: "176", xpos: 40, ypos: 10 });
    await caller.control.create({ codes: "177", xpos: 10, ypos: 40 });
    const K = 11.045694996;
    const curvedBends = [{ x: 30, y: 10, hOut: { x: 0, y: K } }, { x: 10, y: 30, hIn: { x: K, y: 0 } }];
    const set = async (name: string, bends: Array<{ x: number; y: number }>) => {
      const { id } = await caller.course.create({ name });
      await caller.course.setStructure({ courseId: id, structure: { version: 1, id: name, orderMode: "ordered", items: [{ siteId: 176 }, { siteId: 177, leg: { bends } }] } });
      return id;
    };
    const curved = await set("Curved", curvedBends);
    const corners = await set("Corners", curvedBends.map(({ x, y }) => ({ x, y })));
    const rowOf = (seq: number) => ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });
    const m = (mm: number) => Math.round((mm * mapScale) / 1000);
    const legsOf = async (seq: number) => (await rowOf(seq)).legs!.split(";").filter(Boolean).map(Number);
    expect(await legsOf(curved)).toEqual([m(20 + 10 * Math.PI)]);
    expect(await legsOf(corners)).toEqual([m(20 + Math.sqrt(800))]);
    // The handles are stored and read back whole.
    const summary = (await caller.course.list()).find((c) => c.id === curved)!;
    expect(summary.legs).toEqual({ "176>177": { bends: curvedBends } });
  });

  it("moving a control rebuilds the geometry of courses that use it", async () => {
    await caller.control.create({ codes: "131", xpos: 0, ypos: 0.1 });
    await caller.control.create({ codes: "132", xpos: 40, ypos: 0.1 });
    const course = await caller.course.create({
      name: "EditorGeom-B",
      controlIds: [131, 132],
    });
    const before = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
      select: { lengthM: true },
    });

    // Move 132 further away: 40 mm → 80 mm leg.
    await caller.control.update({ id: 132, xpos: 80, ypos: 0.1 });

    const after = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
    });
    expect(after?.lengthSource).toBe("derived");
    expect(after!.lengthM).toBeGreaterThan(before!.lengthM);
    const geom = await drawnCourse(ctx.db, ctx.eventId, after!.id);
    const leg = geom.features.find(
      (f) =>
        f.geometry.type === "LineString" &&
        f.properties.from === "131" &&
        f.properties.to === "132",
    );
    expect(leg).toBeDefined();
    expect((leg!.geometry as { coordinates: number[][] }).coordinates[1][0]).toBe(80);
  });

  it("course.update with a new sequence rebuilds geometry", async () => {
    await caller.control.create({ codes: "141", xpos: 0, ypos: 20 });
    await caller.control.create({ codes: "142", xpos: 20, ypos: 20 });
    await caller.control.create({ codes: "143", xpos: 40, ypos: 20 });
    const course = await caller.course.create({
      name: "EditorGeom-C",
      controlIds: [141, 142],
    });

    await caller.course.update({ id: course.id, controlIds: [141, 142, 143] });

    const row = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
    });
    const geom = await drawnCourse(ctx.db, ctx.eventId, row!.id);
    const codes = geom.features
      .filter((f) => f.geometry.type === "Point")
      .map((f) => f.properties.code);
    expect(codes).toContain("143");
    expect(row?.lengthSource).toBe("derived");
  });

  it("deleting a control cascades it out of course sequences and rebuilds geometry", async () => {
    await caller.control.create({ codes: "191", xpos: 0, ypos: 40 });
    await caller.control.create({ codes: "192", xpos: 30, ypos: 40 });
    await caller.control.create({ codes: "193", xpos: 60, ypos: 40 });
    const course = await caller.course.create({
      name: "EditorGeom-E",
      controlIds: [191, 192, 193],
    });

    await caller.control.delete({ id: 192 });

    // The sequence no longer references the deleted control…
    const detail = await caller.course.detail({ id: course.id });
    expect(detail.controls.split(";").filter(Boolean)).toEqual(["191", "193"]);
    // …the stored geometry was rebuilt without it (no ghost point, and
    // the leg now runs 191 → 193 directly)…
    const row = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
    });
    const geom = await drawnCourse(ctx.db, ctx.eventId, row!.id);
    const pointCodes = geom.features
      .filter((f) => f.geometry.type === "Point")
      .map((f) => f.properties.code);
    expect(pointCodes).not.toContain("192");
    expect(
      geom.features.find(
        (f) =>
          f.geometry.type === "LineString" &&
          f.properties.from === "191" &&
          f.properties.to === "193",
      ),
    ).toBeDefined();
    // …and a follow-up sequence edit works (no 404 on a dead reference).
    await caller.course.update({ id: course.id, controlIds: [191] });
    const after = await caller.course.detail({ id: course.id });
    expect(after.controls.split(";").filter(Boolean)).toEqual(["191"]);
  });

  it("includes event start/finish controls in the rendered sequence", async () => {
    // Status 4 = start, 5 = finish (legacy integer codes at the boundary).
    await caller.control.create({ codes: "801", name: "Start 1", status: 4, xpos: 0, ypos: 100 });
    await caller.control.create({ codes: "802", name: "Mål 1", status: 5, xpos: 100, ypos: 100 });
    await caller.control.create({ codes: "151", xpos: 50, ypos: 100 });
    const course = await caller.course.create({
      name: "EditorGeom-D",
      controlIds: [151],
    });

    const row = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
    });
    const geom = await drawnCourse(ctx.db, ctx.eventId, row!.id);
    const types = geom.features
      .filter((f) => f.geometry.type === "Point")
      .map((f) => f.properties.symbolType);
    expect(types).toContain("start");
    expect(types).toContain("finish");
    expect(types).toContain("control");
    // start → 151 → finish = two legs.
    expect(
      geom.features.filter((f) => f.geometry.type === "LineString"),
    ).toHaveLength(2);
  });
});

describe("course.clone", () => {
  it("copies course settings and sequence, then rebuilds geometry and length", async () => {
    const start = await caller.control.create({ status: 4, xpos: 0, ypos: 410 });
    const finish = await caller.control.create({ status: 5, xpos: 90, ypos: 410 });
    await caller.control.create({ codes: "201", xpos: 30, ypos: 410 });
    await caller.control.create({ codes: "202", xpos: 60, ypos: 410 });
    const source = await caller.course.create({
      name: "Clone source",
      controlIds: [201, 202],
      climb: 37,
      numberOfMaps: 4,
      firstAsStart: true,
    });
    await caller.course.update({
      id: source.id,
      startControlId: start.id,
      finishControlId: finish.id,
    });
    const sourceRow = await ctx.db.course.findFirstOrThrow({
      where: { eventId: ctx.eventId, seq: source.id },
    });
    await ctx.db.course.update({
      where: { id: sourceRow.id },
      data: { legs: "123;456;", shorten: 12 },
    });

    const cloned = await caller.course.clone({
      id: source.id,
      name: "  Clone copy  ",
    });

    expect(cloned.name).toBe("Clone copy");
    const detail = await caller.course.detail({ id: cloned.id });
    expect(detail.controls.split(";")).toEqual(["201", "202"]);
    expect(detail.startControlId).toBe(start.id);
    expect(detail.finishControlId).toBe(finish.id);
    expect(detail.firstAsStart).toBe(true);

    const cloneRow = await ctx.db.course.findFirstOrThrow({
      where: { eventId: ctx.eventId, seq: cloned.id },
    });
    expect(cloneRow.id).not.toBe(sourceRow.id);
    expect(cloneRow.climbM).toBe(37);
    expect(cloneRow.numberOfMaps).toBe(4);
    expect(cloneRow.startName).toBe(sourceRow.startName);
    expect(cloneRow.finishControlId).toBe(sourceRow.finishControlId);
    expect(cloneRow.shorten).toBe(12);
    expect(cloneRow.lengthSource).toBe("derived");
    expect(cloneRow.lengthM).toBeGreaterThan(0);

    const sourceAfter = await ctx.db.course.findUniqueOrThrow({
      where: { id: sourceRow.id },
    });
    expect(sourceAfter.name).toBe("Clone source");
    expect(sourceAfter.legs).toBe("123;456;");
  });

  it("rejects a duplicate active course name", async () => {
    const source = await caller.course.create({ name: "Clone conflict source" });
    await caller.course.create({ name: "Existing clone name" });
    await expect(
      caller.course.clone({ id: source.id, name: " Existing clone name " }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("start/finish placement from the editor", () => {
  /** Delete every active start/finish so auto-numbering is deterministic
   *  (earlier suites in this file create coded start/finish rows). */
  async function clearStartFinish() {
    const rows = await ctx.db.control.findMany({
      where: {
        eventId: ctx.eventId,
        status: { in: ["start", "finish"] },
        removed: false,
      },
      select: { seq: true, codes: true },
    });
    for (const r of rows) {
      const first = parseInt(r.codes.split(";")[0] ?? "", 10);
      await caller.control.delete({
        id: Number.isFinite(first) && first > 0 ? first : r.seq,
      });
    }
  }

  it("creates start controls with sequential auto-names and the lowest free codes (F32)", async () => {
    await clearStartFinish();
    const s1 = await caller.control.create({ status: 4, xpos: 5, ypos: 5 });
    const s2 = await caller.control.create({ status: 4, xpos: 6, ypos: 6 });

    const rows = await ctx.db.control.findMany({
      where: { eventId: ctx.eventId, status: "start", removed: false },
      orderBy: { seq: "asc" },
    });
    expect(rows.map((r) => r.name)).toEqual(["Start 1", "Start 2"]);
    // F32: each takes the lowest free code in 3–30, which is its public id.
    const codes = rows.map((r) => Number(r.codes));
    expect(codes.every((n) => n >= 3 && n <= 30)).toBe(true);
    expect(codes[1]).toBeGreaterThan(codes[0]);
    expect(s1.id).toBe(codes[0]);
    expect(s2.id).toBe(codes[1]);
    // Position + WGS84 derivation work like for numbered controls.
    expect(rows[0].xpos).toBe(5);
    expect(rows[0].lat).not.toBeNull();

    const coords = await caller.course.controlCoordinates();
    const c1 = coords.find((c) => c.id === s1.id);
    expect(c1?.status).toBe(4);
    expect(c1?.code).toBe("Start 1");
  });

  it("creates a finish control named Mål N with a code (F32)", async () => {
    const f = await caller.control.create({ status: 5, xpos: 90, ypos: 5 });
    const row = await ctx.db.control.findFirst({
      where: { eventId: ctx.eventId, status: "finish", removed: false },
    });
    expect(row?.name).toBe("Mål 1");
    expect(Number(row?.codes)).toBeGreaterThanOrEqual(3);
    expect(Number(row?.codes)).toBeLessThanOrEqual(30);
    expect(f.id).toBe(Number(row?.codes));
  });

  it("still rejects a normal control without codes", async () => {
    await expect(
      caller.control.create({ status: 0, xpos: 1, ypos: 1 }),
    ).rejects.toThrow(/code/i);
  });

  it("creating a start/finish rebuilds editor-course geometry", async () => {
    await caller.control.create({ codes: "155", xpos: 50, ypos: 200 });
    await caller.control.create({ codes: "156", xpos: 80, ypos: 200 });
    const course = await caller.course.create({
      name: "EditorGeom-SF",
      controlIds: [155, 156],
    });
    // The event already has starts/finishes from earlier tests, so this
    // course's geometry starts out complete — the rebuild-on-create path
    // is what we're testing: add another start, then verify the course
    // geometry was regenerated in the same mutation (updatedAt & feature
    // count both move when the default start changes are re-derived).
    const before = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
      select: { id: true },
    });
    const beforeGeom = await drawnCourse(ctx.db, ctx.eventId, before!.id);
    expect(
      beforeGeom.features.some((f) => f.properties.symbolType === "start"),
    ).toBe(true);

    // Delete every start; geometry must lose the start leg…
    const starts = await ctx.db.control.findMany({
      where: { eventId: ctx.eventId, status: "start", removed: false },
      select: { seq: true, codes: true },
    });
    for (const s of starts) {
      await caller.control.delete({ id: publicControlId(s) });
    }
    const without = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
      select: { id: true },
    });
    const withoutGeom = await drawnCourse(ctx.db, ctx.eventId, without!.id);
    expect(
      withoutGeom.features.some((f) => f.properties.symbolType === "start"),
    ).toBe(false);

    // …and creating a new start must bring it back without any course edit.
    await caller.control.create({ status: 4, xpos: 20, ypos: 200 });
    const after = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
      select: { id: true },
    });
    const afterGeom = await drawnCourse(ctx.db, ctx.eventId, after!.id);
    expect(
      afterGeom.features.some((f) => f.properties.symbolType === "start"),
    ).toBe(true);
  });

  it("assigns a specific start and finish to a course", async () => {
    // Clean slate: drop starts left over from earlier tests so the
    // "default = lowest-seq start" assertions below are deterministic.
    const leftovers = await ctx.db.control.findMany({
      where: { eventId: ctx.eventId, status: "start", removed: false },
      select: { seq: true, codes: true },
    });
    for (const s of leftovers) {
      await caller.control.delete({ id: publicControlId(s) });
    }
    const sA = await caller.control.create({ status: 4, xpos: 0, ypos: 300 });
    const sB = await caller.control.create({ status: 4, xpos: 60, ypos: 300 });
    const fin = await caller.control.create({ status: 5, xpos: 90, ypos: 300 });
    await caller.control.create({ codes: "157", xpos: 30, ypos: 300 });
    const course = await caller.course.create({
      name: "EditorGeom-MultiStart",
      controlIds: [157],
    });

    await caller.course.update({
      id: course.id,
      startControlId: sB.id,
      finishControlId: fin.id,
    });

    const sBRow = await ctx.db.control.findFirst({
      where: { eventId: ctx.eventId, codes: String(sB.id), removed: false },
    });
    const row = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
    });
    expect(row?.startName).toBe(sBRow?.name);

    // Geometry must use the assigned start's position, not the default's.
    const geom = await drawnCourse(ctx.db, ctx.eventId, row!.id);
    const startPt = geom.features.find(
      (f) => f.properties.symbolType === "start",
    );
    expect(
      (startPt!.geometry as { coordinates: number[] }).coordinates[0],
    ).toBe(60);

    // course.list exposes the assignment for the editor UI.
    const summary = (await caller.course.list()).find(
      (c) => c.id === course.id,
    );
    expect(summary?.startControlId).toBe(sB.id);
    expect(summary?.finishControlId).toBe(fin.id);

    // Clearing goes back to the default (lowest-seq start = sA).
    await caller.course.update({
      id: course.id,
      startControlId: null,
      finishControlId: null,
    });
    const cleared = await ctx.db.course.findFirst({
      where: { eventId: ctx.eventId, seq: course.id },
    });
    expect(cleared?.startName).toBe("");
    expect(cleared?.finishControlId).toBeNull();
    const clearedGeom = await drawnCourse(ctx.db, ctx.eventId, cleared!.id);
    const clearedStart = clearedGeom.features.find(
      (f) => f.properties.symbolType === "start",
    );
    expect(
      (clearedStart!.geometry as { coordinates: number[] }).coordinates[0],
    ).toBe(0);
    void sA;
  });
});

describe("control.restore", () => {
  it("restores a soft-deleted control", async () => {
    await caller.control.create({ codes: "161", name: "Boulder" });
    await caller.control.delete({ id: 161 });
    let list = await caller.control.list();
    expect(list.find((c) => c.id === 161)).toBeUndefined();

    const restored = await caller.control.restore({ id: 161 });
    expect(restored.id).toBe(161);
    list = await caller.control.list();
    expect(list.find((c) => c.id === 161)?.name).toBe("Boulder");
  });

  it("refuses to restore when the code has been reused", async () => {
    await caller.control.create({ codes: "162" });
    await caller.control.delete({ id: 162 });
    await caller.control.create({ codes: "162" });
    await expect(caller.control.restore({ id: 162 })).rejects.toThrow(
      /already exists/i,
    );
  });

  it("404s for a control that was never deleted", async () => {
    await expect(caller.control.restore({ id: 9999 })).rejects.toThrow(
      /not found/i,
    );
  });

  it("restoring a start rebuilds editor-course geometry (undo of delete)", async () => {
    // Isolate: no other start may absorb the implicit-start role.
    const priorStarts = await ctx.db.control.findMany({
      where: { eventId: ctx.eventId, status: "start", removed: false },
      select: { seq: true, codes: true },
    });
    for (const r of priorStarts) {
      const first = parseInt(r.codes.split(";")[0] ?? "", 10);
      await caller.control.delete({
        id: Number.isFinite(first) && first > 0 ? first : r.seq,
      });
    }

    const start = await caller.control.create({ status: 4, xpos: 10, ypos: 300 });
    await caller.control.create({ codes: "165", xpos: 40, ypos: 300 });
    const course = await caller.course.create({
      name: "RestoreGeom",
      controlIds: [165],
    });
    const readGeom = async () => {
      const row = await ctx.db.course.findFirst({
        where: { eventId: ctx.eventId, seq: course.id },
        select: { id: true },
      });
      return drawnCourse(ctx.db, ctx.eventId, row!.id);
    };
    expect(
      (await readGeom()).features.some(
        (f) => f.properties.symbolType === "start",
      ),
    ).toBe(true);

    // Delete drops the start leg from the geometry…
    await caller.control.delete({ id: start.id });
    expect(
      (await readGeom()).features.some(
        (f) => f.properties.symbolType === "start",
      ),
    ).toBe(false);

    // …and restore (the editor's undo) must put it back.
    await caller.control.restore({ id: start.id });
    expect(
      (await readGeom()).features.some(
        (f) => f.properties.symbolType === "start",
      ),
    ).toBe(true);
  });
});

describe("course.restore and the length", () => {
  it("measures again when a control moved meanwhile, and keeps a typed length when none did", async () => {
    await caller.control.create({ codes: "681", xpos: 0, ypos: 0 });
    await caller.control.create({ codes: "682", xpos: 50, ypos: 0 });
    const { id } = await caller.course.create({ name: "Typed", length: 4_321, controlIds: [681, 682] });
    await caller.course.delete({ id });
    await caller.course.restore({ id });
    expect((await caller.course.detail({ id })).length).toBe(4_321);

    await caller.course.delete({ id });
    const before = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: id } });
    await caller.control.update({ id: 682, xpos: 100, ypos: 0 });
    await caller.course.restore({ id });
    const after = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: id } });
    const legsM = (legs: string) => legs.split(";").filter(Boolean).reduce((sum, leg) => sum + Number(leg), 0);
    expect(after.legs).not.toBe(before.legs);
    expect(after.lengthM).not.toBe(4_321);
    expect(Math.abs(after.lengthM - legsM(after.legs))).toBeLessThanOrEqual(2);
  });
});

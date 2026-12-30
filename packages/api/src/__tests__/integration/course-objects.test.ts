/**
 * Course objects (slice D, row D2; docs/course-layer.md §8):
 *
 *   - courseObject.create / update / delete / reorder / list, every phase-1
 *     kind, the wire form with public ids in the scope
 *   - scope validation (unknown course / class), inset_frame refused
 *   - the per-object token: a stale baseVersion is a CONFLICT carrying the
 *     object now (differing null), no token = last-write-wins, reorder
 *     leaves tokens alone
 *   - kiosk-key read; writes need courses.edit
 *   - the scope rule over the event's classes (course_id and the pool)
 *   - the checkout snapshot carries the rows verbatim
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "crypto";
import { TRPCError } from "@trpc/server";
import { versionConflictOf, type VersionConflictData, type course } from "@oxygen/shared";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { VersionConflictError } from "../../version-conflict.js";
import { classesByCourse, loadCourseObjects, objectsInScope } from "../../course-objects.js";
import { exportEventSnapshot, importEventSnapshot } from "../../sync/lease.js";

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let courseA: number;
let courseB: number;
let classA: number;
let classPool: number;
const suffix = randomBytes(4).toString("hex");

const SQUARE = [{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 10, y: 20 }];

async function conflictOf(p: Promise<unknown>): Promise<VersionConflictData> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(TRPCError);
    const err = e as TRPCError;
    expect(err.code).toBe("CONFLICT");
    expect(err.cause).toBeInstanceOf(VersionConflictError);
    const data = versionConflictOf((err.cause as VersionConflictError).data);
    expect(data).not.toBeNull();
    return data!;
  }
  throw new Error("expected a CONFLICT");
}

beforeAll(async () => {
  ctx = await createTestEvent("course_objects");
  caller = makeCaller(ctx.event);
  courseA = (await caller.course.create({ name: "A" })).id;
  courseB = (await caller.course.create({ name: "B" })).id;
  classA = (await caller.class.create({ name: "H21", courseId: courseA })).id;
  classPool = (await caller.class.create({ name: "D21" })).id;
  // D21 forks over A and B.
  const pool = await ctx.db.class.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: classPool } });
  for (const seq of [courseA, courseB]) {
    const c = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });
    await ctx.db.classCoursePool.create({ data: { classId: pool.id, courseId: c.id } });
  }
});

afterAll(async () => {
  await ctx.db.user.deleteMany({ where: { email: { endsWith: `@d2-objects-${suffix}.example` } } });
  await ctx.cleanup();
  await disconnect();
});

describe("courseObject CRUD", () => {
  it("creates every phase-1 kind and lists them in draw order with public ids", async () => {
    const bodies: Omit<course.CourseObject, "id" | "version" | "z" | "scope">[] = [
      { kind: "oob_area", geometry: SQUARE, props: { border: "solid" } },
      { kind: "oob_line", geometry: SQUARE.slice(0, 2), props: { symbol: "711" } },
      { kind: "whiteout", geometry: SQUARE, props: {} },
      { kind: "toner_saver", geometry: SQUARE, props: { marginMm: 5 } },
      { kind: "marked_route", geometry: [{ x: 0, y: 0, hOut: { x: 1, y: 1 } }, { x: 5, y: 5 }], props: {} },
      { kind: "text", geometry: [{ x: 1, y: 2 }], props: { text: "Ingen passage", fontSizeMm: 3 } },
      { kind: "image", geometry: [{ x: 0, y: 0 }, { x: 10, y: 5 }], props: { graphicId: 3, knockout: true } },
      { kind: "filter_region", geometry: SQUARE, props: { mode: "hide", symbols: [4, 5], invert: true } },
    ];
    const made: course.CourseObject[] = [];
    for (const [i, b] of bodies.entries()) {
      made.push(await caller.courseObject.create({ ...b, scope: i === 0 ? { courses: [courseA], classes: [classPool] } : { all: true }, z: 10 - i } as never));
    }
    expect(made[0]).toMatchObject({ kind: "oob_area", props: { border: "solid" }, scope: { courses: [courseA], classes: [classPool] }, z: 10 });
    expect(made[0].version).toMatch(/^\d+$/);
    expect(made[0].version).not.toBe("0");
    const stored = await ctx.db.courseObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: made[0].id } });
    const a = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: courseA } });
    expect((stored.scope as { courses: string[] }).courses).toEqual([a.id]);
    expect(stored.version.toString()).toBe(made[0].version);

    const list = await caller.courseObject.list();
    expect(list.map((o) => o.kind)).toEqual([...bodies.map((b) => b.kind)].reverse());
    // J15: the knockout flag is stored and listed.
    expect(list.find((o) => o.kind === "image")).toMatchObject({ props: { graphicId: 3, knockout: true } });
    expect(list.find((o) => o.kind === "filter_region")).toMatchObject({ geometry: SQUARE, props: { mode: "hide", symbols: [4, 5], invert: true } });
  });

  it("refuses inset_frame, an unknown course or class in the scope, and a bad body", async () => {
    await expect(caller.courseObject.create({ kind: "inset_frame", geometry: SQUARE.slice(0, 2), props: {}, scope: { all: true } })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(caller.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: {}, scope: { courses: [9999], classes: [] } })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("course 9999") });
    await expect(caller.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: {}, scope: { courses: [], classes: [8888] } })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("class 8888") });
    await expect(caller.courseObject.create({ kind: "oob_area", geometry: SQUARE.slice(0, 2), props: {}, scope: { all: true } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("update replaces geometry / props / scope and advances the token; the kind's rules still hold", async () => {
    const o = await caller.courseObject.create({ kind: "oob_area", geometry: SQUARE, props: {}, scope: { all: true } });
    const moved = await caller.courseObject.update({ id: o.id, baseVersion: o.version, geometry: SQUARE.map((p) => ({ x: p.x + 1, y: p.y })), props: { border: "dashed" }, scope: { courses: [courseB], classes: [] } });
    expect(moved).toMatchObject({ id: o.id, kind: "oob_area", props: { border: "dashed" }, scope: { courses: [courseB], classes: [] } });
    expect(moved.geometry[0]).toEqual({ x: 11, y: 10 });
    expect(BigInt(moved.version)).toBeGreaterThan(BigInt(o.version));
    // The dangerous area (course-layer.md §8.1): `hatch` round-trips; a third hatch is refused.
    const dangerous = await caller.courseObject.update({ id: o.id, props: { hatch: "710", border: "dashed" } });
    expect(dangerous.props).toEqual({ hatch: "710", border: "dashed" });
    expect((await caller.courseObject.list()).find((x) => x.id === o.id)?.props).toEqual({ hatch: "710", border: "dashed" });
    await expect(caller.courseObject.update({ id: o.id, props: { hatch: "711" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.courseObject.update({ id: o.id, props: { symbol: "711" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.courseObject.update({ id: 99999, props: {} })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.courseObject.update({ id: o.id, geometry: null })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a stale token is a CONFLICT with the object now and nothing written; no token is last-write-wins", async () => {
    const o = await caller.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: {}, scope: { all: true } });
    const other = await caller.courseObject.update({ id: o.id, baseVersion: o.version, z: 5 });
    const data = await conflictOf(caller.courseObject.update({ id: o.id, baseVersion: o.version, geometry: SQUARE.slice(0, 3) }));
    expect(data).toMatchObject({ kind: "object", id: o.id, version: other.version, differing: null });
    expect(data.current).toMatchObject({ id: o.id, z: 5, geometry: SQUARE });
    const row = await ctx.db.courseObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: o.id } });
    expect(row.geometry).toEqual(SQUARE);

    const lww = await caller.courseObject.update({ id: o.id, geometry: SQUARE.slice(0, 3) });
    expect(lww.geometry).toHaveLength(3);

    const del = await conflictOf(caller.courseObject.delete({ id: o.id, baseVersion: o.version }));
    expect(del.version).toBe(lww.version);
    await caller.courseObject.delete({ id: o.id, baseVersion: lww.version });
    expect(await ctx.db.courseObject.count({ where: { eventId: ctx.eventId, seq: o.id } })).toBe(0);
  });

  it("reorder sets z by position and leaves the tokens", async () => {
    const list = await caller.courseObject.list();
    const ids = list.map((o) => o.id).reverse();
    const after = await caller.courseObject.reorder({ ids });
    expect(after.map((o) => o.id)).toEqual(ids);
    expect(after.map((o) => o.z)).toEqual(ids.map((_, i) => i));
    for (const o of after) expect(o.version).toBe(list.find((l) => l.id === o.id)!.version);
    await expect(caller.courseObject.reorder({ ids: [ids[0], ids[0]] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.courseObject.reorder({ ids: [99999] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("access", () => {
  it("a kiosk key reads the objects; a viewer cannot write", async () => {
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { kioskKey: `k-${suffix}` } });
    const kiosk = makeCaller({ ...ctx.event, kioskKey: `k-${suffix}` }, { user: null, authEnabled: true, authMode: "proxy", kioskKey: `k-${suffix}` });
    expect((await kiosk.courseObject.list()).length).toBeGreaterThan(0);
    await expect(kiosk.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: {}, scope: { all: true } })).rejects.toBeInstanceOf(TRPCError);

    const viewer = await ctx.db.user.create({ data: { email: `viewer@d2-objects-${suffix}.example`, displayName: "Viewer", isAdmin: false, active: true } });
    const group = await ctx.db.permissionGroup.create({ data: { name: `Viewer ${suffix}`, capabilities: ["event.view", "courses.view"] } });
    await ctx.db.eventPermission.create({ data: { eventId: ctx.eventId, userId: viewer.id, groupId: group.id } });
    const asViewer = makeCaller(ctx.event, { user: viewer, authEnabled: true, identityEmail: viewer.email });
    expect((await asViewer.courseObject.list()).length).toBeGreaterThan(0);
    await expect(asViewer.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: {}, scope: { all: true } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await ctx.db.eventPermission.deleteMany({ where: { groupId: group.id } });
    await ctx.db.permissionGroup.delete({ where: { id: group.id } });
  });
});

describe("scope over the event's classes (§8.2)", () => {
  it("a class scope reaches the course through classes.course_id and the forking pool", async () => {
    const byClassA = await caller.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: {}, scope: { courses: [], classes: [classA] } });
    const byPool = await caller.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: {}, scope: { courses: [], classes: [classPool] } });
    const objects = await loadCourseObjects(ctx.db, ctx.eventId);
    const byCourse = await classesByCourse(ctx.db, ctx.eventId);
    const uuidOf = async (seq: number) => (await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } })).id;
    const seqs = (list: { seq: number }[]) => list.map((o) => o.seq);
    const inA = seqs(objectsInScope(objects, await uuidOf(courseA), byCourse));
    const inB = seqs(objectsInScope(objects, await uuidOf(courseB), byCourse));
    const none = objectsInScope(objects, null, byCourse);
    expect(inA).toEqual(expect.arrayContaining([byClassA.id, byPool.id]));
    expect(inB).toContain(byPool.id);
    expect(inB).not.toContain(byClassA.id);
    expect(none.every((o) => "all" in o.scope)).toBe(true);
    expect(none.length).toBeGreaterThan(0);
    // The wire carries the same resolution for the viewer (class.list knows no pools).
    expect(byClassA.inCourses).toEqual([courseA]);
    expect(byPool.inCourses).toEqual([courseA, courseB].sort((a, b) => a - b));
    const listed = await caller.courseObject.list();
    expect(listed.find((o) => o.id === byPool.id)?.inCourses).toEqual(byPool.inCourses);
    expect(listed.filter((o) => "all" in o.scope).every((o) => o.inCourses === null)).toBe(true);
  });
});

describe("attached to a control (J10, course-layer.md §8.1 \"Attachment\", §8.4)", () => {
  const IMG = [{ x: 18, y: 18 }, { x: 22, y: 22 }];
  const row = async (seq: number) => ctx.db.courseObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });
  const wire = async (seq: number) => (await caller.courseObject.list()).find((o) => o.id === seq)!;

  it("create and update take the public control id, store the UUID; null detaches, absent keeps; unknown and the toner saver are refused", async () => {
    await caller.control.create({ codes: "131", xpos: 20, ypos: 20 });
    const c131 = await ctx.db.control.findFirstOrThrow({ where: { eventId: ctx.eventId, codes: "131" } });
    const o = await caller.courseObject.create({ kind: "image", geometry: IMG, props: { graphicId: 1 }, scope: { all: true }, attach: { controlId: 131, at: { x: 20, y: 20 } } });
    expect(o.attach).toEqual({ controlId: 131, at: { x: 20, y: 20 } });
    expect((await row(o.id)).attach).toEqual({ controlId: c131.id, at: { x: 20, y: 20 } });
    const kept = await caller.courseObject.update({ id: o.id, props: { graphicId: 1, opacity: 0.5 } });
    expect(kept.attach).toEqual({ controlId: 131, at: { x: 20, y: 20 } });
    expect(BigInt(kept.version)).toBeGreaterThan(BigInt(o.version));
    await expect(caller.courseObject.update({ id: o.id, attach: { controlId: 99999, at: { x: 0, y: 0 } } })).rejects.toThrow(/Unknown control 99999/);
    await expect(caller.courseObject.create({ kind: "toner_saver", geometry: SQUARE, props: {}, scope: { all: true }, attach: { controlId: 131, at: { x: 0, y: 0 } } })).rejects.toThrow(/cannot be attached/);
    const off = await caller.courseObject.update({ id: o.id, attach: null });
    expect(off.attach).toBeUndefined();
    expect((await row(o.id)).attach).toBeNull();
  });

  it("a control move writes nothing to the object; the wire keeps the stored geometry and at (the layer resolves)", async () => {
    await caller.control.create({ codes: "132", xpos: 50, ypos: 50 });
    const o = await caller.courseObject.create({ kind: "oob_line", geometry: [{ x: 48, y: 48 }, { x: 52, y: 52 }], props: {}, scope: { all: true }, attach: { controlId: 132, at: { x: 50, y: 50 } } });
    const before = await row(o.id);
    await caller.control.update({ id: 132, xpos: 60, ypos: 55 });
    const after = await row(o.id);
    expect(after).toEqual(before);
    expect((await wire(o.id)).geometry).toEqual([{ x: 48, y: 48 }, { x: 52, y: 52 }]);
  });

  it("a deleted control leaves the object detached where it was drawn, untouched; restore re-attaches; a hand edit meanwhile does not move twice", async () => {
    await caller.control.create({ codes: "133", xpos: 70, ypos: 70 });
    const o = await caller.courseObject.create({ kind: "oob_line", geometry: [{ x: 70, y: 70 }, { x: 72, y: 72 }], props: {}, scope: { all: true }, attach: { controlId: 133, at: { x: 70, y: 70 } } });
    await caller.control.update({ id: 133, xpos: 80, ypos: 75 });
    const before = await row(o.id);
    await caller.control.delete({ id: 133 });
    expect(await row(o.id)).toEqual(before);
    // Drawn at the control's last place: stored + (80, 75) − (70, 70).
    const detached = await wire(o.id);
    expect(detached.attach).toBeUndefined();
    expect(detached.geometry).toEqual([{ x: 80, y: 75 }, { x: 82, y: 77 }]);
    const stored = (await loadCourseObjects(ctx.db, ctx.eventId)).find((x) => x.seq === o.id)!;
    expect(stored.attach).toBeUndefined();
    expect(stored.geometry).toEqual([{ x: 80, y: 75 }, { x: 82, y: 77 }]);
    // Moved by hand while detached: the drawn place sent, `at` set to the deleted control's position.
    await caller.courseObject.update({ id: o.id, geometry: [{ x: 90, y: 75 }, { x: 92, y: 77 }] });
    await caller.control.restore({ id: 133 });
    const back = await wire(o.id);
    expect(back.attach).toEqual({ controlId: 133, at: { x: 80, y: 75 } });
    expect(back.geometry).toEqual([{ x: 90, y: 75 }, { x: 92, y: 77 }]);
  });
});

describe("fitToFrame (course-editor.md §7 \"Fit to the map frame\", without the editor)", () => {
  const BOX = [{ x: 0, y: 0 }, { x: 10, y: 5 }];
  const near = (a: readonly { x: number; y: number }[], b: readonly { x: number; y: number }[]) =>
    a.forEach((p, i) => { expect(p.x).toBeCloseTo(b[i].x, 6); expect(p.y).toBeCloseTo(b[i].y, 6); });
  const image = (scope: course.CourseObject["scope"], more: object = {}) =>
    caller.courseObject.create({ kind: "image", geometry: BOX, props: { graphicId: 1, opacity: 0.5, rotationDeg: 20 }, scope, ...more } as never);
  const window = async (seq: number) => (await caller.courseMap.resolveSheet({ seq })).window;
  let map: number;
  let other: number;

  beforeAll(async () => {
    await caller.control.create({ codes: "151", xpos: 30, ypos: 40 });
    await caller.course.update({ id: courseA, name: "A", controlIds: [151] });
    map = (await caller.courseMap.create({ courseId: courseA, windowCenter: { x: 33, y: 44 } })).seq;
    other = (await caller.courseMap.create({ courseId: courseB, windowCenter: { x: 0, y: 0 } })).seq;
  });

  afterAll(async () => {
    await ctx.db.courseMap.deleteMany({ where: { eventId: ctx.eventId } });
    await ctx.db.mapTemplate.deleteMany({ where: { eventId: ctx.eventId } });
  });

  it("fills the frame that the editor and print use, keeps the look, and writes nothing the second time", async () => {
    const o = await image({ courses: [courseA], classes: [] });
    const fitted = await caller.courseObject.fitToFrame({ id: o.id, map, baseVersion: o.version });
    const w = await window(map);
    near(fitted.geometry, [{ x: w.minX, y: w.minY }, { x: w.minX + w.width, y: w.minY + w.height }]);
    expect(fitted.props).toEqual({ graphicId: 1, opacity: 0.5 });
    expect(BigInt(fitted.version)).toBeGreaterThan(BigInt(o.version));
    expect((await caller.courseObject.list()).find((x) => x.id === o.id)).toEqual(fitted);
    expect(await caller.courseObject.fitToFrame({ id: o.id, map })).toEqual(fitted);
  });

  it("an attached image is fitted where it is drawn, and goes on following its control", async () => {
    const o = await image({ all: true }, { attach: { controlId: 151, at: { x: 10, y: 10 } } });
    const fitted = await caller.courseObject.fitToFrame({ id: o.id, map });
    const w = await window(map);
    near(fitted.geometry, [{ x: w.minX, y: w.minY }, { x: w.minX + w.width, y: w.minY + w.height }]);
    expect(fitted.attach).toEqual({ controlId: 151, at: { x: 30, y: 40 } });
    expect(await caller.courseObject.fitToFrame({ id: o.id, map })).toEqual(fitted);
    // The other course does not visit the control, so its map does not show the image.
    await expect(caller.courseObject.fitToFrame({ id: o.id, map: other })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("does not show") });
  });

  it("refuses what is no image, a map that does not show it, an old version, and what is not there", async () => {
    const o = await image({ courses: [courseA], classes: [] });
    const area = await caller.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: {}, scope: { all: true } });
    await expect(caller.courseObject.fitToFrame({ id: area.id, map })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("Only an image") });
    await expect(caller.courseObject.fitToFrame({ id: o.id, map: other })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("does not show") });
    await expect(caller.courseObject.fitToFrame({ id: o.id, map: 99999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.courseObject.fitToFrame({ id: 99999, map })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const now = await caller.courseObject.update({ id: o.id, props: { graphicId: 1 } });
    expect((await conflictOf(caller.courseObject.fitToFrame({ id: o.id, map, baseVersion: o.version }))).version).toBe(now.version);
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: other }, data: { templateId: null } });
    await expect(caller.courseObject.fitToFrame({ id: o.id, map: other })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect((await caller.courseObject.list()).find((x) => x.id === o.id)).toEqual(now);
  });
});

describe("J18 hides and J19 outlines (course-layer.md §8.1, map-rendering.md §4.11)", () => {
  it("the hide flags round-trip on an attached image", async () => {
    await caller.control.create({ codes: "141", xpos: 30, ypos: 30 });
    const o = await caller.courseObject.create({
      kind: "image", geometry: [{ x: 28, y: 28 }, { x: 32, y: 32 }], props: { graphicId: 1, hideControlCircle: true, hideControlNumber: true },
      scope: { all: true }, attach: { controlId: 141, at: { x: 30, y: 30 } },
    });
    expect((await caller.courseObject.list()).find((x) => x.id === o.id)?.props).toEqual({ graphicId: 1, hideControlCircle: true, hideControlNumber: true });
    await expect(caller.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: { hideControlCircle: true }, scope: { all: true } } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a knockout image carries its graphic's outline, traced once and stored; a plain image carries none", async () => {
    // A 40 × 40 PNG: an opaque square 10…30 px on a transparent canvas.
    const sharp = (await import("sharp")).default;
    const rgba = Buffer.alloc(40 * 40 * 4);
    for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) rgba.set([200, 0, 0, 255], (y * 40 + x) * 4);
    const png = await sharp(rgba, { raw: { width: 40, height: 40, channels: 4 } }).png().toBuffer();
    const g = await caller.graphics.upload({ name: `j19-${suffix}.png`, scope: "event", fileDataBase64: png.toString("base64") });
    expect((await ctx.db.graphic.findUniqueOrThrow({ where: { id: BigInt(g.id) } })).outline).toBeNull();
    const ko = await caller.courseObject.create({ kind: "image", geometry: [{ x: 0, y: 0 }, { x: 8, y: 8 }], props: { graphicId: g.id, knockout: true }, scope: { all: true } });
    const plain = await caller.courseObject.create({ kind: "image", geometry: [{ x: 0, y: 0 }, { x: 8, y: 8 }], props: { graphicId: g.id }, scope: { all: true } });
    const list = await caller.courseObject.list();
    expect(list.find((x) => x.id === ko.id)?.outline).toEqual([[0.25, 0.25, 0.25, 0.75, 0.75, 0.75, 0.75, 0.25]]);
    expect(list.find((x) => x.id === plain.id)?.outline).toBeUndefined();
    expect((await ctx.db.graphic.findUniqueOrThrow({ where: { id: BigInt(g.id) } })).outline).toEqual([[0.25, 0.25, 0.25, 0.75, 0.75, 0.75, 0.75, 0.25]]);
    // The print pipeline's loader reads the same.
    expect((await loadCourseObjects(ctx.db, ctx.eventId)).find((x) => x.seq === ko.id)?.outline).toHaveLength(1);
    // A fully opaque graphic is the whole box: stored as [], carried as nothing.
    const full = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
    const box = await caller.graphics.upload({ name: `j19-box-${suffix}.png`, scope: "event", fileDataBase64: full.toString("base64") });
    const bo = await caller.courseObject.create({ kind: "image", geometry: [{ x: 0, y: 0 }, { x: 8, y: 8 }], props: { graphicId: box.id, knockout: true }, scope: { all: true } });
    expect((await caller.courseObject.list()).find((x) => x.id === bo.id)?.outline).toBeUndefined();
    expect((await ctx.db.graphic.findUniqueOrThrow({ where: { id: BigInt(box.id) } })).outline).toEqual([]);
    // Bytes that cannot be decoded: stored as [] (the box), not read again.
    const junk = await ctx.db.graphic.create({ data: { eventId: ctx.eventId, name: `j19-junk-${suffix}`, mime: "image/png", data: Uint8Array.from([1, 2, 3]), sizeBytes: 3 } });
    const jo = await caller.courseObject.create({ kind: "image", geometry: [{ x: 0, y: 0 }, { x: 8, y: 8 }], props: { graphicId: Number(junk.id), knockout: true }, scope: { all: true } });
    expect((await caller.courseObject.list()).find((x) => x.id === jo.id)?.outline).toBeUndefined();
    expect((await ctx.db.graphic.findUniqueOrThrow({ where: { id: junk.id } })).outline).toEqual([]);
  });

  it("another event's graphic is never read: no outline, its row untouched", async () => {
    const other = await createTestEvent("course_objects_other");
    try {
      const sharp = (await import("sharp")).default;
      const rgba = Buffer.alloc(20 * 20 * 4);
      for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) rgba.set([0, 0, 0, 255], (y * 20 + x) * 4);
      const png = await sharp(rgba, { raw: { width: 20, height: 20, channels: 4 } }).png().toBuffer();
      const foreign = await makeCaller(other.event).graphics.upload({ name: `j19-foreign-${suffix}.png`, scope: "event", fileDataBase64: png.toString("base64") });
      const before = await ctx.db.graphic.findUniqueOrThrow({ where: { id: BigInt(foreign.id) } });
      const o = await caller.courseObject.create({ kind: "image", geometry: [{ x: 0, y: 0 }, { x: 8, y: 8 }], props: { graphicId: foreign.id, knockout: true }, scope: { all: true } });
      expect((await caller.courseObject.list()).find((x) => x.id === o.id)?.outline).toBeUndefined();
      const after = await ctx.db.graphic.findUniqueOrThrow({ where: { id: BigInt(foreign.id) } });
      expect(after.outline).toBeNull();
      expect(after.updatedAt).toEqual(before.updatedAt);
    } finally {
      await ctx.db.event.delete({ where: { id: other.eventId } });
    }
  });
});

describe("keep clear of cut-outs (J21, J22; course-layer.md §8.1)", () => {
  it("exceptCutouts round-trips on a filter region and a white-out; an update without it removes it; other kinds refuse it", async () => {
    const r = await caller.courseObject.create({ kind: "filter_region", geometry: SQUARE, props: { mode: "clip", symbols: [1], invert: true, exceptCutouts: true }, scope: { all: true } });
    const w = await caller.courseObject.create({ kind: "whiteout", geometry: SQUARE, props: { opacity: 0.68, exceptCutouts: true }, scope: { all: true } });
    const listed = await caller.courseObject.list();
    expect(listed.find((x) => x.id === r.id)?.props).toEqual({ mode: "clip", symbols: [1], invert: true, exceptCutouts: true });
    expect(listed.find((x) => x.id === w.id)?.props).toEqual({ opacity: 0.68, exceptCutouts: true });
    await caller.courseObject.update({ id: r.id, props: { mode: "clip", symbols: [1], invert: true } });
    expect((await caller.courseObject.list()).find((x) => x.id === r.id)?.props).toEqual({ mode: "clip", symbols: [1], invert: true });
    await expect(caller.courseObject.create({ kind: "oob_area", geometry: SQUARE, props: { exceptCutouts: true }, scope: { all: true } } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("checkout snapshot (map-storage.md §7.2)", () => {
  it("carries the rows verbatim: UUIDs, seq, scope UUIDs, token", async () => {
    const before = await ctx.db.courseObject.findMany({ where: { eventId: ctx.eventId }, orderBy: { seq: "asc" } });
    expect(before.length).toBeGreaterThan(0);
    const snapshot = await exportEventSnapshot(ctx.db, ctx.event);
    expect(snapshot.tables.courseObject).toHaveLength(before.length);
    const copyName = `${ctx.event.nameId}_copy`;
    snapshot.event = { ...snapshot.event, nameId: copyName };
    // The ids travel verbatim, so the copy can only exist once the original is gone.
    await ctx.db.courseObject.deleteMany({ where: { eventId: ctx.eventId } });
    await ctx.db.course.deleteMany({ where: { eventId: ctx.eventId } });
    await ctx.db.class.deleteMany({ where: { eventId: ctx.eventId } });
    await ctx.db.control.deleteMany({ where: { eventId: ctx.eventId } });
    const local = await importEventSnapshot(ctx.db, snapshot);
    try {
      const after = await ctx.db.courseObject.findMany({ where: { eventId: local.id }, orderBy: { seq: "asc" } });
      expect(after.map(({ eventId: _e, ...r }) => r)).toEqual(before.map(({ eventId: _e, ...r }) => r));
    } finally {
      await ctx.db.event.delete({ where: { id: local.id } });
    }
  });
});

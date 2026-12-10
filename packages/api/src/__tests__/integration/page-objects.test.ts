/**
 * Shared page objects (`page_objects`, slice K row K5a; docs/course-maps.md "Shared page objects";
 * docs/course-print.md §5; docs/course-layout.md §3): the table.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { TRPCError } from "@trpc/server";
import { type CourseMapObject, type PageObjectScope, type VersionConflictData, defaultMapAppearance, storedLayoutOf, versionConflictOf } from "@oxygen/shared";
import { buildPrintJob } from "../../course-maps/routes.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { exportEventSnapshot } from "../../sync/lease.js";
import { exportMapRows } from "../../sync/mapRefresh.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { VersionConflictError } from "../../version-conflict.js";

const fixture = resolve(__dirname, "../../../../../e2e/test.ocd");

let ctx: TestEventContext;
let other: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
/** The fixture: two courses with a map each, the all-controls map, an event setter map, a class with its own map, a setter map of one course. */
let blue: { id: string; seq: number };
let red: { id: string; seq: number };
let sheet: { blue: number; red: number; all: number; setter: number; classOwn: number; courseSetter: number };
let templateSeq: number;
let logo: number;

const settings = {
  printMarginMm: 3,
  mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
  appearance: defaultMapAppearance,
};
const rect = (id: string, x = 30): CourseMapObject => ({ id, anchor: "page", kind: "rectangle", x, y: 200, width: 40, height: 20, fillMode: "none" }) as CourseMapObject;

beforeAll(async () => {
  ctx = await createTestEvent("page_objects");
  other = await createTestEvent("page_objects_b");
  caller = makeCaller(ctx.event);
  const db = ctx.db;
  const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`page-objects-${randomBytes(4).toString("hex")}`)]);
  await applyEventMap(db, ctx.eventId, "test.ocd", bytes);
  clearEventDocumentCaches();
  const png = await sharp({ create: { width: 4, height: 2, channels: 4, background: "#00a000" } }).png().toBuffer();
  logo = Number((await db.graphic.create({ data: { eventId: ctx.eventId, name: "logo.png", mime: "image/png", data: png, sizeBytes: png.length } })).id);
  const mk = (codes: string, xpos: number, ypos: number, extra: Record<string, unknown> = {}) => db.control.create({ data: { eventId: ctx.eventId, codes, xpos, ypos, ...extra } });
  const c31 = await mk("31", -80, 0);
  const c32 = await mk("32", -60, 15);
  await mk("", -95, -10, { status: "start" });
  await mk("", -55, 30, { status: "finish" });
  const template = await db.mapTemplate.create({
    data: {
      eventId: ctx.eventId,
      name: "A4 with a title",
      printScale: 10000,
      settings,
      objects: [{ id: "title", anchor: "page", kind: "text", x: 12, y: 284, text: "{event}", fontSizeMm: 5, color: "#000000" }],
    },
  });
  templateSeq = template.seq;
  const course = (name: string) =>
    db.course.create({ data: { eventId: ctx.eventId, name, lengthM: 2300, climbM: 45, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } } });
  blue = await course("Blå");
  red = await course("Röd");
  const h21 = await caller.class.create({ name: "H21", courseId: blue.seq });
  const h21Id = (await db.class.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: h21.id } })).id;
  const group = { setter: 1, controlIds: [c31.id, c32.id] };
  const map = (data: Record<string, unknown>) => db.courseMap.create({ data: { eventId: ctx.eventId, templateId: template.id, ...data } as never });
  const rows = [
    await map({ name: "Blå", kind: "course", courseId: blue.id, objects: [rect("own")] }),
    await map({ name: "Röd", kind: "course", courseId: red.id }),
    await map({ name: "Alla", kind: "all_controls" }),
    await map({ name: "Utsättare 1", kind: "setter", props: group }),
    await map({ name: "Blå H21", kind: "course", courseId: blue.id, classId: h21Id }),
    await map({ name: "Blå utsättare 1", kind: "setter", courseId: blue.id, props: group }),
  ];
  sheet = { blue: rows[0].seq, red: rows[1].seq, all: rows[2].seq, setter: rows[3].seq, classOwn: rows[4].seq, courseSetter: rows[5].seq };
}, 120_000);

/** A `page_objects` row written straight to the table. */
async function stored(object: CourseMapObject, scope: PageObjectScope<string>, over: { paper?: string; z?: number } = {}) {
  return ctx.db.pageObject.create({ data: { eventId: ctx.eventId, object: object as never, scope: scope as never, paper: over.paper ?? "A4-portrait", z: over.z ?? 0 } });
}
const clear = () => ctx.db.pageObject.deleteMany({ where: { eventId: ctx.eventId } });
/** The print job for a selection (what `maps.pdf` composes and a print host reads, course-print.md §8.5), as JSON. */
async function printed(query: Record<string, string>) {
  const event = await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
  return JSON.parse(JSON.stringify((await buildPrintJob(ctx.db, event, query, { graphicBytes: false })).job)) as { sheets: { objects: { id: string }[] }[]; graphics: { id: number }[] };
}
/** The data of the version `CONFLICT` a call is refused with. */
async function conflictOf(p: Promise<unknown>): Promise<VersionConflictData> {
  try {
    await p;
  } catch (e) {
    const err = e as TRPCError;
    expect(err.code).toBe("CONFLICT");
    expect(err.cause).toBeInstanceOf(VersionConflictError);
    const data = versionConflictOf((err.cause as VersionConflictError).data);
    expect(data).not.toBeNull();
    return data!;
  }
  throw new Error("expected a CONFLICT");
}
/** The ids of the page objects one map's sheet draws, in draw order. */
const drawnOn = async (seq: number) => (await printed({ maps: String(seq) })).sheets[0].objects.map((o) => o.id);

const k7c = randomBytes(4).toString("hex");
/** Red's public id, for a scope on the wire (read when a test runs: the fixture is made in `beforeAll`). */
const redSeq = () => red.seq;

afterAll(async () => {
  await ctx.cleanup();
  await other.cleanup();
  await disconnect();
});

const text = { id: "title", anchor: "page", kind: "text", x: 12, y: 284, text: "{course}", fontSizeMm: 5, color: "#000000" };

describe("the table (migration 20261209130000_page_objects)", () => {
  const insert = (eventId: bigint, object: string, scope: string, paper: string) =>
    ctx.db.$queryRawUnsafe<{ id: string; seq: number; z: number; version: bigint; created_at: Date; updated_at: Date }[]>(
      `INSERT INTO "oxygen"."page_objects" ("event_id", "object", "scope", "paper") VALUES ($1, $2::jsonb, $3::jsonb, $4) RETURNING "id"::text AS id, "seq", "z", "version", "created_at", "updated_at"`,
      eventId, object, scope, paper,
    );

  it("numbers its rows per event, with a uuid, z 0 and token 0 by default", async () => {
    const [a] = await insert(ctx.eventId, JSON.stringify(text), '{"courses":"all"}', "A4-portrait");
    const [b] = await insert(ctx.eventId, JSON.stringify(text), '{"courses":[]}', "A3-landscape");
    const [c] = await insert(other.eventId, JSON.stringify(text), '{"courses":"all"}', "A4-portrait");
    expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 1]);
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.id).not.toBe(b.id);
    expect({ z: a.z, version: a.version }).toEqual({ z: 0, version: 0n });
    // Prisma reads the row as the model says.
    const row = await ctx.db.pageObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: 1 } });
    expect(row).toMatchObject({ id: a.id, object: text, scope: { courses: "all" }, paper: "A4-portrait", z: 0, version: 0n });
  });

  it("refuses an object or a scope that is not a JSON object, and an empty paper", async () => {
    const ok = JSON.stringify(text);
    for (const bad of ["null", "[]", '"x"']) {
      await expect(insert(ctx.eventId, bad, '{"courses":"all"}', "A4-portrait"), `object ${bad}`).rejects.toThrow(/page_objects_object_check/);
      await expect(insert(ctx.eventId, ok, bad, "A4-portrait"), `scope ${bad}`).rejects.toThrow(/page_objects_scope_check/);
    }
    await expect(insert(ctx.eventId, ok, '{"courses":"all"}', "")).rejects.toThrow(/page_objects_paper_check/);
  });

  it("keeps (event, seq) unique, moves updated_at on a write, and goes with its event", async () => {
    await expect(
      ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."page_objects" SET "seq" = 1 WHERE "event_id" = $1 AND "seq" = 2`, ctx.eventId),
    ).rejects.toThrow(/page_objects_event_id_seq_key/);
    const was = await ctx.db.pageObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: 1 } });
    await new Promise((r) => setTimeout(r, 20));
    await ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."page_objects" SET "z" = 3 WHERE "id" = $1::uuid`, was.id);
    const now = await ctx.db.pageObject.findFirstOrThrow({ where: { id: was.id } });
    expect(now.z).toBe(3);
    // The trigger, not the statement, moves it.
    expect(now.updatedAt.getTime()).toBeGreaterThan(was.updatedAt.getTime());
    expect(await other.db.pageObject.count({ where: { eventId: other.eventId } })).toBe(1);
    await other.db.event.delete({ where: { id: other.eventId } });
    expect(await ctx.db.pageObject.count({ where: { eventId: other.eventId } })).toBe(0);
    await clear();
  });
});

describe("print and the editor's read draw shared objects (course-print.md §5 \"Shared page objects\", §8.5)", () => {
  it("the job draws them below a map's own objects, by z then id; on a flat row without the template's", async () => {
    const before = await printed({ maps: String(sheet.blue) });
    expect(before.sheets[0].objects.map((o) => o.id)).toEqual(["title", "own"]);
    await stored(rect("A"), { courses: "all" }, { z: 1 });
    await stored(rect("B"), { courses: [blue.id] }, { z: 0 });
    expect(await drawnOn(sheet.blue)).toEqual(["title", "B", "A", "own"]);
    // The other course is in the scope of the one shared with every course only.
    expect(await drawnOn(sheet.red)).toEqual(["title", "A"]);

    // The same map with a layout of its own: the layout's objects, the shared ones below them.
    const doc = (await caller.courseMap.list()).find((m) => m.seq === sheet.blue)!.resolved!.document;
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: sheet.blue }, data: { layout: JSON.parse(JSON.stringify(storedLayoutOf(doc))) } });
    expect(await drawnOn(sheet.blue)).toEqual(["B", "A", "title", "own"]);
    await ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "event_id" = ${ctx.eventId} AND "seq" = ${sheet.blue}`);

    // Without the rows the job is what it was.
    await clear();
    expect(await printed({ maps: String(sheet.blue) })).toEqual(before);
  });

  it("All controls and the event's setter maps by their flags; never a class's map or a setter map of one course; same paper only", async () => {
    await stored(rect("courses"), { courses: "all" });
    await stored(rect("all"), { courses: [], allControls: true });
    await stored(rect("setters"), { courses: [], setter: true });
    await stored(rect("everywhere-a3"), { courses: "all", allControls: true, setter: true }, { paper: "A3-portrait" });
    await stored(rect("everywhere"), { courses: "all", allControls: true, setter: true }, { z: 5 });
    expect(await drawnOn(sheet.blue)).toEqual(["title", "courses", "everywhere", "own"]);
    expect(await drawnOn(sheet.all)).toEqual(["title", "all", "everywhere"]);
    expect(await drawnOn(sheet.setter)).toEqual(["title", "setters", "everywhere"]);
    expect(await drawnOn(sheet.classOwn)).toEqual(["title"]);
    expect(await drawnOn(sheet.courseSetter)).toEqual(["title"]);
    await clear();
  });

  it("a shared image's graphic is among the job's graphics", async () => {
    expect((await printed({ maps: String(sheet.red) })).graphics).toEqual([]);
    await stored({ id: "logo", anchor: "page", kind: "image", graphicId: logo, x: 12, y: 260, width: 20, height: 10 } as CourseMapObject, { courses: [red.id] });
    expect((await printed({ maps: String(sheet.red) })).graphics).toEqual([{ id: logo, mime: "image/png" }]);
    expect((await printed({ maps: String(sheet.blue) })).graphics).toEqual([]);
    await clear();
  });

  it("courseMap.resolveSheet answers the page with them, the map's own document without, and the rows it drew", async () => {
    const b = await stored(rect("B"), { courses: [blue.id, red.id], setter: true }, { z: 2 });
    await stored(rect("elsewhere"), { courses: [red.id] });
    const read = await caller.courseMap.resolveSheet({ seq: sheet.blue });
    expect(read.page.objects.map((o) => o.id)).toEqual(["title", "B", "own"]);
    expect(read.document.objects.map((o) => o.id)).toEqual(["title", "own"]);
    expect(read.sharedObjects).toEqual([
      { id: b.seq, object: rect("B"), scope: { courses: [blue.seq, red.seq], setter: true }, paper: "A4-portrait", z: 2, version: b.version.toString() },
    ]);
    // A class's own map draws none; a template's preview draws none either, whatever course it previews.
    expect((await caller.courseMap.resolveSheet({ seq: sheet.classOwn })).sharedObjects).toEqual([]);
    const preview = await caller.courseMap.resolveSheet({ templateSeq, courseSeq: blue.seq });
    expect(preview.sharedObjects).toEqual([]);
    expect(preview.page.objects.map((o) => o.id)).toEqual(["title"]);
    await clear();
  });

  it("courseMap.list keeps the map's own document and validates what the map draws", async () => {
    await stored(rect("off", 400), { courses: [blue.id] });
    const listed = await caller.courseMap.list();
    const blueMap = listed.find((m) => m.seq === sheet.blue)!;
    expect(blueMap.resolved!.document.objects.map((o) => o.id)).toEqual(["title", "own"]);
    expect(blueMap.validation.issues).toContainEqual(expect.objectContaining({ code: "object_outside_page", objectId: "off" }));
    const redMap = listed.find((m) => m.seq === sheet.red)!;
    expect(redMap.validation.issues.filter((i) => i.code === "object_outside_page")).toEqual([]);
    await clear();
    expect((await caller.courseMap.list()).find((m) => m.seq === sheet.blue)!.validation.issues.filter((i) => i.code === "object_outside_page")).toEqual([]);
  });
});

describe("pageObject: list, create, update, remove (course-maps.md API)", () => {
  const suffix = randomBytes(4).toString("hex");
  const count = () => ctx.db.pageObject.count({ where: { eventId: ctx.eventId } });

  it("create places an object on a map's paper and answers the row; list is in draw order", async () => {
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: [blue.seq, red.seq], allControls: true } });
    expect(a).toEqual({ id: expect.any(Number), object: rect("A"), scope: { courses: [blue.seq, red.seq], allControls: true }, paper: "A4-portrait", z: 1, version: expect.stringMatching(/^\d+$/) });
    expect(BigInt(a.version)).toBeGreaterThan(0n);
    // The next one goes on top of the shared ones; a z of its own is kept.
    const b = await caller.pageObject.create({ map: sheet.all, object: rect("B"), scope: { courses: "all" } });
    const under = await caller.pageObject.create({ map: sheet.blue, object: rect("under"), scope: { courses: [] }, z: -5 });
    expect([b.z, under.z]).toEqual([2, -5]);
    expect((await caller.pageObject.list()).map((o) => o.object.id)).toEqual(["under", "A", "B"]);
    // The row holds course uuids; print draws it.
    const row = await ctx.db.pageObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: a.id } });
    expect(row.scope).toEqual({ courses: [blue.id, red.id], allControls: true });
    expect(await drawnOn(sheet.red)).toEqual(["title", "A", "B"]);
    expect(await drawnOn(sheet.all)).toEqual(["title", "A"]);
    await clear();
  });

  it("refuses an unknown course, an object that is not a page object, and a map that never draws shared objects", async () => {
    await expect(caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: [blue.seq, 99999] } })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("course 99999") });
    await expect(caller.pageObject.create({ map: sheet.blue, object: { ...rect("A"), anchor: "map" } as never, scope: { courses: "all" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: "all", classes: [] } as never })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const map of [sheet.classOwn, sheet.courseSetter]) {
      await expect(caller.pageObject.create({ map, object: rect("A"), scope: { courses: "all" } }), `map ${map}`).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    }
    await expect(caller.pageObject.create({ map: 99999, object: rect("A"), scope: { courses: "all" } })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await count()).toBe(0);
  });

  it("update replaces the object, the scope or z and advances the token; a stale token is a CONFLICT with the row now", async () => {
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: [blue.seq] } });
    const moved = await caller.pageObject.update({ id: a.id, baseVersion: a.version, object: rect("A", 60) });
    expect(moved).toMatchObject({ id: a.id, object: rect("A", 60), scope: { courses: [blue.seq] }, z: a.z, paper: "A4-portrait" });
    expect(BigInt(moved.version)).toBeGreaterThan(BigInt(a.version));
    const wider = await caller.pageObject.update({ id: a.id, baseVersion: moved.version, scope: { courses: "all", setter: true }, z: 7 });
    expect(wider).toMatchObject({ object: rect("A", 60), scope: { courses: "all", setter: true }, z: 7 });

    // The first token is stale now: refused, with the row as it is, and nothing written.
    const data = await conflictOf(caller.pageObject.update({ id: a.id, baseVersion: a.version, object: rect("A", 90) }));
    expect(data).toEqual({ kind: "pageObject", id: a.id, version: wider.version, current: wider, differing: null });
    expect((await caller.pageObject.list())[0]).toEqual(wider);
    const gone = await conflictOf(caller.pageObject.remove({ id: a.id, baseVersion: a.version }));
    expect(gone.version).toBe(wider.version);
    expect(await count()).toBe(1);

    // Without a token the last writer wins.
    const last = await caller.pageObject.update({ id: a.id, object: rect("A", 90) });
    expect(last.object).toEqual(rect("A", 90));
    await expect(caller.pageObject.update({ id: a.id, object: { ...rect("A"), width: -1 } as never })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.pageObject.update({ id: a.id, scope: { courses: [99999] } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await caller.pageObject.list())[0]).toEqual(last);

    expect(await caller.pageObject.remove({ id: a.id, baseVersion: last.version })).toEqual({ id: a.id });
    expect(await count()).toBe(0);
    await expect(caller.pageObject.update({ id: a.id, z: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.pageObject.remove({ id: a.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a viewer lists and cannot write", async () => {
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: "all" } });
    const viewer = await ctx.db.user.create({ data: { email: `viewer@k5a-page-objects-${suffix}.example`, displayName: "Viewer", isAdmin: false, active: true } });
    const group = await ctx.db.permissionGroup.create({ data: { name: `Viewer ${suffix}`, capabilities: ["event.view", "courses.view"] } });
    await ctx.db.eventPermission.create({ data: { eventId: ctx.eventId, userId: viewer.id, groupId: group.id } });
    const asViewer = makeCaller(ctx.event, { user: viewer, authEnabled: true, identityEmail: viewer.email });
    expect(await asViewer.pageObject.list()).toEqual([a]);
    await expect(asViewer.pageObject.create({ map: sheet.blue, object: rect("B"), scope: { courses: "all" } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(asViewer.pageObject.update({ id: a.id, z: 3 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(asViewer.pageObject.remove({ id: a.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(asViewer.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: "all" } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(asViewer.pageObject.unshare({ id: a.id, map: sheet.blue })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await ctx.db.eventPermission.deleteMany({ where: { groupId: group.id } });
    await ctx.db.permissionGroup.delete({ where: { id: group.id } });
    await ctx.db.user.delete({ where: { id: viewer.id } });
    expect(await caller.pageObject.list()).toEqual([a]);
    await clear();
  });

  it("a venue-role node without a forwarder in front runs the writes itself, as the other layout routers do (the forwarder is what sends them to the cloud, K5b)", async () => {
    const previous = process.env.NODE_ROLE;
    process.env.NODE_ROLE = "venue";
    try {
      const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: "all" } });
      expect((await caller.pageObject.update({ id: a.id, z: 3 })).z).toBe(3);
      const shared = await caller.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: [blue.seq] } });
      expect(await caller.pageObject.unshare({ id: shared.object.id, map: sheet.blue })).toMatchObject({ objectId: "own" });
      expect(await caller.pageObject.remove({ id: a.id })).toEqual({ id: a.id });
      expect(await caller.pageObject.list()).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.NODE_ROLE;
      else process.env.NODE_ROLE = previous;
    }
  });
});

describe("pageObject: share and unshare move an object in one transaction (course-layout.md §3)", () => {
  const rowOf = (seq: number) => ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });
  const tokenOf = async (seq: number) => (await rowOf(seq)).version.toString();
  const ownIds = async (seq: number) => {
    const row = await rowOf(seq);
    return ((row.layout ? (row.layout as { objects: { id: string }[] }).objects : (row.objects as { id: string }[])) ?? []).map((o) => o.id);
  };
  const setOwn = (seq: number, objects: CourseMapObject[]) => ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq }, data: { objects: objects as never } });
  const makeFlat = async (seq: number) => {
    const doc = (await caller.courseMap.list()).find((m) => m.seq === seq)!.resolved!.document;
    const layout = { ...storedLayoutOf(doc), appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } };
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq }, data: { layout: JSON.parse(JSON.stringify(layout)) } });
    return layout;
  };
  const makeLegacy = (seq: number) => ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "event_id" = ${ctx.eventId} AND "seq" = ${seq}`);

  it("share from a legacy map: the object leaves the map's objects and is a row on the map's paper, drawn by the maps in scope", async () => {
    await setOwn(sheet.blue, [rect("first"), rect("own")]);
    const was = await rowOf(sheet.blue);
    const other = await caller.pageObject.create({ map: sheet.red, object: rect("other"), scope: { courses: [] }, z: 4 });
    const shared = await caller.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: [blue.seq, red.seq] }, mapBaseVersion: was.version.toString() });
    const now = await rowOf(sheet.blue);
    expect(shared).toEqual({
      object: { id: expect.any(Number), object: rect("own"), scope: { courses: [blue.seq, red.seq] }, paper: "A4-portrait", z: 5, version: expect.stringMatching(/^\d+$/) },
      map: { id: sheet.blue, version: now.version.toString() },
    });
    expect(BigInt(shared.object.version)).toBeGreaterThan(0n);
    expect(now.version).not.toBe(was.version);
    // The row stays in its form and keeps its template.
    expect(now.objects).toEqual([rect("first")]);
    expect(now.layout).toBeNull();
    expect({ templateId: now.templateId, overrides: now.overrides }).toEqual({ templateId: was.templateId, overrides: was.overrides });
    // The body keeps its id; both maps print it, below their own objects.
    expect(await drawnOn(sheet.blue)).toEqual(["title", "own", "first"]);
    expect(await drawnOn(sheet.red)).toEqual(["title", "own"]);
    expect((await caller.pageObject.list()).map((o) => o.id)).toEqual([other.id, shared.object.id]);
    await clear();
    await setOwn(sheet.blue, [rect("own")]);
  });

  it("share from a map with its own layout: the object leaves layout.objects; the rest of the layout is kept", async () => {
    const layout = await makeFlat(sheet.blue);
    expect(layout.objects.map((o) => o.id)).toEqual(["title", "own"]);
    const was = await rowOf(sheet.blue);
    const shared = await caller.pageObject.share({ map: sheet.blue, objectId: "title", scope: { courses: "all", allControls: true } });
    const now = await rowOf(sheet.blue);
    expect(now.layout).toEqual(JSON.parse(JSON.stringify({ ...layout, objects: layout.objects.filter((o) => o.id !== "title") })));
    // Its frozen legacy columns are not touched.
    expect({ objects: now.objects, overrides: now.overrides, templateId: now.templateId }).toEqual({ objects: was.objects, overrides: was.overrides, templateId: was.templateId });
    expect(shared.map).toEqual({ id: sheet.blue, version: now.version.toString() });
    expect(shared.object.object.id).toBe("title");
    await makeLegacy(sheet.blue);
    await clear();
  });

  it("refuses a template's object, an unknown object, a map that never shares, and a stale map token; nothing is written", async () => {
    const was = await rowOf(sheet.blue);
    await expect(caller.pageObject.share({ map: sheet.blue, objectId: "title", scope: { courses: "all" } })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("template") });
    await expect(caller.pageObject.share({ map: sheet.blue, objectId: "nope", scope: { courses: "all" } })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: [99999] } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await setOwn(sheet.classOwn, [rect("mine")]);
    await expect(caller.pageObject.share({ map: sheet.classOwn, objectId: "mine", scope: { courses: "all" } })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await setOwn(sheet.classOwn, []);
    await expect(caller.pageObject.share({ map: 99999, objectId: "own", scope: { courses: "all" } })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const stale = await conflictOf(caller.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: "all" }, mapBaseVersion: (was.version + 1n).toString() }));
    expect(stale).toMatchObject({ kind: "sheet", id: sheet.blue, version: was.version.toString(), differing: null });
    expect((stale.current as { objects: { id: string }[] }).objects.map((o) => o.id)).toEqual(["own"]);
    const now = await rowOf(sheet.blue);
    expect({ version: now.version, objects: now.objects }).toEqual({ version: was.version, objects: was.objects });
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(0);
  });

  it("unshare puts the object back as the first of a map's own objects; the other maps no longer draw it", async () => {
    await setOwn(sheet.red, [rect("reds")]);
    const shared = (await caller.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: "all" } })).object;
    expect(await drawnOn(sheet.red)).toEqual(["title", "own", "reds"]);
    const was = await rowOf(sheet.red);
    const back = await caller.pageObject.unshare({ id: shared.id, baseVersion: shared.version, map: sheet.red, mapBaseVersion: was.version.toString() });
    const now = await rowOf(sheet.red);
    expect(back).toEqual({ id: shared.id, objectId: "own", map: { id: sheet.red, version: now.version.toString() } });
    expect(now.version).not.toBe(was.version);
    expect(now.objects).toEqual([rect("own"), rect("reds")]);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(0);
    // It is the red map's alone now: the map it came from no longer draws it.
    expect(await drawnOn(sheet.red)).toEqual(["title", "own", "reds"]);
    expect(await drawnOn(sheet.blue)).toEqual(["title"]);
    await setOwn(sheet.red, []);
    await setOwn(sheet.blue, [rect("own")]);
  });

  it("unshare onto a map that already has an object of that id gives the returning one a new id", async () => {
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("own", 70), scope: { courses: [blue.seq] } });
    const back = await caller.pageObject.unshare({ id: a.id, map: sheet.blue });
    expect(back.objectId).not.toBe("own");
    expect(back.objectId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await rowOf(sheet.blue)).objects).toEqual([{ ...rect("own", 70), id: back.objectId }, rect("own")]);
    // A legacy row's template objects count too: their ids are in the same document.
    const t = await caller.pageObject.create({ map: sheet.blue, object: rect("title"), scope: { courses: [blue.seq] } });
    expect((await caller.pageObject.unshare({ id: t.id, map: sheet.blue })).objectId).not.toBe("title");
    await setOwn(sheet.blue, [rect("own")]);
  });

  it("unshare refuses a map that does not draw the object and stale tokens; neither table changes", async () => {
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: [blue.seq], allControls: true } });
    const a3 = await ctx.db.pageObject.create({ data: { eventId: ctx.eventId, object: rect("A3") as never, scope: { courses: "all" }, paper: "A3-portrait", version: 5n } });
    const before = { blue: await tokenOf(sheet.blue), red: await tokenOf(sheet.red) };
    // Out of scope, a class's map, another paper.
    await expect(caller.pageObject.unshare({ id: a.id, map: sheet.red })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(caller.pageObject.unshare({ id: a.id, map: sheet.classOwn })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(caller.pageObject.unshare({ id: a3.seq, map: sheet.blue })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(caller.pageObject.unshare({ id: 99999, map: sheet.blue })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.pageObject.unshare({ id: a.id, map: 99999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const staleObject = await conflictOf(caller.pageObject.unshare({ id: a.id, baseVersion: "1", map: sheet.blue }));
    expect(staleObject).toMatchObject({ kind: "pageObject", id: a.id, version: a.version, current: a });
    const staleMap = await conflictOf(caller.pageObject.unshare({ id: a.id, baseVersion: a.version, map: sheet.blue, mapBaseVersion: "1" }));
    expect(staleMap).toMatchObject({ kind: "sheet", id: sheet.blue, version: before.blue });
    expect({ blue: await tokenOf(sheet.blue), red: await tokenOf(sheet.red) }).toEqual(before);
    expect(await ownIds(sheet.blue)).toEqual(["own"]);
    expect((await caller.pageObject.list()).map((o) => o.id).sort()).toEqual([a.id, a3.seq].sort());
    await clear();
  });

  it("sharing the bottom object of a map with its own layout and taking it back gives the job it started with", async () => {
    await makeFlat(sheet.blue);
    const before = await printed({ maps: String(sheet.blue) });
    expect(before.sheets[0].objects.map((o) => o.id)).toEqual(["title", "own"]);
    const shared = (await caller.pageObject.share({ map: sheet.blue, objectId: "title", scope: { courses: [blue.seq] } })).object;
    // Shared objects are below the map's own, so the bottom object keeps its place.
    expect(await printed({ maps: String(sheet.blue) })).toEqual(before);
    expect(await ownIds(sheet.blue)).toEqual(["own"]);
    await caller.pageObject.unshare({ id: shared.id, map: sheet.blue });
    expect(await ownIds(sheet.blue)).toEqual(["title", "own"]);
    expect(await printed({ maps: String(sheet.blue) })).toEqual(before);
    expect((await rowOf(sheet.blue)).layout).toMatchObject({ appearance: { circleRadiusMm: 3 } });
    await makeLegacy(sheet.blue);
  });

  it("unshare onto a map with its own layout: a taken id counts among layout.objects", async () => {
    await makeFlat(sheet.blue);
    const t = await caller.pageObject.create({ map: sheet.blue, object: rect("title"), scope: { courses: [blue.seq] } });
    const back = await caller.pageObject.unshare({ id: t.id, map: sheet.blue });
    expect(back.objectId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await ownIds(sheet.blue)).toEqual([back.objectId, "title", "own"]);
    await makeLegacy(sheet.blue);
  });

  it("a legacy map without a template has no paper: create and share on it are refused", async () => {
    const was = await rowOf(sheet.red);
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: sheet.red }, data: { templateId: null, objects: [rect("reds")] as never } });
    const refused = { code: "PRECONDITION_FAILED", message: expect.stringContaining("template") };
    await expect(caller.pageObject.create({ map: sheet.red, object: rect("A"), scope: { courses: "all" } })).rejects.toMatchObject(refused);
    await expect(caller.pageObject.share({ map: sheet.red, objectId: "reds", scope: { courses: "all" } })).rejects.toMatchObject(refused);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(0);
    expect(await ownIds(sheet.red)).toEqual(["reds"]);
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: sheet.red }, data: { templateId: was.templateId, objects: [] } });
  });
});

describe("pageObject: two writers on one row, and rows the readers skip", () => {
  /**
   * Another writer holds the row's lock while `call` starts; `write` then runs in that writer's transaction and
   * commits. Answers how `call` ended.
   */
  async function whileLocked<T>(id: string, write: (tx: Parameters<Parameters<typeof ctx.db.$transaction>[0]>[0]) => Promise<unknown>, call: () => Promise<T>) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const isHeld = new Promise<void>((r) => (held = r));
    const holder = ctx.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "oxygen"."page_objects" WHERE "id" = ${id}::uuid FOR UPDATE`;
        held();
        await gate;
        await write(tx);
      },
      { timeout: 20_000 },
    );
    await isHeld;
    const ended = call().then(
      (value) => ({ ok: true as const, value }),
      (error: TRPCError) => ({ ok: false as const, error }),
    );
    await new Promise((r) => setTimeout(r, 500));
    release();
    await holder;
    return ended;
  }
  const uuidOf = async (seq: number) => (await ctx.db.pageObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } })).id;
  const mapOf = (seq: number) => ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });

  it("unshare waits for a writer on the object and takes back the body that writer saved", async () => {
    const a = await caller.pageObject.create({ map: sheet.red, object: rect("A", 10), scope: { courses: [red.seq] } });
    const id = await uuidOf(a.id);
    const ended = await whileLocked(
      id,
      (tx) => tx.pageObject.update({ where: { id }, data: { object: rect("A", 77) as never, version: BigInt(a.version) + 1n } }),
      () => caller.pageObject.unshare({ id: a.id, map: sheet.red }),
    );
    expect(ended).toMatchObject({ ok: true, value: { objectId: "A" } });
    expect((await mapOf(sheet.red)).objects).toEqual([rect("A", 77)]);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(0);
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: sheet.red }, data: { objects: [] } });
  });

  it("moveToPaper waits for a writer on a row and moves the body that writer saved (K7c)", async () => {
    const a3 = await ctx.db.mapTemplate.create({ data: { eventId: ctx.eventId, name: `A3 lock ${k7c}`, paper: "A3", printScale: 10000, settings, objects: [] } });
    const red = await mapOf(sheet.red);
    const a = await caller.pageObject.create({ map: sheet.red, object: rect("A", 10), scope: { courses: [redSeq()] } });
    await ctx.db.courseMap.update({ where: { id: red.id }, data: { templateId: a3.id } });
    try {
      const id = await uuidOf(a.id);
      const ended = await whileLocked(
        id,
        (tx) => tx.pageObject.update({ where: { id }, data: { object: rect("A", 77) as never, version: BigInt(a.version) + 1n } }),
        () => caller.pageObject.moveToPaper({ map: sheet.red, objects: [{ id: a.id }] }),
      );
      expect(ended).toMatchObject({ ok: true, value: { moved: [{ object: { id: a.id, object: rect("A", 77), paper: "A3-portrait" }, from: "A4-portrait" }] } });
      // With the token it read before the other writer: refused, and the row stays where that writer left it.
      await ctx.db.pageObject.update({ where: { id }, data: { paper: "A4-portrait" } });
      const stale = await whileLocked(
        id,
        (tx) => tx.pageObject.update({ where: { id }, data: { z: 5, version: BigInt(a.version) + 10n } }),
        () => caller.pageObject.moveToPaper({ map: sheet.red, objects: [{ id: a.id, baseVersion: a.version }] }),
      );
      expect(stale).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
      expect(await ctx.db.pageObject.findUniqueOrThrow({ where: { id } })).toMatchObject({ paper: "A4-portrait", z: 5 });
    } finally {
      await ctx.db.courseMap.update({ where: { id: red.id }, data: { templateId: red.templateId } });
      await clear();
      await ctx.db.mapTemplate.delete({ where: { id: a3.id } });
    }
  });

  it("a row another writer deletes first is NOT_FOUND for update, remove and unshare, and the map is not written", async () => {
    const was = await mapOf(sheet.red);
    for (const call of [
      (seq: number) => caller.pageObject.update({ id: seq, z: 9 }),
      (seq: number) => caller.pageObject.remove({ id: seq }),
      (seq: number) => caller.pageObject.unshare({ id: seq, map: sheet.red }),
    ]) {
      const a = await caller.pageObject.create({ map: sheet.red, object: rect("A"), scope: { courses: [red.seq] } });
      const id = await uuidOf(a.id);
      const ended = await whileLocked(id, (tx) => tx.pageObject.delete({ where: { id } }), () => call(a.id));
      expect(ended).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    }
    const now = await mapOf(sheet.red);
    expect({ objects: now.objects, version: now.version }).toEqual({ objects: was.objects, version: was.version });
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(0);
  });

  it("a row that does not parse is skipped by the readers, refused by update and unshare, and removed by remove", async () => {
    const broken = await ctx.db.pageObject.create({ data: { eventId: ctx.eventId, object: { kind: "from-a-newer-image" }, scope: { courses: "all" }, paper: "A4-portrait", version: 7n } });
    expect(await caller.pageObject.list()).toEqual([]);
    expect(await drawnOn(sheet.blue)).toEqual(["title", "own"]);
    await expect(caller.pageObject.update({ id: broken.seq, z: 2 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.pageObject.unshare({ id: broken.seq, map: sheet.blue })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const stale = await conflictOf(caller.pageObject.remove({ id: broken.seq, baseVersion: "6" }));
    expect(stale).toMatchObject({ kind: "pageObject", id: broken.seq, version: "7", current: null });
    expect(await caller.pageObject.remove({ id: broken.seq, baseVersion: "7" })).toEqual({ id: broken.seq });
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(0);
  });

  it("a scope names live root courses only: a removed course and a variant's own row drop out on the wire and are unknown in an input", async () => {
    const green = await ctx.db.course.create({ data: { eventId: ctx.eventId, name: "Grön" } });
    const variant = await ctx.db.course.create({ data: { eventId: ctx.eventId, name: "Blå AB", parentCourseId: blue.id, variantKey: "AB" } });
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: [blue.seq, green.seq] } });
    expect(a.scope).toEqual({ courses: [blue.seq, green.seq] });
    const unknown = (seq: number) => ({ code: "BAD_REQUEST", message: expect.stringContaining(`course ${seq}`) });
    await expect(caller.pageObject.create({ map: sheet.blue, object: rect("B"), scope: { courses: [variant.seq] } })).rejects.toMatchObject(unknown(variant.seq));
    // Removed as `course.delete` removes: the row stays.
    await ctx.db.course.update({ where: { id: green.id }, data: { removed: true } });
    expect((await caller.pageObject.list())[0].scope).toEqual({ courses: [blue.seq] });
    await expect(caller.pageObject.update({ id: a.id, scope: { courses: [green.seq] } })).rejects.toMatchObject(unknown(green.seq));
    await expect(caller.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: [green.seq] } })).rejects.toMatchObject(unknown(green.seq));
    expect((await caller.courseMap.resolveSheet({ seq: sheet.blue })).sharedObjects.map((o) => o.scope)).toEqual([{ courses: [blue.seq] }]);
    await ctx.db.course.deleteMany({ where: { id: { in: [variant.id, green.id] } } });
    await clear();
  });

  it("an object placed on top when the top is at the bound of z stays at the bound", async () => {
    await stored(rect("top"), { courses: "all" }, { z: 1_000_000 });
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: "all" } });
    expect(a.z).toBe(1_000_000);
    expect((await caller.pageObject.update({ id: a.id, z: a.z })).z).toBe(1_000_000);
    await clear();
  });

  it("an export that began before a share or an unshare committed has the object where it was: never in both tables, never in neither (map-storage.md §7.2, K5b)", async () => {
    type Exported = { maps: Record<string, unknown>[]; rows: Record<string, unknown>[] | undefined };
    const exporters: Array<(db: PrismaClient) => Promise<Exported>> = [
      async (db) => {
        const snapshot = await exportEventSnapshot(db, ctx.event);
        return { maps: snapshot.tables.courseMap, rows: snapshot.tables.pageObject };
      },
      async (db) => {
        const rows = await exportMapRows(db, ctx.eventId);
        return { maps: rows.tables.courseMap ?? [], rows: rows.tables.pageObject };
      },
    ];
    /** Run an export while `write` commits on another connection right after the export read the sheets. */
    const racing = async (run: (db: PrismaClient) => Promise<Exported>, write: () => Promise<unknown>) => {
      let fired = 0;
      const db = ctx.db.$extends({
        query: {
          courseMap: {
            async findMany({ args, query }) {
              const out = await query(args);
              if (fired++ === 0) await write();
              return out;
            },
          },
        },
      });
      const { maps, rows } = await run(db as unknown as PrismaClient);
      expect(fired).toBeGreaterThan(0);
      expect(rows).toBeDefined();
      return { own: (maps.find((m) => m.seq === sheet.blue)!.objects as { id: string }[]).map((o) => o.id), rows: (rows ?? []).map((r) => (r.object as { id: string }).id) };
    };
    for (const run of exporters) {
      // A share: the export still has the object in the map, and no row.
      expect(await racing(run, () => caller.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: "all" } }))).toEqual({ own: ["own"], rows: [] });
      // The share itself went through.
      expect((await mapOf(sheet.blue)).objects).toEqual([]);
      const [row] = await ctx.db.pageObject.findMany({ where: { eventId: ctx.eventId } });
      // An unshare: the export still has the row, and the map without the object.
      expect(await racing(run, () => caller.pageObject.unshare({ id: row.seq, map: sheet.blue }))).toEqual({ own: [], rows: ["own"] });
      expect((await mapOf(sheet.blue)).objects).toEqual([rect("own")]);
      expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(0);
    }
  });

  it("a print job built while a share or an unshare commits draws the object once (course-print.md §5, K6a)", async () => {
    const event = await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
    /** The ids one job draws on Blå's map when `write` commits right after the job read the sheets. */
    const racingJob = async (write: () => Promise<unknown>) => {
      let fired = 0;
      const db = ctx.db.$extends({
        query: {
          courseMap: {
            async findMany({ args, query }) {
              const out = await query(args);
              if (fired++ === 0) await write();
              return out;
            },
          },
        },
      });
      const { job } = await buildPrintJob(db as unknown as PrismaClient, event, { maps: String(sheet.blue) }, { graphicBytes: false });
      expect(fired).toBeGreaterThan(0);
      return job.sheets[0].objects.map((o) => o.id);
    };
    expect(await racingJob(() => caller.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: "all" } }))).toEqual(["title", "own"]);
    const [row] = await ctx.db.pageObject.findMany({ where: { eventId: ctx.eventId } });
    expect(row).toBeDefined();
    expect(await racingJob(() => caller.pageObject.unshare({ id: row.seq, map: sheet.blue }))).toEqual(["title", "own"]);
    expect((await mapOf(sheet.blue)).objects).toEqual([rect("own")]);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(0);
  });
});

describe("pageObject: moveToPaper and moveBack (K7c; course-layout.md §3 \"Left on another paper\"; research 11 §7 Q12)", () => {
  const big = (row: object) => JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  const mapOf = (seq: number) => ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });
  const rowOf = (seq: number) => ctx.db.pageObject.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });
  let a4: string;
  let a3: string;
  /** Puts a map on A3 or back on A4 as an older map is: by its template. */
  const onPaper = (seq: number, paper: "A3" | "A4") => ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq }, data: { templateId: paper === "A3" ? a3 : a4 } });
  const jobs = async () => big(await Promise.all([sheet.blue, sheet.red, sheet.all, sheet.setter].map((seq) => printed({ maps: String(seq) }))));

  beforeAll(async () => {
    a4 = (await mapOf(sheet.red)).templateId!;
    a3 = (await ctx.db.mapTemplate.create({ data: { eventId: ctx.eventId, name: "A3 plain", paper: "A3", printScale: 10000, settings: { ...settings, mapFrame: { x: 8, y: 8, width: 281, height: 404 } }, objects: [] } })).id;
  });
  afterEach(async () => {
    await clear();
    for (const seq of [sheet.blue, sheet.red, sheet.all]) await onPaper(seq, "A4");
  });

  it("moves the objects no map draws to the map's paper: only the paper and the token of each row change, the map is not written, and the maps on that paper draw them where they were", async () => {
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A", 10), scope: { courses: [blue.seq] }, z: 3 });
    const b = await caller.pageObject.create({ map: sheet.blue, object: rect("B", 60), scope: { courses: "all" }, z: 1 });
    // Not named in the call, and drawn elsewhere: an object of All controls, still on A4.
    const c = await caller.pageObject.create({ map: sheet.all, object: rect("C", 110), scope: { courses: [], allControls: true }, z: 2 });
    await onPaper(sheet.blue, "A3");
    await onPaper(sheet.red, "A3");
    expect(await drawnOn(sheet.blue)).toEqual(["own"]);
    const [mapWas, cWas, redWas] = [big(await mapOf(sheet.blue)), big(await rowOf(c.id)), big(await mapOf(sheet.red))];
    const [aWas, bWas] = [await rowOf(a.id), await rowOf(b.id)];

    const r = await caller.pageObject.moveToPaper({ map: sheet.blue, objects: [{ id: a.id, baseVersion: a.version }, { id: b.id }] });
    const [aNow, bNow] = [await rowOf(a.id), await rowOf(b.id)];
    // In draw order (z), each with the paper it came from.
    expect(r).toEqual({
      moved: [
        { object: { ...b, paper: "A3-portrait", version: bNow.version.toString() }, from: "A4-portrait" },
        { object: { ...a, paper: "A3-portrait", version: aNow.version.toString() }, from: "A4-portrait" },
      ],
    });
    for (const [was, now] of [[aWas, aNow], [bWas, bNow]] as const) {
      expect(now.version).not.toBe(was.version);
      expect(big({ ...now, paper: was.paper, version: was.version, updatedAt: was.updatedAt })).toBe(big(was));
    }
    expect(aNow.version).not.toBe(bNow.version);
    expect(big(await mapOf(sheet.blue))).toBe(mapWas);
    expect(big(await mapOf(sheet.red))).toBe(redWas);
    expect(big(await rowOf(c.id))).toBe(cWas);
    // Below a map's own objects, by z; red is on that paper too and in B's scope.
    expect(await drawnOn(sheet.blue)).toEqual(["B", "A", "own"]);
    expect(await drawnOn(sheet.red)).toEqual(["B"]);
    expect(await drawnOn(sheet.all)).toEqual(["title", "C"]);
    const drawn = (await printed({ maps: String(sheet.blue) })).sheets[0].objects as unknown as CourseMapObject[];
    expect(drawn.slice(0, 2)).toEqual([rect("B", 60), rect("A", 10)]);
  });

  it("a map with its own layout on the new paper: its row is not written either", async () => {
    const a = await caller.pageObject.create({ map: sheet.red, object: rect("A"), scope: { courses: [red.seq] } });
    const doc = (await caller.courseMap.list()).find((m) => m.seq === sheet.red)!.resolved!.document;
    const layout = { ...storedLayoutOf(doc), paper: "A4" as const, orientation: "landscape" as const, mapFrame: { x: 8, y: 8, width: 281, height: 194 } };
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: sheet.red }, data: { layout: JSON.parse(JSON.stringify(layout)) } });
    try {
      const was = big(await mapOf(sheet.red));
      const r = await caller.pageObject.moveToPaper({ map: sheet.red, objects: [{ id: a.id }] });
      expect(r.moved).toMatchObject([{ object: { id: a.id, paper: "A4-landscape" }, from: "A4-portrait" }]);
      expect(big(await mapOf(sheet.red))).toBe(was);
      // Under the map's own objects (its layout holds what its template drew).
      expect(await drawnOn(sheet.red)).toEqual(["A", "title"]);
    } finally {
      await ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "event_id" = ${ctx.eventId} AND "seq" = ${sheet.red}`);
    }
  });

  it("is all or nothing: an object a map still draws, one the map is not in the scope of, one on the map's paper already, or a stale token refuses the call and no row moves", async () => {
    const left = await caller.pageObject.create({ map: sheet.blue, object: rect("L"), scope: { courses: [blue.seq] } });
    const held = await caller.pageObject.create({ map: sheet.blue, object: rect("H"), scope: { courses: [blue.seq], allControls: true } });
    const reds = await caller.pageObject.create({ map: sheet.blue, object: rect("R"), scope: { courses: [red.seq] } });
    await onPaper(sheet.blue, "A3");
    await onPaper(sheet.red, "A3");
    const here = await caller.pageObject.create({ map: sheet.blue, object: rect("N"), scope: { courses: [blue.seq] } });
    const all = async () => big(await ctx.db.pageObject.findMany({ where: { eventId: ctx.eventId }, orderBy: { seq: "asc" } }));
    const was = await all();
    const move = (...ids: number[]) => caller.pageObject.moveToPaper({ map: sheet.blue, objects: ids.map((id) => ({ id })) });

    // All controls still prints on A4 and draws it: moving it would take it off that map. The refusal names the map.
    await expect(move(left.id, held.id)).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining('still drawn on "Alla"') });
    await expect(move(left.id, reds.id)).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining('not drawn with "Blå"') });
    await expect(move(left.id, here.id)).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("already") });
    // A stale token on the second row: the conflict carries the row now.
    const data = await conflictOf(caller.pageObject.moveToPaper({ map: sheet.blue, objects: [{ id: left.id }, { id: reds.id, baseVersion: "1" }] }));
    expect(data).toMatchObject({ kind: "pageObject", id: reds.id, version: reds.version, current: reds });
    await expect(move(left.id, 9_999_999)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.pageObject.moveToPaper({ map: 9_999_999, objects: [{ id: left.id }] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(move(left.id, left.id)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.pageObject.moveToPaper({ map: sheet.blue, objects: [] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // A class's map and a setter map of one course never draw shared objects; a map without a template has no paper.
    for (const map of [sheet.classOwn, sheet.courseSetter]) {
      await expect(caller.pageObject.moveToPaper({ map, objects: [{ id: left.id }] }), `map ${map}`).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    }
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: sheet.blue }, data: { templateId: null } });
    await expect(move(left.id)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await onPaper(sheet.blue, "A3");
    // A map whose stored values do not read has no paper to name: a typed refusal, not a server error.
    const overrides = (await mapOf(sheet.blue)).overrides;
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: sheet.blue }, data: { overrides: { printScale: "wide" } } });
    try {
      const unread = { code: "PRECONDITION_FAILED", message: expect.stringContaining("cannot be read") };
      await expect(move(left.id)).rejects.toMatchObject(unread);
      // The other writes that name a map by its paper answer the same.
      await expect(caller.pageObject.create({ map: sheet.blue, object: rect("X"), scope: { courses: [blue.seq] } })).rejects.toMatchObject(unread);
      await expect(caller.pageObject.share({ map: sheet.blue, objectId: "own", scope: { courses: [blue.seq] } })).rejects.toMatchObject(unread);
      await expect(caller.pageObject.unshare({ id: left.id, map: sheet.blue })).rejects.toMatchObject(unread);
    } finally {
      await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: sheet.blue }, data: { overrides: overrides as object } });
    }
    expect(await all()).toBe(was);

    // When All controls is on the new paper too, nothing holds the object and it moves; All controls draws it there.
    await onPaper(sheet.all, "A3");
    expect((await move(left.id, held.id)).moved.map((m) => m.object.id)).toEqual([left.id, held.id]);
    expect(await drawnOn(sheet.all)).toEqual(["H"]);
  });

  it("the most objects a call may name (500) move in one call and back, each row with a token of its own", async () => {
    const first = await caller.pageObject.create({ map: sheet.blue, object: rect("A0"), scope: { courses: [blue.seq] } });
    const scope = (await rowOf(first.id)).scope as object;
    await ctx.db.pageObject.createMany({
      data: Array.from({ length: 499 }, (_, i) => ({ eventId: ctx.eventId, object: JSON.parse(JSON.stringify(rect(`A${i + 1}`))) as object, scope, paper: "A4-portrait", z: i + 1, version: BigInt(i + 1) })),
    });
    const seqs = (await ctx.db.pageObject.findMany({ where: { eventId: ctx.eventId }, select: { seq: true } })).map((r) => r.seq);
    expect(new Set(seqs).size).toBe(500);
    await onPaper(sheet.blue, "A3");
    // Named in no order: the rows are locked by seq whatever the call says.
    const { moved } = await caller.pageObject.moveToPaper({ map: sheet.blue, objects: [...seqs].reverse().map((id) => ({ id })) });
    expect(moved).toHaveLength(500);
    expect(new Set(moved.map((m) => m.object.version)).size).toBe(500);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId, paper: "A3-portrait" } })).toBe(500);
    const back = await caller.pageObject.moveBack({ objects: moved.map((m) => ({ id: m.object.id, baseVersion: m.object.version, paper: m.from })) });
    expect(back.moved).toHaveLength(500);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId, paper: "A4-portrait" } })).toBe(500);
    await expect(caller.pageObject.moveToPaper({ map: sheet.blue, objects: [...seqs, 9_999_998].map((id) => ({ id })) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  }, 60_000);

  it("a viewer cannot move", async () => {
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: [blue.seq] } });
    await onPaper(sheet.blue, "A3");
    const viewer = await ctx.db.user.create({ data: { email: `viewer@k7c-page-objects-${k7c}.example`, displayName: "Viewer", isAdmin: false, active: true } });
    const group = await ctx.db.permissionGroup.create({ data: { name: `Viewer K7c ${k7c}`, capabilities: ["event.view", "courses.view"] } });
    await ctx.db.eventPermission.create({ data: { eventId: ctx.eventId, userId: viewer.id, groupId: group.id } });
    try {
      const asViewer = makeCaller(ctx.event, { user: viewer, authEnabled: true, identityEmail: viewer.email });
      await expect(asViewer.pageObject.moveToPaper({ map: sheet.blue, objects: [{ id: a.id }] })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(asViewer.pageObject.moveBack({ objects: [{ id: a.id, paper: "A3-portrait" }] })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await rowOf(a.id)).paper).toBe("A4-portrait");
    } finally {
      await ctx.db.eventPermission.deleteMany({ where: { groupId: group.id } });
      await ctx.db.permissionGroup.delete({ where: { id: group.id } });
      await ctx.db.user.delete({ where: { id: viewer.id } });
    }
  });

  it("moveBack puts the rows on the paper they came from, on their tokens: after the round trip every map prints what it printed", async () => {
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A", 10), scope: { courses: [blue.seq] }, z: 3 });
    const b = await caller.pageObject.create({ map: sheet.blue, object: rect("B", 60), scope: { courses: "all" }, z: 1 });
    await onPaper(sheet.blue, "A3");
    await onPaper(sheet.red, "A3");
    const before = await jobs();
    const { moved } = await caller.pageObject.moveToPaper({ map: sheet.blue, objects: [{ id: a.id }, { id: b.id }] });
    expect(await jobs()).not.toBe(before);
    const undo = moved.map((m) => ({ id: m.object.id, baseVersion: m.object.version, paper: m.from }));

    // Refused whole: a key that is no paper (or longer than any paper's), a row named twice, a stale token.
    await expect(caller.pageObject.moveBack({ objects: [{ ...undo[0], paper: "A4" }] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.pageObject.moveBack({ objects: [{ ...undo[0], paper: `custom${"9".repeat(40)}x297-portrait` }] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.pageObject.moveBack({ objects: [undo[0], undo[0]] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const data = await conflictOf(caller.pageObject.moveBack({ objects: [undo[0], { ...undo[1], baseVersion: a.version }] }));
    expect(data).toMatchObject({ kind: "pageObject", id: undo[1].id, current: moved[1].object });
    expect((await rowOf(b.id)).paper).toBe("A3-portrait");

    const back = await caller.pageObject.moveBack({ objects: undo });
    expect(back.moved.map((m) => [m.object.id, m.object.paper, m.from])).toEqual([[b.id, "A4-portrait", "A3-portrait"], [a.id, "A4-portrait", "A3-portrait"]]);
    for (const m of back.moved) expect(m.object.version).toBe((await rowOf(m.object.id)).version.toString());
    expect(back.moved.map((m) => ({ ...m.object, version: "", paper: "" }))).toEqual([b, a].map((o) => ({ ...o, version: "", paper: "" })));
    expect(await jobs()).toBe(before);
    // And forward again on the new tokens (a redo).
    const again = await caller.pageObject.moveToPaper({ map: sheet.blue, objects: back.moved.map((m) => ({ id: m.object.id, baseVersion: m.object.version })) });
    expect(again.moved.map((m) => m.object.paper)).toEqual(["A3-portrait", "A3-portrait"]);
  });
});

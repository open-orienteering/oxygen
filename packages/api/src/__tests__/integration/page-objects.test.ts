/**
 * Shared page objects (`page_objects`, slice K row K5a; docs/course-maps.md "Shared page objects";
 * docs/course-print.md §5; docs/course-layout.md §3): the table.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TRPCError } from "@trpc/server";
import { type CourseMapObject, type PageObjectScope, type VersionConflictData, defaultMapAppearance, storedLayoutOf, versionConflictOf } from "@oxygen/shared";
import { buildPrintJob } from "../../course-maps/routes.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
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
    await ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."page_objects" SET "z" = 3 WHERE "id" = $1::uuid`, was.id);
    const now = await ctx.db.pageObject.findFirstOrThrow({ where: { id: was.id } });
    expect(now.z).toBe(3);
    expect(now.updatedAt.getTime()).toBeGreaterThanOrEqual(was.updatedAt.getTime());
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
    // A class's print of its course's map (the class has a map of its own here, so by the course's selection).
    expect((await printed({ courses: String(blue.seq) })).sheets[0].objects.map((o) => o.id)).toEqual(["title", "courses", "everywhere", "own"]);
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
    await ctx.db.eventPermission.deleteMany({ where: { groupId: group.id } });
    await ctx.db.permissionGroup.delete({ where: { id: group.id } });
    await ctx.db.user.delete({ where: { id: viewer.id } });
    expect(await caller.pageObject.list()).toEqual([a]);
    await clear();
  });

  it("on a venue box every write is refused and nothing is written (until the writes are forwarded, K5b)", async () => {
    const a = await caller.pageObject.create({ map: sheet.blue, object: rect("A"), scope: { courses: "all" } });
    const previous = process.env.NODE_ROLE;
    process.env.NODE_ROLE = "venue";
    try {
      const refused = { code: "PRECONDITION_FAILED", message: expect.stringContaining("venue") };
      await expect(caller.pageObject.create({ map: sheet.blue, object: rect("B"), scope: { courses: "all" } })).rejects.toMatchObject(refused);
      await expect(caller.pageObject.update({ id: a.id, z: 3 })).rejects.toMatchObject(refused);
      await expect(caller.pageObject.remove({ id: a.id })).rejects.toMatchObject(refused);
      // Reading is not a write.
      expect(await caller.pageObject.list()).toEqual([a]);
    } finally {
      if (previous === undefined) delete process.env.NODE_ROLE;
      else process.env.NODE_ROLE = previous;
    }
    await clear();
  });
});


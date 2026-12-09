/**
 * The editor's reads take a map's sheet and the shared page objects in one snapshot (slice K row K6a;
 * docs/course-maps.md "Shared page objects"; docs/bugfixes/shared-page-object-half-moved-read.md): a share or an
 * unshare that commits while `courseMap.list` or `courseMap.resolveSheet` reads leaves the object on the page
 * once, never twice and never gone.
 *
 * `ctx.db` of a procedure is the process's one client, so the test cannot hand the routers a hooked client as
 * `page-objects.test.ts` does for the print job; it wraps `loadPageObjects` instead and commits the write around it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type CourseMapObject, defaultMapAppearance } from "@oxygen/shared";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

const hook = vi.hoisted(() => ({ before: null as null | (() => Promise<unknown>), after: null as null | (() => Promise<unknown>) }));

vi.mock("../../page-objects.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../page-objects.js")>();
  const loadPageObjects: typeof real.loadPageObjects = async (db, eventId) => {
    // Taken once: the write's own reads go straight through.
    const { before, after } = hook;
    hook.before = hook.after = null;
    await before?.();
    const out = await real.loadPageObjects(db, eventId);
    await after?.();
    return out;
  };
  return { ...real, loadPageObjects };
});

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let map: number;

/** Off the page, so the Maps list has one issue per time the object is drawn. */
const own = { id: "own", anchor: "page", kind: "rectangle", x: 500, y: 200, width: 40, height: 20, fillMode: "none" } as CourseMapObject;

beforeAll(async () => {
  ctx = await createTestEvent("page_objects_read");
  caller = makeCaller(ctx.event);
  const db = ctx.db;
  const c31 = await db.control.create({ data: { eventId: ctx.eventId, codes: "31", xpos: -80, ypos: 0 } });
  const c32 = await db.control.create({ data: { eventId: ctx.eventId, codes: "32", xpos: -60, ypos: 15 } });
  const template = await db.mapTemplate.create({
    data: {
      eventId: ctx.eventId,
      name: "A4",
      printScale: 10000,
      settings: { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance: defaultMapAppearance },
      objects: [],
    },
  });
  const course = await db.course.create({ data: { eventId: ctx.eventId, name: "Blå", lengthM: 2300, climbM: 45, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } } });
  map = (await db.courseMap.create({ data: { eventId: ctx.eventId, templateId: template.id, name: "Blå", kind: "course", courseId: course.id, objects: [own] as never } })).seq;
}, 120_000);

afterAll(async () => {
  await ctx.cleanup();
  await disconnect();
});

/** How many times the page of the map draws the object, by each read. */
const reads = {
  "courseMap.resolveSheet": async () => (await caller.courseMap.resolveSheet({ seq: map })).page.objects.filter((o) => o.id === "own").length,
  "courseMap.list": async () => (await caller.courseMap.list()).find((m) => m.seq === map)!.validation.issues.filter((i) => i.code === "object_outside_page").length,
};
const share = () => caller.pageObject.share({ map, objectId: "own", scope: { courses: "all" } });
const unshare = async () => {
  const [row] = await caller.pageObject.list();
  return caller.pageObject.unshare({ id: row.id, map });
};
/** A read that reads the sheets and the page objects in the same tick has the sheets by now. */
const afterTheSheets = (write: () => Promise<unknown>) => async () => {
  await new Promise((r) => setTimeout(r, 250));
  await write();
};

describe("a read while a share or an unshare commits has the object once (K6a)", () => {
  // A failed case leaves nothing for the next one.
  afterEach(async () => {
    hook.before = hook.after = null;
    await ctx.db.pageObject.deleteMany({ where: { eventId: ctx.eventId } });
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: map }, data: { objects: [own] as never } });
  });

  for (const [name, read] of Object.entries(reads)) {
    it(`${name}: the write commits before the page objects are read`, async () => {
      expect(await read()).toBe(1);
      hook.before = afterTheSheets(share);
      expect(await read()).toBe(1);
      expect(await caller.pageObject.list()).toHaveLength(1);
      hook.before = afterTheSheets(unshare);
      expect(await read()).toBe(1);
      expect(await caller.pageObject.list()).toHaveLength(0);
      expect(hook.before).toBeNull();
    });

    it(`${name}: the write commits after the page objects are read`, async () => {
      hook.after = share;
      expect(await read()).toBe(1);
      expect(await caller.pageObject.list()).toHaveLength(1);
      hook.after = unshare;
      expect(await read()).toBe(1);
      expect(await caller.pageObject.list()).toHaveLength(0);
      expect(hook.after).toBeNull();
    });
  }
});

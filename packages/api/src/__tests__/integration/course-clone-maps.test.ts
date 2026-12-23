/**
 * `course.clone { maps, objects }` (slice Q, row Q9; docs/course-layout.md §6 "A copy of a course with its maps";
 * docs/course-layer.md §8.2): the printed maps are copied, what several courses share gets the new course.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultMapAppearance, type CourseMapLayout } from "@oxygen/shared";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

let ctx: TestEventContext;
let api: ReturnType<typeof makeCaller>;
let blue: { id: number; uuid: string };
let red: { id: number; uuid: string };
let templateId: string;
let n = 0;

const rect = (id: string) => ({ id, anchor: "page" as const, kind: "rectangle" as const, x: 10, y: 10, width: 20, height: 10, fillMode: "solid" as const, fill: "#ffffff" });
const text = (id: string, t: string) => ({ id, anchor: "page" as const, kind: "text" as const, x: 12, y: 284, text: t, fontSizeMm: 5, color: "#000000" });
const flat = (printScale: number): CourseMapLayout => ({
  paper: "A4", orientation: "portrait", printScale, printMarginMm: 5,
  mapFrame: { x: 5, y: 5, width: 200, height: 287 }, description: { visible: false, x: 150, y: 9, cellSizeMm: 5 },
  objects: [text("a", "first"), text("b", "second")],
});
const settings = {
  printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance: { ...defaultMapAppearance, circleRadiusMm: 3 },
};
const uuidOf = async (seq: number) => (await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } })).id;
const map = (name: string, courseId: string, data: Record<string, unknown> = {}) =>
  ctx.db.courseMap.create({ data: { eventId: ctx.eventId, name, kind: "course", courseId, templateId, ...data } });
const mapsOf = (courseId: string) => ctx.db.courseMap.findMany({ where: { eventId: ctx.eventId, courseId }, orderBy: [{ sortOrder: "asc" }, { seq: "asc" }] });
const shared = (scope: unknown) => ctx.db.pageObject.create({ data: { eventId: ctx.eventId, object: rect("shared"), scope: scope as never, paper: "A4-portrait", version: 1n } });
const line = async (scope: { all: true } | { courses: number[]; classes: number[] }) =>
  api.courseObject.create({ kind: "oob_line", geometry: [{ x: 0, y: 0 }, { x: 5, y: 5 }], props: { symbol: "711" }, scope });
const objectOf = async (id: number) => (await api.courseObject.list()).find((o) => o.id === id)!;
const name = () => `Copy ${++n}`;

beforeAll(async () => {
  ctx = await createTestEvent("course_clone_maps");
  api = makeCaller(ctx.event);
  for (const [codes, x] of [["31", 0], ["32", 20], ["33", 40], ["34", 60]] as const) await api.control.create({ codes, xpos: x, ypos: x / 2 });
  templateId = (await ctx.db.mapTemplate.create({ data: { eventId: ctx.eventId, name: "Main", printScale: 10000, settings, objects: [text("title", "furniture")] } })).id;
  const make = async (title: string) => {
    const { id } = await api.course.create({ name: title, controlIds: [31, 32, 33] });
    return { id, uuid: await uuidOf(id) };
  };
  blue = await make("Blue");
  red = await make("Red");
}, 60_000);

beforeEach(async () => {
  vi.unstubAllEnvs();
  await ctx.db.courseMap.deleteMany({ where: { eventId: ctx.eventId } });
  await ctx.db.pageObject.deleteMany({ where: { eventId: ctx.eventId } });
  await ctx.db.courseObject.deleteMany({ where: { eventId: ctx.eventId } });
});

afterAll(async () => {
  await ctx.cleanup();
  await disconnect();
});

it("without the flags a copy has no map and is on no object, as before", async () => {
  await map("Blue", blue.uuid, { layout: flat(10000) });
  const page = await shared({ courses: [blue.uuid] });
  const o = await line({ courses: [blue.id], classes: [] });
  const made = await api.course.clone({ id: blue.id, name: name() });
  expect(made).toMatchObject({ maps: [], pageObjects: [], objects: [] });
  expect(await mapsOf(await uuidOf(made.id))).toEqual([]);
  expect(await ctx.db.pageObject.findUniqueOrThrow({ where: { id: page.id } })).toEqual(page);
  expect(await objectOf(o.id)).toEqual(o);
});

describe("maps", () => {
  it("copies every part and layout: names, order, centre and anchor; the layout's objects under new ids; the course's own maps are not written", async () => {
    await map("Blue", blue.uuid, { layout: flat(10000), windowCenter: { x: 7, y: 8 } });
    await map("Blue part 2", blue.uuid, { layout: flat(7500), sectionIndex: 1, sortOrder: 1 });
    await map("Blueprint for the wall", blue.uuid, { layout: flat(5000), sortOrder: 2 });
    const before = await mapsOf(blue.uuid);
    const title = name();
    const made = await api.course.clone({ id: blue.id, name: title, maps: true });

    expect(await mapsOf(blue.uuid)).toEqual(before);
    const copies = await mapsOf(await uuidOf(made.id));
    expect(made.maps).toEqual(copies.map((m) => ({ seq: m.seq, version: m.version.toString() })));
    expect(copies.map((m) => m.name)).toEqual([title, `${title} part 2`, "Blueprint for the wall"]);
    for (const [i, copy] of copies.entries()) {
      const { sectionIndex, sortOrder, windowCenter, templateId: anchor } = before[i];
      expect(copy).toMatchObject({ sectionIndex, sortOrder, windowCenter, templateId: anchor, kind: "course", classId: null });
      const [was, now] = [before[i].layout, copy.layout] as unknown as CourseMapLayout[];
      expect({ ...now, objects: now.objects.map((o) => ({ ...o, id: "" })) }).toEqual({ ...was, objects: was.objects.map((o) => ({ ...o, id: "" })) });
      expect(now.objects.map((o) => o.id)).not.toContain("a");
      expect(copy.version).toBeGreaterThan(0n);
    }
    const listed = (await api.courseMap.list()).filter((m) => m.courseId === made.id);
    expect(listed.map((m) => [m.layout?.printScale, m.resolved !== null])).toEqual([[10000, true], [7500, true], [5000, true]]);
  });

  it("an older map is copied as it prints, with a layout of its own, and stays as it is; an old map of one class is left out", async () => {
    const legacy = await map("Blue", blue.uuid, { overrides: { printScale: 7500 }, objects: [text("own", "own")] });
    const cls = await api.class.create({ name: `H21 ${n}`, courseId: blue.id });
    const clsRow = await ctx.db.class.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: cls.id } });
    await map("Blue · H21", blue.uuid, { classId: clsRow.id, sortOrder: 1 });
    const made = await api.course.clone({ id: blue.id, name: name(), maps: true });
    const copies = await mapsOf(await uuidOf(made.id));
    expect(copies).toHaveLength(1);
    const layout = copies[0].layout as unknown as CourseMapLayout;
    expect(layout.printScale).toBe(7500);
    expect(layout.objects.map((o) => (o as { text?: string }).text)).toEqual(["furniture", "own"]);
    expect((await mapsOf(blue.uuid))[0]).toEqual(legacy);
  });

  it("the copy joins the shared page objects that name the course, with a new token; one on every course or on another is not written", async () => {
    await map("Blue", blue.uuid, { layout: flat(10000) });
    const named = await shared({ courses: [red.uuid, blue.uuid], allControls: true });
    const every = await shared({ courses: "all" });
    const other = await shared({ courses: [red.uuid] });
    const made = await api.course.clone({ id: blue.id, name: name(), maps: true });
    expect(made.pageObjects).toEqual([named.seq]);
    const now = await ctx.db.pageObject.findUniqueOrThrow({ where: { id: named.id } });
    expect(now.scope).toEqual({ courses: [red.uuid, blue.uuid, await uuidOf(made.id)], allControls: true });
    expect(now.version).toBeGreaterThan(named.version);
    for (const o of [every, other]) expect(await ctx.db.pageObject.findUniqueOrThrow({ where: { id: o.id } })).toEqual(o);
  });

  it("a map that cannot be read refuses the whole copy", async () => {
    await map("Blue", blue.uuid, { layout: flat(10000) });
    await map("Bare", blue.uuid, { templateId: null, sortOrder: 1 });
    const title = name();
    const refused = { code: "PRECONDITION_FAILED", message: expect.stringContaining('"Bare"') };
    await expect(api.course.clone({ id: blue.id, name: title, maps: true })).rejects.toMatchObject(refused);
    // One with a layout of its own whose template was deleted does not print either.
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, name: "Bare" }, data: { layout: flat(7500) as never } });
    await expect(api.course.clone({ id: blue.id, name: title, maps: true })).rejects.toMatchObject(refused);
    expect(await ctx.db.course.count({ where: { eventId: ctx.eventId, name: title } })).toBe(0);
    expect(await ctx.db.courseMap.count({ where: { eventId: ctx.eventId } })).toBe(2);
  });
});

describe("objects", () => {
  it("the copy joins the objects that name the course, with a new token; one on every course, another or only its class is not written", async () => {
    const cls = await api.class.create({ name: "H21", courseId: blue.id });
    const named = await line({ courses: [red.id, blue.id], classes: [cls.id] });
    const others = [await line({ all: true }), await line({ courses: [red.id], classes: [] }), await line({ courses: [], classes: [cls.id] })];
    const made = await api.course.clone({ id: blue.id, name: name(), objects: true });
    expect(made).toMatchObject({ objects: [named.id], maps: [], pageObjects: [] });
    const now = await objectOf(named.id);
    expect(now.scope).toEqual({ courses: [red.id, blue.id, made.id], classes: [cls.id] });
    expect(BigInt(now.version)).toBeGreaterThan(BigInt(named.version));
    for (const o of others) expect(await objectOf(o.id)).toEqual(o);
  });
});

it("a course with variants takes them along; a variant's copy gets what its course prints with", async () => {
  const { id } = await api.course.create({ name: "Forked", controlIds: [31, 32, 33, 34] });
  const alternatives = [32, 33].map((siteId, i) => ({ label: "AB"[i], items: [{ siteId }] }));
  await api.course.setStructure({
    courseId: id,
    structure: { version: 1, id: "x", orderMode: "ordered", items: [{ siteId: 31 }, { kind: "variation", id: "g", alternatives }, { siteId: 34 }] },
  });
  const root = await uuidOf(id);
  const { seq } = await map("Forked", root, { layout: flat(10000) });
  const page = await shared({ courses: [root] });
  const o = await line({ courses: [id], classes: [] });
  const copy = await api.course.clone({ id, name: name(), maps: true, objects: true });
  expect(copy.maps).toHaveLength(1);
  const variant = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, parentCourseId: root, removed: false }, orderBy: { variantKey: "asc" } });
  const title = name();
  const plain = await api.course.clone({ id: variant.seq, name: title, maps: true, objects: true });
  expect((await mapsOf(await uuidOf(plain.id))).map((m) => m.name)).toEqual([title]);
  // It shows the part of the terrain that the course's map shows for all its alternatives.
  const [was, now] = [await api.courseMap.resolveSheet({ seq }), await api.courseMap.resolveSheet({ seq: plain.maps[0].seq })].map((s) => s.window);
  for (const key of ["minX", "minY", "width", "height"] as const) expect(now[key]).toBeCloseTo(was[key], 6);
  expect((await ctx.db.pageObject.findUniqueOrThrow({ where: { id: page.id } })).scope).toEqual({ courses: [root, await uuidOf(copy.id), await uuidOf(plain.id)] });
  expect((await objectOf(o.id)).scope).toEqual({ courses: [id, copy.id, plain.id], classes: [] });
});

it("on a venue box the copy brings neither: its maps and objects are the cloud's", async () => {
  vi.stubEnv("NODE_ROLE", "venue");
  for (const flag of [{ maps: true }, { objects: true }]) {
    await expect(api.course.clone({ id: blue.id, name: name(), ...flag })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("venue computer") });
  }
});

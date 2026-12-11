/**
 * Saving a map as a club template and loading a template into maps (slice K, K8b; docs/course-layout.md §9
 * "Saving a map as a template", "Loading a template"; research 11-layout-model §2 decisions 4 to 6, §7 Q1, Q2,
 * Q5, Q10, Q20): `layout.saveAsTemplate`, `layout.loadTemplate`. The library is the club's and the test database
 * is shared, so every club row here carries this run's suffix and is removed at the end.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_CAPABILITIES, type CourseMapLayout, type CourseMapObject, type PageObjectScope, type PageTemplate, courseMapLayoutSchema, defaultMapAppearance } from "@oxygen/shared";
import { buildPrintJob } from "../../course-maps/routes.js";
import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../db.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { acquireLease } from "../../sync/lease.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

const suffix = randomBytes(4).toString("hex");
const named = (name: string) => `${name} ${suffix}`;

let ctx: TestEventContext;
let other: TestEventContext;
let box: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let blue: { id: string; seq: number };
let red: { id: string; seq: number };
let sheet: { blue: number; bluePart: number; red: number; green: number; all: number; setter: number; classOwn: number; bare: number };
let logo: number;
let clubLogo: number;
let foreign: number;
let png: Buffer;

const A4 = "A4-portrait";
const settings = {
  printMarginMm: 3,
  mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: false, x: 150, y: 12, cellSizeMm: 5 },
  appearance: defaultMapAppearance,
};
const title = { id: "title", anchor: "page", kind: "text", x: 12, y: 284, text: "{event}", fontSizeMm: 5, color: "#000000" };
const rect = (id: string, x = 30): CourseMapObject => ({ id, anchor: "page", kind: "rectangle", x, y: 200, width: 40, height: 20, fillMode: "none" }) as CourseMapObject;
const image = (id: string, graphicId: number): CourseMapObject => ({ id, anchor: "page", kind: "image", graphicId, x: 10, y: 20, width: 30, height: 10 }) as CourseMapObject;
const text = (id: string, value = "{course}"): CourseMapObject => ({ id, anchor: "page", kind: "text", x: 10, y: 10, text: value, fontSizeMm: 4, color: "#000000" }) as CourseMapObject;
const furniture = (objects: CourseMapObject[] = [text("t1"), text("t2", "{scale}")]): PageTemplate => ({ paper: "A4", orientation: "portrait", objects });
const framed = (): PageTemplate => ({ ...furniture(), description: { x: 140, y: 30, cellSizeMm: 7 }, mapFrame: { x: 5, y: 25, width: 200, height: 267 }, printMarginMm: 5 });

/** A club template written straight to the table, as a reference. */
async function club(name: string, template: PageTemplate) {
  const row = await ctx.db.clubPageTemplate.create({ data: { name: named(name), payload: template as never } });
  return { source: "club" as const, id: row.id };
}
const rowOf = (seq: number) => ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });
const layoutOf = async (seq: number): Promise<CourseMapLayout> => courseMapLayoutSchema.parse((await rowOf(seq)).layout);
const ownIds = async (seq: number) => (await layoutOf(seq)).objects.map((o) => o.id);
const texts = (objects: CourseMapObject[]) => objects.map((o) => (o.kind === "text" ? o.text : o.kind === "image" ? `image ${o.graphicId}` : o.id));
async function shared(object: CourseMapObject, scope: PageObjectScope<string>, over: { paper?: string; z?: number } = {}) {
  return ctx.db.pageObject.create({ data: { eventId: ctx.eventId, object: object as never, scope: scope as never, paper: over.paper ?? A4, z: over.z ?? 0 } });
}
/** What one map's sheet draws, in draw order, as the print job has it. */
async function drawnOn(seq: number) {
  const event = await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
  const job = JSON.parse(JSON.stringify((await buildPrintJob(ctx.db, event, { maps: String(seq) }, { graphicBytes: false })).job)) as { sheets: { objects: CourseMapObject[] }[] };
  return job.sheets[0].objects;
}

/** The maps as they are before every test: legacy rows on the event's templates. */
/** With the A3 template (Grön's) at a print scale no map's own layout may have; the template's columns are read as they are. */
async function withFarScale(run: () => Promise<void>) {
  const a3 = await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, name: "A3" } });
  await ctx.db.mapTemplate.update({ where: { id: a3.id }, data: { printScale: 150_000 } });
  try {
    await run();
  } finally {
    await ctx.db.mapTemplate.update({ where: { id: a3.id }, data: { printScale: a3.printScale } });
  }
}

async function reset() {
  const db = ctx.db;
  await db.pageObject.deleteMany({ where: { eventId: ctx.eventId } });
  await db.courseMap.deleteMany({ where: { eventId: ctx.eventId } });
  const a4 = await db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, name: "A4 with a title" } });
  const a3 = await db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, name: "A3" } });
  const green = await db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, name: "Grön" } });
  const h21 = await db.class.findFirstOrThrow({ where: { eventId: ctx.eventId, name: "H21" } });
  const controls = await db.control.findMany({ where: { eventId: ctx.eventId, status: "ok" }, select: { id: true } });
  const group = { setter: 1, controlIds: controls.map((c) => c.id) };
  const map = (data: Record<string, unknown>) => db.courseMap.create({ data: { eventId: ctx.eventId, templateId: a4.id, ...data } as never });
  const rows = [
    await map({ name: "Blå", kind: "course", courseId: blue.id, objects: [rect("own")], overrides: { printScale: 7500 } }),
    await map({ name: "Blå del 2", kind: "course", courseId: blue.id, sectionIndex: 1 }),
    await map({ name: "Röd", kind: "course", courseId: red.id }),
    await map({ name: "Grön", kind: "course", courseId: green.id, templateId: a3.id }),
    await map({ name: "Alla", kind: "all_controls" }),
    await map({ name: "Utsättare 1", kind: "setter", props: group, overrides: { controlNames: true } }),
    await map({ name: "Blå H21", kind: "course", courseId: blue.id, classId: h21.id }),
    await map({ name: "Utan mall", kind: "course", courseId: red.id, templateId: null, sortOrder: 5 }),
  ];
  sheet = { blue: rows[0].seq, bluePart: rows[1].seq, red: rows[2].seq, green: rows[3].seq, all: rows[4].seq, setter: rows[5].seq, classOwn: rows[6].seq, bare: rows[7].seq };
}

beforeAll(async () => {
  ctx = await createTestEvent("tpl_load_save");
  other = await createTestEvent("tpl_load_save_b");
  box = await createTestEvent("tpl_load_save_box");
  caller = makeCaller(ctx.event);
  const db = ctx.db;
  // The print job reads the event's map.
  await applyEventMap(db, ctx.eventId, "test.ocd", Buffer.concat([readFileSync(resolve(__dirname, "../../../../../e2e/test.ocd")), Buffer.from(`tpl-${suffix}`)]));
  clearEventDocumentCaches();
  png = await sharp({ create: { width: 4, height: 2, channels: 4, background: `#${suffix.slice(0, 6)}` } }).png().toBuffer();
  const graphic = (eventId: bigint | null, name: string, data: Buffer = png) =>
    db.graphic.create({ data: { eventId, name: named(name), mime: "image/png", data, sizeBytes: data.length, widthPx: 4, heightPx: 2 } });
  logo = Number((await graphic(ctx.eventId, "logo")).id);
  const clubPng = await sharp({ create: { width: 2, height: 2, channels: 4, background: `#${suffix.slice(2, 8)}` } }).png().toBuffer();
  clubLogo = Number((await graphic(null, "club logo", clubPng)).id);
  const foreignPng = await sharp({ create: { width: 5, height: 1, channels: 4, background: "#0000ff" } }).png().toBuffer();
  foreign = Number((await graphic(other.eventId, "another event's", foreignPng)).id);
  const mk = (codes: string, xpos: number, ypos: number, extra: Record<string, unknown> = {}) => db.control.create({ data: { eventId: ctx.eventId, codes, xpos, ypos, ...extra } });
  const c31 = await mk("31", -80, 0);
  const c32 = await mk("32", -60, 15);
  await mk("", -95, -10, { status: "start" });
  await mk("", -55, 30, { status: "finish" });
  await db.mapTemplate.create({ data: { eventId: ctx.eventId, name: "A4 with a title", printScale: 10000, settings, objects: [title] } });
  await db.mapTemplate.create({ data: { eventId: ctx.eventId, name: "A3", paper: "A3", orientation: "landscape", printScale: 10000, settings: { ...settings, mapFrame: { x: 8, y: 8, width: 404, height: 281 } }, objects: [] } });
  const course = (name: string) =>
    db.course.create({ data: { eventId: ctx.eventId, name, lengthM: 2300, climbM: 45, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } } });
  blue = await course("Blå");
  red = await course("Röd");
  await course("Grön");
  await caller.class.create({ name: "H21", courseId: blue.seq });
}, 120_000);

beforeEach(reset);

afterAll(async () => {
  await ctx.db.clubPageTemplate.deleteMany({ where: { name: { endsWith: suffix } } });
  await ctx.db.clubMapTemplate.deleteMany({ where: { name: { endsWith: suffix } } });
  // The club graphics this run made: its own, and the copies `saveAsTemplate` made of the event's logo (they keep its name).
  await ctx.db.graphic.deleteMany({ where: { name: { endsWith: suffix } } });
  await ctx.cleanup();
  await other.cleanup();
  await box.cleanup();
  await disconnect();
});

describe("`layout.saveAsTemplate` (K8b)", () => {
  it("stores the map's page: paper, frame, margin, the block's spot, the objects it draws; no scale, no sizes, not whether the block is shown", async () => {
    await shared(text("s", "shared"), { courses: "all" });
    await shared(text("a3", "on A3"), { courses: "all" }, { paper: "A3-landscape" });
    const { template, promoted, skippedImages } = await caller.layout.saveAsTemplate({ map: sheet.blue, name: named("from blue") });
    expect({ promoted, skippedImages }).toEqual({ promoted: 0, skippedImages: 0 });
    expect(template).toMatchObject({ ref: { source: "club" }, name: named("from blue"), paper: A4 });
    expect(template.template).toEqual({
      paper: "A4", orientation: "portrait",
      // The order a legacy row draws them in: its template's objects, the shared one, its own.
      objects: [expect.objectContaining({ id: "title" }), expect.objectContaining({ text: "shared" }), expect.objectContaining({ id: "own" })],
      description: { x: 150, y: 12, cellSizeMm: 5 }, mapFrame: settings.mapFrame, printMarginMm: 3,
    });
    const stored = await ctx.db.clubPageTemplate.findUniqueOrThrow({ where: { id: template.ref.id } });
    expect(stored.payload).toEqual(template.template);
    expect(stored.createdBy).toBeNull();
    // The map is not written: it is still a legacy row with its token.
    expect((await rowOf(sheet.blue)).layout).toBeNull();
    expect((await caller.clubTemplate.list()).some((i) => i.name === named("from blue"))).toBe(true);
    // What is stored is what the map prints, object for object.
    expect(texts(template.template.objects)).toEqual(texts(await drawnOn(sheet.blue)));
  });

  it("copies the event's graphics into the club's, once: the template names the copy; a graphic that is gone is left out and counted", async () => {
    await ctx.db.courseMap.update({ where: { id: (await rowOf(sheet.red)).id }, data: { objects: [image("i1", logo), image("i2", clubLogo), image("i3", 2_000_000_000), image("i4", foreign)] as never } });
    const clubBefore = await ctx.db.graphic.count({ where: { eventId: null } });
    const first = await caller.layout.saveAsTemplate({ map: sheet.red, name: named("with logo") });
    expect({ promoted: first.promoted, skippedImages: first.skippedImages }).toEqual({ promoted: 1, skippedImages: 2 });
    expect(await ctx.db.graphic.count({ where: { eventId: null } })).toBe(clubBefore + 1);
    const images = first.template.template.objects.flatMap((o) => (o.kind === "image" ? [o.graphicId] : []));
    expect(images).toHaveLength(2);
    expect(images[1]).toBe(clubLogo);
    const copy = await ctx.db.graphic.findUniqueOrThrow({ where: { id: BigInt(images[0]) } });
    expect(copy).toMatchObject({ eventId: null, name: named("logo"), mime: "image/png", widthPx: 4, heightPx: 2 });
    expect(Buffer.from(copy.data).equals(png)).toBe(true);
    expect(images[0]).not.toBe(logo);
    // The event's own graphic and the map are untouched; another event's graphic was never read into the club's.
    expect((await ctx.db.graphic.findUniqueOrThrow({ where: { id: BigInt(logo) } })).eventId).toBe(ctx.eventId);
    expect(await ctx.db.graphic.count({ where: { eventId: null, name: named("another event's") } })).toBe(0);
    // Saved again: the club graphic with the same bytes stands for it, no second copy.
    const second = await caller.layout.saveAsTemplate({ map: sheet.red, name: named("with logo again") });
    expect(second.promoted).toBe(0);
    expect(second.template.template.objects.flatMap((o) => (o.kind === "image" ? [o.graphicId] : []))).toEqual(images);
    expect(await ctx.db.graphic.count({ where: { eventId: null } })).toBe(clubBefore + 1);
    // The library takes it as its own: every image is a club graphic.
    await expect(caller.clubTemplate.duplicate({ from: first.template.ref, name: named("copy of with logo") })).resolves.toMatchObject({ skippedImages: 0 });
  });

  it("a name already taken is a conflict and leaves no copied graphic behind; `replace` stores over a template; refusals", async () => {
    const fresh = await sharp({ create: { width: 3, height: 3, channels: 4, background: "#123456" } }).png().toBuffer();
    const own = await ctx.db.graphic.create({ data: { eventId: ctx.eventId, name: named("only here"), mime: "image/png", data: fresh, sizeBytes: fresh.length, widthPx: 3, heightPx: 3 } });
    await ctx.db.courseMap.update({ where: { id: (await rowOf(sheet.red)).id }, data: { objects: [image("i", Number(own.id))] as never } });
    const { template } = await caller.layout.saveAsTemplate({ map: sheet.blue, name: named("taken") });
    await expect(caller.layout.saveAsTemplate({ map: sheet.red, name: named("taken") })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await ctx.db.graphic.count({ where: { eventId: null, name: named("only here") } })).toBe(0);

    const replaced = await caller.layout.saveAsTemplate({ map: sheet.red, name: named("taken, renamed"), replace: template.ref.id });
    expect(replaced.template.ref).toEqual(template.ref);
    expect(replaced.template.name).toBe(named("taken, renamed"));
    expect(replaced.template.template.objects.some((o) => o.kind === "image")).toBe(true);
    expect(await ctx.db.clubPageTemplate.count({ where: { name: named("taken") } })).toBe(0);

    // `replace` under a name another template holds is the same conflict, and changes neither.
    const second = await caller.layout.saveAsTemplate({ map: sheet.blue, name: named("second") });
    await expect(caller.layout.saveAsTemplate({ map: sheet.red, name: named("taken, renamed"), replace: second.template.ref.id })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await ctx.db.clubPageTemplate.findUniqueOrThrow({ where: { id: second.template.ref.id } })).payload).toEqual(second.template.template);
    await expect(caller.layout.saveAsTemplate({ map: sheet.red, name: named("x"), replace: "018f0000-0000-7000-8000-000000000000" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A map whose stored layout does not parse is refused by name, not answered as a server error.
    await ctx.db.courseMap.update({ where: { id: (await rowOf(sheet.bluePart)).id }, data: { overrides: { printScale: "big" } } });
    await expect(caller.layout.saveAsTemplate({ map: sheet.bluePart, name: named("x") })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("Blå del 2") });
    await expect(caller.layout.saveAsTemplate({ map: 99_999, name: named("x") })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // So is a map whose template gives a layout no map may store (a scale above 1:100 000): it cannot be read as a map's own (§6).
    await withFarScale(async () => {
      await expect(caller.layout.saveAsTemplate({ map: sheet.green, name: named("far") })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("Grön") });
    });
    expect(await ctx.db.clubPageTemplate.count({ where: { name: named("far") } })).toBe(0);
    await expect(caller.layout.saveAsTemplate({ map: sheet.bare, name: named("x") })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(caller.layout.saveAsTemplate({ map: sheet.blue, name: "   " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // A reader of the courses may not save.
    const viewer = await ctx.db.user.create({ data: { email: `viewer-${suffix}@tpl.example`, displayName: "Viewer", isAdmin: false, active: true } });
    const asViewer = makeCaller(ctx.event, { authEnabled: true, authMode: "proxy", user: viewer, identityEmail: viewer.email });
    await expect(asViewer.layout.saveAsTemplate({ map: sheet.blue, name: named("x") })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(asViewer.layout.loadTemplate({ template: { source: "builtin", id: "a4-portrait" }, target: { map: sheet.blue }, mode: "add" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await ctx.db.user.delete({ where: { id: viewer.id } });
  });

  it("a flat map saves its own layout; a setter map and the all-controls map save theirs", async () => {
    await caller.layout.loadTemplate({ template: { source: "builtin", id: "a4-portrait" }, target: { map: sheet.blue }, mode: "replace" });
    const flat = await caller.layout.saveAsTemplate({ map: sheet.blue, name: named("from a flat map") });
    expect(texts(flat.template.template.objects)).toEqual(["{event}", "{course}", "{scale}"]);
    expect(flat.template.template.printMarginMm).toBe(5);
    await expect(caller.layout.saveAsTemplate({ map: sheet.all, name: named("from all controls") })).resolves.toMatchObject({ template: { paper: A4 } });
    await expect(caller.layout.saveAsTemplate({ map: sheet.setter, name: named("from a setter map") })).resolves.toMatchObject({ template: { paper: A4 } });
    // An old class row can be saved too (it is only read); the shared objects are not its to draw.
    await shared(text("s", "shared"), { courses: "all" });
    const old = await caller.layout.saveAsTemplate({ map: sheet.classOwn, name: named("from an old class row") });
    expect(texts(old.template.template.objects)).toEqual(["{event}"]);
  });

  it("`own` (K10b): the map's own objects only, shared ones left out, on an older map and on one with its own layout, with and without `replace`; images as before; without `own` the save is as it was", async () => {
    await shared(text("s", "shared"), { courses: "all" });
    await shared(image("si", logo), { courses: "all" });
    // An older map: its template's objects, then its own (what Layout mode shows as the map's own).
    const older = await caller.layout.saveAsTemplate({ map: sheet.blue, name: named("own of an older map"), own: true });
    expect(texts(older.template.template.objects)).toEqual(["{event}", "own"]);
    expect(older).toMatchObject({ promoted: 0, skippedImages: 0 });
    expect(older.template.template).toMatchObject({ paper: "A4", orientation: "portrait", description: { x: 150, y: 12, cellSizeMm: 5 }, mapFrame: settings.mapFrame, printMarginMm: 3 });
    expect((await rowOf(sheet.blue)).layout).toBeNull();
    // Without `own`: the shared objects with them, as K8b stores a map.
    const whole = await caller.layout.saveAsTemplate({ map: sheet.blue, name: named("whole of an older map") });
    expect(whole.template.template.objects).toHaveLength(4);
    expect(texts(whole.template.template.objects)).toEqual(expect.arrayContaining(["{event}", "shared", "own"]));
    // A map with its own layout, stored over the first: its own objects alone, an event graphic among them copied.
    await caller.layout.loadTemplate({ template: { source: "builtin", id: "a4-portrait" }, target: { map: sheet.blue }, mode: "replace" });
    const flatRow = await rowOf(sheet.blue);
    const layout = courseMapLayoutSchema.parse(flatRow.layout);
    await caller.courseMap.saveLayout({ id: sheet.blue, layout: { ...layout, objects: [...layout.objects, image("mine", logo)] }, windowCenter: null });
    const before = await rowOf(sheet.blue);
    const back = await caller.layout.saveAsTemplate({ map: sheet.blue, name: named("own of an older map"), replace: older.template.ref.id, own: true });
    expect(back.template.ref.id).toBe(older.template.ref.id);
    expect(back.skippedImages).toBe(0);
    const stored = back.template.template.objects;
    expect(stored.map((o) => (o.kind === "text" ? o.text : o.kind))).toEqual(["{event}", "{course}", "{scale}", "image"]);
    const copy = stored.flatMap((o) => (o.kind === "image" ? [o.graphicId] : []))[0];
    expect((await ctx.db.graphic.findUniqueOrThrow({ where: { id: BigInt(copy) } })).eventId).toBeNull();
    // The map is not written by a save.
    expect((await rowOf(sheet.blue)).version).toBe(before.version);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(2);
  });

  it("through a venue box (a forwarded call on an event checked out to it): a new template is saved, an existing one is not replaced", async () => {
    await acquireLease(box.db, box.eventId, `box-${suffix}`);
    const template = await box.db.mapTemplate.create({ data: { eventId: box.eventId, name: "A4", printScale: 10000, settings, objects: [title] } });
    const map = await box.db.courseMap.create({ data: { eventId: box.eventId, templateId: template.id, name: "Alla", kind: "all_controls" } });
    const forwarded = makeCaller(box.event, { user: null, identityEmail: null, authEnabled: true, authMode: "proxy", nodeForward: { nodeId: `box-${suffix}` }, forwardedCaps: new Set(ALL_CAPABILITIES) });
    const saved = await forwarded.layout.saveAsTemplate({ map: map.seq, name: named("from a box") });
    expect(saved.template.name).toBe(named("from a box"));
    await expect(forwarded.layout.saveAsTemplate({ map: map.seq, name: named("from a box 2"), replace: saved.template.ref.id })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("on the cloud") });
    await expect(forwarded.layout.saveAsTemplate({ map: map.seq, name: named("from a box 2"), replace: saved.template.ref.id, own: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(forwarded.layout.loadTemplate({ template: saved.template.ref, target: { map: map.seq }, mode: "add" })).resolves.toMatchObject({ maps: [{ id: map.seq }] });
  });
});

describe("`layout.loadTemplate` onto one map (K8b)", () => {
  it("add: the template's objects under the map's own, each with a new id; the row has its own layout after and prints them; scale, block and legacy columns as they were", async () => {
    const before = await rowOf(sheet.blue);
    const res = await caller.layout.loadTemplate({ template: await club("furniture", furniture()), target: { map: sheet.blue }, mode: "add" });
    expect(res).toMatchObject({ shared: [], removedShared: [], sharedKept: 0, skippedImages: 0 });
    // The named map and the same layout of its course's other part (Q10); not the class's old row.
    expect(res.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.bluePart].sort());
    const after = await rowOf(sheet.blue);
    expect(after.version).not.toBe(before.version);
    expect(res.maps.find((m) => m.id === sheet.blue)!.version).toBe(after.version.toString());
    const layout = await layoutOf(sheet.blue);
    expect(texts(layout.objects)).toEqual(["{course}", "{scale}", "{event}", "own"]);
    expect(new Set(layout.objects.map((o) => o.id)).size).toBe(4);
    expect(layout.objects.slice(0, 2).map((o) => o.id)).not.toEqual(["t1", "t2"]);
    expect(layout).toMatchObject({ paper: "A4", orientation: "portrait", printScale: 7500, printMarginMm: 3, mapFrame: settings.mapFrame, description: settings.description });
    expect(layout).not.toHaveProperty("appearance");
    expect({ overrides: after.overrides, objects: after.objects, templateId: after.templateId, windowCenter: after.windowCenter }).toEqual({ overrides: before.overrides, objects: before.objects, templateId: before.templateId, windowCenter: before.windowCenter });
    // The print job carries them in that order (placeholders are filled when the page is drawn).
    expect(texts(await drawnOn(sheet.blue))).toEqual(["{course}", "{scale}", "{event}", "own"]);
    expect(texts((await layoutOf(sheet.bluePart)).objects)).toEqual(["{course}", "{scale}", "{event}"]);
    expect((await rowOf(sheet.classOwn)).layout).toBeNull();
    expect((await rowOf(sheet.red)).layout).toBeNull();
    // Loaded again, it is there twice: nothing remembers where an object came from (Q5).
    await caller.layout.loadTemplate({ template: await club("furniture 2", furniture()), target: { map: sheet.blue }, mode: "add" });
    expect(await ownIds(sheet.blue)).toHaveLength(6);
  });

  it("replace: the template's objects alone; the shared objects stay and are counted", async () => {
    await shared(text("s", "shared"), { courses: "all" });
    await shared(text("s2", "red only"), { courses: [red.id] });
    const res = await caller.layout.loadTemplate({ template: await club("replacing", furniture()), target: { map: sheet.blue }, mode: "replace" });
    expect(res).toMatchObject({ sharedKept: 1, removedShared: [], shared: [] });
    expect(texts((await layoutOf(sheet.blue)).objects)).toEqual(["{course}", "{scale}"]);
    expect(texts(await drawnOn(sheet.blue))).toEqual(["shared", "{course}", "{scale}"]);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(2);
  });

  it("a template's frame, margin and spot become the map's; a hidden block stays hidden (Q20)", async () => {
    await caller.layout.loadTemplate({ template: await club("framed", framed()), target: { map: sheet.red }, mode: "add" });
    expect(await layoutOf(sheet.red)).toMatchObject({ printMarginMm: 5, mapFrame: { x: 5, y: 25, width: 200, height: 267 }, description: { visible: false, x: 140, y: 30, cellSizeMm: 7 }, printScale: 10000 });
  });

  it("a template for another paper is refused until the change of paper is confirmed (Q2); then the map is on that paper and its old shared objects are not drawn", async () => {
    await shared(text("s", "shared on A4"), { courses: "all" });
    const a3 = await club("a3", { ...furniture(), paper: "A3", orientation: "landscape" });
    const before = await rowOf(sheet.red);
    await expect(caller.layout.loadTemplate({ template: a3, target: { map: sheet.red }, mode: "add" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("A3-landscape") });
    expect(await rowOf(sheet.red)).toEqual(before);
    const res = await caller.layout.loadTemplate({ template: a3, target: { map: sheet.red }, mode: "add", changePaper: true });
    expect(res).toMatchObject({ maps: [{ id: sheet.red }], sharedKept: 0 });
    // Another map of the same part (a second layout, here one without a layout) is not the load's: neither written nor named.
    expect(res.skipped).toEqual([]);
    expect(await layoutOf(sheet.red)).toMatchObject({ paper: "A3", orientation: "landscape", mapFrame: { x: 3, y: 3, width: 414, height: 291 }, description: { visible: false, x: 420 - 3 - 48, y: 7, cellSizeMm: 5 } });
    expect(texts(await drawnOn(sheet.red))).toEqual(["{course}", "{scale}", "{event}"]);
  });

  it("the parts of a course are loaded together (Q10), a second layout of a part is not; a part on another paper needs the confirm too", async () => {
    const a4 = await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, name: "A4 with a title" } });
    const a3 = await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, name: "A3" } });
    const second = await ctx.db.courseMap.create({ data: { eventId: ctx.eventId, templateId: a4.id, name: "Blå, andra", kind: "course", courseId: blue.id, sortOrder: 3, objects: [rect("second")] as never } });
    const secondPart = await ctx.db.courseMap.create({ data: { eventId: ctx.eventId, templateId: a4.id, name: "Blå del 2, andra", kind: "course", courseId: blue.id, sectionIndex: 1, sortOrder: 3 } });
    const template = await club("parts", furniture());
    // The first layout of part 1 takes the first layout of part 2 with it, and leaves both second layouts alone.
    const first = await caller.layout.loadTemplate({ template, target: { map: sheet.blue }, mode: "replace" });
    expect(first.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.bluePart].sort());
    expect(first.skipped).toEqual([]);
    expect((await rowOf(second.seq)).layout).toBeNull();
    expect((await rowOf(secondPart.seq)).layout).toBeNull();
    // Named by its second layout, a part takes the other part's second layout.
    const seconds = await caller.layout.loadTemplate({ template, target: { map: secondPart.seq }, mode: "add" });
    expect(seconds.maps.map((m) => m.id).sort()).toEqual([second.seq, secondPart.seq].sort());
    expect(texts((await layoutOf(second.seq)).objects)).toEqual(["{course}", "{scale}", "{event}", "second"]);
    expect(await ownIds(sheet.blue)).toHaveLength(2);
    // A part on another paper than the template's: refused naming it, and with the confirm it changes paper with the rest.
    await ctx.db.courseMap.update({ where: { id: (await rowOf(sheet.bluePart)).id }, data: { layout: Prisma.DbNull, templateId: a3.id } });
    const before = await rowOf(sheet.blue);
    await expect(caller.layout.loadTemplate({ template, target: { map: sheet.blue }, mode: "add" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining('"Blå del 2" is on A3-landscape') });
    expect(await rowOf(sheet.blue)).toEqual(before);
    const both = await caller.layout.loadTemplate({ template, target: { map: sheet.blue }, mode: "add", changePaper: true });
    expect(both.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.bluePart].sort());
    expect(await layoutOf(sheet.bluePart)).toMatchObject({ paper: "A4", orientation: "portrait" });
    // A part without a layout to load into is named and the rest is loaded.
    await ctx.db.courseMap.update({ where: { id: (await rowOf(sheet.bluePart)).id }, data: { layout: Prisma.DbNull, templateId: null } });
    const bare = await caller.layout.loadTemplate({ template, target: { map: sheet.blue }, mode: "add" });
    expect(bare.maps.map((m) => m.id)).toEqual([sheet.blue]);
    expect(bare.skipped).toEqual([{ id: sheet.bluePart, name: "Blå del 2", paper: null, reason: "noLayout" }]);
    expect((await rowOf(sheet.bluePart)).layout).toBeNull();
    // So is a part whose stored layout does not parse.
    await ctx.db.courseMap.update({ where: { id: (await rowOf(sheet.bluePart)).id }, data: { templateId: a4.id, overrides: { printScale: "big" } } });
    const partly = await caller.layout.loadTemplate({ template, target: { map: sheet.blue }, mode: "add" });
    expect(partly.maps.map((m) => m.id)).toEqual([sheet.blue]);
    expect(partly.skipped).toEqual([{ id: sheet.bluePart, name: "Blå del 2", paper: null, reason: "unreadable" }]);
    expect((await rowOf(sheet.bluePart)).layout).toBeNull();
  });

  it("a built-in and an old club template load; All controls and a setter map take one, Show names kept", async () => {
    await caller.layout.loadTemplate({ template: { source: "builtin", id: "a4-portrait" }, target: { map: sheet.all }, mode: "replace" });
    expect(texts((await layoutOf(sheet.all)).objects)).toEqual(["{event}", "{course}", "{scale}"]);
    const old = await ctx.db.clubMapTemplate.create({
      data: { name: named("old"), payload: { paper: "A4", paperWidthMm: null, paperHeightMm: null, orientation: "portrait", printScale: 4000, settings: { ...settings, description: { visible: true, x: 100, y: 40, cellSizeMm: 8 } }, objects: [text("o", "old")] } },
    });
    const res = await caller.layout.loadTemplate({ template: { source: "legacy", id: String(old.id) }, target: { map: sheet.setter }, mode: "add" });
    expect(res.maps).toHaveLength(1);
    const setter = await rowOf(sheet.setter);
    expect(courseMapLayoutSchema.parse(setter.layout)).toMatchObject({ printScale: 10000, description: { visible: false, x: 100, y: 40, cellSizeMm: 8 } });
    expect(setter.props).toMatchObject({ setter: 1, controlNames: true });
  });

  it("images: a club graphic and the event's own are kept; another event's and one that is gone are left out and counted", async () => {
    const old = await ctx.db.clubMapTemplate.create({
      data: { name: named("old images"), payload: { paper: "A4", paperWidthMm: null, paperHeightMm: null, orientation: "portrait", printScale: 4000, settings, objects: [image("a", clubLogo), image("b", logo), image("c", foreign), image("d", 2_000_000_000)] } },
    });
    const res = await caller.layout.loadTemplate({ template: { source: "legacy", id: String(old.id) }, target: { map: sheet.red }, mode: "replace" });
    expect(res.skippedImages).toBe(2);
    expect(texts((await layoutOf(sheet.red)).objects)).toEqual([`image ${clubLogo}`, `image ${logo}`]);
  });

  it("refusals write nothing: a stale token, an old class row, a map without a layout or with one that does not parse, an unknown template or map", async () => {
    const template = await club("refused", furniture());
    const before = await rowOf(sheet.blue);
    const stale = await caller.layout.loadTemplate({ template, target: { map: sheet.blue, mapBaseVersion: "1" }, mode: "add" }).catch((e: unknown) => e as { code: string; cause: { data: unknown } });
    expect(stale).toMatchObject({ code: "CONFLICT", cause: { data: { kind: "sheet", id: sheet.blue, version: before.version.toString() } } });
    await expect(caller.layout.loadTemplate({ template, target: { map: sheet.classOwn }, mode: "add" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("old class layout") });
    await expect(caller.layout.loadTemplate({ template, target: { map: sheet.bare }, mode: "add" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    // The named map's stored layout does not parse: refused by name, and its readable part is not written either.
    const part = await rowOf(sheet.bluePart);
    await ctx.db.courseMap.update({ where: { id: part.id }, data: { overrides: { printScale: "big" } } });
    await expect(caller.layout.loadTemplate({ template, target: { map: sheet.bluePart }, mode: "add" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("Blå del 2") });
    await ctx.db.courseMap.update({ where: { id: part.id }, data: { overrides: part.overrides as Prisma.InputJsonValue } });
    // A map whose template gives a layout no map may store is refused the same way, not failed at the write.
    await withFarScale(async () => {
      await expect(caller.layout.loadTemplate({ template, target: { map: sheet.green }, mode: "add", changePaper: true })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("Grön") });
    });
    expect(await rowOf(sheet.green)).toMatchObject({ layout: null });
    await expect(caller.layout.loadTemplate({ template: { source: "club", id: "018f0000-0000-7000-8000-000000000000" }, target: { map: sheet.blue }, mode: "add" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.layout.loadTemplate({ template, target: { map: 99_999 }, mode: "add" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await rowOf(sheet.blue)).toEqual(before);
    expect(await rowOf(sheet.bluePart)).toMatchObject({ layout: null });
    // The right token loads.
    await expect(caller.layout.loadTemplate({ template, target: { map: sheet.blue, mapBaseVersion: before.version.toString() }, mode: "add" })).resolves.toMatchObject({ maps: expect.any(Array) });
  });

  it("two loads onto the parts of one course at once both succeed (the rows are locked in one order)", async () => {
    const template = await club("at once", furniture());
    const results = await Promise.allSettled([
      caller.layout.loadTemplate({ template, target: { map: sheet.blue }, mode: "add" }),
      caller.layout.loadTemplate({ template, target: { map: sheet.bluePart }, mode: "add" }),
      caller.layout.loadTemplate({ template, target: { map: sheet.blue }, mode: "add" }),
      caller.layout.loadTemplate({ template, target: { map: sheet.bluePart }, mode: "add" }),
    ]);
    expect(results.map((r) => r.status)).toEqual(Array(4).fill("fulfilled"));
    expect(await ownIds(sheet.bluePart)).toHaveLength(4 * 2 + 1);
  });
});

describe("`layout.loadTemplate` onto all courses (K8b)", () => {
  it("add: one shared set drawn on every course, on top of the event's shared objects; each course map on that paper gets the frame and keeps its own objects; other maps are left alone", async () => {
    const earlier = await shared(text("s", "earlier"), { courses: "all" }, { z: 7 });
    const res = await caller.layout.loadTemplate({ template: await club("for all", framed()), target: { courses: "all" }, mode: "add" });
    expect(res.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.bluePart, sheet.red].sort());
    expect(res.skipped).toEqual(expect.arrayContaining([
      { id: sheet.green, name: "Grön", paper: "A3-landscape", reason: "paper" },
      { id: sheet.bare, name: "Utan mall", paper: null, reason: "noLayout" },
    ]));
    expect(res.skipped).toHaveLength(2);
    expect(res).toMatchObject({ removedShared: [], sharedKept: 1, skippedImages: 0 });
    // One set, not a copy per course (decision 6): two rows, every course, the template's paper, above what was there.
    expect(res.shared).toHaveLength(2);
    expect(res.shared.map((o) => ({ scope: o.scope, paper: o.paper, z: o.z }))).toEqual([{ scope: { courses: "all" }, paper: A4, z: 8 }, { scope: { courses: "all" }, paper: A4, z: 9 }]);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(3);
    expect(res.shared.map((o) => o.object.id)).not.toEqual(["t1", "t2"]);
    // The maps: flat, their own objects kept, none of the template's among them, the frame and the spot the template's.
    expect(texts((await layoutOf(sheet.blue)).objects)).toEqual(["{event}", "own"]);
    expect(await layoutOf(sheet.red)).toMatchObject({ printMarginMm: 5, mapFrame: { x: 5, y: 25, width: 200, height: 267 }, description: { visible: false, x: 140, y: 30, cellSizeMm: 7 } });
    expect(texts(await drawnOn(sheet.red))).toEqual(["earlier", "{course}", "{scale}", "{event}"]);
    expect(texts(await drawnOn(sheet.blue))).toEqual(["earlier", "{course}", "{scale}", "{event}", "own"]);
    // Not courses: All controls, the setter map, the class's old row, the map on A3.
    for (const seq of [sheet.all, sheet.setter, sheet.classOwn, sheet.green, sheet.bare]) expect((await rowOf(seq)).layout, String(seq)).toBeNull();
    expect((await ctx.db.pageObject.findUniqueOrThrow({ where: { id: earlier.id } })).version).toBe(earlier.version);
  });

  it("replace: the maps' own objects go, and the shared objects on that paper leave the courses: deleted, or kept for All controls and the setter maps", async () => {
    const onCourses = await shared(text("a", "every course"), { courses: "all" });
    const redOnly = await shared(text("b", "red only"), { courses: [red.id] });
    const alsoAll = await shared(text("c", "courses and all controls"), { courses: "all", allControls: true });
    const setterOnly = await shared(text("d", "setter maps"), { courses: [], setter: true });
    const onA3 = await shared(text("e", "on A3"), { courses: "all" }, { paper: "A3-landscape" });
    const res = await caller.layout.loadTemplate({ template: await club("replace all", furniture()), target: { courses: "all" }, mode: "replace" });
    expect(res.removedShared.sort()).toEqual([onCourses.seq, redOnly.seq, alsoAll.seq].sort());
    expect(res.sharedKept).toBe(0);
    expect(await ctx.db.pageObject.count({ where: { id: { in: [onCourses.id, redOnly.id] } } })).toBe(0);
    const kept = await ctx.db.pageObject.findUniqueOrThrow({ where: { id: alsoAll.id } });
    expect(kept.scope).toEqual({ courses: [], allControls: true });
    expect(kept.version).not.toBe(alsoAll.version);
    expect((await ctx.db.pageObject.findUniqueOrThrow({ where: { id: setterOnly.id } })).version).toBe(setterOnly.version);
    expect((await ctx.db.pageObject.findUniqueOrThrow({ where: { id: onA3.id } })).version).toBe(onA3.version);
    expect(texts((await layoutOf(sheet.blue)).objects)).toEqual([]);
    expect(texts(await drawnOn(sheet.blue))).toEqual(["{course}", "{scale}"]);
    // All controls is still a legacy row: its template's title, then the shared object it keeps.
    expect(texts(await drawnOn(sheet.all))).toEqual(["{event}", "courses and all controls"]);
    // The map on A3 still draws its shared object and its own page.
    expect(texts(await drawnOn(sheet.green))).toEqual(["on A3"]);
  });

  it("a load that changes nothing prints the sheet it printed; loaded again onto maps that have their own layout it adds a second set; an unreadable map is named", async () => {
    await shared(text("a3", "on A3"), { courses: "all" }, { paper: "A3-landscape" });
    const event = await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
    const sheetOf = async (seq: number) => JSON.stringify((await buildPrintJob(ctx.db, event, { maps: String(seq) }, { graphicBytes: false })).job.sheets[0]);
    // Grön's template has no objects, and this template brings none and no frame: only the row's form changes.
    const before = await sheetOf(sheet.green);
    const empty = await club("empty a3", { paper: "A3", orientation: "landscape", objects: [] });
    const res = await caller.layout.loadTemplate({ template: empty, target: { courses: "all" }, mode: "add" });
    expect(res.maps.map((m) => m.id)).toEqual([sheet.green]);
    expect(res).toMatchObject({ shared: [], sharedKept: 1 });
    expect((await rowOf(sheet.green)).layout).not.toBeNull();
    expect(await sheetOf(sheet.green)).toBe(before);

    const set = await club("a set", furniture());
    await ctx.db.courseMap.update({ where: { id: (await rowOf(sheet.bluePart)).id }, data: { overrides: { printScale: "big" } } });
    const first = await caller.layout.loadTemplate({ template: set, target: { courses: "all" }, mode: "add" });
    expect(first.skipped).toContainEqual({ id: sheet.bluePart, name: "Blå del 2", paper: null, reason: "unreadable" });
    const again = await caller.layout.loadTemplate({ template: set, target: { courses: "all" }, mode: "add" });
    expect(again.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.red].sort());
    expect(again).toMatchObject({ sharedKept: 2 });
    expect(texts(await drawnOn(sheet.red))).toEqual(["{course}", "{scale}", "{course}", "{scale}", "{event}"]);
  });

  it("with no course map on the template's paper nothing is made or removed", async () => {
    const kept = await shared(text("a", "every course"), { courses: "all" });
    const res = await caller.layout.loadTemplate({ template: await club("a5", { ...furniture(), paper: "A5" }), target: { courses: "all" }, mode: "replace" });
    expect(res).toMatchObject({ maps: [], shared: [], removedShared: [], sharedKept: 0 });
    expect(res.skipped).toHaveLength(5);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(1);
    expect((await ctx.db.pageObject.findUniqueOrThrow({ where: { id: kept.id } })).version).toBe(kept.version);
    expect((await rowOf(sheet.blue)).layout).toBeNull();
  });

  it("a removed course's map is not a target", async () => {
    await ctx.db.course.update({ where: { id: red.id }, data: { removed: true } });
    try {
      const res = await caller.layout.loadTemplate({ template: await club("without red", furniture()), target: { courses: "all" }, mode: "add" });
      expect(res.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.bluePart].sort());
      expect((await rowOf(sheet.red)).layout).toBeNull();
    } finally {
      await ctx.db.course.update({ where: { id: red.id }, data: { removed: false } });
    }
  });
});

describe("`layout.loadTemplate` onto ticked courses (K15b)", () => {
  let green: { id: string; seq: number };
  beforeEach(async () => {
    green = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, name: "Grön" } });
  });
  const stored = async (id: string) => ctx.db.pageObject.findUnique({ where: { id } });
  /** Every sheet and every shared object of the event, as stored: what a refusal must leave as it was. */
  const everything = async () =>
    JSON.stringify(
      { maps: await ctx.db.courseMap.findMany({ where: { eventId: ctx.eventId }, orderBy: { seq: "asc" } }), objects: await ctx.db.pageObject.findMany({ where: { eventId: ctx.eventId }, orderBy: { seq: "asc" } }) },
      (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
    );

  it("add: the ticked course's maps on that paper, every part, get the frame; one shared set for the ticked courses alone; nothing else is written", async () => {
    const earlier = await shared(text("s", "earlier"), { courses: "all" }, { z: 7 });
    const before = { all: await rowOf(sheet.all), setter: await rowOf(sheet.setter), classOwn: await rowOf(sheet.classOwn), red: await rowOf(sheet.red), bare: await rowOf(sheet.bare), blue: await rowOf(sheet.blue) };
    const res = await caller.layout.loadTemplate({ template: await club("for blue", framed()), target: { courses: [blue.seq] }, mode: "add" });
    expect(res.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.bluePart].sort());
    expect(res).toMatchObject({ skipped: [], removedShared: [], narrowedShared: [], sharedKept: 1, skippedImages: 0 });
    // One set for the ticked course, on the template's paper, above what was there.
    expect(res.shared.map((o) => ({ scope: o.scope, paper: o.paper, z: o.z }))).toEqual([{ scope: { courses: [blue.seq] }, paper: A4, z: 8 }, { scope: { courses: [blue.seq] }, paper: A4, z: 9 }]);
    const made = await ctx.db.pageObject.findMany({ where: { eventId: ctx.eventId, seq: { in: res.shared.map((o) => o.id) } } });
    expect(made.map((o) => o.scope)).toEqual([{ courses: [blue.id] }, { courses: [blue.id] }]);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(3);
    expect((await stored(earlier.id))!.version).toBe(earlier.version);
    // The written maps: flat, their own objects kept, the frame and the spot the template's; the scale and the legacy columns as they were.
    expect(texts((await layoutOf(sheet.blue)).objects)).toEqual(["{event}", "own"]);
    expect(await layoutOf(sheet.bluePart)).toMatchObject({ printMarginMm: 5, mapFrame: { x: 5, y: 25, width: 200, height: 267 }, description: { visible: false, x: 140, y: 30, cellSizeMm: 7 } });
    expect(await layoutOf(sheet.blue)).toMatchObject({ printScale: 7500 });
    expect(await rowOf(sheet.blue)).toMatchObject({ templateId: before.blue.templateId, overrides: before.blue.overrides, objects: before.blue.objects, props: before.blue.props });
    expect(texts(await drawnOn(sheet.blue))).toEqual(["earlier", "{course}", "{scale}", "{event}", "own"]);
    // The course that was not ticked draws what it drew; its maps, the class's old row, All controls and the setter map are as stored.
    expect(texts(await drawnOn(sheet.red))).toEqual(["{event}", "earlier"]);
    for (const key of ["all", "setter", "classOwn", "red", "bare"] as const) expect(await rowOf(sheet[key]), key).toEqual(before[key]);
  });

  it("replace: the written maps' own objects go, and each shared object on that paper leaves the ticked courses: narrowed, deleted, or kept for other maps; the other courses print what they printed", async () => {
    const forAll = await shared(text("a", "every course"), { courses: "all" });
    const allAndControls = await shared(text("b", "courses and all controls"), { courses: "all", allControls: true });
    const blueOnly = await shared(text("c", "blue only"), { courses: [blue.id] });
    const redAndBlue = await shared(text("d", "red and blue"), { courses: [red.id, blue.id] });
    const redOnly = await shared(text("e", "red only"), { courses: [red.id] });
    const redAndSetter = await shared(text("f", "red and setter maps"), { courses: [red.id], setter: true });
    const setterOnly = await shared(text("g", "setter maps"), { courses: [], setter: true });
    const onA3 = await shared(text("h", "on A3"), { courses: "all" }, { paper: "A3-landscape" });
    const blueBefore = await rowOf(sheet.blue);
    const res = await caller.layout.loadTemplate({ template: await club("replace red", furniture()), target: { courses: [red.seq] }, mode: "replace" });
    // Röd's map without a template has no layout to load into: named, never written.
    expect(res.maps.map((m) => m.id)).toEqual([sheet.red]);
    expect(res.skipped).toEqual([{ id: sheet.bare, name: "Utan mall", paper: null, reason: "noLayout" }]);
    expect([...res.narrowedShared].sort()).toEqual([forAll.seq, allAndControls.seq, redAndBlue.seq].sort());
    expect([...res.removedShared].sort()).toEqual([redOnly.seq, redAndSetter.seq].sort());
    expect(res.sharedKept).toBe(0);
    expect(res.shared.map((o) => o.scope)).toEqual([{ courses: [red.seq] }, { courses: [red.seq] }]);
    // For all courses: now a list of the courses that were not ticked, in seq order; the flags as they were.
    expect((await stored(forAll.id))!.scope).toEqual({ courses: [blue.id, green.id] });
    expect((await stored(forAll.id))!.version).not.toBe(forAll.version);
    expect((await stored(allAndControls.id))!.scope).toEqual({ courses: [blue.id, green.id], allControls: true });
    // A list: loses the ticked course; one that names none is not written.
    expect((await stored(redAndBlue.id))!.scope).toEqual({ courses: [blue.id] });
    expect((await stored(blueOnly.id))!.version).toBe(blueOnly.version);
    expect(await stored(redOnly.id)).toBeNull();
    const kept = (await stored(redAndSetter.id))!;
    expect(kept.scope).toEqual({ courses: [], setter: true });
    expect(kept.version).not.toBe(redAndSetter.version);
    expect((await stored(setterOnly.id))!.version).toBe(setterOnly.version);
    expect((await stored(onA3.id))!.version).toBe(onA3.version);
    // The print jobs: the ticked course has the template's set alone, the other courses what they had.
    expect(texts((await layoutOf(sheet.red)).objects)).toEqual([]);
    expect(texts(await drawnOn(sheet.red))).toEqual(["{course}", "{scale}"]);
    expect(await rowOf(sheet.blue)).toEqual(blueBefore);
    const onBlue = texts(await drawnOn(sheet.blue));
    expect(onBlue[0]).toBe("{event}");
    expect(onBlue.at(-1)).toBe("own");
    expect(onBlue.slice(1, -1).sort()).toEqual(["blue only", "courses and all controls", "every course", "red and blue"]);
    expect(texts(await drawnOn(sheet.green))).toEqual(["on A3"]);
    expect(texts(await drawnOn(sheet.all))).toEqual(["{event}", "courses and all controls"]);
  });

  it("every course ticked: an object for all courses leaves them as under a load onto all courses, and the new set names the courses", async () => {
    const forAll = await shared(text("a", "every course"), { courses: "all" });
    const allAndControls = await shared(text("b", "courses and all controls"), { courses: "all", allControls: true });
    const res = await caller.layout.loadTemplate({ template: await club("replace each", furniture()), target: { courses: [green.seq, blue.seq, red.seq] }, mode: "replace" });
    expect(res.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.bluePart, sheet.red].sort());
    expect(res.skipped).toEqual(expect.arrayContaining([{ id: sheet.green, name: "Grön", paper: "A3-landscape", reason: "paper" }, { id: sheet.bare, name: "Utan mall", paper: null, reason: "noLayout" }]));
    expect(res.narrowedShared).toEqual([]);
    expect([...res.removedShared].sort()).toEqual([forAll.seq, allAndControls.seq].sort());
    expect(await stored(forAll.id)).toBeNull();
    expect((await stored(allAndControls.id))!.scope).toEqual({ courses: [], allControls: true });
    // A list of the three, in the order they were named: not `"all"`, so a course added later does not draw the set.
    expect(res.shared.map((o) => o.scope)).toEqual([{ courses: [green.seq, blue.seq, red.seq] }, { courses: [green.seq, blue.seq, red.seq] }]);
  });

  it("refusals write nothing: an empty list, an id twice, an unknown id, a removed course, a variant's own row, more than 500, an unknown template", async () => {
    const template = await club("refused list", furniture());
    await shared(text("a", "every course"), { courses: "all" });
    const variant = await ctx.db.course.create({ data: { eventId: ctx.eventId, name: "Blå AB", parentCourseId: blue.id, variantKey: "AB" } });
    await ctx.db.course.update({ where: { id: green.id }, data: { removed: true } });
    try {
      const before = await everything();
      const load = (courses: number[]) => caller.layout.loadTemplate({ template, target: { courses }, mode: "replace" });
      // The list's own bounds, answered by the input's check (not as unknown ids).
      await expect(load([])).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("too_small") });
      await expect(load([blue.seq, red.seq, blue.seq])).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining(`course ${blue.seq}`) });
      await expect(load([blue.seq, 99_999])).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Unknown in scope: course 99999" });
      await expect(load([green.seq, red.seq])).rejects.toMatchObject({ code: "BAD_REQUEST", message: `Unknown in scope: course ${green.seq}` });
      await expect(load([variant.seq])).rejects.toMatchObject({ code: "BAD_REQUEST", message: `Unknown in scope: course ${variant.seq}` });
      await expect(load(Array.from({ length: 501 }, (_, i) => i + 1))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("too_big") });
      // 500 ids pass that check and are then refused for the ids they are.
      await expect(load(Array.from({ length: 500 }, (_, i) => 100_000 + i))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("Unknown in scope: course 100000") });
      await expect(caller.layout.loadTemplate({ template: { source: "club", id: "018f0000-0000-7000-8000-000000000000" }, target: { courses: [blue.seq] }, mode: "add" })).rejects.toMatchObject({ code: "NOT_FOUND" });
      // A reader of the courses may not load.
      const viewer = await ctx.db.user.create({ data: { email: `viewer-list-${suffix}@tpl.example`, displayName: "Viewer", isAdmin: false, active: true } });
      const asViewer = makeCaller(ctx.event, { authEnabled: true, authMode: "proxy", user: viewer, identityEmail: viewer.email });
      await expect(asViewer.layout.loadTemplate({ template, target: { courses: [blue.seq] }, mode: "add" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await ctx.db.user.delete({ where: { id: viewer.id } });
      expect(await everything()).toBe(before);
    } finally {
      await ctx.db.course.update({ where: { id: green.id }, data: { removed: false } });
      await ctx.db.course.delete({ where: { id: variant.id } });
    }
  });

  it("a ticked course whose only map is on another paper: named, and nothing is made, narrowed or removed", async () => {
    const forAll = await shared(text("a", "every course"), { courses: "all" });
    const res = await caller.layout.loadTemplate({ template: await club("a4 for green", furniture()), target: { courses: [green.seq] }, mode: "replace" });
    expect(res).toMatchObject({ maps: [], shared: [], removedShared: [], narrowedShared: [], sharedKept: 0 });
    expect(res.skipped).toEqual([{ id: sheet.green, name: "Grön", paper: "A3-landscape", reason: "paper" }]);
    expect((await stored(forAll.id))!.version).toBe(forAll.version);
    expect(await ctx.db.pageObject.count({ where: { eventId: ctx.eventId } })).toBe(1);
    expect((await rowOf(sheet.green)).layout).toBeNull();
  });

  it("a ticked course without a map is in the set's scope all the same, and gets no map", async () => {
    const yellow = await ctx.db.course.create({ data: { eventId: ctx.eventId, name: "Gul", lengthM: 1000 } });
    try {
      const maps = await ctx.db.courseMap.count({ where: { eventId: ctx.eventId } });
      const forAll = await shared(text("a", "every course"), { courses: "all" });
      const res = await caller.layout.loadTemplate({ template: await club("blue and yellow", furniture()), target: { courses: [blue.seq, yellow.seq] }, mode: "replace" });
      expect(res.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.bluePart].sort());
      expect(res.shared.map((o) => o.scope)).toEqual([{ courses: [blue.seq, yellow.seq] }, { courses: [blue.seq, yellow.seq] }]);
      // The course without a map is ticked too: the object for all courses leaves it with the other.
      expect((await stored(forAll.id))!.scope).toEqual({ courses: [red.id, green.id] });
      expect(res.narrowedShared).toEqual([forAll.seq]);
      expect(await ctx.db.courseMap.count({ where: { eventId: ctx.eventId } })).toBe(maps);
    } finally {
      await ctx.db.pageObject.deleteMany({ where: { eventId: ctx.eventId } });
      await ctx.db.course.delete({ where: { id: yellow.id } });
    }
  });

  it("an older map is made flat, one whose layout does not parse and one without a layout are named, and a second load adds a second set", async () => {
    const set = await club("a list set", furniture());
    await ctx.db.courseMap.update({ where: { id: (await rowOf(sheet.bluePart)).id }, data: { overrides: { printScale: "big" } } });
    const first = await caller.layout.loadTemplate({ template: set, target: { courses: [blue.seq, red.seq] }, mode: "add" });
    expect(first.maps.map((m) => m.id).sort()).toEqual([sheet.blue, sheet.red].sort());
    expect(first.skipped).toEqual(expect.arrayContaining([{ id: sheet.bluePart, name: "Blå del 2", paper: null, reason: "unreadable" }, { id: sheet.bare, name: "Utan mall", paper: null, reason: "noLayout" }]));
    expect(first.skipped).toHaveLength(2);
    expect((await rowOf(sheet.red)).layout).not.toBeNull();
    const again = await caller.layout.loadTemplate({ template: set, target: { courses: [red.seq] }, mode: "add" });
    expect(again.maps.map((m) => m.id)).toEqual([sheet.red]);
    expect(again).toMatchObject({ sharedKept: 2 });
    expect(texts(await drawnOn(sheet.red))).toEqual(["{course}", "{scale}", "{course}", "{scale}", "{event}"]);
    expect(texts(await drawnOn(sheet.blue))).toEqual(["{course}", "{scale}", "{event}", "own"]);
  });

  it("the other targets answer no narrowed object, and `changePaper` is not read for a list", async () => {
    const template = await club("other targets", furniture());
    expect((await caller.layout.loadTemplate({ template, target: { courses: "all" }, mode: "replace" })).narrowedShared).toEqual([]);
    expect((await caller.layout.loadTemplate({ template, target: { map: sheet.all }, mode: "add" })).narrowedShared).toEqual([]);
    const res = await caller.layout.loadTemplate({ template, target: { courses: [green.seq] }, mode: "add", changePaper: true });
    expect(res.maps).toEqual([]);
    expect((await rowOf(sheet.green)).layout).toBeNull();
  });

  it("a load onto ticked courses and loads onto all courses at once all succeed (the rows are locked in one order)", async () => {
    await shared(text("a", "every course"), { courses: "all", allControls: true });
    const template = await club("list at once", furniture());
    const results = await Promise.allSettled([
      caller.layout.loadTemplate({ template, target: { courses: [red.seq] }, mode: "replace" }),
      caller.layout.loadTemplate({ template, target: { courses: "all" }, mode: "replace" }),
      caller.layout.loadTemplate({ template, target: { courses: [blue.seq, red.seq] }, mode: "replace" }),
      caller.layout.loadTemplate({ template, target: { courses: "all" }, mode: "add" }),
    ]);
    expect(results.map((r) => r.status)).toEqual(Array(4).fill("fulfilled"));
  });

  it("two Replace loads onto different courses at once both narrow the same object: its scope is read under its lock", async () => {
    const forAll = await shared(text("a", "every course"), { courses: "all" });
    const both = await shared(text("b", "blue and red"), { courses: [blue.id, red.id], allControls: true });
    const template = await club("narrow at once", furniture());
    const results = await Promise.allSettled([
      caller.layout.loadTemplate({ template, target: { courses: [blue.seq] }, mode: "replace" }),
      caller.layout.loadTemplate({ template, target: { courses: [red.seq] }, mode: "replace" }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    // Neither load's narrowing is lost to the other's.
    expect((await stored(forAll.id))!.scope).toEqual({ courses: [green.id] });
    expect((await stored(both.id))!.scope).toEqual({ courses: [], allControls: true });
    // Each course draws its own new set and nothing of the other's.
    expect(texts(await drawnOn(sheet.red))).toEqual(["{course}", "{scale}"]);
    expect(texts(await drawnOn(sheet.blue))).toEqual(["{course}", "{scale}"]);
  });
});

describe("a save or a load that runs out of time (K8b)", () => {
  it("is answered as a timeout, not a server error, and leaves nothing", async () => {
    // Prisma ends a transaction past its time with P2028; here the two long ones end so at once.
    const db = prisma();
    const real = db.$transaction.bind(db) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(db, "$transaction").mockImplementation(((...args: unknown[]) =>
      (args[1] as { timeout?: number } | undefined)?.timeout === 60_000
        ? Promise.reject(new Prisma.PrismaClientKnownRequestError("Transaction already closed", { code: "P2028", clientVersion: "test" }))
        : real(...args)) as never);
    try {
      const template = await club("slow", furniture());
      const before = await rowOf(sheet.blue);
      await expect(caller.layout.saveAsTemplate({ map: sheet.blue, name: named("slow save") })).rejects.toMatchObject({ code: "TIMEOUT", message: expect.stringContaining("nothing was changed") });
      await expect(caller.layout.loadTemplate({ template, target: { map: sheet.blue }, mode: "add" })).rejects.toMatchObject({ code: "TIMEOUT" });
      await expect(caller.layout.loadTemplate({ template, target: { courses: "all" }, mode: "replace" })).rejects.toMatchObject({ code: "TIMEOUT" });
      expect(await ctx.db.clubPageTemplate.count({ where: { name: named("slow save") } })).toBe(0);
      expect(await rowOf(sheet.blue)).toEqual(before);
    } finally {
      spy.mockRestore();
    }
  });
});

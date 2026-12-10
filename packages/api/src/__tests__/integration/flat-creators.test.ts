/**
 * Every map the server makes has its own layout from its first row (slice K, K7b; docs/course-layout.md §6
 * "A new map's layout", §8; docs/course-maps.md "A map's own layout"; research 11-layout-model §4 "the anchor
 * rule", §5's interim table, §7 Q8, Q10): `layout.autoSheets` (a course's first map, its parts, All controls),
 * `layout.setterMaps`, `courseMap.create`, the create branch of `mapTemplate.applyToCourses`, and *Recalculate*
 * on an older map. Each such row stores `layout`, keeps a valid `template_id` (the anchor an older image reads),
 * leaves `overrides` and `objects` at their defaults and takes none of the anchor's objects.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { courseMapLayoutSchema, defaultMapAppearance, defaultTemplateSettings, getPaperDimensions, templateAutoKey, type CourseMapLayout } from "@oxygen/shared";
import { getBaseMapInfo } from "../../course-maps/map-source.js";
import { buildPrintJob } from "../../course-maps/routes.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { Prisma } from "../../generated/prisma/client.js";

const text = (id: string, t: string) => ({ id, anchor: "page" as const, kind: "text" as const, x: 12, y: 284, text: t, fontSizeMm: 5, color: "#000000" });
const box = { id: "own", anchor: "page" as const, kind: "rectangle" as const, x: 30, y: 200, width: 40, height: 20, fillMode: "whiteout" as const };
const big = { ...defaultMapAppearance, circleRadiusMm: 3 };
const standard = (orientation: "portrait" | "landscape", margin: number) => defaultTemplateSettings(getPaperDimensions("A4", orientation), margin);
/** A template with furniture and symbol sizes of its own: what a new map must not take. */
const furnished = {
  printScale: 10000,
  settings: { printMarginMm: 5, mapFrame: { x: 10, y: 40, width: 190, height: 247 }, description: { visible: false, x: 20, y: 30, cellSizeMm: 7 }, appearance: big },
  objects: [text("title", "furniture")],
};

/** The IOF circle in a job: a map that takes no sizes of a template prints it. */
const SIZES_IOF = '"appearance":{"circle":1,';

async function errorOf(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    return e as { code?: string; message: string };
  }
  throw new Error("expected a rejection");
}

const ocd = readFileSync(resolve(__dirname, "../../../../../e2e/test.ocd"));
const suffix = randomBytes(4).toString("hex");

/** One event per block, with the test map pinned: a first layout is at that map's scale (`mapScale`). */
async function eventOf(name: string) {
  const t = await createTestEvent(name);
  await applyEventMap(t.db, t.eventId, "test.ocd", Buffer.concat([ocd, Buffer.from(`flat-creators-${name}-${suffix}`)]));
  clearEventDocumentCaches();
  const mapScale = (await getBaseMapInfo(t.db, t.eventId)).scale;
  const caller = makeCaller(t.event);
  let n = 40;
  /** A course of three controls, 60 × 20 mm on the map times `spread`; `exchange` makes the middle one a map exchange. */
  const course = async (courseName: string, opts: { spread?: number; exchange?: boolean } = {}) => {
    const spread = opts.spread ?? 1;
    const mk = (x: number, y: number, kind?: string) => t.db.control.create({ data: { eventId: t.eventId, codes: String(++n), xpos: x * spread, ypos: y * spread, ...(kind ? { kind } : {}) } });
    const controls = [await mk(-30, 0), await mk(0, -10, opts.exchange ? "map_exchange" : undefined), await mk(30, 10)];
    return t.db.course.create({ data: { eventId: t.eventId, name: courseName, lengthM: 1500, climbM: 10, courseControls: { create: controls.map((c, i) => ({ position: i + 1, controlId: c.id })) } } });
  };
  const row = (seq: number) => t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq }, include: { template: true } });
  const layoutOf = async (seq: number) => courseMapLayoutSchema.parse((await row(seq)).layout);
  /** The columns an older image reads, and that no creator fills any more. */
  const frozen = async (seq: number) => (({ templateId, overrides, objects }) => JSON.stringify([templateId, overrides, objects]))(await row(seq));
  const template = (templateName: string, data: Record<string, unknown> = furnished) => t.db.mapTemplate.create({ data: { eventId: t.eventId, name: templateName, ...data } as never });
  const job = async (query: Record<string, string>) => {
    const event = await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } });
    return JSON.stringify((await buildPrintJob(t.db, event, query, { graphicBytes: false })).job);
  };
  /** What a job draws on each sheet's page, in order: an object's text, or its kind. */
  const drawn = async (query: Record<string, string>) =>
    (JSON.parse(await job(query)) as { sheets: { objects: { kind: string; text?: string }[] }[] }).sheets.map((s) => s.objects.map((o) => o.text ?? o.kind));
  /** A flat row with an anchor and nothing in the older columns: what every creator must leave. */
  const expectFlat = async (seq: number) => {
    const r = await row(seq);
    expect(r.layout, `map ${seq}`).not.toBeNull();
    expect(courseMapLayoutSchema.safeParse(r.layout).success, `map ${seq}`).toBe(true);
    expect(r.template, `map ${seq}`).not.toBeNull();
    expect([r.overrides, r.objects], `map ${seq}`).toEqual([{}, []]);
    return { ...r, layout: courseMapLayoutSchema.parse(r.layout), template: r.template! };
  };
  return { t, caller, mapScale, course, row, layoutOf, frozen, template, job, drawn, expectFlat };
}
type Fixture = Awaited<ReturnType<typeof eventOf>>;

afterAll(async () => {
  await disconnect();
});

describe("layout.autoSheets: a course's first map (Q8)", () => {
  let f: Fixture;
  let first: number;
  beforeAll(async () => {
    f = await eventOf("flat_first_map");
  });
  afterAll(() => f.t.cleanup());

  it("the event's first map: A4 portrait at the map's scale with the standard frame and block, its own layout, an anchor of that key; a second call makes nothing", async () => {
    const blue = await f.course("Blå");
    const r = await f.caller.layout.autoSheets({ courseId: blue.seq });
    expect(r.createdSheets).toHaveLength(1);
    expect(r.createdTemplates).toHaveLength(1);
    first = r.createdSheets[0];
    const made = await f.expectFlat(first);
    expect(made).toMatchObject({ kind: "course", name: "Blå", sectionIndex: 0, windowCenter: null, courseId: blue.id });
    const { appearance: _sizes, ...page } = standard("portrait", 3);
    expect(made.layout).toEqual({ paper: "A4", orientation: "portrait", printScale: f.mapScale, ...page, objects: [] });
    expect(made.template).toMatchObject({ autoKey: `A4-portrait-${f.mapScale}`, isExtra: false, seq: r.createdTemplates[0] });
    expect(await f.caller.layout.autoSheets({ courseId: blue.seq })).toMatchObject({ createdSheets: [], createdTemplates: [], courseSheets: [first] });
  });

  it("the next course takes the most common course layout: its page, margin, frame and block; never its objects or its own sizes", async () => {
    // The first map edited as a setter would: another scale and margin, a frame with a strip above, the block hidden, an object, sizes of its own.
    const was = await f.row(first);
    const edited: CourseMapLayout = {
      ...courseMapLayoutSchema.parse(was.layout), printScale: 10000, printMarginMm: 5, mapFrame: { x: 10, y: 40, width: 190, height: 247 },
      description: { visible: false, x: 20, y: 30, cellSizeMm: 7 }, objects: [box], appearance: big,
    };
    await f.t.db.courseMap.update({ where: { id: was.id }, data: { layout: edited } });
    const red = await f.course("Röd");
    const r = await f.caller.layout.autoSheets({ courseId: red.seq });
    const made = await f.expectFlat(r.createdSheets[0]);
    const { objects: _o, appearance: _a, ...page } = edited;
    expect(made.layout).toEqual({ ...page, objects: [] });
    expect(made.layout).not.toHaveProperty("appearance");
    // Its anchor is the template of its own key, which holds none of this either.
    expect(made.template.autoKey).toBe(templateAutoKey(made.layout));
    expect(made.template.id).not.toBe(was.templateId);
  });

  it("a course that only fits the other way gets the page turned: the standard frame and spot inside the same margin, the block still hidden at its size", async () => {
    // 252 mm wide on the map: at 1:10 000 it does not fit a portrait A4, so the page is turned.
    const wide = await f.course("Lång", { spread: 4.2 });
    const made = await f.expectFlat((await f.caller.layout.autoSheets({ courseId: wide.seq })).createdSheets[0]);
    const turned = standard("landscape", 5);
    expect(made.layout).toEqual({
      paper: "A4", orientation: "landscape", printScale: 10000, printMarginMm: 5, mapFrame: turned.mapFrame,
      description: { visible: false, x: turned.description.x, y: turned.description.y, cellSizeMm: 7 }, objects: [],
    });
    expect(made.template.autoKey).toBe("A4-landscape-10000");
  });

  it("an older map counts as it is read: with three of them on one template, a new course takes that template's page and none of its objects or sizes", async () => {
    const tpl = await f.template("Older look", { ...furnished, printScale: 5000 });
    for (const name of ["Gul", "Vit", "Brun"]) {
      const c = await f.course(name);
      await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name, kind: "course", courseId: c.id, templateId: tpl.id } });
    }
    // Portrait at 1:10 000 has two maps and landscape one (another page); 1:5000 now has three.
    const green = await f.course("Grön");
    const made = await f.expectFlat((await f.caller.layout.autoSheets({ courseId: green.seq })).createdSheets[0]);
    const { appearance: _sizes, ...settings } = furnished.settings;
    expect(made.layout).toEqual({ paper: "A4", orientation: "portrait", printScale: 5000, ...settings, objects: [] });
  });

  it("a removed course's maps are not counted", async () => {
    const before = await f.t.db.courseMap.count({ where: { eventId: f.t.eventId } });
    // Three more older maps at another scale, of courses that are then removed: they would win the vote if counted.
    const tpl = await f.template("Removed look", { ...furnished, printScale: 4000 });
    for (const name of ["R1", "R2", "R3"]) {
      const c = await f.course(name);
      await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name, kind: "course", courseId: c.id, templateId: tpl.id } });
      await f.t.db.course.update({ where: { id: c.id }, data: { removed: true } });
    }
    const next = await f.course("Svart");
    const made = await f.expectFlat((await f.caller.layout.autoSheets({ courseId: next.seq })).createdSheets[0]);
    expect(made.layout.printScale).not.toBe(4000);
    expect(await f.t.db.courseMap.count({ where: { eventId: f.t.eventId } })).toBe(before + 4);
  });

  it("an old class layout and a map that cannot be read are not counted either", async () => {
    // Seven of each at 1:4000, more than any page has now: counted, either kind would win the vote.
    const tpl = await f.template("Class look", { ...furnished, printScale: 4000 });
    const host = await f.course("Värd");
    for (let i = 1; i <= 7; i++) {
      const cls = await f.t.db.class.create({ data: { eventId: f.t.eventId, name: `K${i}`, courseId: host.id } });
      await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: `Värd · K${i}`, kind: "course", courseId: host.id, classId: cls.id, templateId: tpl.id } });
      await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: `Trasig ${i}`, kind: "course", courseId: host.id, templateId: tpl.id, overrides: { mapFrame: "none" } } });
    }
    const next = await f.course("Orange");
    const made = await f.expectFlat((await f.caller.layout.autoSheets({ courseId: next.seq })).createdSheets[0]);
    expect(made.layout.printScale).toBe(5000);
  });
});

describe("layout.autoSheets: parts (Q10) and rows without a template", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await eventOf("flat_parts");
  });
  afterAll(() => f.t.cleanup());
  const own = (courseId: string) => f.t.db.courseMap.findMany({ where: { courseId, classId: null }, orderBy: [{ sortOrder: "asc" }, { seq: "asc" }] });

  it("a course with a map exchange gets one map per part, each with its own layout; a new part is a copy of part 1 under new object ids", async () => {
    const c = await f.course("Etapp", { exchange: true });
    const r = await f.caller.layout.autoSheets({ courseId: c.seq });
    expect(r.createdSheets).toHaveLength(2);
    const [p1, p2] = await own(c.id);
    expect([p1, p2].map((s) => [s.name, s.sectionIndex, s.windowCenter])).toEqual([["Etapp", 0, null], ["Etapp · part 2", 1, null]]);
    const one = await f.expectFlat(p1.seq);
    const two = await f.expectFlat(p2.seq);
    expect(two.layout).toEqual(one.layout);
    expect(two.templateId).toBe(one.templateId);

    // Part 1 laid out by a setter, part 2 deleted: it comes back as part 1 is now, the object under an id of its own.
    const edited: CourseMapLayout = { ...one.layout, printScale: 5000, mapFrame: { x: 10, y: 40, width: 190, height: 247 }, objects: [box], appearance: big };
    await f.t.db.courseMap.update({ where: { id: p1.id }, data: { layout: edited, windowCenter: { x: 5, y: 5 } } });
    await f.caller.courseMap.delete({ id: p2.seq });
    const again = await f.caller.layout.autoSheets({ courseId: c.seq });
    expect(again.createdSheets).toHaveLength(1);
    const back = await f.expectFlat(again.createdSheets[0]);
    expect(back).toMatchObject({ name: "Etapp · part 2", sectionIndex: 1, windowCenter: null, templateId: one.templateId });
    expect(back.layout.objects.map((o) => o.id)).not.toEqual(["own"]);
    expect({ ...back.layout, objects: back.layout.objects.map((o) => ({ ...o, id: "own" })) }).toEqual(edited);
    expect(back.sortOrder).toBeGreaterThan(p1.sortOrder);
  });

  it("when part 1 is an older map it gets its own layout in the same step, its older columns unwritten, and the new part is a whole copy: it prints what part 1 prints", async () => {
    const tpl = await f.template("Furnished");
    const c = await f.course("Äldre", { exchange: true });
    const p1 = await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: "Äldre", kind: "course", courseId: c.id, templateId: tpl.id, overrides: { printScale: 7500 }, objects: [box] } });
    const columns = await f.frozen(p1.seq);
    const before = await f.job({ maps: String(p1.seq) });
    const r = await f.caller.layout.autoSheets({ courseId: c.seq });
    expect(r.createdSheets).toHaveLength(1);
    // Part 1: stored as it was read (the template's object first, then its own), its older columns byte for byte.
    const one = await f.row(p1.seq);
    expect(await f.frozen(p1.seq)).toBe(columns);
    const stored = courseMapLayoutSchema.parse(one.layout);
    expect(stored).toMatchObject({ printScale: 7500, appearance: big });
    expect(stored.objects.map((o) => o.id)).toEqual(["title", "own"]);
    expect(one.version).not.toBe(p1.version);
    expect(await f.job({ maps: String(p1.seq) })).toBe(before);
    // Part 2: the same layout, objects under new ids, the same anchor.
    const two = await f.expectFlat(r.createdSheets[0]);
    expect(two).toMatchObject({ sectionIndex: 1, templateId: tpl.id });
    expect(new Set([...two.layout.objects.map((o) => o.id), "title", "own"]).size).toBe(4);
    expect({ ...two.layout, objects: two.layout.objects.map((o, i) => ({ ...o, id: stored.objects[i].id })) }).toEqual(stored);
    // Through the print job too: no shared object here, so both parts draw the furniture, then the map's own.
    expect(await f.drawn({ maps: String(p1.seq) })).toEqual([["furniture", "rectangle"]]);
    expect(await f.drawn({ maps: String(two.seq) })).toEqual([["furniture", "rectangle"]]);
  });

  it("an older map without a template gets the new-map page with its own scale and objects, stored as its layout in the same write; one that cannot be read is left as it is", async () => {
    const bare = await f.course("Utan");
    const row = await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: "Utan", kind: "course", courseId: bare.id, overrides: { printScale: 4000 }, objects: [box] } });
    const r = await f.caller.layout.autoSheets({ courseId: bare.seq });
    expect(r.createdSheets).toEqual([]);
    const now = await f.row(row.seq);
    expect(now.template).not.toBeNull();
    expect([now.overrides, now.objects]).toEqual([{ printScale: 4000 }, [box]]);
    const layout = courseMapLayoutSchema.parse(now.layout);
    expect(layout).toMatchObject({ printScale: 4000, objects: [box] });
    expect(now.template!.autoKey).toBe(templateAutoKey(layout));

    const broken = await f.course("Trasig");
    const bad = await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: "Trasig", kind: "course", courseId: broken.id, overrides: { printScale: "big" } } });
    await f.caller.layout.autoSheets({ courseId: broken.seq });
    expect(await f.row(bad.seq)).toMatchObject({ layout: null, templateId: null, version: bad.version });
  });

  it("a new part draws what part 1 draws; where the page also has a shared object, making an older part 1 the map's own is the one order change of any first write", async () => {
    const tpl = await f.t.db.mapTemplate.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Furnished" } });
    const c = await f.course("Delad", { exchange: true });
    const p1 = await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: "Delad", kind: "course", courseId: c.id, templateId: tpl.id, objects: [box] } });
    await f.t.db.pageObject.create({ data: { eventId: f.t.eventId, object: text("shared", "shared") as never, scope: { courses: "all" } as never, paper: "A4-portrait", z: 1 } });
    // An older map: its template's furniture under what is shared, its own on top.
    expect(await f.drawn({ maps: String(p1.seq) })).toEqual([["furniture", "shared", "rectangle"]]);
    const r = await f.caller.layout.autoSheets({ courseId: c.seq });
    expect(r.createdSheets).toHaveLength(1);
    // Its own layout: the furniture is the map's now and is drawn above the shared object (§2 "An older map").
    expect(await f.drawn({ maps: String(p1.seq) })).toEqual([["shared", "furniture", "rectangle"]]);
    // Part 2 prints the same page: paper, scale, frame, block, sizes and the same objects in the same order.
    expect(await f.drawn({ maps: String(r.createdSheets[0]) })).toEqual([["shared", "furniture", "rectangle"]]);
    const page = async (seq: number) => {
      const job = await f.job({ maps: String(seq) });
      const sheet = (JSON.parse(job) as { sheets: { paper: unknown; frame: unknown; description: unknown; textValues: { scale: string } }[] }).sheets[0];
      return { paper: sheet.paper, frame: sheet.frame, description: sheet.description, scale: sheet.textValues.scale, sizes: /"appearance":\{[^}]*\}/.exec(job)?.[0] };
    };
    const one = await page(p1.seq);
    expect(one).toMatchObject({ paper: { widthMm: 210, heightMm: 297 }, frame: furnished.settings.mapFrame, description: null, scale: "1:10000" });
    expect(one.sizes).toContain('"circle":1.2,');
    expect(await page(r.createdSheets[0])).toEqual(one);
  });

  it("a map with its own layout whose anchor was deleted gets one back, of its own key, and its layout is not written", async () => {
    const c = await f.course("Ankare");
    const made = (await f.caller.layout.autoSheets({ courseId: c.seq })).createdSheets[0];
    const was = await f.row(made);
    await f.t.db.courseMap.update({ where: { id: was.id }, data: { templateId: null } });
    expect((await f.caller.layout.autoSheets({ courseId: c.seq })).createdSheets).toEqual([]);
    const now = await f.row(made);
    expect(now.template?.autoKey).toBe(templateAutoKey(courseMapLayoutSchema.parse(now.layout)));
    expect(JSON.stringify(now.layout)).toBe(JSON.stringify(was.layout));
  });
});

describe("All controls and setter maps", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await eventOf("flat_all_setter");
    // The event's look: two course maps on a furnished page (older maps), one with its block where the template has it.
    const tpl = await f.template("Furnished");
    for (const name of ["Blå", "Röd"]) {
      const c = await f.course(name);
      await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name, kind: "course", courseId: c.id, templateId: tpl.id } });
    }
  });
  afterAll(() => f.t.cleanup());
  const { appearance: _sizes, ...page } = furnished.settings;

  it("All controls is made with its own layout on the most common course layout, without furniture or sizes; again makes nothing", async () => {
    const r = await f.caller.layout.autoSheets({ allControls: true });
    expect(r.allControlsSheet).not.toBeNull();
    const made = await f.expectFlat(r.allControlsSheet!);
    expect(made).toMatchObject({ kind: "all_controls", name: "All controls", courseId: null, windowCenter: null });
    expect(made.layout).toEqual({ paper: "A4", orientation: "portrait", printScale: 10000, ...page, objects: [] });
    expect(await f.caller.layout.autoSheets({ allControls: true })).toMatchObject({ createdSheets: [], createdTemplates: [], allControlsSheet: r.allControlsSheet });
  });

  it("a made map draws nothing of its anchor: the anchor holds the event's furniture for an older image, the print job of the map none of it", async () => {
    const all = await f.t.db.courseMap.findFirstOrThrow({ where: { eventId: f.t.eventId, kind: "all_controls" }, include: { template: true } });
    const green = await f.course("Grön");
    const made = await f.expectFlat((await f.caller.layout.autoSheets({ courseId: green.seq })).createdSheets[0]);
    // The anchor was made with the busiest template's look, objects and sizes included.
    for (const anchor of [all.template!, made.template]) {
      expect(JSON.stringify(anchor.objects)).toContain("furniture");
      expect(JSON.stringify(anchor.settings)).toContain('"circleRadiusMm":3');
    }
    for (const seq of [all.seq, made.seq]) {
      const job = await f.job({ maps: String(seq) });
      expect(await f.drawn({ maps: String(seq) }), `map ${seq}`).toEqual([[]]);
      expect(job, `map ${seq}`).not.toContain("furniture");
      expect(job, `map ${seq}`).toContain(SIZES_IOF);
    }
    // An older map on the furnished template still draws it, at the template's sizes.
    const older = await f.t.db.courseMap.findFirstOrThrow({ where: { eventId: f.t.eventId, kind: "course", layout: { equals: Prisma.DbNull } } });
    const olderJob = await f.job({ maps: String(older.seq) });
    expect(await f.drawn({ maps: String(older.seq) })).toEqual([["furniture"]]);
    expect(olderJob).not.toContain(SIZES_IOF);
  });

  it("an All controls row without a template: an older one gets the page and its own layout in one write, one with a layout gets its anchor back", async () => {
    const all = await f.t.db.courseMap.findFirstOrThrow({ where: { eventId: f.t.eventId, kind: "all_controls" } });
    await f.t.db.courseMap.update({ where: { id: all.id }, data: { templateId: null } });
    await f.caller.layout.autoSheets({ allControls: true });
    const anchored = await f.row(all.seq);
    expect(anchored.template).not.toBeNull();
    expect(JSON.stringify(anchored.layout)).toBe(JSON.stringify(all.layout));
    await f.t.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL, "template_id" = NULL, "objects" = '${JSON.stringify([box])}'::jsonb WHERE "id" = '${all.id}'::uuid`);
    await f.caller.layout.autoSheets({ allControls: true });
    const now = await f.row(all.seq);
    expect(now.template).not.toBeNull();
    expect(courseMapLayoutSchema.parse(now.layout)).toEqual({ paper: "A4", orientation: "portrait", printScale: 10000, ...page, objects: [box] });
    expect(now.objects).toEqual([box]);
    await f.t.db.courseMap.update({ where: { id: all.id }, data: { objects: [] } });
  });

  it("setter maps are made with their own layout: A4 at a standard scale that holds the group, the common margin, 5 mm cells, no furniture; Show names is kept in props", async () => {
    const r = await f.caller.layout.setterMaps({ groups: 2 });
    expect(r.sheets).toHaveLength(2);
    for (const s of r.sheets) {
      const made = await f.expectFlat(s.seq);
      expect(made).toMatchObject({ kind: "setter", courseId: null, windowCenter: null, name: `Setter ${s.setter}` });
      expect(made.layout).toMatchObject({ paper: "A4", printMarginMm: 5, objects: [] });
      // The courses' maps hide their block (at 20, 30, 7 mm cells): a setter map shows its own, on the standard spot.
      const spot = standard(made.layout.orientation, 5).description;
      expect(made.layout.description).toEqual({ visible: true, x: spot.x, y: spot.y, cellSizeMm: 5 });
      expect(made.layout).not.toHaveProperty("appearance");
      expect([4000, 5000, 7500, 10000, 15000]).toContain(made.layout.printScale);
      expect(made.props).toMatchObject({ setter: s.setter });
      expect(made.props).not.toHaveProperty("controlNames");
      expect(made.template.autoKey).toBe(templateAutoKey(made.layout));
    }
    // Show names ticked on one of them, then generated again: every new map has it, in props.
    const one = await f.row(r.sheets[0].seq);
    await f.t.db.courseMap.update({ where: { id: one.id }, data: { props: { ...(one.props as object), controlNames: true } } });
    const again = await f.caller.layout.setterMaps({ groups: 3 });
    expect(again.sheets).toHaveLength(3);
    for (const s of again.sheets) {
      const made = await f.expectFlat(s.seq);
      expect(made.props).toMatchObject({ setter: s.setter, controlNames: true });
    }
    expect(await f.job({ maps: String(again.sheets[0].seq) })).toContain('"controlNames":true');
  });

  it("Show names of replaced older setter maps is carried too", async () => {
    const maps = await f.t.db.courseMap.findMany({ where: { eventId: f.t.eventId, kind: "setter" } });
    for (const m of maps) {
      const { controlNames: _n, ...props } = m.props as Record<string, unknown>;
      await f.t.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL, "props" = '${JSON.stringify(props)}'::jsonb, "overrides" = '${JSON.stringify(m.seq === maps[0].seq ? { controlNames: true } : {})}'::jsonb WHERE "id" = '${m.id}'::uuid`);
    }
    const again = await f.caller.layout.setterMaps({ groups: 1 });
    expect((await f.expectFlat(again.sheets[0].seq)).props).toMatchObject({ controlNames: true });
  });
});

describe("Recalculate on an older map makes it the map's own layout", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await eventOf("flat_recalculate");
    await f.course("Blå");
  });
  afterAll(() => f.t.cleanup());

  it("an older All controls and an older setter map are stored as their own layout and refitted there; the older columns are not written and no template is re-pointed", async () => {
    const tpl = await f.template("Furnished");
    const controls = await f.t.db.control.findMany({ where: { eventId: f.t.eventId } });
    const all = await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: "Alla", kind: "all_controls", templateId: tpl.id, windowCenter: { x: 400, y: 400 }, overrides: { printScale: 15000, description: { x: 99, y: 99 } }, objects: [box] } });
    const setter = await f.t.db.courseMap.create({
      data: { eventId: f.t.eventId, name: "Utsättare 1", kind: "setter", templateId: tpl.id, props: { setter: 1, controlIds: controls.map((c) => c.id) }, overrides: { controlNames: true, description: { cellSizeMm: 5 } } },
    });
    const templates = await f.t.db.mapTemplate.count({ where: { eventId: f.t.eventId } });
    for (const made of [all, setter]) {
      const columns = await f.frozen(made.seq);
      const r = await f.caller.layout.recalculateSheet({ sheet: made.seq });
      expect(r).toMatchObject({ seq: made.seq, templateSeq: tpl.seq, createdTemplate: null });
      const now = await f.row(made.seq);
      expect(await f.frozen(made.seq), made.name).toBe(columns);
      expect(now.windowCenter, made.name).toBeNull();
      expect(r.version).toBe(now.version.toString());
      const layout = courseMapLayoutSchema.parse(now.layout);
      // Refitted on its own page: the largest standard scale that holds its controls, the block on the standard spot.
      expect(layout.printScale, made.name).toBe(4000);
      const spot = standard("portrait", 5).description;
      expect([layout.description.x, layout.description.y], made.name).toEqual([spot.x, spot.y]);
      // As any first write of an older map: its template's objects and sizes are the map's own now.
      expect(layout.objects.map((o) => o.id), made.name).toEqual(made.kind === "all_controls" ? ["title", "own"] : ["title"]);
      expect(layout.appearance, made.name).toEqual(big);
    }
    expect(await f.t.db.mapTemplate.count({ where: { eventId: f.t.eventId } })).toBe(templates);
    const names = await f.row(setter.seq);
    expect(names.props).toMatchObject({ controlNames: true });
    expect(courseMapLayoutSchema.parse(names.layout).description.cellSizeMm).toBe(5);
  });

  it("an older map without a template, or one that cannot be read, is refused and not written", async () => {
    await f.t.db.courseMap.deleteMany({ where: { eventId: f.t.eventId, kind: "all_controls" } });
    const bare = await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: "Alla", kind: "all_controls" } });
    expect((await errorOf(f.caller.layout.recalculateSheet({ sheet: bare.seq }))).code).toBe("PRECONDITION_FAILED");
    expect(await f.row(bare.seq)).toMatchObject({ layout: null, templateId: null, version: bare.version });
    const tpl = await f.t.db.mapTemplate.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Furnished" } });
    await f.t.db.courseMap.update({ where: { id: bare.id }, data: { templateId: tpl.id, overrides: { printScale: "big" } } });
    const e = await errorOf(f.caller.layout.recalculateSheet({ sheet: bare.seq }));
    expect(e.code).toBe("PRECONDITION_FAILED");
    expect(await f.row(bare.seq)).toMatchObject({ layout: null, overrides: { printScale: "big" } });
  });
});

describe("courseMap.create and mapTemplate.applyToCourses make maps with their own layout", () => {
  let f: Fixture;
  let blue: { id: string; seq: number };
  beforeAll(async () => {
    f = await eventOf("flat_create");
    blue = await f.course("Blå");
  });
  afterAll(() => f.t.cleanup());
  const { appearance: _sizes, ...page } = furnished.settings;

  it("with a template: the template is the anchor and the page; its sizes come along, its objects do not; the input's overrides and objects go into the layout", async () => {
    const tpl = await f.template("Furnished");
    const made = await f.caller.courseMap.create({ kind: "course", courseId: blue.seq, templateId: tpl.seq, name: "Blå, egen", windowCenter: { x: 1, y: 2 }, overrides: { printScale: 5000, description: { visible: true } }, objects: [box] });
    expect(made).toMatchObject({ name: "Blå, egen", templateId: tpl.id, overrides: {}, objects: [], windowCenter: { x: 1, y: 2 } });
    const stored = await f.expectFlat(made.seq);
    expect(stored.templateId).toBe(tpl.id);
    expect(stored.layout).toEqual({ paper: "A4", orientation: "portrait", printScale: 5000, ...page, description: { ...page.description, visible: true }, objects: [box], appearance: big });
    expect(made.layout).toEqual(stored.layout);
    // A plain template leaves no sizes in the layout.
    const plain = await f.template("Plain", { printScale: 10000, settings: { ...furnished.settings, appearance: defaultMapAppearance }, objects: [text("t", "x")] });
    const second = await f.caller.courseMap.create({ kind: "course", courseId: blue.seq, templateId: plain.seq });
    expect((await f.expectFlat(second.seq)).layout).toEqual({ paper: "A4", orientation: "portrait", printScale: 10000, ...page, objects: [] });
  });

  it("without a template: the new-map page for the course, with an anchor of its key; All controls the same; a second All controls is still refused", async () => {
    const red = await f.course("Röd");
    const made = await f.caller.courseMap.create({ kind: "course", courseId: red.seq, templateId: null, objects: [box] });
    const stored = await f.expectFlat(made.seq);
    // Two course maps exist, at 1:5000 (lower seq) and 1:10 000, both on the furnished page: the tie goes to the first.
    expect(stored.layout).toEqual({ paper: "A4", orientation: "portrait", printScale: 5000, ...page, description: { ...page.description, visible: true }, objects: [box] });
    expect(stored.template.autoKey).toBe("A4-portrait-5000");
    const all = await f.caller.courseMap.create({ kind: "all_controls" });
    expect((await f.expectFlat(all.seq)).layout.objects).toEqual([]);
    expect((await errorOf(f.caller.courseMap.create({ kind: "all_controls" }))).code).toBe("CONFLICT");
    expect((await errorOf(f.caller.courseMap.create({ kind: "course", courseId: red.seq, templateId: 999_999 }))).code).toBe("NOT_FOUND");
  });

  it("applyToCourses gives a course without a map one with its own layout on the template's page; an older map is re-pointed as before", async () => {
    const tpl = await f.t.db.mapTemplate.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Furnished" } });
    const green = await f.course("Grön");
    const older = await f.course("Gul");
    const legacy = await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: "Gul", kind: "course", courseId: older.id } });
    const r = await f.caller.mapTemplate.applyToCourses({ templateId: tpl.seq, courseIds: [green.seq, older.seq] });
    expect(r).toMatchObject({ created: 1, updated: 1 });
    const made = await f.t.db.courseMap.findFirstOrThrow({ where: { courseId: green.id } });
    const stored = await f.expectFlat(made.seq);
    expect(stored.templateId).toBe(tpl.id);
    expect(stored.layout).toEqual({ paper: "A4", orientation: "portrait", printScale: 10000, ...page, objects: [], appearance: big });
    expect(await f.row(legacy.seq)).toMatchObject({ layout: null, templateId: tpl.id });
  });

  it("a made map draws none of its template's objects, where an older map on the same template draws them", async () => {
    const tpl = await f.t.db.mapTemplate.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Furnished" } });
    const made = await f.t.db.courseMap.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Blå, egen" } });
    const legacy = await f.t.db.courseMap.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Gul" } });
    expect([made.templateId, legacy.templateId]).toEqual([tpl.id, tpl.id]);
    expect(await f.drawn({ maps: String(made.seq) })).toEqual([["rectangle"]]);
    expect(await f.drawn({ maps: String(legacy.seq) })).toEqual([["furniture"]]);
  });

  it("applyToCourses is refused whole when one of its courses has a map with its own layout: nothing is made and nothing re-pointed", async () => {
    const other = await f.template("Other");
    // Courses are handled by seq: the older one is re-pointed and the mapless one gets its map before the refusal.
    const mapless = await f.course("Utan karta");
    const flat = await f.course("Egen");
    await f.caller.layout.autoSheets({ courseId: flat.seq });
    const legacy = await f.t.db.courseMap.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Gul" }, include: { course: true } });
    expect([legacy.course!.seq, mapless.seq, flat.seq]).toEqual([legacy.course!.seq, mapless.seq, flat.seq].sort((a, b) => a - b));
    const maps = await f.t.db.courseMap.count({ where: { eventId: f.t.eventId } });
    const e = await errorOf(f.caller.mapTemplate.applyToCourses({ templateId: other.seq, courseIds: [flat.seq, mapless.seq, legacy.course!.seq] }));
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toContain("Egen");
    expect(await f.row(legacy.seq)).toMatchObject({ templateId: legacy.templateId, version: legacy.version });
    expect(await f.t.db.courseMap.count({ where: { eventId: f.t.eventId } })).toBe(maps);
    expect(await f.t.db.courseMap.count({ where: { courseId: mapless.id } })).toBe(0);
  });

  it("applyToCourses with a template no map can store as its layout is a BAD_REQUEST that makes no map", async () => {
    const huge = await f.template("Too small a scale", { ...furnished, printScale: 200_000 });
    const one = await f.course("Ny 1");
    const two = await f.course("Ny 2");
    // With an older course in the same call: whichever is handled first, its re-pointing is not kept either.
    const legacy = await f.t.db.courseMap.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Gul" }, include: { course: true } });
    const e = await errorOf(f.caller.mapTemplate.applyToCourses({ templateId: huge.seq, courseIds: [legacy.course!.seq, one.seq, two.seq] }));
    expect(e.code).toBe("BAD_REQUEST");
    expect(e.message).toContain("Too small a scale");
    expect(await f.t.db.courseMap.count({ where: { courseId: { in: [one.id, two.id] } } })).toBe(0);
    expect(await f.row(legacy.seq)).toMatchObject({ templateId: legacy.templateId, version: legacy.version });
  });

  it("applyToCourses reads a course's maps, not its setter maps: a course with only setter maps gets a map, and no setter map is re-pointed or a reason to refuse", async () => {
    const tpl = await f.t.db.mapTemplate.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Furnished" } });
    const other = await f.t.db.mapTemplate.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Other" } });
    // A course with one setter map of its own layout and nothing else.
    const lone = await f.course("Bara utsättare");
    // An old setter map of one course (K11): no procedure makes one any more, so one of the event's is put under the course.
    const [setter] = (await f.caller.layout.setterMaps({ groups: 1 })).sheets;
    await f.t.db.courseMap.update({ where: { eventId_seq: { eventId: f.t.eventId, seq: setter.seq } }, data: { courseId: lone.id } });
    const was = await f.expectFlat(setter.seq);
    expect(was.courseId).toBe(lone.id);
    // A course with an older map and an older setter map.
    const both = await f.course("Båda");
    const map = await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: "Båda", kind: "course", courseId: both.id, templateId: tpl.id } });
    const controls = await f.t.db.courseControl.findMany({ where: { courseId: both.id }, select: { controlId: true } });
    const olderSetter = await f.t.db.courseMap.create({
      data: { eventId: f.t.eventId, name: "Båda · utsättare 1", kind: "setter", courseId: both.id, templateId: tpl.id, props: { setter: 1, controlIds: controls.map((c) => c.controlId) } },
    });
    const r = await f.caller.mapTemplate.applyToCourses({ templateId: other.seq, courseIds: [lone.seq, both.seq] });
    expect(r).toMatchObject({ created: 1, updated: 1 });
    expect(r.sheets.map((s) => s.seq)).toEqual([map.seq]);
    const made = await f.t.db.courseMap.findFirstOrThrow({ where: { courseId: lone.id, kind: "course" } });
    expect((await f.expectFlat(made.seq)).templateId).toBe(other.id);
    expect(await f.row(setter.seq)).toMatchObject({ templateId: was.templateId, version: was.version });
    expect(await f.row(map.seq)).toMatchObject({ templateId: other.id, layout: null });
    expect(await f.row(olderSetter.seq)).toMatchObject({ templateId: tpl.id, version: olderSetter.version, layout: null });
  });
});

describe("what exists is left as it prints", () => {
  let f: Fixture;
  afterAll(() => f?.t.cleanup());

  it("autoSheets over an event with older maps and maps with their own layout changes no print job and writes no existing row", async () => {
    f = await eventOf("flat_untouched");
    const tpl = await f.template("Furnished");
    const a = await f.course("Blå");
    const b = await f.course("Röd");
    const older = await f.t.db.courseMap.create({ data: { eventId: f.t.eventId, name: "Blå", kind: "course", courseId: a.id, templateId: tpl.id, overrides: { printScale: 7500 }, objects: [box] } });
    const flat = (await f.caller.layout.autoSheets({ courseId: b.seq })).createdSheets[0];
    const all = (await f.caller.layout.autoSheets({ allControls: true })).allControlsSheet!;
    const seqs = [older.seq, flat, all];
    const before = await Promise.all(seqs.map(async (s) => [await f.job({ maps: String(s) }), (await f.row(s)).version] as const));
    // Every course, then All controls: each has a map, so nothing is made and nothing is written.
    expect(await f.caller.layout.autoSheets({})).toMatchObject({ createdSheets: [], createdTemplates: [] });
    expect(await f.caller.layout.autoSheets({ allControls: true })).toMatchObject({ createdSheets: [], createdTemplates: [] });
    const after = await Promise.all(seqs.map(async (s) => [await f.job({ maps: String(s) }), (await f.row(s)).version] as const));
    expect(after).toEqual(before);
  });

  it("a call that makes maps writes no map that was there: a course's first map, a second map by hand, setter maps and applyToCourses leave every job and token", async () => {
    const tpl = await f.t.db.mapTemplate.findFirstOrThrow({ where: { eventId: f.t.eventId, name: "Furnished" } });
    // The new courses first: their controls are on All controls from here on.
    const yellow = await f.course("Gul");
    const white = await f.course("Vit");
    const seqs = (await f.t.db.courseMap.findMany({ where: { eventId: f.t.eventId }, orderBy: { seq: "asc" } })).map((m) => m.seq);
    expect(seqs).toHaveLength(3);
    const state = () => Promise.all(seqs.map(async (s) => [await f.job({ maps: String(s) }), (await f.row(s)).version, await f.frozen(s), JSON.stringify((await f.row(s)).layout)] as const));
    const before = await state();
    expect((await f.caller.layout.autoSheets({ courseId: yellow.seq })).createdSheets).toHaveLength(1);
    await f.caller.courseMap.create({ kind: "course", courseId: yellow.seq, templateId: null, name: "Gul, extra" });
    expect((await f.caller.layout.setterMaps({ groups: 2 })).sheets).toHaveLength(2);
    expect(await f.caller.mapTemplate.applyToCourses({ templateId: tpl.seq, courseIds: [white.seq] })).toMatchObject({ created: 1, updated: 0 });
    expect(await f.t.db.courseMap.count({ where: { eventId: f.t.eventId } })).toBe(8);
    expect(await state()).toEqual(before);
  });
});

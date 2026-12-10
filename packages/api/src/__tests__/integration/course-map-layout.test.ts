/**
 * `course_maps.layout` (slice K, K4a; docs/course-maps.md "Data model", "API"; docs/course-print.md §5; K4b: §8.5): the
 * column, the read rule (a flat row is read from `layout` alone, a legacy row as before), the whole-layout form of
 * `courseMap.saveLayout`, what a flat row refuses, and that a row made flat prints what it printed before.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CourseMapLayout, STANDARD_PRINT_SCALES, defaultMapAppearance, defaultTemplateSettings, storedLayoutOf } from "@oxygen/shared";
import { buildPrintJob } from "../../course-maps/routes.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

const fixture = resolve(__dirname, "../../../../../e2e/test.ocd");

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
/** The fixture's rows: a course sheet with every part of a legacy merge, the all-controls sheet, a setter map with names. */
let courseSeq: number;
let templateSeq: number;
let sheet: { course: number; all: number; setter: number };
let h21Seq: number;
/** The event of "Layout mode's first write" below: one row of every legacy shape, none written before that block. */
let first: TestEventContext;

const settings = {
  printMarginMm: 3,
  mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
  appearance: defaultMapAppearance,
};

/** A template with objects of its own (an image among them), symbol sizes of its own and a block. */
const own = { id: "own", anchor: "page" as const, kind: "rectangle" as const, x: 30, y: 200, width: 40, height: 20, fillMode: "whiteout" as const };

beforeAll(async () => {
  ctx = await createTestEvent("course_map_layout");
  caller = makeCaller(ctx.event);
  const db = ctx.db;
  const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`layout-${randomBytes(4).toString("hex")}`)]);
  await applyEventMap(db, ctx.eventId, "test.ocd", bytes);
  clearEventDocumentCaches();
  const png = await sharp({ create: { width: 4, height: 2, channels: 4, background: "#00a000" } }).png().toBuffer();
  const logo = Number((await db.graphic.create({ data: { eventId: ctx.eventId, name: "logo.png", mime: "image/png", data: png, sizeBytes: png.length } })).id);
  const mk = (codes: string, xpos: number, ypos: number, extra: Record<string, unknown> = {}) => db.control.create({ data: { eventId: ctx.eventId, codes, xpos, ypos, ...extra } });
  const c31 = await mk("31", -80, 0, { name: "Stenen", description: { d: "2.004" } });
  const c32 = await mk("32", -60, 15, { name: "Höjden" });
  await mk("33", -50, -20);
  await mk("", -95, -10, { status: "start" });
  await mk("", -55, 30, { status: "finish" });
  const template = await db.mapTemplate.create({
    data: {
      eventId: ctx.eventId,
      name: "A4 with furniture",
      printScale: 10000,
      settings: { ...settings, appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } },
      objects: [
        { id: "title", anchor: "page", kind: "text", x: 12, y: 284, text: "{event} · {course} · {scale}", fontSizeMm: 5, color: "#000000" },
        { id: "logo", anchor: "page", kind: "image", graphicId: logo, x: 12, y: 260, width: 20, height: 10 },
      ],
    },
  });
  templateSeq = template.seq;
  const blue = await db.course.create({
    data: { eventId: ctx.eventId, name: "Blå", lengthM: 2300, climbM: 45, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } },
  });
  courseSeq = blue.seq;
  const overrides = { printScale: 7500, mapFrame: { x: 10, y: 30, width: 190, height: 250 }, description: { x: 20, cellSizeMm: 5 } };
  const rows = [
    await db.courseMap.create({ data: { eventId: ctx.eventId, name: "Blå", kind: "course", courseId: blue.id, templateId: template.id, windowCenter: { x: -70, y: 5 }, overrides, objects: [own] } }),
    await db.courseMap.create({ data: { eventId: ctx.eventId, name: "Alla", kind: "all_controls", templateId: template.id, overrides: { printScale: 7500 }, objects: [own] } }),
    await db.courseMap.create({
      data: { eventId: ctx.eventId, name: "Utsättare 1", kind: "setter", templateId: template.id, props: { setter: 1, controlIds: [c31.id, c32.id] }, overrides: { controlNames: true, description: { cellSizeMm: 5 } } },
    }),
  ];
  sheet = { course: rows[0].seq, all: rows[1].seq, setter: rows[2].seq };
  h21Seq = (await caller.class.create({ name: "H21", courseId: blue.seq })).id;
}, 120_000);

const rowOf = (seq: number) => ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq } });
const listed = async (seq: number) => (await caller.courseMap.list()).find((m) => m.seq === seq)!;
/** The sheets `maps.pdf` composes for a selection, as JSON (what a print host reads, course-print.md §8.5). */
async function printed(query: Record<string, string>) {
  const event = await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
  return JSON.parse(JSON.stringify((await buildPrintJob(ctx.db, event, query, { graphicBytes: false })).job)) as { sheets: unknown[]; graphics: unknown[] };
}
/** The row's resolved document as its own layout, written straight to the column (nothing writes `layout` through the API before `saveLayout`'s new form). */
async function writeFlat(seq: number, change: (layout: CourseMapLayout) => CourseMapLayout = (l) => l): Promise<CourseMapLayout> {
  const layout = change(storedLayoutOf((await listed(seq)).resolved!.document));
  await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq }, data: { layout: JSON.parse(JSON.stringify(layout)) } });
  return layout;
}
/**
 * An older map, as rows were made before the server wrote every new map with its own layout (K7b): a course's map
 * read from a template, `layout` NULL. No procedure makes one any more, so the fixture writes the row. `template`
 * names one of the event's templates by seq, `null` leaves the row without (it cannot print); omitted, the fixture's.
 */
async function legacyRow(template: number | null = templateSeq, name = "Older map"): Promise<{ seq: number }> {
  const course = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: courseSeq } });
  const templateId = template === null ? null : (await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: template } })).id;
  return ctx.db.courseMap.create({ data: { eventId: ctx.eventId, name, kind: "course", courseId: course.id, templateId } });
}
/** One of the event's templates, written as a row (the template procedures refuse since K7b), and its removal. */
const plainTemplate = (name: string) => ctx.db.mapTemplate.create({ data: { eventId: ctx.eventId, name, printScale: 10000, settings, objects: [] } });
const dropTemplate = (seq: number) => ctx.db.mapTemplate.deleteMany({ where: { eventId: ctx.eventId, seq } });
const writeLegacy = (seq: number) => ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "event_id" = ${ctx.eventId} AND "seq" = ${seq}`);

afterAll(async () => {
  await ctx.cleanup();
  await first?.cleanup();
  await disconnect();
});

describe("the column (migration 20261209120000_course_maps_layout)", () => {
  it("is null on a new row, takes an object, and refuses a JSON null, an array and a string", async () => {
    const template = await plainTemplate("Column");
    const made = await legacyRow(template.seq);
    const row = () => ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: made.seq } });
    expect((await row()).layout).toBeNull();
    const id = (await row()).id;
    const set = (json: string) => ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = '${json}'::jsonb WHERE "id" = '${id}'::uuid`);
    await set('{"paper":"A4"}');
    expect((await row()).layout).toEqual({ paper: "A4" });
    for (const bad of ["null", "[]", '"A4"']) await expect(set(bad), bad).rejects.toThrow(/course_maps_layout_check/);
    await ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "id" = '${id}'::uuid`);
    expect((await row()).layout).toBeNull();
    await caller.courseMap.delete({ id: made.seq });
    await dropTemplate(template.seq);
  });
});

describe("the reads carry the layout and follow the read rule (course-layout.md §1; course-print.md §5)", () => {
  it("a legacy row answers layout: null; a flat row its layout, resolved from it alone, by list, get, resolveSheet and the print job", async () => {
    const before = { list: await listed(sheet.course), sheet: await caller.courseMap.resolveSheet({ seq: sheet.course }), job: await printed({ maps: String(sheet.course) }) };
    expect(before.list.layout).toBeNull();
    expect(before.sheet.sheet!.layout).toBeNull();
    expect((await caller.courseMap.get({ seq: sheet.course })).layout).toBeNull();
    // The merge the row has: the template's furniture and sizes, the row's scale, frame, block and own object.
    expect(before.list.resolved!.document).toMatchObject({ printScale: 7500, mapFrame: { x: 10, y: 30 }, description: { x: 20, y: 12, cellSizeMm: 5 }, appearance: { circleRadiusMm: 3 } });
    expect(before.list.resolved!.document.objects.map((o) => o.id)).toEqual(["title", "logo", "own"]);

    const layout = await writeFlat(sheet.course);
    expect(layout.appearance).toEqual({ ...defaultMapAppearance, circleRadiusMm: 3 });
    const after = { list: await listed(sheet.course), sheet: await caller.courseMap.resolveSheet({ seq: sheet.course }), job: await printed({ maps: String(sheet.course) }) };
    expect(after.list.layout).toEqual(layout);
    expect(after.sheet.sheet!.layout).toEqual(layout);
    expect((await caller.courseMap.get({ seq: sheet.course })).layout).toEqual(layout);
    // The same document, window, page and printed sheet as the merge gave.
    expect(after.list.resolved).toEqual(before.list.resolved);
    expect(after.list.validation).toEqual(before.list.validation);
    expect({ ...after.sheet, sheet: null }).toEqual({ ...before.sheet, sheet: null });
    expect(after.job).toEqual(before.job);
    // The legacy columns are still answered as stored: nothing reads them, the anchor stays.
    expect(after.list).toMatchObject({ templateId: templateSeq, overrides: before.list.overrides, objects: before.list.objects });
  });

  it("a flat row follows neither its template nor its legacy columns; a legacy row beside it does", async () => {
    const flat = await listed(sheet.course);
    const legacyBefore = await listed(sheet.all);
    const template = await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: templateSeq } });
    const id = (await rowOf(sheet.course)).id;
    try {
      await ctx.db.mapTemplate.update({ where: { id: template.id }, data: { paper: "A3", objects: [] } });
      await ctx.db.courseMap.update({ where: { id }, data: { overrides: { printScale: 15000 }, objects: [] } });
      expect((await listed(sheet.course)).resolved).toEqual(flat.resolved);
      const legacy = await listed(sheet.all);
      expect(legacy.resolved!.document.paper).toBe("A3");
      expect(legacy.resolved!.document.objects.map((o) => o.id)).toEqual(["own"]);
    } finally {
      await ctx.db.mapTemplate.update({ where: { id: template.id }, data: { paper: "A4", objects: template.objects as object[] } });
      await ctx.db.courseMap.update({ where: { id }, data: { overrides: flat.overrides, objects: flat.objects } });
    }
    expect((await listed(sheet.all)).resolved).toEqual(legacyBefore.resolved);
  });

  it("a flat row without a template lists, validates and prints; Layout mode's read still needs the template row; a legacy one is template_missing", async () => {
    const before = { list: await listed(sheet.course), job: await printed({ maps: String(sheet.course) }) };
    const id = (await rowOf(sheet.course)).id;
    const templateId = (await rowOf(sheet.course)).templateId;
    try {
      await ctx.db.courseMap.update({ where: { id }, data: { templateId: null } });
      const bare = await listed(sheet.course);
      expect(bare.template).toBeNull();
      expect(bare.resolved).toEqual(before.list.resolved);
      expect(bare.validation.issues.map((i) => i.code)).not.toContain("template_missing");
      expect(await printed({ maps: String(sheet.course) })).toEqual(before.job);
      await expect(caller.courseMap.resolveSheet({ seq: sheet.course })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      // It still counts among its course's sheets for another sheet's "outside every sheet" check.
      const second = await legacyRow(templateSeq, "Blå 2");
      expect((await caller.courseMap.resolveSheet({ seq: second.seq })).windows).toHaveLength(2);
      await writeLegacy(sheet.course);
      expect((await listed(sheet.course)).validation.issues.map((i) => i.code)).toEqual(["template_missing"]);
      expect((await caller.courseMap.resolveSheet({ seq: second.seq })).windows).toHaveLength(1);
      await caller.courseMap.delete({ id: second.seq });
    } finally {
      await ctx.db.courseMap.update({ where: { id }, data: { templateId } });
    }
    expect((await listed(sheet.course)).resolved).toEqual(before.list.resolved);
  });

  it("the all-controls sheet, a setter map with names and a class's print of a flat course sheet are what they were", async () => {
    await writeLegacy(sheet.course);
    const before = {
      all: await printed({ maps: String(sheet.all) }),
      setter: await printed({ maps: String(sheet.setter) }),
      cls: await printed({ classes: String(h21Seq) }),
    };
    expect(JSON.stringify(before.setter)).toContain('"controlNames":true');
    await writeFlat(sheet.course);
    await writeFlat(sheet.all);
    await writeFlat(sheet.setter);
    // Show names of a flat setter map is its props' (the legacy overrides are not read).
    expect(JSON.stringify(await printed({ maps: String(sheet.setter) }))).not.toContain('"controlNames":true');
    const setter = await rowOf(sheet.setter);
    await ctx.db.courseMap.update({ where: { id: setter.id }, data: { props: { ...(setter.props as object), controlNames: true } } });
    expect(await printed({ maps: String(sheet.all) })).toEqual(before.all);
    expect(await printed({ maps: String(sheet.setter) })).toEqual(before.setter);
    expect(await printed({ classes: String(h21Seq) })).toEqual(before.cls);
    // A class's template and scale do not reach a flat course sheet (course-layout.md §6): the class print keeps the sheet's own.
    const cls = await ctx.db.class.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: h21Seq } });
    await ctx.db.class.update({ where: { id: cls.id }, data: { printScale: 4000 } });
    try {
      expect(await printed({ classes: String(h21Seq) })).toEqual(before.cls);
      await writeLegacy(sheet.course);
      expect(await printed({ classes: String(h21Seq) })).not.toEqual(before.cls);
    } finally {
      await ctx.db.class.update({ where: { id: cls.id }, data: { printScale: null } });
    }
    for (const seq of [sheet.all, sheet.setter]) await writeLegacy(seq);
    await ctx.db.courseMap.update({ where: { id: setter.id }, data: { props: setter.props as object } });
  });
});

describe("courseMap.saveLayout, the whole-layout form (course-maps.md API; course-layout.md §2)", () => {
  /** What Layout mode sends for a map: its resolved document without the symbol sizes. */
  const inputOf = async (seq: number) => {
    const { appearance: _sizes, ...layout } = (await listed(seq)).resolved!.document;
    return layout;
  };
  const columns = async (seq: number) => {
    const row = await rowOf(seq);
    return { templateId: row.templateId, overrides: JSON.stringify(row.overrides), objects: JSON.stringify(row.objects) };
  };

  it("makes a legacy row flat without changing what it prints: a course sheet, the all-controls sheet, a setter map with names, a class's print", async () => {
    const selections: Record<string, string>[] = [{ maps: String(sheet.course) }, { maps: String(sheet.all) }, { maps: String(sheet.setter) }, { classes: String(h21Seq) }];
    const before = { jobs: await Promise.all(selections.map(printed)), list: await caller.courseMap.list(), columns: await Promise.all([sheet.course, sheet.all, sheet.setter].map(columns)) };
    for (const seq of [sheet.course, sheet.all, sheet.setter]) {
      const was = before.list.find((m) => m.seq === seq)!;
      const saved = await caller.courseMap.saveLayout({ id: seq, layout: await inputOf(seq), windowCenter: was.windowCenter, baseVersion: was.version });
      const row = await rowOf(seq);
      expect(saved).toEqual({ ok: true, version: row.version.toString() });
      expect(saved.version).not.toBe(was.version);
      // The template's own symbol sizes come along (they are not the defaults); the client did not send them.
      expect(row.layout).toEqual({ ...(await inputOf(seq)), appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } });
    }
    // Nothing else of the row is written: the anchor and the legacy columns are byte for byte what they were.
    expect(await Promise.all([sheet.course, sheet.all, sheet.setter].map(columns))).toEqual(before.columns);
    // Show names moved with the row: the client omitted the flag, so the legacy override carried over to props.
    expect((await rowOf(sheet.setter)).props).toMatchObject({ setter: 1, controlNames: true });
    expect((await rowOf(sheet.course)).props).toEqual({});
    expect(await Promise.all(selections.map(printed))).toEqual(before.jobs);
    const after = await caller.courseMap.list();
    expect(after.map((m) => m.resolved)).toEqual(before.list.map((m) => m.resolved));
    expect(after.every((m) => m.layout !== null)).toBe(true);
    // A template edit no longer reaches them.
    const template = await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: templateSeq } });
    await ctx.db.mapTemplate.update({ where: { id: template.id }, data: { objects: [], printScale: 4000, settings: { ...settings, appearance: { ...defaultMapAppearance, lineWidthMm: 1 } } } });
    expect(await Promise.all(selections.map(printed))).toEqual(before.jobs);
    await ctx.db.mapTemplate.update({ where: { id: template.id }, data: { objects: template.objects as object[], printScale: template.printScale, settings: template.settings as object } });
  });

  it("a flat row takes the layout it is given: paper, scale, frame, block, objects, a null centre; its sizes stay its own", async () => {
    const was = await listed(sheet.course);
    const layout = {
      ...(await inputOf(sheet.course)),
      paper: "custom" as const,
      paperWidthMm: 300,
      paperHeightMm: 400,
      orientation: "landscape" as const,
      printScale: 5000,
      printMarginMm: 5,
      mapFrame: { x: 6, y: 6, width: 280, height: 380 },
      description: { visible: false, x: 1, y: 2, cellSizeMm: 7 },
      objects: [{ ...own, id: "only" }],
    };
    // A client cannot set the sizes: the key is stripped.
    await caller.courseMap.saveLayout({ id: sheet.course, layout: { ...layout, appearance: { ...defaultMapAppearance, circleRadiusMm: 9 } } as typeof layout, windowCenter: null, controlNames: true });
    const row = await rowOf(sheet.course);
    expect(row.layout).toEqual({ ...layout, appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } });
    expect(row.windowCenter).toBeNull();
    // Show names is a setter map's: a course sheet's props are not touched.
    expect(row.props).toEqual({});
    const now = await listed(sheet.course);
    expect(now.resolved!.document).toEqual({ ...layout, appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } });
    expect(now.windowCenter).toBeNull();
    expect(now.overrides).toEqual(was.overrides);
    // Custom paper needs its size.
    const { paperWidthMm: _w, ...noWidth } = layout;
    await expect(caller.courseMap.saveLayout({ id: sheet.course, layout: noWidth, windowCenter: null })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Back to what it was, for the tests below.
    await caller.courseMap.saveLayout({ id: sheet.course, layout: (({ appearance: _a, ...l }) => l)(was.layout!), windowCenter: was.windowCenter });
    expect((await listed(sheet.course)).resolved).toEqual(was.resolved);
  });

  it("Show names of a flat setter map: set, cleared and kept by the flag", async () => {
    const layout = await inputOf(sheet.setter);
    const names = async () => (await rowOf(sheet.setter)).props as { controlNames?: boolean };
    await caller.courseMap.saveLayout({ id: sheet.setter, layout, windowCenter: null, controlNames: false });
    expect(await names()).toEqual({ setter: 1, controlIds: expect.any(Array) });
    expect(JSON.stringify(await printed({ maps: String(sheet.setter) }))).not.toContain('"controlNames":true');
    await caller.courseMap.saveLayout({ id: sheet.setter, layout, windowCenter: null });
    expect((await names()).controlNames).toBeUndefined();
    await caller.courseMap.saveLayout({ id: sheet.setter, layout, windowCenter: null, controlNames: true });
    expect((await names()).controlNames).toBe(true);
    await caller.courseMap.saveLayout({ id: sheet.setter, layout, windowCenter: null });
    expect((await names()).controlNames).toBe(true);
    // The legacy override is as it was: nothing reads or writes it on a flat row.
    expect((await rowOf(sheet.setter)).overrides).toMatchObject({ controlNames: true });
  });

  it("a template with the default sizes leaves none in the layout", async () => {
    const template = await plainTemplate("Plain");
    const made = await legacyRow(template.seq);
    await caller.courseMap.saveLayout({ id: made.seq, layout: await inputOf(made.seq), windowCenter: null });
    expect((await rowOf(made.seq)).layout).not.toHaveProperty("appearance");
    expect((await listed(made.seq)).resolved!.document.appearance).toEqual(defaultMapAppearance);
    await caller.courseMap.delete({ id: made.seq });
    await dropTemplate(template.seq);
  });

  it("refuses: a stale token (CONFLICT with the row), today's input on a flat row (CONFLICT, the client reloads), a row without a template (PRECONDITION_FAILED); nothing is written", async () => {
    const was = await rowOf(sheet.course);
    const layout = { ...(await inputOf(sheet.course)), printScale: 4000 };
    const data = (extra: object = {}) => expect.objectContaining({ data: expect.objectContaining({ kind: "sheet", id: sheet.course, version: was.version.toString(), differing: null, ...extra }) });
    await expect(caller.courseMap.saveLayout({ id: sheet.course, layout, windowCenter: null, baseVersion: "1" })).rejects.toMatchObject({
      code: "CONFLICT",
      cause: data({ current: expect.objectContaining({ layout: was.layout }) }),
    });
    await expect(
      caller.courseMap.saveLayout({ id: sheet.course, windowCenter: { x: 0, y: 0 }, printScale: 4000, description: { visible: true, x: 1, y: 1, cellSizeMm: 6 }, objects: [], baseVersion: was.version.toString() }),
    ).rejects.toMatchObject({ code: "CONFLICT", cause: data() });
    await expect(caller.courseMap.saveLayout({ id: sheet.course, windowCenter: { x: 0, y: 0 }, printScale: 4000, description: { visible: true, x: 1, y: 1, cellSizeMm: 6 }, objects: [] })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await rowOf(sheet.course)).toEqual(was);

    // The anchor rule: a row keeps a template until the legacy columns go, so a whole layout is not saved onto a row without one.
    const bare = await legacyRow(null);
    const untouched = await rowOf(bare.seq);
    await expect(caller.courseMap.saveLayout({ id: bare.seq, layout, windowCenter: null })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await rowOf(bare.seq)).toEqual(untouched);
    await caller.courseMap.delete({ id: bare.seq });
    await expect(caller.courseMap.saveLayout({ id: 999_999, layout, windowCenter: null })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("an input with a layout that does not validate is refused, not saved as fields, even when it carries the fields too", async () => {
    const made = await legacyRow();
    const was = await rowOf(made.seq);
    const { paperWidthMm: _w, ...layout } = { ...(await inputOf(made.seq)), paper: "custom" as const, paperWidthMm: 300, paperHeightMm: 400 };
    const mixed = { id: made.seq, layout, windowCenter: { x: 1, y: 2 }, printScale: 5000, description: { visible: true, x: 1, y: 1, cellSizeMm: 6 }, objects: [own] };
    await expect(caller.courseMap.saveLayout(mixed as unknown as Parameters<typeof caller.courseMap.saveLayout>[0])).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await rowOf(made.seq)).toEqual(was);
    await caller.courseMap.delete({ id: made.seq });
  });

  it("today's input still writes a legacy row as before", async () => {
    const made = await legacyRow();
    await caller.courseMap.saveLayout({ id: made.seq, windowCenter: { x: 1, y: 2 }, printScale: 5000, description: { visible: true, x: 1, y: 1, cellSizeMm: 6 }, objects: [own] });
    expect(await rowOf(made.seq)).toMatchObject({ layout: null, windowCenter: { x: 1, y: 2 }, overrides: { printScale: 5000, description: { visible: true, x: 1, y: 1, cellSizeMm: 6 } }, objects: [own] });
    await caller.courseMap.delete({ id: made.seq });
  });
});

describe("courseMap.update on a flat row (course-maps.md API)", () => {
  it("refuses templateId (a value or null), overrides and objects with CONFLICT and writes nothing; name, order and window centre go through", async () => {
    const was = await rowOf(sheet.course);
    expect(was.layout).not.toBeNull();
    for (const field of [{ templateId: templateSeq }, { templateId: null }, { overrides: { printScale: 4000 } }, { objects: [] }]) {
      await expect(caller.courseMap.update({ id: sheet.course, name: "Not written", ...field }), JSON.stringify(field)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining(Object.keys(field)[0]) });
    }
    expect(await rowOf(sheet.course)).toEqual(was);
    const renamed = await caller.courseMap.update({ id: sheet.course, name: "Blå, flat", sortOrder: 3, windowCenter: { x: -71, y: 6 }, baseVersion: was.version.toString() });
    expect(renamed).toMatchObject({ name: "Blå, flat", sortOrder: 3, windowCenter: { x: -71, y: 6 }, layout: was.layout });
    expect(await rowOf(sheet.course)).toMatchObject({ layout: was.layout, templateId: was.templateId, overrides: was.overrides, objects: was.objects });
    // A stale token is still the version conflict, with the row's layout in it.
    await expect(caller.courseMap.update({ id: sheet.course, name: "Stale", baseVersion: was.version.toString() })).rejects.toMatchObject({
      code: "CONFLICT",
      cause: expect.objectContaining({ data: expect.objectContaining({ kind: "sheet", current: expect.objectContaining({ layout: was.layout }) }) }),
    });
    await caller.courseMap.update({ id: sheet.course, name: was.name, sortOrder: was.sortOrder, windowCenter: was.windowCenter as { x: number; y: number } });
  });

  it("a legacy row takes a template, overrides and objects as before; its template is not removed (K7b)", async () => {
    const made = await legacyRow();
    const other = await plainTemplate("Another page");
    await expect(caller.courseMap.update({ id: made.seq, templateId: other.seq, overrides: { printScale: 4000 }, objects: [own] })).resolves.toMatchObject({ templateId: other.id, overrides: { printScale: 4000 }, objects: [own], layout: null });
    // No write takes a map's template away: an older map could not be read without it. Nothing of the call is written.
    const before = await rowOf(made.seq);
    await expect(caller.courseMap.update({ id: made.seq, templateId: null, name: "Bare" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await rowOf(made.seq)).toMatchObject({ templateId: other.id, name: before.name, version: before.version });
    await caller.courseMap.delete({ id: made.seq });
    await dropTemplate(other.seq);
  });
});

describe("Recalculate and the setter-map writers on a flat row (course-layout.md §6, §8)", () => {
  const inputOf = async (seq: number) => (({ appearance: _a, ...l }) => l)((await listed(seq)).resolved!.document);
  const spot = defaultTemplateSettings({ width: 210, height: 297 }, 3).description;

  it("Recalculate refits a flat all-controls sheet in its own layout: a standard scale, the block on the standard spot, centred; no template is read, made or re-pointed", async () => {
    const layout = { ...(await inputOf(sheet.all)), printScale: 15000, description: { visible: false, x: 20, y: 200, cellSizeMm: 5 } };
    await caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter: { x: 400, y: 400 } });
    const was = await rowOf(sheet.all);
    const templates = await ctx.db.mapTemplate.count({ where: { eventId: ctx.eventId } });
    const r = await caller.layout.recalculateSheet({ sheet: sheet.all });
    const row = await rowOf(sheet.all);
    expect(r).toEqual({ seq: sheet.all, version: row.version.toString(), templateSeq: templateSeq, createdTemplate: null });
    expect(row.version).not.toBe(was.version);
    const now = row.layout as unknown as CourseMapLayout;
    // The fixture's sites span 45 × 50 map mm at 1:7 500: they fit A4 portrait at the largest standard scale.
    expect(now).toEqual({ ...(was.layout as object), printScale: 4000, description: { visible: false, x: spot.x, y: spot.y, cellSizeMm: 5 } });
    expect(STANDARD_PRINT_SCALES).toContain(now.printScale);
    expect(row.windowCenter).toBeNull();
    expect({ templateId: row.templateId, overrides: row.overrides, objects: row.objects }).toEqual({ templateId: was.templateId, overrides: was.overrides, objects: was.objects });
    expect(await ctx.db.mapTemplate.count({ where: { eventId: ctx.eventId } })).toBe(templates);
    // What it prints is that layout.
    expect((await listed(sheet.all)).resolved!.document).toMatchObject({ printScale: 4000, description: { visible: false, x: spot.x, y: spot.y } });
  });

  it("Recalculate refits a flat setter map to its group and keeps its props; a flat course sheet is refused as a legacy one is", async () => {
    await caller.courseMap.saveLayout({ id: sheet.setter, layout: { ...(await inputOf(sheet.setter)), printScale: 15000 }, windowCenter: { x: 1, y: 1 }, controlNames: true });
    const was = await rowOf(sheet.setter);
    const r = await caller.layout.recalculateSheet({ sheet: sheet.setter });
    expect(r).toMatchObject({ seq: sheet.setter, templateSeq, createdTemplate: null });
    const row = await rowOf(sheet.setter);
    expect(row.layout).toMatchObject({ printScale: 4000, description: { x: spot.x, y: spot.y, cellSizeMm: (was.layout as unknown as CourseMapLayout).description.cellSizeMm } });
    expect(row.windowCenter).toBeNull();
    expect(row.props).toEqual(was.props);
    await expect(caller.layout.recalculateSheet({ sheet: sheet.course })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("Show names survives a regeneration by the row's form, and a move or an adoption keeps it on a flat setter map", async () => {
    const id = (await rowOf(sheet.setter)).id;
    // A flat row without the key: its legacy override (still true) is not read, so the new maps show no names.
    await caller.courseMap.saveLayout({ id: sheet.setter, layout: await inputOf(sheet.setter), windowCenter: null, controlNames: false });
    expect((await rowOf(sheet.setter)).overrides).toMatchObject({ controlNames: true });
    let made = await caller.layout.setterMaps({ groups: 1 });
    // A made map has its own layout (K7b): Show names would be in its props, and its older columns are empty.
    expect(await rowOf(made.sheets[0].seq)).toMatchObject({ overrides: {}, objects: [] });
    expect((await rowOf(made.sheets[0].seq)).props).not.toHaveProperty("controlNames");
    expect(await ctx.db.courseMap.count({ where: { id } })).toBe(0);
    // A flat row with the key in props and none in its legacy overrides: the new maps show names.
    await caller.courseMap.saveLayout({ id: made.sheets[0].seq, layout: await inputOf(made.sheets[0].seq), windowCenter: null, controlNames: true });
    expect(await rowOf(made.sheets[0].seq)).toMatchObject({ props: { controlNames: true } });
    expect((await rowOf(made.sheets[0].seq)).overrides).not.toHaveProperty("controlNames");
    made = await caller.layout.setterMaps({ groups: 2 });
    for (const s of made.sheets) expect(await rowOf(s.seq)).toMatchObject({ props: { controlNames: true }, overrides: {} });

    // A control moves between them.
    const [a, b] = made.sheets;
    await caller.layout.moveToSetter({ controlId: a.controls[0], sheet: b.seq });
    for (const s of made.sheets) expect((await rowOf(s.seq)).props, `setter ${s.setter}`).toMatchObject({ setter: s.setter, controlNames: true });
    expect(((await rowOf(b.seq)).props as { controlIds: string[] }).controlIds).toHaveLength(b.controls.length + 1);
    // A control added afterwards is adopted by the nearest map; the map keeps its names.
    await ctx.db.control.create({ data: { eventId: ctx.eventId, codes: "34", xpos: -58, ypos: 14 } });
    const adopted = await caller.layout.adoptToSetters({});
    expect(adopted.sheets).toHaveLength(1);
    expect((await rowOf(adopted.sheets[0].seq)).props).toMatchObject({ controlNames: true });
    expect(JSON.stringify(await printed({ setter: "1" }))).toContain('"controlNames":true');
  });
});

describe("moved numbers of the all-controls map (K12; course-layout.md §8 \"Moved numbers\", course-print.md §5.1)", () => {
  type Offsets = Record<string, { dx: number; dy: number }>;
  const inputOf = async (seq: number) => (({ appearance: _a, ...l }) => l)((await listed(seq)).resolved!.document);
  const centreOf = async (seq: number) => (await rowOf(seq)).windowCenter as { x: number; y: number } | null;
  const uuidOf = async (codes: string) => (await ctx.db.control.findFirstOrThrow({ where: { eventId: ctx.eventId, codes } })).id;
  const stored = async (seq: number) => ((await rowOf(seq)).props as { labelOffsets?: Offsets }).labelOffsets;
  const read = async (seq: number) => (await caller.courseMap.resolveSheet({ seq })).sheet!.labelOffsets;
  const inJob = async (seq: number) => ((await printed({ maps: String(seq) })).sheets[0] as { course: { viewOptions: { labelOffsets?: Offsets } } }).course.viewOptions.labelOffsets;
  const moved = { "31": { dx: -4, dy: 2.5 }, "33": { dx: 0, dy: -6 } };

  it("saved by public control id, stored by uuid, read back and in the print job; omitted keeps it, a new record replaces it, {} drops the key", async () => {
    const layout = await inputOf(sheet.all);
    const windowCenter = await centreOf(sheet.all);
    const before = await printed({ maps: String(sheet.all) });
    expect(await stored(sheet.all)).toBeUndefined();
    expect(await read(sheet.all)).toEqual({});
    const [c31, c33] = [await uuidOf("31"), await uuidOf("33")];

    // An id that names no control of the event is left out, not refused.
    const saved = await caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter, labelOffsets: { ...moved, "999999": { dx: 1, dy: 1 } } });
    expect((await rowOf(sheet.all)).version.toString()).toBe(saved.version);
    expect((await rowOf(sheet.all)).props).toEqual({ labelOffsets: { [c31]: moved["31"], [c33]: moved["33"] } });
    expect(await read(sheet.all)).toEqual(moved);
    expect(await inJob(sheet.all)).toEqual({ [c31]: moved["31"], [c33]: moved["33"] });
    // Nothing else of the job moved.
    const after = await printed({ maps: String(sheet.all) });
    const without = JSON.parse(JSON.stringify(after)) as { sheets: { course: { viewOptions: { labelOffsets?: Offsets } } }[] };
    delete without.sheets[0].course.viewOptions.labelOffsets;
    expect(without).toEqual(before);

    // Omitted: the record stays, whatever else the save changes.
    await caller.courseMap.saveLayout({ id: sheet.all, layout: { ...layout, printScale: 5000 }, windowCenter });
    expect(await read(sheet.all)).toEqual(moved);
    // Given: the whole record is replaced.
    await caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter, labelOffsets: { "33": { dx: 2, dy: 2 } } });
    expect(await stored(sheet.all)).toEqual({ [c33]: { dx: 2, dy: 2 } });
    // What the read answers, sent back, changes nothing.
    await caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter, labelOffsets: await read(sheet.all) });
    expect(await stored(sheet.all)).toEqual({ [c33]: { dx: 2, dy: 2 } });
    // {}: no key, and the job is the one from before.
    await caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter, labelOffsets: {} });
    expect((await rowOf(sheet.all)).props).toEqual({});
    expect(await read(sheet.all)).toEqual({});
    expect(await printed({ maps: String(sheet.all) })).toEqual(before);
  });

  it("an older all-controls map takes the record with its first whole-layout save; a control without a code is named by its seq", async () => {
    await writeLegacy(sheet.all);
    const start = await ctx.db.control.findFirstOrThrow({ where: { eventId: ctx.eventId, status: "start" } });
    const c32 = await uuidOf("32");
    await caller.courseMap.saveLayout({ id: sheet.all, layout: await inputOf(sheet.all), windowCenter: await centreOf(sheet.all), labelOffsets: { "32": { dx: 3, dy: 3 }, [String(start.seq)]: { dx: 1, dy: 0 } } });
    const row = await rowOf(sheet.all);
    expect(row.layout).not.toBeNull();
    expect(row.props).toEqual({ labelOffsets: { [c32]: { dx: 3, dy: 3 }, [start.id]: { dx: 1, dy: 0 } } });
    expect(await read(sheet.all)).toEqual({ "32": { dx: 3, dy: 3 }, [String(start.seq)]: { dx: 1, dy: 0 } });
    // A removed control's entry is no longer answered, and the next save that sends the record drops it.
    await ctx.db.control.update({ where: { id: c32 }, data: { removed: true } });
    try {
      expect(await read(sheet.all)).toEqual({ [String(start.seq)]: { dx: 1, dy: 0 } });
      expect(await inJob(sheet.all)).toEqual({ [start.id]: { dx: 1, dy: 0 } });
    } finally {
      await ctx.db.control.update({ where: { id: c32 }, data: { removed: false } });
    }
    await caller.courseMap.saveLayout({ id: sheet.all, layout: await inputOf(sheet.all), windowCenter: await centreOf(sheet.all), labelOffsets: {} });
  });

  it("an older setter map's first whole-layout save takes the record beside its group and carries Show names over; unreadable props ignore the field", async () => {
    const template = await ctx.db.mapTemplate.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: templateSeq } });
    const [c31, c32] = [await uuidOf("31"), await uuidOf("32")];
    const older = await ctx.db.courseMap.create({
      data: { eventId: ctx.eventId, name: "Äldre utsättare", kind: "setter", templateId: template.id, props: { setter: 9, controlIds: [c31, c32] }, overrides: { controlNames: true, description: { cellSizeMm: 5 } } },
    });
    try {
      await caller.courseMap.saveLayout({ id: older.seq, layout: await inputOf(older.seq), windowCenter: null, labelOffsets: { "31": moved["31"] } });
      const row = await rowOf(older.seq);
      expect(row.layout).not.toBeNull();
      expect(row.props).toEqual({ setter: 9, controlIds: [c31, c32], controlNames: true, labelOffsets: { [c31]: moved["31"] } });
      expect(await inJob(older.seq)).toEqual({ [c31]: moved["31"] });
      // Props that are not a setter map's: the save goes through and stores no record.
      await ctx.db.courseMap.update({ where: { id: older.id }, data: { props: { broken: true } } });
      await caller.courseMap.saveLayout({ id: older.seq, layout: await inputOf(older.seq), windowCenter: null, labelOffsets: { "31": moved["31"] } });
      expect((await rowOf(older.seq)).props).toEqual({ broken: true });
    } finally {
      await ctx.db.courseMap.delete({ where: { id: older.id } });
    }
  });

  it("refuses a stale token and an offset out of bounds and writes nothing; a course's map ignores the field", async () => {
    const layout = await inputOf(sheet.all);
    await caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter: null, labelOffsets: moved });
    const was = await rowOf(sheet.all);
    await expect(caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter: null, labelOffsets: {}, baseVersion: "1" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter: null, labelOffsets: { "31": { dx: 10_001, dy: 0 } } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter: null, labelOffsets: { "31": { dx: Number.NaN, dy: 0 } } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await rowOf(sheet.all)).toEqual(was);
    await caller.courseMap.saveLayout({ id: sheet.all, layout, windowCenter: null, labelOffsets: {} });

    // A course's numbers are the course's: the map stores nothing and answers nothing.
    const props = (await rowOf(sheet.course)).props;
    await caller.courseMap.saveLayout({ id: sheet.course, layout: await inputOf(sheet.course), windowCenter: await centreOf(sheet.course), labelOffsets: moved });
    expect((await rowOf(sheet.course)).props).toEqual(props);
    expect(await read(sheet.course)).toEqual({});
    expect(await inJob(sheet.course)).toBeUndefined();
  });
});

describe("the graphics a print loads follow the read rule (K4b; course-print.md §8.5)", () => {
  it("a flat row's job lists and loads the graphic only its layout draws, and not one only its earlier objects draw", async () => {
    const png = (background: string) => sharp({ create: { width: 3, height: 3, channels: 4, background } }).png().toBuffer();
    const make = async (name: string, background: string) => {
      const data = await png(background);
      return { id: Number((await ctx.db.graphic.create({ data: { eventId: ctx.eventId, name, mime: "image/png", data, sizeBytes: data.length } })).id), data };
    };
    const earlier = await make("earlier.png", "#a00000");
    const drawn = await make("drawn.png", "#0000a0");
    const image = (id: string, graphicId: number) => ({ id, anchor: "page" as const, kind: "image" as const, graphicId, x: 40, y: 40, width: 20, height: 20 });
    const template = await plainTemplate("Graphics");
    const made = await legacyRow(template.seq);
    await ctx.db.courseMap.updateMany({ where: { eventId: ctx.eventId, seq: made.seq }, data: { objects: [image("earlier", earlier.id)] } });
    const event = await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
    const job = () => buildPrintJob(ctx.db, event, { maps: String(made.seq) });

    // Legacy: the row's objects are what prints.
    expect((await job()).job.graphics).toEqual([{ id: earlier.id, mime: "image/png" }]);

    // Flat: the layout draws another graphic; the row's earlier objects stay on the row and are not read.
    await writeFlat(made.seq, (l) => ({ ...l, objects: [image("drawn", drawn.id)] }));
    expect((await rowOf(made.seq)).objects).toEqual([image("earlier", earlier.id)]);
    const flat = await job();
    expect(flat.job.graphics).toEqual([{ id: drawn.id, mime: "image/png" }]);
    expect([...flat.graphics.keys()]).toEqual([drawn.id]);
    expect(Buffer.from(flat.graphics.get(drawn.id)!.data).equals(drawn.data)).toBe(true);
    expect(JSON.stringify(flat.job.sheets)).not.toContain(`"graphicId":${earlier.id}`);

    // Legacy again: the earlier objects print again.
    await writeLegacy(made.seq);
    expect((await job()).job.graphics).toEqual([{ id: earlier.id, mime: "image/png" }]);

    await caller.courseMap.delete({ id: made.seq });
    await dropTemplate(template.seq);
    await ctx.db.graphic.deleteMany({ where: { id: { in: [BigInt(earlier.id), BigInt(drawn.id)] } } });
  });
});

/**
 * K7a (course-layout.md §2 "The first edit of an older map"): Layout mode edits the map's own layout, so the
 * first edit of a legacy row is a whole-layout save of what the row resolves to. This is the proof that such a
 * write changes nothing of what the map prints, for every shape a legacy row has, read through the print job.
 */
describe("Layout mode's first write of a legacy row, every shape (K7a)", () => {
  let call: ReturnType<typeof makeCaller>;
  let seq: Record<"blue" | "part" | "plain" | "all" | "setter", number>;
  let cls: number;
  let scaled: number;
  const text = (id: string, t: string) => ({ id, anchor: "page" as const, kind: "text" as const, x: 12, y: 284, text: t, fontSizeMm: 5, color: "#000000" });
  const big = { ...defaultMapAppearance, circleRadiusMm: 3 };

  const row = (s: number) => first.db.courseMap.findFirstOrThrow({ where: { eventId: first.eventId, seq: s } });
  const frozen = async (s: number) => {
    const r = await row(s);
    return JSON.stringify([r.templateId, r.overrides, r.objects, r.courseId, r.classId, r.sectionIndex, r.kind, r.name, r.sortOrder]);
  };
  const list = async (s: number) => (await call.courseMap.list()).find((m) => m.seq === s)!;
  /** What Layout mode holds of a map and sends on every save: its resolved document without the symbol sizes. */
  const held = async (s: number) => (({ appearance: _sizes, ...layout }) => layout)((await list(s)).resolved!.document);
  const job = async (query: Record<string, string>) => {
    const event = await first.db.event.findUniqueOrThrow({ where: { id: first.eventId } });
    return JSON.parse(JSON.stringify((await buildPrintJob(first.db, event, query, { graphicBytes: false })).job)) as {
      sheets: { objects: { id: string; text?: string }[]; textValues: Record<string, string>; window: { minX: number; minY: number; width: number; height: number } }[];
      graphics: unknown[];
    };
  };
  const drawn = (j: Awaited<ReturnType<typeof job>>) => j.sheets.map((s) => s.objects.map((o) => o.text ?? o.id));
  /** The job with each sheet's objects in id order: equal before and after when only the drawing order changed. */
  const unordered = (j: Awaited<ReturnType<typeof job>>) => ({ ...j, sheets: j.sheets.map((s) => ({ ...s, objects: [...s.objects].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) })) });

  beforeAll(async () => {
    first = await createTestEvent("course_map_first_write");
    call = makeCaller(first.event);
    const db = first.db;
    const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`first-${randomBytes(4).toString("hex")}`)]);
    await applyEventMap(db, first.eventId, "test.ocd", bytes);
    clearEventDocumentCaches();
    const mk = (codes: string, xpos: number, ypos: number, extra: Record<string, unknown> = {}) => db.control.create({ data: { eventId: first.eventId, codes, xpos, ypos, ...extra } });
    const c31 = await mk("31", -80, 0, { name: "Stenen" });
    const c32 = await mk("32", -60, 15, { name: "Höjden" });
    await mk("", -95, -10, { status: "start" });
    await mk("", -55, 30, { status: "finish" });
    const template = (name: string, objects: object[], appearance = defaultMapAppearance) =>
      db.mapTemplate.create({ data: { eventId: first.eventId, name, printScale: 10000, settings: { ...settings, appearance }, objects } });
    // Furniture and symbol sizes of its own; a template without either.
    const main = await template("Main", [text("title", "furniture")], big);
    const plain = await template("Plain", []);
    const course = (name: string) => db.course.create({ data: { eventId: first.eventId, name, lengthM: 2300, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } } });
    const blue = await course("Blå");
    const green = await course("Grön");
    const map = (name: string, templateId: string, data: Record<string, unknown>) => db.courseMap.create({ data: { eventId: first.eventId, name, templateId, kind: "course", ...data } });
    const rows = {
      // Every part of a legacy merge: a scale, a frame and a block spot of its own, an object of its own, a centre.
      blue: await map("Blå", main.id, { courseId: blue.id, windowCenter: { x: -70, y: 5 }, overrides: { printScale: 7500, mapFrame: { x: 10, y: 30, width: 190, height: 250 }, description: { x: 20, cellSizeMm: 5 } }, objects: [own] }),
      part: await map("Blå del 2", main.id, { courseId: blue.id, sectionIndex: 1 }),
      plain: await map("Grön", plain.id, { courseId: green.id, objects: [own] }),
      all: await map("Alla", main.id, { kind: "all_controls", overrides: { printScale: 7500 } }),
      setter: await map("Utsättare 1", main.id, { kind: "setter", props: { setter: 1, controlIds: [c31.id, c32.id] }, overrides: { controlNames: true } }),
    };
    seq = Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, r.seq])) as typeof seq;
    cls = (await call.class.create({ name: "H21", courseId: blue.seq })).id;
    // A class with a stored print scale from before K14, on the course whose map has no template objects.
    scaled = (await call.class.create({ name: "D21", courseId: green.seq })).id;
    await db.class.updateMany({ where: { eventId: first.eventId, name: "D21" }, data: { printScale: 5000 } });
    // Shared page objects (K5a) on the maps' paper: on every course, and on the all-controls map.
    const share = (object: object, scope: object, z: number) => db.pageObject.create({ data: { eventId: first.eventId, object: object as never, scope: scope as never, paper: "A4-portrait", z } });
    await share(text("shared", "shared"), { courses: "all" }, 1);
    await share(text("sharedAll", "shared on all"), { courses: [], allControls: true }, 2);
  }, 120_000);

  it("a map without template objects prints the same job; one with them draws them above the shared objects, and nothing else differs", async () => {
    const selections: Record<string, Record<string, string>> = {
      blue: { maps: String(seq.blue) }, part: { maps: String(seq.part) }, plain: { maps: String(seq.plain) }, all: { maps: String(seq.all) }, setter: { maps: String(seq.setter) },
    };
    const before = Object.fromEntries(await Promise.all(Object.entries(selections).map(async ([k, q]) => [k, await job(q)] as const)));
    const classBefore = await job({ classes: String(cls) });
    const scaledBefore = await job({ classes: String(scaled) });
    // An older map still takes a class's stored scale (§6 "Printing a class").
    expect(scaledBefore.sheets[0]!.textValues).toMatchObject({ classes: "D21", scale: "1:5000" });
    const columns = Object.fromEntries(await Promise.all(Object.values(seq).map(async (s) => [s, await frozen(s)] as const)));
    const resolved = Object.fromEntries(await Promise.all(Object.values(seq).map(async (s) => [s, (await list(s)).resolved] as const)));
    // As printed before: the template's furniture under what is shared, the map's own on top.
    expect(drawn(before.blue!)).toEqual([["furniture", "shared", "own"]]);
    expect(drawn(before.all!)).toEqual([["furniture", "shared on all"]]);
    expect(drawn(before.plain!)).toEqual([["shared", "own"]]);

    // Layout mode's read says how the document is drawn until then, and Show names whatever form the row has.
    const read = async (s: number) => (({ under, controlNames }) => ({ under, controlNames }))((await call.courseMap.resolveSheet({ seq: s })).sheet!);
    expect(await read(seq.blue)).toEqual({ under: 1, controlNames: false });
    expect(await read(seq.plain)).toEqual({ under: 0, controlNames: false });
    expect(await read(seq.setter)).toEqual({ under: 1, controlNames: true });

    for (const s of Object.values(seq)) {
      const was = await list(s);
      expect(was.layout).toBeNull();
      const saved = await call.courseMap.saveLayout({ id: s, layout: await held(s), windowCenter: was.windowCenter, baseVersion: was.version });
      expect(saved.version).not.toBe(was.version);
      const now = await row(s);
      expect(now.layout, `map ${s}`).not.toBeNull();
      // The frozen columns and the row's place are byte for byte what they were.
      expect(await frozen(s), `map ${s}`).toBe(columns[s]);
      // What the map resolves to is what it resolved to: the same document, sizes and window.
      expect((await list(s)).resolved, `map ${s}`).toEqual(resolved[s]);
    }

    expect(await read(seq.blue)).toEqual({ under: 0, controlNames: false });
    expect(await read(seq.setter)).toEqual({ under: 0, controlNames: true });
    const after = Object.fromEntries(await Promise.all(Object.entries(selections).map(async ([k, q]) => [k, await job(q)] as const)));
    // No template objects: the job is equal.
    expect(after.plain).toEqual(before.plain);
    // No shared object in its scope: equal too, with its names and its template's sizes.
    expect(after.setter).toEqual(before.setter);
    expect(JSON.stringify(after.setter)).toContain('"controlNames":true');
    expect(JSON.stringify(after.setter)).toContain('"appearance":{"circle":1.2,');
    // Template objects and shared ones: the recorded order change (decision log, "K16a: … the order"), and only that.
    for (const k of ["blue", "part", "all"]) {
      expect(after[k], k).not.toEqual(before[k]);
      expect(unordered(after[k]!), k).toEqual(unordered(before[k]!));
    }
    expect(drawn(after.blue!)).toEqual([["shared", "furniture", "own"]]);
    expect(drawn(after.part!)).toEqual([["shared", "furniture"]]);
    expect(drawn(after.all!)).toEqual([["shared on all", "furniture"]]);
    const classAfter = await job({ classes: String(cls) });
    expect(unordered(classAfter)).toEqual(unordered(classBefore));
    // The exception (§2 "An older map", 11 §5's interim rule): a class with a stored print override prints its
    // course's map from the first write on, here at the map's 1:10 000 and its window. Nothing else of it differs.
    const scaledAfter = await job({ classes: String(scaled) });
    expect(scaledAfter).not.toEqual(scaledBefore);
    expect(scaledAfter.sheets[0]!.textValues).toMatchObject({ classes: "D21", scale: "1:10000" });
    expect(scaledAfter.sheets[0]!.window).toEqual(after.plain!.sheets[0]!.window);
    expect(drawn(scaledAfter)).toEqual(drawn(scaledBefore));
    // The template's own sizes came along where the client sent none.
    expect((await row(seq.blue)).layout).toMatchObject({ appearance: big });
    expect((await row(seq.plain)).layout).not.toHaveProperty("appearance");
    expect((await row(seq.setter)).props).toMatchObject({ controlNames: true });
  });

  it("the first edit changes what was edited and nothing else; undoing it writes the layout back and the row stays flat", async () => {
    // A row made legacy again: the first write here is a real edit, a former template object moved.
    await first.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "event_id" = ${first.eventId} AND "seq" = ${seq.part}`);
    const was = await list(seq.part);
    const columns = await frozen(seq.part);
    const before = await held(seq.part);
    expect(before.objects.map((o) => o.id)).toEqual(["title"]);
    const edited = { ...before, objects: before.objects.map((o) => ({ ...o, x: 40 })) };
    const one = await call.courseMap.saveLayout({ id: seq.part, layout: edited, windowCenter: was.windowCenter, baseVersion: was.version });
    expect((await list(seq.part)).resolved!.document).toEqual({ ...was.resolved!.document, objects: edited.objects });
    expect((await job({ maps: String(seq.part) })).sheets[0]!.objects.find((o) => o.id === "title")).toMatchObject({ x: 40 });
    // Undo: the layout as it was drawn, on the token the edit answered.
    await call.courseMap.saveLayout({ id: seq.part, layout: before, windowCenter: was.windowCenter, baseVersion: one.version });
    const now = await list(seq.part);
    expect(now.layout).not.toBeNull();
    expect(now.resolved).toEqual(was.resolved);
    expect(await frozen(seq.part)).toBe(columns);
    // The template is no longer followed.
    const main = await first.db.mapTemplate.findFirstOrThrow({ where: { eventId: first.eventId, name: "Main" } });
    await first.db.mapTemplate.update({ where: { id: main.id }, data: { objects: [], printScale: 4000 } });
    expect((await list(seq.part)).resolved).toEqual(was.resolved);
    await first.db.mapTemplate.update({ where: { id: main.id }, data: { objects: main.objects as object[], printScale: main.printScale } });
  });

  it("as the web sends it: the shown window's centre as a point, and Show names as the box stands", async () => {
    const legacy = (s: number, props?: object) =>
      first.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL${props ? `, "props" = '${JSON.stringify(props)}'::jsonb` : ""} WHERE "event_id" = ${first.eventId} AND "seq" = ${s}`);
    // A map whose centre was never set (it follows its course) is sent the centre it is shown at.
    await legacy(seq.plain);
    const was = await list(seq.plain);
    expect(was.windowCenter).toBeNull();
    const before = await job({ maps: String(seq.plain) });
    const w = was.resolved!.window;
    const centre = { x: w.minX + w.width / 2, y: w.minY + w.height / 2 };
    await call.courseMap.saveLayout({ id: seq.plain, layout: await held(seq.plain), windowCenter: centre, baseVersion: was.version });
    // The centre is a point from here on (it no longer follows the course); the print is the same.
    expect((await list(seq.plain)).windowCenter).toEqual(centre);
    const after = await job({ maps: String(seq.plain) });
    const near = (j: typeof after) => ({ ...j, sheets: j.sheets.map((s) => ({ ...s, window: Object.fromEntries(Object.entries(s.window).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6])) })) });
    expect(near(after)).toEqual(near(before));

    // Show names unticked in the same save as the first write: the read answers the map's own, not the older column.
    const setter = await row(seq.setter);
    const { controlNames: _names, ...props } = setter.props as Record<string, unknown>;
    await legacy(seq.setter, props);
    const read = async () => (await call.courseMap.resolveSheet({ seq: seq.setter })).sheet!.controlNames;
    expect(await read()).toBe(true);
    const older = await list(seq.setter);
    await call.courseMap.saveLayout({ id: seq.setter, layout: await held(seq.setter), windowCenter: older.windowCenter, controlNames: false, baseVersion: older.version });
    expect((await row(seq.setter)).overrides).toMatchObject({ controlNames: true });
    expect(await read()).toBe(false);
    expect(JSON.stringify(await job({ maps: String(seq.setter) }))).not.toContain('"controlNames":true');
  });
});

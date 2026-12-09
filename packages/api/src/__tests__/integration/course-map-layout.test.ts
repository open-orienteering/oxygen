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
const writeLegacy = (seq: number) => ctx.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "event_id" = ${ctx.eventId} AND "seq" = ${seq}`);

afterAll(async () => {
  await ctx.cleanup();
  await disconnect();
});

describe("the column (migration 20261209120000_course_maps_layout)", () => {
  it("is null on a new row, takes an object, and refuses a JSON null, an array and a string", async () => {
    const template = await caller.mapTemplate.create({ name: "Column", paper: "A4", orientation: "portrait", printScale: 10000, objects: [], settings });
    const made = await caller.courseMap.create({ kind: "course", courseId: courseSeq, templateId: template.seq });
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
    await caller.mapTemplate.delete({ id: template.seq });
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
      const second = await caller.courseMap.create({ name: "Blå 2", courseId: courseSeq, templateId: templateSeq, kind: "course" });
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
      classView: await caller.courseMap.resolveSheet({ classSeq: h21Seq }),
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
    const classView = await caller.courseMap.resolveSheet({ classSeq: h21Seq });
    expect({ ...classView, sheet: null }).toEqual({ ...before.classView, sheet: null });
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
    const template = await caller.mapTemplate.create({ name: "Plain", paper: "A4", orientation: "portrait", printScale: 10000, objects: [], settings });
    const made = await caller.courseMap.create({ kind: "course", courseId: courseSeq, templateId: template.seq });
    await caller.courseMap.saveLayout({ id: made.seq, layout: await inputOf(made.seq), windowCenter: null });
    expect((await rowOf(made.seq)).layout).not.toHaveProperty("appearance");
    expect((await listed(made.seq)).resolved!.document.appearance).toEqual(defaultMapAppearance);
    await caller.courseMap.delete({ id: made.seq });
    await caller.mapTemplate.delete({ id: template.seq });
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
    const bare = await caller.courseMap.create({ kind: "course", courseId: courseSeq, templateId: null });
    const untouched = await rowOf(bare.seq);
    await expect(caller.courseMap.saveLayout({ id: bare.seq, layout, windowCenter: null })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await rowOf(bare.seq)).toEqual(untouched);
    await caller.courseMap.delete({ id: bare.seq });
    await expect(caller.courseMap.saveLayout({ id: 999_999, layout, windowCenter: null })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("an input with a layout that does not validate is refused, not saved as fields, even when it carries the fields too", async () => {
    const made = await caller.courseMap.create({ kind: "course", courseId: courseSeq, templateId: templateSeq });
    const was = await rowOf(made.seq);
    const { paperWidthMm: _w, ...layout } = { ...(await inputOf(made.seq)), paper: "custom" as const, paperWidthMm: 300, paperHeightMm: 400 };
    const mixed = { id: made.seq, layout, windowCenter: { x: 1, y: 2 }, printScale: 5000, description: { visible: true, x: 1, y: 1, cellSizeMm: 6 }, objects: [own] };
    await expect(caller.courseMap.saveLayout(mixed as unknown as Parameters<typeof caller.courseMap.saveLayout>[0])).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await rowOf(made.seq)).toEqual(was);
    await caller.courseMap.delete({ id: made.seq });
  });

  it("today's input still writes a legacy row as before", async () => {
    const made = await caller.courseMap.create({ kind: "course", courseId: courseSeq, templateId: templateSeq });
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

  it("a legacy row takes all three as before", async () => {
    const made = await caller.courseMap.create({ kind: "course", courseId: courseSeq, templateId: templateSeq });
    await expect(caller.courseMap.update({ id: made.seq, templateId: null, overrides: { printScale: 4000 }, objects: [own] })).resolves.toMatchObject({ templateId: null, overrides: { printScale: 4000 }, objects: [own], layout: null });
    await caller.courseMap.delete({ id: made.seq });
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
    expect((await rowOf(made.sheets[0].seq)).overrides).not.toHaveProperty("controlNames");
    expect(await ctx.db.courseMap.count({ where: { id } })).toBe(0);
    // A flat row with the key in props and none in its legacy overrides: the new maps show names.
    await caller.courseMap.saveLayout({ id: made.sheets[0].seq, layout: await inputOf(made.sheets[0].seq), windowCenter: null, controlNames: true });
    expect(await rowOf(made.sheets[0].seq)).toMatchObject({ props: { controlNames: true } });
    expect((await rowOf(made.sheets[0].seq)).overrides).not.toHaveProperty("controlNames");
    made = await caller.layout.setterMaps({ groups: 2 });
    for (const s of made.sheets) expect((await rowOf(s.seq)).overrides).toMatchObject({ controlNames: true });

    // Both made flat (the first whole-layout save carries Show names to props), then a control moves between them.
    for (const s of made.sheets) await caller.courseMap.saveLayout({ id: s.seq, layout: await inputOf(s.seq), windowCenter: null });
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
    const template = await caller.mapTemplate.create({ name: "Graphics", paper: "A4", orientation: "portrait", printScale: 10000, objects: [], settings });
    const made = await caller.courseMap.create({ kind: "course", courseId: courseSeq, templateId: template.seq });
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
    await caller.mapTemplate.delete({ id: template.seq });
    await ctx.db.graphic.deleteMany({ where: { id: { in: [BigInt(earlier.id), BigInt(drawn.id)] } } });
  });
});

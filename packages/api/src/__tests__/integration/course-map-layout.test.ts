/**
 * `course_maps.layout` (slice K, K4a; docs/course-maps.md "Data model", "API"; docs/course-print.md §5): the
 * column, the read rule (a flat row is read from `layout` alone, a legacy row as before), the whole-layout form of
 * `courseMap.saveLayout`, what a flat row refuses, and that a row made flat prints what it printed before.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CourseMapLayout, defaultMapAppearance, storedLayoutOf } from "@oxygen/shared";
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

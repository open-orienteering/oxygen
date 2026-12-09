/**
 * Setter maps and the all-controls sheet's recalculation
 * (docs/course-layout.md §6, §8; research 08 §4.6; slice F, row F10):
 * `layout.setterMaps`, `layout.moveToSetter`, `layout.recalculateSheet`,
 * a setter sheet through `resolveSheet` / `courseMap.list`, and
 * `maps.pdf?setter=1`.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STANDARD_PRINT_SCALES, courseMapLayoutSchema, defaultTemplateSettings, getPaperDimensions, setterSheetPropsSchema, resolveSheet, sheetInputForMapRow, templateAutoKey } from "@oxygen/shared";
import { registerCourseMapRoutes } from "../../course-maps/routes.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";

const fixture = resolve(__dirname, "../../../../../e2e/test.ocd");

let server: FastifyInstance;

beforeAll(async () => {
  server = Fastify({ logger: false });
  registerCourseMapRoutes(server);
  await server.ready();
});

afterAll(async () => {
  await server.close();
  await disconnect();
});

async function errorOf(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    return e as { code?: string; message: string };
  }
  throw new Error("expected a rejection");
}

describe("setter maps (course-layout.md §8, F10)", () => {
  let t: TestEventContext;
  let caller: ReturnType<typeof makeCaller>;
  const c: Record<string, { id: string; seq: number }> = {};
  let course: { id: string; seq: number };
  const pdfUrl = (q: string) => `/api/maps/${t.nameId}/maps.pdf${q}`;
  const setterRows = (courseId: string | null = null) =>
    t.db.courseMap.findMany({ where: { eventId: t.eventId, kind: "setter", courseId }, include: { template: true }, orderBy: { sortOrder: "asc" } });
  const groupOf = (row: { props: unknown }) => setterSheetPropsSchema.parse(row.props).controlIds;

  beforeAll(async () => {
    t = await createTestEvent("setter_maps");
    caller = makeCaller(t.event);
    const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`setter-${randomBytes(4).toString("hex")}`)]);
    await applyEventMap(t.db, t.eventId, "test.ocd", bytes);
    clearEventDocumentCaches();
    const mk = async (key: string, codes: string, xpos: number, ypos: number, kind = "control") => {
      c[key] = await t.db.control.create({ data: { eventId: t.eventId, codes, xpos, ypos, kind } });
    };
    // West: 31, 32, 33 and a map-issue point; east: 41, 42, 43. An unplaced 50 is never grouped.
    await mk("c33", "33", -50, -5);
    await mk("c31", "31", -60, 0);
    await mk("c32", "32", -55, 10);
    await mk("issue", "", -52, 3, "map_issue");
    await mk("c41", "41", 50, 0);
    await mk("c42", "42", 55, 8);
    await mk("c43", "43", 60, -4);
    await mk("c50", "50", 0, 0);
    course = await t.db.course.create({
      data: { eventId: t.eventId, name: "Blå", lengthM: 3000, climbM: 20, courseControls: { create: [c.c31, c.c32, c.c41].map((x, i) => ({ position: i + 1, controlId: x.id })) } },
    });
    await caller.layout.autoSheets({ courseId: course.seq });
  }, 90_000);
  afterAll(async () => {
    await t?.cleanup();
  });

  it("the migration accepts a setter row with and without a course", async () => {
    const template = (await t.db.mapTemplate.findFirstOrThrow({ where: { eventId: t.eventId } })).id;
    const a = await t.db.courseMap.create({ data: { eventId: t.eventId, kind: "setter", name: "raw", templateId: template } });
    const b = await t.db.courseMap.create({ data: { eventId: t.eventId, kind: "setter", name: "raw", courseId: course.id, templateId: template } });
    await t.db.courseMap.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    // The other kinds keep their rule.
    await expect(t.db.courseMap.create({ data: { eventId: t.eventId, kind: "all_controls", name: "x", courseId: course.id } })).rejects.toThrow();
  });

  it("groups the event's placed sites into n deterministic maps, each with its own fitted A4 layout; 5 mm cells, centred", async () => {
    const r = await caller.layout.setterMaps({ groups: 2 });
    const rows = await setterRows();
    expect(rows.map((s) => [s.name, s.courseId, s.windowCenter, setterSheetPropsSchema.parse(s.props).setter])).toEqual([
      ["Setter 1", null, null, 1],
      ["Setter 2", null, null, 2],
    ]);
    // West first; the map-issue point is the west setter's; the unplaced control is no one's.
    expect(new Set(groupOf(rows[0]))).toEqual(new Set([c.c31.id, c.c32.id, c.c33.id, c.issue.id]));
    expect(new Set(groupOf(rows[1]))).toEqual(new Set([c.c41.id, c.c42.id, c.c43.id]));
    expect(r.sheets.map((s) => s.setter)).toEqual([1, 2]);
    expect(r.sheets[1].controls.sort()).toEqual([41, 42, 43].sort());
    for (const row of rows) {
      // A made map has its own layout (K7b); its template is only the anchor of that layout's key.
      const layout = courseMapLayoutSchema.parse(row.layout);
      expect(layout).toMatchObject({ paper: "A4", objects: [] });
      expect(STANDARD_PRINT_SCALES as readonly number[]).toContain(layout.printScale);
      expect(layout.description.cellSizeMm).toBe(5);
      expect([row.overrides, row.objects]).toEqual([{}, []]);
      expect(row.template?.autoKey).toBe(templateAutoKey(layout));
    }
    // Setter sheets come after the event's other course-less sheets.
    const others = await t.db.courseMap.findMany({ where: { eventId: t.eventId, courseId: null, kind: { not: "setter" } } });
    expect(rows[0].sortOrder).toBeGreaterThan(Math.max(-1, ...others.map((o) => o.sortOrder)));
    expect(rows[1].sortOrder).toBeGreaterThan(rows[0].sortOrder);

    // Regenerate: the same groups on new rows; the old ones are gone.
    const again = await caller.layout.setterMaps({ groups: 2 });
    const rows2 = await setterRows();
    expect(rows2.map((s) => s.seq)).toEqual(again.sheets.map((s) => s.seq));
    expect(rows2.map((s) => s.seq).some((seq) => rows.some((o) => o.seq === seq))).toBe(false);
    expect(rows2.map((s) => new Set(groupOf(s)))).toEqual(rows.map((s) => new Set(groupOf(s))));
  });

  it("refuses more groups than placed sites, and a course outside the event", async () => {
    expect((await errorOf(caller.layout.setterMaps({ groups: 8 }))).code).toBe("BAD_REQUEST");
    expect((await errorOf(caller.layout.setterMaps({ groups: 0 }))).code).toBe("BAD_REQUEST");
    expect((await errorOf(caller.layout.setterMaps({ courseId: 99999, groups: 1 }))).code).toBe("NOT_FOUND");
    expect(await setterRows()).toHaveLength(2);
  });

  it("a course's setter maps hold its sites and the map-issue points, and leave the event's alone", async () => {
    const r = await caller.layout.setterMaps({ courseId: course.seq, groups: 1 });
    const rows = await setterRows(course.id);
    expect(rows.map((s) => s.name)).toEqual(["Blå · Setter 1"]);
    expect(new Set(groupOf(rows[0]))).toEqual(new Set([c.c31.id, c.c32.id, c.c41.id, c.issue.id]));
    expect(r.sheets[0].controls).toHaveLength(4);
    expect(await setterRows()).toHaveLength(2);
    await t.db.courseMap.deleteMany({ where: { id: rows[0].id } });
  });

  it("resolveSheet of a setter sheet: its group only, codes, setter marks with 702, the block in code order at 5 mm", async () => {
    const [west] = await setterRows();
    const sheet = await caller.courseMap.resolveSheet({ seq: west.seq });
    expect(sheet.sheet?.kind).toBe("setter");
    expect(sheet.sheet?.setter).toEqual({ index: 1, controls: expect.any(Array), unassigned: [] });
    expect(sheet.labelMode).toBe("code");
    expect(sheet.block.header).toBeNull();
    expect(sheet.block.title).toBe("Setter 1");
    expect(sheet.block.rows.map((r) => r.code)).toEqual(["31", "32", "33"]);
    expect(sheet.page.description?.cellSizeMm).toBe(5);
    expect(sheet.controls.map((x) => x.id).sort()).toEqual([c.c31.id, c.c32.id, c.c33.id, c.issue.id].sort());
    // Its own window only: no sibling windows.
    expect(sheet.windows).toHaveLength(1);
    // The window is centred on the group: x between −60 and −50.
    expect(sheet.window.minX + sheet.window.width / 2).toBeCloseTo(-55, 3);

    // The print path's view options: a setter view, the map-issue site drawn as 702.
    const row = await t.db.courseMap.findUniqueOrThrow({ where: { id: west.id }, include: { template: true, course: { include: { classes: { select: { name: true } }, courseControls: { orderBy: { position: "asc" }, include: { control: true } } } } } });
    const allControls = (await t.db.control.findMany({ where: { eventId: t.eventId, removed: false } })).map((x) => ({ ...x, name: x.name ?? "" }));
    const resolved = resolveSheet(sheetInputForMapRow(row, { event: { name: "E", date: new Date(0) }, allControls, mapInfo: { scale: 10000, meridianTiltDeg: null } }));
    expect(resolved.sheet.course.viewOptions).toMatchObject({ allControls: true, setterMarks: true, labelMode: "code" });
    expect(resolved.sheet.course.structure).toBeNull();
    expect(resolved.sheet.course.sites.map((s) => s.kind).sort()).toEqual(["control", "control", "control", "map_issue"]);
    expect(resolved.sheet.description?.cellSizeMm).toBe(5);

    // courseMap.list: the setter part, public control ids in code order (a code-less point by its seq).
    const listed = (await caller.courseMap.list()).find((m) => m.seq === west.seq)!;
    expect(listed.setter?.index).toBe(1);
    expect(listed.setter?.controls.filter((s) => s !== c.issue.seq)).toEqual([31, 32, 33]);
    expect(listed.setter?.controls).toContain(c.issue.seq);
    expect((await caller.courseMap.list()).filter((m) => m.kind === "course").every((m) => m.setter === null)).toBe(true);
  });

  it("moveToSetter moves a control between two setter sheets of a scope; windows stay; undo moves it back", async () => {
    const [west, east] = await setterRows();
    const r = await caller.layout.moveToSetter({ controlId: 33, sheet: east.seq });
    expect(r.from).toBe(west.seq);
    expect(r.to).toBe(east.seq);
    const [w2, e2] = await setterRows();
    expect(groupOf(w2)).not.toContain(c.c33.id);
    expect(groupOf(e2)).toContain(c.c33.id);
    expect(w2.version).toBeGreaterThan(west.version);
    expect(e2.version).toBeGreaterThan(east.version);
    expect(r.sheets).toEqual([{ seq: west.seq, version: w2.version.toString() }, { seq: east.seq, version: e2.version.toString() }]);
    expect([w2.windowCenter, e2.windowCenter, w2.templateId, e2.templateId]).toEqual([null, null, west.templateId, east.templateId]);
    // The same sheet: nothing written.
    const same = await caller.layout.moveToSetter({ controlId: 33, sheet: east.seq });
    expect(same.sheets).toEqual([{ seq: east.seq, version: e2.version.toString() }]);
    // Back.
    await caller.layout.moveToSetter({ controlId: 33, sheet: west.seq });
    expect(groupOf((await setterRows())[0])).toContain(c.c33.id);
    // A control in no setter map, and a sheet that is not a setter's.
    expect((await errorOf(caller.layout.moveToSetter({ controlId: 50, sheet: east.seq }))).code).toBe("BAD_REQUEST");
    const courseSheet = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, kind: "course" } });
    expect((await errorOf(caller.layout.moveToSetter({ controlId: 33, sheet: courseSheet.seq }))).code).toBe("NOT_FOUND");
  });

  it("Show names (course-layer.md §3.5): saveLayout stores and drops it, print labels \"<code> - <name>\", regeneration carries it over", async () => {
    await t.db.control.update({ where: { id: c.c31.id }, data: { name: "K" } });
    const [west] = await setterRows();
    const props = async (id = west.id) => (await t.db.courseMap.findUniqueOrThrow({ where: { id } })).props as Record<string, unknown>;
    /** The whole-layout save of a map with its own layout; Show names is kept in `props` (K4a). */
    const save = (row: { seq: number; layout: unknown }, controlNames?: boolean) =>
      caller.courseMap.saveLayout({ id: row.seq, windowCenter: null, layout: courseMapLayoutSchema.parse(row.layout), ...(controlNames === undefined ? {} : { controlNames }) });
    await save(west, true);
    expect((await props()).controlNames).toBe(true);
    expect((await caller.courseMap.resolveSheet({ seq: west.seq })).sheet?.controlNames).toBe(true);
    await save(west);
    expect((await props()).controlNames).toBe(true);

    // The print path: the view option on, the name on its site.
    const row = await t.db.courseMap.findUniqueOrThrow({ where: { id: west.id }, include: { template: true, course: { include: { classes: { select: { name: true } }, courseControls: { orderBy: { position: "asc" }, include: { control: true } } } } } });
    const allControls = (await t.db.control.findMany({ where: { eventId: t.eventId, removed: false } })).map((x) => ({ ...x, name: x.name ?? "" }));
    const resolved = resolveSheet(sheetInputForMapRow(row, { event: { name: "E", date: new Date(0) }, allControls, mapInfo: { scale: 10000, meridianTiltDeg: null } }));
    expect(resolved.sheet.course.viewOptions.controlNames).toBe(true);
    expect(resolved.sheet.course.sites.find((s) => s.id === c.c31.id)?.name).toBe("K");

    // Regenerating keeps the option; unticking drops the key.
    await caller.layout.setterMaps({ groups: 2 });
    const regenerated = await setterRows();
    expect(regenerated.map((r) => (r.props as Record<string, unknown>).controlNames)).toEqual([true, true]);
    for (const r of regenerated) {
      await save(r, false);
      expect("controlNames" in (await props(r.id))).toBe(false);
    }
    await caller.layout.setterMaps({ groups: 2 });
    expect((await setterRows()).every((r) => !("controlNames" in (r.props as object)))).toBe(true);

    // Recalculate keeps it on a setter map; the all-controls and course maps never store it.
    const all = (await caller.layout.autoSheets({ allControls: true })).allControlsSheet!;
    const allRow = () => t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq: all } });
    const [first] = await setterRows();
    await save(first, true);
    await caller.layout.recalculateSheet({ sheet: first.seq });
    expect((await props(first.id)).controlNames).toBe(true);
    await caller.layout.setterMaps({ groups: 2 }); // fresh rows for the tests after this one
    await save(await allRow(), true);
    expect("controlNames" in ((await allRow()).props as object)).toBe(false);
    const courseSheet = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, kind: "course" } });
    await save(courseSheet, true);
    expect("controlNames" in ((await t.db.courseMap.findUniqueOrThrow({ where: { id: courseSheet.id } })).props as object)).toBe(false);
    await t.db.control.update({ where: { id: c.c31.id }, data: { name: "" } });
  });

  it("Show names of an older setter map (overrides.controlNames): the fields form of saveLayout stores and keeps it, and a regeneration carries it into the new maps", async () => {
    // An older map is a row read from its template; no procedure makes one any more (K7b), so the row is written as one.
    const [west] = await setterRows();
    await t.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL, "overrides" = '{"description":{"cellSizeMm":5}}'::jsonb WHERE "id" = '${west.id}'::uuid`);
    const save = (controlNames?: boolean) => caller.courseMap.saveLayout({
      id: west.seq, windowCenter: { x: -55, y: 3 }, printScale: 10000,
      description: { visible: true, x: 20, y: 20, cellSizeMm: 5 }, objects: [], ...(controlNames === undefined ? {} : { controlNames }),
    });
    const overrides = async () => (await t.db.courseMap.findUniqueOrThrow({ where: { id: west.id } })).overrides as Record<string, unknown>;
    await save(true);
    expect((await overrides()).controlNames).toBe(true);
    expect((await caller.courseMap.resolveSheet({ seq: west.seq })).sheet?.overrides.controlNames).toBe(true);
    await save();
    expect((await overrides()).controlNames).toBe(true);
    await caller.layout.setterMaps({ groups: 2 });
    const regenerated = await setterRows();
    expect(regenerated.map((r) => [r.layout !== null, (r.props as Record<string, unknown>).controlNames, r.overrides])).toEqual([[true, true, {}], [true, true, {}]]);
    await caller.layout.setterMaps({ groups: 2 });
    // Still on: unticked on each, then generated again, it is gone.
    for (const r of await setterRows()) await caller.courseMap.saveLayout({ id: r.seq, windowCenter: null, layout: courseMapLayoutSchema.parse(r.layout), controlNames: false });
    await caller.layout.setterMaps({ groups: 2 });
    expect((await setterRows()).every((r) => !("controlNames" in (r.props as object)))).toBe(true);
  });

  it("recalculateSheet refits the all-controls map in its own layout: a standard scale, centred, the block on the standard spot; its template is not re-pointed", async () => {
    const a = await caller.layout.autoSheets({ allControls: true });
    const seq = a.allControlsSheet!;
    const before = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq }, include: { template: true } });
    const was = courseMapLayoutSchema.parse(before.layout);
    await caller.courseMap.saveLayout({
      id: seq,
      windowCenter: { x: 30, y: 30 },
      layout: { ...was, printScale: 12345, description: { visible: true, x: 20, y: 20, cellSizeMm: 7 } },
    });
    const templates = await t.db.mapTemplate.count({ where: { eventId: t.eventId } });
    const r = await caller.layout.recalculateSheet({ sheet: seq });
    const after = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq }, include: { template: true } });
    const layout = courseMapLayoutSchema.parse(after.layout);
    expect(after.windowCenter).toBeNull();
    expect([after.overrides, after.objects, after.templateId]).toEqual([{}, [], before.templateId]);
    expect(layout.paper).toBe(was.paper);
    expect(STANDARD_PRINT_SCALES as readonly number[]).toContain(layout.printScale);
    const spot = defaultTemplateSettings(getPaperDimensions(layout.paper, layout.orientation), layout.printMarginMm).description;
    expect(layout.description).toEqual({ visible: true, x: spot.x, y: spot.y, cellSizeMm: 7 });
    expect(r).toEqual({ seq, version: after.version.toString(), templateSeq: before.template!.seq, createdTemplate: null });
    expect(await t.db.mapTemplate.count({ where: { eventId: t.eventId } })).toBe(templates);
  });

  it("recalculateSheet refits a setter map to its group; a course map is refused", async () => {
    const [west] = await setterRows();
    await t.db.courseMap.update({ where: { id: west.id }, data: { windowCenter: { x: 1, y: 1 } } });
    await caller.layout.recalculateSheet({ sheet: west.seq });
    const after = (await setterRows())[0];
    expect(after.windowCenter).toBeNull();
    expect(courseMapLayoutSchema.parse(after.layout)).toMatchObject({ paper: "A4", description: { cellSizeMm: 5 }, objects: [] });
    expect([after.overrides, after.templateId]).toEqual([{}, west.templateId]);
    const courseSheet = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, kind: "course" } });
    expect((await errorOf(caller.layout.recalculateSheet({ sheet: courseSheet.seq }))).code).toBe("BAD_REQUEST");
  });

  it("maps.pdf?setter=1 prints every setter sheet; courses and the unfiltered export leave them out", async () => {
    clearEventDocumentCaches();
    const res = await server.inject({ method: "GET", url: pdfUrl("?setter=1") });
    expect(res.statusCode).toBe(200);
    expect((await PDFDocument.load(res.rawPayload)).getPageCount()).toBe(2);
    const courses = await server.inject({ method: "GET", url: pdfUrl(`?courses=${course.seq}`) });
    expect((await PDFDocument.load(courses.rawPayload)).getPageCount()).toBe(1);
    // The course sheet and the all-controls sheet.
    const all = await server.inject({ method: "GET", url: pdfUrl("") });
    expect((await PDFDocument.load(all.rawPayload)).getPageCount()).toBe(2);
    expect((await server.inject({ method: "GET", url: pdfUrl(`?setter=1&courses=${course.seq}`) })).statusCode).toBe(400);
  }, 90_000);

  it("a control added after generation is flagged, blocks maps.pdf?setter=1, and layout.adoptToSetters puts it in the nearest group (CRS-002)", async () => {
    clearEventDocumentCaches();
    const flagged = async (scope: string | null) => (await caller.courseMap.list()).filter((m) => m.kind === "setter" && (scope === null ? m.courseId === null : m.courseId === course.seq));
    expect((await flagged(null)).every((m) => m.validation.valid && m.setter?.unassigned.length === 0)).toBe(true);

    const added = await caller.control.create({ codes: "87", xpos: 52, ypos: 4 });
    for (const m of await flagged(null)) {
      expect(m.setter?.unassigned).toEqual([added.id]);
      expect(m.validation.valid).toBe(false);
      expect(m.validation.issues.map((i) => i.code)).toContain("setter_unassigned");
    }
    const resolved = await caller.courseMap.resolveSheet({ seq: (await setterRows())[0].seq });
    expect(resolved.sheet?.setter?.unassigned).toEqual([added.id]);
    const blocked = await server.inject({ method: "GET", url: pdfUrl("?setter=1") });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error).toBe("1 control is in no setter map: 87. Add them in Layout mode (Setter maps).");

    const adopted = await caller.layout.adoptToSetters({});
    const [west, east] = await setterRows();
    expect(adopted.sheets.map((x) => [x.seq, x.added])).toEqual([[east.seq, [87]]]);
    const row87 = await t.db.control.findFirstOrThrow({ where: { eventId: t.eventId, codes: "87" } });
    expect(groupOf(east)).toContain(row87.id);
    expect(groupOf(west)).not.toContain(row87.id);
    for (const m of await flagged(null)) expect(m.setter?.unassigned).toEqual([]);
    expect((await server.inject({ method: "GET", url: pdfUrl("?setter=1") })).statusCode).toBe(200);
    expect((await caller.layout.adoptToSetters({})).sheets).toEqual([]);

    // A course scope: a control added to the course after its groups were made.
    await caller.layout.setterMaps({ courseId: course.seq, groups: 1 });
    const c88 = await t.db.control.create({ data: { eventId: t.eventId, codes: "88", xpos: -58, ypos: 2 } });
    await t.db.courseControl.create({ data: { courseId: course.id, controlId: c88.id, position: 4 } });
    const inCourse = await flagged(course.seq);
    expect(inCourse.map((m) => m.setter?.unassigned)).toEqual([[88]]);
    expect((await flagged(null))[0].setter?.unassigned).toEqual([88]);
    await caller.layout.adoptToSetters({ courseId: course.seq });
    expect((await flagged(course.seq))[0].setter?.unassigned).toEqual([]);
    expect(groupOf((await setterRows(course.id))[0])).toContain(c88.id);
    await caller.layout.adoptToSetters({});
    await t.db.courseControl.deleteMany({ where: { courseId: course.id, controlId: c88.id } });
    await t.db.courseMap.deleteMany({ where: { eventId: t.eventId, kind: "setter", courseId: course.id } });
  }, 90_000);

  it("layout.adoptToSetters leaves a scope alone when none of its setter maps' props parse (CRS-002)", async () => {
    await caller.layout.setterMaps({ courseId: course.seq, groups: 1 });
    const [row] = await setterRows(course.id);
    await t.db.courseMap.update({ where: { id: row.id }, data: { props: { broken: true } } });
    expect((await caller.layout.adoptToSetters({ courseId: course.seq })).sheets).toEqual([]);
    expect((await t.db.courseMap.findUniqueOrThrow({ where: { id: row.id } })).props).toEqual({ broken: true });
    await t.db.courseMap.deleteMany({ where: { eventId: t.eventId, kind: "setter", courseId: course.id } });
  }, 90_000);

  it("a removed course's setter maps report nothing; the list and ?setter=1 still work (CRS-002)", async () => {
    const doomed = await t.db.course.create({ data: { eventId: t.eventId, name: "Doomed", lengthM: 1000, climbM: 0, courseControls: { create: [{ position: 1, controlId: c.c31.id }] } } });
    await caller.layout.setterMaps({ courseId: doomed.seq, groups: 1 });
    await caller.course.delete({ id: doomed.seq });
    expect((await t.db.course.findUniqueOrThrow({ where: { id: doomed.id } })).removed).toBe(true);
    const rows = await caller.courseMap.list();
    expect(rows.some((m) => m.kind === "setter")).toBe(true);
    const res = await server.inject({ method: "GET", url: pdfUrl("?setter=1") });
    expect(res.statusCode).toBe(200);
    await t.db.courseMap.deleteMany({ where: { eventId: t.eventId, kind: "setter", courseId: doomed.id } });
  }, 90_000);

  it("a scope without setter maps reports nothing, whatever it holds", async () => {
    await t.db.courseMap.deleteMany({ where: { eventId: t.eventId, kind: "setter", courseId: course.id } });
    const rows = (await caller.courseMap.list()).filter((m) => m.kind === "setter");
    expect(rows.every((m) => m.setter?.unassigned.length === 0)).toBe(true);
  });

  it("maps.pdf?setter=1 without setter maps says so", async () => {
    await t.db.courseMap.deleteMany({ where: { eventId: t.eventId, kind: "setter" } });
    const res = await server.inject({ method: "GET", url: pdfUrl("?setter=1") });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/No setter maps/);
  });
});

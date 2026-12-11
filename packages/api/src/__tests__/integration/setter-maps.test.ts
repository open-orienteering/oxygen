/**
 * Setter maps and the all-controls sheet's recalculation
 * (docs/course-layout.md §6, §8; research 08 §4.6; slice F, row F10):
 * `layout.setterMaps`, `layout.moveToSetter`, `layout.recalculateSheet`,
 * a setter sheet through `resolveSheet` / `courseMap.list`, and
 * `maps.pdf?setter=1`. Setter maps are the event's only (slice K, K11): a
 * setter row with a course is an old setter map of one course, which
 * nothing makes any more, so the tests write such rows themselves.
 */

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STANDARD_PRINT_SCALES, SYSTEM_GROUP_IDS, courseMapLayoutSchema, defaultTemplateSettings, getPaperDimensions, inverseAssignments, setterSheetPropsSchema, resolveSheet, sheetInputForMapRow, templateAutoKey } from "@oxygen/shared";
import { MAX_SETTER_GROUPS } from "../../course-maps/auto-sheets.js";
import { buildPrintJob, registerCourseMapRoutes, selectPrintPages } from "../../course-maps/routes.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { grantSystemGroup } from "../../permissions.js";
import { publicControlId } from "../../control-id.js";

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
  let course: { id: string; seq: number; name: string };
  const pdfUrl = (q: string) => `/api/maps/${t.nameId}/maps.pdf${q}`;
  const setterRows = (courseId: string | null = null) =>
    t.db.courseMap.findMany({ where: { eventId: t.eventId, kind: "setter", courseId }, include: { template: true }, orderBy: { sortOrder: "asc" } });
  const groupOf = (row: { props: unknown }) => setterSheetPropsSchema.parse(row.props).controlIds;
  /**
   * An old setter map of one course (K11): no procedure makes one any more, so the row is written as
   * `layout.setterMaps { courseId }` left it. `flat`: with its own layout (made since K7b, or flattened);
   * else an older map read from its template.
   */
  const oldSetterRow = async (of: { id: string; name: string }, controlIds: string[], opts: { flat?: boolean; name?: string } = {}) => {
    const [like] = await setterRows();
    const last = await t.db.courseMap.findFirst({ where: { eventId: t.eventId, courseId: of.id }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
    return t.db.courseMap.create({
      data: {
        eventId: t.eventId,
        courseId: of.id,
        kind: "setter",
        name: opts.name ?? `${of.name} · Setter 1`,
        templateId: like.templateId,
        ...(opts.flat === false ? { overrides: { description: { cellSizeMm: 5 } } } : { layout: like.layout as object }),
        props: { setter: 1, controlIds },
        sortOrder: (last?.sortOrder ?? -1) + 1,
      },
    });
  };
  const asStored = async (id: string) => {
    const r = await t.db.courseMap.findUniqueOrThrow({ where: { id } });
    return JSON.stringify({ name: r.name, templateId: r.templateId, windowCenter: r.windowCenter, overrides: r.overrides, objects: r.objects, layout: r.layout, props: r.props, sortOrder: r.sortOrder, version: String(r.version) });
  };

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

  it("refuses more groups than placed sites", async () => {
    expect((await errorOf(caller.layout.setterMaps({ groups: 8 }))).code).toBe("BAD_REQUEST");
    expect((await errorOf(caller.layout.setterMaps({ groups: 0 }))).code).toBe("BAD_REQUEST");
    expect(await setterRows()).toHaveLength(2);
  });

  it("takes no course (K11): setterMaps and adoptToSetters refuse a call that names one and write nothing", async () => {
    const before = await Promise.all((await setterRows()).map((r) => asStored(r.id)));
    const rows = await t.db.courseMap.count({ where: { eventId: t.eventId } });
    // The inputs are strict: an unknown key is not dropped, or a caller asking for one course's setter maps
    // would replace the event's.
    for (const input of [{ courseId: course.seq, groups: 1 }, { courseId: 99999, groups: 1 }]) {
      expect((await errorOf(caller.layout.setterMaps(input as never))).code).toBe("BAD_REQUEST");
    }
    expect((await errorOf(caller.layout.adoptToSetters({ courseId: course.seq } as never))).code).toBe("BAD_REQUEST");
    expect(await Promise.all((await setterRows()).map((r) => asStored(r.id)))).toEqual(before);
    expect(await t.db.courseMap.count({ where: { eventId: t.eventId } })).toBe(rows);
    expect(await setterRows(course.id)).toHaveLength(0);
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

  it("moveToSetter moves a control between two of the event's setter maps; windows stay; undo moves it back", async () => {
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

  it("Show names of an older setter map (overrides.controlNames) is read where it is stored, a regeneration carries it into the new maps, and the map's first save of its own layout keeps it", async () => {
    // An older map is a row read from its template, with Show names among its overrides. No procedure makes or
    // writes one (K7b; the fields form of saveLayout went with K17a), so the row is written as one.
    const older = (id: string) =>
      t.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL, "overrides" = '{"description":{"cellSizeMm":5},"controlNames":true}'::jsonb WHERE "id" = '${id}'::uuid`);
    const [west] = await setterRows();
    await older(west.id);
    const overrides = async () => (await t.db.courseMap.findUniqueOrThrow({ where: { id: west.id } })).overrides as Record<string, unknown>;
    expect((await overrides()).controlNames).toBe(true);
    expect((await caller.courseMap.resolveSheet({ seq: west.seq })).sheet).toMatchObject({ controlNames: true, overrides: { controlNames: true } });
    await caller.layout.setterMaps({ groups: 2 });
    const regenerated = await setterRows();
    expect(regenerated.map((r) => [r.layout !== null, (r.props as Record<string, unknown>).controlNames, r.overrides])).toEqual([[true, true, {}], [true, true, {}]]);
    await caller.layout.setterMaps({ groups: 2 });
    // Still on: unticked on each, then generated again, it is gone.
    for (const r of await setterRows()) await caller.courseMap.saveLayout({ id: r.seq, windowCenter: null, layout: courseMapLayoutSchema.parse(r.layout), controlNames: false });
    await caller.layout.setterMaps({ groups: 2 });
    expect((await setterRows()).every((r) => !("controlNames" in (r.props as object)))).toBe(true);
    // The first save of an older map's own layout, with Show names omitted: kept from the override, now in props.
    const [again] = await setterRows();
    const own = courseMapLayoutSchema.parse(again.layout);
    await older(again.id);
    await caller.courseMap.saveLayout({ id: again.seq, windowCenter: null, layout: own });
    const saved = await t.db.courseMap.findUniqueOrThrow({ where: { id: again.id } });
    expect(saved.layout).toEqual(own);
    expect((saved.props as Record<string, unknown>).controlNames).toBe(true);
    expect(saved.overrides).toEqual({ description: { cellSizeMm: 5 }, controlNames: true });
    // Unticked and generated again: the event's maps are new rows, with no override and no Show names.
    await caller.courseMap.saveLayout({ id: again.seq, windowCenter: null, layout: own, controlNames: false });
    await caller.layout.setterMaps({ groups: 2 });
    expect((await setterRows()).map((r) => [r.overrides, "controlNames" in (r.props as object)])).toEqual([[{}, false], [{}, false]]);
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
    expect(r).toEqual({ seq, version: after.version.toString(), templateSeq: before.template!.seq });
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
    const flagged = async () => (await caller.courseMap.list()).filter((m) => m.kind === "setter" && m.courseId === null);
    expect((await flagged()).every((m) => m.validation.valid && m.setter?.unassigned.length === 0)).toBe(true);

    const added = await caller.control.create({ codes: "87", xpos: 52, ypos: 4 });
    for (const m of await flagged()) {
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
    for (const m of await flagged()) expect(m.setter?.unassigned).toEqual([]);
    expect((await server.inject({ method: "GET", url: pdfUrl("?setter=1") })).statusCode).toBe(200);
    expect((await caller.layout.adoptToSetters({})).sheets).toEqual([]);
  }, 90_000);

  it("moved numbers (K12, §8): saved on a setter map beside its group, printed, kept by a move, an adoption and Recalculate, lost by Regenerate", async () => {
    clearEventDocumentCaches();
    const event = await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } });
    const [west, east] = await setterRows();
    const layoutOf = (row: { layout: unknown }) => (({ appearance: _a, ...l }) => l)(courseMapLayoutSchema.parse(row.layout));
    const propsOf = async (id: string) => setterSheetPropsSchema.parse((await t.db.courseMap.findUniqueOrThrow({ where: { id } })).props);
    /** The moved numbers on the job's setter sheets, west then east (uuids; no key = undefined). */
    const inJob = async () =>
      (JSON.parse(JSON.stringify((await buildPrintJob(t.db, event, { setter: "1" }, { graphicBytes: false })).job)) as { sheets: { course: { viewOptions: { labelOffsets?: unknown } } }[] }).sheets.map((s) => s.course.viewOptions.labelOffsets);
    /** What the file draws: every stream but the metadata (whose dates differ from one request to the next), hashed. */
    const pdf = async () => {
      const res = await server.inject({ method: "GET", url: pdfUrl("?setter=1") });
      expect(res.statusCode).toBe(200);
      const doc = await PDFDocument.load(res.rawPayload);
      return doc.context
        .enumerateIndirectObjects()
        .flatMap(([, o]) => (o instanceof PDFRawStream && o.dict.get(PDFName.of("Type")) !== PDFName.of("Metadata") ? [createHash("sha1").update(o.contents).digest("hex")] : []))
        .sort();
    };
    const plain = await pdf();
    expect(await pdf()).toEqual(plain);
    expect(await inJob()).toEqual([undefined, undefined]);

    // 41 is the east map's: its entry is stored and answered, and not drawn on the west map.
    const moved = { "31": { dx: -5, dy: 3 }, "32": { dx: 4, dy: -4 }, "41": { dx: 1, dy: 1 } };
    const record = { [c.c31.id]: moved["31"], [c.c32.id]: moved["32"], [c.c41.id]: moved["41"] };
    const group = (await propsOf(west.id)).controlIds;
    await caller.courseMap.saveLayout({ id: west.seq, layout: layoutOf(west), windowCenter: null, controlNames: true, labelOffsets: moved });
    expect(await propsOf(west.id)).toEqual({ setter: 1, controlIds: group, controlNames: true, labelOffsets: record });
    expect((await caller.courseMap.resolveSheet({ seq: west.seq })).sheet?.labelOffsets).toEqual(moved);
    expect((await caller.courseMap.resolveSheet({ seq: east.seq })).sheet?.labelOffsets).toEqual({});
    expect(await inJob()).toEqual([{ [c.c31.id]: moved["31"], [c.c32.id]: moved["32"] }, undefined]);
    expect(await pdf()).not.toEqual(plain);
    // Show names changed alone: the record stays.
    await caller.courseMap.saveLayout({ id: west.seq, layout: layoutOf(west), windowCenter: null, controlNames: false });
    expect(await propsOf(west.id)).toEqual({ setter: 1, controlIds: group, labelOffsets: record });

    // A move keeps each map's record as it is: the entry neither follows its control nor is pruned.
    await caller.layout.moveToSetter({ controlId: 32, sheet: east.seq });
    expect((await propsOf(west.id)).labelOffsets).toEqual(record);
    expect((await propsOf(east.id)).labelOffsets).toBeUndefined();
    expect(await inJob()).toEqual([{ [c.c31.id]: moved["31"] }, undefined]);
    // Moved back, the number is where it was.
    await caller.layout.moveToSetter({ controlId: 32, sheet: west.seq });
    expect(await inJob()).toEqual([{ [c.c31.id]: moved["31"], [c.c32.id]: moved["32"] }, undefined]);

    // An adoption rewrites the adopting map's props: 33 left out of both groups comes back to the west map.
    const now = await propsOf(west.id);
    await t.db.courseMap.update({ where: { id: west.id }, data: { props: { ...now, controlIds: now.controlIds.filter((id) => id !== c.c33.id) } } });
    expect((await caller.layout.adoptToSetters({})).sheets.map((x) => [x.seq, x.added])).toEqual([[west.seq, [33]]]);
    expect((await propsOf(west.id)).labelOffsets).toEqual(record);
    // Recalculate moves the window; the offsets are relative to the controls.
    await caller.layout.recalculateSheet({ sheet: west.seq });
    expect((await propsOf(west.id)).labelOffsets).toEqual(record);
    expect(await inJob()).toEqual([{ [c.c31.id]: moved["31"], [c.c32.id]: moved["32"] }, undefined]);

    // A loaded template replaces the layout and never the props (§9): the numbers stay.
    const held = await propsOf(west.id);
    await caller.layout.loadTemplate({ template: { source: "builtin", id: "a4-portrait" }, target: { map: west.seq }, mode: "replace" });
    expect(await propsOf(west.id)).toEqual(held);
    expect(await inJob()).toEqual([{ [c.c31.id]: moved["31"], [c.c32.id]: moved["32"] }, undefined]);

    // Regenerate makes new maps: the moved numbers are gone (research 11 §7 Q13).
    await caller.layout.setterMaps({ groups: 2 });
    for (const row of await setterRows()) expect(row.props).not.toHaveProperty("labelOffsets");
    expect(await inJob()).toEqual([undefined, undefined]);
  }, 120_000);

  describe("layout.assignToSetters: controls sent to setter maps in one write (K19a, §8 \"Assign to setter maps\")", () => {
    type Row = Awaited<ReturnType<typeof setterRows>>[number];
    /** The public id (first code, else seq) of a control of the event by its row id. */
    const publicIds = new Map<string, number>();
    const pub = (id: string): number => publicIds.get(id)!;
    /** The event's setter rows by seq (the order of the answer's `sheets`). */
    const bySeq = async () => (await setterRows()).sort((a, b) => a.seq - b.seq);
    const groups = async () => new Map((await bySeq()).map((r) => [r.seq, new Set(groupOf(r).map(pub))]));
    const stored = async () => Promise.all((await bySeq()).map((r) => asStored(r.id)));
    /** A row but its group and version: what a move never writes. */
    const rest = (r: Row) => {
      const { controlIds: _c, ...props } = r.props as { controlIds: string[] };
      return JSON.stringify({ name: r.name, templateId: r.templateId, windowCenter: r.windowCenter, layout: r.layout, overrides: r.overrides, objects: r.objects, sortOrder: r.sortOrder, props });
    };
    /** Three setter maps: `big` holds three sites or more, `mid` and `small` at least one each. */
    let big: Row, mid: Row, small: Row;

    beforeAll(async () => {
      for (const x of await t.db.control.findMany({ where: { eventId: t.eventId } })) publicIds.set(x.id, publicControlId(x));
      await caller.layout.autoSheets({ allControls: true }); // the All controls map, whatever ran before
      await caller.layout.setterMaps({ groups: 3 });
      [small, mid, big] = (await setterRows()).sort((a, b) => groupOf(a).length - groupOf(b).length || a.seq - b.seq);
      expect(groupOf(big).length).toBeGreaterThanOrEqual(3);
      expect(groupOf(small).length).toBeGreaterThanOrEqual(1);
      // Show names, moved numbers and a moved window on the map the controls leave.
      const layout = (({ appearance: _a, ...l }) => l)(courseMapLayoutSchema.parse(big.layout));
      await caller.courseMap.saveLayout({ id: big.seq, layout, windowCenter: { x: 3, y: -4 }, controlNames: true, labelOffsets: { [String(pub(groupOf(big)[0]))]: { dx: 2, dy: -1 } } });
      big = (await setterRows()).find((r) => r.id === big.id)!;
      expect(big.props).toMatchObject({ controlNames: true, labelOffsets: { [groupOf(big)[0]]: { dx: 2, dy: -1 } } });
    }, 90_000);
    afterAll(async () => {
      await caller.layout.setterMaps({ groups: 2 }); // fresh rows for the tests after these
    }, 90_000);

    it("several maps and none in one call: only the changed rows are written; windows, layouts, Show names and moved numbers stay; the answer's `moved`, turned round, restores the groups", async () => {
      const before = await bySeq();
      const was = await groups();
      const [b0, b1] = groupOf(big).map(pub);
      const m0 = pub(groupOf(mid)[0]);
      const event = await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } });
      const allControlsJob = async () => JSON.stringify((await buildPrintJob(t.db, event, { allControls: "1" }, { graphicBytes: false })).job);
      const job = await allControlsJob();

      const r = await caller.layout.assignToSetters({
        moves: [
          { sheet: mid.seq, controls: [b0] },
          { sheet: big.seq, controls: [m0] },
          { sheet: null, controls: [b1] },
        ],
      });
      const after = await bySeq();
      const row = (of: Row, rows: Row[]) => rows.find((x) => x.id === of.id)!;
      expect(r.moved).toEqual([
        { controlId: b0, from: big.seq, to: mid.seq },
        { controlId: m0, from: mid.seq, to: big.seq },
        { controlId: b1, from: big.seq, to: null },
      ]);
      expect(r.skipped).toEqual([]);
      // The rows written, by seq, each with its new version; the third map is not one of them.
      expect(r.sheets).toEqual([big, mid].sort((a, b) => a.seq - b.seq).map((x) => ({ seq: x.seq, version: row(x, after).version.toString() })));
      expect(row(big, after).version).toBeGreaterThan(big.version);
      expect(row(mid, after).version).toBeGreaterThan(row(mid, before).version);
      expect(row(small, after).version).toBe(row(small, before).version);
      // The groups: each control left the map that held it and is last in the one it joined.
      const now = await groups();
      expect(now.get(big.seq)).toEqual(new Set([...was.get(big.seq)!].filter((x) => x !== b0 && x !== b1).concat(m0)));
      expect(now.get(mid.seq)).toEqual(new Set([...was.get(mid.seq)!].filter((x) => x !== m0).concat(b0)));
      expect(now.get(small.seq)).toEqual(was.get(small.seq));
      expect(groupOf(row(mid, after)).at(-1)).toBe(groupOf(big)[0]);
      // Nothing but the group and the version of a row is written.
      expect(after.map(rest)).toEqual(before.map(rest));
      // The control in no setter map is reported as any control missing from them (§8 "Controls added after generation").
      expect((await caller.courseMap.list()).find((m) => m.seq === big.seq)?.setter?.unassigned).toEqual([b1]);
      // Setter groups are no part of the All controls map: its print job is the same.
      expect(await allControlsJob()).toBe(job);

      // The undo: every moved control back to where it came from, in one call.
      const undo = inverseAssignments(r.moved.map((m) => ({ control: m.controlId, from: m.from, to: m.to })));
      const back = await caller.layout.assignToSetters({ moves: undo });
      expect(await groups()).toEqual(was);
      expect(back.moved).toHaveLength(3);
      expect(back.sheets.map((x) => x.seq)).toEqual([big.seq, mid.seq].sort((a, b) => a - b));
      expect((await bySeq()).map(rest)).toEqual(before.map(rest));
      expect((await caller.courseMap.list()).find((m) => m.seq === big.seq)?.setter?.unassigned).toEqual([]);

      // A control already in the map named: nothing is written and nothing answered as moved.
      const held = await stored();
      expect(await caller.layout.assignToSetters({ moves: [{ sheet: big.seq, controls: [pub(groupOf(row(big, await bySeq()))[0])] }] })).toEqual({ sheets: [], moved: [], skipped: [] });
      expect(await stored()).toEqual(held);
    }, 90_000);

    it("a control the event does not have, or a removed one, is left out and answered in `skipped`; the rest move", async () => {
      const gone = await t.db.control.create({ data: { eventId: t.eventId, codes: "77", xpos: -40, ypos: 1, removed: true } });
      const b0 = pub(groupOf((await bySeq()).find((x) => x.id === big.id)!)[0]);
      const held = await stored();
      expect(await caller.layout.assignToSetters({ moves: [{ sheet: mid.seq, controls: [9999, 77] }] })).toEqual({ sheets: [], moved: [], skipped: [9999, 77] });
      expect(await stored()).toEqual(held);
      const r = await caller.layout.assignToSetters({ moves: [{ sheet: mid.seq, controls: [9999, b0, 77] }] });
      expect(r.moved).toEqual([{ controlId: b0, from: big.seq, to: mid.seq }]);
      expect(r.skipped).toEqual([9999, 77]);
      await caller.layout.assignToSetters({ moves: [{ sheet: big.seq, controls: [b0] }] });
      await t.db.control.delete({ where: { id: gone.id } });
    });

    it("a control in two of the event's setter maps leaves both, by assignToSetters and by moveToSetter; one in none joins from none; a key of props the schema does not know is kept", async () => {
      const rows = await bySeq();
      const [bigNow, smallNow] = [rows.find((x) => x.id === big.id)!, rows.find((x) => x.id === small.id)!];
      const twice = groupOf(bigNow)[0];
      // As older data or a hand edit could leave it: the same control in two groups.
      // And a key of `props` that the schema does not know: the group is written into the value as stored.
      await t.db.courseMap.update({ where: { id: smallNow.id }, data: { props: { ...(smallNow.props as object), controlIds: [...groupOf(smallNow), twice], later: "kept" } } });
      const r = await caller.layout.assignToSetters({ moves: [{ sheet: mid.seq, controls: [pub(twice), 50] }] });
      expect((await t.db.courseMap.findUniqueOrThrow({ where: { id: small.id } })).props).toMatchObject({ later: "kept", setter: (smallNow.props as { setter: number }).setter });
      const now = await groups();
      expect([now.get(big.seq)!.has(pub(twice)), now.get(small.seq)!.has(pub(twice)), now.get(mid.seq)!.has(pub(twice))]).toEqual([false, false, true]);
      expect(r.sheets.map((x) => x.seq)).toEqual(rows.map((x) => x.seq));
      // `from` is the first map by seq that held it; the unplaced 50 was in none.
      expect(r.moved).toEqual([
        { controlId: pub(twice), from: Math.min(big.seq, small.seq), to: mid.seq },
        { controlId: 50, from: null, to: mid.seq },
      ]);
      await caller.layout.assignToSetters({ moves: [{ sheet: big.seq, controls: [pub(twice)] }, { sheet: null, controls: [50] }] });

      // moveToSetter, on the same write: sent to one of the two maps that hold it, the control leaves the other,
      // which is the `from` and the one row written; sent to a third, it leaves both.
      const again = async () => {
        const now = (await bySeq()).find((x) => x.id === small.id)!;
        await t.db.courseMap.update({ where: { id: small.id }, data: { props: { ...(now.props as object), controlIds: [...groupOf(now), twice] } } });
      };
      await again();
      const home = await caller.layout.moveToSetter({ controlId: pub(twice), sheet: big.seq });
      expect([home.from, home.to, home.sheets.map((x) => x.seq)]).toEqual([small.seq, big.seq, [small.seq]]);
      await again();
      const away = await caller.layout.moveToSetter({ controlId: pub(twice), sheet: mid.seq });
      expect([away.from, away.to]).toEqual([Math.min(big.seq, small.seq), mid.seq]);
      expect(away.sheets.map((x) => x.seq)).toEqual([...[big.seq, small.seq].sort((a, b) => a - b), mid.seq]);
      expect([...(await groups()).values()].filter((g) => g.has(pub(twice)))).toHaveLength(1);
      await caller.layout.moveToSetter({ controlId: pub(twice), sheet: big.seq });
      // A control the event does not have.
      expect((await errorOf(caller.layout.moveToSetter({ controlId: 9999, sheet: mid.seq }))).code).toBe("NOT_FOUND");
      const kept = (await bySeq()).find((x) => x.id === small.id)!;
      const { later: _l, ...plain } = kept.props as Record<string, unknown>;
      await t.db.courseMap.update({ where: { id: small.id }, data: { props: plain as object } });
    });

    it("refuses and writes nothing: a sheet that is no setter map of the event, a sheet or a control named twice, counts out of bounds, an unknown key", async () => {
      const held = await stored();
      const b0 = pub(groupOf((await bySeq()).find((x) => x.id === big.id)!)[0]);
      const courseSheet = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, kind: "course" } });
      const assign = (input: unknown) => errorOf(caller.layout.assignToSetters(input as Parameters<typeof caller.layout.assignToSetters>[0]));
      expect((await assign({ moves: [{ sheet: courseSheet.seq, controls: [b0] }] })).code).toBe("NOT_FOUND");
      expect((await assign({ moves: [{ sheet: 999_999, controls: [b0] }] })).code).toBe("NOT_FOUND");
      // One good move beside one that is refused: neither is written.
      expect((await assign({ moves: [{ sheet: mid.seq, controls: [b0] }, { sheet: 999_999, controls: [31] }] })).code).toBe("NOT_FOUND");
      const bad: Array<[string, unknown]> = [
        ["no moves", { moves: [] }],
        ["a move without controls", { moves: [{ sheet: mid.seq, controls: [] }] }],
        ["a sheet named twice", { moves: [{ sheet: mid.seq, controls: [b0] }, { sheet: mid.seq, controls: [41] }] }],
        ["no setter map named twice", { moves: [{ sheet: null, controls: [b0] }, { sheet: null, controls: [41] }] }],
        ["a control named twice in one move", { moves: [{ sheet: mid.seq, controls: [b0, b0] }] }],
        ["a control named for two maps", { moves: [{ sheet: mid.seq, controls: [b0] }, { sheet: small.seq, controls: [b0] }] }],
        ["more moves than setter maps can be, and none", { moves: [{ sheet: null, controls: [1] }, ...Array.from({ length: MAX_SETTER_GROUPS + 1 }, (_, i) => ({ sheet: i + 1, controls: [i + 2] }))] }],
        ["more controls in a move than the bound", { moves: [{ sheet: mid.seq, controls: Array.from({ length: 2001 }, (_, i) => i + 1) }] }],
        ["a control id that is no positive whole number", { moves: [{ sheet: mid.seq, controls: [0] }] }],
        ["a sheet number no row can have", { moves: [{ sheet: 3_000_000_000, controls: [b0] }] }],
        ["an unknown key", { moves: [{ sheet: mid.seq, controls: [b0] }], courseId: course.seq }],
        ["an unknown key in a move", { moves: [{ sheet: mid.seq, controls: [b0], recalculate: true }] }],
      ];
      for (const [what, input] of bad) expect([what, (await assign(input)).code]).toEqual([what, "BAD_REQUEST"]);
      expect(await stored()).toEqual(held);
      expect((await errorOf(caller.layout.moveToSetter({ controlId: b0, sheet: 3_000_000_000 }))).code).toBe("BAD_REQUEST");
      // The bounds themselves pass the input check (the sheets named do not exist: NOT_FOUND, past it).
      const most = { moves: [{ sheet: null, controls: Array.from({ length: 2000 }, (_, i) => i + 100_000) }, ...Array.from({ length: MAX_SETTER_GROUPS }, (_, i) => ({ sheet: 900_000 + i, controls: [i + 1] }))] };
      expect((await assign(most)).code).toBe("NOT_FOUND");
      expect(await stored()).toEqual(held);
    });

    it("a setter map whose stored group cannot be read is refused as a target and never rewritten, by assignToSetters and by moveToSetter; a move between the others leaves it alone", async () => {
      const rows = await bySeq();
      const midNow = rows.find((x) => x.id === mid.id)!;
      const [b0, b1] = groupOf(rows.find((x) => x.id === big.id)!).map(pub);
      await t.db.courseMap.update({ where: { id: mid.id }, data: { props: { broken: true } } });
      const held = await stored();
      for (const write of [() => caller.layout.assignToSetters({ moves: [{ sheet: small.seq, controls: [b1] }, { sheet: mid.seq, controls: [b0] }] }), () => caller.layout.moveToSetter({ controlId: b0, sheet: mid.seq })]) {
        const error = await errorOf(write());
        expect(error.code).toBe("PRECONDITION_FAILED");
        expect(error.message).toContain(`"${mid.name}"`);
        expect(await stored()).toEqual(held);
      }
      const r = await caller.layout.assignToSetters({ moves: [{ sheet: small.seq, controls: [b0] }] });
      expect(r.sheets.map((x) => x.seq)).toEqual([big.seq, small.seq].sort((a, b) => a - b));
      expect((await t.db.courseMap.findUniqueOrThrow({ where: { id: mid.id } })).props).toEqual({ broken: true });
      await caller.layout.assignToSetters({ moves: [{ sheet: big.seq, controls: [b0] }] });
      await t.db.courseMap.update({ where: { id: mid.id }, data: { props: midNow.props as object } });
    });

    it("a move may empty a setter map: it stays in the list with no control, is read, and prints a page", async () => {
      const was = await groups();
      const all = [...was.get(small.seq)!];
      const r = await caller.layout.assignToSetters({ moves: [{ sheet: big.seq, controls: all }] });
      expect(r.moved.map((m) => [m.controlId, m.from, m.to])).toEqual(all.map((id) => [id, small.seq, big.seq]));
      expect(groupOf((await bySeq()).find((x) => x.id === small.id)!)).toEqual([]);
      const listed = (await caller.courseMap.list()).find((m) => m.seq === small.seq);
      expect(listed?.setter).toMatchObject({ controls: [], unassigned: [] });
      expect((await caller.courseMap.resolveSheet({ seq: small.seq })).sheet).toBeTruthy();
      const printed = await server.inject({ method: "GET", url: pdfUrl("?setter=1") });
      // It prints as any setter map, a page without a control, and no check reports it: the setter deletes it.
      expect(printed.statusCode).toBe(200);
      expect((await PDFDocument.load(printed.rawPayload)).getPageCount()).toBe(3);
      expect(listed?.validation).toEqual({ valid: true, issues: [] });
      await caller.layout.assignToSetters({ moves: inverseAssignments(r.moved.map((m) => ({ control: m.controlId, from: m.from, to: m.to }))) });
      expect(await groups()).toEqual(was);
    });

    it("two calls at once run one after the other: neither loses the other's control", async () => {
      const was = await groups();
      const [b0, b1] = groupOf((await bySeq()).find((x) => x.id === big.id)!).map(pub);
      const [x, y] = await Promise.all([
        caller.layout.assignToSetters({ moves: [{ sheet: mid.seq, controls: [b0] }] }),
        caller.layout.assignToSetters({ moves: [{ sheet: mid.seq, controls: [b1] }] }),
      ]);
      const now = await groups();
      expect([...now.get(mid.seq)!].sort()).toEqual([...was.get(mid.seq)!, b0, b1].sort());
      expect([...now.get(big.seq)!].sort()).toEqual([...was.get(big.seq)!].filter((id) => id !== b0 && id !== b1).sort());
      expect(x.sheets.find((s) => s.seq === mid.seq)?.version).not.toBe(y.sheets.find((s) => s.seq === mid.seq)?.version);
      await caller.layout.assignToSetters({ moves: [{ sheet: big.seq, controls: [b0, b1] }] });
    });

    it("needs the right to edit courses: a member who may view is refused and nothing is written", async () => {
      const member = await t.db.user.create({ data: { email: `member-${randomBytes(4).toString("hex")}@setter-test.example`, displayName: "Member", isAdmin: false, active: true } });
      await grantSystemGroup(t.db, { eventId: t.eventId, userId: member.id, groupId: SYSTEM_GROUP_IDS.member });
      const held = await stored();
      const b0 = pub(groupOf((await bySeq()).find((x) => x.id === big.id)!)[0]);
      const asMember = makeCaller(t.event, { user: member, authEnabled: true, identityEmail: member.email, kioskKey: null });
      expect((await errorOf(asMember.layout.assignToSetters({ moves: [{ sheet: mid.seq, controls: [b0] }] }))).code).toBe("FORBIDDEN");
      expect(await stored()).toEqual(held);
      await t.db.user.delete({ where: { id: member.id } });
    });
  });

  it("layout.adoptToSetters leaves the event's setter maps alone when none of their props parse (CRS-002)", async () => {
    const rows = await setterRows();
    for (const row of rows) await t.db.courseMap.update({ where: { id: row.id }, data: { props: { broken: true } } });
    expect((await caller.layout.adoptToSetters({})).sheets).toEqual([]);
    for (const row of rows) expect((await t.db.courseMap.findUniqueOrThrow({ where: { id: row.id } })).props).toEqual({ broken: true });
    await caller.layout.setterMaps({ groups: 2 });
  }, 90_000);

  describe("an old setter map of one course (K11, §8)", () => {
    let flat: Awaited<ReturnType<typeof oldSetterRow>>;
    let legacy: Awaited<ReturnType<typeof oldSetterRow>>;
    let c88: { id: string };

    beforeAll(async () => {
      // 88 is on the course and in no group of the course's old setter maps, as a control added to the course
      // after `setterMaps { courseId }` would be; the event's setter maps take it, so the event has none missing.
      c88 = await t.db.control.create({ data: { eventId: t.eventId, codes: "88", xpos: -58, ypos: 2 } });
      await t.db.courseControl.create({ data: { courseId: course.id, controlId: c88.id, position: 4 } });
      await caller.layout.adoptToSetters({});
      flat = await oldSetterRow(course, [c.c31.id, c.c32.id, c.c41.id, c.issue.id]);
      legacy = await oldSetterRow(course, [c.c31.id, c.c32.id], { flat: false, name: "Blå · Setter 2" });
    });
    afterAll(async () => {
      await t.db.courseMap.deleteMany({ where: { eventId: t.eventId, kind: "setter", courseId: { not: null } } });
      await t.db.courseControl.deleteMany({ where: { courseId: course.id, controlId: c88.id } });
    });

    it("is listed and read with its own group and nothing missing, whatever its course holds now; the event's setter maps are not flagged for it", async () => {
      const listed = (await caller.courseMap.list()).filter((m) => m.kind === "setter");
      const old = listed.filter((m) => m.courseId === course.seq);
      expect(old.map((m) => [m.name, m.setter?.index, m.setter?.unassigned])).toEqual([["Blå · Setter 1", 1, []], ["Blå · Setter 2", 1, []]]);
      expect(old[0].setter?.controls.filter((id) => id !== c.issue.seq)).toEqual([31, 32, 41]);
      for (const m of old) {
        expect(m.validation.issues.map((i) => i.code)).not.toContain("setter_unassigned");
      }
      for (const m of listed.filter((x) => x.courseId === null)) {
        expect(m.setter?.unassigned).toEqual([]);
        expect(m.validation.valid).toBe(true);
      }
      for (const row of [flat, legacy]) {
        const sheet = await caller.courseMap.resolveSheet({ seq: row.seq });
        expect(sheet.sheet?.kind).toBe("setter");
        expect(sheet.sheet?.setter?.unassigned).toEqual([]);
        expect(sheet.block.title).toBe(row.name);
      }
      expect((await caller.courseMap.resolveSheet({ seq: legacy.seq })).block.rows.map((r) => r.code)).toEqual(["31", "32"]);
    });

    it("is printed by maps= and by setter=1, before the event's (§7's order: by course, the maps without one last); courses= and the unfiltered export leave it out; it never blocks setter=1", async () => {
      clearEventDocumentCaches();
      const pages = async (q: string) => {
        const res = await server.inject({ method: "GET", url: pdfUrl(q) });
        expect(res.statusCode).toBe(200);
        return (await PDFDocument.load(res.rawPayload)).getPageCount();
      };
      expect(await pages(`?maps=${flat.seq},${legacy.seq}`)).toBe(2);
      // The two of the event and the two old ones; 88 is missing from the old ones only, which blocks nothing.
      expect(await pages("?setter=1")).toBe(4);
      expect((await selectPrintPages(t.db, t.eventId, { setter: "1" })).map((p) => p.row.name)).toEqual(["Blå · Setter 1", "Blå · Setter 2", "Setter 1", "Setter 2"]);
      expect(await pages(`?courses=${course.seq}`)).toBe(1);
      expect(await pages("")).toBe(2);
    }, 90_000);

    it("every write refuses it and changes nothing, before the version token is looked at", async () => {
      const before = [await asStored(flat.id), await asStored(legacy.id)];
      const eventRows = await Promise.all((await setterRows()).map((r) => asStored(r.id)));
      const layout = courseMapLayoutSchema.parse(flat.layout);
      const [west] = await setterRows();
      for (const row of [flat, legacy]) {
        const refused: Array<[string, () => Promise<unknown>]> = [
          ["update", () => caller.courseMap.update({ id: row.seq, name: "Renamed" })],
          ["update, a stale token", () => caller.courseMap.update({ id: row.seq, name: "Renamed", baseVersion: "1" })],
          ["saveLayout, the whole layout", () => caller.courseMap.saveLayout({ id: row.seq, layout, windowCenter: null })],
          ["saveLayout, the whole layout, a stale token", () => caller.courseMap.saveLayout({ id: row.seq, layout, windowCenter: null, baseVersion: "1" })],
          ["saveLayout, Show names", () => caller.courseMap.saveLayout({ id: row.seq, layout, windowCenter: null, controlNames: true })],
          ["addLayout", () => caller.courseMap.addLayout({ id: row.seq })],
          ["useEventSizes", () => caller.courseMap.useEventSizes({ id: row.seq })],
          ["useEventSizes, a stale token", () => caller.courseMap.useEventSizes({ id: row.seq, baseVersion: "1" })],
          ["reorder", () => caller.courseMap.reorder({ courseId: course.seq, mapIds: [row.seq] })],
          ["loadTemplate", () => caller.layout.loadTemplate({ template: { source: "builtin", id: "a4-portrait" }, target: { map: row.seq }, mode: "add", changePaper: true })],
          ["loadTemplate, a stale token", () => caller.layout.loadTemplate({ template: { source: "builtin", id: "a4-portrait" }, target: { map: row.seq, mapBaseVersion: "1" }, mode: "add", changePaper: true })],
          ["recalculateSheet", () => caller.layout.recalculateSheet({ sheet: row.seq })],
          // As the sheet moved to: 31 is in the event's west map and in the old row's group.
          ["moveToSetter", () => caller.layout.moveToSetter({ controlId: 31, sheet: row.seq })],
          ["assignToSetters", () => caller.layout.assignToSetters({ moves: [{ sheet: row.seq, controls: [31] }] })],
          ["assignToSetters, beside a move to one of the event's", () => caller.layout.assignToSetters({ moves: [{ sheet: west.seq, controls: [41] }, { sheet: row.seq, controls: [31] }] })],
        ];
        for (const [what, write] of refused) {
          const error = await errorOf(write());
          expect([what, error.code]).toEqual([what, "PRECONDITION_FAILED"]);
          expect([what, error.message]).toEqual([what, expect.stringContaining("old setter map of one course")]);
        }
      }
      expect([await asStored(flat.id), await asStored(legacy.id)]).toEqual(before);
      // The movers look at the event's setter maps only: 31 moves between those, and the old rows keep it.
      const [, east] = await setterRows();
      await caller.layout.moveToSetter({ controlId: 31, sheet: east.seq });
      await caller.layout.moveToSetter({ controlId: 31, sheet: west.seq });
      expect([await asStored(flat.id), await asStored(legacy.id)]).toEqual(before);
      // So does assignToSetters, to a map and to none: 31 and 32 are in both old rows' groups.
      const out = await caller.layout.assignToSetters({ moves: [{ sheet: east.seq, controls: [31] }, { sheet: null, controls: [32] }] });
      expect(out.moved).toEqual([{ controlId: 31, from: west.seq, to: east.seq }, { controlId: 32, from: west.seq, to: null }]);
      await caller.layout.assignToSetters({ moves: [{ sheet: west.seq, controls: [31, 32] }] });
      expect([await asStored(flat.id), await asStored(legacy.id)]).toEqual(before);
      expect((await setterRows()).map((r) => new Set(groupOf(r)))).toEqual(eventRows.map((r) => new Set((JSON.parse(r) as { props: { controlIds: string[] } }).props.controlIds)));
    }, 90_000);

    it("Add to nearest and Generate leave it as it is: the event's setter maps are the ones replaced", async () => {
      const before = [await asStored(flat.id), await asStored(legacy.id)];
      expect((await caller.layout.adoptToSetters({})).sheets).toEqual([]);
      // With a control missing from the event's setter maps (and from the old rows' groups): the event's take it.
      const c89 = await t.db.control.create({ data: { eventId: t.eventId, codes: "89", xpos: -57, ypos: -3 } });
      const [west] = await setterRows();
      expect((await caller.layout.adoptToSetters({})).sheets.map((x) => [x.seq, x.added])).toEqual([[west.seq, [89]]]);
      expect(groupOf((await setterRows())[0])).toContain(c89.id);
      expect([await asStored(flat.id), await asStored(legacy.id)]).toEqual(before);
      const was = (await setterRows()).map((r) => r.seq);
      const made = await caller.layout.setterMaps({ groups: 2 });
      expect(made.sheets.map((x) => x.seq).some((seq) => was.includes(seq))).toBe(false);
      expect((await setterRows()).map((r) => r.name)).toEqual(["Setter 1", "Setter 2"]);
      expect([await asStored(flat.id), await asStored(legacy.id)]).toEqual(before);
      // Its Show names is its own: it does not turn the event's on.
      await t.db.courseMap.update({ where: { id: flat.id }, data: { props: { setter: 1, controlIds: [c.c31.id], controlNames: true } } });
      await caller.layout.setterMaps({ groups: 2 });
      expect((await setterRows()).every((r) => !("controlNames" in (r.props as object)))).toBe(true);
    }, 90_000);

    it("a removed course's old setter map is still listed and printed, and reports nothing", async () => {
      const doomed = await t.db.course.create({ data: { eventId: t.eventId, name: "Doomed", lengthM: 1000, climbM: 0, courseControls: { create: [{ position: 1, controlId: c.c31.id }] } } });
      const row = await oldSetterRow(doomed, [c.c31.id]);
      await caller.course.delete({ id: doomed.seq });
      expect((await t.db.course.findUniqueOrThrow({ where: { id: doomed.id } })).removed).toBe(true);
      const listed = (await caller.courseMap.list()).find((m) => m.seq === row.seq)!;
      expect(listed.setter?.unassigned).toEqual([]);
      const res = await server.inject({ method: "GET", url: pdfUrl("?setter=1") });
      expect(res.statusCode).toBe(200);
      expect((await errorOf(caller.layout.recalculateSheet({ sheet: row.seq }))).code).toBe("PRECONDITION_FAILED");
      await caller.courseMap.delete({ id: row.seq });
      expect(await t.db.courseMap.count({ where: { id: row.id } })).toBe(0);
    }, 90_000);

    it("is deleted as any map", async () => {
      await caller.courseMap.delete({ id: legacy.seq });
      expect(await t.db.courseMap.count({ where: { id: legacy.id } })).toBe(0);
      expect(await t.db.courseMap.count({ where: { id: flat.id } })).toBe(1);
    });
  });

  it("maps.pdf?setter=1 without setter maps says so", async () => {
    await t.db.courseMap.deleteMany({ where: { eventId: t.eventId, kind: "setter" } });
    const res = await server.inject({ method: "GET", url: pdfUrl("?setter=1") });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/No setter maps/);
  });

  it("two first Generates at once run one after the other: the lock holds while the event has no setter map (K11 review)", async () => {
    expect(await t.db.courseMap.count({ where: { eventId: t.eventId, kind: "setter" } })).toBe(0);
    const made = await Promise.all([caller.layout.setterMaps({ groups: 2 }), caller.layout.setterMaps({ groups: 2 })]);
    const rows = await setterRows();
    expect(rows.map((r) => r.name)).toEqual(["Setter 1", "Setter 2"]);
    // The rows left are those of the Generate that ran second, whole.
    expect(made.map((m) => m.sheets.map((x) => x.seq))).toContainEqual(rows.map((r) => r.seq));
  }, 90_000);
});

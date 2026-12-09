/**
 * Templates by key, auto sheets, the retired class overrides and old class
 * rows (slice K, K14), `maps.pdf?classes=` and the sheet / template version
 * tokens (docs/course-layout.md §2, §5–§7; slice D, row D8).
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { course as courseShared, defaultMapAppearance, versionConflictOf } from "@oxygen/shared";
import { buildPrintJob, registerCourseMapRoutes } from "../../course-maps/routes.js";
import { legacySizeContext } from "../../course-geometry.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { classUpsertPayload } from "../../referenceJournal.js";

const fixture = resolve(__dirname, "../../../../../e2e/test.ocd");
const migration = readFileSync(resolve(__dirname, "../../../prisma/migrations/20261103120000_auto_templates/migration.sql"), "utf8");

const settings = {
  printMarginMm: 3,
  mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
  appearance: defaultMapAppearance,
};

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

async function errorOf(p: Promise<unknown>): Promise<{ code?: string; cause?: unknown; message: string }> {
  try {
    await p;
  } catch (e) {
    return e as { code?: string; cause?: unknown; message: string };
  }
  throw new Error("expected a rejection");
}

/** A course of four controls around (0, 0), extent 60 × 20 mm on the map. */
async function seedCourse(t: TestEventContext, name: string, spread = 1) {
  const mk = (codes: string, xpos: number, ypos: number, status?: string) =>
    t.db.control.create({ data: { eventId: t.eventId, codes, xpos: xpos * spread, ypos: ypos * spread, ...(status ? { status } : {}) } });
  const a = await mk(`${name}1`, -30, 0);
  const b = await mk(`${name}2`, 30, 10);
  const c = await mk(`${name}3`, 0, -10);
  return t.db.course.create({
    data: {
      eventId: t.eventId,
      name,
      lengthM: 1500,
      climbM: 10,
      courseControls: { create: [a, b, c].map((ctl, i) => ({ position: i + 1, controlId: ctl.id })) },
    },
  });
}

/**
 * An old class row (`course_maps.class_id`, K14): class layouts are retired and no procedure makes one any more,
 * so a test that needs one inserts it as D8's `autoSheets` wrote them.
 */
function oldClassRow(t: TestEventContext, o: { courseId: string; classId: string; templateId: string; name?: string; overrides?: Record<string, unknown>; sectionIndex?: number }) {
  return t.db.courseMap.create({
    data: {
      eventId: t.eventId, courseId: o.courseId, classId: o.classId, templateId: o.templateId, kind: "course",
      name: o.name ?? "Old class layout", overrides: o.overrides ?? {}, sectionIndex: o.sectionIndex ?? 0, version: 7n,
    },
  });
}

describe("auto_key backfill — the migration's data step (09 §5, decision (3))", () => {
  let t: TestEventContext;
  beforeAll(async () => {
    t = await createTestEvent("auto_key_backfill");
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("derives every key and marks all but the busiest (then oldest) template of a key extra; no sheet moves, no renames", async () => {
    const db = t.db;
    // Rows as an older image left them: no key; extra for now so the index allows the key write.
    const mk = (name: string, data: Record<string, unknown>, createdAt: string) =>
      db.mapTemplate.create({ data: { eventId: t.eventId, name, printScale: 10000, settings, isExtra: true, createdAt: new Date(createdAt), ...data } });
    const oldIdle = await mk("Old idle", {}, "2026-01-01T00:00:00Z");
    const busy = await mk("Busy", {}, "2026-02-01T00:00:00Z");
    const tieOld = await mk("Tie old", { orientation: "landscape" }, "2026-01-01T00:00:00Z");
    const tieNew = await mk("Tie new", { orientation: "landscape" }, "2026-03-01T00:00:00Z");
    const custom = await mk("Custom", { paper: "custom", paperWidthMm: 200, paperHeightMm: 300, printScale: 4000 }, "2026-01-01T00:00:00Z");
    const course = await seedCourse(t, "B");
    const sheets = [
      await db.courseMap.create({ data: { eventId: t.eventId, name: "s1", courseId: course.id, templateId: busy.id } }),
      await db.courseMap.create({ data: { eventId: t.eventId, name: "s2", courseId: course.id, templateId: busy.id } }),
      await db.courseMap.create({ data: { eventId: t.eventId, name: "s3", courseId: course.id, templateId: oldIdle.id } }),
    ];

    // The migration's two backfill statements, scoped to this event.
    const backfill = migration.slice(migration.indexOf("UPDATE \"oxygen\".\"map_templates\"\nSET \"auto_key\""), migration.indexOf("-- At most one auto template"));
    const statements = backfill
      .replace(/^\s*--.*$/gm, "")
      .replace('WHERE "auto_key" IS NULL;', `WHERE "auto_key" IS NULL AND "event_id" = ${t.eventId};`)
      .replace('FROM "oxygen"."map_templates" t\n)', `FROM "oxygen"."map_templates" t WHERE t."event_id" = ${t.eventId}\n)`)
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements).toHaveLength(2);
    for (const sql of statements) await db.$executeRawUnsafe(sql);

    const rows = new Map((await db.mapTemplate.findMany({ where: { eventId: t.eventId } })).map((r) => [r.id, r]));
    expect(rows.get(busy.id)).toMatchObject({ autoKey: "A4-portrait-10000", isExtra: false, name: "Busy" });
    expect(rows.get(oldIdle.id)).toMatchObject({ autoKey: "A4-portrait-10000", isExtra: true, name: "Old idle" });
    expect(rows.get(tieOld.id)).toMatchObject({ autoKey: "A4-landscape-10000", isExtra: false });
    expect(rows.get(tieNew.id)).toMatchObject({ autoKey: "A4-landscape-10000", isExtra: true });
    expect(rows.get(custom.id)).toMatchObject({ autoKey: "custom200x300-portrait-4000", isExtra: false });
    const after = await db.courseMap.findMany({ where: { id: { in: sheets.map((s) => s.id) } }, orderBy: { seq: "asc" } });
    expect(after.map((s) => s.templateId)).toEqual([busy.id, busy.id, oldIdle.id]);
  });
});

describe("templates by key (course-layout.md §5)", () => {
  let t: TestEventContext;
  let caller: ReturnType<typeof makeCaller>;
  beforeAll(async () => {
    t = await createTestEvent("auto_key_writes");
    caller = makeCaller(t.event);
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  // An event's templates are not written by create, update, duplicate or delete any more (K7b: they refuse,
  // course-maps.test.ts). The one write left that makes a template by hand is a load from the club's old
  // library, which still keys the row; `pickAutoTemplate` (which of a key's templates is the auto one) has its
  // unit test in shared.
  it("a template loaded from the club gets its key; a second one of that key is extra", async () => {
    const payload = { paper: "A4", paperWidthMm: null, paperHeightMm: null, orientation: "portrait", printScale: 7500, settings, objects: [] };
    const club = await t.db.clubMapTemplate.create({ data: { name: `auto-key-${randomBytes(4).toString("hex")}`, payload } });
    try {
      const first = await caller.mapTemplate.loadFromClub({ clubTemplateId: club.id.toString(), name: "Club A4" });
      expect(first.template).toMatchObject({ autoKey: "A4-portrait-7500", isExtra: false });
      const second = await caller.mapTemplate.loadFromClub({ clubTemplateId: club.id.toString(), name: "Other A4" });
      expect(second.template).toMatchObject({ autoKey: "A4-portrait-7500", isExtra: true });
      // A course's first map with that page takes the key's auto template as its anchor, not the extra one.
      const course = await seedCourse(t, "K");
      const made = await caller.mapTemplate.applyToCourses({ templateId: first.template.seq, courseIds: [course.seq] });
      expect(made).toMatchObject({ created: 1, updated: 0 });
      const list = await caller.mapTemplate.list();
      expect(list.find((r) => r.seq === first.template.seq)).toMatchObject({ isExtra: false, sheetCount: 1 });
      expect(list.find((r) => r.seq === second.template.seq)).toMatchObject({ isExtra: true, sheetCount: 0 });
    } finally {
      await t.db.clubMapTemplate.delete({ where: { id: club.id } });
    }
  });
});

describe("autoSheets and class overrides (course-layout.md §6)", () => {
  let t: TestEventContext;
  let caller: ReturnType<typeof makeCaller>;
  let course: { id: string; seq: number };
  let wide: { id: string; seq: number };
  let h21: { id: string; seq: number };
  let d21: { id: string; seq: number };

  beforeAll(async () => {
    t = await createTestEvent("auto_sheets");
    caller = makeCaller(t.event);
    await t.db.mapFile.create({ data: { eventId: t.eventId, fileName: "test.ocd", scale: 7500 } });
    clearEventDocumentCaches();
    course = await seedCourse(t, "Blå");
    // 252 mm wide at the map's scale: only a landscape A4 frame holds it.
    wide = await seedCourse(t, "Lång", 4.2);
    h21 = await t.db.class.create({ data: { eventId: t.eventId, name: "H21", courseId: course.id } });
    d21 = await t.db.class.create({ data: { eventId: t.eventId, name: "D21", courseId: course.id } });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  // What a new map's layout is, row by row, is flat-creators.test.ts; here the calls as the editor makes them.
  it("a course without a map gets one with its own layout, centred on the course, its key's auto template as its anchor; a second call creates nothing", async () => {
    const r = await caller.layout.autoSheets({ courseId: course.seq });
    expect(r.createdSheets).toHaveLength(1);
    expect(r.createdTemplates).toHaveLength(1);
    const templates = await caller.mapTemplate.list();
    // No map yet: A4 portrait at the map's scale (10 000 without a pinned document, as here).
    const auto = templates.find((x) => x.seq === r.createdTemplates[0])!;
    expect(auto).toMatchObject({ paper: "A4", orientation: "portrait", isExtra: false });
    expect(auto.name).toBe(`A4 portrait 1:${auto.printScale}`);
    expect(auto.autoKey).toBe(`A4-portrait-${auto.printScale}`);
    const sheet = await caller.courseMap.get({ seq: r.createdSheets[0] });
    expect(sheet).toMatchObject({ kind: "course", classId: null, sectionIndex: 0, windowCenter: null, name: "Blå", overrides: {}, objects: [] });
    expect(sheet.layout).toMatchObject({ paper: "A4", orientation: "portrait", printScale: auto.printScale, objects: [] });

    const again = await caller.layout.autoSheets({ courseId: course.seq });
    expect(again).toMatchObject({ createdSheets: [], createdTemplates: [], courseSheets: r.createdSheets });
  });

  it("the next course takes the event's most common layout and turns the page when only landscape holds it", async () => {
    const first = (await caller.courseMap.list())[0].layout!;
    const r = await caller.layout.autoSheets({ courseId: wide.seq });
    const made = (await caller.courseMap.get({ seq: r.createdSheets[0] })).layout!;
    expect(made).toMatchObject({ paper: "A4", orientation: "landscape", printScale: first.printScale, printMarginMm: first.printMarginMm, objects: [] });
    expect(made.mapFrame.width).toBeGreaterThan(made.mapFrame.height);
    const anchor = (await caller.mapTemplate.list()).find((x) => x.seq === r.createdTemplates[0])!;
    expect(anchor).toMatchObject({ autoKey: `A4-landscape-${first.printScale}`, isExtra: false });
  });

  it("setClassOverride is retired: a scale, a template and a clear are refused, and nothing is written (K14)", async () => {
    const extra = await t.db.mapTemplate.create({ data: { eventId: t.eventId, name: "H21 special", printScale: 7500, settings, objects: [] } });
    const sheets = await t.db.courseMap.count({ where: { eventId: t.eventId } });
    for (const input of [{ printScale: 10000 }, { sheetTemplateId: extra.seq }, { printScale: null, sheetTemplateId: null }]) {
      const e = await errorOf(caller.layout.setClassOverride({ classId: h21.seq, ...input }));
      expect(e.code).toBe("PRECONDITION_FAILED");
    }
    expect(await t.db.class.findUniqueOrThrow({ where: { id: h21.id }, select: { printScale: true, sheetTemplateId: true } })).toEqual({ printScale: null, sheetTemplateId: null });
    expect(await t.db.courseMap.count({ where: { eventId: t.eventId } })).toBe(sheets);
    await t.db.mapTemplate.delete({ where: { id: extra.id } });
  });

  it("a class with a stored override gets no class sheet and no template at its scale from autoSheets; the columns are not journaled (K14)", async () => {
    // Stored before K14 (or on another instance): the columns are still there until the drop.
    await t.db.class.update({ where: { id: h21.id }, data: { printScale: 4000 } });
    const r = await caller.layout.autoSheets({ courseId: course.seq });
    expect(r).toMatchObject({ createdSheets: [], createdTemplates: [] });
    expect(r).not.toHaveProperty("classSheets");
    expect(await t.db.courseMap.count({ where: { classId: h21.id } })).toBe(0);
    expect((await caller.mapTemplate.list()).some((x) => x.printScale === 4000)).toBe(false);
    // The editor's read of the course's classes still says what is stored.
    const overrides = await caller.layout.classOverrides({ courseId: course.seq });
    expect(overrides.find((c) => c.seq === h21.seq)).toMatchObject({ printScale: 4000, sheetTemplateSeq: null, sheets: [] });
    const payload = await classUpsertPayload(t.db, h21.id);
    expect(payload.fields).not.toHaveProperty("printScale");
    expect(payload.fields).not.toHaveProperty("sheetTemplateId");
  });

  it("an old class row survives autoSheets untouched when its class stops overriding and when the class moves to another course (K14)", async () => {
    const template = await t.db.mapTemplate.findFirstOrThrow({ where: { eventId: t.eventId, maps: { some: { courseId: course.id } } } });
    const old = await oldClassRow(t, { courseId: course.id, classId: d21.id, templateId: template.id, name: "Blå · D21", overrides: { printScale: 10000 } });
    const asStored = async () => {
      const r = await t.db.courseMap.findUniqueOrThrow({ where: { id: old.id } });
      return { courseId: r.courseId, templateId: r.templateId, overrides: r.overrides, version: r.version };
    };
    const before = await asStored();
    // The list says which sheet is a class's; the class's read lists it.
    const list = await caller.courseMap.list();
    expect(list.filter((m) => m.courseId === course.seq).map((m) => m.class?.name ?? null).sort()).toEqual(["D21", null]);
    expect((await caller.layout.classOverrides({ courseId: course.seq })).find((c) => c.seq === d21.seq)?.sheets).toEqual([old.seq]);
    // D21 has no override at all: D8 deleted such a row. Nothing deletes or re-points one now.
    expect((await caller.layout.autoSheets({ courseId: course.seq })).createdSheets).toEqual([]);
    expect(await asStored()).toEqual(before);
    // The class moves: the row stays where it was, under the course it was made for.
    await t.db.class.update({ where: { id: d21.id }, data: { courseId: wide.id } });
    await caller.layout.autoSheets({ courseId: wide.seq });
    await caller.layout.autoSheets({ courseId: course.seq });
    expect(await asStored()).toEqual(before);
    expect(await t.db.courseMap.count({ where: { classId: d21.id } })).toBe(1);
    await t.db.class.update({ where: { id: d21.id }, data: { courseId: course.id } });
    await t.db.courseMap.delete({ where: { id: old.id } });
  });

  it("autoSheets without a course covers every course", async () => {
    const extra = await seedCourse(t, "Grön");
    const r = await caller.layout.autoSheets({});
    expect(r.createdSheets).toHaveLength(1);
    expect(await t.db.courseMap.count({ where: { courseId: extra.id, classId: null } })).toBe(1);
  });
});

describe("part sheets of a map exchange (course-layout.md §6, course-layer.md §11, F5)", () => {
  let t: TestEventContext;
  let caller: ReturnType<typeof makeCaller>;
  let course: { id: string; seq: number };
  let exchange: { id: string };
  let h21: { id: string; seq: number };
  const pdfUrl = (q: string) => `/api/maps/${t.nameId}/maps.pdf${q}`;
  const own = () => t.db.courseMap.findMany({ where: { courseId: course.id, classId: null }, orderBy: [{ sortOrder: "asc" }, { seq: "asc" }] });
  const centreX = (w: { minX: number; width: number }) => w.minX + w.width / 2;

  beforeAll(async () => {
    t = await createTestEvent("part_sheets");
    caller = makeCaller(t.event);
    const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`parts-${randomBytes(4).toString("hex")}`)]);
    await applyEventMap(t.db, t.eventId, "test.ocd", bytes);
    clearEventDocumentCaches();
    const mk = (codes: string, xpos: number, ypos: number) => t.db.control.create({ data: { eventId: t.eventId, codes, xpos, ypos } });
    const a = await mk("41", -40, 0);
    exchange = await mk("42", 0, 5);
    const b = await mk("43", 40, 10);
    course = await t.db.course.create({
      data: { eventId: t.eventId, name: "Blå", lengthM: 3000, climbM: 20, courseControls: { create: [a, exchange, b].map((c, i) => ({ position: i + 1, controlId: c.id })) } },
    });
    h21 = await t.db.class.create({ data: { eventId: t.eventId, name: "H21", courseId: course.id } });
    // One part: one own sheet, and an old class row of H21's (K14: made by hand, with the class's stored scale).
    await caller.layout.autoSheets({ courseId: course.seq });
    await t.db.class.update({ where: { id: h21.id }, data: { printScale: 10000 } });
    const [first] = await own();
    await oldClassRow(t, { courseId: course.id, classId: h21.id, templateId: first.templateId!, name: "Blå · H21", overrides: { printScale: 10000 } });
    expect(await own()).toHaveLength(1);
  }, 90_000);
  afterAll(async () => {
    await t?.cleanup();
  });

  it("an exchange gives the course one own map per part, the new part a copy of part 1's layout; an old class row gets no part row (K14); idempotent", async () => {
    await t.db.control.update({ where: { id: exchange.id }, data: { kind: "map_exchange" } });
    const r = await caller.layout.autoSheets({ courseId: course.seq });
    expect(r.createdSheets).toHaveLength(1);
    const sheets = await own();
    expect(sheets.map((s) => [s.name, s.sectionIndex, s.windowCenter])).toEqual([["Blå", 0, null], ["Blå · part 2", 1, null]]);
    expect(new Set(sheets.map((s) => s.templateId)).size).toBe(1);
    expect(sheets[1].layout).not.toBeNull();
    expect(sheets[1].layout).toEqual(sheets[0].layout);
    expect(sheets[1].sortOrder).toBeGreaterThan(sheets[0].sortOrder);
    // The class keeps its one row: no part row is added for a class any more.
    const classSheets = await t.db.courseMap.findMany({ where: { classId: h21.id }, orderBy: { sectionIndex: "asc" } });
    expect(classSheets.map((s) => [s.name, s.sectionIndex])).toEqual([["Blå · H21", 0]]);
    expect((await caller.layout.autoSheets({ courseId: course.seq })).createdSheets).toEqual([]);
    const list = await caller.courseMap.list();
    expect(list.filter((m) => m.courseId === course.seq && !m.class).map((m) => m.sectionIndex)).toEqual([0, 1]);
  });

  it("resolveSheet of a part sheet draws that part, centred on its controls; the block carries the whole course and the 13.5 row", async () => {
    const [p1, p2] = await own();
    const one = await caller.courseMap.resolveSheet({ seq: p1.seq });
    const two = await caller.courseMap.resolveSheet({ seq: p2.seq });
    expect(two.sheet?.sectionIndex).toBe(1);
    // Part 1: 41 (-40) … 42 (0) → centre x −20; part 2: 42 (0) … 43 (40) → +20.
    expect(centreX(one.window)).toBeCloseTo(-20, 3);
    expect(centreX(two.window)).toBeCloseTo(20, 3);
    for (const sheet of [one, two]) {
      expect(sheet.block.rows.map((r) => (r.kind === "special" ? r.symbolKey : r.kind === "control" ? r.code : r.kind))).toEqual(["start", "41", "42", "13.5", "43", "finish"]);
    }
    // The course layer's view options carry the part: only the print path's `resolveSheet` sets it.
    const row = await t.db.courseMap.findUniqueOrThrow({ where: { id: p2.id }, include: { template: true, course: { include: { classes: { select: { name: true } }, courseControls: { orderBy: { position: "asc" }, include: { control: true } } } } } });
    const { resolveSheet } = await import("@oxygen/shared");
    const { sheetInputForMapRow } = await import("@oxygen/shared");
    const allControls = (await t.db.control.findMany({ where: { eventId: t.eventId, removed: false } })).map((c) => ({ ...c, name: c.name ?? "" }));
    const resolved = resolveSheet(sheetInputForMapRow(row, { event: { name: "E", date: new Date(0) }, allControls, mapInfo: { scale: 10000, meridianTiltDeg: null } }));
    expect(resolved.sheet.course.viewOptions.section).toBe(1);
    expect(resolved.sheet.course.sites.find((s) => s.id === exchange.id)?.kind).toBe("map_exchange");
  });

  it("maps.pdf?courses= prints one page per part", async () => {
    clearEventDocumentCaches();
    const res = await server.inject({ method: "GET", url: pdfUrl(`?courses=${course.seq}`) });
    expect(res.statusCode).toBe(200);
    expect((await PDFDocument.load(res.rawPayload)).getPageCount()).toBe(2);
  }, 60_000);

  it("each part's printed page draws only its part: part 1 start → 42, part 2 42 → finish (docs/bugfixes/part-sheet-whole-course.md)", async () => {
    // 42 is a map_exchange since the first test of this block. What maps.pdf composes, through the course layer the composer runs.
    const event = await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } });
    const { job } = await buildPrintJob(t.db, event, { courses: String(course.seq) }, { graphicBytes: false });
    expect(job.sheets).toHaveLength(2);
    const drawn = job.sheets.map((sheet) => {
      const { derivation } = courseShared.courseLayer({ ...sheet.course, objects: [], document: legacySizeContext() });
      const site = new Map(sheet.course.sites.map((s) => [s.id, s]));
      return {
        section: derivation.courses[0].section,
        kinds: sheet.course.sites.filter((s) => s.code === "42").map((s) => s.kind),
        sites: derivation.sites.map((d) => (d.role === "control" ? `${site.get(d.id)!.code}:${d.label?.text}` : d.role)),
      };
    });
    expect(drawn).toEqual([
      { section: { index: 0, count: 2 }, kinds: ["map_exchange"], sites: ["41:1", "42:2"] },
      { section: { index: 1, count: 2 }, kinds: ["map_exchange"], sites: ["42:2", "43:3"] },
    ]);
  }, 60_000);

  it("a deleted part sheet comes back on the next autoSheets only; removing the exchange keeps the part sheet", async () => {
    const [, p2] = await own();
    await caller.courseMap.delete({ id: p2.seq });
    expect(await own()).toHaveLength(1);
    const r = await caller.layout.autoSheets({ courseId: course.seq });
    expect(r.createdSheets).toHaveLength(1);
    expect((await own()).map((s) => s.sectionIndex)).toEqual([0, 1]);
    await t.db.control.update({ where: { id: exchange.id }, data: { kind: "control" } });
    expect((await caller.layout.autoSheets({ courseId: course.seq })).createdSheets).toEqual([]);
    expect(await own()).toHaveLength(2);
  });
});

describe("the all-controls sheet on demand (course-layout.md §6, E-pages)", () => {
  let t: TestEventContext;
  let caller: ReturnType<typeof makeCaller>;
  let course: { id: string; seq: number };

  beforeAll(async () => {
    t = await createTestEvent("all_controls_sheet");
    caller = makeCaller(t.event);
    await t.db.mapFile.create({ data: { eventId: t.eventId, fileName: "test.ocd", scale: 7500 } });
    clearEventDocumentCaches();
    course = await seedCourse(t, "Blå");
    // A second course 252 mm wide at the map's scale: the event's controls only fit landscape.
    await seedCourse(t, "Lång", 4.2);
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("{ courseId } leaves the all-controls sheet alone", async () => {
    const r = await caller.layout.autoSheets({ courseId: course.seq });
    expect(r.allControlsSheet).toBeNull();
    expect(await t.db.courseMap.count({ where: { eventId: t.eventId, kind: "all_controls" } })).toBe(0);
  });

  it("{ allControls: true } creates the map once with the most common course layout, turned to fit every control; idempotent", async () => {
    const portrait = (await caller.mapTemplate.list())[0];
    expect(portrait.orientation).toBe("portrait");
    const r = await caller.layout.autoSheets({ allControls: true });
    expect(r.allControlsSheet).not.toBeNull();
    expect(r.createdSheets).toEqual([r.allControlsSheet]);
    // Only the all-controls part ran: no course sheets answered.
    expect(r.courseSheets).toEqual([]);
    const sheet = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, kind: "all_controls" }, include: { template: true } });
    expect(sheet).toMatchObject({ seq: r.allControlsSheet, name: "All controls", courseId: null, classId: null, windowCenter: null });
    expect(sheet.layout).toMatchObject({ paper: "A4", orientation: "landscape", printScale: portrait.printScale, objects: [] });
    // Its anchor is the auto template of that key.
    expect(sheet.template).toMatchObject({ paper: "A4", orientation: "landscape", printScale: portrait.printScale, autoKey: `A4-landscape-${portrait.printScale}`, isExtra: false });
    expect(r.createdTemplates).toEqual([sheet.template!.seq]);

    const again = await caller.layout.autoSheets({ allControls: true });
    expect(again).toMatchObject({ allControlsSheet: r.allControlsSheet, createdSheets: [], createdTemplates: [] });
    const listed = await caller.courseMap.list();
    expect(listed.filter((m) => m.kind === "all_controls")).toHaveLength(1);
  });

  it("an all-controls map that lost its anchor gets one back; with { courseId } both parts run", async () => {
    await t.db.courseMap.updateMany({ where: { eventId: t.eventId, kind: "all_controls" }, data: { templateId: null } });
    const r = await caller.layout.autoSheets({ courseId: course.seq, allControls: true });
    expect(r.createdSheets).toEqual([]);
    expect(r.courseSheets).toHaveLength(1);
    const sheet = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, kind: "all_controls" }, include: { template: true } });
    expect(sheet.seq).toBe(r.allControlsSheet);
    expect(sheet.template?.orientation).toBe("landscape");
  });
});

describe("sheet version tokens (course-layout.md §2)", () => {
  let t: TestEventContext;
  let caller: ReturnType<typeof makeCaller>;
  beforeAll(async () => {
    t = await createTestEvent("layout_versions");
    caller = makeCaller(t.event);
    await t.db.mapFile.create({ data: { eventId: t.eventId, fileName: "test.ocd", scale: 7500 } });
    clearEventDocumentCaches();
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("saveLayout's fields form on an older map refuses a stale baseVersion with CONFLICT and the row now; no token keeps last-writer-wins", async () => {
    const course = await seedCourse(t, "V");
    const r = await caller.layout.autoSheets({ courseId: course.seq });
    // The fields form is an older map's (a row read from its template): the made map is written as one.
    await t.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "event_id" = ${t.eventId} AND "seq" = ${r.courseSheets[0]}`);
    const read = await caller.courseMap.resolveSheet({ seq: r.courseSheets[0] });
    const sheetBase = read.sheet!.version;
    expect(sheetBase).not.toBe("0");
    const write = { id: read.sheet!.seq, windowCenter: { x: 1, y: 2 }, printScale: read.template.printScale, description: read.template.settings.description, objects: [] };
    const ok = await caller.courseMap.saveLayout({ ...write, baseVersion: sheetBase });
    expect(BigInt(ok.version)).toBeGreaterThan(BigInt(sheetBase));
    const stale = await errorOf(caller.courseMap.saveLayout({ ...write, windowCenter: { x: 9, y: 9 }, baseVersion: sheetBase }));
    expect(stale.code).toBe("CONFLICT");
    const data = versionConflictOf((stale.cause as { data?: unknown }).data);
    expect(data).toMatchObject({ kind: "sheet", id: read.sheet!.seq, version: ok.version, differing: null });
    expect((await caller.courseMap.get({ seq: read.sheet!.seq })).windowCenter).toEqual({ x: 1, y: 2 });
    await caller.courseMap.saveLayout({ ...write, windowCenter: { x: 3, y: 3 } });
    expect((await caller.courseMap.get({ seq: read.sheet!.seq })).windowCenter).toEqual({ x: 3, y: 3 });
    // A template has no write left to carry a token (K7b): `mapTemplate.update` refuses before it reads one.
    expect((await errorOf(caller.mapTemplate.update({ id: read.template.seq, objects: [], baseVersion: read.template.version }))).code).toBe("PRECONDITION_FAILED");
  });
});

describe("maps.pdf?classes= (course-layout.md §7)", () => {
  let t: TestEventContext;
  let caller: ReturnType<typeof makeCaller>;
  let h21Seq: number;
  let d21Seq: number;
  let courseSeq: number;
  const pdfUrl = (q: string) => `/api/maps/${t.nameId}/maps.pdf${q}`;

  beforeAll(async () => {
    t = await createTestEvent("maps_pdf_classes");
    caller = makeCaller(t.event);
    const bytes = Buffer.concat([readFileSync(fixture), Buffer.from(`classes-${randomBytes(4).toString("hex")}`)]);
    await applyEventMap(t.db, t.eventId, "test.ocd", bytes);
    clearEventDocumentCaches();
    const course = await seedCourse(t, "Röd");
    courseSeq = course.seq;
    const h21 = await t.db.class.create({ data: { eventId: t.eventId, name: "H21", courseId: course.id } });
    const d21 = await t.db.class.create({ data: { eventId: t.eventId, name: "D21", courseId: course.id } });
    h21Seq = h21.seq;
    d21Seq = d21.seq;
    await caller.layout.autoSheets({ courseId: course.seq });
    // These tests are about older maps (rows read from their template), which no procedure makes any more
    // (K7b): the made map is written as one. Its anchor has the same page, so it prints the same.
    await t.db.$executeRawUnsafe(`UPDATE "oxygen"."course_maps" SET "layout" = NULL WHERE "event_id" = ${t.eventId}`);
    // H21 has an old class row at its stored scale (K14: made by hand); D21 has none.
    await t.db.class.update({ where: { id: h21.id }, data: { printScale: 10000 } });
    const own = await t.db.courseMap.findFirstOrThrow({ where: { courseId: course.id, classId: null } });
    await oldClassRow(t, { courseId: course.id, classId: h21.id, templateId: own.templateId!, name: "Röd · H21", overrides: { printScale: 10000 } });
  }, 90_000);
  afterAll(async () => {
    await t?.cleanup();
  });

  it("`?classes=` composes one page per class; courses and all leave class sheets out", async () => {
    clearEventDocumentCaches();
    const res = await server.inject({ method: "GET", url: pdfUrl(`?classes=${h21Seq},${d21Seq}`) });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-print-pipeline"]).toBeUndefined();
    expect((await PDFDocument.load(res.rawPayload)).getPageCount()).toBe(2);

    const course = await server.inject({ method: "GET", url: pdfUrl(`?courses=${courseSeq}`) });
    expect((await PDFDocument.load(course.rawPayload)).getPageCount()).toBe(1);
    const all = await server.inject({ method: "GET", url: pdfUrl("") });
    expect((await PDFDocument.load(all.rawPayload)).getPageCount()).toBe(1);

    expect((await server.inject({ method: "GET", url: pdfUrl(`?classes=${h21Seq}&courses=${courseSeq}`) })).statusCode).toBe(400);
    expect((await server.inject({ method: "GET", url: pdfUrl("?classes=99999") })).statusCode).toBe(400);
  }, 60_000);

  /** What a selection prints, per sheet: the class named in the header, the scale text, the copies. */
  const sheetsOf = async (query: Record<string, string>) => {
    const event = await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } });
    const { job } = await buildPrintJob(t.db, event, query, { graphicBytes: false });
    return job.sheets.map((s) => ({ classes: s.textValues.classes, scale: s.textValues.scale, copies: s.copies ?? 1 }));
  };
  const course = () => t.db.course.findFirstOrThrow({ where: { eventId: t.eventId, seq: courseSeq } });
  const cls = (seq: number) => t.db.class.findFirstOrThrow({ where: { eventId: t.eventId, seq } });
  const oldRow = async () => t.db.courseMap.findFirstOrThrow({ where: { classId: (await cls(h21Seq)).id } });

  it("a class with an old class row prints that row as it is; a class without prints its course's sheet with the header narrowed (K14)", async () => {
    const own = (await sheetsOf({ courses: String(courseSeq) }))[0];
    const [h21] = await sheetsOf({ classes: String(h21Seq) });
    expect(h21.classes).toBe("H21");
    expect(h21.scale).toBe("1:10000");
    expect(h21.scale).not.toBe(own.scale);
    // The class's stored scale is not read for its own old row: changed, the row prints as it did.
    await t.db.class.update({ where: { id: (await cls(h21Seq)).id }, data: { printScale: 4000 } });
    expect(await sheetsOf({ classes: String(h21Seq) })).toEqual([h21]);
    expect(await sheetsOf({ classes: String(d21Seq) })).toEqual([{ ...own, classes: "D21" }]);
  }, 60_000);

  it("a stored override is still applied to a legacy course sheet printed for a class without rows of its own (K14: until the row is flat)", async () => {
    const d21 = await cls(d21Seq);
    await t.db.class.update({ where: { id: d21.id }, data: { printScale: 5000 } });
    try {
      expect((await sheetsOf({ classes: String(d21Seq) })).map((x) => x.scale)).toEqual(["1:5000"]);
    } finally {
      await t.db.class.update({ where: { id: d21.id }, data: { printScale: null } });
    }
  }, 60_000);

  it("copies=runners counts the class's runners on an old class row; courses= and all leave the row out, maps= prints it (K14)", async () => {
    const h21 = await cls(h21Seq);
    for (const name of ["A", "B", "C"]) await t.db.runner.create({ data: { eventId: t.eventId, name, classId: h21.id } });
    await t.db.runner.create({ data: { eventId: t.eventId, name: "D", classId: (await cls(d21Seq)).id } });
    expect((await sheetsOf({ classes: String(h21Seq), copies: "runners" })).map((x) => [x.classes, x.copies])).toEqual([["H21", 3]]);
    expect((await sheetsOf({ classes: `${h21Seq},${d21Seq}`, copies: "runners", spare: "1" })).map((x) => [x.classes, x.copies])).toEqual([["H21", 4], ["D21", 2]]);
    expect(await sheetsOf({ courses: String(courseSeq) })).toHaveLength(1);
    expect(await sheetsOf({})).toHaveLength(1);
    expect((await sheetsOf({ maps: String((await oldRow()).seq) })).map((x) => x.scale)).toEqual(["1:10000"]);
  }, 60_000);

  it("a class that moved to another course prints the new course's sheets, not its old row (K14)", async () => {
    const other = await seedCourse(t, "Gul");
    await caller.layout.autoSheets({ courseId: other.seq });
    const h21 = await cls(h21Seq);
    await t.db.class.update({ where: { id: h21.id }, data: { courseId: other.id, printScale: null } });
    try {
      const [printedFor] = await sheetsOf({ classes: String(h21Seq) });
      const [gul] = await sheetsOf({ courses: String(other.seq) });
      expect(printedFor).toEqual({ ...gul, classes: "H21" });
      // The row is still there, listed under the course it was made for, and prints by its seq.
      expect((await oldRow()).courseId).toBe((await course()).id);
    } finally {
      await t.db.class.update({ where: { id: h21.id }, data: { courseId: (await course()).id, printScale: 10000 } });
    }
  }, 60_000);

  it("an old row of a removed class stays: `?classes=` no longer finds the class, `maps=` still prints the row (K14)", async () => {
    const h21 = await cls(h21Seq);
    const row = await oldRow();
    // Removed as the product removes it, so a later hard delete (which would cascade to the row) fails here.
    await caller.class.delete({ id: h21Seq });
    try {
      // A class is removed by a flag, so nothing cascades to its row and no automation deletes it.
      expect((await t.db.class.findUniqueOrThrow({ where: { id: h21.id } })).removed).toBe(true);
      expect((await caller.layout.autoSheets({ courseId: courseSeq })).createdSheets).toEqual([]);
      expect(await t.db.courseMap.count({ where: { id: row.id } })).toBe(1);
      expect((await caller.courseMap.list()).some((m) => m.seq === row.seq)).toBe(true);
      await expect(sheetsOf({ classes: String(h21Seq) })).rejects.toThrow(/classes were not found/);
      expect((await sheetsOf({ maps: String(row.seq) })).map((x) => x.scale)).toEqual(["1:10000"]);
    } finally {
      await t.db.class.update({ where: { id: h21.id }, data: { removed: false } });
    }
  }, 60_000);

  it("an old class row whose template was deleted cannot print: its class prints the course's sheet, `maps=` refuses it, the list still has it (K14)", async () => {
    const h21 = await cls(h21Seq);
    const row = await oldRow();
    // 4000 tells the two apart: the old row never reads the class's scale, the course's legacy sheet does.
    await t.db.class.update({ where: { id: h21.id }, data: { printScale: 4000 } });
    await t.db.courseMap.update({ where: { id: row.id }, data: { templateId: null } });
    try {
      expect((await sheetsOf({ classes: String(h21Seq) })).map((x) => [x.classes, x.scale])).toEqual([["H21", "1:4000"]]);
      await expect(sheetsOf({ maps: String(row.seq) })).rejects.toThrow(/has no template/);
      const listed = (await caller.courseMap.list()).find((m) => m.seq === row.seq);
      expect(listed).toMatchObject({ class: { name: "H21" }, resolved: null });
      // Still read-only, still deletable (the delete is the last test's).
      expect((await errorOf(caller.courseMap.update({ id: row.seq, name: "Renamed" }))).code).toBe("PRECONDITION_FAILED");
    } finally {
      await t.db.courseMap.update({ where: { id: row.id }, data: { templateId: row.templateId } });
      await t.db.class.update({ where: { id: h21.id }, data: { printScale: 10000 } });
    }
  }, 60_000);

  it("an old class row is read-only at the API: saveLayout (both forms), update and reorder are refused and change nothing; delete removes it (K14)", async () => {
    const row = await oldRow();
    const asStored = async () => {
      const r = await t.db.courseMap.findUniqueOrThrow({ where: { id: row.id } });
      return JSON.stringify({ name: r.name, templateId: r.templateId, windowCenter: r.windowCenter, overrides: r.overrides, objects: r.objects, layout: r.layout, version: String(r.version) });
    };
    const before = await asStored();
    const layout = (await caller.courseMap.list()).find((m) => m.seq === row.seq)!.resolved!.document;
    const { storedLayoutOf } = await import("@oxygen/shared");
    const refused = [
      () => caller.courseMap.saveLayout({ id: row.seq, windowCenter: { x: 0, y: 0 }, printScale: 7500, description: settings.description, objects: [] }),
      () => caller.courseMap.saveLayout({ id: row.seq, layout: storedLayoutOf(layout), windowCenter: null }),
      () => caller.courseMap.update({ id: row.seq, name: "Renamed" }),
      () => caller.courseMap.update({ id: row.seq, objects: [] }),
      // Before the token is looked at: a stale one gets the same answer, not a CONFLICT.
      () => caller.courseMap.update({ id: row.seq, name: "Renamed", baseVersion: "1" }),
      // The same for saveLayout: the refusal comes before the token in both forms.
      () => caller.courseMap.saveLayout({ id: row.seq, windowCenter: { x: 0, y: 0 }, printScale: 7500, description: settings.description, objects: [], baseVersion: "1" }),
      () => caller.courseMap.saveLayout({ id: row.seq, layout: storedLayoutOf(layout), windowCenter: null, baseVersion: "1" }),
      () => caller.courseMap.reorder({ courseId: courseSeq, mapIds: [row.seq] }),
    ];
    for (const write of refused) expect((await errorOf(write())).code).toBe("PRECONDITION_FAILED");
    expect(await asStored()).toBe(before);
    // Applying a template to the course writes the course's own sheets only.
    const own = await t.db.courseMap.findFirstOrThrow({ where: { courseId: row.courseId, classId: null }, include: { template: true } });
    await caller.mapTemplate.applyToCourses({ templateId: own.template!.seq, courseIds: [courseSeq] });
    expect(await asStored()).toBe(before);
    // The class's read of a page is gone with Class view.
    expect((await errorOf(caller.courseMap.resolveSheet({ classSeq: h21Seq } as never))).code).toBe("BAD_REQUEST");
    await caller.courseMap.delete({ id: row.seq });
    expect(await t.db.courseMap.count({ where: { id: row.id } })).toBe(0);
    // Without its old row the class prints its course's sheet again (its stored scale applied: the sheet is a legacy row).
    expect((await sheetsOf({ classes: String(h21Seq) })).map((x) => [x.classes, x.scale])).toEqual([["H21", "1:10000"]]);
  }, 60_000);
});

/**
 * The event's overprint sizes (slice K, K13; docs/course-layout.md §10): the `events.overprint` column, the
 * sizes a sheet prints and the editor reads (a map's own sizes, else the event's), and `course.getOverprint` /
 * `course.setOverprint`.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultMapAppearance, storedLayoutOf } from "@oxygen/shared";
import { buildPrintJob } from "../../course-maps/routes.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";

const fixture = resolve(__dirname, "../../../../../e2e/test.ocd");
const suffix = randomBytes(4).toString("hex");

let t: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let courseSeq: number;
let ownSeq: number;

const IOF = { circle: 1, line: 1, number: 1 };

async function seedCourse(name: string) {
  const mk = (codes: string, xpos: number, ypos: number) => t.db.control.create({ data: { eventId: t.eventId, codes, xpos, ypos } });
  const controls = [await mk(`${name}1`, -30, 0), await mk(`${name}2`, 30, 10), await mk(`${name}3`, 0, -10)];
  return t.db.course.create({
    data: { eventId: t.eventId, name, lengthM: 1500, climbM: 10, courseControls: { create: controls.map((c, i) => ({ position: i + 1, controlId: c.id })) } },
  });
}

/** The stored value, written straight to the row (the procedures have their own tests below). */
const store = (overprint: object) => t.db.event.update({ where: { id: t.eventId }, data: { overprint } });

/** What a selection prints, per sheet: its name and the overprint sizes of its course layer. */
async function printed(query: Record<string, string> = {}) {
  const event = await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } });
  const { job } = await buildPrintJob(t.db, event, query, { graphicBytes: false });
  return job.sheets.map((s) => ({ label: s.label, sizes: s.course.appearance }));
}

beforeAll(async () => {
  t = await createTestEvent("event_overprint");
  caller = makeCaller(t.event);
  await applyEventMap(t.db, t.eventId, "test.ocd", Buffer.concat([readFileSync(fixture), Buffer.from(`overprint-${suffix}`)]));
  clearEventDocumentCaches();
  const course = await seedCourse("Röd");
  courseSeq = course.seq;
  // A course sheet, the all-controls sheet and one setter map, all on templates with the default sizes.
  await caller.layout.autoSheets({ courseId: course.seq, allControls: true });
  await caller.layout.setterMaps({ groups: 1 });
  // A second course whose template has sizes of its own (a 3 mm circle radius: 1.2 times the default).
  const own = await seedCourse("Egen");
  ownSeq = own.seq;
  // An older map on that template, written as rows (K7b: no procedure makes a template or a map read from one).
  const template = await t.db.mapTemplate.create({
    data: {
      eventId: t.eventId, name: "Own sizes", printScale: 7500, objects: [],
      settings: {
        printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
        appearance: { ...defaultMapAppearance, circleRadiusMm: 3 },
      },
    },
  });
  await t.db.courseMap.create({ data: { eventId: t.eventId, name: own.name, kind: "course", courseId: own.id, templateId: template.id } });
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
  await disconnect();
});

describe("the column `events.overprint` (course-layout.md §10 \"Stored\")", () => {
  it("a new event has {}: an insert that does not name the column takes the default", async () => {
    const rows = await t.db.$queryRawUnsafe<{ overprint: unknown }[]>(`SELECT overprint FROM oxygen.events WHERE id = $1`, t.eventId);
    expect(rows).toEqual([{ overprint: {} }]);
    expect((await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } })).overprint).toEqual({});
  });

  it("only an object is stored: a JSON null, an array and a scalar are refused by the check", async () => {
    for (const bad of ["null", "[]", "1.2", '"x"']) {
      await expect(t.db.$executeRawUnsafe(`UPDATE oxygen.events SET overprint = $1::jsonb WHERE id = $2`, bad, t.eventId), bad).rejects.toThrow(/events_overprint_check/);
    }
    await expect(t.db.$executeRawUnsafe(`UPDATE oxygen.events SET overprint = NULL WHERE id = $1`, t.eventId)).rejects.toThrow();
    expect((await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } })).overprint).toEqual({});
  });
});

describe("which sizes a sheet draws (course-layout.md §10; course-print.md §5.1)", () => {
  it("without a value every sheet prints the IOF sizes, written 1, 1, 1 in that order", async () => {
    const sheets = await printed({ courses: String(courseSeq) });
    expect(sheets).toHaveLength(1);
    expect(JSON.stringify(sheets[0].sizes)).toBe('{"circle":1,"line":1,"number":1}');
    for (const s of await printed({ allControls: "1" })) expect(s.sizes, s.label).toEqual(IOF);
  });

  it("the event's value reaches the course sheet, the all-controls sheet and the setter map, in the print job and in the editor's read", async () => {
    await store({ circle: 1.2, number: 0.9 });
    try {
      const want = { circle: 1.2, line: 1, number: 0.9 };
      const rows = (await caller.courseMap.list()).filter((m) => m.kind !== "course" || m.courseId === courseSeq);
      expect(rows.map((m) => m.kind).sort()).toEqual(["all_controls", "course", "setter"]);
      for (const m of rows) {
        const [sheet] = await printed({ maps: String(m.seq) });
        expect(sheet.sizes, m.kind).toEqual(want);
        expect((await caller.courseMap.resolveSheet({ seq: m.seq })).appearance, m.kind).toEqual(want);
      }
      // A template's own view of a template without sizes of its own: the event's too.
      const plain = (await caller.courseMap.resolveSheet({ seq: rows.find((m) => m.kind === "course")!.seq })).template;
      expect((await caller.courseMap.resolveSheet({ templateSeq: plain.seq, courseSeq })).appearance).toEqual(want);
    } finally {
      await store({});
    }
  });

  it("a map whose template has sizes of its own keeps them whole, legacy and made flat; no field comes from the event", async () => {
    const row = (await caller.courseMap.list()).find((m) => m.courseId === ownSeq)!;
    const own = async () => {
      const [sheet] = await printed({ maps: String(row.seq) });
      const read = await caller.courseMap.resolveSheet({ seq: row.seq });
      expect(read.appearance).toEqual(sheet.sizes);
      return sheet.sizes;
    };
    const before = await own();
    expect(before.circle).toBeCloseTo(1.2, 9);
    expect(before).toMatchObject({ line: 1, number: 1 });
    await store({ circle: 2, line: 2, number: 2 });
    try {
      expect(await own()).toEqual(before);
      // The same row flat: its layout carries the sizes (`layout.appearance`), and they still win.
      const stored = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq: row.seq } });
      const layout = storedLayoutOf((await caller.courseMap.list()).find((m) => m.seq === row.seq)!.resolved!.document);
      expect(layout.appearance).toBeDefined();
      await t.db.courseMap.update({ where: { id: stored.id }, data: { layout } });
      expect(await own()).toEqual(before);
      // Flat without sizes of its own: the event's.
      const { appearance: _dropped, ...plain } = layout;
      await t.db.courseMap.update({ where: { id: stored.id }, data: { layout: plain } });
      expect(await own()).toEqual({ circle: 2, line: 2, number: 2 });
    } finally {
      await store({});
    }
  });

  it("a stored value that does not parse prints the IOF sizes instead of failing the print", async () => {
    await store({ circle: -1 });
    try {
      expect((await printed({ courses: String(courseSeq) }))[0].sizes).toEqual(IOF);
      expect((await caller.course.getOverprint()).overprint).toEqual({});
    } finally {
      await store({});
    }
  });
});

describe("course.getOverprint / course.setOverprint (course-layout.md §10 \"API and ownership\")", () => {
  const versions = async () => (await t.db.courseMap.findMany({ where: { eventId: t.eventId }, orderBy: { seq: "asc" } })).map((m) => String(m.version));

  it("round trip; a key equal to 1 is not stored; an empty value is the IOF sizes again; no sheet's token moves", async () => {
    const before = await versions();
    expect(await caller.course.getOverprint()).toEqual({ overprint: {} });
    expect(await caller.course.setOverprint({ overprint: { circle: 1.25, line: 1, number: 0.8 } })).toEqual({ success: true, overprint: { circle: 1.25, number: 0.8 } });
    expect((await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } })).overprint).toEqual({ circle: 1.25, number: 0.8 });
    expect(await caller.course.getOverprint()).toEqual({ overprint: { circle: 1.25, number: 0.8 } });
    expect((await printed({ courses: String(courseSeq) }))[0].sizes).toEqual({ circle: 1.25, line: 1, number: 0.8 });
    expect(await caller.course.setOverprint({ overprint: {} })).toEqual({ success: true, overprint: {} });
    expect((await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } })).overprint).toEqual({});
    expect(await versions()).toEqual(before);
  });

  it("refuses a value out of bounds or with another key, and stores nothing", async () => {
    for (const bad of [{ circle: 0 }, { line: -0.5 }, { number: 31 }, { purple: "#000000" }, { circle: 1.2, extra: 1 }]) {
      await expect(caller.course.setOverprint({ overprint: bad as never }), JSON.stringify(bad)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect((await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } })).overprint).toEqual({});
  });

  it("the write takes courses.edit: a viewer and a kiosk are refused; both read it", async () => {
    const key = `k-${suffix}`;
    await t.db.event.update({ where: { id: t.eventId }, data: { kioskKey: key } });
    const kiosk = makeCaller({ ...t.event, kioskKey: key }, { user: null, authEnabled: true, authMode: "proxy", kioskKey: key });
    const viewer = await t.db.user.create({ data: { email: `viewer@k13-${suffix}.example`, displayName: "Viewer", isAdmin: false, active: true } });
    const group = await t.db.permissionGroup.create({ data: { name: `Viewer ${suffix}`, capabilities: ["event.view", "courses.view"] } });
    await t.db.eventPermission.create({ data: { eventId: t.eventId, userId: viewer.id, groupId: group.id } });
    const asViewer = makeCaller(t.event, { user: viewer, authEnabled: true, identityEmail: viewer.email });
    try {
      await store({ line: 1.5 });
      expect(await kiosk.course.getOverprint()).toEqual({ overprint: { line: 1.5 } });
      expect(await asViewer.course.getOverprint()).toEqual({ overprint: { line: 1.5 } });
      await expect(asViewer.course.setOverprint({ overprint: {} })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(kiosk.course.setOverprint({ overprint: {} })).rejects.toThrow();
      expect((await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } })).overprint).toEqual({ line: 1.5 });
    } finally {
      await store({});
      await t.db.eventPermission.deleteMany({ where: { groupId: group.id } });
      await t.db.permissionGroup.delete({ where: { id: group.id } });
      await t.db.event.update({ where: { id: t.eventId }, data: { kioskKey: null } });
    }
  });
});

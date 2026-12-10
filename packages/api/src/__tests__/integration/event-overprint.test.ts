/**
 * The event's overprint sizes (slice K, K13; docs/course-layout.md §10): the `events.overprint` column, the
 * sizes a sheet prints and the editor reads (a map's own sizes, else the event's), and `course.getOverprint` /
 * `course.setOverprint`.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { courseMapLayoutSchema, defaultMapAppearance, storedLayoutOf } from "@oxygen/shared";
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

describe("courseMap.useEventSizes (K7c; course-layout.md §10 \"Which sizes a map draws\")", () => {
  const EVENT = { circle: 2, line: 1.5, number: 1 };
  const box = { id: "own", anchor: "page" as const, kind: "rectangle" as const, x: 30, y: 200, width: 40, height: 20, fillMode: "whiteout" as const };
  const title = { id: "title", anchor: "page" as const, kind: "text" as const, x: 12, y: 284, text: "furniture", fontSizeMm: 5, color: "#000000" };
  const settings = (appearance: object) => ({ printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance });
  const sized = { ...defaultMapAppearance, circleRadiusMm: 3 };
  let own: { id: string; seq: number };
  let furnished: { id: string; seq: number };
  let plain: { id: string; seq: number };

  const rowOf = (seq: number) => t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq } });
  const text = (row: object) => JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  const stored = async (seq: number) => text(await rowOf(seq));
  /** The columns an older image reads. */
  const frozen = async (seq: number) => (({ templateId, overrides, objects }) => JSON.stringify([templateId, overrides, objects]))(await rowOf(seq));
  type Job = { sheets: { course: { appearance: unknown } }[] };
  const jobOf = async (seq: number) => {
    const event = await t.db.event.findUniqueOrThrow({ where: { id: t.eventId } });
    return JSON.parse(JSON.stringify((await buildPrintJob(t.db, event, { maps: String(seq) }, { graphicBytes: false })).job)) as Job;
  };
  /** A job but for its sizes: what the action must leave as it was. */
  const lessSizes = (job: Job) => ({ ...job, sheets: job.sheets.map((s) => ({ ...s, course: { ...s.course, appearance: null } })) });
  const sizesOf = async (seq: number) => {
    const sizes = (await jobOf(seq)).sheets[0].course.appearance;
    expect((await caller.courseMap.resolveSheet({ seq })).appearance).toEqual(sizes);
    return sizes as { circle: number; line: number; number: number };
  };
  const legacy = (name: string, courseId: string, templateId: string | null, data: object = {}) =>
    t.db.courseMap.create({ data: { eventId: t.eventId, name, kind: "course", courseId, templateId, ...data } });

  beforeAll(async () => {
    own = await t.db.mapTemplate.findFirstOrThrow({ where: { eventId: t.eventId, name: "Own sizes" } });
    furnished = await t.db.mapTemplate.create({ data: { eventId: t.eventId, name: "Own sizes, furnished", printScale: 7500, objects: [title], settings: settings(sized) } });
    plain = await t.db.mapTemplate.create({ data: { eventId: t.eventId, name: "IOF sizes", printScale: 7500, objects: [title], settings: settings(defaultMapAppearance) } });
    await store({ circle: 2, line: 1.5 });
  });
  afterAll(async () => {
    await store({});
  });

  it("a map with its own layout and sizes: the layout is stored without them and is otherwise as it was; nothing else of the row is written; it prints the event's sizes", async () => {
    const course = await seedCourse("Platt");
    const made = await caller.courseMap.create({ kind: "course", courseId: course.seq, templateId: own.seq, windowCenter: { x: 3, y: 4 }, objects: [box] });
    const was = await rowOf(made.seq);
    const layout = courseMapLayoutSchema.parse(was.layout);
    expect(layout.appearance).toEqual(sized);
    const before = await jobOf(made.seq);
    expect((await sizesOf(made.seq)).circle).toBeCloseTo(1.2, 9);

    const r = await caller.courseMap.useEventSizes({ id: made.seq, baseVersion: was.version.toString() });
    const now = await rowOf(made.seq);
    expect(r).toEqual({ ok: true, version: now.version.toString() });
    expect(now.version).not.toBe(was.version);
    const { appearance: _sizes, ...rest } = layout;
    expect(now.layout).toEqual(rest);
    expect(now.layout).not.toHaveProperty("appearance");
    expect(await frozen(made.seq)).toBe((({ templateId, overrides, objects }) => JSON.stringify([templateId, overrides, objects]))(was));
    expect([now.windowCenter, now.props, now.name, now.sortOrder]).toEqual([was.windowCenter, was.props, was.name, was.sortOrder]);
    expect(await sizesOf(made.seq)).toEqual(EVENT);
    expect(lessSizes(await jobOf(made.seq))).toEqual(lessSizes(before));

    // Again: it has none of its own now, so it is refused and not written.
    await expect(caller.courseMap.useEventSizes({ id: made.seq })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect((await rowOf(made.seq)).version).toBe(now.version);
  });

  it("an older map whose template has sizes: it becomes the map's own layout without them, its older columns and its template unwritten, and prints the event's sizes", async () => {
    const course = await seedCourse("Äldre");
    const row = await legacy("Äldre", course.id, furnished.id, { overrides: { printScale: 5000 }, objects: [box], windowCenter: { x: 7, y: 8 } });
    const columns = await frozen(row.seq);
    const template = text(await t.db.mapTemplate.findUniqueOrThrow({ where: { id: furnished.id } }));
    const before = await jobOf(row.seq);
    expect((await sizesOf(row.seq)).circle).toBeCloseTo(1.2, 9);

    const r = await caller.courseMap.useEventSizes({ id: row.seq });
    const now = await rowOf(row.seq);
    expect(r.version).toBe(now.version.toString());
    expect(now.version).not.toBe(row.version);
    const layout = courseMapLayoutSchema.parse(now.layout);
    expect(layout).not.toHaveProperty("appearance");
    // What it was read as: the template's page at the row's scale, the template's object first, then its own.
    expect(layout).toMatchObject({ paper: "A4", orientation: "portrait", printScale: 5000, printMarginMm: 3 });
    expect(layout.objects.map((o) => o.id)).toEqual(["title", "own"]);
    expect(await frozen(row.seq)).toBe(columns);
    expect(now.windowCenter).toEqual({ x: 7, y: 8 });
    expect(text(await t.db.mapTemplate.findUniqueOrThrow({ where: { id: furnished.id } }))).toBe(template);
    expect(await sizesOf(row.seq)).toEqual(EVENT);
    // No shared object on this page: nothing but the sizes differs.
    expect(lessSizes(await jobOf(row.seq))).toEqual(lessSizes(before));
  });

  it("an older setter map keeps Show names: it moves to props with the same write", async () => {
    const controls = await t.db.control.findMany({ where: { eventId: t.eventId }, take: 3 });
    const row = await t.db.courseMap.create({
      data: { eventId: t.eventId, name: "Utsättare 9", kind: "setter", templateId: own.id, props: { setter: 9, controlIds: controls.map((c) => c.id) }, overrides: { controlNames: true } },
    });
    expect(JSON.stringify(await jobOf(row.seq))).toContain('"controlNames":true');
    await caller.courseMap.useEventSizes({ id: row.seq });
    const now = await rowOf(row.seq);
    expect(now.props).toMatchObject({ setter: 9, controlNames: true });
    expect(now.overrides).toEqual({ controlNames: true });
    expect(JSON.stringify(await jobOf(row.seq))).toContain('"controlNames":true');
    expect(await sizesOf(row.seq)).toEqual(EVENT);
    await t.db.courseMap.delete({ where: { id: now.id } });
  });

  it("refuses, and writes nothing: a stale token, an old class row, a map without a template, one that cannot be read, an unknown map, a viewer", async () => {
    const course = await seedCourse("Nej");
    const row = await legacy("Nej", course.id, own.id);
    const was = await stored(row.seq);

    // A stale token: the conflict carries the row as it is.
    await expect(caller.courseMap.useEventSizes({ id: row.seq, baseVersion: "1" })).rejects.toMatchObject({
      code: "CONFLICT",
      cause: expect.objectContaining({ data: expect.objectContaining({ kind: "sheet", id: row.seq, version: row.version.toString(), differing: null }) }),
    });
    expect(await stored(row.seq)).toBe(was);

    // An old class row is frozen, whatever token comes with it.
    const cls = await t.db.class.create({ data: { eventId: t.eventId, name: "H21 K7c", courseId: course.id } });
    const old = await legacy("Nej · H21", course.id, own.id, { classId: cls.id });
    await expect(caller.courseMap.useEventSizes({ id: old.seq, baseVersion: "1" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("old class layout") });
    expect(await stored(old.seq)).toBe(text(old));

    // No template: an older map has nothing to read, and a map with its own layout must keep its anchor.
    const bare = await legacy("Nej, utan mall", course.id, null);
    await expect(caller.courseMap.useEventSizes({ id: bare.seq })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const made = await caller.courseMap.create({ kind: "course", courseId: course.seq, templateId: own.seq });
    await t.db.courseMap.updateMany({ where: { eventId: t.eventId, seq: made.seq }, data: { templateId: null } });
    const unanchored = await stored(made.seq);
    await expect(caller.courseMap.useEventSizes({ id: made.seq })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await stored(made.seq)).toBe(unanchored);

    // Stored values that do not read.
    const broken = await legacy("Nej, trasig", course.id, own.id, { overrides: { printScale: "big" } });
    await expect(caller.courseMap.useEventSizes({ id: broken.seq })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("cannot be read") });
    expect(await stored(broken.seq)).toBe(text(broken));

    await expect(caller.courseMap.useEventSizes({ id: 9_999_999 })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const viewer = await t.db.user.create({ data: { email: `viewer@k7c-${suffix}.example`, displayName: "Viewer", isAdmin: false, active: true } });
    const group = await t.db.permissionGroup.create({ data: { name: `Viewer K7c ${suffix}`, capabilities: ["event.view", "courses.view"] } });
    await t.db.eventPermission.create({ data: { eventId: t.eventId, userId: viewer.id, groupId: group.id } });
    try {
      const asViewer = makeCaller(t.event, { user: viewer, authEnabled: true, identityEmail: viewer.email });
      await expect(asViewer.courseMap.useEventSizes({ id: row.seq })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await t.db.eventPermission.deleteMany({ where: { groupId: group.id } });
      await t.db.permissionGroup.delete({ where: { id: group.id } });
    }
    expect(await stored(row.seq)).toBe(was);
  });

  it("a map without sizes of its own is refused and stays as it is, an older map an older map: IOF sizes, or another purple alone", async () => {
    const course = await seedCourse("Vanlig");
    // Made by the server: its own layout, no sizes.
    const [flat] = (await caller.layout.autoSheets({ courseId: course.seq })).createdSheets;
    // An older map on a template at the IOF sizes, and one whose template differs in the purple only.
    const older = await legacy("Vanlig, äldre", course.id, plain.id);
    const purple = await t.db.mapTemplate.create({ data: { eventId: t.eventId, name: "Another purple", printScale: 7500, objects: [], settings: settings({ ...defaultMapAppearance, purple: "#aa00aa" }) } });
    const tinted = await legacy("Vanlig, lila", course.id, purple.id);
    // The same as a map's own layout: `appearance` is stored, and holds no size.
    const tintedFlat = await caller.courseMap.create({ kind: "course", courseId: course.seq, templateId: purple.seq });
    expect(courseMapLayoutSchema.parse((await rowOf(tintedFlat.seq)).layout).appearance).toMatchObject({ purple: "#aa00aa" });
    for (const seq of [flat, older.seq, tinted.seq, tintedFlat.seq]) {
      const was = await stored(seq);
      expect(await sizesOf(seq), `map ${seq}`).toEqual(EVENT);
      await expect(caller.courseMap.useEventSizes({ id: seq }), `map ${seq}`).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("no overprint sizes of its own") });
      expect(await stored(seq), `map ${seq}`).toBe(was);
    }
    expect((await rowOf(older.seq)).layout).toBeNull();
    expect((await rowOf(tinted.seq)).layout).toBeNull();
  });
});

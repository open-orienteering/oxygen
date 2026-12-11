/**
 * `courseMap.addLayout` (slice K, K7a; docs/course-layout.md §6 "A second layout of a course"; docs/course-maps.md
 * "API"): a second map of a course's part with a copy of the first one's layout, which makes a legacy source flat.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultMapAppearance, type CourseMapLayout } from "@oxygen/shared";
import { buildPrintJob } from "../../course-maps/routes.js";
import { applyEventMap } from "../../event-map.js";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let blue: { id: string; seq: number };
let templateId: string;
let seq: Record<"flat" | "legacy" | "part" | "all" | "setter" | "cls" | "bare", number>;

const settings = {
  printMarginMm: 3,
  mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
  appearance: { ...defaultMapAppearance, circleRadiusMm: 3 },
};
const text = (id: string, t: string) => ({ id, anchor: "page" as const, kind: "text" as const, x: 12, y: 284, text: t, fontSizeMm: 5, color: "#000000" });
const flatLayout: CourseMapLayout = {
  paper: "A3", orientation: "landscape", printScale: 7500, printMarginMm: 5,
  mapFrame: { x: 5, y: 5, width: 410, height: 287 }, description: { visible: false, x: 300, y: 9, cellSizeMm: 5 },
  objects: [text("a", "first"), text("b", "second")],
};

const row = (s: number) => ctx.db.courseMap.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: s } });
const frozen = async (s: number) => {
  const r = await row(s);
  return JSON.stringify([r.templateId, r.overrides, r.objects, r.courseId, r.classId, r.sectionIndex, r.kind, r.name, r.sortOrder, r.windowCenter]);
};
const listed = async (s: number) => (await caller.courseMap.list()).find((m) => m.seq === s)!;
const withoutIds = (l: { objects: { id: string }[] }) => ({ ...l, objects: l.objects.map((o) => ({ ...o, id: "" })) });
const texts = async (s: number) => {
  const event = await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId } });
  const { job } = await buildPrintJob(ctx.db, event, { maps: String(s) }, { graphicBytes: false });
  return (JSON.parse(JSON.stringify(job.sheets)) as { objects: { text?: string }[] }[])[0]!.objects.map((o) => o.text);
};

beforeAll(async () => {
  ctx = await createTestEvent("course_map_add_layout");
  caller = makeCaller(ctx.event);
  const db = ctx.db;
  await applyEventMap(db, ctx.eventId, "test.ocd", Buffer.concat([readFileSync(resolve(__dirname, "../../../../../e2e/test.ocd")), Buffer.from(`add-${randomBytes(4).toString("hex")}`)]));
  clearEventDocumentCaches();
  const mk = (codes: string, xpos: number, ypos: number, extra: Record<string, unknown> = {}) => db.control.create({ data: { eventId: ctx.eventId, codes, xpos, ypos, ...extra } });
  const c31 = await mk("31", -80, 0);
  const c32 = await mk("32", -60, 15);
  await mk("", -95, -10, { status: "start" });
  await mk("", -55, 30, { status: "finish" });
  const template = await db.mapTemplate.create({ data: { eventId: ctx.eventId, name: "Main", printScale: 10000, settings, objects: [text("title", "furniture")] } });
  templateId = template.id;
  const course = (name: string) => db.course.create({ data: { eventId: ctx.eventId, name, lengthM: 2300, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } } });
  blue = await course("Blå");
  const green = await course("Grön");
  const h21 = await db.class.create({ data: { eventId: ctx.eventId, name: "H21", courseId: blue.id } });
  const map = (name: string, data: Record<string, unknown>) => db.courseMap.create({ data: { eventId: ctx.eventId, name, templateId: template.id, kind: "course", ...data } });
  const rows = {
    flat: await map("Grön", { courseId: green.id, windowCenter: { x: -70, y: 5 }, layout: flatLayout as never }),
    legacy: await map("Blå", { courseId: blue.id, overrides: { printScale: 7500 }, objects: [text("own", "own")] }),
    part: await map("Blå del 2", { courseId: blue.id, sectionIndex: 1, sortOrder: 1 }),
    all: await map("Alla", { kind: "all_controls" }),
    setter: await map("Utsättare 1", { kind: "setter", props: { setter: 1, controlIds: [c31.id, c32.id] } }),
    cls: await map("Blå · H21", { courseId: blue.id, classId: h21.id, sortOrder: 2 }),
    bare: await map("Utan mall", { courseId: green.id, templateId: null, sortOrder: 5 }),
  };
  seq = Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, r.seq])) as typeof seq;
}, 120_000);

afterAll(async () => {
  await ctx.cleanup();
  await disconnect();
});

describe("courseMap.addLayout (K7a)", () => {
  it("a flat map: a new flat map of the same course with a copy of the layout under new object ids, the same centre and anchor; the source is not written", async () => {
    const was = await row(seq.flat);
    const made = await caller.courseMap.addLayout({ id: seq.flat, baseVersion: was.version.toString() });
    expect(made).toEqual({ seq: expect.any(Number), version: expect.any(String), source: { id: seq.flat, version: was.version.toString() } });
    expect(await row(seq.flat)).toEqual(was);
    const copy = await row(made.seq);
    expect(copy).toMatchObject({
      kind: "course", courseId: was.courseId, classId: null, sectionIndex: 0, templateId, windowCenter: { x: -70, y: 5 },
      // The legacy columns of a row made flat are empty: nothing reads them.
      overrides: {}, objects: [], props: {},
      // After the course's maps (Grön has two: this one and the one without a template).
      sortOrder: 6, name: "Grön 3",
    });
    expect(copy.version.toString()).toBe(made.version);
    const layout = copy.layout as unknown as CourseMapLayout;
    expect(withoutIds(layout)).toEqual(withoutIds(flatLayout));
    const ids = layout.objects.map((o) => o.id);
    expect(new Set([...ids, "a", "b"]).size).toBe(4);
    // It lists, resolves and prints as the source does.
    expect(withoutIds((await listed(made.seq)).resolved!.document)).toEqual(withoutIds((await listed(seq.flat)).resolved!.document));
    expect(await texts(made.seq)).toEqual(["first", "second"]);
    await caller.courseMap.delete({ id: made.seq });
  });

  it("a name of the caller's is used; without one the first free number after the course's maps", async () => {
    const named = await caller.courseMap.addLayout({ id: seq.flat, name: "  Grön, A3  " });
    expect((await row(named.seq)).name).toBe("Grön, A3");
    // Three maps of the course now: the next is 4.
    const next = await caller.courseMap.addLayout({ id: seq.flat });
    expect((await row(next.seq)).name).toBe("Grön 4");
    const again = await caller.courseMap.addLayout({ id: named.seq });
    expect((await row(again.seq)).name).toBe("Grön 5");
    expect((await row(again.seq)).sortOrder).toBeGreaterThan((await row(next.seq)).sortOrder);
    for (const m of [named, next, again]) await caller.courseMap.delete({ id: m.seq });
  });

  it("a legacy map is made flat in the same write, its frozen columns untouched; the copy is of what it printed, the template's objects and own sizes included", async () => {
    const was = await row(seq.legacy);
    const columns = await frozen(seq.legacy);
    const resolved = (await listed(seq.legacy)).resolved;
    const made = await caller.courseMap.addLayout({ id: seq.legacy });
    const now = await row(seq.legacy);
    expect(now.layout).not.toBeNull();
    expect(now.version).not.toBe(was.version);
    expect(made.source).toEqual({ id: seq.legacy, version: now.version.toString() });
    expect(await frozen(seq.legacy)).toBe(columns);
    expect((await listed(seq.legacy)).resolved).toEqual(resolved);
    const copy = await row(made.seq);
    expect(copy).toMatchObject({ courseId: blue.id, sectionIndex: 0, templateId, windowCenter: null, overrides: {}, objects: [], name: "Blå 4" });
    const layout = copy.layout as unknown as CourseMapLayout;
    expect(layout).toMatchObject({ printScale: 7500, appearance: settings.appearance });
    expect(layout.objects.map((o) => (o.kind === "text" ? o.text : ""))).toEqual(["furniture", "own"]);
    expect(layout.objects.map((o) => o.id).some((id) => id === "title" || id === "own")).toBe(false);
    expect(withoutIds((await listed(made.seq)).resolved!.document)).toEqual(withoutIds(resolved!.document));
    // The template is followed by neither.
    await ctx.db.mapTemplate.update({ where: { id: templateId }, data: { printScale: 4000, objects: [] } });
    expect((await listed(seq.legacy)).resolved).toEqual(resolved);
    expect(await texts(made.seq)).toEqual(["furniture", "own"]);
    await ctx.db.mapTemplate.update({ where: { id: templateId }, data: { printScale: 10000, objects: [text("title", "furniture")] } });
    await caller.courseMap.delete({ id: made.seq });
  });

  it("a part's second layout is of the same part", async () => {
    const made = await caller.courseMap.addLayout({ id: seq.part });
    expect(await row(made.seq)).toMatchObject({ courseId: blue.id, sectionIndex: 1, kind: "course", classId: null });
    await caller.courseMap.delete({ id: made.seq });
  });

  it("refuses All controls, a setter map, an old class row, a map without a template, a stale token and an unknown map; nothing is written", async () => {
    const count = () => ctx.db.courseMap.count({ where: { eventId: ctx.eventId } });
    const before = { count: await count(), rows: await Promise.all(Object.values(seq).map(row)) };
    await expect(caller.courseMap.addLayout({ id: seq.all })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.courseMap.addLayout({ id: seq.setter })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.courseMap.addLayout({ id: seq.cls })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("old class layout") });
    await expect(caller.courseMap.addLayout({ id: seq.bare })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
    await expect(caller.courseMap.addLayout({ id: seq.part, baseVersion: "1" })).rejects.toMatchObject({
      code: "CONFLICT",
      cause: expect.objectContaining({ data: expect.objectContaining({ kind: "sheet", id: seq.part }) }),
    });
    await expect(caller.courseMap.addLayout({ id: 999_999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await count()).toBe(before.count);
    expect(await Promise.all(Object.values(seq).map(row))).toEqual(before.rows);
  });

  it("a map whose stored values make no layout is refused by name of what fails, and stays as it is", async () => {
    const broken = await ctx.db.courseMap.create({ data: { eventId: ctx.eventId, name: "Trasig", kind: "course", courseId: blue.id, templateId, overrides: { printScale: "big" }, sortOrder: 9 } });
    await expect(caller.courseMap.addLayout({ id: broken.seq })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringMatching(/cannot be read/) });
    expect(await ctx.db.courseMap.findUniqueOrThrow({ where: { id: broken.id } })).toEqual(broken);
    await ctx.db.courseMap.delete({ where: { id: broken.id } });
  });
});

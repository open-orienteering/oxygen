/**
 * What left the API with slice K's K17a (docs/course-maps.md "API"; docs/course-layout.md §1, §2, §5, §6;
 * research 11-layout-model §4, §5): the event's template procedures (`mapTemplate.*`, the old club library's four
 * among them), `layout.setClassOverride`, the fields form of `courseMap.saveLayout`, `courseMap.update`'s
 * `templateId` / `overrides` / `objects`, and `courseMap.resolveSheet`'s template input.
 *
 * Asked over HTTP, as a tab left open on an older image asks: a removed procedure is unknown (404), an old input
 * is refused at the boundary (400), and no row is written by either.
 */
import Fastify, { type FastifyInstance } from "fastify";
import { fastifyTRPCPlugin } from "@trpc/server/adapters/fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CourseMapLayout, defaultMapAppearance } from "@oxygen/shared";
import { clearEventDocumentCaches } from "../../map-store/event-document.js";
import { appRouter } from "../../routers/index.js";
import { createContext } from "../../trpc.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

let t: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let app: FastifyInstance;
let courseSeq: number;
let templateSeq: number;
/** A map with its own layout, and an older map (a row read from its template: `layout` NULL). */
let flat: number;
let older: number;

const settings = {
  printMarginMm: 3,
  mapFrame: { x: 8, y: 8, width: 194, height: 281 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
  appearance: defaultMapAppearance,
};
const box = { id: "box", anchor: "page" as const, kind: "rectangle" as const, x: 30, y: 200, width: 40, height: 20, fillMode: "whiteout" as const };
const fields = { windowCenter: { x: 1, y: 2 }, printScale: 5000, description: { visible: true, x: 1, y: 1, cellSizeMm: 6 }, objects: [box] };

beforeAll(async () => {
  t = await createTestEvent("retired_layout_api");
  caller = makeCaller(t.event);
  await t.db.mapFile.create({ data: { eventId: t.eventId, fileName: "test.ocd", scale: 7500 } });
  clearEventDocumentCaches();
  const mk = (codes: string, xpos: number, ypos: number, status?: string) => t.db.control.create({ data: { eventId: t.eventId, codes, xpos, ypos, ...(status ? { status } : {}) } });
  const c31 = await mk("31", -20, 0);
  const c32 = await mk("32", 20, 10);
  await mk("", -30, 0, "start");
  await mk("", 30, 0, "finish");
  const course = await t.db.course.create({
    data: { eventId: t.eventId, name: "Blå", lengthM: 2300, courseControls: { create: [{ position: 1, controlId: c31.id }, { position: 2, controlId: c32.id }] } },
  });
  courseSeq = course.seq;
  const template = await t.db.mapTemplate.create({ data: { eventId: t.eventId, name: "A4", printScale: 10000, settings, objects: [] } });
  templateSeq = template.seq;
  flat = (await caller.courseMap.create({ kind: "course", courseId: courseSeq, templateId: templateSeq, overrides: {}, objects: [] })).seq;
  older = (await t.db.courseMap.create({ data: { eventId: t.eventId, name: "Older map", kind: "course", courseId: course.id, templateId: template.id, sortOrder: 1, overrides: { printScale: 7500 }, objects: [box] } })).seq;

  app = Fastify({ logger: false });
  await app.register(fastifyTRPCPlugin, { prefix: "/trpc", trpcOptions: { router: appRouter, createContext } });
  await app.ready();
}, 60_000);

afterAll(async () => {
  await app?.close();
  await t?.cleanup();
  await disconnect();
});

const text = (value: unknown) => JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
/** Every row a removed write could have touched, as stored: the event's maps, its templates, its classes, the old club table. */
const stored = async () =>
  text({
    maps: await t.db.courseMap.findMany({ where: { eventId: t.eventId }, orderBy: { seq: "asc" } }),
    templates: await t.db.mapTemplate.findMany({ where: { eventId: t.eventId }, orderBy: { seq: "asc" } }),
    classes: await t.db.class.findMany({ where: { eventId: t.eventId }, orderBy: { seq: "asc" } }),
    oldClubRows: await t.db.clubMapTemplate.count(),
  });

const headers = () => ({ "content-type": "application/json", "x-event-id": t.nameId });
const query = (path: string, input?: unknown) =>
  app.inject({ method: "GET", url: `/trpc/${path}${input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`}`, headers: headers() });
const mutate = (path: string, input: unknown) => app.inject({ method: "POST", url: `/trpc/${path}`, headers: headers(), payload: JSON.stringify(input) });
const codeOf = (res: { json: () => unknown }) => (res.json() as { error?: { data?: { code?: string } } }).error?.data?.code;

describe("procedures that are gone answer as unknown, and write nothing (K17a)", () => {
  it("the harness answers a procedure that exists", async () => {
    // Without this a wrong prefix or header would make every 404 below pass.
    const overrides = await query("layout.classOverrides", { courseId: courseSeq });
    expect(overrides.statusCode, overrides.body).toBe(200);
    const maps = await query("courseMap.list");
    expect(maps.statusCode, maps.body).toBe(200);
    expect((maps.json() as { result: { data: { seq: number }[] } }).result.data.map((m) => m.seq)).toEqual([flat, older]);
  });

  it("every `mapTemplate.*` path and `layout.setClassOverride`: 404, as a query and as a mutation, with the input the old client sent", async () => {
    const h21 = await caller.class.create({ name: "H21", courseId: courseSeq });
    const club = await t.db.clubMapTemplate.create({ data: { name: `retired-${t.nameId}`, payload: { paper: "A4", paperWidthMm: null, paperHeightMm: null, orientation: "portrait", printScale: 7500, settings, objects: [] } } });
    try {
      const before = await stored();
      const template = { name: "New", paper: "A4", orientation: "portrait", printScale: 7500, settings, objects: [] };
      const gone: [string, unknown][] = [
        ["mapTemplate.list", undefined],
        ["mapTemplate.create", template],
        ["mapTemplate.update", { id: templateSeq, name: "Renamed" }],
        ["mapTemplate.duplicate", { id: templateSeq, name: "Copy" }],
        ["mapTemplate.delete", { id: templateSeq }],
        ["mapTemplate.applyToCourses", { templateId: templateSeq, courseIds: [courseSeq] }],
        ["mapTemplate.listClub", undefined],
        ["mapTemplate.saveToClub", { templateId: templateSeq, name: `saved-${t.nameId}` }],
        ["mapTemplate.loadFromClub", { clubTemplateId: club.id.toString(), name: "Loaded" }],
        ["mapTemplate.deleteClub", { id: club.id.toString() }],
        ["layout.setClassOverride", { classId: h21.id, printScale: 4000 }],
      ];
      for (const [path, input] of gone) {
        for (const res of [await query(path, input), await mutate(path, input ?? {})]) {
          expect(res.statusCode, `${path}: ${res.body}`).toBe(404);
          expect(codeOf(res), path).toBe("NOT_FOUND");
          expect(res.body, path).toContain("No procedure found");
        }
      }
      expect(await stored()).toBe(before);
      expect(await t.db.clubMapTemplate.count({ where: { name: { in: [club.name, `saved-${t.nameId}`] } } })).toBe(1);
    } finally {
      await t.db.clubMapTemplate.delete({ where: { id: club.id } });
    }
  });

  it("the read of a course's classes stays: `layout.classOverrides` answers what is stored", async () => {
    const cls = await t.db.class.findFirstOrThrow({ where: { eventId: t.eventId, name: "H21" } });
    await t.db.class.update({ where: { id: cls.id }, data: { printScale: 4000 } });
    try {
      expect((await caller.layout.classOverrides({ courseId: courseSeq })).find((c) => c.seq === cls.seq)).toMatchObject({ printScale: 4000, sheetTemplateSeq: null });
    } finally {
      await t.db.class.update({ where: { id: cls.id }, data: { printScale: null } });
    }
  });
});

describe("inputs that are gone are refused at the boundary, and write nothing (K17a)", () => {
  it("courseMap.update: `templateId` (a value or null), `overrides` and `objects` are BAD_REQUEST on a map with its own layout and on an older map, alone or beside a name", async () => {
    const before = await stored();
    for (const id of [flat, older]) {
      for (const field of [{ templateId: templateSeq }, { templateId: null }, { overrides: { printScale: 4000 } }, { objects: [] }]) {
        for (const input of [{ id, ...field }, { id, name: "Not written", ...field }]) {
          const res = await mutate("courseMap.update", input);
          expect(res.statusCode, `${JSON.stringify(input)}: ${res.body}`).toBe(400);
          expect(codeOf(res)).toBe("BAD_REQUEST");
          expect(res.body).toContain(Object.keys(field)[0]);
        }
      }
    }
    // Not the version either: a key that was dropped instead of refused would have answered OK and minted one.
    expect(await stored()).toBe(before);
    // What the input still takes is written, on both.
    for (const id of [flat, older]) {
      const was = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq: id } });
      const res = await mutate("courseMap.update", { id, name: `${was.name}, renamed`, windowCenter: { x: 4, y: 5 }, baseVersion: was.version.toString() });
      expect(res.statusCode, res.body).toBe(200);
      const now = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq: id } });
      expect(now).toMatchObject({ name: `${was.name}, renamed`, windowCenter: { x: 4, y: 5 } });
      expect(text([now.layout, now.templateId, now.overrides, now.objects])).toBe(text([was.layout, was.templateId, was.overrides, was.objects]));
    }
  });

  it("courseMap.saveLayout: the fields form (no `layout`) is BAD_REQUEST on both, with and without a token; the whole layout is the one input", async () => {
    const before = await stored();
    for (const id of [flat, older]) {
      const { version } = await caller.courseMap.get({ seq: id });
      for (const input of [{ id, ...fields }, { id, ...fields, baseVersion: version }, { id, ...fields, controlNames: true }, { id, windowCenter: null }]) {
        const res = await mutate("courseMap.saveLayout", input);
        expect(res.statusCode, `${JSON.stringify(input)}: ${res.body}`).toBe(400);
        expect(codeOf(res)).toBe("BAD_REQUEST");
      }
    }
    expect(await stored()).toBe(before);
    // The one form, on the older map: its first save gives it its own layout and leaves the three columns as they were.
    const was = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq: older } });
    const layout: CourseMapLayout = { paper: "A4", orientation: "portrait", printScale: 5000, printMarginMm: 3, mapFrame: settings.mapFrame, description: fields.description, objects: [box] };
    // A stale token on an older map is the conflict answer, as on a map with its own layout, and writes nothing.
    const stale = await mutate("courseMap.saveLayout", { id: older, windowCenter: null, layout, baseVersion: "1" });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(codeOf(stale)).toBe("CONFLICT");
    expect(await stored()).toBe(before);
    const res = await mutate("courseMap.saveLayout", { id: older, windowCenter: null, layout, baseVersion: was.version.toString() });
    expect(res.statusCode, res.body).toBe(200);
    const now = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq: older } });
    expect(now.layout).toEqual(layout);
    expect(text([now.templateId, now.overrides, now.objects])).toBe(text([was.templateId, was.overrides, was.objects]));
  });

  it("courseMap.resolveSheet: a template is no input, alone, with a course or beside a map; a map still reads", async () => {
    for (const input of [{ templateSeq }, { templateSeq, courseSeq }, { seq: flat, templateSeq }, { seq: flat, courseSeq }, {}]) {
      const res = await query("courseMap.resolveSheet", input);
      expect(res.statusCode, `${JSON.stringify(input)}: ${res.body}`).toBe(400);
      expect(codeOf(res)).toBe("BAD_REQUEST");
    }
    const read = await query("courseMap.resolveSheet", { seq: flat });
    expect(read.statusCode, read.body).toBe(200);
    // The answer's shape is as it was: Layout mode's model reads `scope`, `sheet` and `template` from it.
    expect((read.json() as { result: { data: object } }).result.data).toMatchObject({ scope: "sheet", sheet: { seq: flat }, template: { seq: templateSeq }, courseSeq });
  });

  it("layout.recalculateSheet answers the map, its token and its anchor: no `createdTemplate`, and no template is made", async () => {
    const all = (await caller.layout.autoSheets({ allControls: true })).allControlsSheet!;
    const templates = await t.db.mapTemplate.count({ where: { eventId: t.eventId } });
    const res = await mutate("layout.recalculateSheet", { sheet: all });
    expect(res.statusCode, res.body).toBe(200);
    const answer = (res.json() as { result: { data: Record<string, unknown> } }).result.data;
    const row = await t.db.courseMap.findFirstOrThrow({ where: { eventId: t.eventId, seq: all }, include: { template: true } });
    expect(answer).toEqual({ seq: all, version: row.version.toString(), templateSeq: row.template!.seq });
    expect(await t.db.mapTemplate.count({ where: { eventId: t.eventId } })).toBe(templates);
  });
});

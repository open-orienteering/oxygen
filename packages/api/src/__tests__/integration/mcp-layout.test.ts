/** Printed maps and the objects on them over MCP: each edit from what a read of the same connection answered (docs/system/mcp.md §6). */
import { randomBytes } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { registerMcp } from "../../mcp/http.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const suffix = randomBytes(4).toString("hex");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#c00"/></svg>');
let ctx: TestEventContext;
let server: FastifyInstance;
let client: Client;
let courseId: number;
let sheet: number;

const run = async (tool: string, calls: unknown[], more: Record<string, unknown> = {}) => (await callTool(client, tool, { event: ctx.event.nameId, calls, ...more })).value;
const read = async (op: string, input?: unknown) => {
  const [answer] = (await run("oxygen_read", [{ op, input }])).results;
  expect(answer.error, op).toBeUndefined();
  return answer.result;
};
/** One edit that goes through. */
const edit = async (op: string, input: unknown) => {
  const value = await run("oxygen_write", [{ op, input }]);
  expect(value.results?.[0], op).toMatchObject({ status: "applied" });
  return value.results[0].result;
};
const refusal = async (op: string, input: unknown) => (await run("oxygen_write", [{ op, input }])).results[0].error;
const text = (id: string, words: string) => ({ id, kind: "text", anchor: "page", x: 20, y: 15, text: words, fontSizeMm: 5, color: "#000000" });

const foreign = (other: TestEventContext) =>
  other.db.graphic.create({ data: { eventId: other.eventId, name: `Foreign ${suffix}`, mime: "image/png", data: new Uint8Array([1]), sizeBytes: 1, widthPx: 1, heightPx: 1 } });

beforeAll(async () => {
  vi.stubEnv("AUTH_MODE", "off");
  ctx = await createTestEvent("mcp_layout");
  server = Fastify();
  registerMcp(server);
  client = await connectMcp(server);
  const api = makeCaller(ctx.event);
  for (const [i, code] of [31, 32, 33, 34].entries()) await api.control.create({ codes: String(code), xpos: 40 * i, ypos: 10 * i });
  courseId = (await api.course.create({ name: "Long", controlIds: [31, 32, 33] })).id;
  [sheet] = (await edit("layout.autoSheets", { courseId })).courseSheets;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await server.close();
  await ctx.db.clubPageTemplate.deleteMany({ where: { name: { endsWith: suffix } } });
  await ctx.db.clubMapTemplate.deleteMany({ where: { name: { endsWith: suffix } } });
  await ctx.db.graphic.deleteMany({ where: { name: { endsWith: suffix } } });
  await ctx.db.mcpCall.deleteMany({ where: { eventNameId: ctx.event.nameId } });
  await ctx.cleanup();
  await disconnect();
});

describe("a printed map's layout", () => {
  it("is read, changed and sent back whole", async () => {
    const { document, sheet: row } = await read("courseMap.resolveSheet", { seq: sheet });
    const { appearance, ...layout } = document;
    const input = { id: sheet, layout: { ...layout, printScale: 7500, objects: [text("title", "{course}")] }, windowCenter: { x: 40, y: 10 }, baseVersion: row.version };

    expect(await refusal("courseMap.saveLayout", { ...input, layout: { ...input.layout, appearance } })).toMatchObject({ code: "BAD_REQUEST", issues: [{ path: "layout.appearance" }] });
    const misspelt = { ...text("title", "x"), rotation: 90 };
    expect(await refusal("courseMap.saveLayout", { ...input, layout: { ...layout, objects: [misspelt] } })).toMatchObject({ code: "BAD_REQUEST", issues: [{ path: "layout.objects[0].rotation" }] });

    const { version } = await edit("courseMap.saveLayout", input);
    const after = await read("courseMap.resolveSheet", { seq: sheet });
    expect(after.sheet).toMatchObject({ version, windowCenter: { x: 40, y: 10 } });
    expect(after.document).toMatchObject({ printScale: 7500, objects: [{ text: "{course}" }] });
    expect((await refusal("courseMap.saveLayout", input)).code).toBe("CONFLICT");
  });

  it("is copied, renamed, ordered and deleted", async () => {
    const versionOf = async (seq: number) => (await read("courseMap.get", { seq })).version;
    const copy = await edit("courseMap.addLayout", { id: sheet, baseVersion: await versionOf(sheet) });
    await edit("courseMap.update", { id: copy.seq, name: "Long, big", baseVersion: copy.version });
    await edit("courseMap.reorder", { courseId, mapIds: [copy.seq, sheet] });
    const names = async () => (await read("courseMap.list")).filter((m: any) => m.courseId === courseId || m.course?.seq === courseId).map((m: any) => m.name);
    expect(await names()).toEqual(["Long, big", "Long"]);
    await edit("courseMap.delete", { id: copy.seq });
    expect(await names()).toEqual(["Long"]);
    const all = await edit("courseMap.create", { kind: "all_controls" });
    expect((await refusal("courseMap.useEventSizes", { id: all.seq, baseVersion: all.version })).code).toBe("PRECONDITION_FAILED");
  });

  it("takes a template, on one map or on every course", async () => {
    const [{ ref }] = (await read("clubTemplate.list")).filter((t: any) => t.paper === "A4-landscape" && t.ref.source === "builtin");
    const onMap = { template: ref, target: { map: sheet }, mode: "add", changePaper: true };
    expect((await refusal("layout.loadTemplate", onMap)).code).toBe("BASE_VERSION_REQUIRED");
    const { version } = await read("courseMap.get", { seq: sheet });
    expect((await edit("layout.loadTemplate", { ...onMap, target: { map: sheet, mapBaseVersion: version } })).maps).toMatchObject([{ id: sheet }]);
    expect((await edit("layout.loadTemplate", { template: ref, target: { courses: "all" }, mode: "add" })).maps).toMatchObject([{ id: sheet }]);
    const stray = await edit("pageObject.create", { map: sheet, object: text("stray", "Old"), scope: { courses: "all" } });
    const replaced = await edit("layout.loadTemplate", { template: ref, target: { courses: [courseId] }, mode: "replace" });
    expect([...replaced.removedShared, ...replaced.narrowedShared]).toContain(stray.id);
    expect((await refusal("layout.loadTemplate", { template: ref, target: { map: sheet, mapBaseVersion: "1", courses: [courseId] }, mode: "add" })).code).toBe("BAD_REQUEST");
  });
});

it("an object on the map is made, changed and deleted", async () => {
  const area = { kind: "oob_area", geometry: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 8 }], props: { border: "solid" }, scope: { all: true } };
  const { id, version } = await edit("courseObject.create", area);
  const other = await edit("courseObject.create", { ...area, scope: { courses: [courseId], classes: [] }, attach: { controlId: 31, at: { x: 0, y: 0 } } });
  const changed = await edit("courseObject.update", { id, props: { border: "dashed" }, baseVersion: version });
  expect(changed).toMatchObject({ props: { border: "dashed" }, geometry: area.geometry });
  expect((await refusal("courseObject.update", { id, props: { colour: "red" }, baseVersion: changed.version })).message).toContain("colour");
  expect((await refusal("courseObject.create", { ...area, colour: "red" })).issues).toEqual([{ path: "colour", message: expect.any(String) }]);
  await edit("courseObject.reorder", { ids: [other.id, id] });
  expect((await read("courseObject.list")).map((o: any) => o.id)).toEqual([other.id, id]);
  await edit("courseObject.delete", { id, baseVersion: changed.version });
  await edit("courseObject.delete", { id: other.id, baseVersion: other.version });
});

it("a page object is shared between maps, and taken back", async () => {
  const made = await edit("pageObject.create", { map: sheet, object: text("logo", "Club"), scope: { courses: "all" } });
  const changed = await edit("pageObject.update", { id: made.id, object: text("logo", "The club"), baseVersion: made.version });
  const mapVersion = async () => (await read("courseMap.get", { seq: sheet })).version;
  const back = await edit("pageObject.unshare", { id: made.id, baseVersion: changed.version, map: sheet, mapBaseVersion: await mapVersion() });
  const { object } = await edit("pageObject.share", { map: sheet, objectId: back.objectId, scope: { courses: [courseId] }, mapBaseVersion: back.map.version });
  expect(object).toMatchObject({ object: { text: "The club" }, scope: { courses: [courseId] } });
  const [{ object: moved }] = (await edit("pageObject.moveBack", { objects: [{ id: object.id, baseVersion: object.version, paper: "A5-portrait" }] })).moved;
  const [{ object: home }] = (await edit("pageObject.moveToPaper", { map: sheet, objects: [{ id: object.id, baseVersion: moved.version }] })).moved;
  await edit("pageObject.remove", { id: object.id, baseVersion: home.version });
  expect((await read("pageObject.list")).map((o: any) => o.id)).not.toContain(object.id);
});

it("setter maps are made, and controls moved between them", async () => {
  const { sheets } = await edit("layout.setterMaps", { groups: 2 });
  const [a, b] = sheets;
  await edit("layout.assignToSetters", { moves: [{ sheet: b.seq, controls: [a.controls[0]] }] });
  await edit("layout.moveToSetter", { controlId: a.controls[0], sheet: a.seq });
  await edit("layout.assignToSetters", { moves: [{ sheet: null, controls: [a.controls[0]] }] });
  expect((await edit("layout.adoptToSetters", {})).sheets.flatMap((s: any) => s.added)).toEqual([a.controls[0]]);
  const { version } = await read("courseMap.get", { seq: a.seq });
  expect((await edit("layout.recalculateSheet", { sheet: a.seq, baseVersion: version })).seq).toBe(a.seq);
  expect((await refusal("layout.recalculateSheet", { sheet: a.seq, baseVersion: version })).code).toBe("CONFLICT");
});

describe("an image", () => {
  it("is deleted only after its uses were shown", async () => {
    const graphic = await makeCaller(ctx.event).graphics.upload({ name: `Logo ${suffix}`, fileDataBase64: SVG.toString("base64") });
    const image = { id: "i", kind: "image", anchor: "page", graphicId: graphic.id, x: 5, y: 5, width: 20, height: 10 };
    const { document, sheet: row } = await read("courseMap.resolveSheet", { seq: sheet });
    const { appearance: _, ...layout } = document;
    await edit("courseMap.saveLayout", { id: sheet, layout: { ...layout, objects: [image] }, windowCenter: null, baseVersion: row.version });
    const page = await edit("pageObject.create", { map: sheet, object: image, scope: { courses: "all" } });
    const onMap = await edit("courseObject.create", { kind: "image", geometry: [{ x: 0, y: 0 }, { x: 4, y: 2 }], props: { graphicId: graphic.id }, scope: { all: true } });
    const calls = [{ op: "graphics.delete", input: { id: graphic.id } }];
    const shown = await run("oxygen_danger", calls);
    expect(shown.calls[0].affected).toEqual({
      id: graphic.id, name: `Logo ${suffix}`, club: false, maps: [{ seq: sheet, name: "Long" }], mapObjects: [onMap.id], pageObjects: [page.id], clubTemplates: [], otherEvents: 0,
    });
    expect((await run("oxygen_danger", calls, { confirm: shown.confirm })).applied).toBe(1);
  });

  it("of the club tells that other events and templates have it, not which events", async () => {
    const api = makeCaller(ctx.event);
    const { id } = await api.graphics.upload({ name: `Sponsor ${suffix}`, fileDataBase64: SVG.toString("base64") });
    const club = await edit("graphics.saveToClub", { id });
    const other = await createTestEvent("mcp_layout_other");
    try {
      await makeCaller(other.event).courseObject.create({ kind: "image", geometry: [{ x: 0, y: 0 }, { x: 4, y: 2 }], props: { graphicId: club.id }, scope: { all: true } });
      const template = { paper: "A4" as const, orientation: "portrait" as const, objects: [{ id: "i", kind: "image" as const, anchor: "page" as const, graphicId: club.id, x: 5, y: 5, width: 20, height: 10 }] };
      await ctx.db.clubPageTemplate.create({ data: { name: `Sponsored ${suffix}`, payload: template } });
      const old = await ctx.db.clubMapTemplate.create({ data: { name: `Old ${suffix}`, payload: template } });
      expect(await read("graphics.usage", { id: club.id })).toMatchObject({ club: true, maps: [], clubTemplates: [`Old ${suffix}`, `Sponsored ${suffix}`], otherEvents: 1 });
      await ctx.db.clubPageTemplate.updateMany({ where: { name: `Sponsored ${suffix}` }, data: { legacyId: old.id } });
      expect((await read("graphics.usage", { id: club.id })).clubTemplates).toEqual([`Sponsored ${suffix}`]);

      expect((await run("oxygen_read", [{ op: "graphics.usage", input: { id: Number((await foreign(other)).id) } }])).results[0].error.code).toBe("NOT_FOUND");
    } finally {
      await other.cleanup();
    }
  });
});

it("an old map's image counts, its own and its template's, and an unused one has no uses", async () => {
  const api = makeCaller(ctx.event);
  const upload = async (name: string) => (await api.graphics.upload({ name: `${name} ${suffix}`, fileDataBase64: SVG.toString("base64") })).id;
  const [own, templates, unused] = [await upload("Own"), await upload("Template's"), await upload("Unused")];
  const image = (graphicId: number) => [{ id: "i", kind: "image", anchor: "page", graphicId, x: 5, y: 5, width: 20, height: 10 }];
  const template = await ctx.db.mapTemplate.create({ data: { eventId: ctx.eventId, name: "Old", paper: "A4", orientation: "portrait", printScale: 10000, objects: image(templates) } });
  const course = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: courseId } });
  const { seq } = await ctx.db.courseMap.create({ data: { eventId: ctx.eventId, name: "Old map", kind: "course", courseId: course.id, templateId: template.id, objects: image(own) } });
  for (const id of [own, templates]) expect((await read("graphics.usage", { id })).maps).toEqual([{ seq, name: "Old map" }]);
  expect(await read("graphics.usage", { id: unused })).toEqual({ id: unused, name: `Unused ${suffix}`, club: false, maps: [], mapObjects: [], pageObjects: [], clubTemplates: [], otherEvents: 0 });
});

it("a map's page is saved as a club template after a yes", async () => {
  const calls = [{ op: "layout.saveAsTemplate", input: { map: sheet, name: `Ours ${suffix}` } }];
  const shown = await run("oxygen_danger", calls);
  expect(shown).toMatchObject({ status: "preview", calls: [{ affected: expect.any(Array) }] });
  expect((await run("oxygen_danger", calls, { confirm: shown.confirm })).applied).toBe(1);
  expect((await read("clubTemplate.list")).map((t: any) => t.name)).toContain(`Ours ${suffix}`);
});

/**
 * The map file, the club's library of maps and templates, height data, leg routes, map tracks and field marks over
 * MCP (docs/system/mcp.md §4.3, §6.7), each edit made from what a read answered.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMcp } from "../../mcp/http.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const OCD = readFileSync(new URL("../../../../../e2e/test.ocd", import.meta.url));
const OMAP = readFileSync(new URL("../../../../../fixtures/showcase/puit-de-laven-demo.omap", import.meta.url));
const suffix = randomBytes(4).toString("hex");

let ctx: TestEventContext;
let server: FastifyInstance;
let client: Client;

async function connect(people: string) {
  vi.stubEnv("AUTH_MODE", "off");
  vi.stubEnv("MCP_LOCAL_PEOPLE", people);
  server = Fastify();
  registerMcp(server);
  client = await connectMcp(server);
}

const tool = async (name: string, args: Record<string, unknown>) => (await callTool(client, name, { event: ctx.event.nameId, ...args })).value;

async function read(op: string, input?: unknown) {
  const value = await tool("oxygen_read", { calls: [{ op, input }] });
  expect(value.results[0], op).not.toHaveProperty("error");
  return value.results[0].result;
}

async function write(op: string, input: unknown) {
  const value = await tool("oxygen_write", { calls: [{ op, input }] });
  expect(value, JSON.stringify(value)).toMatchObject({ applied: 1, failed: 0 });
  return value.results[0].result;
}

const danger = (op: string, input?: unknown, confirm?: string) => tool("oxygen_danger", { calls: [{ op, input }], ...(confirm ? { confirm } : {}) });

async function confirmed(op: string, input?: unknown) {
  const shown = await danger(op, input);
  expect(shown, JSON.stringify(shown)).toMatchObject({ status: "preview" });
  const done = await danger(op, input, shown.confirm);
  expect(done, JSON.stringify(done)).toMatchObject({ applied: 1 });
  return { affected: shown.calls[0].affected, result: done.results[0].result };
}

const put = (address: string, payload: Buffer) => server.inject({ method: "PUT", url: new URL(address).pathname, payload, headers: { "user-agent": "curl/8.5.0" } });

async function sendMap(bytes: Buffer, name: string): Promise<string> {
  const { uploads: [slot] } = await tool("oxygen_file", { upload: { purpose: "map", names: [name] } });
  const res = await put(slot.put, bytes);
  expect(res.statusCode, res.body).toBe(201);
  return slot.file;
}

beforeAll(async () => {
  ctx = await createTestEvent("mcp_maps");
  for (const code of [31, 32]) await makeCaller(ctx.event).control.create({ codes: String(code), xpos: code, ypos: 0 });
});

beforeEach(() => connect("1"));

afterEach(async () => {
  vi.unstubAllEnvs();
  await server.close();
});

afterAll(async () => {
  await ctx.db.clubMap.deleteMany({ where: { name: { contains: suffix } } });
  await ctx.db.clubPageTemplate.deleteMany({ where: { name: { contains: suffix } } });
  await ctx.db.mcpCall.deleteMany({ where: { eventNameId: ctx.event.nameId } });
  await ctx.cleanup();
  await disconnect();
});

describe("a map file", () => {
  it("goes from the shell to the event's map, once the user agrees", async () => {
    const file = await sendMap(OCD, "forest.ocd");
    // It lies in the map store, as an upload of the web app does, and not in the call's own files.
    expect(await ctx.db.mcpUpload.findUniqueOrThrow({ where: { id: file } })).toMatchObject({ type: "ocd", bytes: null, sizeBytes: OCD.byteLength });
    const { affected, result } = await confirmed("course.applyUploadedMap", { fileHash: { $file: file }, fileName: "forest.ocd" });
    expect(affected).toBeUndefined();
    expect(result).toMatchObject({ fileName: "forest.ocd", size: OCD.byteLength });
    await vi.waitFor(async () => expect(await read("mapImport.latestForEvent")).toMatchObject({ state: "done" }), { timeout: 30_000, interval: 500 });
    expect(await read("course.mapFileInfo")).toMatchObject({ fileName: "forest.ocd" });

    // Used up; and the next one shows what it replaces.
    expect((await danger("course.applyUploadedMap", { fileHash: { $file: file } })).results[0].error.code).toBe("FILE_USED");
    const next = await danger("course.applyUploadedMap", { fileHash: { $file: await sendMap(OMAP, "town.omap") } });
    expect(next.calls[0].affected).toMatchObject({ fileName: "forest.ocd" });
  }, 60_000);

  it("comes as a file, never as a hash that stands in an answer", async () => {
    const { finalisedHash: fileHash } = await ctx.db.mapUpload.findFirstOrThrow({ where: { eventId: ctx.eventId, finalisedHash: { not: null } } });
    for (const [op, input] of [["course.applyUploadedMap", { fileHash }], ["clubMap.addFromSource", { fileHash, name: "Taken" }]] as const) {
      const value = await danger(op, input);
      expect(value, op).not.toHaveProperty("confirm");
      expect(JSON.stringify(value), op).toContain("BAD_FILE");
    }
  });

  it("goes to its place once, when it is sent there twice at the same moment", async () => {
    const { uploads: [slot] } = await tool("oxygen_file", { upload: { purpose: "map", names: ["twice.ocd"] } });
    const statuses = (await Promise.all([put(slot.put, OCD), put(slot.put, OCD)])).map((res) => res.statusCode).sort();
    expect(statuses).toEqual([201, 409]);
    expect(await ctx.db.mapUpload.count({ where: { eventId: ctx.eventId, fileName: "twice.ocd" } })).toBe(1);
  });

  it("is an OCAD or Mapper file, and no other field takes it", async () => {
    const { uploads: [slot], takes } = await tool("oxygen_file", { upload: { purpose: "map", names: ["a.svg"] } });
    expect(takes).toEqual(["ocd", "omap"]);
    expect((await put(slot.put, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).statusCode).toBe(415);
    const file = await sendMap(OMAP, "town.omap");
    const value = await tool("oxygen_write", { calls: [{ op: "graphics.upload", input: { name: "x", fileDataBase64: { $file: file } } }] });
    expect(value.results[0].error.code).toBe("BAD_FILE");
  });
});

describe("the club's library", () => {
  it("gets a map, which an event then uses, and says so before it is deleted", async () => {
    const added = await confirmed("clubMap.addFromSource", { fileHash: { $file: await sendMap(OCD, "club.ocd") }, name: `Club ${suffix}` });
    const { id } = added.result;
    await vi.waitFor(async () => expect((await read("clubMap.usage", { id }))[0].version).toMatchObject({ seq: 1 }), { timeout: 30_000, interval: 500 });
    await confirmed("clubMap.rename", { id, name: `Forest ${suffix}` });
    const used = await confirmed("course.useClubMap", { clubMapId: id });
    expect(used.affected).toMatchObject({ newMap: { name: `Forest ${suffix}` }, replaces: { fileName: expect.any(String) } });
    expect(await read("clubMap.usage", { id })).toMatchObject([{ name: `Forest ${suffix}`, events: 1, versionCount: 1 }]);

    const interval = await confirmed("course.setContourInterval", { intervalM: 2.5 });
    expect(interval.result).toMatchObject({ contourIntervalM: 2.5 });
    const { affected } = await confirmed("clubMap.remove", { id });
    expect(affected).toMatchObject([{ id, events: 1, contourIntervalM: 2.5 }]);
    expect((await read("clubMap.list")).map((m: { id: string }) => m.id)).not.toContain(id);
  }, 90_000);

  it("can be changed without personal data, which only the list of uploaders is", async () => {
    await server.close();
    await connect("");
    const value = await tool("oxygen_read", { calls: [{ op: "clubMap.usage" }, { op: "clubMap.list" }] });
    expect(value.results.map((r: any) => r.error?.code)).toEqual([undefined, "PERSONAL_DATA"]);
  });

  it("copies a built-in page template, changes the copy and deletes it", async () => {
    const name = `Template ${suffix}`;
    const { result } = await confirmed("clubTemplate.duplicate", { from: { source: "builtin", id: "a4-portrait" }, name });
    const { ref, template } = result.template;
    await confirmed("clubTemplate.update", { id: ref.id, template: { ...template, printMarginMm: 5 } });
    const mine = async () => (await read("clubTemplate.list")).find((t: { name: string }) => t.name === name);
    expect(await mine()).toMatchObject({ template: { printMarginMm: 5 } });
    await confirmed("clubTemplate.remove", { ref });
    expect(await mine()).toBeUndefined();
  });
});

describe("the storage and the height data", () => {
  it("are shown at once, and changed only with a yes", async () => {
    const dry = await danger("mapStorage.gcRun", { dryRun: true });
    expect(dry.results[0].result).toMatchObject({ dryRun: true, documents: expect.any(Array) });
    const shown = await danger("mapStorage.gcRun");
    expect(shown).toMatchObject({ status: "preview", calls: [{ affected: { dryRun: true } }] });

    const settings = await danger("demSettings.get");
    expect(settings.results[0].result).toHaveProperty("status");
    expect(JSON.stringify(settings)).not.toMatch(/password/i);
    const { results: [page] } = await tool("oxygen_danger", { calls: [{ op: "demSettings.maps", limit: 1 }] });
    expect(page).toMatchObject({ total: expect.any(Number) });
    expect(page.result.length).toBeLessThanOrEqual(1);
  });
});

describe("what lies on the map", () => {
  it("a leg's route is stored, chosen away and deleted", async () => {
    const saved = await write("legRoute.save", { fromControlId: 31, toControlId: 32, points: [{ x: 31.5, y: 4 }] });
    expect(await read("legRoute.list")).toMatchObject([{ id: saved.id, chosen: true, points: [{ x: 31.5, y: 4 }] }]);
    await write("legRoute.choose", { id: saved.id, chosen: false });
    await write("legRoute.delete", { id: saved.id });
    expect(await read("legRoute.list")).toEqual([]);
  });

  it("a track is cut and split from the version that was read, and not from another", async () => {
    const points = { lng: [0, 1, 2, 3].map((i) => 150_000_000 + i * 10_000), lat: Array(4).fill(580_000_000), time: null, ele: null };
    await makeCaller(ctx.event).mapTrack.import({ tracks: [{ name: "Walk", sourceName: "walk.gpx", points }] });
    const { tracks: [track] } = await read("mapTrack.list");
    expect(track).toMatchObject({ name: "Walk", pointCount: 4 });
    const cut = await write("mapTrack.update", { id: track.id, baseVersion: track.version, trim: { start: 1, end: 4 } });
    expect(cut.trim).toEqual({ start: 1, end: 4 });
    const stale = await tool("oxygen_write", { calls: [{ op: "mapTrack.split", input: { id: track.id, baseVersion: track.version, index: 2 } }] });
    expect(stale.results[0].error).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("TRACK_CHANGED") });
    const renamed = await tool("oxygen_write", { calls: [{ op: "mapTrack.update", input: { id: track.id, baseVersion: track.version, name: "Late" } }] });
    expect(renamed.results[0].error).toMatchObject({ code: "CONFLICT", message: expect.stringContaining(cut.version) });
    const { tracks } = await write("mapTrack.split", { id: track.id, baseVersion: cut.version, index: 2 });
    const { result } = await confirmed("mapTrack.remove", { ids: tracks.map((t: { id: string }) => t.id) });
    expect(result).toEqual({ removed: 2 });
  });

  it("a control is marked as put out, and the mark taken away", async () => {
    const mark = (on: boolean) => write("fieldMark.set", { id: randomUUID(), controlId: 31, mark: "out", on, at: new Date().toISOString(), via: "tap" });
    expect(await mark(true)).toMatchObject({ controlId: 31, out: { via: "tap" }, collected: null });
    expect((await read("fieldMark.list")).controls).toMatchObject([{ controlId: 31 }]);
    await mark(false);
    expect((await read("fieldMark.list")).controls).toEqual([]);
  });
});

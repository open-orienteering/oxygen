/** Files on their way into an MCP call, and addresses out of it (docs/system/mcp.md §4.7, §6.7). */
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_LIVE } from "../../mcp/file-store.js";
import { registerMcp } from "../../mcp/http.js";
import { todayAtEvent } from "../../permissions.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const suffix = randomBytes(4).toString("hex");
const svg = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="${fill}"/></svg>`;

const ctlXml = (id: string, x: number, type = "Control") => `<Control type="${type}"><Id>${id}</Id><MapPosition x="${x}" y="10"/></Control>`;
const courseXml = (name: string, codes: string[]) =>
  `<Course><Name>${name}</Name><Length>2000</Length>${[["Start", "S1"], ...codes.map((c) => ["Control", c]), ["Finish", "F1"]].map(([type, id]) => `<CourseControl type="${type}"><Control>${id}</Control></CourseControl>`).join("")}</Course>`;
const iof = (courses: Record<string, string[]>) => `<?xml version="1.0" encoding="UTF-8"?>
<CourseData xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0"><RaceCourseData><Map><Scale>10000</Scale></Map>
${ctlXml("S1", 0, "Start")}${[...new Set(Object.values(courses).flat())].map((c, i) => ctlXml(c, 10 + i * 10)).join("")}${ctlXml("F1", 90, "Finish")}
${Object.entries(courses).map(([name, codes]) => courseXml(name, codes)).join("")}</RaceCourseData></CourseData>`;

let ctx: TestEventContext;
let other: TestEventContext;
let api: ReturnType<typeof makeCaller>;
let server: FastifyInstance;
let client: Client;

const tool = async (name: string, args: Record<string, unknown>, event = ctx.event.nameId) => (await callTool(client, name, { event, ...args })).value;
const write = (calls: unknown[], event?: string) => tool("oxygen_write", { calls }, event);
const open = async (purpose: string, names = ["a file"], event?: string) => (await tool("oxygen_file", { upload: { purpose, names } }, event)).uploads as { file: string; put: string }[];
const put = (address: string, payload: string | Buffer | Readable, headers: Record<string, string> = {}) =>
  server.inject({ method: "PUT", url: new URL(address).pathname, payload, headers: { "user-agent": "curl/8.5.0", ...headers } });
const send = async (purpose: string, content: string | Buffer, event?: string) => {
  const [slot] = await open(purpose, ["a file"], event);
  expect((await put(slot.put, content)).statusCode).toBe(201);
  return slot.file;
};
const upload = (file: string, name = `Image ${suffix}`) => ({ op: "graphics.upload", input: { name, fileDataBase64: { $file: file } } });
const errorOf = async (call: unknown, event?: string) => (await write([call], event)).results[0].error;

beforeAll(async () => {
  ctx = await createTestEvent("mcp_files");
  other = await createTestEvent("mcp_files_other");
  api = makeCaller(ctx.event);
});

beforeEach(async () => {
  vi.stubEnv("AUTH_MODE", "off");
  server = Fastify();
  registerMcp(server);
  client = await connectMcp(server);
  await ctx.db.mcpUpload.deleteMany({ where: { eventId: { in: [ctx.eventId, other.eventId] } } });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await server.close();
});

afterAll(async () => {
  await ctx.db.mcpCall.deleteMany({ where: { eventNameId: { in: [ctx.event.nameId, other.event.nameId] } } });
  await other.cleanup();
  await ctx.cleanup();
  await disconnect();
});

describe("a file sent in", () => {
  it("goes from the shell into the edit that names it: twenty-four images and their objects in one batch", async () => {
    const names = Array.from({ length: 24 }, (_, i) => `door ${i + 1} ${suffix}`);
    const slots = await open("graphic", names);
    expect(new Set(slots.map((slot) => slot.put)).size).toBe(24);
    for (const [i, slot] of slots.entries()) {
      const res = await put(slot.put, svg(`#0000${String(i + 10)}`));
      expect([res.statusCode, res.json()]).toEqual([201, { file: slot.file, type: "svg", bytes: expect.any(Number), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    }
    const objects = names.map((_, i) => ({
      op: "courseObject.create",
      input: { kind: "image", geometry: [{ x: i, y: 0 }, { x: i + 5, y: 2.5 }], props: { graphicId: { $ref: `g${i}.id` } }, scope: { all: true } },
    }));
    const value = await write([...slots.map((slot, i) => ({ ...upload(slot.file, names[i]), as: `g${i}` })), ...objects]);
    expect(value, JSON.stringify(value.results.find((r: any) => r.error))).toMatchObject({ applied: 48, failed: 0 });

    // The same row as the web app's upload of the same file.
    const twin = await api.graphics.upload({ name: `twin ${suffix}`, fileDataBase64: Buffer.from(svg("#000010")).toString("base64") });
    const columns = { mime: true, data: true, sizeBytes: true, widthPx: true, heightPx: true } as const;
    const rowOf = (id: number) => ctx.db.graphic.findUniqueOrThrow({ where: { id: BigInt(id) }, select: columns });
    expect(await rowOf(value.results[0].result.id)).toEqual(await rowOf(twin.id));
    // Used up, bytes and all.
    expect(await ctx.db.mcpUpload.count({ where: { eventId: ctx.eventId, usedAt: { not: null }, bytes: null } })).toBe(24);
    expect(await errorOf(upload(slots[0].file))).toMatchObject({ code: "FILE_USED" });
  });

  it("takes any content type a shell gives it, once, and nothing back out", async () => {
    const [slot] = await open("graphic");
    expect((await put(slot.put, "hello", { "content-type": "text/plain" })).statusCode).toBe(415);
    expect((await put(slot.put, iof({ A: ["31"] }))).statusCode).toBe(415);
    expect((await put(slot.put, "")).statusCode).toBe(415);
    const res = await put(slot.put, svg("#111"), { "content-type": "application/x-www-form-urlencoded" });
    expect(res.statusCode).toBe(201);
    expect((await put(slot.put, svg("#222"))).statusCode).toBe(409);
    for (const method of ["GET", "POST", "DELETE"] as const) expect((await server.inject({ method, url: new URL(slot.put).pathname })).statusCode).toBe(404);
  });

  it("is refused when it is too large, or its time is over", async () => {
    const [large, late] = await open("graphic", ["large", "late"]);
    expect((await put(large.put, Buffer.alloc(16 * 1024 * 1024 + 1))).statusCode).toBe(413);
    const cut = await put(large.put, Buffer.alloc(31 * 1024 * 1024));
    expect([cut.statusCode, cut.json()]).toEqual([413, { error: "A file here is at most 16 MB." }]);
    // Without a length in front, it ends where the place's limit does.
    const unsaid = Readable.from(Array.from({ length: 20 }, () => Buffer.alloc(1024 * 1024)));
    expect((await put(large.put, unsaid, { "transfer-encoding": "chunked" })).statusCode).toBe(413);
    await ctx.db.mcpUpload.update({ where: { id: late.file }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await put(late.put, svg("#111"))).statusCode).toBe(404);

    const file = await send("graphic", svg("#111"));
    await ctx.db.mcpUpload.update({ where: { id: file }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect(await errorOf(upload(file))).toMatchObject({ code: "BAD_FILE" });
    // The next slot sweeps it.
    await open("graphic");
    expect(await ctx.db.mcpUpload.count({ where: { id: { in: [file, late.file] } } })).toBe(0);
  });

  it("is checked before anything runs", async () => {
    const [empty] = await open("graphic");
    const theirs = await send("graphic", svg("#111"), other.event.nameId);
    const course = await send("courses", iof({ A: ["31"] }));
    const image = await send("graphic", svg("#111"));
    expect(await errorOf(upload(empty.file))).toMatchObject({ code: "FILE_NOT_UPLOADED" });
    expect(await errorOf(upload(theirs))).toMatchObject({ code: "BAD_FILE" });
    expect(await errorOf(upload("no-id"))).toMatchObject({ code: "BAD_FILE" });
    expect(await errorOf(upload(course))).toMatchObject({ code: "BAD_FILE", message: expect.stringContaining("svg or png") });
    expect(await errorOf({ op: "graphics.upload", input: { name: { $file: image }, fileDataBase64: "x" } })).toMatchObject({ code: "BAD_FILE", message: expect.stringContaining("takes no file in name") });
    const twice = await write([upload(image), upload(image)]);
    expect([twice.applied, twice.results[1].error.code]).toEqual([0, "BAD_FILE"]);
    // Refused edits leave it for the next.
    expect(await errorOf(upload(image))).toBeUndefined();
  });

  it("takes one of two files, and makes one of two images, when they come at the same moment", async () => {
    const [slot] = await open("graphic");
    const sent = await Promise.all(["#111", "#222"].map((fill) => put(slot.put, svg(fill))));
    expect(sent.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409]);

    const name = `Twice ${suffix}`;
    const both = await Promise.all([write([upload(slot.file, name)]), write([upload(slot.file, name)])]);
    expect(both.map(({ applied }) => applied).sort()).toEqual([0, 1]);
    expect(JSON.stringify(both.find(({ applied }) => applied === 0))).toContain("FILE_USED");
    expect(await ctx.db.graphic.count({ where: { eventId: ctx.eventId, name } })).toBe(1);
  });

  it("is the file of the person who opened its place", async () => {
    const file = await send("graphic", svg("#111"));
    const user = await ctx.db.user.create({ data: { email: `${suffix}@mcp-test.example`, displayName: "Someone" } });
    try {
      await ctx.db.mcpUpload.update({ where: { id: file }, data: { userId: user.id } });
      expect(await errorOf(upload(file))).toMatchObject({ code: "BAD_FILE", message: expect.stringContaining("There is no file") });
    } finally {
      await ctx.db.user.delete({ where: { id: user.id } });
    }
  });

  it("stays when the edit that takes it fails", async () => {
    const file = await send("graphic", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><script/></svg>');
    expect(await errorOf(upload(file))).toMatchObject({ code: "BAD_REQUEST" });
    expect(await ctx.db.mcpUpload.findUnique({ where: { id: file } })).toMatchObject({ usedAt: null, bytes: expect.anything() });
  });

  it("has a limit per event", async () => {
    await open("graphic", Array.from({ length: 50 }, (_, i) => `${i}`));
    await open("graphic", Array.from({ length: MAX_LIVE - 51 }, (_, i) => `${i}`));
    expect((await tool("oxygen_file", { upload: { purpose: "graphic", names: ["a", "b"] } })).error).toMatchObject({ code: "FILE_LIMIT" });
    expect(await open("graphic", ["a"], other.event.nameId)).toHaveLength(1);
  });

  it("leaves a trail without its address or content", async () => {
    await ctx.db.mcpCall.deleteMany({ where: { eventNameId: ctx.event.nameId } });
    const [slot] = await open("graphic", ["title.svg"]);
    await put(slot.put, "wrong");
    await put(slot.put, svg("#abcdef"));
    await put(slot.put, svg("#abcdef"));
    await write([upload(slot.file)]);
    const rows = await ctx.db.mcpCall.findMany({ where: { eventNameId: ctx.event.nameId }, orderBy: { id: "asc" } });
    expect(rows.map(({ tool: name, outcome, errorCode, clientName }) => [name, outcome, errorCode, clientName])).toEqual([
      ["oxygen_file", "ok", null, "oxygen-test"],
      ["file.put", "refused", "BAD_FILE", "curl"],
      ["file.put", "ok", null, "curl"],
      ["file.put", "refused", "FILE_USED", "curl"],
      ["oxygen_write", "ok", null, "oxygen-test"],
    ]);
    expect(rows[4].args).toMatchObject({ fileDataBase64: { $file: slot.file } });
    const text = JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? String(v) : v));
    expect(text).not.toContain(slot.put.split("/").at(-1));
    expect(text).not.toContain("abcdef");
  });
});

describe("a course file", () => {
  it("is previewed as in the app, changes nothing, and is imported once the user agrees", async () => {
    const xml = iof({ Long: ["41", "42"], Short: ["41"] });
    await api.course.create({ name: "Old", controlIds: [] });
    const file = await send("courses", xml);
    const previewed = await tool("oxygen_read", { calls: [{ op: "course.previewImport", input: { xmlContent: { $file: file } } }] });
    expect(previewed.results[0].result).toEqual(JSON.parse(JSON.stringify(await api.course.previewImport({ xmlContent: xml }))));
    expect((await api.course.list()).map((c) => c.name)).toEqual(["Old"]);

    const call = { op: "course.importCourses", input: { xmlContent: { $file: file }, replaceAll: true } };
    expect(await errorOf(call)).toMatchObject({ code: "NOT_A_WRITE" });
    const shown = await tool("oxygen_danger", { calls: [call] });
    expect(shown).toMatchObject({ status: "preview", calls: [{ affected: { totalControls: 2, consequences: { replaceAll: expect.anything() } } }] });

    // What the import would remove has changed.
    const late = await api.course.create({ name: "Late", controlIds: [] });
    expect((await tool("oxygen_danger", { calls: [call], confirm: shown.confirm })).error).toMatchObject({ code: "CHANGED_SINCE_PREVIEW" });
    await api.course.delete({ id: late.id });
    const { confirm } = await tool("oxygen_danger", { calls: [call] });
    expect(await tool("oxygen_danger", { calls: [call], confirm })).toMatchObject({ applied: 1 });
    expect((await api.course.list()).map((c) => c.name).sort()).toEqual(["Long", "Short"]);
    expect((await tool("oxygen_danger", { calls: [call] })).results[0].error).toMatchObject({ code: "FILE_USED" });
  });

  it("goes in the field for its kind", async () => {
    const file = await send("courses", Buffer.from([0xad, 0x0c, 0, 0]));
    const value = await tool("oxygen_read", { calls: [{ op: "course.previewImport", input: { xmlContent: { $file: file } } }] });
    expect(value.results[0].error).toMatchObject({ code: "BAD_FILE", message: expect.stringContaining("is ocd") });
  });
});

describe("race day", () => {
  it("asks for the edit, not for the file", async () => {
    const { date } = ctx.event;
    const today = String(todayAtEvent(ctx.event)).replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3");
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date: new Date(`${today}T00:00:00Z`) } });
    try {
      const file = await send("graphic", svg("#333"));
      expect((await write([upload(file)])).error).toMatchObject({ code: "NEEDS_CONFIRMATION" });
      const { confirm } = await tool("oxygen_danger", { calls: [upload(file)] });
      expect(await tool("oxygen_danger", { calls: [upload(file)], confirm })).toMatchObject({ applied: 1 });
    } finally {
      await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date } });
    }
  });
});

describe("an address to fetch from", () => {
  it("is the web app's own, at the address the client uses", async () => {
    const { seq } = await api.courseMap.create({ kind: "all_controls" });
    const pdf = await tool("oxygen_file", { link: { file: "maps.pdf", maps: [seq] } });
    expect(pdf).toMatchObject({ url: `http://localhost/api/maps/${ctx.event.nameId}/maps.pdf?maps=${seq}`, for: "the user", note: expect.stringContaining("Do not fetch it") });
    const picture = await tool("oxygen_file", { link: { file: "render.png", sheet: seq, region: { x: 1, y: 2, width: 30, height: 40 }, dpi: 200 } });
    expect(picture).toMatchObject({ url: `http://localhost/api/maps/${ctx.event.nameId}/render.png?sheet=${seq}&region=1%2C2%2C30%2C40&dpi=200`, for: "your shell" });

    const proxied = await connectMcp(server, undefined, { "x-forwarded-host": "oxygen.local:8443", "x-forwarded-proto": "https" });
    const { value } = await callTool(proxied, "oxygen_file", { event: ctx.event.nameId, upload: { purpose: "graphic", names: ["a"] } });
    // A list through several proxies: the client's own comes first.
    const twice = await connectMcp(server, undefined, { "x-forwarded-host": "oxygen.local, 10.0.0.2:8080", "x-forwarded-proto": "https, http" });
    expect((await callTool(twice, "oxygen_file", { event: ctx.event.nameId, link: { file: "maps.pdf" } })).value.url).toMatch(/^https:\/\/oxygen\.local\/api/);
    expect(value.uploads[0].put).toMatch(/^https:\/\/oxygen\.local:8443\/api\/mcp\/files\/up\/[\w-]{43}$/);
  });

  it("is not given for what is not there, or turned off", async () => {
    const link = async (ask: object) => (await tool("oxygen_file", { link: ask })).error;
    expect(await link({ file: "maps.pdf", maps: [987654] })).toMatchObject({ code: "BAD_REQUEST" });
    expect(await link({ file: "maps.pdf", maps: [1], courses: [1] })).toMatchObject({ code: "BAD_REQUEST" });
    expect(await link({ file: "render.png", sheet: 987654 })).toMatchObject({ code: "NOT_FOUND" });
    vi.stubEnv("MCP_RENDER_MAX_DPI", "0");
    expect(await link({ file: "render.png", sheet: 1 })).toMatchObject({ code: "NOT_OFFERED" });
    expect((await tool("oxygen_file", {})).error).toMatchObject({ code: "BAD_REQUEST" });
  });
});

it("without edits there are no places for files, and with them only for who may edit", async () => {
  vi.stubEnv("MCP_WRITES", "off");
  await server.close();
  server = Fastify();
  registerMcp(server);
  client = await connectMcp(server);
  const { value, isError } = await callTool(client, "oxygen_file", { event: ctx.event.nameId, upload: { purpose: "graphic", names: ["a"] } });
  expect([isError, value.error.code]).toEqual([true, "WRITES_OFF"]);
});

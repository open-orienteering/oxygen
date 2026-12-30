/** The MCP read tools against a database (docs/system/mcp.md §3, §4), through HTTP as a client calls them. */
import { randomBytes } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appRegistry } from "../../mcp/app.js";
import { registerMcp } from "../../mcp/http.js";
import { MAX_RESULT_CHARS } from "../../mcp/trim.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const suffix = randomBytes(4).toString("hex");
const hash = randomBytes(32).toString("hex");
const devEmail = `mcp-dev-${suffix}@mcp-test.example`;

let ctx: TestEventContext;
const servers: FastifyInstance[] = [];

async function connect(env: Record<string, string> = {}, headers: Record<string, string> = {}): Promise<Client> {
  vi.stubEnv("AUTH_MODE", "off");
  vi.stubEnv("MCP_LOCAL_PEOPLE", "");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const server = Fastify();
  registerMcp(server);
  servers.push(server);
  return connectMcp(server, "2026-07-28", headers);
}

const wire = (value: unknown) => JSON.parse(JSON.stringify(value));

beforeAll(async () => {
  ctx = await createTestEvent("mcp");
  const api = makeCaller(ctx.event);
  for (const code of [31, 32, 33]) await api.control.create({ codes: String(code), name: `C${code}`, xpos: code, ypos: 2 * code });
  await api.course.create({ name: "Long", length: 5400, controlIds: [31, 32, 33] });
  await api.course.create({ name: "Short", length: 2400, controlIds: [31, 33] });
  const cls = await api.class.create({ name: "H21" });
  await api.runner.create({ name: "Anna Secret", classId: cls.id, clubName: "OK Test" });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

afterAll(async () => {
  await ctx.db.user.deleteMany({ where: { email: { endsWith: "@mcp-test.example" } } });
  await ctx.db.eventorEventMeta.deleteMany({ where: { eventorEventId: 99_420 } });
  await ctx.db.clubMap.deleteMany({ where: { name: `Forest ${suffix}` } });
  await ctx.cleanup();
  await ctx.db.mapSource.deleteMany({ where: { fileHash: hash } });
  await disconnect();
});

describe("oxygen_events", () => {
  it("lists the events without their owners, and what one may do in one of them", async () => {
    const client = await connect();
    const { value } = await callTool(client, "oxygen_events", { event: ctx.event.nameId });
    const mine = value.events.find((e: { nameId: string }) => e.nameId === ctx.event.nameId);
    expect(mine).toMatchObject({ nameId: ctx.event.nameId });
    for (const e of value.events) expect(e).not.toHaveProperty("owner");
    expect(value.connection).toEqual({ may: ["read", "render", "write", "danger", "admin"], personalData: false });
    expect(value.event.capabilities).toContain("courses.view");
    expect(value.event.courseRelease).toHaveProperty("released");
    expect(value.event.confirmEdits).toEqual({ needed: false, why: [] });
  });

  it("finds an event by a part of its name", async () => {
    const client = await connect();
    const { value: all } = await callTool(client, "oxygen_events");
    const { name } = all.events.find((e: { nameId: string }) => e.nameId === ctx.event.nameId);
    const { value } = await callTool(client, "oxygen_events", { query: name.toUpperCase() });
    expect(value).toMatchObject({ total: 1, events: [{ nameId: ctx.event.nameId }] });
  });

  it("says so when there is no such event", async () => {
    expect(await callTool(await connect(), "oxygen_events", { event: "no-such-event" })).toMatchObject({
      isError: true,
      value: { error: { code: "UNKNOWN_EVENT" } },
    });
  });
});

describe("oxygen_read", () => {
  it("answers what the web app gets over the wire", async () => {
    const client = await connect();
    const api = makeCaller(ctx.event);
    const long = (await api.course.list()).find((c) => c.name === "Long")!;
    const { value, isError } = await callTool(client, "oxygen_read", {
      event: ctx.event.nameId,
      calls: [{ op: "course.list" }, { op: "course.detail", input: { id: long.id } }, { op: "control.list" }],
    });
    expect(isError).toBe(false);
    expect(value.results).toEqual([
      { op: "course.list", total: 2, result: wire(await api.course.list()) },
      { op: "course.detail", result: wire(await api.course.detail({ id: long.id })) },
      { op: "control.list", total: 3, result: wire(await api.control.list()) },
    ]);
  });

  it("goes on after a call that fails, and fails only when all do", async () => {
    const client = await connect();
    const some = await callTool(client, "oxygen_read", {
      event: ctx.event.nameId,
      calls: [
        { op: "course.detail", input: { id: 999_999 } },
        { op: "course.detail", input: { id: "one" } },
        { op: "course.summaries", event: "no-such-event" },
        { op: "course.summaries", fields: ["name"] },
      ],
    });
    expect(some.isError).toBe(false);
    expect(some.value.results).toMatchObject([
      { error: { code: "NOT_FOUND" } },
      { error: { code: "BAD_REQUEST", issues: [{ path: "id" }] } },
      { error: { code: "UNKNOWN_EVENT" } },
      { total: 2, result: [{ name: "Long" }, { name: "Short" }] },
    ]);
    const none = await callTool(client, "oxygen_read", { calls: [{ op: "course.list" }] });
    expect(none).toMatchObject({ isError: true, value: { results: [{ error: { message: expect.stringContaining("nameId") } }] } });
  });

  it("runs nothing but described reads", async () => {
    const client = await connect();
    const before = await ctx.db.course.count({ where: { eventId: ctx.eventId } });
    const { value, isError } = await callTool(client, "oxygen_read", {
      event: ctx.event.nameId,
      calls: [
        { op: "course.create", input: { name: "Sneaked in" } },
        { op: "course.downloadMap" },
        { op: "competition.list" },
        { op: "nope.nope" },
      ],
    });
    expect(isError).toBe(true);
    expect(value.results.map((r: { error: { code: string } }) => r.error.code)).toEqual([
      "NOT_A_READ",
      "NOT_OFFERED",
      "UNKNOWN_OPERATION",
      "UNKNOWN_OPERATION",
    ]);
    expect(await ctx.db.course.count({ where: { eventId: ctx.eventId } })).toBe(before);
  });

  it("names nobody unless the instance allows it", async () => {
    const ask = { event: ctx.event.nameId, calls: [{ op: "event.runners" }, { op: "event.list" }] };
    const closed = await callTool(await connect(), "oxygen_read", ask);
    expect(closed.value.results).toMatchObject([{ error: { code: "PERSONAL_DATA" } }, { error: { code: "PERSONAL_DATA" } }]);
    expect(JSON.stringify(closed.value)).not.toContain("Anna");
    const open = await callTool(await connect({ MCP_LOCAL_PEOPLE: "1" }), "oxygen_read", ask);
    expect(open.value.results[0].result).toMatchObject([{ name: "Anna Secret" }]);
  });

  it("no described read that is not marked personal names a person", async () => {
    // A user who set the courses and checked a control, an organiser's contact, and the runner of the fixture.
    const setter = await ctx.db.user.create({
      data: { email: `setter-${suffix}@mcp-test.example`, displayName: "Sven Secret", isAdmin: true, active: true },
    });
    const api = makeCaller(ctx.event, { user: setter, authMode: "dev" } as never);
    const [course] = await api.course.list();
    await api.course.update({ id: course.id, name: "Long", baseVersion: course.version });
    await api.control.check({ controlId: 31, checked: true });
    const sheet = await api.courseMap.create({ name: "Long A4", kind: "course", courseId: course.id });
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { email: "Olga.Secret@example.com", phone: "Secret-070" } });

    const graphic = await ctx.db.graphic.create({ data: { eventId: ctx.eventId, name: "Logo", mime: "image/png", data: new Uint8Array([1]), sizeBytes: 1, widthPx: 1, heightPx: 1 } });

    const point = await api.restorePoint.create();
    const runner = await ctx.db.runner.findFirstOrThrow({ where: { eventId: ctx.eventId }, include: { class: true } });

    const meta = await ctx.db.eventorEventMeta.create({ data: { eventorEventId: 99_420, name: "Another", startDate: new Date("2026-05-01"), fetchedAt: new Date() } });

    const source = await ctx.db.mapSource.create({ data: { fileHash: hash, kind: "ocad", bytes: new Uint8Array([0xad, 0x0c]), sizeBytes: 2, fileName: "map.ocd", uploadedBy: setter.id } });
    const job = await ctx.db.mapImportJob.create({ data: { eventId: ctx.eventId, sourceHash: source.fileHash, state: "failed", startedBy: setter.id } });
    const club = await ctx.db.clubMap.create({ data: { name: `Forest ${suffix}`, createdBy: setter.id } });

    const inputs: Record<string, unknown> = {
      "clubMap.usage": { id: club.id },
      "course.useClubMapPreview": { clubMapId: club.id },
      "event.deletePreview": { nameId: ctx.event.nameId },
      "course.detail": { id: course.id },
      "course.variantList": { courseId: course.id },
      "course.checks": { courseId: course.id },
      "control.detail": { id: 31 },
      "control.deletePreview": { id: 31 },
      "graphics.usage": { id: Number(graphic.id) },
      "layout.classOverrides": { courseId: course.id },
      "courseMap.get": { seq: sheet.seq },
      "courseMap.resolveSheet": { seq: sheet.seq },
      "restorePoint.preview": { id: point.id },
      "course.previewImport": {
        xmlContent: `<?xml version="1.0"?><CourseData xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0"><Event><Name>E</Name></Event><RaceCourseData>
          <Control><Id>31</Id></Control><Course><Name>Long</Name><CourseControl type="Control"><Control>31</Control></CourseControl></Course></RaceCourseData></CourseData>`,
      },
      "class.deletePreview": { id: runner.class!.seq },
      "club.searchDirectory": { query: "OK" },
      "eventor.keyStatus": {},
      "mapImport.status": { jobId: job.id },
      "registrationTrends.lookupEventorEvent": { eventIdOrUrl: String(meta.eventorEventId) },
      "registrationTrends.fetchComparison": { eventIds: [meta.eventorEventId] },
      "registrationTrends.entryHistory": { eventorEventId: meta.eventorEventId },
    };
    const client = await connect();
    const calls = [...appRegistry().operations.values()]
      .filter((op) => op.meta.risk === "read" && op.meta.data !== "personal")
      .map((op) => ({ op: op.path, input: inputs[op.path] }));
    for (let i = 0; i < calls.length; i += 20) {
      const { value } = await callTool(client, "oxygen_read", { event: ctx.event.nameId, calls: calls.slice(i, i + 20) });
      for (const result of value.results) expect(result, result.op).not.toHaveProperty("error");
      expect(JSON.stringify(value)).not.toMatch(/secret/i);
      expect(JSON.stringify(value)).not.toContain(setter.id);
    }
  });

  it("cuts a long answer and says how to read on", async () => {
    await ctx.db.control.createMany({
      data: Array.from({ length: 400 }, (_, i) => ({ eventId: ctx.eventId, name: `Extra ${i}`, codes: String(100 + i), status: "ok" as const })),
    });
    const client = await connect();
    const { value } = await callTool(client, "oxygen_read", { event: ctx.event.nameId, calls: [{ op: "control.list" }] });
    const [answer] = value.results;
    expect(answer).toMatchObject({ total: 403, truncated: true, returned: answer.result.length, hint: expect.stringContaining("offset") });
    expect(JSON.stringify(value).length).toBeLessThan(MAX_RESULT_CHARS);
    const rest = await callTool(client, "oxygen_read", {
      event: ctx.event.nameId,
      calls: [{ op: "control.list", offset: 400, limit: 10, fields: ["name"] }],
    });
    expect(rest.value.results[0]).toMatchObject({ total: 403, offset: 400, result: [{}, {}, {}] });
  });
});

describe("who a call runs as", () => {
  it("dev mode is the dev user, an instance admin the course embargo still holds for", async () => {
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date: new Date("2099-06-15") } });
    const client = await connect({ AUTH_MODE: "dev", AUTH_DEV_EMAIL: devEmail });
    const { value } = await callTool(client, "oxygen_read", {
      event: ctx.event.nameId,
      calls: [{ op: "course.list" }, { op: "course.summaries", fields: ["name"] }],
    });
    expect(value.results).toMatchObject([{ error: { code: "FORBIDDEN" } }, { result: [{ name: "Long" }, { name: "Short" }] }]);
  });

  it("no request header changes who that is, or which event is read", async () => {
    const other = await ctx.db.user.create({ data: { email: `other-${suffix}@mcp-test.example`, displayName: "other", isAdmin: true, active: true } });
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { kioskKey: `kiosk-${suffix}`, date: new Date("2099-06-15") } });
    vi.stubEnv("SYNC_SHARED_SECRET", "node-secret");
    const client = await connect({ AUTH_MODE: "dev", AUTH_DEV_EMAIL: devEmail }, {
      "x-forwarded-email": other.email,
      "x-kiosk-key": `kiosk-${suffix}`,
      "x-event-id": ctx.event.nameId,
      "x-oxygen-sync-secret": "node-secret",
      "x-oxygen-forwarded": "1",
      "x-oxygen-forwarded-caps": "*",
    });
    const { value } = await callTool(client, "oxygen_read", {
      calls: [{ op: "course.list" }, { op: "course.list", event: ctx.event.nameId }],
    });
    // Without `event` no event is selected; with it, the kiosk key and the node's rights are not there.
    expect(value.results).toMatchObject([{ error: { code: "BAD_REQUEST" } }, { error: { code: "FORBIDDEN" } }]);
  });
});

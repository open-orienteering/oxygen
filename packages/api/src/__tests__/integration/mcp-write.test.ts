/** Edits over MCP against a database (docs/system/mcp.md §6, §7), through HTTP as a client sends them. */
import { randomBytes } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMcp } from "../../mcp/http.js";
import { mcpWriteOf, pruneCalls } from "../../mcp/log.js";
import { todayAtEvent } from "../../permissions.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp, type Era } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const devEmail = `mcp-writer-${randomBytes(4).toString("hex")}@mcp-test.example`;

let ctx: TestEventContext;
const servers: FastifyInstance[] = [];

async function connect(env: Record<string, string> = {}, headers: Record<string, string> = {}, era: Era = "2026-07-28"): Promise<Client> {
  vi.stubEnv("AUTH_MODE", "off");
  vi.stubEnv("MCP_LOCAL_PEOPLE", "");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const server = Fastify();
  registerMcp(server);
  servers.push(server);
  return connectMcp(server, era, headers);
}

const write = async (client: Client, calls: unknown[], more: Record<string, unknown> = {}) =>
  callTool(client, "oxygen_write", { event: ctx.event.nameId, calls, ...more });

const logged = () => ctx.db.mcpCall.findMany({ where: { eventNameId: ctx.event.nameId }, orderBy: [{ at: "asc" }, { batchIndex: "asc" }] });
const control = (code: number, x = code, y = 2 * code) => ({ op: "control.create", as: `c${code}`, input: { codes: String(code), xpos: x, ypos: y } });
const codesNow = async () => (await makeCaller(ctx.event).control.list()).map((c) => c.codes);

beforeAll(async () => {
  ctx = await createTestEvent("mcp_write");
});

beforeEach(async () => {
  await ctx.db.mcpCall.deleteMany({ where: { eventNameId: ctx.event.nameId } });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

afterAll(async () => {
  await ctx.db.mcpCall.deleteMany({ where: { eventNameId: ctx.event.nameId } });
  await ctx.db.user.deleteMany({ where: { email: devEmail } });
  await ctx.cleanup();
  await disconnect();
});

describe("a batch", () => {
  it("creates nine controls and the course through them, by reference", async () => {
    const codes = [41, 42, 43, 44, 45, 46, 47, 48, 49];
    const { value, isError } = await write(await connect(), [
      ...codes.map((code) => control(code)),
      { op: "course.create", as: "course", input: { name: "Nine", controlIds: codes.map((code) => ({ $ref: `c${code}.id` })) } },
      { op: "course.update", input: { id: { $ref: "course.id" }, name: "Nine controls", baseVersion: { $ref: "course.version" } }, fields: ["ok"] },
    ]);
    expect(isError).toBe(false);
    expect(value).toMatchObject({ applied: 11, failed: 0, notRun: 0 });
    expect(value.results[0]).toMatchObject({ op: "control.create", as: "c41", status: "applied", result: { id: 41 } });
    expect(value.results[10].result).toEqual({ ok: true });
    const api = makeCaller(ctx.event);
    const course = (await api.course.list()).find((c) => c.name === "Nine controls")!;
    expect((await api.course.detail({ id: course.id })).controls.split(";").filter(Boolean).map(Number)).toEqual(codes);
  });

  it("stops at the first edit that fails, and says what is done", async () => {
    const { value, isError } = await write(await connect(), [
      control(51),
      { op: "course.create", input: { name: "Broken", controlIds: [31_999] } },
      control(52),
    ]);
    expect(isError).toBe(true);
    expect(value).toMatchObject({ applied: 1, failed: 1, notRun: 1, note: expect.stringContaining("stay done") });
    expect(value.results).toMatchObject([{ status: "applied" }, { status: "failed", error: { code: "NOT_FOUND" } }, { as: "c52", status: "notRun" }]);
    const codes = await codesNow();
    expect(codes).toContain("51");
    expect(codes).not.toContain("52");
    expect((await logged()).map((row) => [row.op, row.outcome, row.errorCode])).toEqual([
      ["control.create", "ok", null],
      ["course.create", "error", "NOT_FOUND"],
    ]);
  });

  it("runs nothing when one of them cannot run", async () => {
    const client = await connect();
    const bad: [unknown, string][] = [
      [{ op: "course.update", input: { id: 1, name: "x" } }, "BASE_VERSION_REQUIRED"],
      [{ op: "control.create", input: { codes: 7 } }, "BAD_REQUEST"],
      [{ op: "course.list" }, "NOT_A_WRITE"],
      [{ op: "course.delete", input: { id: 1 } }, "NOT_OFFERED"],
      [{ op: "nope.nope" }, "UNKNOWN_OPERATION"],
      [{ op: "course.create", input: { name: { $ref: "later.name" } } }, "BAD_REFERENCE"],
    ];
    for (const [call, code] of bad) {
      const { value, isError } = await write(client, [control(61), call, { ...control(62), as: "later" }]);
      expect(isError, code).toBe(true);
      expect(value, code).toMatchObject({ applied: 0, failed: 1, notRun: 2 });
      expect(value.results[1].error.code).toBe(code);
    }
    expect(await codesNow()).not.toContain("61");
    const rows = await logged();
    expect(rows.map((row) => row.outcome)).toEqual(bad.map(() => "refused"));
    expect(rows.map((row) => row.errorCode)).toEqual(bad.map(([, code]) => code));
  });

  it("refuses two calls with one label", async () => {
    const { value } = await write(await connect(), [control(61), { ...control(62), as: "c61" }]);
    expect(value.error).toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("c61") });
  });

  it("ends at a reference that leads nowhere", async () => {
    const { value } = await write(await connect(), [control(53), { op: "course.create", input: { name: { $ref: "c53.nope" } } }]);
    expect(value.results).toMatchObject([{ status: "applied" }, { status: "failed", error: { code: "BAD_REFERENCE" } }]);
  });

  it("only checks, when that is asked", async () => {
    const { value, isError } = await write(
      await connect(),
      [control(63), { op: "course.create", input: { name: "x", controlIds: [{ $ref: "c63.id" }] } }, { op: "course.create", input: {} }],
      { validateOnly: true },
    );
    expect(isError).toBe(true);
    expect(value.results).toMatchObject([{ status: "valid" }, { status: "unchecked" }, { status: "invalid", error: { issues: [{ path: "name" }] } }]);
    expect(await codesNow()).not.toContain("63");
  });
});

it("an edit from an old version is refused, with the version it has now", async () => {
  const api = makeCaller(ctx.event);
  const { id, version } = await api.course.create({ name: "Contested" });
  const { version: now } = await api.course.update({ id, name: "Renamed on the web", baseVersion: version });
  const { value } = await write(await connect(), [{ op: "course.update", input: { id, name: "Renamed by Claude", baseVersion: version } }]);
  expect(value.results[0].error).toMatchObject({ code: "CONFLICT", data: { kind: "course", id, version: now } });
  expect((await api.course.detail({ id })).name).toBe("Renamed on the web");
});

describe("when edits are not taken", () => {
  it("on the event's date", async () => {
    const { date } = ctx.event;
    const today = String(todayAtEvent(ctx.event)).replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3");
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date: new Date(`${today}T00:00:00Z`) } });
    try {
      const client = await connect();
      const { value } = await write(client, [control(71), control(72)]);
      expect(value.error).toMatchObject({ code: "NEEDS_CONFIRMATION", message: expect.stringContaining("event's date") });
      const { value: events } = await callTool(client, "oxygen_events", { event: ctx.event.nameId });
      expect(events.event.confirmEdits).toEqual({ needed: true, why: ["it is the event's date"] });
    } finally {
      await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date } });
    }
    expect(await codesNow()).not.toContain("71");
    expect((await logged()).filter((row) => row.tool === "oxygen_write").map((row) => row.errorCode)).toEqual(["NEEDS_CONFIRMATION", "NEEDS_CONFIRMATION"]);
  });

  it("with MCP_WRITES=off, while reads go on", async () => {
    const client = await connect({ MCP_WRITES: "off" });
    expect((await write(client, [control(73)])).value.error.code).toBe("WRITES_OFF");
    expect((await callTool(client, "oxygen_events")).value.connection.may).toEqual(["read", "render"]);
    expect(await codesNow()).not.toContain("73");
  });

  it("when the call log cannot be written", async () => {
    // A row the log's own CHECK refuses stands in for a log that is out of order.
    await ctx.db.$executeRawUnsafe(`ALTER TABLE "oxygen"."mcp_calls" ADD CONSTRAINT "mcp_test_closed" CHECK ("op" IS DISTINCT FROM 'control.create') NOT VALID`);
    try {
      const { value } = await write(await connect(), [control(74)]);
      expect(value.results[0]).toMatchObject({ status: "failed", error: { code: "LOG_UNAVAILABLE" } });
    } finally {
      await ctx.db.$executeRawUnsafe(`ALTER TABLE "oxygen"."mcp_calls" DROP CONSTRAINT "mcp_test_closed"`);
    }
    expect(await codesNow()).not.toContain("74");
  });
});

describe("the log", () => {
  it("leads from a row's version back to the call, and to who made it", async () => {
    const client = await connect({ AUTH_MODE: "dev", AUTH_DEV_EMAIL: devEmail });
    const { value } = await write(client, [{ op: "course.create", input: { name: "Traced" } }]);
    const user = await ctx.db.user.findFirstOrThrow({ where: { email: devEmail } });
    const version = BigInt(value.results[0].result.version);
    expect(await mcpWriteOf(ctx.db, ctx.event.nameId, version)).toMatchObject({ userId: user.id, clientName: "oxygen-test", op: "course.create" });
    const [row] = await logged();
    expect(row).toMatchObject({ clientVersion: "0", risk: "write", outcome: "ok", args: { name: "Traced" }, argsDigest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // The journal names the same person, as for an edit in the app.
    const entry = await ctx.db.journalEntry.findFirstOrThrow({ where: { eventId: ctx.eventId, type: "course.upserted" }, orderBy: { ingestSeq: "desc" } });
    expect(entry.actorId).toBe(user.id);

    const api = makeCaller(ctx.event);
    const onTheWeb = await api.course.create({ name: "By hand" });
    expect(await mcpWriteOf(ctx.db, ctx.event.nameId, BigInt(onTheWeb.version))).toBeNull();
  });

  it("has a row per read too, and only the outline of one about people", async () => {
    const client = await connect({ MCP_LOCAL_PEOPLE: "1" }, { "user-agent": "claude-code/2.1.0 (cli)" }, "2025");
    await callTool(client, "oxygen_read", { event: ctx.event.nameId, calls: [{ op: "course.list" }, { op: "course.lastChange", input: { courseId: 9_999 } }] });
    await callTool(client, "oxygen_events", { event: ctx.event.nameId });
    expect(await logged()).toMatchObject([
      { tool: "oxygen_read", op: "course.list", outcome: "ok", clientName: "claude-code", clientVersion: "2.1.0" },
      { tool: "oxygen_read", op: "course.lastChange", outcome: "error", errorCode: "NOT_FOUND", args: { courseId: "<number>" }, argsDigest: null },
      { tool: "oxygen_events", op: null, outcome: "ok" },
    ]);
  });

  it("drops what is older than MCP_LOG_DAYS", async () => {
    const row = { tool: "oxygen_find", outcome: "ok", batchId: "018f0000-0000-7000-8000-000000000000", eventNameId: ctx.event.nameId };
    const now = Date.now();
    await ctx.db.mcpCall.createMany({ data: [31, 28].map((days) => ({ ...row, batchIndex: days, at: new Date(now - days * 86_400_000) })) });
    vi.stubEnv("MCP_LOG_DAYS", "30");
    // Tomorrow, since it is done once a day.
    await pruneCalls(ctx.db, now + 86_400_000);
    expect((await logged()).map((kept) => kept.batchIndex)).toEqual([28]);
  });
});

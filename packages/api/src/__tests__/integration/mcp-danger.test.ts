/** Previewed and confirmed operations over MCP (docs/system/mcp.md §6.6). */
import { randomBytes } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMcp } from "../../mcp/http.js";
import { todayAtEvent } from "../../permissions.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const suffix = randomBytes(4).toString("hex");
let ctx: TestEventContext;
let api: ReturnType<typeof makeCaller>;
let client: Client;
const servers: FastifyInstance[] = [];

async function connect(env: Record<string, string> = {}): Promise<Client> {
  vi.stubEnv("AUTH_MODE", "off");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const server = Fastify();
  registerMcp(server);
  servers.push(server);
  return connectMcp(server);
}

const danger = async (calls: unknown[], confirm?: string, by = client) =>
  callTool(by, "oxygen_danger", { event: ctx.event.nameId, calls, ...(confirm ? { confirm } : {}) });
const deleteCourse = (id: number) => ({ op: "course.delete", input: { id } });
const isLive = async (id: number) => (await api.course.list()).some((c) => c.id === id);

let next = 0;
const course = async () => api.course.create({ name: `Course ${++next}`, controlIds: [31, 32] });

beforeAll(async () => {
  ctx = await createTestEvent("mcp_danger");
  api = makeCaller(ctx.event);
  for (const code of [31, 32]) await api.control.create({ codes: String(code), xpos: code, ypos: 0 });
});

beforeEach(async () => {
  client = await connect();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

afterAll(async () => {
  await ctx.db.mcpCall.deleteMany({ where: { eventNameId: ctx.event.nameId } });
  await ctx.db.user.deleteMany({ where: { email: { endsWith: `${suffix}@mcp-test.example` } } });
  await ctx.cleanup();
  await disconnect();
});

describe("a destructive operation", () => {
  it("is shown first, and runs once when confirmed", async () => {
    const { id } = await course();
    const cls = await api.class.create({ name: `Class ${id}`, courseId: id });
    const { value: shown, isError } = await danger([deleteCourse(id)]);
    expect(isError).toBe(false);
    expect(shown).toMatchObject({
      status: "preview",
      why: ["it is a destructive operation"],
      calls: [{ op: "course.delete", risk: "destructive", affected: { name: `Course ${next}`, classes: [{ classId: cls.id }] } }],
      confirm: expect.stringMatching(/^oxd_/),
    });
    expect(await isLive(id)).toBe(true);

    const { value: done } = await danger([deleteCourse(id)], shown.confirm);
    expect(done).toMatchObject({ applied: 1, results: [{ status: "applied" }] });
    expect(await isLive(id)).toBe(false);

    await api.course.restore({ id });
    expect((await danger([deleteCourse(id)], shown.confirm)).value.error.code).toBe("CONFIRM_USED");
    expect(await isLive(id)).toBe(true);
  });

  it("runs once when two confirm at the same moment", async () => {
    const { id } = await course();
    const { value: shown } = await danger([deleteCourse(id)]);
    const both = await Promise.all([danger([deleteCourse(id)], shown.confirm), danger([deleteCourse(id)], shown.confirm)]);
    expect(both.filter(({ value }) => value.applied === 1)).toHaveLength(1);
    expect(await ctx.db.mcpCall.count({ where: { eventNameId: ctx.event.nameId, op: "course.delete", outcome: "ok", confirmsId: { not: null }, args: { equals: { id } } } })).toBe(1);
  });

  it("names the courses that lose a control", async () => {
    const { id } = await course();
    const { value } = await danger([{ op: "control.delete", input: { id: 31 } }]);
    expect(value.calls[0].affected.courses).toContainEqual(expect.objectContaining({ courseId: id }));
  });

  it("is refused at once when it is not there", async () => {
    expect((await danger([deleteCourse(99_999)])).value.error.code).toBe("NOT_FOUND");
  });
});

describe("a code", () => {
  it("is good for the calls it was given for, and no others", async () => {
    const one = await course();
    const other = await course();
    const { value: shown } = await danger([deleteCourse(one.id)]);
    expect((await danger([deleteCourse(other.id)], shown.confirm)).value.error.code).toBe("CONFIRM_MISMATCH");
    expect((await danger([deleteCourse(one.id)], `oxd_${"a".repeat(27)}`)).value.error.code).toBe("CONFIRM_MISMATCH");
    expect(await isLive(one.id)).toBe(true);
    expect(await isLive(other.id)).toBe(true);
  });

  it("is void when what it was about has changed", async () => {
    const { id, version } = await course();
    const { value: shown } = await danger([deleteCourse(id)]);
    await api.course.update({ id, name: `Renamed ${id}`, baseVersion: version });
    expect((await danger([deleteCourse(id)], shown.confirm)).value.error.code).toBe("CHANGED_SINCE_PREVIEW");
    expect(await isLive(id)).toBe(true);
  });

  it("holds for five minutes", async () => {
    const { id } = await course();
    const { value: shown } = await danger([deleteCourse(id)]);
    expect(Date.parse(shown.expiresAt) - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    await ctx.db.mcpCall.updateMany({ where: { eventNameId: ctx.event.nameId, outcome: "preview" }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await danger([deleteCourse(id)], shown.confirm)).value.error.code).toBe("CONFIRM_EXPIRED");
    expect(await isLive(id)).toBe(true);
  });

  it("belongs to who asked", async () => {
    const { id } = await course();
    const { value: shown } = await danger([deleteCourse(id)]);
    const somebody = await connect({ AUTH_MODE: "dev", AUTH_DEV_EMAIL: `other-${suffix}@mcp-test.example` });
    expect((await danger([deleteCourse(id)], shown.confirm, somebody)).value.error.code).toBe("CONFIRM_MISMATCH");
    expect(await isLive(id)).toBe(true);
  });

  it("is never in the log", async () => {
    const { id } = await course();
    const { value: shown } = await danger([deleteCourse(id)]);
    const rows = await ctx.db.mcpCall.findMany({ where: { eventNameId: ctx.event.nameId } });
    expect(rows.some((row) => row.outcome === "preview" && row.op === "course.delete")).toBe(true);
    expect(JSON.stringify(rows, (_key, value) => (typeof value === "bigint" ? String(value) : value))).not.toContain(shown.confirm);
  });
});

it("one operation at a time, and ordinary edits only when they need it", async () => {
  const { id } = await course();
  const edit = { op: "control.create", input: { codes: "61" } };
  expect((await danger([deleteCourse(id), edit])).value.error.code).toBe("ONE_AT_A_TIME");
  expect((await danger([edit])).value.error.code).toBe("NOT_DANGEROUS");
  expect((await danger([{ op: "course.list" }])).value.results[0].error.code).toBe("NOT_DANGEROUS");
  expect((await callTool(client, "oxygen_write", { event: ctx.event.nameId, calls: [deleteCourse(id)] })).value.results[0].error).toMatchObject({
    code: "NOT_A_WRITE",
    message: expect.stringContaining("oxygen_danger"),
  });
});

describe("on the event's date", () => {
  beforeEach(async () => {
    const today = String(todayAtEvent(ctx.event)).replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3");
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date: new Date(`${today}T00:00:00Z`) } });
  });
  afterEach(async () => {
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date: ctx.event.date } });
  });

  it("a batch of ordinary edits is previewed and confirmed as one", async () => {
    const calls = [
      { op: "control.create", as: "a", input: { codes: "71", xpos: 1, ypos: 1 } },
      { op: "course.create", input: { name: "Race day", controlIds: [{ $ref: "a.id" }] } },
    ];
    const refused = await callTool(client, "oxygen_write", { event: ctx.event.nameId, calls });
    expect(refused.value.error).toMatchObject({ code: "NEEDS_CONFIRMATION", message: expect.stringContaining("oxygen_danger") });
    const { value: shown } = await danger(calls);
    expect(shown).toMatchObject({ status: "preview", why: ["it is the event's date"], calls: [{ op: "control.create" }, { op: "course.create" }] });
    expect((await api.control.list()).some((c) => c.codes === "71")).toBe(false);
    expect((await danger(calls, shown.confirm)).value).toMatchObject({ applied: 2, failed: 0 });
    expect((await danger(calls, shown.confirm)).value.error.code).toBe("CONFIRM_USED");
  });

  it("a destructive operation says both reasons", async () => {
    const { id } = await course();
    expect((await danger([deleteCourse(id)])).value.why).toEqual(["it is a destructive operation", "it is the event's date"]);
  });
});

/**
 * Classes, runners, clubs, the start draw and the lists over MCP
 * (docs/system/mcp.md §4.3), each edit made from what a read answered.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMcp } from "../../mcp/http.js";
import { todayAtEvent } from "../../permissions.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const suffix = randomBytes(4).toString("hex");
const presets = ["D21", "H21"].map((name, i) => ({ id: randomUUID(), name: `${name}-${suffix}`, sortIndex: i }));
const [D21, H21] = presets.map(({ name }) => name);

let ctx: TestEventContext;
let client: Client;
const servers: FastifyInstance[] = [];

async function connect(env: Record<string, string>): Promise<Client> {
  vi.stubEnv("AUTH_MODE", "off");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const server = Fastify();
  registerMcp(server);
  servers.push(server);
  return connectMcp(server);
}

const tool = (name: string, args: Record<string, unknown>, by = client) => callTool(by, name, { event: ctx.event.nameId, ...args });

async function read(op: string, input?: unknown, more: Record<string, unknown> = {}) {
  const { value } = await tool("oxygen_read", { calls: [{ op, input, ...more }] });
  expect(value.results[0], op).not.toHaveProperty("error");
  return value.results[0].result;
}

async function write(...calls: { op: string; input: unknown; as?: string }[]) {
  const { value } = await tool("oxygen_write", { calls });
  expect(value, JSON.stringify(value)).toMatchObject({ applied: calls.length, failed: 0 });
  return value.results.map(({ result }: { result: unknown }) => result);
}

/** Preview and confirm; answers with both. */
async function confirmed(op: string, input: unknown) {
  const calls = [{ op, input }];
  const { value: shown } = await tool("oxygen_danger", { calls });
  expect(shown, JSON.stringify(shown)).toMatchObject({ status: "preview" });
  const { value: done } = await tool("oxygen_danger", { calls, confirm: shown.confirm });
  expect(done, JSON.stringify(done)).toMatchObject({ applied: 1 });
  return { affected: shown.calls[0].affected, result: done.results[0].result };
}

const classId = async (name: string) => (await read("class.list")).find((c: { name: string }) => c.name === name).id as number;

beforeAll(async () => {
  ctx = await createTestEvent("mcp_people");
  await ctx.db.clubClassPreset.createMany({ data: presets });
});

beforeEach(async () => {
  client = await connect({ MCP_LOCAL_PEOPLE: "1" });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

afterAll(async () => {
  await ctx.db.clubClassPreset.deleteMany({ where: { name: { endsWith: suffix } } });
  await ctx.db.mcpCall.deleteMany({ where: { eventNameId: ctx.event.nameId } });
  await ctx.cleanup();
  await disconnect();
});

describe("from the club's classes to a start list", () => {
  it("makes the classes and enters runners in one batch", async () => {
    const offered = (await read("classPreset.list")).filter((p: { name: string }) => p.name.endsWith(suffix));
    const [made] = await write({ op: "class.createFromPresets", input: { presetIds: offered.map((p: { id: string }) => p.id) } });
    expect(made).toEqual({ created: 2, skipped: [] });

    const d21 = await classId(D21);
    await write(
      ...["Anna", "Berit", "Clara", "Doris"].map((name, i) => ({
        op: "runner.create",
        as: name.toLowerCase(),
        input: { name: `${name} Test`, clubName: i % 2 ? "OK Odd" : "OK Even", classId: d21, cardNo: 7_000_001 + i, birthYear: 1990 },
      })),
      { op: "runner.create", input: { name: "Hugo Test", clubName: "OK Odd", classId: await classId(H21) } },
      { op: "runner.update", input: { id: { $ref: "clara.id" }, phone: "070-1" } },
    );
    expect(await read("club.list")).toEqual([
      expect.objectContaining({ name: "OK Even", runnerCount: 2 }),
      expect.objectContaining({ name: "OK Odd", runnerCount: 3 }),
    ]);
    const { runners } = await read("club.getById", { name: "OK Odd" });
    expect(runners.map((r: { name: string }) => r.name).sort()).toEqual(["Berit Test", "Doris Test", "Hugo Test"]);
  });

  it("says whose card it is when it is taken", async () => {
    const { value, isError } = await tool("oxygen_write", { calls: [{ op: "runner.create", input: { name: "Eva Test", classId: await classId(D21), cardNo: 7_000_001 } }] });
    expect(isError).toBe(true);
    expect(value.results[0].error).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Anna Test") });
  });

  it("draws, saves exactly what was previewed, and adds a late entry", async () => {
    const { suggestedFirstStart, classes } = await read("draw.defaults");
    expect(classes.map((c: { name: string; runnerCount: number }) => [c.name, c.runnerCount])).toEqual([[D21, 4], [H21, 1]]);
    const ask = {
      classes: classes.map((c: { id: number }) => ({ classId: c.id, method: "clubSeparation", interval: 1200 })),
      settings: { firstStart: suggestedFirstStart, baseInterval: 600, maxParallelStarts: 4, detectCourseOverlap: true },
    };
    const preview = await read("draw.preview", ask);
    expect(preview.blockers).toEqual([]);
    const entries = preview.classes.flatMap((c: { entries: { runnerId: number; startTime: number }[] }) => c.entries);
    expect(entries).toHaveLength(5);

    const { affected } = await confirmed("draw.execute", { ...ask, seed: preview.seed, previewToken: preview.previewToken });
    expect(affected).toMatchObject({ previewToken: preview.previewToken, replaced: 0, classes: [{ className: D21 }, { className: H21 }] });
    const starts = async () => new Map((await read("lists.startList")).map((r: { id: number; startTime: number }) => [r.id, r.startTime]));
    const drawn = await starts();
    for (const { runnerId, startTime } of entries) expect(drawn.get(runnerId)).toBe(startTime);
    // The class has it as a time of day too.
    const d21 = preview.classes.find((c: { className: string }) => c.className === D21);
    expect((await read("class.detail", { id: d21.classId })).firstStart).toBe(d21.computedFirstStart);

    const [late] = await write({ op: "runner.create", input: { name: "Late Test", classId: d21.classId } });
    const again = { classes: ask.classes.slice(0, 1), settings: ask.settings, options: { mode: "onlyMissing" } };
    const { seed, previewToken } = await read("draw.preview", again);
    await confirmed("draw.execute", { ...again, seed, previewToken });
    const after = await starts();
    expect(after.get(late.id)).toBeGreaterThan(Math.max(...d21.entries.map((e: { startTime: number }) => e.startTime)));
    for (const [id, startTime] of drawn) expect(after.get(id)).toBe(startTime);
  });

  it("does not save a draw that has gone stale", async () => {
    const ask = {
      classes: [{ classId: await classId(H21), method: "random", interval: 600 }],
      settings: { firstStart: 420_000, baseInterval: 600, maxParallelStarts: 4, detectCourseOverlap: true },
    };
    const { seed, previewToken } = await read("draw.preview", ask);
    await write({ op: "runner.create", input: { name: "Second Test", classId: ask.classes[0].classId } });
    const calls = [{ op: "draw.execute", input: { ...ask, seed, previewToken } }];
    const { value: shown } = await tool("oxygen_danger", { calls });
    const { value, isError } = await tool("oxygen_danger", { calls, confirm: shown.confirm });
    expect(isError).toBe(true);
    expect(value.results[0].error).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Preview again") });
  });

  it("changes many at once, and puts results on the list", async () => {
    const d21 = await classId(D21);
    const runners = await read("runner.list", { classId: d21 }, { fields: ["id", "name", "startTime"] });
    const [first, second, ...rest] = runners;
    const counts = await write(
      { op: "runner.update", input: { id: first.id, status: 1, finishTime: first.startTime + 18_000 } },
      { op: "runner.update", input: { id: second.id, status: 1, finishTime: second.startTime + 15_000 } },
      { op: "runner.bulkDns", input: { ids: rest.map((r: { id: number }) => r.id) } },
    );
    expect(counts[2]).toEqual({ ok: true, count: rest.length });
    const results = await read("lists.resultList", { classId: d21 });
    expect(results.slice(0, 2)).toMatchObject([
      { place: 1, name: second.name, runningTime: 15_000 },
      { place: 2, name: first.name, runningTime: 18_000, timeBehind: 3_000 },
    ]);
  });

  it("deletes a class and a runner only after showing them", async () => {
    const h21 = await classId(H21);
    const runners = await read("runner.list", { classId: h21 });
    expect((await confirmed("runner.delete", { id: runners[0].id })).affected).toMatchObject({ name: runners[0].name });
    const { affected } = await confirmed("class.delete", { id: h21 });
    expect(affected).toEqual({ id: h21, name: H21, course: null, runners: 1, withStartTime: 1, withResult: 0 });
    expect((await read("class.list")).map((c: { name: string }) => c.name)).toEqual([D21]);
  });
});

describe("the club's class presets", () => {
  it("are changed for everybody only with a yes", async () => {
    const direct = await tool("oxygen_write", { calls: [{ op: "classPreset.create", input: { name: `D10-${suffix}` } }] });
    expect(direct).toMatchObject({ isError: true, value: { results: [{ error: { code: "NOT_A_WRITE" } }] } });
    const { result } = await confirmed("classPreset.create", { name: `D10-${suffix}`, highAge: 10 });
    await confirmed("classPreset.update", { id: result.id, sex: "F" });
    expect(await read("classPreset.list")).toContainEqual(expect.objectContaining({ id: result.id, sex: "F", highAge: 10 }));
    await confirmed("classPreset.delete", { id: result.id });
    expect((await read("classPreset.list")).some((p: { id: string }) => p.id === result.id)).toBe(false);
  });
});

describe("who may", () => {
  it("shows and changes no runner on a connection without personal data", async () => {
    const closed = await connect({ MCP_LOCAL_PEOPLE: "" });
    const reads = ["runner.list", "lists.startList", "class.detail"].map((op) => ({ op, input: op === "class.detail" ? { id: 1 } : undefined }));
    const { value } = await tool("oxygen_read", { calls: reads }, closed);
    for (const { error } of value.results) expect(error.code).toBe("PERSONAL_DATA");
    const { value: edit } = await tool("oxygen_write", { calls: [{ op: "runner.bulkDns", input: { ids: [1] } }] }, closed);
    expect(edit.results[0].error.code).toBe("PERSONAL_DATA");
    const { value: removal } = await tool("oxygen_danger", { calls: [{ op: "runner.delete", input: { id: 1 } }] }, closed);
    expect(JSON.stringify(removal)).toContain("PERSONAL_DATA");
    expect(JSON.stringify([value, edit, removal])).not.toContain("Test\"");
  });

  it("asks before an entry on the event's date", async () => {
    const today = String(todayAtEvent(ctx.event)).replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3");
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date: new Date(`${today}T00:00:00Z`) } });
    try {
      const input = { name: "Today Test", classId: await classId(D21) };
      const { value } = await tool("oxygen_write", { calls: [{ op: "runner.create", input }] });
      expect(JSON.stringify(value)).toContain("NEEDS_CONFIRMATION");
      const { result } = await confirmed("runner.create", input);
      expect(await read("runner.getById", { id: result.id })).toMatchObject({ name: "Today Test" });
    } finally {
      await ctx.db.event.update({ where: { id: ctx.eventId }, data: { date: ctx.event.date } });
    }
  });

  it("leaves no name in the call log", async () => {
    const rows = await ctx.db.mcpCall.findMany({ where: { eventNameId: ctx.event.nameId } });
    expect(rows.length).toBeGreaterThan(10);
    expect(JSON.stringify(rows, (_, v) => (typeof v === "bigint" ? String(v) : v))).not.toMatch(/(Anna|Clara|Today) Test|070-1/);
  });
});

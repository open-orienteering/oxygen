/** Restore points before an MCP client's edits (docs/system/restore-points.md §2.4). */
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as take from "../../restore-points/take.js";
import { registerMcp } from "../../mcp/http.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const failure = vi.hoisted(() => ({ on: false }));
vi.mock("../../restore-points/take.js", async (importOriginal) => {
  const actual = await importOriginal<typeof take>();
  return { ...actual, takePoint: (...args: Parameters<typeof actual.takePoint>) => (failure.on ? Promise.reject(new actual.PointTooLargeError(9e6)) : actual.takePoint(...args)) };
});

let ctx: TestEventContext;
let api: ReturnType<typeof makeCaller>;
let server: FastifyInstance;
let client: Client;

const run = async (tool: string, calls: unknown[], more = {}) => (await callTool(client, tool, { event: ctx.event.nameId, calls, ...more })).value;
const control = (code: number) => ({ op: "control.create", input: { codes: String(code), xpos: code, ypos: 0 } });
const points = () => ctx.db.restorePoint.findMany({ where: { eventId: ctx.eventId }, orderBy: { createdAt: "asc" }, select: { id: true, kind: true, via: true } });
/** As if the last edits and points were made a while ago. */
async function later(minutes: number) {
  const back = (at: Date) => new Date(at.getTime() - minutes * 60_000);
  for (const { id, at } of await ctx.db.mcpCall.findMany({ where: { eventNameId: ctx.event.nameId } })) await ctx.db.mcpCall.update({ where: { id }, data: { at: back(at) } });
  for (const { id, createdAt } of await ctx.db.restorePoint.findMany({ where: { eventId: ctx.eventId } })) await ctx.db.restorePoint.update({ where: { id }, data: { createdAt: back(createdAt) } });
}

beforeEach(async () => {
  vi.stubEnv("AUTH_MODE", "off");
  failure.on = false;
  ctx = await createTestEvent("mcp_restore_point");
  api = makeCaller(ctx.event);
  server = Fastify();
  registerMcp(server);
  client = await connectMcp(server);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await server.close();
  await ctx.db.mcpCall.deleteMany({ where: { eventNameId: ctx.event.nameId } });
  await ctx.cleanup();
});
afterAll(disconnect);

it("is made before a session's first edit, named in the answer and the log, and undoes the session", async () => {
  await api.control.create({ codes: "31", xpos: 1, ypos: 1 });
  const first = await run("oxygen_write", [control(41), control(42)]);
  const [point] = await points();
  expect(point).toMatchObject({ kind: "auto", via: "mcp" });
  expect(first).toMatchObject({ applied: 2, restorePoint: { id: point.id } });
  const second = await run("oxygen_write", [control(43)]);
  expect([second.applied, second.restorePoint]).toEqual([1, undefined]);
  const rows = await ctx.db.mcpCall.findMany({ where: { eventNameId: ctx.event.nameId }, orderBy: [{ at: "asc" }, { batchIndex: "asc" }] });
  expect(rows.map((row) => row.restorePointId)).toEqual([point.id, point.id, null]);

  const back = [{ op: "restorePoint.restore", input: { id: point.id } }];
  const { confirm } = await run("oxygen_danger", back);
  const done = await run("oxygen_danger", back, { confirm });
  // The restore saves the state itself.
  expect([done.applied, done.restorePoint]).toEqual([1, undefined]);
  expect((await points()).map(({ kind }) => kind)).toEqual(["auto", "restore"]);
  expect((await api.control.list()).map(({ codes }) => codes)).toEqual(["31"]);
});

it("is made again after a quarter of an hour, before many at once and before a deletion", async () => {
  await run("oxygen_write", [control(41)]);
  const many = [51, 52, 53, 54, 55, 56].map(control);
  expect((await run("oxygen_write", many)).restorePoint).toBeUndefined();
  await later(16);
  expect((await run("oxygen_write", [control(57)])).restorePoint).toBeDefined();
  expect(await points()).toHaveLength(2);

  const gone = [{ op: "control.delete", input: { id: 41 } }];
  const { confirm } = await run("oxygen_danger", gone);
  expect(await points()).toHaveLength(2);
  expect((await run("oxygen_danger", gone, { confirm })).restorePoint).toBeDefined();
  expect(await points()).toHaveLength(3);
});

it("is not made for a read, a check or a refusal", async () => {
  await run("oxygen_read", [{ op: "control.list" }]);
  await run("oxygen_write", [control(41)], { validateOnly: true });
  await run("oxygen_write", [{ op: "nope.nope" }]);
  expect(await points()).toEqual([]);
});

it("stops the edits when it cannot be made", async () => {
  failure.on = true;
  expect((await run("oxygen_write", [control(41)])).error).toMatchObject({ code: "RESTORE_POINT_UNAVAILABLE", message: expect.stringContaining("MB") });
  expect(await api.control.list()).toEqual([]);
  expect(await ctx.db.mcpCall.findMany({ where: { eventNameId: ctx.event.nameId }, select: { outcome: true, errorCode: true } })).toEqual([{ outcome: "refused", errorCode: "RESTORE_POINT_UNAVAILABLE" }]);
});

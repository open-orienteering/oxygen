/**
 * Card read-outs, punches, finishes, control units and GPS routes over MCP
 * (docs/system/mcp.md §4.3), each edit made from what a read answered.
 */
import { randomBytes } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMcp } from "../../mcp/http.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

const suffix = randomBytes(4).toString("hex");
const H = 36_000;
const MIN = 600;

let ctx: TestEventContext;
let client: Client;
let classId: number;
const servers: FastifyInstance[] = [];

async function connect(people: string): Promise<Client> {
  vi.stubEnv("AUTH_MODE", "off");
  vi.stubEnv("MCP_LOCAL_PEOPLE", people);
  const server = Fastify();
  registerMcp(server);
  servers.push(server);
  return connectMcp(server);
}

const tool = (name: string, args: Record<string, unknown>, by = client) => callTool(by, name, { event: ctx.event.nameId, ...args });

async function read(op: string, input?: unknown) {
  const { value } = await tool("oxygen_read", { calls: [{ op, input }] });
  expect(value.results[0], op).not.toHaveProperty("error");
  return value.results[0].result;
}

async function write(op: string, input: unknown) {
  const { value } = await tool("oxygen_write", { calls: [{ op, input }] });
  expect(value, JSON.stringify(value)).toMatchObject({ applied: 1, failed: 0 });
  return value.results[0].result;
}

async function confirmed(op: string, input: unknown) {
  const calls = [{ op, input }];
  const { value: shown } = await tool("oxygen_danger", { calls });
  expect(shown, JSON.stringify(shown)).toMatchObject({ status: "preview" });
  const { value: done } = await tool("oxygen_danger", { calls, confirm: shown.confirm });
  expect(done, JSON.stringify(done)).toMatchObject({ applied: 1 });
  return { affected: shown.calls[0].affected, result: done.results[0].result };
}

let nextCard = 7_100_000;
async function runner(name: string) {
  const cardNo = ++nextCard;
  const { id } = await makeCaller(ctx.event).runner.create({ name, classId, cardNo, startTime: 10 * H });
  return { id, cardNo };
}
/** 31 at 10:05, 32 at 10:09, 33 at 10:15; finish 10:20. */
const punches = (...codes: number[]) => codes.map((controlCode) => ({ controlCode, time: 10 * H + { 31: 5, 32: 9, 33: 15 }[controlCode]! * MIN }));

beforeAll(async () => {
  ctx = await createTestEvent("mcp_race");
  const api = makeCaller(ctx.event);
  for (const code of [31, 32, 33]) await api.control.create({ codes: String(code), xpos: code, ypos: 0 });
  const course = await api.course.create({ name: "Race", controlIds: [31, 32, 33] });
  ({ id: classId } = await api.class.create({ name: "Open", courseId: course.id }));
});

beforeEach(async () => {
  client = await connect("1");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

afterAll(async () => {
  await ctx.db.clubControlSeries.deleteMany({ where: { name: { endsWith: suffix } } });
  await ctx.db.mcpCall.deleteMany({ where: { eventNameId: ctx.event.nameId } });
  await ctx.cleanup();
  await disconnect();
});

describe("a missing punch", () => {
  it("is found, put right by hand and saved as the result", async () => {
    const { id, cardNo } = await runner("Mira Missing");
    const stored = await write("cardReadout.storeReadout", { cardNo, punches: punches(31, 33), finishTime: 10 * H + 20 * MIN });
    expect(stored).toMatchObject({ linkedRunnerId: id, punchesRelevant: true });

    const before = await read("cardReadout.readoutByRunner", { runnerId: id });
    expect(before).toMatchObject({ missingControls: [32], timing: { status: 3 }, runner: { dbStatus: 0 } });
    await write("cardReadout.addPunch", { cardNo, ...punches(32)[0] });
    const after = await read("cardReadout.readoutByRunner", { runnerId: id });
    expect(after).toMatchObject({ missingControls: [], timing: { status: 1, runningTime: 20 * MIN } });

    const { status, startTime, finishTime } = after.timing;
    expect(await write("cardReadout.applyResult", { runnerId: id, status, startTime, finishTime })).toMatchObject({ outcome: "applied" });
    expect(await read("race.finishReceipt", { runnerId: id })).toMatchObject({ status: 1, runningTime: 20 * MIN, position: { rank: 1, total: 1 } });
    expect((await read("race.recentActivity")).map((r: { runnerId: number }) => r.runnerId)).toContain(id);
  });

  it("does not replace a result with a read-out without a finish unasked", async () => {
    const { id } = (await read("race.lookupByCard", { cardNo: nextCard })).runner;
    const unfinished = { runnerId: id, status: 4, startTime: 10 * H, finishTime: 0 };
    expect(await write("cardReadout.applyResult", unfinished)).toMatchObject({ ok: false, outcome: "needsConfirmation" });
    expect(await read("runner.getById", { id })).toMatchObject({ status: 1 });
  });

  it("goes away again with the punch, by the id the read-out gives", async () => {
    const { id, cardNo } = await runner("Pia Punch");
    await write("cardReadout.addPunch", { cardNo, controlCode: 99, time: 10 * H + MIN });
    const extra = async () => (await read("cardReadout.readoutByRunner", { runnerId: id })).extraPunches;
    const [{ freePunchId }] = await extra();
    await write("cardReadout.updatePunchTime", { punchId: freePunchId, time: 10 * H + 2 * MIN });
    expect(await extra()).toMatchObject([{ controlCode: 99, time: 10 * H + 2 * MIN }]);
    await write("cardReadout.removePunch", { punchId: freePunchId });
    expect(await extra()).toEqual([]);
  });
});

describe("cards and finishes", () => {
  it("moves a card from one runner to another", async () => {
    const [from, to] = [await runner("Fia From"), await runner("Tor To")];
    const taken = await tool("oxygen_write", { calls: [{ op: "cardReadout.linkCardToRunner", input: { cardNo: from.cardNo, runnerId: to.id } }] });
    expect(taken.value.results[0].error).toMatchObject({ code: "CONFLICT" });
    await write("cardReadout.linkCardToRunner", { cardNo: from.cardNo, runnerId: null });
    await write("cardReadout.linkCardToRunner", { cardNo: from.cardNo, runnerId: to.id });
    expect(await read("race.lookupByCard", { cardNo: from.cardNo })).toMatchObject({ found: true, runner: { id: to.id } });
    expect(await read("race.lookupByCard", { cardNo: to.cardNo })).toEqual({ found: false, cardNo: to.cardNo });
  });

  it("asks before it replaces a finish", async () => {
    const { id } = await runner("Fred Finish");
    await write("race.recordFinish", { runnerId: id, finishTimeAbsolute: 11 * H });
    const again = { runnerId: id, finishTimeAbsolute: 11 * H + MIN };
    const refused = await tool("oxygen_write", { calls: [{ op: "race.recordFinish", input: again }] });
    expect(refused.value.results[0].error.message).toContain("FINISH_EXISTS");
    expect(await write("race.recordFinish", { ...again, allowOverwrite: true })).toMatchObject({ finishTime: 11 * H + MIN });
  });
});

describe("what units and readers kept in their memory", () => {
  it("counts only once it is taken over", async () => {
    const { id, cardNo } = await runner("Bo Backup");
    const missing = async () => (await read("cardReadout.readoutByRunner", { runnerId: id })).missingControls;
    await write("control.importBackupPunches", { controlId: 31, punches: [{ cardNo, time: 10 * H + 5 * MIN }] });
    expect(await missing()).toEqual([31, 32, 33]);
    const kept = (await read("control.listAllBackupPunches")).find((p: { cardNo: number }) => p.cardNo === cardNo);
    expect(kept).toMatchObject({ controlCodes: "31", pushedToPunch: false, runnerName: "Bo Backup" });
    expect(await write("control.pushBackupPunch", { punchId: kept.id })).toEqual({ success: true, alreadyPushed: false });
    expect(await missing()).toEqual([32, 33]);
    // Sent again, it does not count twice; and what it added is no backup punch itself.
    expect(await write("control.pushBackupPunch", { punchId: kept.id })).toEqual({ success: true, alreadyPushed: true });
    const stored = await ctx.db.punch.findMany({ where: { eventId: ctx.eventId, cardNo, source: "manual" } });
    expect(stored).toHaveLength(1);
    const wrong = await tool("oxygen_write", { calls: [{ op: "control.pushBackupPunch", input: { punchId: stored[0].id } }] });
    expect(wrong.value.results[0].error.code).toBe("NOT_FOUND");

    const record = { slotAddress: 256, cardNo, punches: punches(31, 32, 33), finishTime: 10 * H + 25 * MIN };
    expect(await write("cardReadout.importReadoutBackups", { records: [record] })).toMatchObject({ inserted: 1 });
    expect(await write("cardReadout.importReadoutBackups", { records: [record] })).toMatchObject({ inserted: 0, duplicates: 1 });
    const [backup] = (await read("cardReadout.listReadoutBackups")).filter((b: { cardNo: number }) => b.cardNo === cardNo);
    expect(backup).toMatchObject({ matchStatus: "pending", runner: { id } });
    expect(await write("cardReadout.pushReadoutBackup", { backupId: backup.id })).toMatchObject({ apply: { outcome: "applied" } });
    expect(await read("runner.getById", { id })).toMatchObject({ status: 1, finishTime: 10 * H + 25 * MIN });
  });

  it("shows a card with what was read", async () => {
    expect(await read("cardReadout.cardDetail", { cardNo: nextCard })).toMatchObject({ punches: punches(31, 32, 33), finishTime: 10 * H + 25 * MIN });
    const [latest] = await read("cardReadout.readoutHistory", { cardNo: nextCard });
    expect(await read("cardReadout.getById", { id: latest.id })).toMatchObject({ cardNo: nextCard });
    expect((await read("cardReadout.cardList")).some((c: { cardNo: number }) => c.cardNo === nextCard)).toBe(true);
  });
});

describe("the club's control units", () => {
  it("are changed only with a yes, one set at a time", async () => {
    const name = `Set ${suffix}`;
    const { result: made } = await confirmed("controlSeries.createSeries", { name });
    expect((await confirmed("controlSeries.addControls", { seriesId: made.id, from: 201, to: 203 })).result).toEqual({ added: 3, skipped: 0 });
    const set = async () => (await read("controlSeries.list")).find((s: { name: string }) => s.name === name);
    const unit = (await set()).controls[1];
    await confirmed("controlSeries.updateControl", { id: unit.id, active: false, notes: "Lost" });
    const codes = (await read("controlSeries.allocation")).filter((a: { seriesId: string }) => a.seriesId === made.id).map((a: { code: number }) => a.code);
    expect(codes).toEqual([201, 203]);
    const { affected } = await confirmed("controlSeries.deleteSeries", { id: made.id });
    expect(affected).toContainEqual(expect.objectContaining({ id: made.id, counts: { total: 3, active: 2, srr: 0 } }));
    expect(await set()).toBeUndefined();
  });

  it("have their settings for the event written directly", async () => {
    await write("control.setAirPlusConfig", { enabled: true, awakeHours: 4 });
    expect(await read("control.getAirPlusConfig")).toEqual({ airPlusEnabled: true, awakeHours: 4 });
    await write("control.upsertConfig", { controlIds: [31, 32], radioType: "public_radio" });
    await write("control.recordProgramming", { stationSerial: 400_001, controlId: 31, lastProgrammedCode: 31, batteryVoltageMv: 3_100 });
    expect(await read("control.detail", { id: 31 })).toMatchObject({ config: { radioType: "public_radio" }, units: [{ stationSerial: 400_001 }] });
  });
});

describe("GPS routes", () => {
  it("are listed without their positions, read one by one and deleted", async () => {
    const { id } = await runner("Rut Route");
    const { id: uuid } = await ctx.db.runner.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: id } });
    const waypoints = [{ lat: 59.6, lng: 18, t: 0 }, { lat: 59.61, lng: 18.01, t: 5_000 }];
    await ctx.db.route.create({ data: { eventId: ctx.eventId, runnerId: uuid, waypoints } });
    const [route] = await read("tracks.listRoutes");
    expect(route).toMatchObject({ runnerId: id, runnerName: "Rut Route" });
    expect(route).not.toHaveProperty("waypoints");
    expect(await read("tracks.getRoutePreview", { routeId: route.id })).toMatchObject({ waypoints });
    expect(await read("tracks.routeByRunner", { runnerId: id })).toMatchObject({ id: route.id });
    const { affected } = await confirmed("tracks.deleteRoute", { routeId: route.id });
    expect(affected).toEqual({ id: route.id, runnerName: "Rut Route", courseName: "" });
    expect(await read("tracks.getClassRoutes", {})).toEqual([]);
  });
});

describe("who may", () => {
  it("reads no card and adds no punch on a connection without personal data", async () => {
    const closed = await connect("");
    const { value } = await tool("oxygen_read", { calls: ["cardReadout.cardList", "race.recentActivity", "tracks.listRoutes"].map((op) => ({ op })) }, closed);
    expect(value.results.map((r: { error: { code: string } }) => r.error.code)).toEqual(["PERSONAL_DATA", "PERSONAL_DATA", "PERSONAL_DATA"]);
    const { value: edit } = await tool("oxygen_write", { calls: [{ op: "cardReadout.addPunch", input: { cardNo: nextCard, controlCode: 31, time: 0 } }] }, closed);
    expect(edit.results[0].error.code).toBe("PERSONAL_DATA");
  });
});

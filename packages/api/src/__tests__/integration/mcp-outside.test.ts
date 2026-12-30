/**
 * Eventor, live results and radio punches over MCP (docs/system/mcp.md §4.3).
 * What answers outside the instance is mocked; the rest runs against the test database.
 */
import { randomBytes } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../eventor.js", async (importActual) => ({
  ...(await importActual<typeof import("../../eventor.js")>()),
  fetchEvents: vi.fn(),
  fetchEventClasses: vi.fn(),
  fetchEntries: vi.fn(),
  fetchResults: vi.fn(async () => []),
  fetchReferencedClubs: vi.fn(async () => []),
  fetchClubs: vi.fn(async () => []),
  fetchClubLogo: vi.fn(async () => null),
  uploadStartList: vi.fn(),
  uploadResults: vi.fn(),
  validateApiKey: vi.fn(async () => ({ id: 7, name: "Mock Org" })),
}));
vi.mock("../../liveresults.js", async (importActual) => ({
  ...(await importActual<typeof import("../../liveresults.js")>()),
  ensureCompetition: vi.fn(async () => 987_654),
  updateCompetitionMeta: vi.fn(),
}));

import { prisma, resolveEvent, setSetting } from "../../db.js";
import { fetchEntries, fetchEventClasses, fetchEvents, uploadStartList, type EventorEntry } from "../../eventor.js";
import { eventorKeyStore } from "../../eventorKeyStore.js";
import { ensureCompetition } from "../../liveresults.js";
import { registerMcp } from "../../mcp/http.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { disconnect } from "../helpers/test-db.js";

const suffix = randomBytes(4).toString("hex");
const EVENTOR_EVENT_ID = 99_410;
const CLASS_ID = 61_410;
const env = "test";

let client: Client;
/** The event that the first test imports; the others work in it. */
let nameId: string;
const servers: FastifyInstance[] = [];

async function connect(people: string): Promise<Client> {
  vi.stubEnv("AUTH_MODE", "off");
  vi.stubEnv("MCP_LOCAL_PEOPLE", people);
  const server = Fastify();
  registerMcp(server);
  servers.push(server);
  return connectMcp(server);
}

const danger = async (op: string, input?: unknown, confirm?: string, by = client) =>
  (await callTool(by, "oxygen_danger", { event: nameId, calls: [{ op, input }], ...(confirm ? { confirm } : {}) })).value;

/** A call that is answered without a code. */
async function atOnce(op: string, input?: unknown) {
  const value = await danger(op, input);
  expect(value.results?.[0], JSON.stringify(value)).toHaveProperty("result");
  return value.results[0].result;
}

async function confirmed(op: string, input?: unknown) {
  const shown = await danger(op, input);
  expect(shown, JSON.stringify(shown)).toMatchObject({ status: "preview" });
  const done = await danger(op, input, shown.confirm);
  expect(done, JSON.stringify(done)).toMatchObject({ applied: 1 });
  return { affected: shown.calls[0].affected, result: done.results[0].result };
}

async function read(op: string, input?: unknown) {
  const { value } = await callTool(client, "oxygen_read", { event: nameId, calls: [{ op, input }] });
  expect(value.results[0], op).not.toHaveProperty("error");
  return value.results[0].result;
}

async function write(op: string, input: unknown) {
  const { value } = await callTool(client, "oxygen_write", { event: nameId, calls: [{ op, input }] });
  expect(value, JSON.stringify(value)).toMatchObject({ applied: 1, failed: 0 });
}

const entry = (personId: number, personName: string): EventorEntry => ({
  personName, personId, birthYear: 1990, sex: "M", nationality: "SWE",
  organisationId: 0, organisationName: "", organisationShortName: "", organisationCountry: "SWE",
  classId: CLASS_ID, className: "H21", cardNo: 0, eventorEntryId: personId,
  entryDate: 20260801, entryTime: 432_000, fee: 0, paid: 0, taxable: 0, rankingScore: 0, noTiming: false,
});
const anna = entry(71_411, "Andersson, Anna");
const bo = entry(71_412, "Berg, Bo");
const cia = entry(71_413, "Carlsson, Cia");

beforeAll(async () => {
  await setSetting("eventor_api_key_test", "test-key");
  eventorKeyStore._resetForTests();
});

beforeEach(async () => {
  client = await connect("1");
  vi.mocked(fetchEventClasses).mockResolvedValue([
    { classId: CLASS_ID, name: "H21", shortName: "H21", sex: "M", lowAge: 0, highAge: 0, sequence: 1, classType: "", noTiming: false },
  ]);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

afterAll(async () => {
  const db = prisma();
  const events = await db.event.findMany({ where: { nameId }, select: { id: true } });
  await db.setting.deleteMany({ where: { OR: events.map(({ id }) => ({ key: { startsWith: `online_input_${id}_` } })) } });
  await db.mcpCall.deleteMany({ where: { OR: [{ eventNameId: nameId }, { op: "eventor.importEvent" }] } });
  await db.event.deleteMany({ where: { nameId } });
  await db.eventorEventMeta.deleteMany({ where: { eventorEventId: EVENTOR_EVENT_ID } });
  await setSetting("eventor_api_key_test", null);
  eventorKeyStore._resetForTests();
  await disconnect();
});

describe("Eventor", () => {
  it("finds an event, imports it once the user agrees, and never without", async () => {
    const found = {
      eventId: EVENTOR_EVENT_ID, name: `MCP import ${suffix}`, date: "2099-08-11", classification: "", classificationId: 4,
      organiserName: "OK Mock", organiserId: 7,
    };
    vi.mocked(fetchEvents).mockResolvedValue([found, { ...found, eventId: 1, name: "Another" }]);
    vi.mocked(fetchEntries).mockResolvedValue([anna, bo]);

    const search = { calls: [{ op: "eventor.searchEvents", input: { query: suffix, env } }] };
    const { value } = await callTool(client, "oxygen_danger", search);
    expect(value.results[0]).toMatchObject({ total: 1, result: [{ eventId: EVENTOR_EVENT_ID }] });
    expect((await callTool(client, "oxygen_read", search)).value.results[0].error).toBeDefined();

    const [{ eventId, name: eventName, date: eventDate, classificationId, organiserName, organiserId }] = value.results[0].result;
    const calls = [{ op: "eventor.importEvent", input: { eventId, eventName, eventDate, classificationId, organiserName, organiserId, env } }];
    const { value: shown } = await callTool(client, "oxygen_danger", { calls });
    expect(shown, JSON.stringify(shown)).toMatchObject({ status: "preview", calls: [{ risk: "external" }] });
    expect(await prisma().event.count({ where: { eventorEventId: BigInt(eventId) } })).toBe(0);
    const { value: done } = await callTool(client, "oxygen_danger", { calls, confirm: shown.confirm });
    expect(done.results[0].result).toMatchObject({ classCount: 1, runnerCount: 2 });
    nameId = done.results[0].result.nameId;

    expect(await read("eventor.syncStatus")).toMatchObject({ linked: true, eventorEventId: EVENTOR_EVENT_ID, env, runnerCount: 2 });
    expect(await read("registrationTrends.ownTimeline")).toMatchObject({ totalRunners: 2, datedCount: 2 });
  });

  it("says what a sync would do, shows it with the code, and withdraws only who was named", async () => {
    vi.mocked(fetchEntries).mockResolvedValue([anna, cia]);
    const plan = await atOnce("eventor.sync", { dryRun: true });
    expect(plan).toMatchObject({ dryRun: true, runners: { added: 1, wouldCancel: 1 }, samples: { wouldCancel: ["Berg, Bo"] } });
    expect(await read("eventor.syncStatus")).toMatchObject({ runnerCount: 2 });

    const { affected, result } = await confirmed("eventor.sync", { confirmCancelIds: plan.cancelIds });
    expect(affected).toEqual(plan);
    expect(result).toMatchObject({ dryRun: false, cancelIds: plan.cancelIds });
    expect(await read("eventor.syncStatus")).toMatchObject({ runnerCount: 3 });
  });

  it("leaves the club directory alone for a connection limited to the event", async () => {
    const [{ id }] = await prisma().event.findMany({ where: { nameId }, select: { id: true } });
    const club = 98_411;
    const guest = { ...entry(71_419, "Dahl, Dan"), organisationId: club, organisationName: "OK Guest", organisationShortName: "Guest" };
    vi.mocked(fetchEntries).mockResolvedValue([anna, cia, guest]);
    const event = await resolveEvent(nameId);
    const known = () => prisma().clubDirectory.count({ where: { eventorId: BigInt(club) } });
    const by = (events: Set<bigint> | null) => makeCaller(event, { via: "mcp", mcp: { grantId: "00000000-0000-4000-8000-000000000000", events } });
    try {
      expect(await by(new Set([id])).eventor.sync({ confirmCancelIds: [] })).toMatchObject({ clubs: { added: 0 }, runners: { added: 1 } });
      expect(await known()).toBe(0);
      await by(null).eventor.sync({ confirmCancelIds: [] });
      expect(await known()).toBe(1);
    } finally {
      await prisma().runner.deleteMany({ where: { eventId: id, eventorPersonId: 71_419n } });
      await prisma().clubDirectory.deleteMany({ where: { eventorId: BigInt(club) } });
    }
  });

  it("does not use a code for a sync that would now do something else", async () => {
    const shown = await danger("eventor.sync", { confirmCancelIds: [] });
    vi.mocked(fetchEntries).mockResolvedValue([anna]);
    const refused = await danger("eventor.sync", { confirmCancelIds: [] }, shown.confirm);
    expect(refused.error.code, JSON.stringify(refused)).toBe("CHANGED_SINCE_PREVIEW");
  });

  it("answers with no names where personal data is off", async () => {
    const value = await danger("eventor.sync", { dryRun: true }, undefined, await connect(""));
    expect(value.results[0].error.code).toBe("PERSONAL_DATA");
  });

  it("publishes the start list only after the yes, and says before how many it holds", async () => {
    expect(await atOnce("eventor.pushStartList", { dryRun: true })).toEqual({ runnerCount: 3, env, eventorEventId: EVENTOR_EVENT_ID });
    const shown = await danger("eventor.pushStartList");
    expect(shown.calls[0].affected).toEqual({ runnerCount: 3, env, eventorEventId: EVENTOR_EVENT_ID });
    expect(uploadStartList).not.toHaveBeenCalled();
    await danger("eventor.pushStartList", undefined, shown.confirm);
    expect(uploadStartList).toHaveBeenCalledOnce();
  });
});

describe("live results", () => {
  it("are set up as an ordinary edit and switched on with a yes that shows how", async () => {
    await write("liveresults.saveConfig", { intervalSeconds: 60, isPublic: false });
    const { affected } = await confirmed("liveresults.enable");
    expect(affected).toEqual({ tavid: null, isPublic: false, country: "SE", intervalSeconds: 60 });
    expect(ensureCompetition).toHaveBeenCalledOnce();
    expect(await read("liveresults.getStatus")).toMatchObject({ running: true, tavid: 987_654 });
    await confirmed("liveresults.disable");
    expect(await read("liveresults.getConfig")).toMatchObject({ enabled: false, tavid: 987_654 });
  });
});

describe("radio punches", () => {
  it("are fetched from the address the user agreed to, with a code that means finish", async () => {
    const endpointUrl = "http://roc.test/getpunches.asp";
    const ordinary = await callTool(client, "oxygen_write", { event: nameId, calls: [{ op: "onlineInput.saveConfig", input: { endpointUrl } }] });
    expect(ordinary.value.results[0].error).toBeDefined();
    await confirmed("onlineInput.saveConfig", { endpointUrl, unitId: "12345" });
    await write("onlineInput.addMapping", { rawCode: 100, target: 2 });

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("1;100;1001;2099-08-11 10:00:00", { status: 200 }));
    const { affected, result } = await confirmed("onlineInput.pollNow");
    expect(affected).toMatchObject({ unitId: "12345", endpointUrl, mapping: { 100: 2 } });
    expect(result).toMatchObject({ ok: true, stats: { fetched: 1, inserted: 1 } });
    const punch = await prisma().punch.findFirstOrThrow({ where: { cardNo: 1001, event: { nameId } } });
    expect(punch.controlCode).toBe(2);
    expect(await read("onlineInput.getStatus")).toMatchObject({ running: false, punchesImported: 1, lastError: null });
  });
});

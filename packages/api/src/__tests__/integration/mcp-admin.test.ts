/**
 * Events, rights and users over MCP (docs/system/mcp.md §4.3), against the
 * test database.
 */
import { randomBytes } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../db.js";
import { registerMcp } from "../../mcp/http.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { disconnect } from "../helpers/test-db.js";

const suffix = randomBytes(4).toString("hex");
const NAME_ID = `oxygen_test_admin_${suffix}`;
const OTHER = `oxygen_test_other_${suffix}`;
const GROUP = `Course setters ${suffix}`;
const EMAIL = `anna.${suffix}@example.com`;

let client: Client;
const servers: FastifyInstance[] = [];

async function connect(people: string): Promise<Client> {
  vi.stubEnv("AUTH_MODE", "off");
  vi.stubEnv("MCP_LOCAL_PEOPLE", people);
  const server = Fastify();
  registerMcp(server);
  servers.push(server);
  return connectMcp(server);
}

async function read(event: string | undefined, op: string, input?: unknown) {
  const { value } = await callTool(client, "oxygen_read", { ...(event ? { event } : {}), calls: [{ op, input }] });
  expect(value.results?.[0], JSON.stringify(value)).toHaveProperty("result");
  return value.results[0].result;
}

async function write(event: string | undefined, op: string, input: unknown) {
  const { value } = await callTool(client, "oxygen_write", { ...(event ? { event } : {}), calls: [{ op, input }] });
  expect(value, JSON.stringify(value)).toMatchObject({ applied: 1, failed: 0 });
  return value.results[0].result;
}

const danger = async (event: string | undefined, op: string, input?: unknown, confirm?: string) =>
  (await callTool(client, "oxygen_danger", { ...(event ? { event } : {}), calls: [{ op, input }], ...(confirm ? { confirm } : {}) })).value;

async function confirmed(event: string | undefined, op: string, input?: unknown) {
  const shown = await danger(event, op, input);
  expect(shown, JSON.stringify(shown)).toMatchObject({ status: "preview" });
  const done = await danger(event, op, input, shown.confirm);
  expect(done, JSON.stringify(done)).toMatchObject({ applied: 1 });
  return { affected: shown.calls[0].affected, result: done.results[0].result };
}

beforeEach(async () => {
  client = await connect("1");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

afterAll(async () => {
  const db = prisma();
  await db.mcpCall.deleteMany({
    where: { OR: [{ eventNameId: { in: [NAME_ID, OTHER] } }, { eventNameId: null, op: { startsWith: "event." } }, { op: { startsWith: "users." } }, { op: { contains: "ClubGroup" } }] },
  });
  await db.event.deleteMany({ where: { nameId: { in: [NAME_ID, OTHER] } } });
  await db.clubUserGroup.deleteMany({ where: { name: { contains: suffix } } });
  await db.user.deleteMany({ where: { email: EMAIL } });
  await disconnect();
});

describe("an event over MCP, from the first call to the last", () => {
  it("makes it and sets it up", async () => {
    const made = await write(undefined, "event.create", { name: `Admin ${suffix}`, date: "2099-05-01", nameId: NAME_ID });
    expect(made).toMatchObject({ nameId: NAME_ID });
    await write(undefined, "event.create", { name: `Other ${suffix}`, date: "2099-05-01", nameId: OTHER });

    const now = await read(NAME_ID, "event.getTimeSettings");
    // An earlier date opens the courses, so no change of it goes through unasked.
    const { value } = await callTool(client, "oxygen_write", { event: NAME_ID, calls: [{ op: "event.setTimeSettings", input: { zeroTime: now.zeroTime, timeZone: "Europe/Helsinki", date: "2020-01-01" } }] });
    expect(value).toMatchObject({ applied: 0, failed: 1 });
    expect(await read(NAME_ID, "event.getTimeSettings")).toMatchObject({ date: "2099-05-01" });
    const moved = await confirmed(NAME_ID, "event.setTimeSettings", { zeroTime: now.zeroTime, timeZone: "Europe/Helsinki", date: "2099-05-08" });
    expect(moved.affected).toMatchObject({ date: "2099-05-01" });
    expect(await read(NAME_ID, "event.getTimeSettings")).toMatchObject({ zeroTime: now.zeroTime, timeZone: "Europe/Helsinki", date: "2099-05-08" });

    await write(NAME_ID, "event.updateType", { kind: "training" });
    await write(NAME_ID, "event.setCardFee", { cardFee: 25 });
    const { affected } = await confirmed(NAME_ID, "event.setRegistrationConfig", { swishNumber: "1230000000" });
    expect(affected).toMatchObject({ swishNumber: "" });
    expect(await read(NAME_ID, "event.getRegistrationConfig")).toMatchObject({ swishNumber: "1230000000" });
    expect(await read(NAME_ID, "event.getCardFee")).toEqual({ cardFee: 25 });
  });

  it("lets a user in, puts them in a group and gives the group a role", async () => {
    const invited = (await confirmed(undefined, "users.invite", { email: EMAIL, displayName: "Anna Setter" })).result;
    await confirmed(undefined, "permission.createClubGroup", { name: GROUP });
    const groups = await read(undefined, "permission.clubGroups");
    const group = groups.find((g: { name: string }) => g.name === GROUP);
    await confirmed(undefined, "permission.addClubGroupMember", { groupId: group.id, userEmail: EMAIL });

    const roles = await read(undefined, "permission.groups");
    const setter = roles.find((r: { capabilities: string[] }) => r.capabilities.includes("courses.edit"));
    const { affected } = await confirmed(NAME_ID, "permission.grant", { groupId: setter.id, clubGroupId: group.id });
    expect(JSON.stringify(affected)).not.toContain(GROUP);
    const grants = await read(NAME_ID, "permission.listGrants");
    expect(JSON.stringify(grants)).toContain(GROUP);

    const grant = grants.find((g: object) => JSON.stringify(g).includes(GROUP));
    await confirmed(NAME_ID, "permission.revoke", { grantId: grant.id });
    expect(JSON.stringify(await read(NAME_ID, "permission.listGrants"))).not.toContain(GROUP);
    await confirmed(undefined, "users.update", { id: invited.id, active: false });
    const users = await danger(undefined, "users.list");
    expect(users.results[0].result.find((u: { email: string }) => u.email === EMAIL)).toMatchObject({ active: false });
  });

  it("tells nothing of users, and changes none, on a connection without personal data", async () => {
    client = await connect("0");
    for (const [op, input] of [["users.invite", { email: EMAIL }], ["permission.grant", { groupId: "00000000-0000-4000-8000-000000000000", userEmail: EMAIL }]] as const) {
      const value = await danger(NAME_ID, op, input);
      expect(JSON.stringify(value), op).toContain("PERSONAL_DATA");
      expect(value, op).not.toHaveProperty("confirm");
    }
  });

  it("does not hand out the course setter's view or the Sheets address", async () => {
    for (const op of ["permission.grantSelfCourseSetter", "event.setGoogleSheetsConfig", "lease.checkout"]) {
      expect(JSON.stringify(await danger(NAME_ID, op, {})), op).toContain("NOT_OFFERED");
    }
  });

  it("refuses the event's date while a venue's box holds the event, and takes it back once confirmed", async () => {
    const db = prisma();
    const { id: eventId } = await db.event.findUniqueOrThrow({ where: { nameId: NAME_ID } });
    await db.eventLease.create({ data: { eventId, holderNodeId: `box-${suffix}` } });
    const input = { zeroTime: 324_000, timeZone: "Europe/Stockholm" };
    expect(await danger(NAME_ID, "event.setTimeSettings", input)).not.toHaveProperty("confirm");

    const { affected, result } = await confirmed(NAME_ID, "lease.forceTakeover", { confirm: true });
    expect(JSON.stringify(affected)).toContain(`box-${suffix}`);
    expect(result).toMatchObject({ takenFrom: `box-${suffix}` });
    await confirmed(NAME_ID, "event.setTimeSettings", input);
  });

  it("deletes the event its input names, shows what it holds, and erases it", async () => {
    // Another event in the call than in the input is a mistake, whichever is meant.
    expect(await danger(OTHER, "event.delete", { nameId: NAME_ID })).toHaveProperty("error");

    const { affected } = await confirmed(undefined, "event.delete", { nameId: NAME_ID });
    expect(affected).toMatchObject({ nameId: NAME_ID, runners: 0, courses: 0, checkedOut: false });
    const row = await prisma().mcpCall.findFirst({ where: { op: "event.delete", outcome: "ok" }, orderBy: { id: "desc" } });
    expect(row?.eventNameId).toBe(NAME_ID);
    expect((await read(undefined, "event.list")).map((e: { nameId: string }) => e.nameId)).not.toContain(NAME_ID);

    const erased = await confirmed(undefined, "event.purgeDeleted");
    expect(erased.affected.map((e: { nameId: string }) => e.nameId)).toContain(NAME_ID);
    expect(await prisma().event.count({ where: { nameId: NAME_ID } })).toBe(0);
    expect(await prisma().event.count({ where: { nameId: OTHER } })).toBe(1);
  });
});

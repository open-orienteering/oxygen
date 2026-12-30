/** The page where a user answers for one risky step of a signed-in connection (docs/system/mcp.md §6.7). */
import { SYSTEM_GROUP_IDS } from "@oxygen/shared";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../db.js";
import { endConnection } from "../../mcp/oauth/grants.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { APP_URL, dropUsers, makeGrant, makeUser, startServer, stubSignedInEnv } from "../helpers/mcp-grant.js";
import { makeCaller } from "../helpers/caller.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

type User = Awaited<ReturnType<typeof makeUser>>;
let ctx: TestEventContext;
let server: FastifyInstance;
let [setter, other]: User[] = [];
let grant: Awaited<ReturnType<typeof makeGrant>>;
let client: Awaited<ReturnType<typeof connectMcp>>;

let next = 0;
const course = async () => (await makeCaller(ctx.event).course.create({ name: `Forest <${++next}>`, controlIds: [] })).id;
const isLive = async (id: number) => (await prisma().course.findFirst({ where: { eventId: ctx.eventId, seq: id, removed: false } })) !== null;
const ask = (id: number) => ({ what: "Delete the course that nobody runs in the test event", event: ctx.nameId, calls: [{ op: "course.delete", input: { id } }] });
const preview = async (id: number) => (await callTool(client, "oxygen_preview", ask(id))).value;
const run = async (id: number, confirm: string) => (await callTool(client, "oxygen_danger", { ...ask(id), confirm })).value;

const open = (user: User, address: string) => server.inject({ url: new URL(address).pathname, headers: { "x-test-identity": user.email } });
const answer = async (user: User, address: string, decision: string, change: Record<string, string> = {}) => {
  const page = await open(user, address);
  return server.inject({
    method: "POST",
    url: new URL(address).pathname,
    headers: { "content-type": "application/x-www-form-urlencoded", "x-test-identity": user.email, origin: APP_URL, cookie: String(page.headers["set-cookie"]).split(";")[0], ...change },
    payload: new URLSearchParams({ seal: /name="seal" value="([^"]+)"/.exec(page.body)?.[1] ?? "", decision }).toString(),
  });
};
const stored = (address: string) => prisma().mcpApproval.findUniqueOrThrow({ where: { callId: address.split("/").at(-1)! } });

beforeAll(async () => {
  stubSignedInEnv();
  ctx = await createTestEvent("mcp_approve");
  [setter, other] = [await makeUser("setter"), await makeUser("other", { isAdmin: true })];
  await prisma().eventPermission.create({ data: { eventId: ctx.eventId, userId: setter.id, groupId: SYSTEM_GROUP_IDS.eventAdmin } });
  // Both halves on one process, as in a trial on one machine.
  server = await startServer("full");
}, 60_000);
beforeEach(async () => {
  stubSignedInEnv();
  grant = await makeGrant(setter.id, { scopes: ["read", "write", "danger"] });
  client = await connectMcp(server, "2026-07-28", grant.headers);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await server.close();
  await dropUsers();
  await ctx.cleanup();
  await disconnect();
});

it("runs a step once its user approved it in Oxygen, and only once", async () => {
  const id = await course();
  const shown = await preview(id);
  expect(shown).toMatchObject({ status: "preview", approve: expect.stringMatching(new RegExp(`^${APP_URL}/api/connect/approve/[0-9a-f-]{36}$`)), next: expect.stringContaining("Do not open the page yourself") });
  expect((await run(id, shown.confirm)).error).toMatchObject({ code: "NOT_APPROVED", message: expect.stringContaining(shown.approve) });

  const page = await open(setter, shown.approve);
  expect(page.statusCode).toBe(200);
  for (const text of ["claude.ai asks for your approval", "In the event", "Forest &#60;", "Delete the course that nobody runs in the test event", "This takes something away"]) expect(page.body, text).toContain(text);
  expect(page.headers).toMatchObject({ "x-frame-options": "DENY", "cache-control": "no-store" });

  expect((await answer(setter, shown.approve, "approve")).body).toContain("tell it to go on");
  expect(await stored(shown.approve)).toMatchObject({ decision: "approved", shown: null });
  expect(await isLive(id)).toBe(true);
  expect((await run(id, shown.confirm)).applied).toBe(1);
  expect(await isLive(id)).toBe(false);
  expect((await run(id, shown.confirm)).error.code).toBe("CONFIRM_USED");
});

it("never runs what its user said no to, and keeps to the first answer", async () => {
  const id = await course();
  const { approve, confirm } = await preview(id);
  expect((await answer(setter, approve, "deny")).body).toContain("Nothing will be done");
  expect((await run(id, confirm)).error.code).toBe("DENIED");
  await answer(setter, approve, "approve");
  expect((await run(id, confirm)).error.code).toBe("DENIED");
  expect((await open(setter, approve)).body).toContain("You have answered this already");
});

it("is asked of the connection's own user and nobody else, not even an admin", async () => {
  const { approve } = await preview(await course());
  expect((await open(other, approve)).statusCode).toBe(404);
  expect((await answer(other, approve, "approve")).statusCode).toBe(404);
  expect((await server.inject({ url: new URL(approve).pathname })).statusCode).toBe(403);
  expect((await open(setter, `${APP_URL}/api/connect/approve/${crypto.randomUUID()}`)).statusCode).toBe(404);
  expect(await stored(approve)).toMatchObject({ decision: null });
});

it.each([["from another site", { origin: "https://evil.example" }], ["without the page's cookie", { cookie: "" }]])("takes no answer %s", async (_how, change) => {
  const { approve } = await preview(await course());
  expect((await answer(setter, approve, "approve", change)).statusCode).toBe(400);
  expect(await stored(approve)).toMatchObject({ decision: null });
});

it("holds for a quarter of an hour, and is not kept when nobody answers", async () => {
  const id = await course();
  const { approve, confirm, expiresAt } = await preview(id);
  expect(Math.round((Date.parse(expiresAt) - Date.now()) / 60_000)).toBe(15);
  const callId = approve.split("/").at(-1);
  await answer(setter, approve, "approve");
  await prisma().mcpCall.update({ where: { id: callId }, data: { expiresAt: new Date(Date.now() - 1) } });
  expect((await run(id, confirm)).error.code).toBe("CONFIRM_EXPIRED");

  const late = await preview(id);
  await prisma().mcpCall.update({ where: { id: late.approve.split("/").at(-1) }, data: { expiresAt: new Date(Date.now() - 1) } });
  expect((await open(setter, late.approve)).statusCode).toBe(410);
  await prisma().mcpCall.update({ where: { id: late.approve.split("/").at(-1) }, data: { expiresAt: new Date(Date.now() - 86_400_001) } });
  await preview(id);
  await expect(stored(late.approve)).rejects.toThrow();
});

it("asks about nothing the user could not read in full", async () => {
  const classMapping = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`A course with a name ${i}`, [i]]));
  const calls = [{ op: "course.importCourses", input: { xmlContent: "<CourseData/>", classMapping } }];
  const { value } = await callTool(client, "oxygen_preview", { event: ctx.nameId, calls });
  expect(value.error.code).toBe("INPUT_TOO_LARGE");
});

describe("a yes", () => {
  it("is for what the page showed", async () => {
    const id = await course();
    const { approve, confirm } = await preview(id);
    await answer(setter, approve, "approve");
    expect((await run(await course(), confirm)).error.code).toBe("CONFIRM_MISMATCH");
    await makeCaller(ctx.event).class.create({ name: `Late ${id}`, courseId: id });
    expect((await run(id, confirm)).error.code).toBe("CHANGED_SINCE_PREVIEW");
  });
  it("is worth nothing to a connection that has ended", async () => {
    const id = await course();
    const { approve, confirm } = await preview(id);
    await answer(setter, approve, "approve");
    await endConnection(prisma(), grant.id, "test");
    await expect(run(id, confirm)).rejects.toThrow();
    expect(await isLive(id)).toBe(true);
  });
});

it("leaves an ordinary edit that needs a yes to the client's own prompt", async () => {
  await prisma().event.update({ where: { id: ctx.eventId }, data: { date: new Date(new Date().toISOString().slice(0, 10)) } });
  const calls = [{ op: "control.create", input: { codes: "91", xpos: 1, ypos: 1 } }];
  const { value: shown } = await callTool(client, "oxygen_preview", { event: ctx.nameId, calls });
  expect(shown).toMatchObject({ status: "preview", confirm: expect.any(String) });
  expect(shown).not.toHaveProperty("approve");
  expect((await callTool(client, "oxygen_danger", { event: ctx.nameId, calls, confirm: shown.confirm })).value.applied).toBe(1);
});

/** The approval page and Connected apps (docs/system/mcp.md §9.4, §9.5), up to a connection that works. */
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetClientDocuments } from "../../connect/client-document.js";
import { SYSTEM_GROUP_IDS } from "@oxygen/shared";
import { prisma } from "../../db.js";
import { saveConnectionSettings } from "../../mcp/oauth/settings.js";
import { appRouter } from "../../routers/index.js";
import { createCallerFactory, type Context } from "../../trpc.js";
import { APP_URL, CHALLENGE, CLIENT_ID, dropUsers, makeGrant, makeUser, MCP_URL, redeem, REDIRECT_URI, startServer, stubSignedInEnv } from "../helpers/mcp-grant.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

type User = Awaited<ReturnType<typeof makeUser>>;
const DOCUMENT = { client_id: CLIENT_ID, client_name: "Claude <b>Code", redirect_uris: ["http://localhost/callback", "https://claude.ai/api/mcp/auth_callback"] };
const ASK = { response_type: "code", client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, code_challenge: CHALLENGE, code_challenge_method: "S256", resource: MCP_URL, state: "s1", scope: "read write render offline_access" };

let server: FastifyInstance;
let [member, admin]: User[] = [];
let mine: TestEventContext;
let other: TestEventContext;

const consentUrl = (change: Record<string, string> = {}) => `/api/connect/consent?${new URLSearchParams(Object.entries({ ...ASK, ...change }).filter(([, value]) => value !== ""))}`;
const open = (user: User, change?: Record<string, string>, headers = {}) => server.inject({ url: consentUrl(change), headers: { "x-test-identity": user.email, ...headers } });
type Page = Awaited<ReturnType<typeof open>>;
const hiddenOf = (page: Page) => [...page.body.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map(([, name, value]) => [name, value.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))] as [string, string]);
const answer = (user: User, page: Page, fields: [string, string][], { change = {}, headers = {} }: { change?: Record<string, string>; headers?: Record<string, string> } = {}) => {
  const hidden = hiddenOf(page).map(([name, value]): [string, string] => [name, change[name] ?? value]);
  return server.inject({
    method: "POST",
    url: "/api/connect/consent",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-test-identity": user.email, origin: APP_URL, cookie: String(page.headers["set-cookie"]).split(";")[0], ...headers },
    payload: new URLSearchParams([...hidden, ...fields]).toString(),
  });
};
const APPROVE: [string, string][] = [["events", "all"], ["scope", "write"], ["decision", "approve"]];
const ticked = (page: Page) => [...page.body.matchAll(/name="scope" value="(\w+)" checked/g)].map(([, scope]) => scope);
const grantsOf = (user: User) => prisma().mcpGrant.findMany({ where: { userId: user.id }, include: { events: true }, orderBy: { approvedAt: "asc" } });

beforeAll(async () => {
  stubSignedInEnv();
  [member, admin] = [await makeUser("member"), await makeUser("admin", { isAdmin: true })];
  [mine, other] = [await createTestEvent("mcp_consent_a"), await createTestEvent("mcp_consent_b")];
  await prisma().event.updateMany({ where: { id: other.eventId }, data: { date: new Date("2099-06-01T00:00:00Z") } });
  await prisma().eventPermission.create({ data: { eventId: mine.eventId, userId: member.id, groupId: SYSTEM_GROUP_IDS.eventAdmin } });
  server = await startServer("full");
}, 60_000);
beforeEach(() => {
  stubSignedInEnv();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(DOCUMENT))));
});
afterEach(async () => {
  await saveConnectionSettings({ paused: false, whoMayConnect: "members" });
  await prisma().mcpGrant.deleteMany({ where: { userId: { in: [member.id, admin.id] } } });
  forgetClientDocuments();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await server.close();
  await dropUsers();
  await mine.cleanup();
  await other.cleanup();
  await disconnect();
});

describe("the approval page", () => {
  it("says who asks, for whom and where the answer goes, and cannot be framed", async () => {
    const page = await open(member);
    expect(page.statusCode).toBe(200);
    for (const text of ["Let claude.ai into Oxygen?", "Claude &#60;b&#62;Code", "a program on this computer", member.email, MCP_URL, "Personal data"]) expect(page.body).toContain(text);
    expect(page.body).not.toContain("Administration of Oxygen");
    expect(page.headers).toMatchObject({ "x-frame-options": "DENY", "cache-control": "no-store", "content-security-policy": expect.stringContaining("default-src 'none'") });
    expect(ticked(page)).toEqual(["read", "write", "render"]);
    expect((await open(admin)).body).toContain("Administration of Oxygen");
    expect((await open(member, { redirect_uri: "https://claude.ai/api/mcp/auth_callback" })).body).toContain("The approval goes to claude.ai.");
    expect((await open(member, {}, { "accept-language": "sv" })).body).toContain("Släppa in claude.ai i Oxygen?");
  });

  it("gives a code that becomes a connection", async () => {
    const res = await answer(member, await open(member), APPROVE);
    expect(res.statusCode).toBe(303);
    const back = new URL(String(res.headers.location));
    expect(back.origin + back.pathname).toBe(REDIRECT_URI);
    expect([back.searchParams.get("state"), back.searchParams.get("iss")]).toEqual(["s1", "https://mcp.example.org"]);
    expect(await grantsOf(member)).toMatchObject([{ scopes: ["read", "write"], allEvents: true, activatedAt: null, resource: MCP_URL }]);
    const tokens = await redeem(server, back.searchParams.get("code")!);
    expect(tokens.json()).toMatchObject({ scope: "read write" });
    expect((await prisma().mcpCall.findMany({ where: { userId: member.id, tool: "auth" }, orderBy: { at: "asc" } })).map(({ op }) => op)).toEqual(["approved", "connected"]);

    // The next time it starts from this choice.
    expect(ticked(await open(member))).toEqual(["read", "write"]);
  });

  it("tells the client when the user says no, and keeps nothing", async () => {
    const res = await answer(member, await open(member), [["decision", "deny"]]);
    const back = new URL(String(res.headers.location));
    expect(Object.fromEntries(back.searchParams)).toEqual({ error: "access_denied", iss: "https://mcp.example.org", state: "s1" });
    expect(await grantsOf(member)).toEqual([]);
  });

  it("gives no more than the user has, whatever the form says", async () => {
    const page = await open(member);
    const fields = (events: string[]): [string, string][] => [["scope", "admin"], ["scope", "danger"], ["scope", "all"], ["events", "some"], ...events.map((id): [string, string] => ["event", id]), ["decision", "approve"]];
    // Without a word on events it is not all of them.
    expect((await answer(member, page, [["decision", "approve"]])).statusCode).toBe(422);
    const none = await answer(member, await open(member), fields([String(other.eventId)]));
    expect([none.statusCode, none.body.includes("Tick at least one event")]).toEqual([422, true]);
    expect((await answer(member, none as Page, fields([String(other.eventId), String(mine.eventId)]))).statusCode).toBe(303);
    expect(await grantsOf(member)).toMatchObject([{ scopes: ["read", "danger"], allEvents: false, events: [{ eventId: mine.eventId }] }]);
  });

  it.each([
    ["from another site", { headers: { origin: "https://evil.example" } }],
    ["without its cookie", { headers: { cookie: "" } }],
    ["with another challenge", { change: { code_challenge: "x".repeat(43) } }],
    ["with another redirect", { change: { redirect_uri: "http://localhost:1/callback" } }],
  ])("takes no form %s", async (_how, how) => {
    const res = await answer(member, await open(member), APPROVE, how);
    expect([res.statusCode, res.headers.location]).toEqual([400, undefined]);
    expect(await grantsOf(member)).toEqual([]);
  });

  it("takes no form that was shown to somebody else", async () => {
    expect((await answer(admin, await open(member), APPROVE)).statusCode).toBe(400);
  });

  it.each([
    ["a client nobody trusts", { client_id: "https://evil.example/client" }],
    ["a redirect the client has not named", { redirect_uri: "https://evil.example/cb" }],
    ["no redirect", { redirect_uri: "" }],
  ])("sends nobody anywhere for %s", async (_what, change) => {
    const res = await open(member, change);
    expect([res.statusCode, res.headers.location]).toEqual([400, undefined]);
  });

  it.each([
    [{ code_challenge: "" }, "invalid_request"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ resource: "https://evil.example/api/mcp" }, "invalid_target"],
  ])("tells the client what is wrong with %j", async (change, error) => {
    const res = await open(member, change);
    expect([res.statusCode, new URL(String(res.headers.location)).searchParams.get("error")]).toEqual([303, error]);
  });

  it("is for those who may connect, while connections are open", async () => {
    expect((await server.inject({ url: consentUrl() })).statusCode).toBe(403);
    await saveConnectionSettings({ whoMayConnect: "admins" });
    const page = await open(admin);
    expect([(await open(member)).statusCode, page.statusCode]).toEqual([403, 200]);
    await saveConnectionSettings({ paused: true });
    expect([(await open(admin)).statusCode, (await answer(admin, page, APPROVE)).statusCode]).toEqual([503, 503]);
  });
});

describe("connected apps", () => {
  const ctx = (user: User, extra: Partial<Context> = {}): Context => ({ event: null, user, identityEmail: user.email, authEnabled: true, authMode: "proxy", kioskKey: null, ...extra });
  const as = (user: User, extra?: Partial<Context>) => createCallerFactory(appRouter)(ctx(user, extra)).connectedApps;

  it("lists a user's own, and everybody's for an admin", async () => {
    const [live, old] = [await makeGrant(member.id, { events: [mine.eventId] }), await makeGrant(member.id, { approvedAt: new Date(Date.now() - 31 * 86_400_000) })];
    expect(await as(member).list({ everybody: true })).toMatchObject([{ id: live.id, host: "claude.ai", onComputer: true, mine: true, events: [{ id: String(mine.eventId) }] }]);
    expect(await as(admin).list({ everybody: false })).toEqual([]);
    const all = await as(admin).list({ everybody: true });
    expect(all.map(({ id }) => id)).toContain(live.id);
    expect(all.map(({ id }) => id)).not.toContain(old.id);
  });

  it("changes and ends one's own, with effect on the next call", async () => {
    const { id, headers } = await makeGrant(member.id);
    await as(member).update({ id, scopes: ["people", "admin"], events: [String(mine.eventId)] });
    expect(await grantsOf(member)).toMatchObject([{ scopes: ["read", "people"], allEvents: false, events: [{ eventId: mine.eventId }] }]);
    await expect(as(member).update({ id, scopes: [], events: [] })).rejects.toThrow("at least one event");
    await as(member).revoke({ id });
    const res = await server.inject({ method: "POST", url: "/api/mcp", headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream" }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    expect(res.statusCode).toBe(401);
    expect((await as(member).calls({ id })).map(({ op }) => op)).toEqual(["revoked", "changed"]);
    await expect(as(member).update({ id, scopes: [], events: null })).rejects.toThrow("no such connection");
  });

  it("lets nobody at another's but an admin, who may see and end it", async () => {
    const { id } = await makeGrant(admin.id);
    for (const attempt of [as(member).revoke({ id }), as(member).calls({ id }), as(member).update({ id, scopes: [], events: null })]) await expect(attempt).rejects.toThrow("no such connection");
    const theirs = await makeGrant(member.id);
    await expect(as(admin).update({ id: theirs.id, scopes: ["people"], events: null })).rejects.toThrow("Only its own user");
    await as(admin).revoke({ id: theirs.id });
    expect((await grantsOf(member))[0]).toMatchObject({ revokedBy: admin.id });
  });

  it("is closed to a connection, and its switches to all but admins", async () => {
    const { id } = await makeGrant(admin.id);
    await expect(as(admin, { via: "mcp" }).update({ id, scopes: ["people"], events: null })).rejects.toThrow("cannot change connections");
    await expect(as(admin, { via: "mcp" }).saveSettings({ paused: false })).rejects.toThrow("cannot change connections");
    await expect(as(member).saveSettings({ whoMayConnect: "members" })).rejects.toThrow("Admin access");
    await as(admin).saveSettings({ paused: true, whoMayConnect: "admins" });
    expect(await as(member).state()).toEqual({ on: true, address: MCP_URL, paused: true, whoMayConnect: "admins", days: 30 });
  });
});

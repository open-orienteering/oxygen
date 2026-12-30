/** A signed-in connection against a database (docs/system/mcp.md §9): who gets in, and how far. */
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SYSTEM_GROUP_IDS } from "@oxygen/shared";
import { prisma } from "../../db.js";
import { endConnection } from "../../mcp/oauth/grants.js";
import { saveConnectionSettings } from "../../mcp/oauth/settings.js";
import { mintSecret } from "../../mcp/oauth/tokens.js";
import { appRegistry } from "../../mcp/app.js";
import { makeCaller } from "../helpers/caller.js";
import { callTool, connectMcp } from "../helpers/mcp-client.js";
import { CLIENT_ID, dropUsers, type GrantOptions, makeGrant, makeUser, MCP_URL, startServer, stubSignedInEnv } from "../helpers/mcp-grant.js";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";

/** Far enough that its courses are not released. */
const LATER = new Date("2099-06-01T00:00:00Z");
const LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const ACCEPT = { "content-type": "application/json", accept: "application/json, text/event-stream" };

let a: TestEventContext;
let b: TestEventContext;
let member: { id: string; email: string };
let admin: { id: string; email: string };
let server: FastifyInstance;

const post = (headers: Record<string, string> = {}, payload: unknown = LIST) => server.inject({ method: "POST", url: "/api/mcp", headers: { ...ACCEPT, ...headers }, payload: payload as object });
const connect = async (userId: string, options: GrantOptions = {}) => {
  const grant = await makeGrant(userId, options);
  return { ...grant, client: await connectMcp(server, "2026-07-28", grant.headers) };
};
const read = async (client: Awaited<ReturnType<typeof connectMcp>>, event: string | undefined, op: string, input?: unknown) =>
  (await callTool(client, "oxygen_read", { event, calls: [{ op, input }] })).value.results[0];
const control = (code: number) => ({ op: "control.create", input: { codes: String(code), xpos: code, ypos: code } });

beforeAll(async () => {
  stubSignedInEnv();
  [a, b] = [await createTestEvent("mcp_conn_a"), await createTestEvent("mcp_conn_b")];
  await prisma().event.updateMany({ where: { id: { in: [a.eventId, b.eventId] } }, data: { date: LATER } });
  member = await makeUser("member");
  admin = await makeUser("admin", { isAdmin: true });
  await prisma().eventPermission.createMany({ data: [a, b].map(({ eventId }) => ({ eventId, userId: member.id, groupId: SYSTEM_GROUP_IDS.eventAdmin })) });
  server = await startServer();
}, 60_000);
beforeEach(() => stubSignedInEnv());
afterEach(async () => {
  vi.unstubAllEnvs();
  await saveConnectionSettings({ paused: false, whoMayConnect: "members" });
});
afterAll(async () => {
  await server.close();
  await dropUsers();
  await a.cleanup();
  await b.cleanup();
  await disconnect();
});

describe("without a good token", () => {
  it("answers 401 and says where to sign in", async () => {
    const res = await post();
    expect(res.statusCode).toBe(401);
    const challenge = String(res.headers["www-authenticate"]);
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('resource_metadata="https://mcp.example.org/.well-known/oauth-protected-resource/api/mcp"');
    expect(challenge).toContain('scope="read write render"');
    for (const url of ["/.well-known/oauth-protected-resource/api/mcp", "/.well-known/oauth-protected-resource"]) {
      expect((await server.inject(url)).json()).toMatchObject({ resource: MCP_URL, authorization_servers: ["https://mcp.example.org"] });
    }
  });

  it("is not moved by an identity header, whose account is not even made", async () => {
    expect((await post({ "x-test-identity": admin.email })).statusCode).toBe(401);
    expect((await post({ "x-test-identity": "nobody@forged.example" })).statusCode).toBe(401);
    expect(await prisma().user.count({ where: { email: "nobody@forged.example" } })).toBe(0);
  });

  it.each([
    ["for another address", { resource: "https://other.example.org/api/mcp" }],
    ["that has expired", { tokenExpiresAt: new Date(Date.now() - 1000) }],
    ["whose approval is a month old", { approvedAt: new Date(Date.now() - 31 * 86_400_000) }],
  ])("refuses a token %s", async (_what, options) => {
    expect((await post((await makeGrant(member.id, options)).headers)).statusCode).toBe(401);
  });

  it("refuses a token nobody minted, a refresh token and one of an ended connection", async () => {
    const { id, headers } = await makeGrant(member.id);
    expect((await post(headers)).statusCode).toBe(200);
    for (const token of [mintSecret("access"), mintSecret("refresh"), "x", `${headers.authorization.slice(7)}x`]) expect((await post({ authorization: `Bearer ${token}` })).statusCode).toBe(401);
    expect(await endConnection(prisma(), id, "test")).toBe(true);
    expect((await post(headers)).statusCode).toBe(401);
    expect(await endConnection(prisma(), id, "again")).toBe(false);
  });

  it("refuses the token of a deactivated user, and does not wake them up again", async () => {
    const user = await makeUser("gone");
    const { headers } = await makeGrant(user.id);
    await prisma().user.update({ where: { id: user.id }, data: { active: false } });
    expect((await post(headers)).statusCode).toBe(401);
    expect(await prisma().user.findUnique({ where: { id: user.id } })).toMatchObject({ active: false });
  });

  it("stops everybody while paused, with a 503 that sends nobody off to sign in", async () => {
    const { headers } = await makeGrant(member.id);
    await saveConnectionSettings({ paused: true });
    const res = await post(headers);
    expect([res.statusCode, res.headers["retry-after"], res.headers["www-authenticate"]]).toEqual([503, "60", undefined]);
  });

  it("stops members once only admins may connect", async () => {
    const [of, ofAdmin] = [await makeGrant(member.id), await makeGrant(admin.id)];
    await saveConnectionSettings({ whoMayConnect: "admins" });
    expect((await post(of.headers)).statusCode).toBe(401);
    expect((await post(ofAdmin.headers)).statusCode).toBe(200);
  });
});

describe("the door", () => {
  const withOwnServer = async (env: Record<string, string>, run: (own: FastifyInstance) => Promise<void>) => {
    stubSignedInEnv(env);
    const own = await startServer();
    await run(own).finally(() => own.close());
  };

  it("lets in only the addresses it was told to, by the last one the platform wrote", () =>
    withOwnServer({ MCP_ALLOWED_CIDRS: "" }, async (own) => {
      const from = (forwarded: string) => own.inject({ method: "POST", url: "/api/mcp", headers: { ...ACCEPT, "x-forwarded-for": forwarded }, payload: LIST });
      expect((await from("160.79.104.10")).statusCode).toBe(401);
      expect((await from("160.79.104.10, 203.0.113.7")).statusCode).toBe(403);
      expect((await own.inject("/.well-known/oauth-protected-resource")).statusCode).toBe(403);
      expect((await own.inject("/health")).statusCode).toBe(200);
    }));

  it("counts calls that show no token, and not those that do", () =>
    withOwnServer({}, async (own) => {
      const { headers } = await makeGrant(member.id);
      const call = (extra = {}) => own.inject({ method: "POST", url: "/api/mcp", headers: { ...ACCEPT, ...extra }, payload: LIST });
      for (let i = 0; i < 30; i++) expect((await call()).statusCode).toBe(401);
      const res = await call();
      expect(res.statusCode).toBe(429);
      expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
      expect((await call(headers)).statusCode).toBe(200);
      for (let i = 1; i < 120; i++) await call(headers);
      expect((await call(headers)).statusCode).toBe(429);
    }));
});

describe("a connection", () => {
  it("is its owner, whatever a header says, and leaves its name in the log", async () => {
    const { id, headers } = await makeGrant(member.id);
    const client = await connectMcp(server, "2026-07-28", { ...headers, "x-test-identity": admin.email });
    const { value } = await callTool(client, "oxygen_events");
    expect(value.connection).toMatchObject({ may: ["read", "write", "render"], personalData: false, events: "all of the user's", approvedUntil: expect.any(String) });
    expect(value.events.map((event: { nameId: string }) => event.nameId).sort()).toEqual([a.nameId, b.nameId].sort());
    expect(await prisma().mcpCall.findFirst({ where: { grantId: id } })).toMatchObject({ userId: member.id, tool: "oxygen_events" });
    await vi.waitFor(async () => expect((await prisma().mcpGrant.findUnique({ where: { id } }))!.lastUsedAt).not.toBeNull());
  });

  it("may do what was ticked, and says which box would allow the rest", async () => {
    const { client } = await connect(member.id, { scopes: ["read"] });
    const { value } = await callTool(client, "oxygen_write", { event: a.nameId, calls: [control(31)] });
    expect(value.results[0].error).toMatchObject({ code: "SCOPE", message: expect.stringMatching(/"Ordinary edits".*Connected apps/) });
    expect((await callTool(client, "oxygen_render", { event: a.nameId, sheet: 1 })).value.error).toMatchObject({ code: "SCOPE" });
    expect((await read(client, a.nameId, "runner.list")).error).toMatchObject({ code: "PERSONAL_DATA", message: expect.stringContaining('"Personal data"') });
    expect((await callTool(client, "oxygen_file", { event: a.nameId, upload: { purpose: "graphic", names: ["x.svg"] } })).value.error.code).toBe("SCOPE");
  });

  it("gets no admin's rights unless they were ticked, and none that its user lost", async () => {
    const plain = await connect(admin.id);
    expect((await read(plain.client, undefined, "event.list")).error.code).toBe("PERSONAL_DATA");
    const listed = (await callTool(plain.client, "oxygen_events")).value.events.map((event: { nameId: string }) => event.nameId);
    expect(listed).not.toContain(a.nameId);
    expect((await read(plain.client, a.nameId, "event.dashboard")).error.code).toBe("FORBIDDEN");

    const { client } = await connect(admin.id, { scopes: ["read", "admin", "people", "danger", "write"] });
    expect((await callTool(client, "oxygen_events")).value.events.map((event: { nameId: string }) => event.nameId)).toContain(a.nameId);
    // The embargo holds for an admin, here as in the app.
    expect((await read(client, a.nameId, "course.list")).error.code).toBe("FORBIDDEN");

    const former = await connect(member.id, { scopes: ["read", "admin", "people"] });
    expect((await callTool(former.client, "oxygen_events")).value.connection.may).toEqual(["read"]);
  });

  it("knows no other event than the ones it was given", async () => {
    const { client, id } = await connect(member.id, { events: [a.eventId], scopes: ["read", "write", "render", "danger", "people"] });
    expect((await callTool(client, "oxygen_events")).value.events.map((event: { nameId: string }) => event.nameId)).toEqual([a.nameId]);
    const other = await read(client, b.nameId, "control.list");
    const missing = await read(client, "no_such_event", "control.list");
    expect(other.error).toEqual({ ...missing.error, message: missing.error.message.replace("no_such_event", b.nameId) });
    for (const [tool, args] of [
      ["oxygen_write", { calls: [control(31)] }],
      ["oxygen_danger", { calls: [{ op: "event.delete", input: { nameId: b.nameId } }] }],
      ["oxygen_file", { upload: { purpose: "graphic", names: ["x.svg"] } }],
      ["oxygen_render", { sheet: 1 }],
    ] as const) {
      expect((await callTool(client, tool, { event: b.nameId, ...args })).value.error.code, tool).toBe("UNKNOWN_EVENT");
    }
    const { value } = await callTool(client, "oxygen_write", { calls: [{ op: "event.create", input: { name: "Another", date: "2099-01-01" } }] });
    expect(value.results[0].error.code).toBe("EVENT_LIMIT");
    // Deleting the event must not open the rest.
    await prisma().mcpGrantEvent.deleteMany({ where: { grantId: id } });
    expect((await callTool(client, "oxygen_events")).value.events).toEqual([]);
  });

  it("changes nothing that other events share when it is limited to some", async () => {
    const { client } = await connect(member.id, { events: [a.eventId], scopes: ["read", "write"] });
    const upload = (scope: string) => ({ op: "graphics.upload", input: { scope, name: "x.svg", fileDataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><path d="M0 0h9v9z"/></svg>').toString("base64") } });
    const { value } = await callTool(client, "oxygen_write", { event: a.nameId, calls: [upload("club")] });
    expect(value.results[0].error).toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("what all events share") });
    expect((await callTool(client, "oxygen_write", { event: a.nameId, calls: [upload("event")] })).value.applied).toBe(1);
  });

  it("is refused by every other procedure of an event that writes what is shared", async () => {
    const series = await prisma().clubMap.create({ data: { name: `Shared ${a.nameId}` } });
    const hash = createHash("sha256").update(a.nameId).digest("hex");
    await prisma().mapSource.create({ data: { fileHash: hash, kind: "ocad", bytes: new Uint8Array([1]), sizeBytes: 1, fileName: "x.ocd" } });
    await prisma().mapDocument.create({
      data: { hash, bytes: new Uint8Array([1]), sizeBytes: 1, formatVersion: 1, importerVersion: "t", libraryVersion: "t", sourceHash: hash, header: {}, report: {} },
    });
    const version = await prisma().clubMapVersion.create({ data: { clubMapId: series.id, seq: 1, sourceHash: hash, documentHash: hash } });
    await prisma().mapFile.create({ data: { eventId: a.eventId, fileName: "x.ocd", sourceHash: hash, documentHash: hash, clubMapVersionId: version.id, fromClubLibrary: true } });
    const image = { mime: "image/png", data: new Uint8Array([1]), sizeBytes: 1, widthPx: 1, heightPx: 1 };
    const [own, club] = [await prisma().graphic.create({ data: { ...image, eventId: a.eventId, name: "own" } }), await prisma().graphic.create({ data: { ...image, name: "club" } })];
    const limited = makeCaller(a.event, { via: "mcp", mcp: { grantId: "00000000-0000-4000-8000-000000000000", events: new Set([a.eventId]) } });
    try {
      for (const [name, run] of Object.entries({
        saveToClub: () => limited.graphics.saveToClub({ id: Number(own.id) }),
        deleteClubImage: () => limited.graphics.delete({ id: Number(club.id) }),
        saveAsTemplate: () => limited.layout.saveAsTemplate({ map: 1, name: "x" }),
        setContourInterval: () => limited.course.setContourInterval({ intervalM: 5 }),
        syncClubs: () => limited.eventor.syncClubs({} as never),
        syncRunnerDb: () => limited.eventor.syncRunnerDb({} as never),
      })) {
        await expect(run(), name).rejects.toThrow(/what all events share/);
      }
      // Its own image is its own.
      await limited.graphics.delete({ id: Number(own.id) });
    } finally {
      await prisma().graphic.deleteMany({ where: { id: { in: [own.id, club.id] } } });
      await prisma().mapFile.deleteMany({ where: { eventId: a.eventId } });
      await prisma().clubMap.delete({ where: { id: series.id } });
      await prisma().mapDocument.delete({ where: { hash } });
      await prisma().mapSource.delete({ where: { fileHash: hash } });
    }
  });

  it("stops in the middle of a batch when it is ended there", async () => {
    const { client, id } = await connect(member.id);
    const op = appRegistry().operations.get("control.create")!;
    const { parser } = op;
    let checks = 0;
    // The third look at an input is the first edit's own, right before it runs.
    const spy = vi.spyOn(parser!, "safeParse").mockImplementation(function (this: typeof parser, input) {
      if (++checks === 4) void endConnection(prisma(), id, "test");
      return parser!.parse(input) && ({ success: true, data: input } as never);
    });
    const { value } = await callTool(client, "oxygen_write", { event: a.nameId, calls: [control(41), control(42), { op: "course.create", input: { name: "Never", controlIds: [] } }] });
    spy.mockRestore();
    expect(value.failed).toBe(1);
    expect(JSON.stringify(value.results)).toContain("CONNECTION_ENDED");
    expect(await prisma().course.count({ where: { eventId: a.eventId, name: "Never" } })).toBe(0);
  });

  it("shares neither files nor codes with another connection of the same user", async () => {
    const all: GrantOptions = { scopes: ["read", "write", "danger"] };
    const [one, two] = [await connect(member.id, all), await connect(member.id, all)];
    const { value } = await callTool(one.client, "oxygen_file", { event: a.nameId, upload: { purpose: "graphic", names: ["dot.svg"] } });
    const { file, put } = value.uploads[0];
    expect(put).toMatch(/^https:\/\/mcp\.example\.org\/api\/mcp\/files\/up\//);
    const send = () => server.inject({ method: "PUT", url: new URL(put).pathname, payload: '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>' });
    expect((await send()).statusCode).toBe(201);
    const upload = { event: a.nameId, calls: [{ op: "graphics.upload", input: { name: "dot.svg", fileDataBase64: { $file: file } } }] };
    expect((await callTool(two.client, "oxygen_write", upload)).value.results[0].error.code).toBe("BAD_FILE");

    const made = await callTool(one.client, "oxygen_write", { event: a.nameId, calls: [control(51)] });
    const danger = { event: a.nameId, calls: [{ op: "control.delete", input: { id: made.value.results[0].result.id } }] };
    const { confirm } = (await callTool(one.client, "oxygen_preview", danger)).value;
    await prisma().mcpApproval.updateMany({ where: { call: { grantId: one.id } }, data: { decision: "approved" } });
    expect((await callTool(two.client, "oxygen_danger", { ...danger, confirm })).value.error.code).toBe("CONFIRM_MISMATCH");
    expect((await callTool(one.client, "oxygen_danger", { ...danger, confirm })).value.applied).toBe(1);
  });

  it("takes no file at an address once it has ended", async () => {
    const { client, id } = await connect(member.id);
    const { value } = await callTool(client, "oxygen_file", { event: a.nameId, upload: { purpose: "graphic", names: ["dot.svg"] } });
    await endConnection(prisma(), id, "test");
    expect((await server.inject({ method: "PUT", url: new URL(value.uploads[0].put).pathname, payload: "<svg/>" })).statusCode).toBe(404);
  });

  it("opens no more than so many places in an hour, and gives no address of a picture", async () => {
    const { client } = await connect(member.id);
    const names = Array.from({ length: 31 }, (_, i) => `${i}.svg`);
    const open = () => callTool(client, "oxygen_file", { event: a.nameId, upload: { purpose: "graphic", names } });
    expect((await open()).isError).toBe(false);
    expect((await open()).value.error).toMatchObject({ code: "FILE_LIMIT", message: expect.stringContaining("an hour") });
    expect((await callTool(client, "oxygen_file", { event: a.nameId, link: { file: "render.png", sheet: 1 } })).value.error.code).toBe("NOT_OFFERED");
  });

  it("comes from a client with a name of its own", async () => {
    const { id } = await makeGrant(member.id);
    expect(await prisma().mcpGrant.findUnique({ where: { id } })).toMatchObject({ clientId: CLIENT_ID, allEvents: true });
  });
});

it("answers no described read with the name of an event a limited connection was not given", async () => {
  const marker = `Hidden ${b.nameId}`;
  await prisma().event.update({ where: { id: b.eventId }, data: { name: marker } });
  await prisma().course.create({ data: { eventId: b.eventId, seq: 1, name: marker } });
  await prisma().class.create({ data: { eventId: b.eventId, seq: 1, name: marker } });
  const { client } = await connect(admin.id, { events: [a.eventId], scopes: ["read", "danger", "admin", "people", "write"] });
  const reads = [...appRegistry().operations.values()].filter((op) => op.type === "query" && op.meta.risk === "read" && !op.path.startsWith("eventor."));
  const seen: string[] = [];
  let answered = 0;
  for (let i = 0; i < reads.length; i += 20) {
    const calls = reads.slice(i, i + 20).map((op) => ({ op: op.path, input: { nameId: b.nameId, eventId: Number(b.eventId), id: 1, courseId: 1, seq: 1, query: "Hidden", search: "Hidden", limit: 50 } }));
    const bare = calls.map(({ op }) => ({ op }));
    const known = calls.map(({ op, input }) => {
      const fields = Object.keys((appRegistry().operations.get(op)!.input?.properties ?? {}) as object);
      return { op, input: Object.fromEntries(Object.entries(input).filter(([field]) => fields.includes(field))) };
    });
    for (const batch of [bare, known]) {
      const { value } = await callTool(client, "oxygen_read", { event: a.nameId, calls: batch });
      for (const result of value.results) {
        if (!result.error) answered++;
        if (JSON.stringify(result.result ?? null).includes(marker)) seen.push(result.op);
      }
    }
  }
  expect(seen).toEqual([]);
  expect(answered).toBeGreaterThan(60);
}, 60_000);

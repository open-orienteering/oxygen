/** The token endpoint against a database (docs/system/mcp.md §9.2): the life of a connection's secrets. */
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../db.js";
import { rotateRefresh, sweepTokens } from "../../mcp/oauth/exchange.js";
import { saveConnectionSettings } from "../../mcp/oauth/settings.js";
import { hashOf } from "../../mcp/oauth/tokens.js";
import { APP_URL, CLIENT_ID, dropUsers, makeCode, makeGrant, makeUser, redeem, refresh, revoke, startServer, stubSignedInEnv } from "../helpers/mcp-grant.js";
import { disconnect } from "../helpers/test-db.js";

let server: FastifyInstance;
let user: { id: string };

const worksWith = async (token: string) =>
  (await server.inject({ method: "POST", url: "/api/mcp", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).statusCode === 200;
const connected = async () => {
  const { id, code } = await makeCode(user.id);
  return { id, ...(await redeem(server, code)).json<{ access_token: string; refresh_token: string }>() };
};
const grantOf = (id: string) => prisma().mcpGrant.findUniqueOrThrow({ where: { id } });
const minutes = (n: number) => new Date(Date.now() + n * 60_000);

beforeAll(async () => {
  stubSignedInEnv();
  user = await makeUser("signer");
}, 60_000);
beforeEach(async () => {
  stubSignedInEnv();
  // A server each: failed requests are counted.
  server = await startServer();
});
afterEach(async () => {
  await server.close();
  await saveConnectionSettings({ paused: false, whoMayConnect: "members" });
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await dropUsers();
  await disconnect();
});

it("says where to approve, and that a client may name itself by a document", async () => {
  const res = await server.inject("/.well-known/oauth-authorization-server");
  expect(res.headers).not.toHaveProperty("access-control-allow-origin");
  expect(res.json()).toMatchObject({
    issuer: "https://mcp.example.org",
    authorization_endpoint: `${APP_URL}/api/connect/consent`,
    token_endpoint: "https://mcp.example.org/api/mcp/oauth/token",
    client_id_metadata_document_supported: true,
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
  });
  expect(res.json()).not.toHaveProperty("registration_endpoint");
});

describe("a code", () => {
  it("becomes a pair of tokens that work, once", async () => {
    const { id, code } = await makeCode(user.id);
    const res = await redeem(server, code);
    expect([res.statusCode, res.headers["cache-control"]]).toEqual([200, "no-store"]);
    const pair = res.json();
    expect(pair).toEqual({ access_token: expect.stringMatching(/^oxa_/), token_type: "Bearer", expires_in: 3600, refresh_token: expect.stringMatching(/^oxr_/), scope: "read write" });
    expect(await worksWith(pair.access_token)).toBe(true);
    expect(await prisma().mcpCall.findFirst({ where: { grantId: id, tool: "auth" } })).toMatchObject({ op: "connected", userId: user.id, remoteAddr: "127.0.0.1" });

    // Somebody else has it too, then: both lose.
    expect((await redeem(server, code)).json()).toMatchObject({ error: "invalid_grant" });
    expect(await worksWith(pair.access_token)).toBe(false);
    expect(await grantOf(id)).toMatchObject({ revokeReason: "code_reuse" });
    expect(await prisma().mcpCall.findFirst({ where: { grantId: id, op: "reuse" } })).toMatchObject({ outcome: "refused", errorCode: "CODE_REUSE" });
  });

  it.each([
    ["another verifier", { code_verifier: "x".repeat(43) }, "invalid_grant"],
    ["another client", { client_id: "https://claude.ai/other" }, "invalid_grant"],
    ["another redirect", { redirect_uri: "http://localhost:51235/callback" }, "invalid_grant"],
    ["another address", { resource: "https://evil.example/api/mcp" }, "invalid_target"],
    ["no verifier", { code_verifier: "" }, "invalid_request"],
    ["a password", { grant_type: "password" }, "unsupported_grant_type"],
  ])("is worth nothing with %s, and still good for its own client", async (_what, change, error) => {
    const { code } = await makeCode(user.id);
    const res = await redeem(server, code, change);
    expect([res.statusCode, res.json().error]).toEqual([400, error]);
    expect((await redeem(server, code)).statusCode).toBe(200);
  });

  it("is worth nothing after a minute, or when its user may not connect any more", async () => {
    expect((await redeem(server, (await makeCode(user.id, { expiresAt: new Date(Date.now() - 1) })).code)).json().error).toBe("invalid_grant");
    const { code } = await makeCode(user.id);
    await saveConnectionSettings({ whoMayConnect: "admins" });
    expect((await redeem(server, code)).json().error).toBe("invalid_grant");
  });

  it("is redeemed by one of two that come at once", async () => {
    const { id, code } = await makeCode(user.id);
    const answers = await Promise.all([redeem(server, code), redeem(server, code)]);
    expect(answers.filter((res) => res.statusCode === 200).length).toBeLessThanOrEqual(1);
    expect(await prisma().mcpToken.count({ where: { grantId: id, kind: "refresh" } })).toBe(1);
  });
});

describe("a refresh token", () => {
  it("is still good after a time when its user might not connect", async () => {
    const { refresh_token } = await connected();
    await saveConnectionSettings({ whoMayConnect: "admins" });
    expect((await refresh(server, refresh_token)).statusCode).toBe(400);
    await saveConnectionSettings({ whoMayConnect: "members" });
    expect((await refresh(server, refresh_token)).statusCode).toBe(200);
  });
  it("is not exchanged without end", async () => {
    let pair = await connected();
    const { id } = pair;
    for (let i = 1; i < 10; i++) pair = { id, ...(await refresh(server, pair.refresh_token)).json() };
    const last = await refresh(server, pair.refresh_token);
    expect([last.statusCode, last.headers["retry-after"]]).toEqual([429, "60"]);
    // It is still good, a minute later.
    await prisma().mcpToken.updateMany({ where: { grantId: id }, data: { createdAt: minutes(-2) } });
    expect((await refresh(server, pair.refresh_token)).statusCode).toBe(200);
  });

  it("is replaced at every use", async () => {
    const first = await connected();
    const second = (await refresh(server, first.refresh_token)).json();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(await worksWith(second.access_token)).toBe(true);
    expect((await refresh(server, second.refresh_token)).statusCode).toBe(200);
  });

  it("gives a client whose answer was lost another pair, and drops the one it does not use", async () => {
    const first = await connected();
    const [lost, got] = await Promise.all([refresh(server, first.refresh_token), refresh(server, first.refresh_token)]).then((all) => all.map((res) => res.json()));
    expect((await refresh(server, got.refresh_token)).statusCode).toBe(200);
    // Who comes with the other one is not the client.
    expect((await refresh(server, lost.refresh_token)).json().error).toBe("invalid_grant");
    expect(await grantOf(first.id)).toMatchObject({ revokeReason: "token_reuse" });
  });

  it("ends the connection when it comes again later", async () => {
    const { id, access_token, refresh_token } = await connected();
    expect((await refresh(server, refresh_token)).statusCode).toBe(200);
    expect(await rotateRefresh(prisma(), { token: refresh_token, clientId: CLIENT_ID }, minutes(1))).toEqual({ error: "invalid_grant", ended: { grantId: id, reason: "token_reuse" } });
    expect(await worksWith(access_token)).toBe(false);
  });

  it("is worth nothing to another client, for another address, or once the approval is over", async () => {
    const { refresh_token, id } = await connected();
    expect((await refresh(server, refresh_token, { client_id: "https://claude.ai/other" })).json().error).toBe("invalid_grant");
    expect((await refresh(server, refresh_token, { resource: "https://evil.example/api/mcp" })).json().error).toBe("invalid_target");
    await prisma().mcpGrant.update({ where: { id }, data: { approvedAt: minutes(-31 * 24 * 60) } });
    expect((await refresh(server, refresh_token)).json().error).toBe("invalid_grant");
  });

  it("is not an access token, nor the other way round", async () => {
    const { access_token, refresh_token } = await connected();
    expect(await worksWith(refresh_token)).toBe(false);
    expect((await refresh(server, access_token)).json().error).toBe("invalid_grant");
  });
});

it("ends the connection at a client's word, by either token, and answers the same for one it does not know", async () => {
  for (const kind of ["access_token", "refresh_token"] as const) {
    const pair = await connected();
    expect((await revoke(server, pair[kind], { client_id: "https://claude.ai/other" })).statusCode).toBe(200);
    expect(await worksWith(pair.access_token)).toBe(true);
    expect((await revoke(server, pair[kind])).statusCode).toBe(200);
    expect(await worksWith(pair.access_token)).toBe(false);
    expect(await grantOf(pair.id)).toMatchObject({ revokeReason: "client" });
  }
  expect((await revoke(server, "oxa_unknown")).statusCode).toBe(200);

  // One that was used already, from an old log, ends nothing.
  const pair = await connected();
  const live = (await refresh(server, pair.refresh_token)).json();
  expect((await revoke(server, pair.refresh_token)).statusCode).toBe(200);
  expect(await worksWith(live.access_token)).toBe(true);
});

it("takes a form and nothing else, of some size, and not without end", async () => {
  const post = (payload: string, type: string) => server.inject({ method: "POST", url: "/api/mcp/oauth/token", headers: { "content-type": type }, payload });
  expect((await post('{"grant_type":"refresh_token"}', "application/json")).json().error).toBe("invalid_request");
  expect((await post("code=1&code=2", "application/x-www-form-urlencoded")).json().error).toBe("invalid_request");
  expect((await post("a".repeat(17_000), "application/x-www-form-urlencoded")).statusCode).toBe(413);
  const statuses = [];
  for (let i = 0; i < 31; i++) statuses.push((await refresh(server, "x")).statusCode);
  expect(statuses.at(-1)).toBe(429);
  const { code } = await makeCode(user.id);
  expect((await redeem(server, code)).statusCode).toBe(200);
});

it("gives out nothing while paused", async () => {
  const { refresh_token } = await connected();
  await saveConnectionSettings({ paused: true });
  expect((await refresh(server, refresh_token)).statusCode).toBe(503);
  await saveConnectionSettings({ paused: false });
  expect((await refresh(server, refresh_token)).statusCode).toBe(200);
});

it("keeps no token or code anywhere, and clears away the old", async () => {
  const { id, code } = await makeCode(user.id);
  const pair = (await redeem(server, code)).json();
  await refresh(server, pair.refresh_token);
  const [grants, tokens, codes, calls] = await Promise.all([prisma().mcpGrant.findMany({ where: { id } }), prisma().mcpToken.findMany({ where: { grantId: id } }), prisma().mcpAuthCode.findMany({ where: { grantId: id } }), prisma().mcpCall.findMany({ where: { grantId: id } })]);
  const kept = JSON.stringify([grants, tokens, codes, calls], (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value));
  expect(kept).toContain(hashOf(pair.access_token));
  for (const secret of [code, pair.access_token, pair.refresh_token]) expect(kept).not.toContain(secret);

  const old = await makeGrant(user.id, { tokenExpiresAt: minutes(-25 * 60) });
  const never = await makeCode(user.id, { approvedAt: minutes(-25 * 60) });
  await sweepTokens(prisma());
  expect(await prisma().mcpToken.count({ where: { grantId: old.id } })).toBe(0);
  expect(await prisma().mcpGrant.count({ where: { id: { in: [old.id, never.id] } } })).toBe(1);
});

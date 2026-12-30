/** Users and connections for the tests of the signed-in half of MCP (docs/system/mcp.md §9). */
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { vi } from "vitest";
import { prisma } from "../../db.js";
import type { McpScope } from "../../mcp/context.js";
import { hashOf, mintSecret } from "../../mcp/oauth/tokens.js";
import { buildServer, type ServerProfile } from "../../server.js";

export const MCP_URL = "https://mcp.example.org/api/mcp";
export const APP_URL = "https://oxygen.example.org";
export const CLIENT_ID = "https://claude.ai/oauth/claude-code-client-metadata";
const HOUR = 3_600_000;

/** As the two services of an instance behind a login proxy are started. */
export function stubSignedInEnv(env: Record<string, string> = {}): void {
  const all = { AUTH_MODE: "proxy", AUTH_HEADER: "x-test-identity", MCP_PUBLIC_URL: MCP_URL, MCP_APP_URL: APP_URL, MCP_ALLOWED_CIDRS: "any", MCP_ENABLED: "", MCP_WRITES: "", MCP_REAPPROVE_DAYS: "", ...env };
  for (const [name, value] of Object.entries(all)) vi.stubEnv(name, value);
}

export async function startServer(profile: ServerProfile = "mcp-only"): Promise<FastifyInstance> {
  const { server } = await buildServer(profile, { logger: false });
  await server.ready();
  return server;
}

const DOMAIN = `@mcp-grant-${randomBytes(4).toString("hex")}.example`;

export const makeUser = (name: string, data: { isAdmin?: boolean } = {}) => prisma().user.create({ data: { email: `${name}${DOMAIN}`, displayName: name, ...data } });

/** Takes the users of this file away, and with them their connections. */
export async function dropUsers(): Promise<void> {
  const users = await prisma().user.findMany({ where: { email: { endsWith: DOMAIN } }, select: { id: true } });
  const ids = users.map(({ id }) => id);
  await prisma().mcpCall.deleteMany({ where: { userId: { in: ids } } });
  await prisma().user.deleteMany({ where: { id: { in: ids } } });
}

export interface GrantOptions {
  scopes?: McpScope[];
  /** Only these; all of them when left out. */
  events?: bigint[];
  resource?: string;
  approvedAt?: Date;
  tokenExpiresAt?: Date;
}

/** An approved and activated connection, with its access token. */
export async function makeGrant(userId: string, { scopes = ["read", "write", "render"], events, resource = MCP_URL, approvedAt = new Date(), tokenExpiresAt = new Date(Date.now() + HOUR) }: GrantOptions = {}) {
  const token = mintSecret("access");
  const { id } = await prisma().mcpGrant.create({
    data: {
      userId,
      clientId: CLIENT_ID,
      clientName: "Claude Code",
      redirectUri: "http://localhost/callback",
      resource,
      scopes,
      allEvents: events === undefined,
      events: { create: (events ?? []).map((eventId) => ({ eventId })) },
      approvedAt,
      activatedAt: approvedAt,
      tokens: { create: { kind: "access", tokenHash: hashOf(token), expiresAt: tokenExpiresAt } },
    },
  });
  return { id, token, headers: { authorization: `Bearer ${token}` } };
}

export const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
export const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
export const REDIRECT_URI = "http://localhost:51234/callback";

/** What the approval page leaves behind: a connection nobody has used, and its code. */
export async function makeCode(userId: string, { expiresAt = new Date(Date.now() + 60_000), approvedAt = new Date() } = {}) {
  const code = mintSecret("code");
  const { id } = await prisma().mcpGrant.create({
    data: {
      userId,
      clientId: CLIENT_ID,
      clientName: "Claude Code",
      redirectUri: REDIRECT_URI,
      resource: MCP_URL,
      scopes: ["read", "write"],
      allEvents: true,
      approvedAt,
      codes: { create: { codeHash: hashOf(code), codeChallenge: CHALLENGE, expiresAt } },
    },
  });
  return { id, code };
}

const form = (server: FastifyInstance, url: string, fields: Record<string, string>) =>
  server.inject({ method: "POST", url, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams(fields).toString() });

export const redeem = (server: FastifyInstance, code: string, change: Record<string, string> = {}) =>
  form(server, "/api/mcp/oauth/token", { grant_type: "authorization_code", client_id: CLIENT_ID, code, code_verifier: VERIFIER, redirect_uri: REDIRECT_URI, resource: MCP_URL, ...change });
export const refresh = (server: FastifyInstance, token: string, change: Record<string, string> = {}) =>
  form(server, "/api/mcp/oauth/token", { grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: token, resource: MCP_URL, ...change });
export const revoke = (server: FastifyInstance, token: string, change: Record<string, string> = {}) => form(server, "/api/mcp/oauth/revoke", { token, client_id: CLIENT_ID, ...change });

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

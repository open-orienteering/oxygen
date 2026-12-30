/**
 * Connections (docs/system/mcp.md §9): who a token belongs to and what it may
 * do. Read from the database on every call, so that ending a connection,
 * narrowing it or deactivating its user takes effect at once.
 */
import type { PrismaClient } from "../../db.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { AuthUser } from "../../auth.js";
import { writesOn } from "../config.js";
import type { McpScope } from "../context.js";
import { approvalDays, connectionSettings } from "./settings.js";
import { hashOf, isSecret } from "./tokens.js";

/** In the order the approval page shows them. */
export const SCOPES = ["read", "write", "render", "people", "danger", "admin"] as const satisfies readonly McpScope[];
export const isScope = (text: string): text is McpScope => (SCOPES as readonly string[]).includes(text);

export interface Connection {
  grantId: string;
  user: AuthUser;
  clientId: string;
  clientName: string;
  resource: string;
  /** What its owner ticked, less what they may not, or not now. */
  scopes: ReadonlySet<McpScope>;
  /** Null for all of them. */
  events: ReadonlySet<bigint> | null;
  approvedUntil: Date;
  lastUsedAt: Date | null;
  /** Of the access token it was found by. */
  tokenExpiresAt: Date | null;
}

const DAY_MS = 86_400_000;

/** Counted from the setting as it is now, so lowering that ends older connections. */
export const approvedUntil = (approvedAt: Date) => new Date(approvedAt.getTime() + approvalDays() * DAY_MS);

interface Row {
  id: string;
  user_id: string;
  email: string;
  display_name: string;
  is_admin: boolean;
  client_id: string;
  client_name: string;
  resource: string;
  scopes: string[];
  all_events: boolean;
  events: string[];
  approved_at: Date;
  last_used_at: Date | null;
  token_expires_at: Date | null;
}

/** One statement: the pool of the MCP-only service is small, and the row is one state. */
async function load(db: Pick<PrismaClient, "$queryRaw">, from: Prisma.Sql, now: Date): Promise<Connection | null> {
  const oldest = new Date(now.getTime() - approvalDays() * DAY_MS);
  const [row] = await db.$queryRaw<Row[]>`
    SELECT g.id, g.user_id, u.email, u.display_name, u.is_admin, g.client_id, g.client_name, g.resource,
           g.scopes, g.all_events, g.approved_at, g.last_used_at,
           ARRAY(SELECT e.event_id::text FROM oxygen.mcp_grant_events e WHERE e.grant_id = g.id) AS events,
           ${from}
      AND g.activated_at IS NOT NULL AND g.revoked_at IS NULL AND g.approved_at > ${oldest} AND u.active`;
  if (!row) return null;
  const { paused, whoMayConnect } = await connectionSettings();
  if (paused || (whoMayConnect === "admins" && !row.is_admin)) return null;
  const scopes = new Set(row.scopes.filter(isScope));
  if (!row.is_admin) scopes.delete("admin");
  if (!writesOn()) for (const scope of ["write", "danger", "admin"] as const) scopes.delete(scope);
  return {
    grantId: row.id,
    user: { id: row.user_id, email: row.email, displayName: row.display_name, isAdmin: row.is_admin, active: true },
    clientId: row.client_id,
    clientName: row.client_name,
    resource: row.resource,
    scopes,
    events: row.all_events ? null : new Set(row.events.map(BigInt)),
    approvedUntil: approvedUntil(row.approved_at),
    lastUsedAt: row.last_used_at,
    tokenExpiresAt: row.token_expires_at,
  };
}

/** The connection an access token belongs to, or null when it is good for nothing. */
export async function connectionOfToken(db: PrismaClient, token: string, now = new Date()): Promise<Connection | null> {
  if (!isSecret("access", token)) return null;
  return load(
    db,
    Prisma.sql`t.expires_at AS token_expires_at
      FROM oxygen.mcp_tokens t JOIN oxygen.mcp_grants g ON g.id = t.grant_id JOIN oxygen.users u ON u.id = g.user_id
     WHERE t.token_hash = ${hashOf(token)} AND t.kind = 'access' AND t.revoked_at IS NULL AND t.expires_at > ${now}`,
    now,
  );
}

/** A connection as it is now, or null when it has ended. */
export async function connectionById(db: Pick<PrismaClient, "$queryRaw">, grantId: string, now = new Date()): Promise<Connection | null> {
  return load(
    db,
    Prisma.sql`NULL::timestamptz AS token_expires_at
      FROM oxygen.mcp_grants g JOIN oxygen.users u ON u.id = g.user_id
     WHERE g.id = ${grantId}::uuid`,
    now,
  );
}

const TOUCH_MS = 5 * 60_000;

/** "Last used" under Connected apps, to a few minutes. Not awaited: no call waits for it. */
export function touch(db: PrismaClient, { grantId, lastUsedAt }: Connection, now = new Date()): void {
  if (lastUsedAt && now.getTime() - lastUsedAt.getTime() < TOUCH_MS) return;
  void db.mcpGrant.updateMany({ where: { id: grantId }, data: { lastUsedAt: now } }).catch((err: unknown) => console.error("[MCP CONNECTION]", err));
}

/** Ends a connection for good; false when it had ended before. Its tokens and files are worth nothing from here on. */
export async function endConnection(db: Pick<PrismaClient, "mcpGrant">, grantId: string, reason: string, by: string | null = null, now = new Date()): Promise<boolean> {
  const { count } = await db.mcpGrant.updateMany({ where: { id: grantId, revokedAt: null }, data: { revokedAt: now, revokedBy: by, revokeReason: reason } });
  return count > 0;
}

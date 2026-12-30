/**
 * What the token endpoint does (docs/system/mcp.md §9.2): a code or a refresh
 * token for a pair of new ones. Each runs under a lock on its connection, so
 * two requests with the same secret come one after the other.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "../../db.js";
import { Prisma } from "../../generated/prisma/client.js";
import { connectionById, endConnection, type Connection } from "./grants.js";
import { connectionSettings } from "./settings.js";
import { hashOf, isSecret, mintSecret } from "./tokens.js";

export const ACCESS_MS = 60 * 60_000;
/** Of a refresh token nobody uses; the end of the approval comes first when it is nearer. */
export const REFRESH_MS = 30 * 86_400_000;
/** A client whose answer got lost asks again with the token it has. */
const RETRY_MS = 30_000;

export interface TokenPair {
  access: string;
  refresh: string;
}

export type Exchange =
  | { pair: TokenPair; connection: Connection }
  /** `ended`: this request ended the connection, for this reason. */
  | { error: "invalid_grant" | "invalid_target" | "slow_down"; ended?: { grantId: string; reason: string } };

const DEAD: Exchange = { error: "invalid_grant" };
/** Far more than a client needs that keeps the tokens it gets. */
const PAIRS_A_MINUTE = 10;
type Tx = Prisma.TransactionClient;

/** S256 of a verifier, against the challenge the browser brought. */
export function provesChallenge(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const made = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const given = Buffer.from(challenge);
  return made.length === given.length && timingSafeEqual(made, given);
}

/** The first writer goes on, the second waits and then sees what the first did. False once the connection has ended. */
async function lock(tx: Tx, grantId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<unknown[]>`SELECT 1 FROM oxygen.mcp_grants WHERE id = ${grantId}::uuid AND revoked_at IS NULL FOR UPDATE`;
  return rows.length > 0;
}

async function issue(tx: Tx, grantId: string, parentId: string | null, now: Date): Promise<TokenPair> {
  const pair = { access: mintSecret("access"), refresh: mintSecret("refresh") };
  const row = (kind: keyof TokenPair, ms: number) => ({ grantId, kind, parentId, tokenHash: hashOf(pair[kind]), expiresAt: new Date(now.getTime() + ms) });
  await tx.mcpToken.createMany({ data: [row("access", ACCESS_MS), row("refresh", REFRESH_MS)] });
  return pair;
}

export interface CodeAsk {
  code: string;
  verifier: string;
  clientId: string;
  redirectUri: string;
  /** Left out by some clients; the token is good for the connection's address all the same. */
  resource?: string;
}

export async function exchangeCode(db: PrismaClient, ask: CodeAsk, now = new Date()): Promise<Exchange> {
  if (!isSecret("code", ask.code)) return DEAD;
  const codeHash = hashOf(ask.code);
  const found = await db.mcpAuthCode.findUnique({ where: { codeHash }, include: { grant: true } });
  if (!found || found.grant.clientId !== ask.clientId || found.grant.redirectUri !== ask.redirectUri || !provesChallenge(ask.verifier, found.codeChallenge)) return DEAD;
  const { grantId, grant } = found;
  if (ask.resource !== undefined && ask.resource !== grant.resource) return { error: "invalid_target" };

  return inOneGo(db, async (tx) => {
    if (!(await lock(tx, grantId))) return DEAD;
    const { usedAt, expiresAt } = await tx.mcpAuthCode.findUniqueOrThrow({ where: { codeHash } });
    // Whoever brings a code again may have stolen it, or the first one had.
    if (usedAt) return end(tx, grantId, "code_reuse", now);
    if (expiresAt <= now) return DEAD;
    await tx.mcpAuthCode.update({ where: { codeHash }, data: { usedAt: now } });
    await tx.mcpGrant.update({ where: { id: grantId }, data: { activatedAt: now } });
    return paired(tx, grantId, null, now);
  });
}

export type RefreshVerdict = "rotate" | "retry" | "reuse" | "dead";

/** What a refresh token that was found is still good for. */
export function refreshVerdict({ usedAt, revokedAt, expiresAt }: { usedAt: Date | null; revokedAt: Date | null; expiresAt: Date }, now: Date): RefreshVerdict {
  // Its twin was used first, so two hold a token of this connection.
  if (revokedAt) return "reuse";
  if (usedAt) return now.getTime() - usedAt.getTime() <= RETRY_MS ? "retry" : "reuse";
  return expiresAt > now ? "rotate" : "dead";
}

export async function rotateRefresh(db: PrismaClient, ask: { token: string; clientId: string; resource?: string }, now = new Date()): Promise<Exchange> {
  if (!isSecret("refresh", ask.token)) return DEAD;
  const found = await db.mcpToken.findUnique({ where: { tokenHash: hashOf(ask.token) }, include: { grant: true } });
  if (!found || found.kind !== "refresh" || found.grant.clientId !== ask.clientId) return DEAD;
  if (ask.resource !== undefined && ask.resource !== found.grant.resource) return { error: "invalid_target" };
  const { id, grantId, parentId } = found;

  return inOneGo(db, async (tx) => {
    if (!(await lock(tx, grantId))) return DEAD;
    const verdict = refreshVerdict(await tx.mcpToken.findUniqueOrThrow({ where: { id } }), now);
    if (verdict === "dead") return DEAD;
    if (verdict === "reuse") return end(tx, grantId, "token_reuse", now);
    const lately = await tx.mcpToken.count({ where: { grantId, kind: "refresh", createdAt: { gt: new Date(now.getTime() - 60_000) } } });
    if (lately >= PAIRS_A_MINUTE) return { error: "slow_down" };
    if (verdict === "rotate") {
      await tx.mcpToken.update({ where: { id }, data: { usedAt: now } });
      // A retry gave out twins. The one that is used first is the client's.
      if (parentId) await tx.mcpToken.updateMany({ where: { parentId, kind: "refresh", usedAt: null, id: { not: id } }, data: { revokedAt: now } });
    }
    return paired(tx, grantId, id, now);
  });
}

async function end(tx: Tx, grantId: string, reason: string, now: Date): Promise<Exchange> {
  await endConnection(tx, grantId, reason, null, now);
  return { error: "invalid_grant", ended: { grantId, reason } };
}

class NotNow extends Error {}

/**
 * All in one transaction: were a secret marked as used and the answer then lost
 * to an error, or refused because connections are paused, the client would come
 * again with it and end its own connection. The settings are read before, so
 * that this needs no second connection to the database.
 */
async function inOneGo(db: PrismaClient, exchange: (tx: Tx) => Promise<Exchange>): Promise<Exchange> {
  await connectionSettings();
  try {
    return await db.$transaction(exchange);
  } catch (err) {
    if (err instanceof NotNow) return DEAD;
    throw err;
  }
}

/** The pair and the connection it is for. For a user who may not connect now, nothing of the exchange is kept. */
async function paired(tx: Tx, grantId: string, parentId: string | null, now: Date): Promise<Exchange> {
  const connection = await connectionById(tx, grantId, now);
  if (!connection) throw new NotNow();
  return { pair: await issue(tx, grantId, parentId, now), connection };
}

/** Ends the connection a live token of either kind belongs to; its id, or null when there was none to end. One from an old log ends nothing. */
export async function revokeToken(db: PrismaClient, token: string, clientId: string | undefined, now = new Date()): Promise<string | null> {
  if (!isSecret("access", token) && !isSecret("refresh", token)) return null;
  const found = await db.mcpToken.findUnique({ where: { tokenHash: hashOf(token) }, select: { grantId: true, usedAt: true, revokedAt: true, expiresAt: true, grant: { select: { clientId: true } } } });
  if (!found || found.usedAt || found.revokedAt || found.expiresAt <= now || (clientId !== undefined && found.grant.clientId !== clientId)) return null;
  return (await endConnection(db, found.grantId, "client", null, now)) ? found.grantId : null;
}

const DAY_MS = 86_400_000;

/** Tokens past use, and approvals whose client never came for its first one. */
export async function sweepTokens(db: PrismaClient, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - DAY_MS);
  await db.mcpToken.deleteMany({ where: { expiresAt: { lt: before } } });
  await db.mcpGrant.deleteMany({ where: { activatedAt: null, approvedAt: { lt: before } } });
}

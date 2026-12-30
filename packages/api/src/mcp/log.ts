/**
 * The call log (docs/system/mcp.md §7): one row per operation an edit tool
 * ran or refused, and one per call of the other tools. An edit is written down before
 * it runs, so none happens without a trace.
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../db.js";
import { prisma } from "../db.js";
import { Prisma } from "../generated/prisma/client.js";
import { logDays } from "./config.js";
import type { McpDataClass, McpRisk } from "./meta.js";

/** The program at the other end, as it names itself. */
export interface McpClientInfo {
  name: string;
  version: string;
}

export interface CallEntry {
  tool: string;
  client: McpClientInfo;
  userId: string | null;
  /** The signed-in connection. */
  grantId?: string | null;
  /** The operations of one tool call share it. */
  batchId: string;
  batchIndex?: number;
  op?: string;
  event?: string | null;
  risk?: McpRisk;
  /** What the operation says about its data decides how much of `args` is kept. */
  data?: McpDataClass;
  args?: unknown;
  /** The preview this run was confirmed from. */
  confirmsId?: string;
  /** The restore point made before its batch. */
  restorePointId?: string;
  /** Where a sign-in came from. */
  remoteAddr?: string;
}

export type CallOutcome = "ok" | "error" | "refused";

interface CallEnd {
  outcome: CallOutcome;
  errorCode?: string;
  durationMs?: number;
  tokenFirst?: bigint | null;
  tokenLast?: bigint | null;
}

const LONG_STRING = 256;
const MAX_ARGS = 4096;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Names and types, without a single value. */
function outlineOf(value: unknown, depth = 4): unknown {
  if (Array.isArray(value)) return `<${value.length} items>`;
  if (typeof value === "string") return `<${value.length} chars>`;
  if (!isObject(value)) return value === null ? null : `<${typeof value}>`;
  if (depth === 0) return "<object>";
  return Object.fromEntries(Object.entries(value).slice(0, 60).map(([key, inner]) => [key.slice(0, 100), outlineOf(inner, depth - 1)]));
}

/** The input without what is long or a file's content. */
function shorten(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shorten);
  if (typeof value === "string") return value.length > LONG_STRING ? `<${value.length} chars>` : value;
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      typeof inner === "string" && /(Base64|Content)$/.test(key) ? `<${inner.length} chars>` : shorten(inner),
    ]),
  );
}

/** What the log keeps of an input: nothing of one that holds a credential, no values of one about people. */
export function redactArgs(args: unknown, data?: McpDataClass): unknown {
  if (args === undefined || data === "secret") return undefined;
  if (data === "personal") return outlineOf(args);
  const short = shorten(args);
  return JSON.stringify(short).length > MAX_ARGS ? outlineOf(args) : short;
}

/** The same input gives the same digest, whatever order its keys came in. */
export function digestOf(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isObject(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : inner,
  ) ?? "null";
}

/** As the log keeps it. */
export const clientNameOf = ({ name }: McpClientInfo) => name.slice(0, 100);

function rowOf(entry: CallEntry) {
  const args = redactArgs(entry.args, entry.data);
  return {
    tool: entry.tool,
    clientName: clientNameOf(entry.client),
    clientVersion: entry.client.version.slice(0, 50),
    userId: entry.userId,
    grantId: entry.grantId,
    remoteAddr: entry.remoteAddr,
    batchId: entry.batchId,
    batchIndex: entry.batchIndex ?? 0,
    op: entry.op?.slice(0, 100),
    eventNameId: entry.event?.slice(0, 200),
    risk: entry.risk,
    args: args == null ? undefined : (args as Prisma.InputJsonValue),
    confirmsId: entry.confirmsId,
    restorePointId: entry.restorePointId,
    // The digest of a short name or number would give it away.
    argsDigest: args == null || entry.data ? undefined : digestOf(entry.args),
  };
}

/** Before an edit runs. When this throws, the edit must not run. */
export async function openCall(db: PrismaClient, entry: CallEntry): Promise<string> {
  const { id } = await db.mcpCall.create({ data: { ...rowOf(entry), outcome: "started" }, select: { id: true } });
  return id;
}

/** What a preview showed, and the hash of the code that confirms it. */
export interface Preview {
  confirmHash: string;
  argsDigest: string;
  stateDigest: string;
  expiresAt: Date;
}

/** `asks` is what the user is asked on Oxygen's own page (`connect/approve.ts`), where that is due. */
export async function logPreview(db: PrismaClient, entry: CallEntry, preview: Preview, asks?: object): Promise<string> {
  const approval = asks && { create: { shown: asks as Prisma.InputJsonObject } };
  const { id } = await db.mcpCall.create({ data: { ...rowOf(entry), ...preview, outcome: "preview", approval }, select: { id: true } });
  return id;
}

/** After it ran. The edit is done by now, so a failure here only reaches the server's log. */
export async function closeCall(db: PrismaClient, id: string, end: CallEnd): Promise<void> {
  try {
    await db.mcpCall.update({ where: { id }, data: end, select: { id: true } });
  } catch (err) {
    console.error("[MCP LOG]", err);
  }
}

/** A call that changed nothing: a read or a refusal. It is answered whether or not this works. */
export async function logCall(entry: CallEntry, end: CallEnd): Promise<void> {
  try {
    const db = prisma();
    await db.mcpCall.create({ data: { ...rowOf(entry), ...end }, select: { id: true } });
    await pruneCalls(db);
  } catch (err) {
    console.error("[MCP LOG]", err instanceof Error ? err.message : err);
  }
}

const DAY_MS = 86_400_000;
let lastPruned = 0;

/** Drops the rows older than `MCP_LOG_DAYS`, at most once a day. */
export async function pruneCalls(db: PrismaClient, nowMs = Date.now()): Promise<void> {
  if (nowMs - lastPruned < DAY_MS) return;
  lastPruned = nowMs;
  // A question nobody answered shows an input that the log itself would have shortened.
  await db.mcpApproval.deleteMany({ where: { decision: null, call: { expiresAt: { lt: new Date(nowMs) } } } });
  await db.mcpCall.deleteMany({ where: { at: { lt: new Date(nowMs - logDays() * DAY_MS) } } });
}

/** The MCP call that wrote the version `token` in an event, or null when another client did. */
export async function mcpWriteOf(db: PrismaClient, eventNameId: string, token: bigint) {
  return db.mcpCall.findFirst({
    where: { eventNameId, tokenFirst: { lte: token }, tokenLast: { gte: token } },
    orderBy: { tokenLast: "asc" },
    select: { id: true, at: true, userId: true, clientName: true, op: true },
  });
}

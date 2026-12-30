/**
 * `oxygen_danger`: two steps for what the user should see first
 * (docs/system/mcp.md §6.6). The first call checks, shows what the operation
 * is about to change and mints a code; the second, with the code, runs it.
 *
 * The code is bound to who asked, the event, the exact calls and what they
 * were shown. It stops a mistake, not a client that means to go on by itself:
 * the user's own gate is the client's prompt.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { prisma } from "../db.js";
import {
  BatchRefusedError,
  checkBatch,
  CONFIRM_USED,
  confirmationNeeded,
  refusal,
  refuseAll,
  refuseWhileHeldElsewhere,
  RISK_TEXT,
  runCalls,
  stoppedByChecks,
  type BatchAnswer,
  type BatchTool,
  type CheckedBatch,
  type WriteCall,
} from "./batch.js";
import { refusalFor, runOperation } from "./dispatch.js";
import { errorOf } from "./errors.js";
import { loadFiles } from "./file-store.js";
import { canonical, logPreview } from "./log.js";
import { labelsIn } from "./refs.js";
import type { Operation } from "./registry.js";
import type { ToolContext } from "./tools.js";
import { fit, project, shares, sizeOf } from "./trim.js";

/** How long a code holds. */
const HOLDS_MS = 5 * 60_000;
/** Room for what the calls affect. */
const AFFECTED_ROOM = 40_000;

export const CONFIRM_CODE = /^oxd_[A-Za-z0-9_-]{27}$/;

const mintCode = () => `oxd_${randomBytes(20).toString("base64url")}`;
const hashOf = (code: string) => createHash("sha256").update(code).digest("hex");
/** Keyed by the code, which nothing keeps, so that the log gives no short input away. */
const boundTo = (code: string, value: unknown) => createHmac("sha256", code).update(canonical(value)).digest("hex");

export interface PreviewAnswer {
  status: "preview";
  event: string | null;
  why: string[];
  calls: { op: string; as?: string; summary: string; risk: string; affected?: unknown; truncated?: true }[];
  confirm: string;
  expiresAt: string;
  next: string;
}

const NEXT =
  "Nothing has been run. Tell the user what this will do. When they agree, call oxygen_danger again with the same event and calls and this code in confirm.";

const DANGER: BatchTool = {
  name: "oxygen_danger",
  objection: (op) => (op.meta.risk === "read" ? refusal("NOT_DANGEROUS", `${op.path} reads; run it with oxygen_read.`) : null),
};

const isEdit = (op: Operation | null) => op?.meta.risk === "write";
/** Changes nothing that could be shown first: the client's own prompt is the yes. */
const onlyTells = ({ op, call }: CheckedBatch["calls"][number]) =>
  op?.type === "query" || (op?.meta.dryRun !== undefined && (call.input as Record<string, unknown> | undefined)?.[op.meta.dryRun] === true);

export async function runDanger(
  ctx: ToolContext,
  event: string | null,
  calls: readonly WriteCall[],
  confirm: string | undefined,
): Promise<BatchAnswer | PreviewAnswer> {
  const batch = await checkBatch(ctx, DANGER, event, calls);
  const stopped = await stoppedByChecks(batch);
  if (stopped) return stopped;

  const edits = batch.calls.filter(({ op }) => isEdit(op)).length;
  if (edits < calls.length && calls.length > 1) {
    await refuseAll(batch, refusal("ONE_AT_A_TIME", "An operation that is not an ordinary edit is previewed and confirmed by itself: send one call."));
  }
  if (onlyTells(batch.calls[0])) return runCalls(batch);
  await refuseWhileHeldElsewhere(batch);
  if (confirm) return redeem(batch, confirm);

  const why = await confirmationNeeded(batch);
  if (edits > 0 && why.length === 0) {
    await refuseAll(batch, refusal("NOT_DANGEROUS", "These are ordinary edits and need no confirmation: run them with oxygen_write."));
  }
  const [{ op: first }] = batch.calls;
  return preview(batch, edits > 0 ? why : [`it is ${RISK_TEXT[first!.meta.risk]}`, ...why]);
}

async function preview(batch: CheckedBatch, why: string[]): Promise<PreviewAnswer> {
  const affected = await affectedBy(batch);
  const code = mintCode();
  const expiresAt = new Date(Date.now() + HOLDS_MS);
  try {
    await logPreview(prisma(), previewEntry(batch), {
      confirmHash: hashOf(code),
      argsDigest: boundTo(code, asked(batch)),
      stateDigest: boundTo(code, affected),
      expiresAt,
    });
  } catch (err) {
    console.error("[MCP LOG]", err);
    throw new BatchRefusedError(refusal("LOG_UNAVAILABLE", "The call log could not be written, and nothing is changed without it. The server's log has the details."));
  }
  const room = shares(affected.map(sizeOf), AFFECTED_ROOM);
  return {
    status: "preview",
    event: batch.event,
    why,
    calls: batch.calls.map(({ call, op }, i) => ({
      op: op!.path,
      ...(call.as ? { as: call.as } : {}),
      summary: op!.meta.summary,
      risk: op!.meta.risk,
      ...(affected[i] === null ? {} : shownIn(affected[i], room[i])),
    })),
    confirm: code,
    expiresAt: expiresAt.toISOString(),
    next: NEXT,
  };
}

function shownIn(value: unknown, room: number) {
  const { value: affected, truncated } = fit(value, room);
  return truncated ? { affected, truncated } : { affected };
}

/** What a code is good for: these calls in this event. */
const asked = ({ event, calls }: CheckedBatch) => ({
  event,
  calls: calls.map(({ call: { op, input = null, as = null } }) => ({ op, input, as })),
});

/** One row for the whole preview: the operation when there is one, else the names of all. */
function previewEntry(batch: CheckedBatch) {
  const entry = batch.entryOf(0);
  if (batch.calls.length === 1) return entry;
  return { ...entry, op: undefined, data: undefined, args: { ops: batch.calls.map(({ call }) => call.op) } };
}

/**
 * What each operation is about to change, by its own dry run or the read it names; null where it has neither, or
 * the connection may not run the read, and for an input whose references have no value yet.
 */
async function affectedBy(batch: CheckedBatch): Promise<unknown[]> {
  const { registry, principal } = batch.ctx;
  const out: unknown[] = [];
  for (const { call, op } of batch.calls) {
    const { preview: shown, dryRun } = op!.meta;
    const read = dryRun ? op : shown && registry.operations.get(shown.op);
    if (!read || refusalFor(read, principal) || labelsIn(call.input).length > 0) {
      out.push(null);
      continue;
    }
    try {
      const value = await runOperation(batch.trpc, read, await loadFiles(prisma(), batch.trpc, op!, dryRun ? { ...(call.input as object), [dryRun]: true } : call.input));
      out.push(shown?.fields ? project(value, shown.fields) : value);
    } catch (err) {
      // What cannot be shown is not there, or not the caller's to see: so says the read, in its own words.
      await refuseAll(batch, errorOf(err));
    }
  }
  return out;
}

async function redeem(batch: CheckedBatch, code: string): Promise<BatchAnswer> {
  const db = prisma();
  const row = await db.mcpCall.findUnique({ where: { confirmHash: hashOf(code) } });
  const again = "Call oxygen_danger without confirm to see what it does now, and ask the user again.";
  const refuse = (code: string, message: string): Promise<never> => refuseAll(batch, refusal(code, `${message} ${again}`));
  const { userId, grantId = null } = batch.entryOf(0);
  if (!row || row.userId !== userId || row.grantId !== grantId) return refuse("CONFIRM_MISMATCH", "This is no code that Oxygen gave you.");
  if (await db.mcpCall.findUnique({ where: { confirmsId: row.id }, select: { id: true } })) return refuseAll(batch, CONFIRM_USED);
  if (!row.expiresAt || row.expiresAt.getTime() < Date.now()) return refuse("CONFIRM_EXPIRED", "The code held for five minutes.");
  if (row.argsDigest !== boundTo(code, asked(batch))) return refuse("CONFIRM_MISMATCH", "The code is for another event or other calls than these.");
  if (row.stateDigest !== boundTo(code, await affectedBy(batch))) {
    return refuse("CHANGED_SINCE_PREVIEW", "What this is about has changed since it was shown.");
  }
  return runCalls(batch, row.id);
}

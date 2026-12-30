/**
 * `oxygen_preview` and `oxygen_danger`: two steps for what the user should see
 * first (docs/system/mcp.md §6.6). The preview checks, shows what the operation
 * is about to change and mints a code; `oxygen_danger`, with the code, runs it.
 *
 * The code is bound to who asked, the event, the exact calls and what they
 * were shown. It stops a mistake, not a client that means to go on by itself.
 * On a signed-in connection the user therefore answers on a page of Oxygen's
 * own (§6.7), and the code is worth nothing before; elsewhere their gate is the
 * client's prompt.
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
import type { McpRisk } from "./meta.js";
import type { Operation } from "./registry.js";
import type { ToolContext } from "./tools.js";
import { fit, project, shares, sizeOf } from "./trim.js";

/** How long a code holds, and longer where the user has a page to go to. */
const HOLDS_MS = 5 * 60_000;
const HOLDS_FOR_PAGE_MS = 15 * 60_000;
/** Room for what the calls affect. */
const AFFECTED_ROOM = 40_000;

export const CONFIRM_CODE = /^oxd_[A-Za-z0-9_-]{27}$/;

const mintCode = () => `oxd_${randomBytes(20).toString("base64url")}`;
const hashOf = (code: string) => createHash("sha256").update(code).digest("hex");
/** Keyed by the code, which nothing keeps, so that the log gives no short input away. */
const boundTo = (code: string, value: unknown) => createHmac("sha256", code).update(canonical(value)).digest("hex");

/** What the page asks about (`connect/approve.ts`). */
export interface Asked {
  /** In the client's own words. */
  what: string;
  /** The event's name. */
  event: string | null;
  calls: { op: string; summary: string; risk: McpRisk; input: unknown; affected?: unknown; truncated?: true }[];
}
export const APPROVE_PATH = "/api/connect/approve";
/** Room for the input of a call on the page. */
const INPUT_ROOM = 10_000;

export interface PreviewAnswer {
  status: "preview";
  event: string | null;
  why: string[];
  calls: { op: string; as?: string; summary: string; risk: string; affected?: unknown; truncated?: true }[];
  /** Where the user answers, on a signed-in connection. */
  approve?: string;
  confirm: string;
  expiresAt: string;
  next: string;
}

const NEXT = "Nothing has been run. Tell the user what this will do. When they agree, call oxygen_danger with the same event and calls and this code in confirm.";
const NEXT_ON_PAGE =
  "Nothing has been run. Tell the user what this will do and give them the address in approve: they answer there, signed in to Oxygen. When they say that they have approved it, call oxygen_danger with the same event and calls and this code in confirm. Do not open the page yourself.";

const DANGER: BatchTool = {
  name: "oxygen_danger",
  objection: (op) => (op.meta.risk === "read" ? refusal("NOT_DANGEROUS", `${op.path} reads; run it with oxygen_read.`) : null),
};

const isEdit = (op: Operation | null) => op?.meta.risk === "write";
/** On a signed-in connection the user's yes to more than an ordinary edit is given in Oxygen, not in the client. */
const needsPage = ({ ctx, calls }: CheckedBatch) => ctx.principal.kind === "grant" && !calls.every(({ op }) => isEdit(op));
/** Changes nothing that could be shown first: the client's own prompt is the yes. */
const onlyTells = ({ op, call }: CheckedBatch["calls"][number]) =>
  op?.type === "query" || (op?.meta.dryRun !== undefined && (call.input as Record<string, unknown> | undefined)?.[op.meta.dryRun] === true);

async function checked(ctx: ToolContext, tool: BatchTool, event: string | null, calls: readonly WriteCall[]): Promise<CheckedBatch | BatchAnswer> {
  const batch = await checkBatch(ctx, tool, event, calls);
  const stopped = await stoppedByChecks(batch);
  if (stopped) return stopped;
  if (calls.length > 1 && !batch.calls.every(({ op }) => isEdit(op))) {
    await refuseAll(batch, refusal("ONE_AT_A_TIME", "An operation that is not an ordinary edit is previewed and confirmed by itself: send one call."));
  }
  if (!onlyTells(batch.calls[0])) await refuseWhileHeldElsewhere(batch);
  return batch;
}

/** `oxygen_danger`. Without a code it answers with a preview too, for a client that did not ask for one first. */
export async function runDanger(ctx: ToolContext, event: string | null, calls: readonly WriteCall[], confirm: string | undefined, what: string): Promise<BatchAnswer | PreviewAnswer> {
  const batch = await checked(ctx, DANGER, event, calls);
  if ("results" in batch) return batch;
  if (onlyTells(batch.calls[0])) return runCalls(batch);
  return confirm ? redeem(batch, confirm) : preview(batch, what);
}

/** `oxygen_preview`: never runs what it is asked about. */
export async function runPreview(ctx: ToolContext, event: string | null, calls: readonly WriteCall[], what: string): Promise<BatchAnswer | PreviewAnswer> {
  const batch = await checked(ctx, { ...DANGER, name: "oxygen_preview" }, event, calls);
  if ("results" in batch) return batch;
  if (onlyTells(batch.calls[0])) return refuseAll(batch, refusal("NO_PREVIEW_NEEDED", `${calls[0].op} changes nothing as it is called here: run it with oxygen_danger, without a code.`));
  return preview(batch, what);
}

async function preview(batch: CheckedBatch, what: string): Promise<PreviewAnswer> {
  const why = await confirmationNeeded(batch);
  const [{ op: first }] = batch.calls;
  if (!isEdit(first)) why.unshift(`it is ${RISK_TEXT[first!.meta.risk]}`);
  if (why.length === 0) await refuseAll(batch, refusal("NOT_DANGEROUS", "These are ordinary edits and need no confirmation: run them with oxygen_write."));

  const onPage = needsPage(batch);
  // The user says yes to what they can read, and to all of it.
  if (onPage && batch.calls.some(({ call }) => sizeOf(call.input) > INPUT_ROOM)) {
    await refuseAll(batch, refusal("INPUT_TOO_LARGE", "This input is too long to show the user on the page where they approve it. Do it in smaller parts, or let them do it in the app."));
  }
  const affected = await affectedBy(batch);
  const room = shares(affected.map(sizeOf), AFFECTED_ROOM);
  const calls = batch.calls.map(({ call, op }, i) => ({
    op: op!.path,
    ...(call.as ? { as: call.as } : {}),
    summary: op!.meta.summary,
    risk: op!.meta.risk,
    ...(affected[i] === null ? {} : shownIn(affected[i], room[i])),
  }));
  const code = mintCode();
  const now = Date.now();
  const expiresAt = new Date(now + (onPage ? HOLDS_FOR_PAGE_MS : HOLDS_MS));
  const db = prisma();
  const event = batch.trpc.event && (await db.event.findUnique({ where: { id: batch.trpc.event.id }, select: { name: true } }));
  const asks: Asked | undefined = onPage
    ? { what, event: event?.name ?? null, calls: calls.map((call, i) => ({ ...call, input: batch.calls[i].call.input ?? null })) }
    : undefined;
  let id: string;
  try {
    if (onPage) await db.mcpApproval.deleteMany({ where: { decision: null, call: { expiresAt: { lt: new Date(now) } } } });
    const shown = { confirmHash: hashOf(code), argsDigest: boundTo(code, asked(batch)), stateDigest: boundTo(code, affected), expiresAt };
    id = await logPreview(db, previewEntry(batch), shown, asks);
  } catch (err) {
    console.error("[MCP LOG]", err);
    throw new BatchRefusedError(refusal("LOG_UNAVAILABLE", "The call log could not be written, and nothing is changed without it. The server's log has the details."));
  }
  return {
    status: "preview",
    event: batch.event,
    why,
    calls,
    ...(onPage ? { approve: `${batch.ctx.addresses.app}${APPROVE_PATH}/${id}` } : {}),
    confirm: code,
    expiresAt: expiresAt.toISOString(),
    next: onPage ? NEXT_ON_PAGE : NEXT,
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
  const row = await db.mcpCall.findUnique({ where: { confirmHash: hashOf(code) }, include: { approval: { select: { decision: true } } } });
  const again = "Call oxygen_preview to see what it does now, and ask the user again.";
  const refuse = (code: string, message: string): Promise<never> => refuseAll(batch, refusal(code, `${message} ${again}`));
  const { userId, grantId = null } = batch.entryOf(0);
  if (!row || row.userId !== userId || row.grantId !== grantId) return refuse("CONFIRM_MISMATCH", "This is no code that Oxygen gave you.");
  if (await db.mcpCall.findUnique({ where: { confirmsId: row.id }, select: { id: true } })) return refuseAll(batch, CONFIRM_USED);
  if (!row.expiresAt || row.expiresAt.getTime() < Date.now()) return refuse("CONFIRM_EXPIRED", "The code held for a few minutes.");
  if (row.argsDigest !== boundTo(code, asked(batch))) return refuse("CONFIRM_MISMATCH", "The code is for another event or other calls than these.");
  if (needsPage(batch) && row.approval?.decision !== "approved") {
    return refuseAll(
      batch,
      row.approval?.decision === "denied"
        ? refusal("DENIED", "The user said no to this in Oxygen. Do not ask for it again unless they bring it up.")
        : refusal("NOT_APPROVED", `The user has not approved this yet. They do it at ${batch.ctx.addresses.app}${APPROVE_PATH}/${row.id}, signed in to Oxygen; the same code is good after that.`),
    );
  }
  if (row.stateDigest !== boundTo(code, await affectedBy(batch))) {
    return refuse("CHANGED_SINCE_PREVIEW", "What this is about has changed since it was shown.");
  }
  return runCalls(batch, row.id);
}

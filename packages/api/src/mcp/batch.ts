/**
 * Edits, one after the other (docs/system/mcp.md §6). Everything that can be
 * checked beforehand is, for all of them, and nothing runs when one does not
 * pass. Then each commits on its own; the first that fails ends the batch.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import { Prisma } from "../generated/prisma/client.js";
import { PointTooLargeError, type PointRef } from "../restore-points/take.js";
import { recordStamps } from "../serverClock.js";
import { assertRaceWritable } from "../sync/lease.js";
import type { Context } from "../trpc.js";
import { pointBefore } from "./auto-point.js";
import { missingVersions } from "./base-version.js";
import { writesOn } from "./config.js";
import { buildMcpContext, ConnectionEndedError, grantIdOf } from "./context.js";
import { isRefusal, lookUp, refusalFor, runOperation, unknownFieldsRefusal, WRITES_OFF } from "./dispatch.js";
import { errorOf, issuesOf, type ToolError } from "./errors.js";
import { FileError, fileProblem, loadFiles, usingFiles } from "./file-store.js";
import { filesIn, withFiles } from "./files.js";
import { clientNameOf, closeCall, logCall, openCall, type CallEntry } from "./log.js";
import { confirmationReasons, REASON_TEXT } from "./race-day.js";
import { BadReferenceError, labelsIn, resolveRefs } from "./refs.js";
import type { Operation } from "./registry.js";
import type { ToolContext } from "./tools.js";
import { fit, MAX_RESULT_CHARS, page, project, shares, sizeOf } from "./trim.js";

export interface WriteCall {
  op: string;
  input?: unknown;
  as?: string;
  fields?: string[];
  /** A page of an answer that is a list, for a query that `oxygen_danger` runs. */
  limit?: number;
  offset?: number;
}

type CallStatus = "applied" | "failed" | "notRun" | "valid" | "invalid" | "unchecked";

interface CallResult {
  op: string;
  as?: string;
  status: CallStatus;
  /** How long a list is that is shown in part, and where the part begins. */
  total?: number;
  offset?: number;
  result?: unknown;
  error?: ToolError;
}

export interface BatchAnswer {
  applied: number;
  failed: number;
  notRun: number;
  results: CallResult[];
  /** The state before these edits, when a restore point was due (docs/system/restore-points.md §2.4). */
  restorePoint?: { id: string; createdAt: string };
  note?: string;
}

export const refusal = (code: string, message: string, more: Partial<ToolError> = {}): ToolError => ({ code, message, ...more });

export const CONFIRM_USED = refusal("CONFIRM_USED", "This confirmation was used already. Read what the first run did before you ask for another.");

const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

/** Why a whole batch is refused, before a single call is looked at. */
export class BatchRefusedError extends Error {
  constructor(
    readonly error: ToolError,
    /** The call log has a row per call already. */
    readonly logged = false,
  ) {
    super(error.message);
    this.name = "BatchRefusedError";
  }
}

/** The refusal of references to calls that do not come before, or null. */
function strayReferences(input: unknown, earlier: ReadonlySet<string>): ToolError | null {
  const stray = labelsIn(input).filter((label) => !earlier.has(label));
  if (stray.length === 0) return null;
  return refusal("BAD_REFERENCE", `No earlier call in this batch is labelled ${stray.map((label) => `"${label.slice(0, 40)}"`).join(", ")}.`);
}

/** The refusal of a file that an earlier edit of the batch will have used up, or null. */
function takenFile(op: Operation, input: unknown, taken: Set<string>): ToolError | null {
  const ids = filesIn(input, op.meta.files).map(({ id }) => id);
  const twice = ids.find((id, i) => taken.has(id) || ids.indexOf(id) < i);
  if (twice) return refusal("BAD_FILE", `Two edits of this batch use the file ${twice.slice(0, 40)}. An edit uses a file up: upload it twice.`);
  for (const id of ids) taken.add(id);
  return null;
}

/** What is wrong with an input, or null. While it holds references, only what they do not decide. */
function problemOf(op: Operation, input: unknown): ToolError | null {
  const missing = missingVersions(op.versionFields, input);
  if (missing.length > 0) {
    return refusal(
      "BASE_VERSION_REQUIRED",
      "Say which version you edit from, so that nobody's work is overwritten: the `version` of the row as you last read it.",
      { issues: missing.slice(0, 20).map((path) => ({ path, message: "missing" })) },
    );
  }
  const unknown = unknownFieldsRefusal(op, input);
  if (unknown || !op.parser || labelsIn(input).length > 0) return unknown;
  const parsed = op.parser.safeParse(withFiles(input, filesIn(input, op.meta.files)));
  return parsed.success
    ? null
    : refusal("BAD_REQUEST", "The input does not fit. oxygen_describe shows what this operation takes.", { issues: issuesOf(parsed.error) });
}

interface CheckedCall {
  call: WriteCall;
  /** Null when there is none, or not for this tool. */
  op: Operation | null;
  error: ToolError | null;
}

export interface CheckedBatch {
  ctx: ToolContext;
  tool: string;
  event: string | null;
  trpc: Context;
  calls: readonly CheckedCall[];
  /** The log row of a call, as far as it is known before it runs. */
  entryOf(index: number): CallEntry;
}

/** What makes a tool of a batch: its name, and which operations it runs. */
export interface BatchTool {
  name: string;
  /** Why the tool does not run an operation the connection has, or null. */
  objection(op: Operation): ToolError | null;
}

/**
 * The event a batch is about. An operation that names its event in its input (`eventField`) is about that one,
 * so that its date and lease are looked at and the log has it, whatever `event` says or leaves out.
 */
function eventOf(ctx: ToolContext, event: string | null, calls: readonly WriteCall[]): string | null {
  let about = event;
  for (const { op: name, input } of calls) {
    const field = ctx.registry.operations.get(name)?.meta.eventField;
    if (!field) continue;
    const named = (input as Record<string, unknown> | null | undefined)?.[field];
    if (typeof named !== "string") throw new BatchRefusedError(refusal("BAD_REQUEST", `${name} is about one event: write its nameId in ${field}.`));
    if (about !== null && about !== named) {
      throw new BatchRefusedError(refusal("BAD_REQUEST", `${name} names the event "${named.slice(0, 100)}", and the call another. All calls are about one event.`));
    }
    about = named;
  }
  return about;
}

/** Looks up and checks every call; runs nothing. */
export async function checkBatch(ctx: ToolContext, tool: BatchTool, asked: string | null, calls: readonly WriteCall[]): Promise<CheckedBatch> {
  if (!writesOn()) throw new BatchRefusedError(WRITES_OFF);
  const labels = new Set<string>();
  for (const { as } of calls) {
    if (as && labels.has(as)) throw new BatchRefusedError(refusal("BAD_REQUEST", `Two calls are labelled "${as}".`));
    if (as) labels.add(as);
  }
  const event = eventOf(ctx, asked, calls);
  const trpc = await buildMcpContext(ctx.principal, event);

  const earlier = new Set<string>();
  const taken = new Set<string>();
  const checked: CheckedCall[] = [];
  for (const call of calls) {
    const found = lookUp(ctx.registry, call.op);
    const op = isRefusal(found) ? found : (tool.objection(found) ?? refusalFor(found, ctx.principal) ?? found);
    const error = isRefusal(op) ? op : (strayReferences(call.input, earlier) ?? takenFile(op, call.input, taken) ?? (await fileProblem(prisma(), trpc, op, call.input)) ?? problemOf(op, call.input));
    if (call.as) earlier.add(call.as);
    checked.push({ call, op: isRefusal(op) ? null : op, error });
  }

  const batchId = randomUUID();
  const entryOf = (index: number): CallEntry => {
    const { call, op } = checked[index];
    return {
      tool: tool.name,
      client: ctx.client,
      userId: trpc.user?.id ?? null,
      grantId: grantIdOf(ctx.principal),
      batchId,
      batchIndex: index,
      op: call.op,
      event,
      risk: op?.meta.risk,
      data: op?.meta.data,
      // The input of something unknown could hold anything.
      args: op ? call.input : undefined,
    };
  };
  return { ctx, tool: tool.name, event, trpc, calls: checked, entryOf };
}

const named = ({ op, as }: WriteCall) => ({ op, ...(as ? { as } : {}) });

/** The answer when nothing is to run: a call did not pass, or checking was all that was asked. Null when the batch may run. */
export async function stoppedByChecks(batch: CheckedBatch, validateOnly = false): Promise<BatchAnswer | null> {
  const { calls, entryOf } = batch;
  if (!validateOnly && !calls.some(({ error }) => error)) return null;
  for (const [index, { error }] of calls.entries()) {
    if (error) await logCall(entryOf(index), { outcome: "refused", errorCode: error.code });
  }
  const results = calls.map(({ call, error }): CallResult => {
    if (error) return { ...named(call), status: validateOnly ? "invalid" : "failed", error };
    if (!validateOnly) return { ...named(call), status: "notRun" };
    return { ...named(call), status: labelsIn(call.input).length > 0 ? "unchecked" : "valid" };
  });
  const note = validateOnly
    ? "Nothing was run. Only the form of each input was checked, not your rights or what is in the event."
    : "Nothing was run: correct the calls that failed and send all of them again.";
  return answerOf(calls, results, note);
}

/** Why the edits of a batch need the user's confirmation, in words; empty when they do not. */
export async function confirmationNeeded({ trpc }: CheckedBatch): Promise<string[]> {
  return trpc.event ? (await confirmationReasons(prisma(), trpc.event)).map((reason) => REASON_TEXT[reason]) : [];
}

/** Refuses a batch that the lease guard would refuse, so that nobody is asked to confirm what cannot run. */
export async function refuseWhileHeldElsewhere(batch: CheckedBatch): Promise<void> {
  const { event } = batch.trpc;
  if (!event || !batch.calls.some(({ op }) => op?.race)) return;
  try {
    await assertRaceWritable(prisma(), event.id);
  } catch (err) {
    await refuseAll(batch, errorOf(err));
  }
}

/** Refuses the whole batch, with a row in the log per call. */
export async function refuseAll({ calls, entryOf }: CheckedBatch, error: ToolError): Promise<never> {
  for (const index of calls.keys()) await logCall(entryOf(index), { outcome: "refused", errorCode: error.code });
  throw new BatchRefusedError(error, true);
}

/**
 * Runs a batch that passed its checks. `confirmsId` is the preview it was
 * confirmed from: the first row takes it, and as it is unique, only one run does.
 */
export async function runCalls(batch: CheckedBatch, confirmsId?: string): Promise<BatchAnswer> {
  const point = await pointFor(batch);
  const answers = new Map<string, unknown>();
  const results: CallResult[] = [];
  let stopped = false;
  for (const [index, { call, op }] of batch.calls.entries()) {
    if (stopped || !op) {
      results.push({ ...named(call), status: "notRun" });
      continue;
    }
    const entry = { ...batch.entryOf(index), restorePointId: point?.id, ...(index === 0 ? { confirmsId } : {}) };
    const outcome = await runOne(batch.ctx, batch.event, op, call.input, answers, entry);
    if ("error" in outcome) {
      stopped = true;
      results.push({ ...named(call), status: "failed", error: outcome.error });
    } else {
      if (call.as) answers.set(call.as, outcome.value);
      results.push({ ...named(call), status: "applied", result: outcome.value });
    }
  }
  const note = "The batch stopped at the call that failed. The calls before it are done and stay done. Read what the failed one was about before you send it again.";
  const answer = answerOf(batch.calls, results, stopped ? note : undefined);
  return point ? { ...answer, restorePoint: { id: point.id, createdAt: point.createdAt.toISOString() } } : answer;
}

/** The restore point to make before a batch runs; without it, nothing runs. */
async function pointFor(batch: CheckedBatch): Promise<PointRef | null> {
  const { trpc, calls, ctx } = batch;
  if (!trpc.event) return null;
  try {
    const operations = calls.flatMap(({ op }) => op ?? []);
    return await pointBefore(prisma(), { event: trpc.event, userId: trpc.user?.id ?? null, grantId: grantIdOf(ctx.principal), clientName: clientNameOf(ctx.client) }, operations);
  } catch (err) {
    console.error("[MCP RESTORE POINT]", err);
    const why = err instanceof PointTooLargeError ? err.message : "The server's log has the details.";
    return refuseAll(batch, refusal("RESTORE_POINT_UNAVAILABLE", `No restore point could be made before these edits, and nothing is changed without one. ${why}`));
  }
}

export const RISK_TEXT: Readonly<Record<Operation["meta"]["risk"], string>> = {
  read: "a read",
  write: "an ordinary edit",
  destructive: "a destructive operation",
  external: "an operation that reaches a system outside Oxygen",
  admin: "an operation for instance admins",
};

/** `oxygen_write`: mutations of risk `write`. */
const WRITE: BatchTool = {
  name: "oxygen_write",
  objection(op) {
    if (op.meta.risk === "read") return refusal("NOT_A_WRITE", `${op.path} reads; run it with oxygen_read.`);
    return op.meta.risk === "write" ? null : refusal("NOT_A_WRITE", `${op.path} is ${RISK_TEXT[op.meta.risk]}; show it with oxygen_preview, then run it with oxygen_danger.`);
  },
};

export async function runBatch(ctx: ToolContext, event: string | null, calls: readonly WriteCall[], validateOnly: boolean): Promise<BatchAnswer> {
  const batch = await checkBatch(ctx, WRITE, event, calls);
  const stopped = await stoppedByChecks(batch, validateOnly);
  if (stopped) return stopped;
  await refuseWhileHeldElsewhere(batch);
  const why = await confirmationNeeded(batch);
  if (why.length > 0) {
    const message = `Edits need the user's confirmation because ${why.join(" and ")}. Send the same calls to oxygen_preview, which gives a code for them, and tell the user what they do.`;
    return refuseAll(batch, refusal("NEEDS_CONFIRMATION", message));
  }
  return runCalls(batch);
}

async function runOne(
  ctx: ToolContext,
  event: string | null,
  op: Operation,
  template: unknown,
  answers: ReadonlyMap<string, unknown>,
  entry: CallEntry,
): Promise<{ value: unknown } | { error: ToolError }> {
  let input: unknown;
  try {
    input = resolveRefs(template, answers);
  } catch (err) {
    if (!(err instanceof BadReferenceError)) throw err;
    await logCall(entry, { outcome: "refused", errorCode: "BAD_REFERENCE" });
    return { error: refusal("BAD_REFERENCE", err.message) };
  }
  // Again, now that the references have their values.
  const problem = problemOf(op, input);
  if (problem) {
    await logCall({ ...entry, args: input }, { outcome: "refused", errorCode: problem.code });
    return { error: problem };
  }
  const db = prisma();
  let whole: unknown;
  try {
    whole = await loadFiles(db, await buildMcpContext(ctx.principal, event), op, input);
  } catch (err) {
    if (!(err instanceof FileError) && !(err instanceof ConnectionEndedError)) throw err;
    const error = errorOf(err);
    await logCall({ ...entry, args: input }, { outcome: "refused", errorCode: error.code });
    return { error };
  }
  let row: string;
  try {
    row = await openCall(db, { ...entry, args: input });
  } catch (err) {
    if (entry.confirmsId && isUniqueViolation(err)) {
      await logCall({ ...entry, confirmsId: undefined, args: input }, { outcome: "refused", errorCode: CONFIRM_USED.code });
      return { error: CONFIRM_USED };
    }
    console.error("[MCP LOG]", err);
    return { error: refusal("LOG_UNAVAILABLE", "The call log could not be written, and nothing is changed without it. The server's log has the details.") };
  }
  const started = Date.now();
  const { value, first, last } = await recordStamps(async (): Promise<{ value: unknown } | { error: ToolError }> => {
    try {
      return { value: await usingFiles(db, op, input, async () => runOperation(await buildMcpContext(ctx.principal, event), op, whole)) };
    } catch (err) {
      return { error: errorOf(err) };
    }
  });
  const failed = "error" in value ? value.error.code : undefined;
  await closeCall(db, row, {
    outcome: failed ? "error" : "ok",
    errorCode: failed,
    durationMs: Date.now() - started,
    tokenFirst: first,
    tokenLast: last,
  });
  return value;
}

/** Counts the calls and cuts their answers to size. */
function answerOf(calls: readonly CheckedCall[], results: CallResult[], note?: string): BatchAnswer {
  const count = (...statuses: CallStatus[]) => results.filter(({ status }) => statuses.includes(status)).length;
  for (const { error } of results) if (error?.data !== undefined) error.data = fit(error.data, 8_000).value;
  const pages = results.map(({ result }, i) => page(result, calls[i].call.limit, calls[i].call.offset));
  const values = pages.map(({ value }, i) => (calls[i].call.fields ? project(value, calls[i].call.fields) : value));
  const errors = sizeOf(results.map(({ error }) => error));
  const room = shares(values.map(sizeOf), Math.max(0, MAX_RESULT_CHARS - errors - 10_000));
  return {
    applied: count("applied"),
    failed: count("failed", "invalid"),
    notRun: count("notRun", "valid", "unchecked"),
    results: results.map(({ result: _whole, error, ...rest }, i) => {
      if (rest.status !== "applied") return error ? { ...rest, error } : rest;
      const { value: result, ...cut } = fit(values[i], room[i]);
      const isEdit = calls[i].op?.type === "mutation";
      const hint = cut.hint && isEdit ? { hint: "Too long to show. The edit is done: do not send it again, read the result with oxygen_read." } : {};
      const { total, offset } = calls[i].call.limit || calls[i].call.offset || !isEdit ? pages[i] : {};
      return { ...rest, ...(total === undefined ? {} : { total }), ...(offset ? { offset } : {}), ...cut, ...hint, result };
    }),
    ...(note ? { note } : {}),
  };
}

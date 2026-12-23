/**
 * Edits, one after the other (docs/system/mcp.md §6). Everything that can be
 * checked beforehand is, for all of them, and nothing runs when one does not
 * pass. Then each commits on its own; the first that fails ends the batch.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import { recordStamps } from "../serverClock.js";
import { missingVersions } from "./base-version.js";
import { writesOn } from "./config.js";
import { buildMcpContext } from "./context.js";
import { isRefusal, lookUp, refusalFor, runOperation, unknownFieldsRefusal } from "./dispatch.js";
import { errorOf, issuesOf, type ToolError } from "./errors.js";
import { closeCall, logCall, openCall, type CallEntry } from "./log.js";
import { confirmationReasons, REASON_TEXT } from "./race-day.js";
import { BadReferenceError, labelsIn, resolveRefs } from "./refs.js";
import type { Operation, Registry } from "./registry.js";
import type { ToolContext } from "./tools.js";
import { fit, MAX_RESULT_CHARS, project, shares, sizeOf } from "./trim.js";

export interface WriteCall {
  op: string;
  input?: unknown;
  as?: string;
  fields?: string[];
}

type CallStatus = "applied" | "failed" | "notRun" | "valid" | "invalid" | "unchecked";

interface CallResult {
  op: string;
  as?: string;
  status: CallStatus;
  result?: unknown;
  error?: ToolError;
}

export interface BatchAnswer {
  applied: number;
  failed: number;
  notRun: number;
  results: CallResult[];
  note?: string;
}

const refusal = (code: string, message: string, more: Partial<ToolError> = {}): ToolError => ({ code, message, ...more });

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

/** The operation when `oxygen_write` may run it, or why not. */
function writeOperation(registry: Registry, principal: ToolContext["principal"], name: string): Operation | ToolError {
  const op = lookUp(registry, name);
  if (isRefusal(op)) return op;
  if (op.type === "query") return refusal("NOT_A_WRITE", `${op.path} reads; run it with oxygen_read.`);
  if (op.meta.risk !== "write") return refusal("NOT_A_WRITE", `${op.path} is a ${op.meta.risk} operation, which oxygen_write does not run.`);
  return refusalFor(op, principal) ?? op;
}

/** The refusal of references to calls that do not come before, or null. */
function strayReferences(input: unknown, earlier: ReadonlySet<string>): ToolError | null {
  const stray = labelsIn(input).filter((label) => !earlier.has(label));
  if (stray.length === 0) return null;
  return refusal("BAD_REFERENCE", `No earlier call in this batch is labelled ${stray.map((label) => `"${label.slice(0, 40)}"`).join(", ")}.`);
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
  const parsed = op.parser.safeParse(input);
  return parsed.success
    ? null
    : refusal("BAD_REQUEST", "The input does not fit. oxygen_describe shows what this operation takes.", { issues: issuesOf(parsed.error) });
}

export async function runBatch(ctx: ToolContext, event: string | null, calls: readonly WriteCall[], validateOnly: boolean): Promise<BatchAnswer> {
  if (!writesOn()) throw new BatchRefusedError(refusal("WRITES_OFF", "This Oxygen does not take edits over MCP (MCP_WRITES=off)."));
  const labels = new Set<string>();
  for (const { as } of calls) {
    if (as && labels.has(as)) throw new BatchRefusedError(refusal("BAD_REQUEST", `Two calls are labelled "${as}".`));
    if (as) labels.add(as);
  }
  const trpc = await buildMcpContext(ctx.principal, event);

  const earlier = new Set<string>();
  const checked = calls.map((call) => {
    const op = writeOperation(ctx.registry, ctx.principal, call.op);
    const error = isRefusal(op) ? op : (strayReferences(call.input, earlier) ?? problemOf(op, call.input));
    if (call.as) earlier.add(call.as);
    return { call, op: isRefusal(op) ? null : op, error };
  });

  const batchId = randomUUID();
  const entryOf = (index: number): CallEntry => {
    const { call, op } = checked[index];
    return {
      tool: "oxygen_write",
      client: ctx.client,
      userId: trpc.user?.id ?? null,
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
  const named = ({ op, as }: WriteCall) => ({ op, ...(as ? { as } : {}) });

  if (checked.some(({ error }) => error) || validateOnly) {
    for (const [index, { error }] of checked.entries()) {
      if (error) await logCall(entryOf(index), { outcome: "refused", errorCode: error.code });
    }
    const results = checked.map(({ call, error }): CallResult => {
      if (error) return { ...named(call), status: validateOnly ? "invalid" : "failed", error };
      if (!validateOnly) return { ...named(call), status: "notRun" };
      return { ...named(call), status: labelsIn(call.input).length > 0 ? "unchecked" : "valid" };
    });
    const note = validateOnly
      ? "Nothing was run. Only the form of each input was checked, not your rights or what is in the event."
      : "Nothing was run: correct the calls that failed and send all of them again.";
    return answerOf(calls, results, note);
  }

  const why = trpc.event ? await confirmationReasons(prisma(), trpc.event) : [];
  if (why.length > 0) {
    for (const index of checked.keys()) await logCall(entryOf(index), { outcome: "refused", errorCode: "NEEDS_CONFIRMATION" });
    const reasons = why.map((reason) => REASON_TEXT[reason]).join(" and ");
    throw new BatchRefusedError(
      refusal("NEEDS_CONFIRMATION", `Edits need the user's confirmation because ${reasons}, and MCP has no way to ask for it yet. Make the edit in Oxygen.`),
      true,
    );
  }

  const answers = new Map<string, unknown>();
  const results: CallResult[] = [];
  let stopped = false;
  for (const [index, { call, op }] of checked.entries()) {
    if (stopped || !op) {
      results.push({ ...named(call), status: "notRun" });
      continue;
    }
    const outcome = await runOne(ctx, event, op, call.input, answers, entryOf(index));
    if ("error" in outcome) {
      stopped = true;
      results.push({ ...named(call), status: "failed", error: outcome.error });
    } else {
      if (call.as) answers.set(call.as, outcome.value);
      results.push({ ...named(call), status: "applied", result: outcome.value });
    }
  }
  return answerOf(calls, results, stopped ? "The batch stopped at the call that failed. The calls before it are done and stay done. Read what the failed one was about before you send it again." : undefined);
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
  let row: string;
  try {
    row = await openCall(db, { ...entry, args: input });
  } catch (err) {
    console.error("[MCP LOG]", err);
    return { error: refusal("LOG_UNAVAILABLE", "The call log could not be written, and nothing is changed without it. The server's log has the details.") };
  }
  const started = Date.now();
  const { value, first, last } = await recordStamps(async (): Promise<{ value: unknown } | { error: ToolError }> => {
    try {
      return { value: await runOperation(await buildMcpContext(ctx.principal, event), op, input) };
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
function answerOf(calls: readonly WriteCall[], results: CallResult[], note?: string): BatchAnswer {
  const count = (...statuses: CallStatus[]) => results.filter(({ status }) => statuses.includes(status)).length;
  for (const { error } of results) if (error?.data !== undefined) error.data = fit(error.data, 8_000).value;
  const values = results.map(({ result }, i) => (calls[i].fields ? project(result, calls[i].fields) : result));
  const errors = sizeOf(results.map(({ error }) => error));
  const room = shares(values.map(sizeOf), Math.max(0, MAX_RESULT_CHARS - errors - 10_000));
  return {
    applied: count("applied"),
    failed: count("failed", "invalid"),
    notRun: count("notRun", "valid", "unchecked"),
    results: results.map(({ result: _whole, error, ...rest }, i) => {
      if (rest.status !== "applied") return error ? { ...rest, error } : rest;
      const { value: result, ...cut } = fit(values[i], room[i]);
      const hint = cut.hint ? { hint: "Too long to show. The edit is done: do not send it again, read the result with oxygen_read." } : {};
      return { ...rest, ...cut, ...hint, result };
    }),
    ...(note ? { note } : {}),
  };
}

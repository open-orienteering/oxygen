/** What a client is told when an operation fails (docs/system/mcp.md §4.4). */
import { TRPCError } from "@trpc/server";
import { ZodError } from "zod";
import { VersionConflictError } from "../version-conflict.js";
import { UnknownEventError } from "./context.js";
import { FileError } from "./file-store.js";

export interface ToolError {
  code: string;
  message: string;
  /** Which parts of the input are wrong. */
  issues?: { path: string; message: string }[];
  /** The server's row, on a stale `baseVersion`. */
  data?: unknown;
}

/** An answer has room for this many; a client needs no more to correct itself. */
const MAX_ISSUES = 20;
const MAX_MESSAGE = 400;

const short = (text: string) => (text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text);

/** What zod found, in few enough words: an unknown key or a list of thousands is one message. */
export function issuesOf(err: ZodError): NonNullable<ToolError["issues"]> {
  const issues = err.issues.slice(0, MAX_ISSUES).map((issue) => ({ path: short(issue.path.join(".")), message: short(issue.message) }));
  const more = err.issues.length - issues.length;
  return more > 0 ? [...issues, { path: "", message: `${more} more` }] : issues;
}

const INTERNAL: ToolError = { code: "INTERNAL_SERVER_ERROR", message: "Internal error. The server's log has the details." };

/**
 * The detail of an unexpected error stays in the server's log: it can hold SQL,
 * paths or somebody's data.
 */
export function toToolError(err: unknown): ToolError {
  if (err instanceof FileError) return err.error;
  if (err instanceof UnknownEventError) return { code: "UNKNOWN_EVENT", message: err.message };
  if (!(err instanceof TRPCError) || err.code === "INTERNAL_SERVER_ERROR") return INTERNAL;
  if (err.cause instanceof ZodError) {
    return {
      code: err.code,
      message: "The input does not fit. oxygen_describe shows what this operation takes.",
      issues: issuesOf(err.cause),
    };
  }
  if (err.message.startsWith("No event selected")) {
    return { code: err.code, message: "This operation is about one event: pass its nameId as `event` (oxygen_events lists them)." };
  }
  const error: ToolError = { code: err.code, message: short(err.message) };
  if (err.cause instanceof VersionConflictError) error.data = err.cause.data;
  return error;
}

/** The same for an error just caught: one that nothing has logged yet goes to the server's log. */
export function errorOf(err: unknown): ToolError {
  // tRPC's own middleware has logged a TRPCError already.
  if (!(err instanceof TRPCError) && !(err instanceof UnknownEventError) && !(err instanceof FileError)) console.error("[MCP ERROR]", err);
  return toToolError(err);
}

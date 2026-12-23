/** What a client is told when an operation fails (docs/system/mcp.md §4.4). */
import { TRPCError } from "@trpc/server";
import { ZodError } from "zod";
import { VersionConflictError } from "../version-conflict.js";

export interface ToolError {
  code: string;
  message: string;
  /** Which parts of the input are wrong. */
  issues?: { path: string; message: string }[];
  /** The server's row, on a stale `baseVersion`. */
  data?: unknown;
}

const INTERNAL: ToolError = { code: "INTERNAL_SERVER_ERROR", message: "Internal error. The server's log has the details." };

/**
 * The detail of an unexpected error stays in the server's log: it can hold SQL,
 * paths or somebody's data.
 */
export function toToolError(err: unknown): ToolError {
  if (!(err instanceof TRPCError) || err.code === "INTERNAL_SERVER_ERROR") return INTERNAL;
  if (err.cause instanceof ZodError) {
    return {
      code: err.code,
      message: "The input does not fit. oxygen_describe shows what this operation takes.",
      issues: err.cause.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    };
  }
  if (err.message.startsWith("No event selected")) {
    return { code: err.code, message: "This operation is about one event: pass its nameId as `event` (oxygen_events lists them)." };
  }
  const error: ToolError = { code: err.code, message: err.message };
  if (err.cause instanceof VersionConflictError) error.data = err.cause.data;
  return error;
}

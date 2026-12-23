/**
 * Runs an operation the way the web app's request would run
 * (docs/system/mcp.md §3): through the router's own caller, so every
 * middleware applies. Fastify hooks do not; a guard added there needs a twin here.
 */
import "../bigint-json.js";
import { appRouter } from "../routers/index.js";
import { createCallerFactory, type Context } from "../trpc.js";
import { writesOn } from "./config.js";
import type { McpPrincipal, McpScope } from "./context.js";
import type { ToolError } from "./errors.js";
import type { McpRisk } from "./meta.js";
import type { Operation, Registry } from "./registry.js";

const createCaller = createCallerFactory(appRouter);

export const isRefusal = (value: Operation | ToolError): value is ToolError => "code" in value;

/** The described operation, or why there is none. */
export function lookUp(registry: Registry, name: string): Operation | ToolError {
  const op = registry.operations.get(name);
  if (op) return op;
  const hidden = registry.hidden.get(name);
  if (hidden) return { code: "NOT_OFFERED", message: `${name} is not offered through MCP: ${hidden}` };
  if (registry.undescribed.includes(name)) {
    return { code: "NOT_OFFERED", message: `${name} exists in the app but is not described for MCP yet.` };
  }
  return { code: "UNKNOWN_OPERATION", message: `There is no operation "${name}". Use oxygen_find to look one up.` };
}

/** The scope an operation of each risk needs. */
const SCOPE_OF: Readonly<Record<McpRisk, McpScope>> = {
  read: "read",
  write: "write",
  destructive: "danger",
  external: "danger",
  admin: "admin",
};

/** Why this connection may not run the operation, or null. The one gate for scopes. */
export function refusalFor(op: Operation, principal: McpPrincipal): ToolError | null {
  if (!principal.scopes.has(SCOPE_OF[op.meta.risk])) {
    return op.type === "mutation" && !writesOn()
      ? { code: "WRITES_OFF", message: "This Oxygen does not take edits over MCP (MCP_WRITES=off)." }
      : { code: "SCOPE", message: `This connection may not run ${op.meta.risk} operations.` };
  }
  if (op.meta.data === "personal" && !principal.scopes.has("people")) {
    return {
      code: "PERSONAL_DATA",
      message:
        `${op.path} is about people, which this connection may not read or change. ` +
        "The person running Oxygen can allow it by starting it with MCP_LOCAL_PEOPLE=1.",
    };
  }
  return null;
}

/** Runs the operation and answers with what the web app would get over the wire. */
export async function runOperation(ctx: Context, op: Operation, input: unknown): Promise<unknown> {
  let node: unknown = createCaller(ctx);
  for (const part of op.path.split(".")) node = (node as Record<string, unknown>)[part];
  return toWire(await (node as (input: unknown) => Promise<unknown>)(input));
}

/** tRPC sends its answers with `JSON.stringify` and no transformer. */
export function toWire(value: unknown): unknown {
  const text = JSON.stringify(value);
  return text === undefined ? null : JSON.parse(text);
}

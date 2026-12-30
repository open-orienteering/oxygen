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
import { isFile } from "./files.js";
import type { McpRisk } from "./meta.js";
import { isReference } from "./refs.js";
import type { Operation, Registry } from "./registry.js";
import { unknownFields } from "./schema.js";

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

export const WRITES_OFF: ToolError = { code: "WRITES_OFF", message: "This Oxygen does not take edits over MCP (MCP_WRITES=off)." };

/** What the user calls a scope: the box on the approval page. */
export const BOX: Readonly<Record<McpScope, string>> = {
  read: "Read",
  write: "Ordinary edits",
  render: "Pictures of maps",
  people: "Personal data",
  danger: "Dangerous operations",
  admin: "Administration of Oxygen",
};

/** How a refusal for want of a scope ends: what the user can do about it. */
export function tickTheBox(principal: McpPrincipal, scope: McpScope): string {
  return principal.kind === "grant" ? ` The user can tick "${BOX[scope]}" for this connection in Oxygen, under Settings → Connected apps.` : "";
}

/** Why this connection may not run the operation, or null. The one gate for scopes. */
export function refusalFor(op: Operation, principal: McpPrincipal): ToolError | null {
  const scope = SCOPE_OF[op.meta.risk];
  if (!principal.scopes.has(scope)) {
    return op.type === "mutation" && !writesOn()
      ? WRITES_OFF
      : { code: "SCOPE", message: `This connection may not run ${op.meta.risk} operations.${tickTheBox(principal, scope)}` };
  }
  if (op.meta.data === "personal" && !principal.scopes.has("people")) {
    return {
      code: "PERSONAL_DATA",
      message:
        `${op.path} is about people, which this connection may not read or change.` +
        (principal.kind === "grant" ? tickTheBox(principal, "people") : " The person running Oxygen can allow it by starting it with MCP_LOCAL_PEOPLE=1."),
    };
  }
  // The club's own things have no event to go by. Reading them is what every member may.
  if (principal.kind === "grant" && principal.events && op.type === "mutation" && op.meta.risk !== "read" && !op.inEvent) {
    return { code: "EVENT_LIMIT", message: `This connection is limited to some events, and ${op.path} is about the whole of Oxygen. The user can do it in the app, or allow all events under Settings → Connected apps.` };
  }
  return null;
}

/** The refusal of an input with fields the operation does not have, or null. */
export function unknownFieldsRefusal(op: Operation, input: unknown): ToolError | null {
  if (!op.input) return null;
  const unknown = unknownFields(op.input, input, (value) => isReference(value) || isFile(value));
  if (unknown.length === 0) return null;
  const takesNoVersion = unknown.includes("baseVersion") ? ` ${op.path} does not check versions.` : "";
  return {
    code: "BAD_REQUEST",
    message: `The input has fields that ${op.path} does not take.${takesNoVersion} oxygen_describe shows what it takes.`,
    issues: unknown.slice(0, 20).map((path) => ({ path: path.slice(0, 200), message: "unknown field" })),
  };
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

/**
 * The tRPC context of an MCP call (docs/system/mcp.md §3).
 *
 * It is built from who the connection is and the event the call names, and from
 * nothing else: no request header reaches it, so an identity, kiosk key or node
 * secret sent along changes nothing.
 */
import { authMode, devIdentity, type AuthUser } from "../auth.js";
import { prisma, resolveEvent } from "../db.js";
import type { Context } from "../trpc.js";
import { localPeople, writesOn } from "./config.js";
import { connectionById, type Connection } from "./oauth/grants.js";

/** What a connection may do (docs/system/mcp.md §3.1). The caller's own rights apply on top. */
export type McpScope = "read" | "render" | "write" | "danger" | "admin" | "people";

/** Nobody signed in, because the instance asks nobody to (`AUTH_MODE` `off` or `dev`). */
export interface LocalPrincipal {
  kind: "local";
  scopes: ReadonlySet<McpScope>;
}

/** A signed-in connection, as its token found it. */
export interface GrantPrincipal extends Connection {
  kind: "grant";
}

/** Who a connection is. */
export type McpPrincipal = LocalPrincipal | GrantPrincipal;

/** Without a sign-in there is no box to tick: everything but people, unless `MCP_LOCAL_PEOPLE` ticks that. */
export function localPrincipal(): LocalPrincipal {
  const scopes: McpScope[] = ["read", "render", ...(writesOn() ? (["write", "danger", "admin"] as const) : [])];
  return { kind: "local", scopes: new Set(localPeople() ? [...scopes, "people"] : scopes) };
}

/** Whom the call log names, or null when nobody is signed in. */
export async function callerId(principal: McpPrincipal): Promise<string | null> {
  if (principal.kind === "grant") return principal.user.id;
  return authMode() === "dev" ? ((await devIdentity()).user?.id ?? null) : null;
}

/** The connection's id, for what it alone may use again: its files, codes and undo. */
export const grantIdOf = (principal: McpPrincipal): string | null => (principal.kind === "grant" ? principal.grantId : null);

/** The named event does not exist, or not for this caller. */
export class UnknownEventError extends Error {
  constructor(readonly nameId: string) {
    super(`There is no event "${nameId}". oxygen_events lists them; use the nameId.`);
    this.name = "UnknownEventError";
  }
}

/** The connection was ended or narrowed while a call of it ran. */
export class ConnectionEndedError extends Error {
  constructor() {
    super("The user has ended or changed this connection in Oxygen, or it is paused. Nothing more was done. Tell them; they can connect again.");
    this.name = "ConnectionEndedError";
  }
}

/** Whether a connection may still do all it could when the call began. */
const holdsAll = (now: Connection, then: Connection) =>
  [...then.scopes].every((scope) => now.scopes.has(scope)) && (now.events === null || (then.events !== null && [...then.events].every((id) => now.events!.has(id))));

export async function buildMcpContext(principal: McpPrincipal, eventNameId: string | null): Promise<Context> {
  const mode = authMode();
  let identityEmail: string | null = null;
  let user: AuthUser | null = null;
  let mcp: Context["mcp"] = null;
  if (principal.kind === "grant") {
    // Once per operation, so that a batch stops where its connection ends.
    const live = await connectionById(prisma(), principal.grantId);
    if (!live || !holdsAll(live, principal)) throw new ConnectionEndedError();
    // An admin's rights are only there when they ticked them for this connection.
    user = { ...live.user, isAdmin: live.scopes.has("admin") };
    identityEmail = user.email;
    mcp = { grantId: live.grantId, events: live.events };
  } else if (mode === "proxy") {
    throw new Error("a local MCP connection on an instance with sign-in");
  } else if (mode === "dev") {
    ({ identityEmail, user } = await devIdentity());
  }
  const event = eventNameId ? await resolveEvent(eventNameId) : null;
  if (eventNameId && (!event || (mcp?.events && !mcp.events.has(event.id)))) throw new UnknownEventError(eventNameId);
  return {
    event,
    syncSecret: null,
    peerNodeId: null,
    user,
    identityEmail,
    authEnabled: mode !== "off",
    authMode: mode,
    kioskKey: null,
    via: "mcp",
    mcp,
    nodeForward: null,
    forwardedCaps: null,
  };
}

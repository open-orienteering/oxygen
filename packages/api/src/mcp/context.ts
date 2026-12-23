/**
 * The tRPC context of an MCP call (docs/system/mcp.md §3).
 *
 * It is built from who the connection is and the event the call names, and from
 * nothing else: no request header reaches it, so an identity, kiosk key or node
 * secret sent along changes nothing.
 */
import { authMode, devIdentity } from "../auth.js";
import { resolveEvent } from "../db.js";
import type { Context } from "../trpc.js";

/** Who a connection is. A signed-in connection becomes a second kind (row Q6b). */
export interface McpPrincipal {
  /** The instance asks nobody to sign in (`AUTH_MODE` `off` or `dev`). */
  kind: "local";
  /** May use operations marked `personal`. */
  people: boolean;
}

/** The named event does not exist, or not for this caller. */
export class UnknownEventError extends Error {
  constructor(readonly nameId: string) {
    super(`There is no event "${nameId}". oxygen_events lists them; use the nameId.`);
    this.name = "UnknownEventError";
  }
}

export async function buildMcpContext(_principal: McpPrincipal, eventNameId: string | null): Promise<Context> {
  const event = eventNameId ? await resolveEvent(eventNameId) : null;
  if (eventNameId && !event) throw new UnknownEventError(eventNameId);
  const mode = authMode();
  if (mode === "proxy") throw new Error("a local MCP connection on an instance with sign-in");
  const { identityEmail, user } = mode === "dev" ? await devIdentity() : { identityEmail: null, user: null };
  return {
    event,
    syncSecret: null,
    peerNodeId: null,
    user,
    identityEmail,
    authEnabled: mode !== "off",
    authMode: mode,
    kioskKey: null,
    nodeForward: null,
    forwardedCaps: null,
  };
}

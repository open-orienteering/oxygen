/** When the MCP endpoint answers, from the environment (docs/system/mcp.md §2). */
import { authMode } from "../auth.js";
import { intSetting } from "../map-render-limits.js";
import { nodeRole } from "../sync/nodeIdentity.js";

export type McpState = { on: true } | { on: false; reason: "venue" | "proxy" | "disabled" };

const isOff = (value: string | undefined) => ["0", "off", "false", "no"].includes((value ?? "").trim().toLowerCase());
const isOn = (value: string | undefined) => ["1", "on", "true", "yes"].includes((value ?? "").trim().toLowerCase());

/**
 * On where the web app itself asks nobody to sign in. Behind a login proxy it
 * waits for its own sign-in, and a venue box for its own rules, whatever
 * `MCP_ENABLED` says.
 */
export function mcpState(): McpState {
  if (nodeRole() === "venue") return { on: false, reason: "venue" };
  if (authMode() === "proxy") return { on: false, reason: "proxy" };
  if (isOff(process.env.MCP_ENABLED)) return { on: false, reason: "disabled" };
  return { on: true };
}

export const OFF_REASONS: Record<Exclude<McpState, { on: true }>["reason"], string> = {
  venue: "A venue box does not serve MCP; use the cloud instance.",
  proxy: "Behind a login proxy (AUTH_MODE=proxy) MCP needs its own sign-in, which is not built yet.",
  disabled: "MCP_ENABLED turns it off.",
};

/** Hostnames of web pages that may call the endpoint, from `MCP_ALLOWED_ORIGINS`; none by default. */
export function allowedOriginHostnames(): string[] {
  return (process.env.MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

/** `MCP_WRITES=off` leaves the reads. */
export function writesOn(): boolean {
  return !isOff(process.env.MCP_WRITES);
}

/** How long the call log keeps a row (`MCP_LOG_DAYS`, 180). */
export function logDays(): number {
  return intSetting(process.env.MCP_LOG_DAYS, 180, 1);
}

/**
 * Whether a connection without a sign-in may use operations that name people.
 * On a signed-in connection this is a box its owner ticks; here it is a flag.
 */
export function localPeople(): boolean {
  return isOn(process.env.MCP_LOCAL_PEOPLE);
}

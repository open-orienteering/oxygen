/** What an instance admin sets for all connections, under Settings → Connected apps (docs/system/mcp.md §9.5). */
import { getSetting, setSetting } from "../../db.js";
import { intSetting } from "../../map-render-limits.js";

const PAUSED = "mcp.paused";
const WHO = "mcp.who_may_connect";

export type WhoMayConnect = "members" | "admins";
export interface ConnectionSettings {
  /** Nobody gets in, and no token is given out. */
  paused: boolean;
  whoMayConnect: WhoMayConnect;
}

/** How long another process may still go by the old values. */
const HOLDS_MS = 10_000;
let held: { until: number; value: Promise<ConnectionSettings> } | null = null;

async function read(): Promise<ConnectionSettings> {
  const [paused, who] = [await getSetting(PAUSED), await getSetting(WHO)];
  return { paused: paused === "1", whoMayConnect: who === "admins" ? "admins" : "members" };
}

export function connectionSettings(): Promise<ConnectionSettings> {
  if (!held || held.until <= Date.now()) {
    const value = read();
    held = { until: Date.now() + HOLDS_MS, value };
    value.catch(() => (held = null));
  }
  return held.value;
}

export async function saveConnectionSettings({ paused, whoMayConnect }: Partial<ConnectionSettings>): Promise<ConnectionSettings> {
  if (paused !== undefined) await setSetting(PAUSED, paused ? "1" : null);
  if (whoMayConnect) await setSetting(WHO, whoMayConnect === "admins" ? "admins" : null);
  held = null;
  return connectionSettings();
}

/** For how many days an approval holds; then its user signs in again (`MCP_REAPPROVE_DAYS`, 30). */
export const approvalDays = () => intSetting(process.env.MCP_REAPPROVE_DAYS, 30, 1);

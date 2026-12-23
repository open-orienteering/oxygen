/**
 * When every edit is previewed and confirmed (docs/system/mcp.md §6.3): on
 * the event's date at the venue, and while the event is checked out to
 * another node.
 */
import type { EventRef, PrismaClient } from "../db.js";
import { eventDayKey, todayAtEvent } from "../permissions.js";
import { getActiveLease } from "../sync/lease.js";
import { nodeId } from "../sync/nodeIdentity.js";

export type ConfirmReason = "eventDate" | "checkedOut";

export async function confirmationReasons(db: PrismaClient, event: EventRef, nowMs = Date.now()): Promise<ConfirmReason[]> {
  const why: ConfirmReason[] = [];
  if (event.date && eventDayKey(event.date) === todayAtEvent(event, nowMs)) why.push("eventDate");
  const lease = await getActiveLease(db, event.id);
  if (lease && lease.holderNodeId !== nodeId()) why.push("checkedOut");
  return why;
}

export const REASON_TEXT: Readonly<Record<ConfirmReason, string>> = {
  eventDate: "it is the event's date",
  checkedOut: "the event is checked out to a venue box",
};

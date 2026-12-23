/** When an edit over MCP needs a confirmation (docs/system/mcp.md §6.3). */
import { afterEach, expect, it, vi } from "vitest";
import type { EventRef, PrismaClient } from "../db.js";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";
const { confirmationReasons } = await import("../mcp/race-day.js");

const event = (date: string | undefined, timeZone = "Europe/Stockholm"): EventRef => ({
  id: 1n,
  nameId: "x",
  zeroTime: 0,
  timeZone,
  date: date ? new Date(`${date}T00:00:00Z`) : undefined,
});
const heldBy = (holderNodeId: string | null) =>
  ({ eventLease: { findFirst: async () => (holderNodeId ? { id: 1n, holderNodeId } : null) } }) as unknown as PrismaClient;

afterEach(() => vi.unstubAllEnvs());

it("on the event's date at the venue, not the server's", async () => {
  const lateEvening = Date.parse("2026-05-09T22:30:00Z"); // 00:30 on the 10th in Stockholm
  expect(await confirmationReasons(heldBy(null), event("2026-05-10"), lateEvening)).toEqual(["eventDate"]);
  expect(await confirmationReasons(heldBy(null), event("2026-05-09"), lateEvening)).toEqual([]);
  expect(await confirmationReasons(heldBy(null), event("2026-05-09", "America/New_York"), lateEvening)).toEqual(["eventDate"]);
  expect(await confirmationReasons(heldBy(null), event(undefined), lateEvening)).toEqual([]);
});

it("while another node holds the event, and not while this one does", async () => {
  vi.stubEnv("NODE_ID", "cloud");
  expect(await confirmationReasons(heldBy("venue-1"), event("2020-01-01"))).toEqual(["checkedOut"]);
  expect(await confirmationReasons(heldBy("cloud"), event("2020-01-01"))).toEqual([]);
});

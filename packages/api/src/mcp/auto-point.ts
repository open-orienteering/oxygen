/**
 * A restore point before an MCP client's edits (docs/system/restore-points.md
 * §2.4), so that what a session did can be taken back in one step.
 */
import type { PrismaClient } from "../db.js";
import { takePoint, type PointRef } from "../restore-points/take.js";
import type { Operation } from "./registry.js";

/** The routers whose edits change what a point holds. */
export const HELD_AREAS: ReadonlySet<string> = new Set(["class", "control", "course", "courseMap", "courseObject", "graphics", "layout", "legRoute", "pageObject"]);

const APART_MS = 15 * 60_000;
/** More edits than this at once are worth a point of their own. */
const FEW_CALLS = 5;

export interface EditSession {
  /** The edits about to run that change what a point holds. */
  operations: readonly Pick<Operation, "path" | "meta">[];
  /** When this connection last edited the event through MCP. */
  lastEditAt: Date | null;
  newestPointAt: Date | null;
}

/** A session's first edit, a large batch, or something destructive. */
export function pointDue({ operations, lastEditAt, newestPointAt }: EditSession, now: Date): boolean {
  if (operations.length === 0) return false;
  const past = (at: Date | null) => at === null || now.getTime() - at.getTime() >= APART_MS;
  return past(lastEditAt) || operations.some(({ meta }) => meta.risk === "destructive") || (operations.length > FEW_CALLS && past(newestPointAt));
}

interface Editor {
  event: { id: bigint; nameId: string };
  userId: string | null;
  grantId: string | null;
  clientName: string;
}

/** The point that `operations` can be taken back to, when one is due; it is the newest when that holds the same state. */
export async function pointBefore(db: PrismaClient, { event, userId, grantId, clientName }: Editor, operations: readonly Operation[], now = new Date()): Promise<PointRef | null> {
  const held = operations.filter(({ path }) => HELD_AREAS.has(path.split(".")[0]));
  if (held.length === 0) return null;
  const [lastEdit, newest] = await Promise.all([
    db.mcpCall.findFirst({
      where: { eventNameId: event.nameId, grantId, ...(grantId ? {} : { userId, clientName }), risk: { in: ["write", "destructive"] }, outcome: { in: ["ok", "started"] } },
      orderBy: { at: "desc" },
      select: { at: true },
    }),
    db.restorePoint.findFirst({ where: { eventId: event.id }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
  ]);
  if (!pointDue({ operations: held, lastEditAt: lastEdit?.at ?? null, newestPointAt: newest?.createdAt ?? null }, now)) return null;
  return takePoint(db, event.id, { kind: "auto", createdBy: userId, via: "mcp" });
}

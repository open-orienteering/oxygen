/**
 * Field marks (docs/course-editor.md §9 "Field tasks"; slice L, row L1): a control put out in the forest or
 * collected. One append-only `control_field_marks` row per tap or GPS mark; the state per control is computed by
 * `fieldMarkStates` (@oxygen/shared) from the newest rows. Cloud-owned (`fieldMark.` is forwarded from a venue
 * box), not journaled, not lease-guarded: putting out on race morning and collecting after the race happen while
 * the event is checked out.
 */

import { TRPCError } from "@trpc/server";
import { fieldMarkStates, type FieldMarkKind, type FieldMarkRow, type FieldMarkState, type FieldMarkVia } from "@oxygen/shared";
import type { PrismaClient } from "./generated/prisma/client.js";
import { publicControlId } from "./control-id.js";

/** How far back a device's time may lie (a mark kept offline for a day), and ahead (clock skew). */
export const MARK_PAST_MS = 24 * 60 * 60 * 1000;
export const MARK_FUTURE_MS = 60 * 1000;

/** The device's time, clamped to [now − 24 h, now + 1 min]. */
export function clampMarkedAt(at: Date, now: Date): Date {
  const t = at.getTime();
  if (!Number.isFinite(t)) return now;
  return new Date(Math.min(now.getTime() + MARK_FUTURE_MS, Math.max(now.getTime() - MARK_PAST_MS, t)));
}

/** The event's state per control (only controls with a mark set), keyed by the control's public id. */
export async function listFieldMarks(db: PrismaClient, eventId: bigint): Promise<FieldMarkState[]> {
  const rows = await db.controlFieldMark.findMany({
    where: { eventId, control: { removed: false } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { mark: true, isSet: true, markedAt: true, markedBy: true, via: true, control: { select: { codes: true, seq: true } } },
  });
  return fieldMarkStates(rows.map((r): FieldMarkRow => ({
    controlId: publicControlId(r.control),
    mark: r.mark as FieldMarkKind,
    isSet: r.isSet,
    at: r.markedAt.toISOString(),
    via: r.via as FieldMarkVia,
    by: r.markedBy,
  })));
}

export interface SetFieldMarkInput {
  id: string;
  /** The control's database id (the router resolves the public id). */
  controlUuid: string;
  publicId: number;
  mark: FieldMarkKind;
  on: boolean;
  at: Date;
  via: FieldMarkVia;
  fix?: { lat: number; lng: number; accuracyM: number; distanceM: number } | null;
}

/**
 * Inserts the mark (a replayed op id inserts nothing) and returns the control's state. A replayed id of another
 * control or event is refused: an op id names one write.
 */
export async function setFieldMark(db: PrismaClient, eventId: bigint, by: string | null, input: SetFieldMarkInput, now = new Date()): Promise<FieldMarkState> {
  const inserted = await db.$executeRaw`
    INSERT INTO "oxygen"."control_field_marks" ("id", "event_id", "control_id", "mark", "is_set", "marked_at", "marked_by", "via", "fix")
    VALUES (${input.id}::uuid, ${eventId}, ${input.controlUuid}::uuid, ${input.mark}, ${input.on}, ${clampMarkedAt(input.at, now)},
            ${by}::uuid, ${input.via}, ${input.fix ? JSON.stringify(input.fix) : null}::jsonb)
    ON CONFLICT ("id") DO NOTHING`;
  if (inserted === 0) {
    const prior = await db.controlFieldMark.findUnique({ where: { id: input.id }, select: { eventId: true, controlId: true, mark: true } });
    if (!prior || prior.eventId !== eventId || prior.controlId !== input.controlUuid || prior.mark !== input.mark) {
      throw new TRPCError({ code: "CONFLICT", message: "This op id names another mark" });
    }
  }
  const rows = await db.controlFieldMark.findMany({
    where: { eventId, controlId: input.controlUuid },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { mark: true, isSet: true, markedAt: true, markedBy: true, via: true },
  });
  const [state] = fieldMarkStates(rows.map((r) => ({
    controlId: input.publicId, mark: r.mark as FieldMarkKind, isSet: r.isSet, at: r.markedAt.toISOString(), via: r.via as FieldMarkVia, by: r.markedBy,
  })));
  return state ?? { controlId: input.publicId, out: null, collected: null };
}

import { createSocket } from "node:dgram";
import { z } from "zod";
import { firstCode, lowestFreeStartCode, publicControlId } from "../control-id.js";
import { TRPCError } from "@trpc/server";
import { router, coursesViewProcedure, coursesEditProcedure, coursesEditRaceProcedure, coursesEditOrReviewRaceProcedure, coursesReviewRaceProcedure, raceOperateProcedure, raceOperateRaceProcedure } from "../trpc.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import {
  controlStatusToValue,
  valueToControlStatus,
  runnerStatusToValue,
} from "../statusConvert.js";
import type {
  ControlInfo,
  ControlKind,
  ControlDetail,
  ControlConfig,
  ControlDescription,
  ControlUnit as ControlUnitDto,
} from "@oxygen/shared";
import { lastWriter } from "../course-presence.js";
import { uuidv7 } from "uuidv7";
import { toAbsolute, toRelative, hasTime } from "../timeConvert.js";
import { appendJournal } from "../journalEmit.js";
import { emitControlUpserted, emitCourseUpserted } from "../referenceJournal.js";
import { Prisma as PrismaNs } from "../generated/prisma/client.js";
import { loadEventCrs } from "../event-crs.js";
import { loadEventMapObjects } from "../event-map-objects.js";
import { describeAt, descriptionsEqual, suggestDescriptions } from "../description-autodetect.js";
import { mapMmToWgs84 } from "../map-projection.js";
import { rebuildCourseLengths } from "../course-geometry.js";
import { course as courseShared } from "@oxygen/shared";
import {
  coursesNamingInStructure,
  persistStructure,
  siteUseInStructures,
  remirrorStoredStructures,
  rewriteStructureFromColumns,
} from "../course-structure.js";
import { emitVariantSync, mergeSyncs, rootStructureOf, syncVariants, type VariantSync } from "../course-variants.js";
import {
  baseVersionSchema,
  basePayload,
  controlFieldsDiff,
  lockControlVersion,
  versionConflict,
} from "../version-conflict.js";
import { currentActorId } from "../auth.js";

// ─── SNTP client (used by control.serverTime) ──────────────────────

/** NTP epoch is 1900-01-01; Unix epoch is 1970-01-01. */
const NTP_UNIX_EPOCH_DELTA_SEC = 2208988800;

/** Decode an 8-byte NTP timestamp at `offset` into a Unix ms value. */
function readNtpTimestampMs(buf: Buffer, offset: number): number {
  const seconds = buf.readUInt32BE(offset);
  const fraction = buf.readUInt32BE(offset + 4);
  // Convert NTP seconds → Unix seconds, then add fractional component
  // (fraction is /2^32 of a second).
  return (seconds - NTP_UNIX_EPOCH_DELTA_SEC) * 1000 + (fraction / 0x1_0000_0000) * 1000;
}

/**
 * Issue one SNTPv4 query to `host:123` and return offset + RTT.
 *
 * Offset formula (RFC 5905 §8): ((T2 - T1) + (T3 - T4)) / 2 where
 *   T1 = client send time, T2 = server receive, T3 = server transmit,
 *   T4 = client receive. A POSITIVE offset means local clock is BEHIND
 *   the server; we flip the sign at the caller so a positive drift
 *   means local is AHEAD (matches the user-visible "drift: +N ms" UI).
 */
async function sntpQuery(host: string, timeoutMs: number): Promise<{
  driftMs: number;
  rttMs: number;
} | null> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const packet = Buffer.alloc(48);
    // LI=0 (no warning), VN=4, Mode=3 (client) → 0x23
    packet[0] = 0x23;

    let settled = false;
    const settle = (value: { driftMs: number; rttMs: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.close();
      resolve(value);
    };

    const timer = setTimeout(() => settle(null), timeoutMs);
    socket.on("error", () => settle(null));
    socket.on("message", (msg) => {
      const t4 = Date.now();
      if (msg.length < 48) return settle(null);
      const buf = Buffer.from(msg);
      const t2 = readNtpTimestampMs(buf, 32); // server receive
      const t3 = readNtpTimestampMs(buf, 40); // server transmit
      // (t2 - t1) + (t3 - t4) / 2 — but flip the sign so positive = local ahead
      const localOffsetMs = -((t2 - t1) + (t3 - t4)) / 2;
      const rttMs = (t4 - t1) - (t3 - t2);
      settle({ driftMs: localOffsetMs, rttMs: Math.max(0, rttMs) });
    });

    const t1 = Date.now();
    socket.send(packet, 123, host, (err) => {
      if (err) settle(null);
    });
  });
}

/**
 * Measure local clock drift against a public NTP server. Takes 4 samples
 * against `pool.ntp.org`, keeps the one with the lowest RTT (symmetric
 * delay = most accurate offset), and returns the result. Falls through
 * to {null, null} when all samples fail (UDP/123 blocked, offline).
 */
async function measureNtpDrift(): Promise<{
  driftMs: number | null;
  sourceLabel: string | null;
}> {
  const SAMPLES = 4;
  const PER_SAMPLE_TIMEOUT_MS = 1500;
  const samples: { rttMs: number; driftMs: number }[] = [];

  for (let i = 0; i < SAMPLES; i++) {
    const result = await sntpQuery("pool.ntp.org", PER_SAMPLE_TIMEOUT_MS);
    if (result) samples.push(result);
  }

  if (samples.length === 0) {
    return { driftMs: null, sourceLabel: null };
  }
  // Lowest-RTT sample wins. Tie-break by smaller |drift| for determinism.
  const best = samples.reduce((a, b) =>
    b.rttMs < a.rttMs || (b.rttMs === a.rttMs && Math.abs(b.driftMs) < Math.abs(a.driftMs))
      ? b
      : a,
  );
  return {
    driftMs: Math.round(best.driftMs),
    sourceLabel: `pool.ntp.org (best of ${samples.length}, RTT ${Math.round(best.rttMs)}ms)`,
  };
}

/**
 * Resolve a control by its user-facing numeric identifier.
 *
 * Controls are addressed by their punch code (e.g. 50, 100, 150) — the same
 * value runners see on the map. The page exposes the code as `id` in URLs
 * (`?control=50`) and table keys, so all mutation endpoints accept it too.
 * Falls back to per-event seq for legacy / non-coded controls (start /
 * finish punches stored without a numeric code).
 */
export async function getControlByCode(
  db: PrismaClient,
  eventId: bigint,
  code: number,
) {
  const codeStr = String(code);
  const c = await db.control.findFirst({
    where: {
      eventId,
      removed: false,
      OR: [
        { codes: codeStr },
        { codes: { startsWith: `${codeStr};` } },
        { codes: { contains: `;${codeStr};` } },
        { codes: { endsWith: `;${codeStr}` } },
      ],
    },
  });
  if (c) return c;
  // Fallback: treat the input as a seq for controls without a code.
  const bySeq = await db.control.findFirst({
    where: { eventId, seq: code, removed: false },
  });
  if (!bySeq) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Control ${code} not found`,
    });
  }
  return bySeq;
}

/**
 * Ids of every course whose geometry depends on a control: courses that
 * visit it via `course_controls`, plus — for start/finish controls —
 * courses that reference it by role (startName / finishControlId, or by
 * the lowest-seq default when unset, mirroring rebuildCourseLengths).
 * Used by control.update (position moves) and control.delete (cascade).
 */
async function courseIdsUsingControl(
  tx: PrismaNs.TransactionClient,
  eventId: bigint,
  c: { id: string; name: string; status: string },
): Promise<string[]> {
  const ccs = await tx.courseControl.findMany({
    where: {
      controlId: c.id,
      course: { eventId, removed: false },
    },
    select: { courseId: true },
  });
  // Start/finish controls don't appear in course_controls — they are
  // referenced by startName / finishControlId (with a lowest-seq
  // fallback).
  let asStartOrFinish: Array<{ id: string }> = [];
  if (c.status === "start" || c.status === "finish") {
    const peers = await tx.control.findMany({
      where: { eventId, removed: false, status: c.status },
      orderBy: { seq: "asc" },
      select: { id: true },
    });
    const isDefault = peers[0]?.id === c.id;
    asStartOrFinish = await tx.course.findMany({
      where: {
        eventId,
        removed: false,
        ...(c.status === "start"
          ? {
              firstAsStart: false,
              OR: [
                ...(c.name ? [{ startName: c.name }] : []),
                ...(isDefault ? [{ startName: "" }] : []),
              ],
            }
          : {
              lastAsFinish: false,
              OR: [
                { finishControlId: c.id },
                ...(isDefault ? [{ finishControlId: null }] : []),
              ],
            }),
      },
      select: { id: true },
    });
  }
  return [
    ...new Set([
      ...ccs.map((cc) => cc.courseId),
      ...asStartOrFinish.map((co) => co.id),
    ]),
  ];
}

/**
 * The courses that a control's delete touches, while the control still counts
 * as live. `naming`: those that have it in their sequence or structure (a
 * start, finish or crossing point included) and are rewritten, deleted ones
 * too. `using`: those whose geometry depends on it.
 */
async function coursesOfDeletedControl(
  db: PrismaNs.TransactionClient,
  eventId: bigint,
  c: { id: string; name: string; status: string },
): Promise<{ using: string[]; naming: Set<string> }> {
  const using = await courseIdsUsingControl(db, eventId, c);
  const inSequence = await db.courseControl.findMany({ where: { controlId: c.id }, select: { courseId: true } });
  const inStructure = await coursesNamingInStructure(db, eventId, c.id);
  return { using, naming: new Set([...inSequence.map(({ courseId }) => courseId), ...inStructure]) };
}

export { publicControlId };

/**
 * Station battery reading in millivolts.
 *
 * SI stations report volts (`(raw * 5) / 65536`, so at most ~5 V), and
 * `control_units.battery_voltage_mv` is an INT. The range makes the
 * volts-vs-millivolts mistake fail loudly at the boundary instead of
 * storing a nonsense value.
 */
const batteryMvSchema = z.number().int().min(500).max(10_000).optional();

/**
 * IOF control description input ({ c, d, g, s, f } in the OCAD text
 * encoding — see `ControlDescription` in @oxygen/shared).
 */
const controlDescriptionSchema = z.object({
  c: z.string().max(20).describe("Column C, which of several alike, such as 0.201").optional(),
  d: z.string().max(20).describe("Column D, the feature, such as 2.004 for a boulder").optional(),
  e: z.string().max(20).describe("Column E, its appearance or the second feature").optional(),
  g: z.string().max(20).describe("Column G, where the flag stands, such as 11.101 for the north side").optional(),
  s: z.string().max(20).describe("The size as text, such as 1,5 or 2x3").optional(),
  f: z.string().max(20).describe("Column F, a crossing, junction or bend: 10.x").optional(),
  h: z.string().max(20).describe("Column H, other information: 12.x").optional(),
});

async function autoDescribeAt(
  db: PrismaClient,
  eventId: bigint,
  x: number,
  y: number,
): Promise<ControlDescription | null> {
  if (x === 0 && y === 0) return null;
  try {
    const objects = await loadEventMapObjects(db, eventId);
    if (!objects || objects.length === 0) return null;
    return describeAt(objects, x, y);
  } catch {
    return null;
  }
}

/**
 * Was this control's description produced by the autodetect at its
 * current position and never touched since? Then a move may replace it
 * with the suggestion for the new spot; a hand-edited description is
 * left alone (the editor offers the new suggestion in the menu instead).
 */
async function isUntouchedAutoDescription(
  db: PrismaClient,
  eventId: bigint,
  control: { xpos: number; ypos: number; description: unknown },
): Promise<boolean> {
  const current = control.description as ControlDescription | null;
  if (!current) return true;
  const auto = await autoDescribeAt(db, eventId, control.xpos, control.ypos);
  return descriptionsEqual(auto, current);
}

/** Read the JSONB description column into the shared DTO type. */
function descriptionDto(row: { description: unknown }): ControlDescription | null {
  return (row.description as ControlDescription | null) ?? null;
}

/** The D0 site fields of `ControlInfo` (docs/course-layer.md §6–7). */
function siteFieldsDto(row: {
  kind: string;
  status: string;
  circleGaps: unknown;
  notes: string;
  checkedAt: Date | null;
  version: bigint;
}): Pick<ControlInfo, "kind" | "circleGaps" | "notes" | "checkedAt" | "version"> {
  return {
    kind: siteKind(row),
    circleGaps: (row.circleGaps as ControlInfo["circleGaps"] | null) ?? [],
    notes: row.notes,
    checkedAt: row.checkedAt ? row.checkedAt.toISOString() : null,
    version: row.version.toString(),
  };
}

/** A site's kind: the column, with `status` 4 / 5 for rows the API has not rewritten yet. */
function siteKind(row: { kind: string; status: string }): ControlKind {
  if (row.kind !== "control") return row.kind as ControlKind;
  return row.status === "start" || row.status === "finish" ? row.status : "control";
}

/** A Prisma client or an interactive transaction's client. */
type Db = PrismaClient | PrismaNs.TransactionClient;

/** `codes` filters matching a row that holds `n` as any of its `;`-separated codes. */
function codesHolding(n: number) {
  return [
    { codes: String(n) },
    { codes: { startsWith: `${n};` } },
    { codes: { contains: `;${n};` } },
    { codes: { endsWith: `;${n}` } },
  ];
}

/**
 * Who already holds `n` as a public id in the event (course-layer.md §6.3,
 * F32): a live row with `n` among its codes, or a live row without a numeric
 * code whose seq is `n` (a legacy code-less start is addressed by its seq).
 * Null when `n` is free.
 */
export async function codeHolder(db: Db, eventId: bigint, n: number, exceptId?: string): Promise<{ bySeq: boolean } | null> {
  const notSelf = exceptId ? { id: { not: exceptId } } : {};
  const byCode = await db.control.findFirst({
    where: { eventId, removed: false, ...notSelf, OR: codesHolding(n) },
    select: { id: true },
  });
  if (byCode) return { bySeq: false };
  const bySeq = await db.control.findFirst({ where: { eventId, removed: false, seq: n, ...notSelf }, select: { codes: true } });
  return bySeq && firstCode(bySeq.codes) === 0 ? { bySeq: true } : null;
}

/** Refuse a code another live row holds (`CONFLICT`): by its codes or, code-less, by its seq. */
async function assertCodeFree(db: Db, eventId: bigint, n: number, exceptId?: string): Promise<void> {
  const holder = await codeHolder(db, eventId, n, exceptId);
  if (!holder) return;
  throw new TRPCError({
    code: "CONFLICT",
    message: holder.bySeq ? `Control ${n} already exists (seq)` : `Control with code ${n} already exists`,
  });
}

/**
 * The code a start or finish written without one takes (course-layer.md §6.3,
 * F32): the lowest free in 3–10, then 11–30 — free of every live row's codes
 * and of the seq of every live row without a numeric code. Call inside the
 * write's transaction: the per-event advisory lock (released at commit)
 * serialises allocations, so parallel creates take distinct codes.
 * `PRECONDITION_FAILED` `START_FINISH_CODES_EXHAUSTED` when 3–30 are held.
 */
export async function allocateStartFinishCode(tx: PrismaNs.TransactionClient, eventId: bigint): Promise<number> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`control-codes:${eventId}`}))`;
  const rows = await tx.control.findMany({ where: { eventId, removed: false }, select: { codes: true, seq: true } });
  const held = new Set<number>();
  for (const r of rows) {
    const parts = r.codes.split(";").map((p) => parseInt(p.trim(), 10)).filter((n) => Number.isFinite(n) && n > 0);
    if (firstCode(r.codes) === 0) held.add(r.seq);
    for (const n of parts) held.add(n);
  }
  const code = lowestFreeStartCode(held);
  if (code === null) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "START_FINISH_CODES_EXHAUSTED: codes 3–30 are all in use; give the start or finish a code",
    });
  }
  return code;
}

/**
 * Kinds created without a given punch code, and their names ("Start N" /
 * "Mål N" as the importers; crossing and map-issue points by the same rule,
 * course-layer.md §6.3). Crossing and map-issue points stay code-less
 * (addressed by seq, above MARK_SEQ_BASE); a start or finish takes the lowest
 * free code in 3–30 since F32 (`allocateStartFinishCode`).
 */
const AUTO_NAMES: Partial<Record<ControlKind, string>> = {
  start: "Start",
  finish: "Mål",
  crossing_point: "Passeringspunkt",
  map_issue: "Kartutdelning",
};

/**
 * Code-less crossing and map-issue points take a seq above this (course-layer.md
 * §6.3): their public id (`publicControlId`, the seq without a code) stays clear
 * of every punch code (SI codes end at 1023), where an allocated seq would meet
 * one (`uuidsOfPublicIds` resolves codes first).
 */
export const MARK_SEQ_BASE = 10_000;

/** Kinds that are never structure items (the slice-F split; course-layer.md §10.3). */
const NON_ITEM_KINDS: ReadonlySet<ControlKind> = new Set(["crossing_point", "map_issue"]);

/**
 * A kind change that would leave a stored structure invalid is refused, not
 * pruned (course-layer.md §6.3): a site that is an item cannot become a
 * crossing or map-issue point (`SITE_KIND_NOT_ITEM`), a crossing point a
 * leg runs through cannot become another kind (`CROSSING_KIND`), a site in
 * a variation's alternative cannot become a map exchange
 * (`VARIATION_CROSSES_EXCHANGE`).
 */
async function assertKindChangeAllowed(
  tx: PrismaNs.TransactionClient,
  eventId: bigint,
  c: { id: string; name: string; status: string; kind: string },
  kind: ControlKind,
): Promise<void> {
  const current = siteKind(c);
  if (kind === current) return;
  const use = await siteUseInStructures(tx, eventId, c.id);
  if (NON_ITEM_KINDS.has(kind)) {
    const columns = await courseIdsUsingControl(tx, eventId, c);
    if (use.asItem.length > 0 || columns.length > 0) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "SITE_KIND_NOT_ITEM: the control is on a course" });
    }
  }
  if (current === "crossing_point" && use.asCrossing.length > 0) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "CROSSING_KIND: a leg runs through the crossing point" });
  }
  if (kind === "map_exchange" && use.inGroup.length > 0) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "VARIATION_CROSSES_EXCHANGE: the control is in a variation" });
  }
}

/**
 * `kind` and `status` 4 / 5 kept in sync for one release (08 §4.8): the
 * columns to write when an update sets either.
 */
function kindStatusWrite(
  current: { kind: string; status: string },
  input: { kind?: ControlKind; status?: number },
): { kind?: ControlKind; status?: ReturnType<typeof valueToControlStatus> } {
  if (input.kind !== undefined) {
    const out: { kind: ControlKind; status?: ReturnType<typeof valueToControlStatus> } = { kind: input.kind };
    if (input.kind === "start" || input.kind === "finish") out.status = input.kind;
    else if (current.status === "start" || current.status === "finish") out.status = "ok";
    if (input.status !== undefined && out.status === undefined) out.status = valueToControlStatus(input.status);
    return out;
  }
  if (input.status !== undefined) {
    const status = valueToControlStatus(input.status);
    if (status === "start" || status === "finish") return { status, kind: status };
    return siteKind(current) === "start" || siteKind(current) === "finish" ? { status, kind: "control" } : { status };
  }
  return {};
}

/** Control fields `differing` names on a conflict, read from a row or a journal payload. */
function conflictFields(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    checkedAt: row.checkedAt instanceof Date ? row.checkedAt.toISOString() : (row.checkedAt ?? null),
  };
}

/**
 * Derive WGS84 lat/lng from a paper-mm position via the event map's CRS.
 * Returns nulls when there is no map, the grid is unsupported, or the
 * position is the "unplaced" origin — `course.controlCoordinates` keeps
 * its on-the-fly conversion as a fallback for the null case.
 */
async function positionToWgs84(
  db: Parameters<typeof loadEventCrs>[0],
  eventId: bigint,
  xpos: number,
  ypos: number,
): Promise<{ lat: number | null; lng: number | null }> {
  if (xpos === 0 && ypos === 0) return { lat: null, lng: null };
  const crs = await loadEventCrs(db, eventId);
  if (!crs) return { lat: null, lng: null };
  const wgs = mapMmToWgs84(xpos, ypos, crs);
  return wgs ? { lat: wgs.lat, lng: wgs.lng } : { lat: null, lng: null };
}

function unitToDto(u: {
  stationSerial: number;
  lastProgrammedCode: number | null;
  batteryVoltageMv: number | null;
  batteryLow: boolean;
  checkedAt: Date | null;
  memoryClearedAt: Date | null;
  firmwareVersion: string | null;
  modelId: number | null;
  modelName: string | null;
  srrCfg: boolean;
  lastSeenAt: Date | null;
}): ControlUnitDto {
  return {
    stationSerial: u.stationSerial,
    lastProgrammedCode: u.lastProgrammedCode,
    batteryVoltage: u.batteryVoltageMv != null ? u.batteryVoltageMv / 1000 : null,
    batteryLow: u.batteryLow,
    checkedAt: u.checkedAt?.toISOString() ?? null,
    memoryClearedAt: u.memoryClearedAt?.toISOString() ?? null,
    firmwareVersion: u.firmwareVersion,
    modelId: u.modelId,
    modelName: u.modelName,
    srrCfg: u.srrCfg,
    lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
  };
}

function aggregateConfig(
  units: ControlUnitDto[],
  radioType: string,
  airPlus: string,
  autosendMode: string,
): ControlConfig | null {
  // Aggregate per-unit telemetry (battery, last-checked, last-cleared).
  // Only present once at least one station has been programmed against
  // this control — otherwise these fall back to null.
  const voltages = units.map((u) => u.batteryVoltage).filter((v): v is number => v != null);
  const batteryVoltage = voltages.length ? Math.min(...voltages) : null;
  const batteryLow = units.some((u) => u.batteryLow);
  const checkedAt = units
    .map((u) => u.checkedAt)
    .filter((d): d is string => !!d)
    .sort()
    .at(-1) ?? null;
  const memoryClearedAt = units
    .map((u) => u.memoryClearedAt)
    .filter((d): d is string => !!d)
    .sort()
    .at(-1) ?? null;
  // `radioType`, `airPlus`, `autosendMode` are persisted on the control
  // row itself, not the unit — return them even when no unit exists yet
  // so a freshly-created control's dropdowns reflect the saved values.
  return {
    radioType: radioType as ControlConfig["radioType"],
    airPlus: airPlus as ControlConfig["airPlus"],
    autosendMode: autosendMode as ControlConfig["autosendMode"],
    batteryVoltage,
    batteryLow,
    checkedAt,
    memoryClearedAt,
  };
}

/**
 * A backup unit's clock time (absolute ds) as a stored punch time. Units
 * punch whole seconds and ZeroTime is on the hour, so a punch at exactly
 * ZeroTime is likely; it is kept one tenth later instead of becoming relative
 * 0, "no time" (RES-08).
 */
function backupRelative(absoluteDs: number, zeroTime: number): number {
  const rel = toRelative(absoluteDs, zeroTime);
  return rel === 0 && absoluteDs > 0 ? 1 : rel;
}

/** Lock the control row and refuse a stale `baseVersion` (docs/course-layer.md §7). No-op without one. */
async function assertControlVersion(
  tx: PrismaNs.TransactionClient,
  eventId: bigint,
  controlUuid: string,
  baseVersion: string | undefined,
): Promise<void> {
  if (baseVersion === undefined) return;
  const now = await lockControlVersion(tx, controlUuid);
  if (now === BigInt(baseVersion)) return;
  const row = await tx.control.findUniqueOrThrow({ where: { id: controlUuid } });
  const base = await basePayload(tx, eventId, "control.upserted", controlUuid, baseVersion);
  throw versionConflict({
    kind: "control",
    id: publicControlId(row),
    version: now.toString(),
    current: {
      id: publicControlId(row),
      name: row.name,
      codes: row.codes,
      status: controlStatusToValue(row.status),
      xpos: row.xpos,
      ypos: row.ypos,
      description: descriptionDto(row),
      ...siteFieldsDto(row),
    },
    differing: base
      ? controlFieldsDiff(conflictFields(base.fields), conflictFields(row as unknown as Record<string, unknown>))
      : null,
  });
}

export const controlRouter = router({
  list: coursesViewProcedure
    .meta({
      mcp: {
        summary: "Lists the event's controls with codes, name, kind, status, description, notes and SI units",
        description:
          "`id` is the first punch code, or the control's own number when it has no code. Where the controls are is in course.controlCoordinates.",
        risk: "read",
      },
    })
    .query(async ({ ctx }): Promise<ControlInfo[]> => {
    const eventId = ctx.event.id;
    const controls = await ctx.db.control.findMany({
      where: { eventId, removed: false },
      orderBy: { seq: "asc" },
    });
    const units = await ctx.db.controlUnit.findMany({ where: { eventId } });
    const unitsByControl = new Map<string, typeof units>();
    for (const u of units) {
      if (!u.controlId) continue;
      const arr = unitsByControl.get(u.controlId) ?? [];
      arr.push(u);
      unitsByControl.set(u.controlId, arr);
    }

    // For each control, the number of runners on courses that include it.
    const ccs = await ctx.db.courseControl.findMany({
      select: { controlId: true, courseId: true },
    });
    const coursesByControl = new Map<string, Set<string>>();
    for (const cc of ccs) {
      const set = coursesByControl.get(cc.controlId) ?? new Set();
      set.add(cc.courseId);
      coursesByControl.set(cc.controlId, set);
    }
    const runnerCountByCourse = await ctx.db.class.findMany({
      where: { eventId, removed: false, courseId: { not: null } },
      select: { id: true, courseId: true },
    });
    const courseToClasses = new Map<string, Set<string>>();
    for (const cls of runnerCountByCourse) {
      if (!cls.courseId) continue;
      const set = courseToClasses.get(cls.courseId) ?? new Set();
      set.add(cls.id);
      courseToClasses.set(cls.courseId, set);
    }
    const allClassIds = [...new Set(runnerCountByCourse.map((c) => c.id))];
    const runnerCounts = allClassIds.length
      ? await ctx.db.runner.groupBy({
          by: ["classId"],
          _count: { classId: true },
          where: {
            eventId,
            removed: false,
            classId: { in: allClassIds },
          },
        })
      : [];
    const runnerCountByClass = new Map<string, number>(
      runnerCounts.map((rc) => [rc.classId ?? "", rc._count.classId]),
    );

    return controls.map((c): ControlInfo => {
      const u = (unitsByControl.get(c.id) ?? []).map(unitToDto);
      const courseSet = coursesByControl.get(c.id) ?? new Set();
      let runners = 0;
      for (const courseId of courseSet) {
        const classes = courseToClasses.get(courseId) ?? new Set();
        for (const clsId of classes) {
          runners += runnerCountByClass.get(clsId) ?? 0;
        }
      }
      return {
        id: publicControlId(c),
        name: c.name,
        codes: c.codes,
        status: controlStatusToValue(c.status),
        timeAdjust: c.timeAdjust,
        minTime: c.minTime,
        runnerCount: runners,
        config: aggregateConfig(u, c.radioType, c.airPlus, c.autosendMode),
        units: u,
        description: descriptionDto(c),
        ...siteFieldsDto(c),
      };
    });
  }),

  getById: coursesViewProcedure
    .meta({ mcp: { hidden: "Overlaps control.list and control.detail and counts removed courses." } })
    .input(z.object({ id: z.number().int() }))
    .query(async ({ ctx, input }): Promise<ControlDetail> => {
      const c = await getControlByCode(ctx.db, ctx.event.id, input.id);
      const units = await ctx.db.controlUnit.findMany({
        where: { eventId: ctx.event.id, controlId: c.id },
      });
      const u = units.map(unitToDto);
      const ccs = await ctx.db.courseControl.findMany({
        where: { controlId: c.id },
        include: { course: { select: { id: true, seq: true, name: true } } },
      });
      const courseOccurrences = new Map<string, { seq: number; name: string; count: number }>();
      for (const cc of ccs) {
        const existing = courseOccurrences.get(cc.course.id);
        if (existing) existing.count++;
        else
          courseOccurrences.set(cc.course.id, {
            seq: cc.course.seq,
            name: cc.course.name,
            count: 1,
          });
      }
      const courses = await Promise.all(
        [...courseOccurrences.entries()].map(async ([courseId, info]) => {
          const classes = await ctx.db.class.findMany({
            where: { eventId: ctx.event.id, courseId, removed: false },
            select: { id: true },
          });
          const runnerCount = classes.length
            ? await ctx.db.runner.count({
                where: {
                  eventId: ctx.event.id,
                  removed: false,
                  classId: { in: classes.map((cl) => cl.id) },
                },
              })
            : 0;
          return {
            courseId: info.seq,
            courseName: info.name,
            occurrences: info.count,
            runnerCount,
          };
        }),
      );
      return {
        id: publicControlId(c),
        name: c.name,
        codes: c.codes,
        status: controlStatusToValue(c.status),
        timeAdjust: c.timeAdjust,
        minTime: c.minTime,
        runnerCount: courses.reduce((sum, c) => sum + c.runnerCount, 0),
        config: aggregateConfig(u, c.radioType, c.airPlus, c.autosendMode),
        units: u,
        courses,
        description: descriptionDto(c),
        ...siteFieldsDto(c),
      };
    }),

  create: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Creates a control, start, finish or crossing point at a position on the map",
        description:
          "Answers with its id, which courses name it by. A control needs a code that no other has; a start or finish given none gets one. " +
          "course.controlCoordinates shows positions in the same millimetres.",
        risk: "write",
        example: { codes: "41", kind: "control", xpos: 12.5, ypos: -30.2, description: { d: "2.004", g: "11.101" } },
      },
    })
    .input(
      z
        .object({
          name: z.string().optional().default("").describe("A name, usually none; courses tell starts apart by theirs"),
          /**
           * Punch codes (`;`-separated positive integers). Required for
           * normal controls; a start / finish (status 4/5) given none takes
           * the lowest free code in 3–10, then 11–30 (F32, course-layer.md
           * §6.3); crossing and map-issue points are code-less.
           */
          codes: z.string().optional().default("").describe("The punch code, 31 and up; several with a semicolon between"),
          status: z.number().int().optional().default(0).describe("0 in use, 1 bad, 2 multiple, 4 start, 5 finish, 7 no timing, 8 optional, 9 bad and no timing, 11 check, 12 clear, 13 readout"),
          /**
           * Site kind (docs/course-layer.md §6.3); default from `status`
           * (4 / 5 → start / finish, else control). Crossing and map-issue
           * points are code-less, a start / finish given no code takes one
           * (F32); `status` follows a start / finish kind.
           */
          kind: z.enum(["control", "start", "finish", "map_exchange", "crossing_point", "map_issue"]).describe("What stands there; crossing_point and map_issue have no code").optional(),
          timeAdjust: z.number().int().optional().default(0).describe("Kept with the control; no result depends on it"),
          minTime: z.number().int().optional().default(0).describe("Kept with the control; no result depends on it"),
          /** Map position in paper mm (course editor). Both or neither. */
          xpos: z.number().finite().describe("To the east, in millimetres on the map's paper; give ypos too").optional(),
          ypos: z.number().finite().describe("To the north, in millimetres on the map's paper").optional(),
          description: controlDescriptionSchema.describe("The control description, as IOF symbol numbers by column").optional(),
          /**
           * When true and no explicit `description` is given, fill the
           * top map-based suggestion at (xpos, ypos) in the same write.
           */
          autoDescribe: z.boolean().describe("Describe it from the map, when no description is given").optional(),
        })
        .refine((v) => (v.xpos === undefined) === (v.ypos === undefined), {
          message: "xpos and ypos must be provided together",
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const fromStatus = valueToControlStatus(input.status);
      const kind: ControlKind = input.kind ?? (fromStatus === "start" || fromStatus === "finish" ? fromStatus : "control");
      // `status` 4 / 5 kept in sync with the kind for one release (08 §4.8).
      const statusEnum =
        kind === "start" || kind === "finish" ? kind : fromStatus === "start" || fromStatus === "finish" ? "ok" : fromStatus;
      const isStartFinish = kind === "start" || kind === "finish";
      const autoNamed = AUTO_NAMES[kind] !== undefined;
      // Validate codes: each part must be a positive integer.
      const parts = input.codes.split(";").map((p) => p.trim()).filter(Boolean);
      if (parts.length === 0 && !autoNamed) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid control code: at least one code is required",
        });
      }
      const parsed: number[] = [];
      for (const p of parts) {
        const n = parseInt(p, 10);
        if (!Number.isFinite(n) || n <= 0 || String(n) !== p) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Invalid control code: "${p}" is not a positive integer`,
          });
        }
        parsed.push(n);
      }
      // Reject duplicates: a code another live row holds, by its codes or —
      // code-less — by its seq (F32, course-layer.md §6.3).
      for (const n of parsed) await assertCodeFree(ctx.db, ctx.event.id, n);
      // Resolve WGS84 coordinates up-front (outside the transaction — the
      // CRS load may parse the whole map file on a cache miss).
      const hasPosition = input.xpos !== undefined && input.ypos !== undefined;
      const wgs = hasPosition
        ? await positionToWgs84(ctx.db, ctx.event.id, input.xpos!, input.ypos!)
        : null;

      // Auto-name code-less rows following the import convention
      // ("Start N" / "Mål N") — courses reference starts by this name.
      let name = input.name;
      if (!name && autoNamed) {
        const count = await ctx.db.control.count({
          where: isStartFinish
            ? { eventId: ctx.event.id, status: statusEnum, removed: false }
            : { eventId: ctx.event.id, kind, removed: false },
        });
        name = `${AUTO_NAMES[kind]} ${count + 1}`;
      }

      let description = input.description as ControlDescription | undefined;
      if (
        !description &&
        input.autoDescribe &&
        hasPosition &&
        !autoNamed
      ) {
        description =
          (await autoDescribeAt(
            ctx.db,
            ctx.event.id,
            input.xpos!,
            input.ypos!,
          )) ?? undefined;
      }

      // Table write + control.upserted journal entry commit together.
      const created = await ctx.db.$transaction(async (tx) => {
        // A code-less crossing / map-issue point is addressed by its seq: one above MARK_SEQ_BASE, so its public
        // id never meets a punch code (course-layer.md §6.3).
        let seq: number | undefined;
        if (autoNamed && !isStartFinish && parts.length === 0) {
          const top = await tx.control.aggregate({ where: { eventId: ctx.event.id, seq: { gt: MARK_SEQ_BASE } }, _max: { seq: true } });
          seq = Math.max(MARK_SEQ_BASE, top._max.seq ?? 0) + 1;
        }
        // A start / finish given no code takes one (F32): its public id is
        // then its code, never a seq that may equal another control's code.
        const codes =
          isStartFinish && parts.length === 0 ? String(await allocateStartFinishCode(tx, ctx.event.id)) : input.codes;
        const c = await tx.control.create({
          data: {
            eventId: ctx.event.id,
            ...(seq !== undefined ? { seq } : {}),
            name,
            codes,
            status: statusEnum,
            kind,
            timeAdjust: input.timeAdjust,
            minTime: input.minTime,
            ...(hasPosition
              ? { xpos: input.xpos!, ypos: input.ypos!, lat: wgs!.lat, lng: wgs!.lng }
              : {}),
            ...(description
              ? {
                  description: description as Record<string, string>,
                  // docs/course-layer.md §6.3: who wrote it.
                  descriptionSource: input.description ? "manual" : "auto",
                }
              : {}),
          },
          select: { id: true, seq: true, codes: true, name: true, status: true },
        });
        await emitControlUpserted(tx, ctx.event.id, c.id);
        // A new start/finish can become a course's implicit start/finish
        // (lowest-seq default or startName match) — regenerate the stored
        // overlay geometry of every course that now references it.
        if (isStartFinish && hasPosition) {
          const courseIds = await courseIdsUsingControl(tx, ctx.event.id, c);
          if (courseIds.length > 0) {
            await rebuildCourseLengths(tx, ctx.event.id, courseIds);
            for (const courseId of courseIds) {
              await emitCourseUpserted(tx, ctx.event.id, courseId, { advanceVersion: false });
            }
          }
        }
        return c;
      });
      return { id: publicControlId(created) };
    }),

  /**
   * Edit a control site. Every field needs `courses.edit` except `notes`,
   * which needs `courses.review` (a controller writes notes without the
   * right to move controls; SLICES.md slice D, decision 4).
   */
  update: coursesEditOrReviewRaceProcedure
    .meta({
      mcp: {
        summary: "Changes a control: its position, code, status, description or notes",
        description:
          "Only the fields given are changed. Every course that uses the control changes with it. " +
          "A changed code is also the control's new id. In the answer, `courses` holds only courses whose own version moved, which a changed kind does; controls.detail and course.list say which use it.",
        risk: "write",
      },
    })
    .input(
      z
        .object({
          id: z.number().int().describe("The control's id: its punch code, or its number when it has none"),
          name: z.string().describe("A new name").optional(),
          codes: z.string().describe("The punch code; several with a semicolon between").optional(),
          status: z.number().int().describe("0 in use, 1 bad, 2 multiple, 4 start, 5 finish, 7 no timing, 8 optional, 9 bad and no timing, 11 check, 12 clear, 13 readout").optional(),
          timeAdjust: z.number().int().describe("Kept with the control; no result depends on it").optional(),
          minTime: z.number().int().describe("Kept with the control; no result depends on it").optional(),
          radioType: z.string().describe("normal, internal_radio or public_radio").optional(),
          airPlus: z.string().describe("default, on or off").optional(),
          /** Map position in paper mm (course editor). Both or neither. */
          xpos: z.number().finite().describe("To the east, in millimetres on the map's paper; give ypos too").optional(),
          ypos: z.number().finite().describe("To the north, in millimetres on the map's paper").optional(),
          /** IOF description; null clears it. */
          description: controlDescriptionSchema.nullable().describe("The control description, as IOF symbol numbers by column; null clears it").optional(),
          /**
           * When true, fill the top map-based suggestion at the (new)
           * position if the control has no description, or if its current
           * description is the untouched autodetect result for the old
           * position. Hand-edited descriptions are left alone.
           */
          autoDescribe: z.boolean().describe("Describe it from the map, unless somebody has described it by hand").optional(),
          /**
           * Site kind (docs/course-layer.md §6.3); `status` 4 / 5 follows it.
           * A change that would leave a stored structure invalid is refused
           * (`assertKindChangeAllowed`).
           */
          kind: z.enum(["control", "start", "finish", "map_exchange", "crossing_point", "map_issue"]).describe("What stands there; crossing_point and map_issue have no code").optional(),
          /** Manual circle gaps, compass degrees. */
          circleGaps: z
            .array(
              z.object({
                start: z.number().finite().describe("Degrees clockwise from north"),
                end: z.number().finite().describe("Degrees clockwise from north"),
              }),
            )
            .describe("Openings in the circle, replacing those it has")
            .optional(),
          /** Setter / controller notes (`courses.review`). */
          notes: z.string().max(4000).describe("The setter's and controller's notes").optional(),
          /** The control's `version` the client edited from; stale → CONFLICT (docs/course-layer.md §7). */
          baseVersion: baseVersionSchema.describe("The control's version as you read it").optional(),
        })
        .refine((v) => (v.xpos === undefined) === (v.ypos === undefined), {
          message: "xpos and ypos must be provided together",
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const caps = ctx.capabilities ?? new Set();
      const { id: _id, baseVersion, notes, ...rest } = input;
      const editFields = Object.entries(rest).filter(([, v]) => v !== undefined);
      if (editFields.length > 0 && !caps.has("courses.edit")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Missing capability courses.edit" });
      }
      if (notes !== undefined && !caps.has("courses.review")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Missing capability courses.review" });
      }
      const c = await getControlByCode(ctx.db, ctx.event.id, input.id);
      const data: Record<string, unknown> = {};
      if (input.name !== undefined) data.name = input.name;
      if (input.codes !== undefined && input.codes !== c.codes) {
        const parts = input.codes.split(";").map((p) => p.trim()).filter(Boolean);
        for (const p of parts) {
          const n = parseInt(p, 10);
          if (!Number.isFinite(n) || n <= 0) continue;
          await assertCodeFree(ctx.db, ctx.event.id, n, c.id);
        }
        data.codes = input.codes;
      } else if (input.codes !== undefined) {
        data.codes = input.codes;
      }
      Object.assign(data, kindStatusWrite(c, { kind: input.kind, status: input.status }));
      if (input.circleGaps !== undefined) data.circleGaps = input.circleGaps;
      if (notes !== undefined) data.notes = notes;
      if (input.timeAdjust !== undefined) data.timeAdjust = input.timeAdjust;
      if (input.minTime !== undefined) data.minTime = input.minTime;
      if (input.radioType !== undefined) data.radioType = input.radioType;
      if (input.airPlus !== undefined) data.airPlus = input.airPlus;
      if (input.description !== undefined) {
        data.description = input.description === null ? PrismaNs.DbNull : input.description;
        // An explicit description is the setter's, even when it equals the autodetect result (§6.3).
        data.descriptionSource = input.description === null ? null : "manual";
      }

      const positionChanged =
        input.xpos !== undefined &&
        input.ypos !== undefined &&
        (input.xpos !== c.xpos || input.ypos !== c.ypos);
      if (input.xpos !== undefined && input.ypos !== undefined) {
        // Always re-derive lat/lng with the position so a stale WGS84 pair
        // from the previous location can't survive a move.
        const wgs = await positionToWgs84(ctx.db, ctx.event.id, input.xpos, input.ypos);
        data.xpos = input.xpos;
        data.ypos = input.ypos;
        data.lat = wgs.lat;
        data.lng = wgs.lng;
      }

      // Auto-describe on request when the control has no description, or
      // when the one it has is the untouched autodetect result for its
      // old position (so a move keeps "N side of boulder" honest). A
      // hand-edited description is never overwritten here — the editor
      // menu offers the new suggestion instead.
      if (
        input.autoDescribe &&
        input.description === undefined &&
        input.xpos !== undefined &&
        input.ypos !== undefined &&
        (!c.description ||
          (positionChanged &&
            (await isUntouchedAutoDescription(ctx.db, ctx.event.id, c))))
      ) {
        const suggested = await autoDescribeAt(
          ctx.db,
          ctx.event.id,
          input.xpos,
          input.ypos,
        );
        if (suggested) {
          data.description = suggested;
          data.descriptionSource = "auto";
        } else if (c.description) {
          data.description = PrismaNs.DbNull;
          data.descriptionSource = null;
        }
      }

      /** The courses a kind change re-mirrored and their new tokens (the editor's own chain, docs/course-editor.md §3). */
      const advanced: { id: number; version: string }[] = [];
      const version = await ctx.db.$transaction(async (tx) => {
        await assertControlVersion(tx, ctx.event.id, c.id, baseVersion);
        const kindChanged = data.kind !== undefined && data.kind !== siteKind(c);
        if (kindChanged) await assertKindChangeAllowed(tx, ctx.event.id, c, data.kind as ControlKind);
        // Courses that depend on the control, computed before the write (a
        // start / finish default is the lowest live seq of the old world).
        const dependent =
          positionChanged || kindChanged
            ? [
                ...new Set([
                  ...(await courseIdsUsingControl(tx, ctx.event.id, c)),
                  ...(await coursesNamingInStructure(tx, ctx.event.id, c.id)),
                ]),
              ]
            : [];
        // A row that becomes a start / finish without a code takes one (F32).
        const nextKind = (data.kind as ControlKind | undefined) ?? siteKind(c);
        if (
          kindChanged &&
          (nextKind === "start" || nextKind === "finish") &&
          firstCode((data.codes as string | undefined) ?? c.codes) === 0
        ) {
          data.codes = String(await allocateStartFinishCode(tx, ctx.event.id));
        }
        await tx.control.update({ where: { id: c.id }, data });
        const v = await emitControlUpserted(tx, ctx.event.id, c.id);
        // A kind change makes `splitStructure` read a stored structure
        // differently (a control that became a start leads the course):
        // re-write those courses' column mirror (course-layer.md §6.2) and
        // advance their token — the course as timing reads it changed.
        const remirrored = new Set(
          kindChanged ? await remirrorStoredStructures(tx, ctx.event.id, dependent) : [],
        );
        if (positionChanged || remirrored.size > 0) {
          // A moved control invalidates the stored overlay geometry of
          // every course that visits it — regenerate straight-leg
          // 'editor' geometry and ship the updated course rows. A move
          // leaves their structure, so their token too (G1).
          const rebuild = positionChanged ? dependent : [...remirrored];
          await rebuildCourseLengths(tx, ctx.event.id, rebuild);
          // The re-mirrored courses' public ids, read once (the answer names them by seq).
          const seqOf = new Map(
            remirrored.size
              ? (await tx.course.findMany({ where: { id: { in: [...remirrored] } }, select: { id: true, seq: true } })).map((r) => [r.id, r.seq])
              : [],
          );
          for (const courseId of rebuild) {
            const cv = await emitCourseUpserted(tx, ctx.event.id, courseId, { advanceVersion: remirrored.has(courseId) });
            const seq = seqOf.get(courseId);
            if (seq !== undefined) advanced.push({ id: seq, version: cv.toString() });
          }
        }
        return v;
      });
      return { ok: true, version: version.toString(), courses: advanced };
    }),

  /**
   * Field-mode check-off (08 §6; `courses.review`): sets or clears
   * `checked_at` / `checked_by` and advances the control's token.
   */
  check: coursesReviewRaceProcedure
    .meta({ mcp: { summary: "Marks a control as checked in the terrain, or takes the mark away", risk: "write" } })
    .input(
      z.object({
        controlId: z.number().int().describe("The control's id: its punch code"),
        checked: z.boolean().describe("Whether it is checked"),
        baseVersion: baseVersionSchema.describe("The control's version as you read it").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const c = await getControlByCode(ctx.db, ctx.event.id, input.controlId);
      const version = await ctx.db.$transaction(async (tx) => {
        await assertControlVersion(tx, ctx.event.id, c.id, input.baseVersion);
        await tx.control.update({
          where: { id: c.id },
          data: input.checked
            ? { checkedAt: new Date(), checkedBy: currentActorId() ?? null }
            : { checkedAt: null, checkedBy: null },
        });
        return emitControlUpserted(tx, ctx.event.id, c.id);
      });
      return { version: version.toString() };
    }),

  deletePreview: coursesViewProcedure
    .meta({ mcp: { summary: "What deleting a control would change: the courses that lose it", risk: "read" } })
    .input(z.object({ id: z.number().int().describe("The control's id: its punch code, or its number when it has none") }))
    .query(async ({ ctx, input }) => {
      const c = await getControlByCode(ctx.db, ctx.event.id, input.id);
      const { using, naming } = await coursesOfDeletedControl(ctx.db, ctx.event.id, c);
      const courses = await ctx.db.course.findMany({
        // A variant loses it with its root.
        where: { id: { in: [...using, ...naming] }, removed: false, parentCourseId: null },
        select: { seq: true, name: true },
        orderBy: { seq: "asc" },
      });
      return { codes: c.codes, name: c.name, status: c.status, version: c.version.toString(), courses: courses.map(({ seq, name }) => ({ id: seq, name })) };
    }),

  delete: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Deletes a control and takes it out of every course",
        description:
          "Deleted courses lose it too. control.restore brings the control back, but not into the courses. To take it out of one course only, use course.update.",
        risk: "destructive",
        preview: { op: "control.deletePreview" },
      },
    })
    .input(z.object({ id: z.number().int().describe("The control's id: its punch code, or its number when it has none") }))
    .mutation(async ({ ctx, input }) => {
      const c = await getControlByCode(ctx.db, ctx.event.id, input.id);
      const courseVersions = await ctx.db.$transaction(async (tx) => {
        // Dependent courses are computed while the control still counts
        // as active — the start/finish default (lowest live seq) must
        // see the pre-delete world.
        const { using: courseIds, naming: visited } = await coursesOfDeletedControl(tx, ctx.event.id, c);
        await tx.control.update({
          where: { id: c.id },
          data: { removed: true },
        });
        // Cascade out of every course sequence. A soft-deleted control
        // must not leave ghost rows behind: routes through a missing
        // circle, symbol-less description rows, and sequence entries
        // that can't be removed (course.update resolves ids against
        // ACTIVE controls only and would 404 on the dead reference).
        await tx.courseControl.deleteMany({ where: { controlId: c.id } });
        // The courses that named it lose an item: their structure is
        // rewritten (and their token advances); the rest only reference it
        // as an implicit start / finish and get new geometry alone. A root
        // loses it from every alternative, groups kept, and re-materialises
        // its variants, which are written by that alone (course-layer.md §12).
        const syncs: VariantSync[] = [];
        for (const courseId of visited) {
          const row = await tx.course.findUniqueOrThrow({
            where: { id: courseId },
            select: { structure: true, orderMode: true, parentCourseId: true },
          });
          if (row.parentCourseId) continue;
          const root = rootStructureOf(row.structure);
          if (root) {
            await persistStructure(
              tx,
              ctx.event.id,
              courseShared.pruneSiteFromStructure({ ...root, id: courseId, orderMode: row.orderMode }, c.id),
            );
            syncs.push(await syncVariants(tx, ctx.event.id, courseId));
          } else {
            await rewriteStructureFromColumns(tx, ctx.event.id, courseId);
            // The rewrite carries the legs over; a leg through the deleted crossing point loses it (§10.3).
            const after = await tx.course.findUniqueOrThrow({ where: { id: courseId }, select: { structure: true } });
            const parsed = courseShared.courseStructureSchema.safeParse(after.structure);
            if (parsed.success) {
              const pruned = courseShared.pruneSiteFromStructure(parsed.data, c.id);
              if (JSON.stringify(pruned) !== JSON.stringify(parsed.data)) {
                await tx.course.update({ where: { id: courseId }, data: { structure: pruned as unknown as PrismaNs.InputJsonValue } });
              }
            }
          }
        }
        const variantSync = mergeSyncs(syncs);
        const variantIds = new Set(variantSync.childIds);
        // Deletes are upserts with removed: true on the wire.
        await emitControlUpserted(tx, ctx.event.id, c.id);
        const affected = [...new Set([...courseIds, ...visited])].filter((id) => !variantIds.has(id));
        await rebuildCourseLengths(tx, ctx.event.id, affected);
        const versions: { id: number; version: string }[] = [];
        for (const courseId of affected) {
          const v = await emitCourseUpserted(tx, ctx.event.id, courseId, { advanceVersion: visited.has(courseId) });
          if (visited.has(courseId)) {
            const row = await tx.course.findUniqueOrThrow({ where: { id: courseId }, select: { seq: true } });
            versions.push({ id: row.seq, version: v.toString() });
          }
        }
        await emitVariantSync(tx, ctx.event.id, variantSync);
        return versions;
      });
      // The courses whose token advanced, so an editor can keep sending
      // fresh tokens (course-layer.md §7 "Legacy editor").
      return { ok: true, courses: courseVersions };
    }),

  /**
   * Undo a soft delete. The course editor's undo stack needs this to
   * reverse a control deletion without minting a new row (course
   * references and journal identity stay intact).
   */
  restore: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Brings back a deleted control",
        description: "Not into the courses it was on: put it back there with course.update.",
        risk: "write",
      },
    })
    .input(z.object({ id: z.number().int().describe("The deleted control's id: its punch code, or its number when it had none") }))
    .mutation(async ({ ctx, input }) => {
      const codeStr = String(input.id);
      // Deleted controls are invisible to getControlByCode, so match the
      // same code/seq ID space among removed rows. Most-recently-updated
      // wins when several deleted rows share a code.
      const c = await ctx.db.control.findFirst({
        where: {
          eventId: ctx.event.id,
          removed: true,
          OR: [
            { codes: codeStr },
            { codes: { startsWith: `${codeStr};` } },
            { codes: { contains: `;${codeStr};` } },
            { codes: { endsWith: `;${codeStr}` } },
            { seq: input.id },
          ],
        },
        orderBy: { updatedAt: "desc" },
      });
      if (!c) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Deleted control ${input.id} not found`,
        });
      }
      // The code may have been reused by a new control in the meantime.
      const activeDup = await ctx.db.control.findFirst({
        where: {
          eventId: ctx.event.id,
          removed: false,
          OR: [
            { codes: codeStr },
            { codes: { startsWith: `${codeStr};` } },
            { codes: { contains: `;${codeStr};` } },
            { codes: { endsWith: `;${codeStr}` } },
          ],
        },
        select: { id: true },
      });
      if (activeDup) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Control with code ${input.id} already exists`,
        });
      }
      await ctx.db.$transaction(async (tx) => {
        await tx.control.update({
          where: { id: c.id },
          data: { removed: false },
        });
        await emitControlUpserted(tx, ctx.event.id, c.id);
        // A restored start/finish becomes an implicit course reference
        // again (delete rebuilt the geometry without it — undo must put
        // the start/finish leg back).
        if (c.status === "start" || c.status === "finish") {
          const courseIds = await courseIdsUsingControl(tx, ctx.event.id, c);
          if (courseIds.length > 0) {
            await rebuildCourseLengths(tx, ctx.event.id, courseIds);
            for (const courseId of courseIds) {
              await emitCourseUpserted(tx, ctx.event.id, courseId, { advanceVersion: false });
            }
          }
        }
      });
      return { id: publicControlId(c) };
    }),

  /**
   * Who last wrote the control and when (D11: "moved by X at T"): the actor
   * and clock of its newest `control.upserted` entry. `name` is empty when
   * the write had no signed-in user.
   */
  lastChange: coursesViewProcedure
    .meta({ mcp: { summary: "Who last changed a control, and when", risk: "read", data: "personal" } })
    .input(z.object({ id: z.number().int().describe("The control's id: its punch code, or its number when it has none") }))
    .query(async ({ ctx, input }) => {
      const c = await getControlByCode(ctx.db, ctx.event.id, input.id);
      return lastWriter(ctx.db, ctx.event.id, "control.upserted", c.id);
    }),

  /** Alias for getById so the web side can read `control.detail`. */
  detail: coursesViewProcedure
    .meta({
      mcp: {
        summary: "One control with its description, its SI units and the courses that use it",
        description: "Its kind, notes and version token are in control.list, its place in course.controlCoordinates.",
        risk: "read",
      },
    })
    .input(z.object({ id: z.number().int().describe("The control's id: its punch code, or its number when it has none") }))
    .query(async ({ ctx, input }) => {
      const c = await getControlByCode(ctx.db, ctx.event.id, input.id);
      const units = await ctx.db.controlUnit.findMany({
        where: { eventId: ctx.event.id, controlId: c.id },
      });
      const u = units.map(unitToDto);

      // Compute course usage: which courses include this control, how
      // many times each one references it, and how many runners are
      // registered to those courses.
      const courseRows = await ctx.db.courseControl.findMany({
        where: { controlId: c.id, course: { eventId: ctx.event.id, removed: false } },
        select: { courseId: true, course: { select: { seq: true, name: true } } },
      });
      const occByCourse = new Map<
        string,
        { seq: number; name: string; occurrences: number }
      >();
      for (const row of courseRows) {
        const prev = occByCourse.get(row.courseId);
        if (prev) {
          prev.occurrences += 1;
        } else {
          occByCourse.set(row.courseId, {
            seq: row.course.seq,
            name: row.course.name,
            occurrences: 1,
          });
        }
      }
      const courseIds = Array.from(occByCourse.keys());
      const runnerCountsRaw =
        courseIds.length > 0
          ? await ctx.db.runner.groupBy({
              by: ["courseId"],
              where: {
                eventId: ctx.event.id,
                removed: false,
                courseId: { in: courseIds },
              },
              _count: { _all: true },
            })
          : [];
      const runnerCountByCourse = new Map<string, number>();
      for (const r of runnerCountsRaw) {
        if (r.courseId) runnerCountByCourse.set(r.courseId, r._count._all);
      }
      // Runners with no explicit courseId fall back to their class's course.
      // Count those by joining classes → course.
      const classRunnerCounts =
        courseIds.length > 0
          ? await ctx.db.class.findMany({
              where: {
                eventId: ctx.event.id,
                courseId: { in: courseIds },
              },
              select: {
                courseId: true,
                _count: {
                  select: {
                    runners: {
                      where: { removed: false, courseId: null },
                    },
                  },
                },
              },
            })
          : [];
      for (const cr of classRunnerCounts) {
        if (!cr.courseId) continue;
        runnerCountByCourse.set(
          cr.courseId,
          (runnerCountByCourse.get(cr.courseId) ?? 0) + cr._count.runners,
        );
      }
      const courses = Array.from(occByCourse.entries())
        .map(([cid, meta]) => ({
          courseId: meta.seq,
          courseName: meta.name,
          occurrences: meta.occurrences,
          runnerCount: runnerCountByCourse.get(cid) ?? 0,
        }))
        .sort((a, b) => a.courseName.localeCompare(b.courseName));

      return {
        id: publicControlId(c),
        name: c.name,
        codes: c.codes,
        status: controlStatusToValue(c.status),
        timeAdjust: c.timeAdjust,
        minTime: c.minTime,
        runnerCount: courses.reduce((sum, x) => sum + x.runnerCount, 0),
        config: aggregateConfig(u, c.radioType, c.airPlus, c.autosendMode),
        units: u,
        courses,
        description: descriptionDto(c),
      };
    }),

  /**
   * Description candidates for a point on the base map.
   *
   * The course editor calls this after placing a control: the terrain
   * features around the point are ranked and offered as one-click
   * column D (+ G) suggestions. Coordinates are paper mm, matching
   * `controls.xpos/ypos`. No map, or a map with no recognised symbols
   * nearby, simply yields an empty list — the editor then shows nothing
   * extra.
   */
  suggestDescription: coursesViewProcedure
    .meta({ mcp: { hidden: "Answers which map symbol lies where; asked point by point it would give the vector map away." } })
    .input(
      z.object({
        x: z.number().finite(),
        y: z.number().finite(),
        radiusMm: z.number().positive().max(20).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const objects = await loadEventMapObjects(ctx.db, ctx.event.id);
      if (!objects || objects.length === 0) return { candidates: [] };
      return {
        candidates: suggestDescriptions(objects, input.x, input.y, {
          radiusMm: input.radiusMm,
        }),
      };
    }),

  /**
   * Per-event AIR+ defaults exposed to ControlsPage. `airPlusEnabled`
   * is the global toggle; `awakeHours` is how long stations should
   * stay awake after the last programming touch. Returned in the
   * legacy field names so the page renders without a follow-up patch.
   */
  getAirPlusConfig: coursesViewProcedure
    .meta({
      mcp: {
        summary: "The event's AIR+ setting and how many hours the control units stay awake",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const event = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { airPlus: true, awakeHours: true },
    });
    return {
      airPlusEnabled: event?.airPlus ?? false,
      awakeHours: event?.awakeHours ?? 6,
    };
  }),

  setAirPlusConfig: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Turns AIR+ on or off for the event, and sets how long the control units stay awake",
        description: "It is what the units get when they are programmed next; it does not reach units in the forest.",
        risk: "write",
      },
    })
    .input(
      z.object({
        enabled: z.boolean().optional().describe("Contact-free punching for the event"),
        airPlus: z.boolean().optional().describe("The same as enabled"),
        awakeHours: z.number().int().min(1).max(48).optional().describe("Hours a unit stays awake after it was programmed or punched"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const data: Record<string, unknown> = {};
      const enabled = input.enabled ?? input.airPlus;
      if (enabled !== undefined) data.airPlus = enabled;
      if (input.awakeHours !== undefined) data.awakeHours = input.awakeHours;
      if (Object.keys(data).length > 0) {
        await ctx.db.event.update({
          where: { id: ctx.event.id },
          data,
        });
      }
      return { ok: true as const };
    }),

  /**
   * Persist control config (radio + air-plus override + station serial).
   *
   * Accepts either a single `controlId` or a bulk `controlIds` list so
   * the ControlsPage "bulk select + edit" UI can flip the radio type or
   * AIR+ override across many rows in one round-trip. `stationSerial`
   * is single-control only — it doesn't make sense for bulk edits.
   */
  upsertConfig: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Sets what controls' units are: radio, AIR+ and which unit stands there",
        description:
          "It is what the units get when they are programmed next. `airPlusEnabled` for the whole event is in control.setAirPlusConfig.",
        risk: "write",
      },
    })
    .input(
      z.object({
        controlId: z.number().int().optional().describe("The control's id: its punch code, or its number when it has none"),
        controlIds: z.array(z.number().int()).optional().describe("Several controls at once, instead of controlId"),
        radioType: z
          .enum(["normal", "internal_radio", "public_radio"])
          .optional()
          .describe("normal has no radio; internal_radio is for the organisers; public_radio is for speaker and live results"),
        airPlus: z.enum(["default", "on", "off"]).optional().describe("default does as the event does"),
        /**
         * Per-control AIR+ "autosend" override. The protocol values
         * are 'last' (send only the most recent unsent punch), 'unsent'
         * (send only never-sent punches), and 'all' (re-transmit
         * everything). Stored as a pass-through for now — the column
         * will move into a per-control JSONB once the EventPage AIR+
         * panel needs to read it back.
         */
        autosendMode: z.enum(["last", "unsent", "all"]).optional().describe("What a radio unit sends of a card: the last punch, those not sent yet, or all"),
        stationSerial: z.number().int().nullable().optional().describe("Serial number of the unit that stands there, for one control only. null removes the unit from the event, with the battery and firmware that were noted"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const seqs =
        input.controlIds && input.controlIds.length > 0
          ? input.controlIds
          : input.controlId != null
            ? [input.controlId]
            : [];
      if (seqs.length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Provide controlId or controlIds.",
        });
      }
      const ctrls = await Promise.all(
        seqs.map((s) => getControlByCode(ctx.db, ctx.event.id, s)),
      );

      const data: Record<string, unknown> = {};
      if (input.radioType !== undefined) data.radioType = input.radioType;
      if (input.airPlus !== undefined) data.airPlus = input.airPlus;
      if (input.autosendMode !== undefined) data.autosendMode = input.autosendMode;
      if (Object.keys(data).length > 0) {
        // Radio / AIR+ config lives on the control row, so it journals like
        // any other control edit (the per-unit telemetry below does not).
        await ctx.db.$transaction(async (tx) => {
          await tx.control.updateMany({
            where: { id: { in: ctrls.map((c) => c.id) } },
            data,
          });
          for (const c of ctrls) {
            await emitControlUpserted(tx, ctx.event.id, c.id);
          }
        });
      }

      // stationSerial only applies to a single-control upsert.
      if (input.stationSerial !== undefined && ctrls.length === 1) {
        const cid = ctrls[0].id;
        if (input.stationSerial === null) {
          await ctx.db.controlUnit.deleteMany({
            where: { eventId: ctx.event.id, controlId: cid },
          });
        } else {
          await ctx.db.controlUnit.upsert({
            where: {
              eventId_stationSerial: {
                eventId: ctx.event.id,
                stationSerial: input.stationSerial,
              },
            },
            create: {
              eventId: ctx.event.id,
              stationSerial: input.stationSerial,
              controlId: cid,
            },
            update: { controlId: cid },
          });
        }
      }
      return { ok: true as const };
    }),

  /**
   * Server time for clock-drift checks at controls.
   *
   * Speaks SNTPv4 over UDP/123 to a public NTP server. Takes several
   * samples and keeps the one with the lowest round-trip time — that's
   * the classic NTP technique, since low RTT means symmetric delay and
   * therefore the most accurate offset estimate.
   *
   * Why SNTP rather than an HTTP time source:
   *   - Cloudflare's `/cdn-cgi/trace` truncates `ts=` to whole seconds,
   *     giving a ±500ms precision floor regardless of RTT.
   *   - timeapi.io exposes ms-precision but its own server clock is
   *     ~1 second behind UTC (verified against pool.ntp.org).
   *   - HTTP `Date` headers are RFC 7231 second-precision.
   *   - SNTP is what real NTP clients use; gives ms-or-better accuracy.
   *
   * Falls back to null/null if outbound UDP/123 is blocked or all
   * samples time out — the page then shows browser-vs-server drift only.
   *
   * Returns:
   *   - `unixMs` / `now`: server wall clock right now (ms since epoch).
   *   - `ntpDriftMs` / `ntpSource`: drift of THIS server's clock vs the
   *     NTP reference, or null when the probe failed. `ntpSource`
   *     includes the best sample's RTT so the operator can judge
   *     trust — sub-50ms RTT means the reading is accurate to a couple ms.
   */
  serverTime: coursesViewProcedure
    .meta({ mcp: { hidden: "Station-programming clock check that probes an NTP server on each call." } })
    .query(async () => {
    const serverMs = Date.now();
    const { driftMs, sourceLabel } = await measureNtpDrift();
    return {
      now: serverMs,
      unixMs: serverMs,
      ntpDriftMs: driftMs,
      ntpSource: sourceLabel,
    };
  }),

  /**
   * Record that a station was programmed.
   *
   * Upserts a `control_units` row keyed by `(event_id, station_serial)`
   * with every field the operator captured during programming —
   * programmed code, firmware / model identity, battery state, and an
   * optional "memory cleared" timestamp. Stamps `checked_at` +
   * `last_seen_at` so the Controls page can show recency, and uses the
   * `battery_low` flag to drive the low-battery badge.
   */
  recordProgramming: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Notes that a control unit was programmed, with its code, battery and firmware",
        description:
          "A note about work somebody has done: it does not program a unit. Oxygen's own programming page makes it by itself.",
        risk: "write",
      },
    })
    .input(
      z.object({
        stationSerial: z.number().int().describe("The unit's serial number"),
        controlId: z.number().int().optional().describe("The control's id: its punch code, or its number when it has none"),
        /**
         * `programmedCode` is the legacy input name (the code the
         * station was just programmed to advertise); the DB column
         * was renamed to `lastProgrammedCode` in the PG schema so we
         * accept both shapes.
         */
        programmedCode: z.number().int().optional().describe("The same as lastProgrammedCode"),
        lastProgrammedCode: z.number().int().optional().describe("The punch code the unit now has"),
        firmwareVersion: z.string().optional().describe("The unit's firmware"),
        modelId: z.number().int().optional().describe("SPORTident's number for the model"),
        modelName: z.string().optional().describe("The model, such as BSF8"),
        /**
         * Battery voltage in **millivolts** read from the station during
         * programming. Persisted on `control_units.battery_voltage_mv`
         * so the Controls page can light up the low-battery badge and
         * the operator can see exactly when a unit was last seen.
         *
         * `batteryVoltage` is the legacy input name and carries the same
         * unit; `batteryVoltageMv` spells it out. The lower bound rejects
         * a reading accidentally passed through in volts (SI hardware
         * reports volts), which would otherwise persist as a few mV and
         * permanently mark the unit as flat.
         */
        batteryVoltage: batteryMvSchema.describe("The same as batteryVoltageMv"),
        batteryVoltageMv: batteryMvSchema.describe("The unit's battery in millivolts"),
        batteryLow: z.boolean().optional().describe("The battery should be changed"),
        /** Operator flagged that they wiped the station's backup memory. */
        memoryCleared: z.boolean().optional().describe("The memory was cleared"),
        /**
         * SRR_CFG bit read from the station while programming. The
         * Controls page surfaces this as an "SRR+" badge so the
         * operator can confirm the hardware short-range radio is
         * actually enabled on the unit (vs the station merely being
         * an AIR+ unit without SRR). Optional because older callers
         * never sent it; absent → leave the persisted value alone.
         */
        srrCfg: z.boolean().optional().describe("Its short range radio is on"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const controlUuid = input.controlId
        ? (await getControlByCode(ctx.db, ctx.event.id, input.controlId)).id
        : null;
      const now = new Date();
      // The operator's "memory cleared" checkbox stamps the wall-clock
      // time the backup memory was wiped. We never clear the column
      // automatically — once stamped, the most-recent wipe sticks
      // until the next operator action.
      const memoryClearedAt = input.memoryCleared ? now : undefined;
      const batteryVoltageMv = input.batteryVoltageMv ?? input.batteryVoltage;
      await ctx.db.controlUnit.upsert({
        where: {
          eventId_stationSerial: {
            eventId: ctx.event.id,
            stationSerial: input.stationSerial,
          },
        },
        create: {
          eventId: ctx.event.id,
          stationSerial: input.stationSerial,
          controlId: controlUuid,
          lastProgrammedCode:
            input.lastProgrammedCode ?? input.programmedCode ?? null,
          firmwareVersion: input.firmwareVersion ?? null,
          modelId: input.modelId ?? null,
          modelName: input.modelName ?? null,
          batteryVoltageMv: batteryVoltageMv ?? null,
          batteryLow: input.batteryLow ?? false,
          memoryClearedAt: memoryClearedAt ?? null,
          srrCfg: input.srrCfg ?? false,
          checkedAt: now,
          lastSeenAt: now,
        },
        update: {
          ...(controlUuid != null ? { controlId: controlUuid } : {}),
          ...(input.lastProgrammedCode !== undefined ||
          input.programmedCode !== undefined
            ? {
                lastProgrammedCode:
                  input.lastProgrammedCode ?? input.programmedCode!,
              }
            : {}),
          ...(input.firmwareVersion !== undefined
            ? { firmwareVersion: input.firmwareVersion }
            : {}),
          ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
          ...(input.modelName !== undefined ? { modelName: input.modelName } : {}),
          ...(batteryVoltageMv !== undefined ? { batteryVoltageMv } : {}),
          ...(input.batteryLow !== undefined
            ? { batteryLow: input.batteryLow }
            : {}),
          ...(memoryClearedAt !== undefined ? { memoryClearedAt } : {}),
          ...(input.srrCfg !== undefined ? { srrCfg: input.srrCfg } : {}),
          checkedAt: now,
          lastSeenAt: now,
        },
      });
      return { ok: true as const };
    }),

  /** Import punches from an SI station's backup memory. */
  /**
   * List every backup-memory punch for the event, joined with runner +
   * control info so the Backup Punches page can show match status at
   * a glance.
   *
   * `matchStatus` classifies each punch into one of:
   *   - no_runner       — no runner has this card
   *   - no_result       — runner exists but hasn't finished
   *   - matched         — start/finish punch within ±1s of the
   *                       stored start/finish time on the runner
   *   - time_mismatch   — start/finish punch but time differs >1s
   *   - unknown         — regular control (no canonical reference time)
   */
  listAllBackupPunches: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Lists the punches read from the control units' memory, matched to the runners",
        risk: "read",
        data: "personal",
      },
    })
    .query(async ({ ctx }) => {
    const eventId = ctx.event.id;
    const punches = await ctx.db.punch.findMany({
      where: { eventId, source: "backup_memory", removed: false },
      orderBy: [{ controlId: "asc" }, { punchedAt: "asc" }, { time: "asc" }],
      include: {
        control: { select: { codes: true, name: true, status: true, seq: true } },
        unit: { select: { stationSerial: true } },
      },
    });

    // Pre-fetch the matching runners by card number for the join.
    const cardNos = [...new Set(punches.map((p) => p.cardNo))];
    const runners = cardNos.length
      ? await ctx.db.runner.findMany({
          where: { eventId, cardNo: { in: cardNos }, removed: false },
          select: {
            seq: true,
            name: true,
            cardNo: true,
            status: true,
            startTime: true,
            finishTime: true,
          },
        })
      : [];
    const runnerByCard = new Map(runners.map((r) => [r.cardNo, r]));

    return punches.map((p) => {
      const ctrl = p.control;
      const isFinish = ctrl?.status === "finish";
      const isStart = ctrl?.status === "start";
      const r = runnerByCard.get(p.cardNo);
      // Both stored ZeroTime-relative; compared in that base, returned
      // absolute like every other API time (RES-08).
      const registeredRel = isFinish
        ? r?.finishTime ?? null
        : isStart
          ? r?.startTime ?? null
          : null;
      const registeredTime =
        registeredRel != null ? toAbsolute(registeredRel, ctx.event.zeroTime) : null;
      const timeMatch =
        registeredRel != null && hasTime(registeredRel)
          ? Math.abs(registeredRel - p.time) <= 10
          : false;

      let matchStatus: "matched" | "no_runner" | "no_result" | "time_mismatch" | "unknown";
      if (!r) matchStatus = "no_runner";
      else if (r.status === "not_competing") matchStatus = "no_result";
      else if (isFinish || isStart)
        matchStatus = timeMatch ? "matched" : "time_mismatch";
      else matchStatus = "unknown";

      return {
        id: p.id,
        controlId: ctrl?.seq ?? 0,
        controlCodes: ctrl?.codes ?? "",
        controlName: ctrl?.name ?? "",
        cardNo: p.cardNo,
        punchTime: toAbsolute(p.time, ctx.event.zeroTime),
        punchDatetime: p.punchedAt ? p.punchedAt.toISOString() : null,
        subSecond: p.subSecond,
        stationSerial: p.unit?.stationSerial ?? null,
        importedAt: p.importedAt.toISOString(),
        pushedToPunch: !p.isOriginal,
        runnerName: r?.name ?? null,
        runnerId: r?.seq ?? null,
        runnerStatus: r ? runnerStatusToValue(r.status) : null,
        registeredTime,
        matchStatus,
      };
    });
  }),

  /**
   * Push a single backup-memory punch into the canonical punch stream.
   * In the new schema we don't dedupe between source streams, so we
   * just flip `isOriginal` to mark the backup row as "processed" and
   * insert a `source: 'manual'` mirror so downstream consumers (the
   * matcher) see it.
   */
  pushBackupPunch: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Lets a punch from a control unit's memory count for its card",
        description:
          "From then on the read-out counts it with the card's own. The runner's saved result does not change by itself: see cardReadout.applyResult.",
        risk: "write",
        data: "personal",
      },
    })
    .input(z.object({ punchId: z.string().uuid().describe("`id` in control.listAllBackupPunches; one with `pushedToPunch` counts already and is left as it is") }))
    .mutation(async ({ ctx, input }) => {
      const bp = await ctx.db.punch.findUnique({ where: { id: input.punchId } });
      if (!bp || bp.eventId !== ctx.event.id || bp.source !== "backup_memory") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Backup punch ${input.punchId} not found`,
        });
      }
      // Mirror insert + flag flip + punch.recorded journal entry commit or
      // roll back together. The minted id travels in the payload so every
      // node stores the mirror under the same UUID.
      const mirrorId = uuidv7();
      const alreadyPushed = await ctx.db.$transaction(async (tx) => {
        // The flag is taken first: of two pushes at once only one adds the punch.
        const taken = await tx.punch.updateMany({ where: { id: bp.id, isOriginal: true }, data: { isOriginal: false } });
        if (taken.count === 0) return true;
        await tx.punch.create({
          data: {
            id: mirrorId,
            eventId: ctx.event.id,
            cardNo: bp.cardNo,
            controlCode: bp.controlCode,
            controlId: bp.controlId,
            unitId: bp.unitId,
            time: bp.time,
            punchedAt: bp.punchedAt,
            subSecond: bp.subSecond,
            source: "manual",
          },
        });
        await appendJournal(tx, {
          eventId: ctx.event.id,
          type: "punch.recorded",
          payload: {
            id: mirrorId,
            cardNo: bp.cardNo,
            controlCode: bp.controlCode,
            time: bp.time !== 0 ? toAbsolute(bp.time, ctx.event.zeroTime) : 0,
            origin: "backup_memory",
            // The backup row this mirrors: a peer flips that row and stores
            // the mirror as `manual`, as here (RES-08).
            pushedFrom: bp.id,
          },
        });
        return false;
      });
      return { success: true as const, alreadyPushed };
    }),

  /**
   * Bulk-import backup-memory punches for a single station.
   *
   * The ControlsPage uploader sends `punches` in the legacy
   * `{ cardNo, punchTime, punchDatetime, subSecond }` shape. The new
   * `punches` table also wants a `controlCode` and a ZeroTime-relative
   * `time`; we derive both from the station's mapped control (when
   * `controlId` is set) and rewrite `punchTime` (seconds × 10) into
   * `time`. New callers can send `{ controlCode, time, punchedAt }`
   * directly — both shapes are accepted. Either time is the station's
   * clock time (absolute deciseconds since midnight) and is stored
   * ZeroTime-relative like every other punch (RES-08).
   *
   * Imported rows are evidence only: readout, the Eventor upload and
   * LiveResults ignore `source = 'backup_memory'` rows and see a punch only
   * once it is pushed (`pushBackupPunch` adds the `manual` mirror).
   */
  importBackupPunches: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Takes in the punches a control unit kept in its memory, as evidence",
        description:
          "They count for nobody until control.pushBackupPunch takes one over. Sending the same memory twice stores it twice.",
        risk: "write",
        data: "personal",
      },
    })
    .input(
      z.object({
        controlId: z.number().int().optional().describe("The control's id: its punch code, or its number when it has none"),
        stationSerial: z.number().int().optional().describe("The unit's serial number"),
        punches: z
          .array(
            z.object({
              cardNo: z.number().int().describe("The SI card's number"),
              punchTime: z.number().int().optional().describe("The same as time"),
              punchDatetime: z.string().optional().describe("The same as punchedAt"),
              controlCode: z.number().int().optional().describe("The punch code; without it the control's"),
              time: z.number().int().optional().describe("The unit's clock, in tenths of a second since midnight"),
              punchedAt: z.string().optional().describe("Date and time as an ISO string, when the unit knows the date"),
              subSecond: z.number().int().optional().describe("The unit's own fraction of the second, in 1/256"),
            }),
          )
          .describe("The punches in the memory"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const ctrl = input.controlId
        ? await getControlByCode(ctx.db, ctx.event.id, input.controlId)
        : null;
      const controlUuid = ctrl?.id ?? null;
      const fallbackControlCode = ctrl
        ? parseInt(ctrl.codes.split(";")[0]?.trim() ?? "0", 10) || 0
        : 0;
      const unitRow = input.stationSerial
        ? await ctx.db.controlUnit.findUnique({
            where: {
              eventId_stationSerial: {
                eventId: ctx.event.id,
                stationSerial: input.stationSerial,
              },
            },
            select: { id: true },
          })
        : null;
      // Ids are minted up front so each punch.recorded entry can carry its
      // row UUID; inserts + journal entries commit or roll back together.
      const data = input.punches.map((p) => ({
        id: uuidv7(),
        eventId: ctx.event.id,
        cardNo: p.cardNo,
        controlCode: p.controlCode ?? fallbackControlCode,
        controlId: controlUuid,
        unitId: unitRow?.id ?? null,
        time: backupRelative(p.time ?? p.punchTime ?? 0, ctx.event.zeroTime),
        punchedAt: p.punchedAt
          ? new Date(p.punchedAt)
          : p.punchDatetime
            ? new Date(p.punchDatetime)
            : null,
        subSecond: p.subSecond ?? null,
        source: "backup_memory",
      }));
      const result = await ctx.db.$transaction(
        async (tx) => {
          const r = await tx.punch.createMany({ data, skipDuplicates: true });
          for (const row of data) {
            await appendJournal(tx, {
              eventId: ctx.event.id,
              type: "punch.recorded",
              payload: {
                id: row.id,
                cardNo: row.cardNo,
                controlCode: row.controlCode,
                time:
                  row.time !== 0
                    ? toAbsolute(row.time, ctx.event.zeroTime)
                    : 0,
                origin: "backup_memory",
                // Evidence only on every node until pushed (RES-08).
                backupRow: true,
              },
            });
          }
          return r;
        },
        { timeout: 60_000 },
      );
      return { ok: true as const, inserted: result.count, count: result.count };
    }),
});

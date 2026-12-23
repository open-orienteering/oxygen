/**
 * Card readout router.
 *
 * Stores raw card readouts, links them to runners, and produces a fully
 * matched result via the @oxygen/shared matcher.
 *
 * `performReadout(db, eventId, zeroTime, runnerUuid)` is the canonical
 * orchestrator — it loads runner + card + free punches + course, runs
 * `matchPunchesToCourse`, derives status via `computeStatus`, and
 * returns the legacy nested shape so the existing receipt printer and
 * web UI keep working.
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import { uuidv7 } from "uuidv7";
import { TRPCError } from "@trpc/server";
import { router, raceOperateProcedure, raceOperateRaceProcedure, kioskOrRaceOperateProcedure } from "../trpc.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import {
  parsePunches,
  PUNCH_START,
  PUNCH_FINISH,
  PUNCH_CHECK,
  mergePunchesInCardOrder,
  matchPunchesToCourse,
  computeStatus,
  computeMatchScore,
  findMatchingVariants,
  decideReadoutApply,
  hasStoredResult,
  type ReadoutGuardReason,
  voltsFromMeos,
  RunnerStatus,
  type OtherVariantMatch,
  type VariantCandidate,
  type ParsedPunch,
  type ControlMatch,
  type CardReadPayload,
  runningTimeDs,
} from "@oxygen/shared";
import { toAbsolute, toRelative, toRelativeChecked, hasTime } from "../timeConvert.js";
import {
  runnerStatusToValue,
  valueToRunnerStatus,
  runnerStatusValueSchema,
} from "../statusConvert.js";
import { absoluteTimeSchema } from "../timeConvert.js";
import { appendJournal } from "../journalEmit.js";
import { resolveCourseExpectedPositions } from "./course.js";
import { pushToGoogleSheet, type SheetRow } from "../sheetsBackup.js";
import { poolOf, assertInPool } from "../variants.js";
import { pickRunnerCard } from "../cardLink.js";
import { assertCardNotTaken, rethrowCardConflict } from "./runner.js";

/** Works with both the singleton client and a `$transaction` client. */
type Db = PrismaClient | Prisma.TransactionClient;

// Re-exports kept for backwards compatibility with code that imports
// these from this file.
export {
  parsePunches,
  computeReadId,
  computeMatchScore,
  parseCourseControls,
  matchPunchesToCourse,
  computeStatus,
  PUNCH_START,
  PUNCH_FINISH,
  PUNCH_CHECK,
  type ParsedPunch,
  type ControlMatch,
} from "@oxygen/shared";

/**
 * Parse the semicolon-separated leg-length string written by the
 * OCAD / IOF importer into a flat `number[]`. Empty / trailing
 * separators are ignored; non-numeric chunks yield `0`. Returns
 * `[]` for an empty input.
 */
export function parseLegsString(s: string | null | undefined): number[] {
  if (!s) return [];
  return s
    .split(";")
    .filter((chunk) => chunk.length > 0)
    .map((chunk) => {
      const n = parseInt(chunk, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
}

// ─── Core matcher ──────────────────────────────────────────

export interface PerformReadoutResult {
  runner: {
    id: number; // seq
    uuid: string;
    name: string;
    cardNo: number;
    startNo: number;
    clubName: string;
    clubId: number; // eventor_club_id, 0 if none
    className: string;
    classId: number; // seq
    dbStatus: number; // numeric RunnerStatus
  };
  isRentalCard: boolean;
  cardReturned: boolean;
  course: {
    id: number; // seq
    name: string;
    length: number;
    controlCount: number;
    requiredControlCount: number;
    /**
     * Per-position leg lengths in metres, parsed from the
     * semicolon-separated `Course.legs` string the importer writes.
     * `legs[i]` is the length of the leg leading INTO position `i`
     * (so `legs[0]` is start→1st control). The last entry covers the
     * leg into the finish.
     */
    legs: number[];
    orderMode: "ordered" | "free_order";
  } | null;
  timing: {
    cardStartTime: number;
    assignedStartTime: number; // ZeroTime-relative, raw runner.startTime
    startTime: number; // absolute deciseconds
    finishTime: number; // absolute deciseconds
    runningTime: number;
    rawRunningTime: number;
    runningTimeAdjustment: number;
    status: number; // numeric RunnerStatus
  };
  controls: ControlMatch[];
  extraPunches: Array<{
    controlCode: number;
    time: number;
    source: "card" | "free";
    freePunchId?: string;
  }>;
  missingControls: number[];
  rawPunchCount: number;
  freePunchCount: number;
  hasCard: boolean;
  /**
   * 0..1 — how well do the card's punches match the runner's assigned
   * course? Used by the DeviceManager to decide whether to treat a
   * card-read as a real readout or as a pre-start scan with stale data.
   */
  matchScore: number;
  /**
   * Red exit (F6c, docs/system/registration-and-readout.md §4f): when the status
   * is MP and the runner's class pools two or more variants, the other
   * pooled variants the punches validate fully against; `[]` otherwise.
   * Informational for the desk — status and course are the runner's own;
   * `cardReadout.acceptVariant` switches by hand.
   */
  otherVariantMatches: OtherVariantMatch[];
}

/**
 * Core readout: load runner + card + free punches + course, match
 * punches, derive status. Returns the full nested shape used by both
 * the receipt printer and the web readout view.
 */
export async function performReadout(
  db: Db,
  eventId: bigint,
  zeroTime: number,
  runnerUuid: string,
): Promise<PerformReadoutResult | null> {
  const runner = await db.runner.findUnique({
    where: { id: runnerUuid },
    include: {
      class: {
        select: {
          seq: true,
          name: true,
          courseId: true,
          maxTime: true,
          noTiming: true,
        },
      },
    },
  });
  if (!runner || runner.eventId !== eventId || runner.removed) return null;

  // Card: the linked row (runner.cardId) while it still has the runner's
  // card number, else the newest row for that number (API-11).
  const linked = runner.cardId
    ? await db.card.findUnique({ where: { id: runner.cardId } })
    : null;
  const linkUsable =
    !!linked && linked.eventId === eventId && !linked.removed && linked.cardNo === runner.cardNo;
  const card = pickRunnerCard(
    runner,
    linkUsable ? linked : null,
    linkUsable
      ? []
      : runner.cardNo != null
        ? await db.card.findMany({
            where: { eventId, cardNo: runner.cardNo, removed: false },
            orderBy: { updatedAt: "desc" },
            take: 1,
          })
        : [],
  );

  // Free punches (radio + manual + online-input + backup-memory).
  const freePunches =
    runner.cardNo != null
      ? await db.punch.findMany({
          // Backup-memory rows count only once pushed, through their
          // `manual` mirror (RES-08).
          where: { eventId, cardNo: runner.cardNo, removed: false, source: { not: "backup_memory" } },
          orderBy: { time: "asc" },
        })
      : [];

  // Course: per-runner override > per-class course.
  const courseId = runner.courseId ?? runner.class?.courseId ?? null;
  const course = courseId
    ? await db.course.findUnique({
        where: { id: courseId },
        select: {
          id: true,
          seq: true,
          name: true,
          lengthM: true,
          legs: true,
          orderMode: true,
        },
      })
    : null;

  // Parse card punches (the packed MeOS string format is preserved as
  // punches_raw in the new schema).
  const cardPunches = parsePunches(card?.punchesRaw ?? "");

  // DB stores all times ZeroTime-relative; matcher works in absolute.
  for (const p of cardPunches) {
    if (p.time !== 0) p.time = toAbsolute(p.time, zeroTime);
  }
  const freeParsed: ParsedPunch[] = freePunches.map((p) => ({
    type: p.controlCode,
    time: p.time !== 0 ? toAbsolute(p.time, zeroTime) : 0,
    source: "free" as const,
    freePunchId: p.id, // UUID string in the new schema
  }));

  // Card punches keep the card's order (its clock may be wrong); free punches
  // are slotted in by time. Sorting everything by time would let one punch
  // with a mis-set clock jump the queue and read as a missing control.
  const allPunches = mergePunchesInCardOrder(cardPunches, freeParsed);

  // Expected positions: full status-aware descriptors so MeOS evaluation
  // rules (Multiple, Bad/Optional/BadNoTiming skipping, NoTiming leg
  // deduction) all apply.
  const expectedPositions = course
    ? await resolveCourseExpectedPositions(db, course.id)
    : [];

  const runnerStartTime = toAbsolute(runner.startTime, zeroTime);

  const {
    matches,
    extraPunches,
    startTime,
    cardStartTime,
    finishTime: punchFinishTime,
    missingCount,
    runningTimeAdjustment,
  } = matchPunchesToCourse(allPunches, expectedPositions, runnerStartTime, {
    orderMode: course?.orderMode ?? "ordered",
  });

  // A finish keyed in by hand (Finish Station, runner edit) stands in for a
  // missing finish punch, so a card without one does not erase it (SI-10).
  const finishTime =
    punchFinishTime === 0 && runner.finishManual && runner.finishTime !== 0
      ? toAbsolute(runner.finishTime, zeroTime)
      : punchFinishTime;

  // Absolute clock times: a finish after midnight still gives the real
  // running time, not 0 (RES-16).
  const rawRunningTime = runningTimeDs(startTime, finishTime);
  const runningTime = Math.max(0, rawRunningTime - runningTimeAdjustment);

  const dbStatusNumeric = runnerStatusToValue(runner.status);
  // A DQ or hand-set result is what the runner has: receipts and the kiosk
  // show it, not the card's own verdict (RES-01).
  const statusIsFixed =
    runner.status === "dq" ||
    (runner.statusManual && dbStatusNumeric !== RunnerStatus.Unknown);
  const status = statusIsFixed ? dbStatusNumeric : computeStatus({
    finishTime,
    startTime,
    missingCount,
    runningTime,
    classMaxTime: runner.class?.maxTime ?? 0,
    classNoTiming: runner.class?.noTiming ?? false,
    transferFlags: runner.transferFlags,
    currentStatus: dbStatusNumeric,
  });

  const otherVariantMatches =
    status === RunnerStatus.MissingPunch && runner.classId
      ? await otherVariantMatchesOf(db, runner.classId, courseId, allPunches, runnerStartTime)
      : [];

  const missingControls = matches
    .filter((m) => m.status === "missing" && m.positionMode === "required")
    .map((m) => m.controlCode);
  const requiredCount = matches.filter((m) => m.positionMode !== "skipped").length;

  // Match score: how well the card's punches match the runner's course.
  // Args: (courseControlCount, matchedCount, totalCardPunches, foreignPunchCount)
  const matchedCount = matches.filter((m) => m.status === "ok").length;
  const foreignPunchCount = extraPunches.filter(
    (p) => p.source === "card",
  ).length;
  const matchScore = computeMatchScore(
    requiredCount,
    matchedCount,
    cardPunches.length,
    foreignPunchCount,
  );

  return {
    runner: {
      id: runner.seq,
      uuid: runner.id,
      name: runner.name,
      cardNo: runner.cardNo ?? 0,
      startNo: runner.startNo,
      clubName: runner.clubName,
      clubId: runner.eventorClubId ? Number(runner.eventorClubId) : 0,
      className: runner.class?.name ?? "",
      classId: runner.class?.seq ?? 0,
      dbStatus: dbStatusNumeric,
    },
    isRentalCard: runner.cardFeeCents !== 0,
    cardReturned: runner.cardReturned,
    course: course
      ? {
          id: course.seq,
          name: course.name,
          length: course.lengthM,
          controlCount: expectedPositions.length,
          requiredControlCount: requiredCount,
          legs: parseLegsString(course.legs),
          orderMode: course.orderMode,
        }
      : null,
    timing: {
      cardStartTime,
      assignedStartTime: runner.startTime,
      startTime,
      finishTime,
      runningTime,
      rawRunningTime,
      runningTimeAdjustment,
      status,
    },
    controls: matches,
    extraPunches: extraPunches.map((p) => ({
      controlCode: p.type,
      time: p.time,
      source: p.source,
      freePunchId: p.freePunchId as string | undefined,
    })),
    missingControls,
    rawPunchCount: cardPunches.length,
    freePunchCount: freeParsed.length,
    hasCard: !!card,
    matchScore,
    otherVariantMatches,
  };
}

/**
 * The class's other pooled variants (pool minus `currentCourseId`) the
 * punches validate fully against; nothing for a pool under two.
 */
async function otherVariantMatchesOf(
  db: Db,
  classId: string,
  currentCourseId: string | null,
  punches: ParsedPunch[],
  fallbackStartTime: number,
): Promise<OtherVariantMatch[]> {
  const pool = await poolOf(db, classId);
  if (pool.length < 2) return [];
  const others = pool.filter((v) => v.id !== currentCourseId);
  if (others.length === 0) return [];
  const rows = await db.course.findMany({
    where: { id: { in: others.map((v) => v.id) } },
    select: { id: true, name: true, orderMode: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const candidates: VariantCandidate[] = [];
  for (const v of others) {
    const row = byId.get(v.id);
    if (!row) continue;
    candidates.push({
      courseId: v.seq,
      variantKey: v.variantKey,
      courseName: row.name,
      orderMode: row.orderMode,
      expectedPositions: await resolveCourseExpectedPositions(db, v.id),
    });
  }
  return findMatchingVariants(punches, candidates, { fallbackStartTime });
}

/** Find a runner UUID by event + card number. */
async function findRunnerUuidByCard(
  db: PrismaClient,
  eventId: bigint,
  cardNo: number,
): Promise<string | null> {
  if (cardNo <= 0) return null;
  const r = await db.runner.findFirst({
    where: { eventId, cardNo, removed: false },
    select: { id: true },
  });
  return r?.id ?? null;
}

// ─── Schemas ───────────────────────────────────────────────

const CARD_SAYS = {
  cardNo: "The SI card's number",
  runnerId: "The runner's number, `id` in runner.list",
  time: "Tenths of a second since midnight; 0 when the punch has no time",
  headerTime: "As on the card, in tenths of a second since midnight; null or left out when it has none",
  punchId: "The punch's id: `freePunchId` in cardReadout.readoutByRunner",
} as const;

const storeReadoutInput = z.object({
  cardNo: z.number().int().positive().describe(CARD_SAYS.cardNo),
  cardType: z.string().optional().default("").describe("Such as SI9, SI11 or SIAC"),
  punches: z
    .array(
      z.object({
        controlCode: z.number().int().describe("The control's punch code"),
        time: z.number().int().describe(CARD_SAYS.time),
        subSecond: z.number().int().optional().describe("The unit's own fraction of the second, in 1/256"),
        unit: z.number().int().optional().describe("The control unit's serial number"),
      }),
    )
    .describe("The control punches in the card's order, without check, start and finish"),
  /** Optional times read off the card itself (absolute deciseconds). */
  checkTime: z.number().int().nullable().optional().describe(CARD_SAYS.headerTime),
  startTime: z.number().int().nullable().optional().describe(CARD_SAYS.headerTime),
  finishTime: z.number().int().nullable().optional().describe(CARD_SAYS.headerTime),
  voltageMv: z.number().int().optional().default(0).describe("The card's battery in millivolts; 0 when it has none"),
  batteryVoltage: z.number().int().optional().describe("The same as voltageMv, for older web bundles"), // mV
  batteryLow: z.boolean().optional().describe("The reader said that the battery is low"),
  punchesFresh: z.boolean().optional().describe("false when the punches are from an earlier day or event. They then never replace those of a result"),
  ownerData: z.record(z.string(), z.unknown()).optional().describe("Owner's name and club as written on the card"),
  metadata: z.record(z.string(), z.unknown()).optional().describe("The card's own facts, such as its battery date"),
  stationId: z.string().optional().describe("Which reader it was read at"),
  /**
   * Original read time for backup-imported readouts. When omitted, the
   * cardReadout row's `read_at` defaults to NOW(). Used by
   * `pushReadoutBackup` so replayed readouts keep their original timestamp.
   */
  readAt: z.string().datetime().optional().describe("When it was read, as an ISO time; now without it"),
});

export type StoreReadoutInput = z.infer<typeof storeReadoutInput>;

// ─── readoutHistory response shapes ────────────────────────
// `card_readouts.punches` / `owner_data` / `metadata` are JSONB written
// verbatim from storeReadoutInput; these types recover that structure
// for the client (Prisma types JSONB as JsonValue).

type ReadoutHistoryPunch = {
  controlCode: number;
  /** Absolute deciseconds (the API contract). */
  time: number;
  subSecond?: number;
  unit?: number;
};

type ReadoutHistoryOwnerData = {
  firstName?: string;
  lastName?: string;
  club?: string;
};

type ReadoutHistoryMetadata = {
  batteryDate?: string;
  productionDate?: string;
  hardwareVersion?: string;
  softwareVersion?: string;
  clearCount?: number;
};

/**
 * Hash a logical card readout so duplicates can be detected without comparing
 * the full punch list byte-for-byte. The same card + same set of punches
 * (regardless of order, which station/slot they came from, or import session)
 * always produces the same hash — used as the dedup key on
 * `card_readout_backups.punches_hash`.
 */
export function computePunchesHash(
  cardNo: number,
  punches: ReadonlyArray<{ controlCode: number; time: number }>,
): string {
  const sorted = [...punches].sort(
    (a, b) => a.time - b.time || a.controlCode - b.controlCode,
  );
  const payload = `${cardNo}|${sorted.map((p) => `${p.controlCode}:${p.time}`).join(";")}`;
  return createHash("sha256").update(payload).digest("hex");
}

// ─── Helpers used by the router ────────────────────────────

/**
 * Encode a punch list back into the MeOS-style packed string stored in
 * `cards.punches_raw`. The format `code-seconds.tenths` is what
 * `parsePunches` round-trips (it multiplies the seconds component by 10
 * to recover deciseconds).
 *
 * `time` is the canonical internal unit: ZeroTime-relative deciseconds.
 */
function encodePunchesRaw(
  punches: Array<{ controlCode: number; time: number }>,
): string {
  return punches
    .map((p) => {
      if (p.time === 0) return `${p.controlCode}-0.0`;
      const secs = Math.floor(p.time / 10);
      const tenths = p.time % 10;
      return `${p.controlCode}-${secs}.${tenths}`;
    })
    .join(";");
}

/**
 * Core logic for storing a card readout. Shared between the live-readout
 * `storeReadout` mutation, the backup-replay `pushReadoutBackup`, and the
 * offline-outbox drain (`events.push` `card.read` entries), so every readout
 * goes through the same downstream pipeline (card upsert, runner link,
 * relevance score).
 *
 * Transaction-safe: accepts a `$transaction` client, so callers can commit
 * the readout and its `card.read` journal entry atomically. The Google
 * Sheets push is therefore NOT fired here — the returned `sheetRow` is
 * ready for `pushToGoogleSheet` after the caller's transaction commits (a
 * fire-and-forget fetch must never run on a transaction client).
 */
export async function storeReadoutImpl(
  db: Db,
  eventId: bigint,
  zeroTime: number,
  input: StoreReadoutInput,
) {
  const voltageMv = input.batteryVoltage ?? input.voltageMv;

  // 1. Immutable raw readout log row. `readAt` is supplied by backup
  //    imports so replayed readouts keep their original timestamp.
  const readout = await db.cardReadout.create({
    data: {
      eventId,
      cardNo: input.cardNo,
      cardType: input.cardType,
      punches: input.punches as never,
      voltageMv,
      batteryLow: input.batteryLow ?? null,
      ownerData: (input.ownerData ?? undefined) as never,
      metadata: (input.metadata ?? undefined) as never,
      stationId: input.stationId,
      ...(input.readAt ? { readAt: new Date(input.readAt) } : {}),
    },
    select: { id: true, readAt: true },
  });

  // 2. Upsert the per-event Card row. punchesRaw is stored in
  //    ZeroTime-relative deciseconds (MeOS-style `code-seconds.tenths`
  //    so parsePunches round-trips correctly).
  //
  //    Synthesize a `start (1)` / `finish (2)` / `check (3)` punch
  //    when the card supplied those header times — the course matcher
  //    keys off them to derive startTime/finishTime.
  const synthesized: Array<{ controlCode: number; time: number }> = [];
  if (input.startTime && input.startTime > 0) {
    synthesized.push({ controlCode: 1, time: input.startTime });
  }
  if (input.finishTime && input.finishTime > 0) {
    synthesized.push({ controlCode: 2, time: input.finishTime });
  }
  if (input.checkTime && input.checkTime > 0) {
    synthesized.push({ controlCode: 3, time: input.checkTime });
  }
  const allInputPunches = [...synthesized, ...input.punches];
  const relativePunches = allInputPunches.map((p) => ({
    controlCode: p.controlCode,
    time: p.time !== 0 ? toRelative(p.time, zeroTime) : 0,
  }));
  const punchesRaw = encodePunchesRaw(relativePunches);

  const existingCard = await db.card.findFirst({
    where: { eventId, cardNo: input.cardNo, removed: false },
  });
  // RES-01: a read that would replace a stored result's punches with an empty
  // or not-fresh card (cleared hire card, an old card's punches) is held: the
  // log row keeps it, `cards.punches_raw` keeps the punches the result came
  // from, so receipts and re-evaluation stay correct. `applyResult` then asks
  // the operator (the same decision, `decideReadoutApply`).
  const linkedForHold = existingCard?.punchesRaw
    ? await db.runner.findFirst({
        where: { eventId, cardNo: input.cardNo, removed: false },
        select: { status: true, finishTime: true },
      })
    : null;
  const cardHeld =
    !!linkedForHold &&
    hasStoredResult({
      status: runnerStatusToValue(linkedForHold.status),
      finishTime: linkedForHold.finishTime,
    }) &&
    (allInputPunches.length === 0 ||
      input.punchesFresh === false ||
      // a fresh read without a finish would downgrade a finished runner
      !allInputPunches.some((p) => p.controlCode === 2));
  const card = existingCard
    ? await db.card.update({
        where: { id: existingCard.id },
        data: cardHeld
          ? { readCount: existingCard.readCount + 1, voltageMv }
          : {
              readoutId: readout.id,
              readCount: existingCard.readCount + 1,
              voltageMv,
              punchesRaw,
            },
        select: { id: true, seq: true },
      })
    : await db.card.create({
        data: {
          eventId,
          cardNo: input.cardNo,
          readoutId: readout.id,
          readCount: 1,
          voltageMv,
          punchesRaw,
        },
        select: { id: true, seq: true },
      });

  // 3. Link the card to a runner if one matches by card number.
  const runner = await db.runner.findFirst({
    where: { eventId, cardNo: input.cardNo, removed: false },
    select: { id: true, seq: true, classId: true, courseId: true },
  });
  if (runner) {
    await db.runner.update({
      where: { id: runner.id },
      data: { cardId: card.id },
    });
  }

  // 4. Quick relevance check: are *any* of these punch codes useful
  //    for the runner's assigned course? We resolve the runner's
  //    course controls and look for at least one overlapping code.
  //    Used by the kiosk / device-manager to skip "stale-card"
  //    pre-start punches from being applied.
  let punchesRelevant = false;
  let matchScore = 0;
  if (!runner?.classId) {
    // Unregistered card — fall back to event-level relevance: any
    // punch code matching a known control in this event counts.
    const codes = new Set(
      input.punches.map((p) => p.controlCode).filter((c) => c >= 30),
    );
    if (codes.size > 0) {
      const known = await db.control.findMany({
        where: { eventId, removed: false },
        select: { codes: true },
      });
      const knownCodes = new Set<number>();
      for (const k of known) {
        for (const c of k.codes.split(";")) {
          const n = parseInt(c, 10);
          if (Number.isFinite(n)) knownCodes.add(n);
        }
      }
      for (const c of codes) {
        if (knownCodes.has(c)) {
          punchesRelevant = true;
          break;
        }
      }
    }
  }
  if (runner?.classId) {
    const cls = await db.class.findUnique({
      where: { id: runner.classId },
      select: { courseId: true },
    });
    // The runner's own course (her variant, F6b) before the class's.
    const courseId = runner.courseId ?? cls?.courseId ?? null;
    if (courseId) {
      const expected = await resolveCourseExpectedPositions(
        db,
        courseId,
      );
      const expectedCodes = new Set<number>(
        expected.flatMap((e) => e.codes),
      );
      const requiredCount = expected.filter((e) => !e.skipMatching).length;
      let matchedCount = 0;
      let foreignCount = 0;
      for (const p of input.punches) {
        if (expectedCodes.has(p.controlCode)) matchedCount++;
        else if (p.controlCode >= 30) foreignCount++; // ignore start/finish/check
      }
      matchScore = computeMatchScore(
        requiredCount,
        matchedCount,
        input.punches.length,
        foreignCount,
      );
      punchesRelevant = matchScore >= 0.2;
    }
  }

  // 5. Build the Google Sheets row for the caller to fire AFTER its
  //    transaction commits (no-op downstream when no webhook configured).
  const fullName = runner
    ? await db.runner.findUnique({
        where: { id: runner.id },
        select: { name: true, clubName: true, class: { select: { name: true } } },
      })
    : null;
  const sheetRow: SheetRow = {
    timestamp: readout.readAt.toISOString(),
    cardNo: input.cardNo,
    cardType: input.cardType ?? "",
    runnerName: fullName?.name ?? "",
    className: fullName?.class?.name ?? "",
    clubName: fullName?.clubName ?? "",
    startNo: 0,
    checkTime: input.checkTime ?? null,
    startTime: input.startTime ?? null,
    finishTime: input.finishTime ?? null,
    punchCount: input.punches.length,
    punches: encodePunchesRaw(input.punches),
    punchesRelevant,
    batteryVoltage: voltageMv || null,
  };

  return {
    readoutId: readout.id,
    cardId: card.seq,
    readAt: readout.readAt.toISOString(),
    linkedRunnerId: runner?.seq ?? null,
    linkedRunnerUuid: runner?.id ?? null,
    punchesRelevant,
    matchScore,
    /** The card row kept its earlier punches (see RES-01 above). */
    cardHeld,
    sheetRow,
  };
}

// ─── Guarded apply ─────────────────────────────────────────

export interface ApplyResultOutcome {
  /** false when nothing was written (held for confirmation or protected). */
  ok: boolean;
  outcome: "applied" | "unchanged" | "needsConfirmation" | "protected";
  reason?: ReadoutGuardReason;
  /** What the runner row holds now (absolute deciseconds, numeric status). */
  status: number;
  finishTime: number;
  startTime: number;
}

/**
 * The one server step that writes a readout's result to the runner row
 * (work package 2, RES-01 / SI-10 / SI-11): runs `decideReadoutApply` against
 * the stored row, writes only what it allows and journals `result.applied`
 * only when the row changed. Used by `applyResult`, `pushReadoutBackup` and
 * the offline `result.applied` ingest (`journal: false` there, the entry is
 * already in the journal). Transaction-safe.
 */
export async function applyResultGuarded(
  db: Db,
  eventId: bigint,
  zeroTime: number,
  runnerUuid: string,
  next: {
    status: number;
    finishTime: number; // absolute deciseconds
    startTime: number; // absolute deciseconds
    punchesFresh?: boolean;
    confirmed: boolean;
  },
  opts: { journal?: boolean } = {},
): Promise<ApplyResultOutcome> {
  const runner = await db.runner.findUniqueOrThrow({
    where: { id: runnerUuid },
    select: {
      seq: true,
      cardNo: true,
      status: true,
      finishTime: true,
      startTime: true,
      statusManual: true,
      finishManual: true,
    },
  });
  const toRel = (v: number) => (v > 0 ? toRelative(v, zeroTime) : 0);
  const decision = decideReadoutApply(
    {
      status: runnerStatusToValue(runner.status),
      finishTime: runner.finishTime,
      startTime: runner.startTime,
      statusManual: runner.statusManual,
      finishManual: runner.finishManual,
    },
    {
      status: next.status,
      finishTime: toRel(next.finishTime),
      startTime: toRel(next.startTime),
      punchesFresh: next.punchesFresh,
    },
    next.confirmed,
  );
  // Stored times are ZeroTime-relative and may be negative (a start before
  // ZeroTime, a night event): only 0 means "none".
  const abs = (v: number) => (v !== 0 ? toAbsolute(v, zeroTime) : 0);
  const written = {
    status: decision.write.status,
    finishTime: abs(decision.write.finishTime),
    startTime: abs(decision.write.startTime),
  };
  if (decision.outcome === "needsConfirmation" || decision.outcome === "protected") {
    return { ok: false, outcome: decision.outcome, reason: decision.reason, ...written };
  }
  if (decision.outcome === "unchanged") {
    return { ok: true, outcome: "unchanged", ...written };
  }
  await db.runner.update({
    where: { id: runnerUuid },
    data: {
      status: valueToRunnerStatus(decision.write.status),
      finishTime: decision.write.finishTime,
      startTime: decision.write.startTime,
    },
  });
  if (opts.journal ?? true) {
    await appendJournal(db, {
      eventId,
      type: "result.applied",
      payload: {
        cardNo: runner.cardNo ?? null,
        runnerId: runner.seq,
        ...written,
        // The decision is made here; peers replay it as decided.
        confirmed: true,
      },
    });
  }
  return { ok: true, outcome: "applied", ...written };
}

// ─── Router ────────────────────────────────────────────────

export const cardReadoutRouter = router({
  /**
   * Store a raw card readout, upsert the per-event Card row, and
   * (if the cardNo matches a runner) write any radio-style punches the
   * card carries into the punches table.
   *
   * Returns a `punchesRelevant` flag the DeviceManager uses to decide
   * whether to call applyResult immediately or keep the entry as a
   * pre-start scan.
   */
  storeReadout: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Stores a card read-out: the punches, start and finish of one SI card",
        description:
          "For a read-out typed in or recovered from elsewhere; readers send their own. It does not set the runner's result: cardReadout.applyResult does. `punchesRelevant` in the answer says whether the punches fit the runner's course. With a Google Sheet set up for the event a line goes there too.",
        risk: "write",
        data: "personal",
        looseInput: "ownerData and metadata are kept as sent; see ReadoutHistoryOwnerData and ReadoutHistoryMetadata in cardReadout.ts.",
        example: { cardNo: 8123456, punches: [{ controlCode: 31, time: 361200 }, { controlCode: 32, time: 363000 }], startTime: 360000, finishTime: 366000 },
      },
    })
    .input(storeReadoutInput)
    .mutation(async ({ ctx, input }) => {
      // Readout + its card.read journal entry commit or roll back together
      // (storeReadoutImpl is transaction-safe; the Sheets push fires after).
      const result = await ctx.db.$transaction(async (tx) => {
        const r = await storeReadoutImpl(
          tx,
          ctx.event.id,
          ctx.event.zeroTime,
          input,
        );
        await appendJournal(tx, {
          eventId: ctx.event.id,
          type: "card.read",
          stationId: input.stationId,
          payload: {
            cardNo: input.cardNo,
            punches: input.punches.map((p) => ({
              controlCode: p.controlCode,
              time: p.time,
            })),
            checkTime: input.checkTime ?? undefined,
            startTime: input.startTime ?? undefined,
            finishTime: input.finishTime ?? undefined,
            cardType: input.cardType,
            // The payload battery is in VOLTS (offline-emit contract); the
            // storeReadout input carries integer mV, so convert.
            batteryVoltage:
              voltsFromMeos(input.batteryVoltage ?? input.voltageMv) ??
              undefined,
            punchesFresh: input.punchesFresh,
            ownerData: input.ownerData as CardReadPayload["ownerData"],
            metadata: input.metadata as CardReadPayload["metadata"],
          },
        });
        return r;
      });
      pushToGoogleSheet(ctx.db, ctx.event.id, result.sheetRow);
      const { sheetRow: _sheetRow, linkedRunnerUuid: _uuid, ...response } = result;
      return response;
    }),

  /**
   * Most-recent readout for a given card number — returns the matched,
   * placed, status-derived result via the matcher. Returns the legacy
   * `{ found: false }` shape when no runner is registered for this card.
   */
  readout: kioskOrRaceOperateProcedure
    .meta({
      mcp: {
        summary: "Checks an SI card's punches against its runner's course: splits, missing controls, time",
        description:
          "Times are tenths of a second since midnight, running times and splits tenths of a second. `controls` is the course with the punch for each control, `missingControls` what is missing, `extraPunches` the rest. `timing.status` is what the punches give and `runner.dbStatus` what is saved. `found` is false for a card without a runner.",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ cardNo: z.number().int().describe(CARD_SAYS.cardNo) }))
    .query(async ({ ctx, input }) => {
      const eventId = ctx.event.id;
      if (input.cardNo <= 0) {
        return { found: false as const, cardNo: input.cardNo };
      }
      const runnerUuid = await findRunnerUuidByCard(
        ctx.db,
        eventId,
        input.cardNo,
      );
      if (!runnerUuid) {
        return { found: false as const, cardNo: input.cardNo };
      }
      const result = await performReadout(
        ctx.db,
        eventId,
        ctx.event.zeroTime,
        runnerUuid,
      );
      if (!result) return { found: false as const, cardNo: input.cardNo };
      return { found: true as const, ...result };
    }),

  /**
   * Same as readout but keyed by runner seq. Used by the standalone
   * Card Readout page and by RunnerMapPreview.
   */
  readoutByRunner: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Checks a runner's punches against their course: splits, missing controls, time",
        description:
          "Times are tenths of a second since midnight, running times and splits tenths of a second. `controls` is the course with the punch for each control, `missingControls` what is missing, `extraPunches` the rest. `timing.status` is what the punches give and `runner.dbStatus` what is saved. null for a runner the event does not have. Punches added by hand or from a radio have a `freePunchId`.",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ runnerId: z.number().int().describe(CARD_SAYS.runnerId) }))
    .query(async ({ ctx, input }) => {
      const runner = await ctx.db.runner.findFirst({
        where: { eventId: ctx.event.id, seq: input.runnerId, removed: false },
        select: { id: true },
      });
      if (!runner) return null;
      return performReadout(
        ctx.db,
        ctx.event.id,
        ctx.event.zeroTime,
        runner.id,
      );
    }),

  /**
   * Apply the matcher's computed result back to the runner row
   * (start/finish/status). Used by the readout station after a card
   * read produces a real result.
   */
  applyResult: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Saves a read-out's result on the runner: start, finish and status",
        description:
          "Send `timing.startTime`, `finishTime` and `status` from cardReadout.readoutByRunner. `outcome` in the answer says what happened: applied; unchanged; protected (disqualified or set by hand, use runner.update); or needsConfirmation, when a read-out without a finish or with old punches would replace a saved result, or the runner was set as not starting. Then ask the user, and send confirmed.",
        risk: "write",
        data: "personal",
      },
    })
    .input(
      z.object({
        runnerId: z.number().int().describe(CARD_SAYS.runnerId),
        status: runnerStatusValueSchema.describe("`timing.status` of the read-out: 1 OK, 3 missing punch, 4 did not finish; all of them stand in runner.update"),
        finishTime: absoluteTimeSchema.describe("Tenths of a second since midnight; 0 for none"),
        startTime: absoluteTimeSchema.describe("Tenths of a second since midnight; 0 for none"),
        /** The reader's "punches are fresh" verdict (RES-01). */
        punchesFresh: z.boolean().optional().describe("false when the punches are from an earlier day or event"),
        /** The operator accepted replacing the stored result (never a DQ). */
        confirmed: z.boolean().optional().describe("The user has agreed that this replaces what is saved, after needsConfirmation"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const runner = await ctx.db.runner.findFirst({
        where: {
          eventId: ctx.event.id,
          seq: input.runnerId,
          removed: false,
        },
        select: { id: true },
      });
      if (!runner) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Runner ${input.runnerId} not found`,
        });
      }
      // Guard, table write and journal entry commit or roll back together.
      return ctx.db.$transaction((tx) =>
        applyResultGuarded(tx, ctx.event.id, ctx.event.zeroTime, runner.id, {
          status: input.status,
          finishTime: input.finishTime,
          startTime: input.startTime,
          punchesFresh: input.punchesFresh,
          confirmed: input.confirmed ?? false,
        }),
      );
    }),

  /**
   * Red exit (F6c, docs/system/registration-and-readout.md §5c): the official
   * accepts a run of another pooled variant. Refuses a course outside the
   * class's pool (`VARIANT_NOT_IN_POOL`), the runner's current course
   * (`VARIANT_IS_CURRENT`) and a variant the punches do not validate fully
   * against with a finish (`VARIANT_NOT_MATCHED`). Otherwise, in one
   * transaction: `runner.courseId` = the variant, status / start / finish
   * applied from the re-run readout as `applyResult` writes them, and
   * `runner.updated { courseId, variantAccepted }` + `result.applied`
   * journaled. Never called by the readout itself.
   */
  acceptVariant: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Accepts that a runner ran another variant of the course, and saves the result with it",
        description:
          "For a class whose course has variations. The punches must fit the variant completely. `otherVariantMatches` in cardReadout.readoutByRunner lists those that do.",
        risk: "write",
        data: "personal",
      },
    })
    .input(
      z.object({
        runnerId: z.number().int().describe(CARD_SAYS.runnerId),
        courseId: z.number().int().describe("The variant the runner ran, `courseId` in `otherVariantMatches`"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const runner = await ctx.db.runner.findFirst({
        where: { eventId: ctx.event.id, seq: input.runnerId, removed: false },
        select: { id: true, classId: true, cardNo: true, courseId: true, status: true, statusManual: true },
      });
      if (!runner) {
        throw new TRPCError({ code: "NOT_FOUND", message: `Runner ${input.runnerId} not found` });
      }
      if (runner.status === "dq" || runner.statusManual) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "RESULT_PROTECTED: a disqualified or hand-set result is changed by hand, not by a variant switch",
        });
      }
      const eventId = ctx.event.id;
      const zeroTime = ctx.event.zeroTime;
      return ctx.db.$transaction(async (tx) => {
        const pool = runner.classId ? await poolOf(tx, runner.classId) : [];
        const variant = assertInPool(pool, input.courseId);
        if (variant.id === runner.courseId) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `VARIANT_IS_CURRENT: the runner already runs variant ${variant.variantKey}`,
          });
        }
        await tx.runner.update({ where: { id: runner.id }, data: { courseId: variant.id } });
        const r = await performReadout(tx, eventId, zeroTime, runner.id);
        // A full match with a time: the computed status, not the display
        // list `missingControls` (which leaves out NoTiming-leg positions
        // that still count as missing); with a finish and a running time,
        // status MP ⇔ a required position missing — `findMatchingVariants`' rule.
        if (
          !r ||
          r.timing.finishTime === 0 ||
          r.timing.rawRunningTime <= 0 ||
          r.timing.status === RunnerStatus.MissingPunch
        ) {
          // Throwing rolls the course write back.
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `VARIANT_NOT_MATCHED: the punches do not validate fully against variant ${variant.variantKey}`,
          });
        }
        const { status, finishTime, startTime } = r.timing;
        await tx.runner.update({
          where: { id: runner.id },
          data: {
            status: valueToRunnerStatus(status),
            finishTime: finishTime > 0 ? toRelative(finishTime, zeroTime) : 0,
            startTime: startTime > 0 ? toRelative(startTime, zeroTime) : 0,
          },
        });
        await appendJournal(tx, {
          eventId,
          type: "runner.updated",
          payload: {
            cardNo: runner.cardNo ?? null,
            runnerId: input.runnerId,
            fields: { courseId: variant.seq, variantAccepted: true },
          },
        });
        await appendJournal(tx, {
          eventId,
          type: "result.applied",
          payload: {
            cardNo: runner.cardNo ?? null,
            runnerId: input.runnerId,
            status,
            finishTime,
            startTime,
            confirmed: true,
          },
        });
        return { ok: true as const, courseId: variant.seq, variantKey: variant.variantKey, status };
      });
    }),

  /** History of recent card readouts for the active event. */
  recent: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Lists the latest card read-outs: card, reader and time, newest first",
        risk: "read",
        data: "personal",
      },
    })
    .input(
      z
        .object({ limit: z.number().int().min(1).max(500).default(50).describe("How many") })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.cardReadout.findMany({
        where: { eventId: ctx.event.id },
        orderBy: { readAt: "desc" },
        take: input?.limit ?? 50,
      });
      return rows.map((r) => ({
        id: r.id,
        cardNo: r.cardNo,
        cardType: r.cardType,
        voltageMv: r.voltageMv,
        readAt: r.readAt.toISOString(),
        stationId: r.stationId,
      }));
    }),

  /** Look up a stored readout by id (UUID). */
  getById: raceOperateProcedure
    .meta({
      mcp: {
        summary: "One stored card read-out with its punches as they were read",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ id: z.string().uuid().describe("The read-out's id, from cardReadout.recent or cardReadout.readoutHistory") }))
    .query(async ({ ctx, input }) => {
      const r = await ctx.db.cardReadout.findUnique({
        where: { id: input.id },
      });
      if (!r || r.eventId !== ctx.event.id) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Readout not found",
        });
      }
      return {
        id: r.id,
        cardNo: r.cardNo,
        cardType: r.cardType,
        punches: r.punches,
        voltageMv: r.voltageMv,
        readAt: r.readAt.toISOString(),
      };
    }),

  /** All known cards for the event (one row per card_no). */
  /**
   * One row per card, joined with the runner that currently owns it.
   *
   * The CardsPage filter UI consumes a rich shape — `cardType`,
   * `batteryVoltage` (volts!), `punchCount`, `runner.{status,
   * isRentalCard, cardReturned}` — so we synthesise that here from the
   * latest readout + the runner row. Cards with no readout yet still
   * appear with `cardType: ""` and `batteryVoltage: null`.
   */
  cardList: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Lists the SI cards read in the event, with runner, battery and number of punches",
        description: "One row per card. `isRentalCard` and `cardReturned` tell which rented cards are still out.",
        risk: "read",
        data: "personal",
      },
    })
    .query(async ({ ctx }) => {
    const cards = await ctx.db.card.findMany({
      where: { eventId: ctx.event.id, removed: false },
      orderBy: { cardNo: "asc" },
    });
    const cardNos = cards.map((c) => c.cardNo);
    const runners = cardNos.length
      ? await ctx.db.runner.findMany({
          where: {
            eventId: ctx.event.id,
            cardNo: { in: cardNos },
            removed: false,
          },
          select: {
            seq: true,
            cardNo: true,
            name: true,
            clubName: true,
            eventorClubId: true,
            status: true,
            cardReturned: true,
            cardFeeCents: true,
            class: { select: { name: true } },
          },
        })
      : [];
    const runnerByCard = new Map(runners.map((r) => [r.cardNo, r]));

    // Latest readout per card (for cardType + battery voltage). We
    // query in one go and reduce client-side to avoid an N+1.
    const readouts = cardNos.length
      ? await ctx.db.cardReadout.findMany({
          where: { eventId: ctx.event.id, cardNo: { in: cardNos } },
          orderBy: { readAt: "desc" },
          select: {
            cardNo: true,
            cardType: true,
            voltageMv: true,
            readAt: true,
            punches: true,
          },
        })
      : [];
    const latestByCard = new Map<number, (typeof readouts)[number]>();
    for (const r of readouts) {
      if (!latestByCard.has(r.cardNo)) latestByCard.set(r.cardNo, r);
    }

    return cards.map((c) => {
      const r = runnerByCard.get(c.cardNo);
      const latest = latestByCard.get(c.cardNo) ?? null;
      const punches = latest?.punches as unknown[] | null | undefined;
      const punchCount = Array.isArray(punches) ? punches.length : 0;
      const voltageMv = latest?.voltageMv ?? c.voltageMv ?? 0;
      const batteryVoltage = voltageMv > 0 ? voltageMv / 1000 : null;
      return {
        id: c.seq,
        cardNo: c.cardNo,
        cardType: latest?.cardType ?? "",
        batteryVoltage,
        voltageMv,
        readCount: c.readCount,
        punchCount,
        hasPunches: punchCount > 0,
        modified: (latest?.readAt ?? c.updatedAt).toISOString(),
        runnerId: r?.seq ?? null,
        runnerName: r?.name ?? "",
        className: r?.class?.name ?? "",
        clubName: r?.clubName ?? "",
        runner: r
          ? {
              id: r.seq,
              name: r.name,
              clubName: r.clubName,
              clubId: r.eventorClubId ? Number(r.eventorClubId) : 0,
              className: r.class?.name ?? "",
              status: runnerStatusToValue(r.status),
              // A rented card has a fee; below 0 it is the event's (the MeOS convention).
              isRentalCard: r.cardFeeCents !== 0,
              cardReturned: r.cardReturned,
            }
          : null,
      };
    });
  }),

  /**
   * Full detail for a card — the structured shape the CardsPage drawer
   * consumes. Surfaces the parsed punches, owner data + metadata from
   * the latest readout, and the linked runner (with club + status +
   * card-return flag).
   *
   * Returns `null` when neither the card nor a readout exists for the
   * given `cardNo`, so the page can render "unknown card" gracefully.
   */
  cardDetail: raceOperateProcedure
    .meta({
      mcp: {
        summary: "One SI card: its punches with check, start and finish, its battery, owner and runner",
        description: "Times are tenths of a second since midnight. null for a card the event does not know.",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ cardNo: z.number().int().describe(CARD_SAYS.cardNo) }))
    .query(async ({ ctx, input }) => {
      const card = await ctx.db.card.findFirst({
        where: { eventId: ctx.event.id, cardNo: input.cardNo, removed: false },
      });
      const runner = await ctx.db.runner.findFirst({
        where: {
          eventId: ctx.event.id,
          cardNo: input.cardNo,
          removed: false,
        },
        select: {
          seq: true,
          name: true,
          clubName: true,
          eventorClubId: true,
          status: true,
          cardFeeCents: true,
          cardReturned: true,
          class: { select: { name: true } },
        },
      });
      const latestReadout = await ctx.db.cardReadout.findFirst({
        where: { eventId: ctx.event.id, cardNo: input.cardNo },
        orderBy: { readAt: "desc" },
      });

      if (!card && !latestReadout) return null;

      // What the card holds now: the row's own punches, which carry the start,
      // finish and check times too and which a held read does not replace
      // (RES-01). The readout log has the control punches only.
      const { zeroTime } = ctx.event;
      const punches = card?.punchesRaw
        ? parsePunches(card.punchesRaw).map((p) => ({ controlCode: p.type, time: toAbsolute(p.time, zeroTime) }))
        : ((latestReadout?.punches ?? []) as unknown as ReadoutHistoryPunch[]).map((p) => ({ controlCode: p.controlCode, time: p.time }));
      const headerTime = (code: number) => punches.find((p) => p.controlCode === code)?.time ?? null;

      const voltageMv = latestReadout?.voltageMv ?? card?.voltageMv ?? 0;
      const batteryVoltage = voltageMv > 0 ? voltageMv / 1000 : null;

      return {
        cardNo: input.cardNo,
        id: card?.seq ?? 0,
        cardType: latestReadout?.cardType ?? "",
        batteryVoltage,
        voltageMv,
        ownerData: latestReadout?.ownerData ?? null,
        metadata: latestReadout?.metadata ?? null,
        runner: runner
          ? {
              id: runner.seq,
              name: runner.name,
              className: runner.class?.name ?? "",
              clubName: runner.clubName,
              clubId: runner.eventorClubId ? Number(runner.eventorClubId) : 0,
              status: runnerStatusToValue(runner.status),
              isRentalCard: runner.cardFeeCents !== 0,
              cardReturned: runner.cardReturned,
            }
          : null,
        checkTime: headerTime(PUNCH_CHECK),
        startTime: headerTime(PUNCH_START),
        finishTime: headerTime(PUNCH_FINISH),
        punches: punches.filter((p) => ![PUNCH_START, PUNCH_FINISH, PUNCH_CHECK].includes(p.controlCode)),
        modified: (latestReadout?.readAt ?? card?.updatedAt ?? new Date()).toISOString(),
      };
    }),

  /** History of every readout for a card. */
  readoutHistory: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Every read-out of one SI card, newest first, at most 100",
        description:
          "The control punches as they were read, in tenths of a second since midnight; check, start and finish are in cardReadout.cardDetail.",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ cardNo: z.number().int().describe(CARD_SAYS.cardNo) }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.cardReadout.findMany({
        where: { eventId: ctx.event.id, cardNo: input.cardNo },
        orderBy: { readAt: "desc" },
        take: 100,
      });
      return rows.map((r) => ({
        id: r.id,
        cardNo: r.cardNo,
        cardType: r.cardType,
        // Stored verbatim from storeReadout input — absolute deciseconds,
        // control punches only (start/finish/check header times live on
        // the Card row, not the immutable readout log).
        punches: r.punches as unknown as ReadoutHistoryPunch[],
        /** Battery voltage in volts, or null when the station reported none. */
        batteryVoltage: r.voltageMv > 0 ? r.voltageMv / 1000 : null,
        batteryLow: r.batteryLow,
        ownerData: r.ownerData as ReadoutHistoryOwnerData | null,
        metadata: r.metadata as ReadoutHistoryMetadata | null,
        readAt: r.readAt.toISOString(),
        stationId: r.stationId,
      }));
    }),

  /**
   * Link a card to a runner manually.
   *
   * Accepts either `{ cardNo }` (the new shape) or `{ cardId }` (the
   * legacy seq-based shape — the CardsPage drawer still passes this).
   * `runnerId` is the runner's seq, or `null` to unlink. The card row
   * is created if it doesn't exist yet.
   */
  linkCardToRunner: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Gives an SI card to a runner, or takes it from the runner who has it",
        description:
          "Give cardNo. A card another runner has is a CONFLICT: take it from them first. The runner's saved result stays as it is.",
        risk: "write",
        data: "personal",
      },
    })
    .input(
      z.object({
        cardNo: z.number().int().optional().describe(CARD_SAYS.cardNo),
        cardId: z.number().int().optional().describe("Instead of cardNo: the card's `id` in cardReadout.cardList"),
        runnerId: z.number().int().nullable().describe(`${CARD_SAYS.runnerId}; null takes the card from whoever has it`),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      let cardNo = input.cardNo;
      if (!cardNo && input.cardId) {
        const c = await ctx.db.card.findFirst({
          where: { eventId: ctx.event.id, seq: input.cardId },
          select: { cardNo: true },
        });
        if (!c) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Card #${input.cardId} not found.`,
          });
        }
        cardNo = c.cardNo;
      }
      if (!cardNo) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Provide cardNo or cardId.",
        });
      }
      if (input.runnerId === null) {
        // Unlink: clear cardNo on any runner currently holding it.
        const affected = await ctx.db.runner.findMany({
          where: { eventId: ctx.event.id, cardNo, removed: false },
          select: { id: true, seq: true },
        });
        await ctx.db.$transaction(async (tx) => {
          await tx.runner.updateMany({
            where: { id: { in: affected.map((r) => r.id) } },
            // The card link goes with the number (API-11).
            data: { cardNo: null, cardId: null },
          });
          for (const r of affected) {
            await appendJournal(tx, {
              eventId: ctx.event.id,
              type: "runner.updated",
              // Resolve by the card being unlinked; 0 → NULL on replay.
              payload: { cardNo, runnerId: r.seq, fields: { cardNo: 0 } },
            });
          }
        });
        return { ok: true as const };
      }
      const runnerSeq = input.runnerId; // narrowed to number by the guard above
      const runner = await ctx.db.runner.findFirst({
        where: { eventId: ctx.event.id, seq: runnerSeq, removed: false },
        select: { id: true, cardNo: true },
      });
      if (!runner) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Runner not found",
        });
      }
      // One card per event: linking a card another runner holds is refused,
      // as on create and update (API-11). Unlink it from that runner first.
      await assertCardNotTaken(ctx.db, ctx.event.id, cardNo, runner.id);
      const card = await ctx.db.card.findFirst({
        where: { eventId: ctx.event.id, cardNo, removed: false },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      });
      await ctx.db.$transaction(async (tx) => {
        await tx.runner.update({
          where: { id: runner.id },
          data: { cardNo, cardId: card?.id ?? null },
        });
        await appendJournal(tx, {
          eventId: ctx.event.id,
          type: "runner.updated",
          payload: {
            cardNo: runner.cardNo ?? null, // pre-link card resolves the peer row
            runnerId: runnerSeq,
            fields: { cardNo },
          },
        });
      }).catch((err: unknown) => rethrowCardConflict(err, cardNo));
      return { ok: true as const };
    }),

  /** Append a free punch to a card. */
  addPunch: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Adds a punch by hand to an SI card, such as one a unit did not write",
        description:
          "The read-out counts it with the card's own. The saved result does not change by itself: check cardReadout.readoutByRunner, then cardReadout.applyResult.",
        risk: "write",
        data: "personal",
      },
    })
    .input(
      z.object({
        cardNo: z.number().int().describe(CARD_SAYS.cardNo),
        controlCode: z.number().int().describe("The control's punch code; 1 for a start punch, 2 for a finish punch"),
        time: z.number().int().describe(CARD_SAYS.time), // absolute deciseconds
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const zeroTime = ctx.event.zeroTime;
      const control = await ctx.db.control.findFirst({
        where: {
          eventId: ctx.event.id,
          codes: { contains: String(input.controlCode) },
          removed: false,
        },
        select: { id: true },
      });
      // Table write + journal entry commit or roll back together. The punch
      // id is minted here and travels in the payload so every node stores
      // the row under the same UUID (punch edits address it by id).
      const punchId = uuidv7();
      await ctx.db.$transaction(async (tx) => {
        await tx.punch.create({
          data: {
            id: punchId,
            eventId: ctx.event.id,
            cardNo: input.cardNo,
            controlCode: input.controlCode,
            controlId: control?.id ?? null,
            time: input.time > 0 ? toRelativeChecked(input.time, zeroTime) : 0,
            source: "manual",
            isOriginal: false,
          },
        });
        await appendJournal(tx, {
          eventId: ctx.event.id,
          type: "punch.recorded",
          payload: {
            id: punchId,
            cardNo: input.cardNo,
            controlCode: input.controlCode,
            time: input.time, // absolute deciseconds (portable)
            origin: "manual",
          },
        });
      });
      return { ok: true as const };
    }),

  /** Remove a free punch by id (UUID). */
  removePunch: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Removes a punch that was added by hand or came from a radio control",
        description: "A punch the card itself has cannot be removed. The saved result does not change by itself.",
        risk: "write",
        data: "personal",
      },
    })
    .input(z.object({ punchId: z.string().uuid().describe(CARD_SAYS.punchId) }))
    .mutation(async ({ ctx, input }) => {
      const p = await ctx.db.punch.findFirst({
        where: { id: input.punchId, eventId: ctx.event.id },
      });
      if (!p) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Punch not found" });
      }
      // Table write + journal entry commit or roll back together.
      await ctx.db.$transaction(async (tx) => {
        await tx.punch.update({
          where: { id: p.id },
          data: { removed: true },
        });
        await appendJournal(tx, {
          eventId: ctx.event.id,
          type: "punch.removed",
          payload: {
            id: p.id,
            cardNo: p.cardNo,
            controlCode: p.controlCode,
            time: p.time !== 0 ? toAbsolute(p.time, ctx.event.zeroTime) : 0,
          },
        });
      });
      return { ok: true as const };
    }),

  /** Adjust the time on an existing free punch. */
  updatePunchTime: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Changes the time of a punch that was added by hand or came from a radio control",
        description: "The saved result does not change by itself.",
        risk: "write",
        data: "personal",
      },
    })
    .input(z.object({ punchId: z.string().uuid().describe(CARD_SAYS.punchId), time: z.number().int().describe(CARD_SAYS.time) }))
    .mutation(async ({ ctx, input }) => {
      const zeroTime = ctx.event.zeroTime;
      const p = await ctx.db.punch.findFirst({
        where: { id: input.punchId, eventId: ctx.event.id },
      });
      if (!p) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Punch not found" });
      }
      // Table write + journal entry commit or roll back together.
      await ctx.db.$transaction(async (tx) => {
        await tx.punch.update({
          where: { id: p.id },
          data: {
            time: input.time > 0 ? toRelativeChecked(input.time, zeroTime) : 0,
            isOriginal: false,
          },
        });
        await appendJournal(tx, {
          eventId: ctx.event.id,
          type: "punch.updated",
          payload: {
            id: p.id,
            cardNo: p.cardNo,
            controlCode: p.controlCode,
            oldTime: p.time !== 0 ? toAbsolute(p.time, zeroTime) : 0,
            time: input.time,
          },
        });
      });
      return { ok: true as const };
    }),

  // ─── Readout-station backup memory recovery ─────────────────
  //
  // When a readout station's `M_READOUT` backup memory is dumped via
  // `webserial.readBackupMemory`, the parsed records are staged here for
  // operator review on the BackupPunchesPage's "Card readouts" tab before
  // being replayed through the normal `storeReadout` pipeline.

  /**
   * Bulk-import parsed readout-backup records. Idempotent: the
   * `(eventId, punchesHash)` unique constraint silently drops re-imports.
   */
  importReadoutBackups: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Takes in the read-outs a reader kept in its memory, for review",
        description:
          "They change no result until cardReadout.pushReadoutBackup takes one over. One that is there already is skipped and counted in `duplicates`.",
        risk: "write",
        data: "personal",
        looseInput: "ownerData is kept as sent; see ReadoutHistoryOwnerData in cardReadout.ts.",
      },
    })
    .input(
      z.object({
        stationSerial: z.number().int().optional().describe("The reader's serial number"),
        records: z
          .array(
            z.object({
              slotAddress: z.number().int().describe("Where in the reader's memory it was"),
              cardNo: z.number().int().positive().describe(CARD_SAYS.cardNo),
              cardType: z.string().optional().default("").describe("Such as SI9, SI11 or SIAC"),
              punches: z
                .array(
                  z.object({
                    controlCode: z.number().int().describe("The control's punch code"),
                    time: z.number().int().describe(CARD_SAYS.time),
                    subSecond: z.number().int().optional().describe("The unit's own fraction of the second, in 1/256"),
                  }),
                )
                .describe("The control punches in the card's order"),
              startTime: z.number().int().nullable().optional().describe(CARD_SAYS.headerTime),
              finishTime: z.number().int().nullable().optional().describe(CARD_SAYS.headerTime),
              checkTime: z.number().int().nullable().optional().describe(CARD_SAYS.headerTime),
              clearTime: z.number().int().nullable().optional().describe(CARD_SAYS.headerTime),
              ownerData: z.record(z.string(), z.unknown()).optional().describe("Owner's name and club as written on the card"),
              /** Hex-encoded raw slot bytes (optional, for forensics). */
              rawBytesHex: z.string().optional().describe("The memory's own bytes in hexadecimal, kept for later"),
            }),
          )
          .describe("One per read-out in the memory"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const eventId = ctx.event.id;
      const data = input.records.map((r) => ({
        eventId,
        stationSerial: input.stationSerial ?? null,
        slotAddress: r.slotAddress,
        cardNo: r.cardNo,
        cardType: r.cardType ?? "",
        punches: r.punches as never,
        startTime: r.startTime ?? null,
        finishTime: r.finishTime ?? null,
        checkTime: r.checkTime ?? null,
        clearTime: r.clearTime ?? null,
        ownerData: (r.ownerData ?? undefined) as never,
        punchesHash: computePunchesHash(r.cardNo, r.punches),
        rawBytes: r.rawBytesHex
          ? Buffer.from(r.rawBytesHex, "hex")
          : null,
      }));
      const result = await ctx.db.cardReadoutBackup.createMany({
        data,
        skipDuplicates: true,
      });
      return {
        ok: true as const,
        inserted: result.count,
        duplicates: input.records.length - result.count,
      };
    }),

  /**
   * List backup readouts for the event, with the enrichment the
   * BackupPunchesPage's "Card readouts" tab needs to render match-status
   * badges: linked runner (if any), and whether the row has already been
   * pushed into card_readouts.
   */
  listReadoutBackups: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Lists the read-outs taken in from readers' memories, with runner and what became of them",
        description: "`matchStatus`: pending can be taken over, pushed already is, no_runner has a card nobody has, and gives nobody a result when it is taken over.",
        risk: "read",
        data: "personal",
      },
    })
    .query(async ({ ctx }) => {
    const eventId = ctx.event.id;
    const rows = await ctx.db.cardReadoutBackup.findMany({
      where: { eventId },
      orderBy: { importedAt: "desc" },
      select: {
        id: true,
        stationSerial: true,
        slotAddress: true,
        cardNo: true,
        cardType: true,
        punches: true,
        startTime: true,
        finishTime: true,
        checkTime: true,
        clearTime: true,
        originalReadAt: true,
        ownerData: true,
        importedAt: true,
        pushedAt: true,
        pushedReadoutId: true,
      },
    });
    if (rows.length === 0) return [];

    // Look up runners by cardNo so the UI can render names + a "no runner"
    // status badge for cards that aren't registered.
    const cardNos = Array.from(new Set(rows.map((r) => r.cardNo)));
    const runners = await ctx.db.runner.findMany({
      where: { eventId, cardNo: { in: cardNos }, removed: false },
      select: {
        seq: true,
        cardNo: true,
        name: true,
        clubName: true,
        class: { select: { name: true } },
      },
    });
    const runnerByCard = new Map(runners.map((r) => [r.cardNo, r]));

    return rows.map((r) => {
      const runner = runnerByCard.get(r.cardNo) ?? null;
      let matchStatus: "pushed" | "no_runner" | "pending";
      if (r.pushedAt) matchStatus = "pushed";
      else if (!runner) matchStatus = "no_runner";
      else matchStatus = "pending";
      const punchCount = Array.isArray(r.punches) ? r.punches.length : 0;
      return {
        id: r.id,
        stationSerial: r.stationSerial,
        slotAddress: r.slotAddress,
        cardNo: r.cardNo,
        cardType: r.cardType,
        punches: r.punches,
        punchCount,
        startTime: r.startTime,
        finishTime: r.finishTime,
        checkTime: r.checkTime,
        clearTime: r.clearTime,
        originalReadAt: r.originalReadAt
          ? r.originalReadAt.toISOString()
          : null,
        ownerData: r.ownerData,
        importedAt: r.importedAt.toISOString(),
        pushedAt: r.pushedAt ? r.pushedAt.toISOString() : null,
        pushedReadoutId: r.pushedReadoutId,
        matchStatus,
        runner: runner
          ? {
              id: runner.seq,
              name: runner.name,
              clubName: runner.clubName,
              className: runner.class?.name ?? "",
            }
          : null,
      };
    });
  }),

  /**
   * Promote a staged backup readout into card_readouts. Calls the same
   * `storeReadoutImpl` core that live readouts use, so the runner gets
   * the normal cardReadout + Card upsert + runner-link side effects.
   *
   * Idempotent: re-pushing a row that was already pushed returns the
   * existing pushedReadoutId without doing the work twice.
   */
  pushReadoutBackup: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Takes over a read-out from a reader's memory, with the time it was read then",
        description:
          "The runner gets the result, unless what is saved is protected or needs a yes: `apply.outcome` says which, and cardReadout.applyResult with confirmed is the way after the yes. `apply` is null when nobody has the card or its punches do not fit the course. With a Google Sheet set up for the event a line goes there too.",
        risk: "write",
        data: "personal",
      },
    })
    .input(z.object({ backupId: z.string().uuid().describe("`id` in cardReadout.listReadoutBackups") }))
    .mutation(async ({ ctx, input }) => {
      const eventId = ctx.event.id;
      const zeroTime = ctx.event.zeroTime;
      const backup = await ctx.db.cardReadoutBackup.findUnique({
        where: { id: input.backupId },
      });
      if (!backup || backup.eventId !== eventId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Backup readout ${input.backupId} not found`,
        });
      }
      if (backup.pushedAt && backup.pushedReadoutId) {
        // Already pushed — return the previous result idempotently.
        return {
          ok: true as const,
          alreadyPushed: true as const,
          pushedReadoutId: backup.pushedReadoutId,
        };
      }
      const punches = (backup.punches as unknown) as Array<{
        controlCode: number;
        time: number;
        subSecond?: number;
      }>;
      const stationId = backup.stationSerial
        ? `backup-${backup.stationSerial}`
        : `backup-${input.backupId}`;
      const readAt = backup.originalReadAt ?? backup.importedAt;
      // Readout, staging-row flip and the card.read journal entry commit or
      // roll back together. The payload carries the ORIGINAL read time so
      // the applying node's dedupe window and read_at both use it.
      const result = await ctx.db.$transaction(async (tx) => {
        const r = await storeReadoutImpl(tx, eventId, zeroTime, {
          cardNo: backup.cardNo,
          cardType: backup.cardType,
          punches,
          startTime: backup.startTime,
          finishTime: backup.finishTime,
          checkTime: backup.checkTime,
          voltageMv: 0,
          ownerData:
            (backup.ownerData as Record<string, unknown> | null) ?? undefined,
          stationId,
          readAt: readAt.toISOString(),
        });
        await tx.cardReadoutBackup.update({
          where: { id: backup.id },
          data: {
            pushedAt: new Date(),
            pushedReadoutId: r.readoutId,
          },
        });
        // SI-11: apply the result as a live readout would, under the same
        // guards (never over a DQ or hand-set result; a worse read is held).
        let apply: ApplyResultOutcome | null = null;
        if (r.linkedRunnerUuid && r.punchesRelevant) {
          const computed = await performReadout(tx, eventId, zeroTime, r.linkedRunnerUuid);
          if (computed) {
            apply = await applyResultGuarded(tx, eventId, zeroTime, r.linkedRunnerUuid, {
              status: computed.timing.status,
              finishTime: computed.timing.finishTime,
              startTime: computed.timing.startTime,
              confirmed: false,
            });
          }
        }
        await appendJournal(tx, {
          eventId,
          type: "card.read",
          stationId,
          payload: {
            cardNo: backup.cardNo,
            punches: punches.map((p) => ({
              controlCode: p.controlCode,
              time: p.time,
            })),
            checkTime: backup.checkTime ?? undefined,
            startTime: backup.startTime ?? undefined,
            finishTime: backup.finishTime ?? undefined,
            cardType: backup.cardType,
            readAt: readAt.getTime(),
          },
        });
        return { ...r, apply };
      });
      pushToGoogleSheet(ctx.db, eventId, result.sheetRow);
      return {
        apply: result.apply,
        ok: true as const,
        alreadyPushed: false as const,
        pushedReadoutId: result.readoutId,
        punchesRelevant: result.punchesRelevant,
        matchScore: result.matchScore,
        linkedRunnerId: result.linkedRunnerId,
      };
    }),
});

// Silence unused-import warning until other tooling consumes the constant.
void RunnerStatus;

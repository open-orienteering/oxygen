import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  router,
  viewProcedure,
  manageRaceProcedure,
  raceOperateRaceProcedure,
  kioskOrRaceOperateProcedure,
} from "../trpc.js";
import { absoluteTimeSchema, toAbsolute, toRelative, toRelativeChecked, hasTime, hasStartedByClock, eventNowDs, eventTimeZone, nowMeosDate, nowMeosTime } from "../timeConvert.js";
import { RunnerStatus, type RunnerDetail, type RunnerInfo, type RunnerEventorDiff } from "@oxygen/shared";
import {
  runnerStatusToValue,
  valueToRunnerStatus,
  runnerStatusValueSchema,
} from "../statusConvert.js";
import { appendJournal } from "../journalEmit.js";
import { liveCardId } from "../cardLink.js";
import {
  EVENTOR_DIFF_FIELDS,
  asRunnerSnapshot,
  runnerEventorDiff,
  type EventorDiffField,
} from "../eventor-merge.js";
import { assertInPool, assignVariant, poolOf } from "../variants.js";

/**
 * Runner router. All inputs/outputs use the per-event integer `seq` as the
 * public `id`; internal Prisma calls translate seq → UUID at the boundary.
 */

// ─── Helpers ───────────────────────────────────────────────

/** Normalize legacy YYYYMMDD birth-year encoding to plain YYYY. */
export function normalizeBirthYear(val: number): number {
  if (val > 9999) return Math.floor(val / 10000);
  return val;
}

/**
 * Resolve a runner by its per-event seq. Returns the row (incl. id UUID,
 * which is needed for Prisma writes), or throws NOT_FOUND.
 */
export async function getRunnerBySeq(
  db: import("../generated/prisma/client.js").PrismaClient,
  eventId: bigint,
  seq: number,
) {
  const r = await db.runner.findFirst({
    where: { eventId, seq, removed: false },
  });
  if (!r) {
    throw new TRPCError({ code: "NOT_FOUND", message: `Runner ${seq} not found` });
  }
  return r;
}

/** Resolve a class seq to its UUID. */
async function classSeqToId(
  db: import("../generated/prisma/client.js").PrismaClient | import("../generated/prisma/client.js").Prisma.TransactionClient,
  eventId: bigint,
  seq: number,
): Promise<string> {
  const cls = await db.class.findFirst({
    where: { eventId, seq, removed: false },
    select: { id: true },
  });
  if (!cls) {
    throw new TRPCError({ code: "NOT_FOUND", message: `Class ${seq} not found` });
  }
  return cls.id;
}

/**
 * Translate a portable runner patch (the flat `runner.update` input shape /
 * the `runner.updated` journal `fields`) into Prisma `data`. Times arrive as
 * absolute deciseconds, `classId` as a class `seq`, `status` numeric, and the
 * legacy `clubId` as an Eventor club id — all converted here. Shared between
 * the `runner.update` mutation and the journal apply path (`events.push`),
 * so a shipped entry replays through exactly the same translation.
 */
export async function buildRunnerUpdateData(
  db: import("../generated/prisma/client.js").PrismaClient | import("../generated/prisma/client.js").Prisma.TransactionClient,
  eventId: bigint,
  zeroTime: number,
  fields: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const get = <T>(k: string): T | undefined =>
    (fields[k] === undefined ? undefined : (fields[k] as T));

  const data: Record<string, unknown> = {};
  const cardNo = get<number | null>("cardNo");
  if (get<string>("name") !== undefined) data.name = get<string>("name");
  if (cardNo !== undefined) {
    data.cardNo = cardNo && cardNo > 0 ? cardNo : null;
    // The card link follows the number (API-11): the newest card row read
    // for the new number in this event, or none. A stale link would make the
    // readout and the Eventor export use the previous card's punches.
    data.cardId = data.cardNo != null ? await liveCardId(db, eventId, data.cardNo as number) : null;
  }
  if (get<string>("clubName") !== undefined)
    data.clubName = get<string>("clubName");
  if (fields.eventorClubId !== undefined)
    data.eventorClubId = fields.eventorClubId;
  // Legacy clubId → eventorClubId + (best-effort) clubName.
  if (fields.clubId !== undefined) {
    const cid = fields.clubId as number | null;
    if (cid && cid > 0) {
      data.eventorClubId = BigInt(cid);
      const dir = await db.clubDirectory.findUnique({
        where: { eventorId: BigInt(cid) },
        select: { name: true },
      });
      if (dir?.name) data.clubName = dir.name;
    } else {
      data.eventorClubId = null;
      data.clubName = "";
    }
  }
  if (get<number>("classId") !== undefined) {
    data.classId = await classSeqToId(db, eventId, get<number>("classId")!);
  }
  // The runner's own course (a variant, docs/course-layer.md §12): a course
  // seq, or null for "the class's". F6 journals `null` when a variant
  // vanishes; F6b writes seqs.
  if (fields.courseId === null) {
    data.courseId = null;
  } else if (typeof fields.courseId === "number") {
    const course = await db.course.findFirst({
      where: { eventId, seq: fields.courseId },
      select: { id: true },
    });
    if (!course) {
      throw new TRPCError({ code: "NOT_FOUND", message: `Course ${fields.courseId} not found` });
    }
    data.courseId = course.id;
  }
  if (get<number>("startNo") !== undefined) data.startNo = get<number>("startNo");
  if (get<number>("startTime") !== undefined) {
    const st = get<number>("startTime")!;
    data.startTime = st > 0 ? toRelative(st, zeroTime) : st;
  }
  if (get<number>("birthYear") !== undefined)
    data.birthYear = get<number>("birthYear");
  if (get<string>("sex") !== undefined) data.sex = get<string>("sex");
  if (get<string>("nationality") !== undefined)
    data.nationality = get<string>("nationality");
  if (get<string>("phone") !== undefined) data.phone = get<string>("phone");
  if (get<string>("bib") !== undefined) data.bib = get<string>("bib");
  if (get<number>("status") !== undefined)
    data.status = valueToRunnerStatus(get<number>("status")!);
  if (get<number>("finishTime") !== undefined) {
    const ft = get<number>("finishTime")!;
    data.finishTime = ft > 0 ? toRelative(ft, zeroTime) : ft;
  }
  if (get<number>("fee") !== undefined) data.feeCents = get<number>("fee");
  if (get<number>("paid") !== undefined) data.paidCents = get<number>("paid");
  if (get<number>("payMode") !== undefined) data.payMode = get<number>("payMode");
  if (get<number>("cardFee") !== undefined)
    data.cardFeeCents = get<number>("cardFee");
  if (get<boolean>("cardReturned") !== undefined)
    data.cardReturned = get<boolean>("cardReturned");
  return data;
}

/**
 * Which hand-set flags a runner patch implies (RES-01 / SI-10). A status or
 * finish the patch actually changes is "by hand": `statusManual` /
 * `finishManual` then stop a later card read from overwriting it. Setting
 * the status back to unknown, or the finish to 0, clears the flag. A form
 * that resends the stored value changes nothing, so it sets no flag.
 */
export function manualFlagsFor(
  fields: Record<string, unknown>,
  zeroTime: number,
  current: { status: string; finishTime: number },
): { statusManual?: boolean; finishManual?: boolean } {
  const out: { statusManual?: boolean; finishManual?: boolean } = {};
  if (typeof fields.status === "number") {
    const next = valueToRunnerStatus(fields.status);
    if (next !== current.status) out.statusManual = next !== "unknown";
  }
  if (typeof fields.finishTime === "number") {
    const ft = fields.finishTime;
    const rel = ft > 0 ? toRelative(ft, zeroTime) : ft;
    if (rel !== current.finishTime) out.finishManual = rel !== 0;
  }
  return out;
}

/** Throw CONFLICT if `cardNo` is already used by another runner in this event. */
export async function assertCardNotTaken(
  db: import("../generated/prisma/client.js").PrismaClient,
  eventId: bigint,
  cardNo: number | null | undefined,
  excludeId?: string,
): Promise<void> {
  if (cardNo == null || cardNo <= 0) return;
  const existing = await db.runner.findFirst({
    where: {
      eventId,
      cardNo,
      removed: false,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true, name: true, seq: true },
  });
  if (existing) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Card ${cardNo} is already assigned to ${existing.name} (runner #${existing.seq})`,
    });
  }
}

/**
 * A card write that lost the race against another desk (the check above
 * passed, then the partial unique index `runners_event_id_card_no_key`
 * refused the row) answers the same CONFLICT as the check, not a 500.
 */
export function rethrowCardConflict(err: unknown, cardNo: number | null | undefined): never {
  const e = err as { code?: unknown; message?: unknown; meta?: unknown } | null;
  const text = `${String(e?.message ?? "")} ${JSON.stringify(e?.meta ?? "")}`;
  if (e?.code === "P2002" && (/card_no/.test(text) || /cardNo/.test(text))) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Card ${cardNo ?? ""} is already assigned to another runner`,
    });
  }
  throw err;
}

// ─── Schemas ───────────────────────────────────────────────

/** What each field of a runner is, for the inputs below (docs/system/mcp.md §1.3). */
const RUNNER_SAYS = {
  id: "The runner's number, `id` in runner.list",
  name: "First name, then last name",
  cardNo: "SI card number, one runner per card in the event; 0 or null for none",
  clubName: "The club's name, also for a club that Eventor does not have",
  eventorClubId: "The club's Eventor id, from club.searchDirectory or club.list",
  classId: "The class's number, `id` in class.list",
  startNo: "Start number (bib order); 0 for none",
  startTime: "Tenths of a second since midnight; 0 for none, and never the event's zero time itself",
  birthYear: "Year with four digits; 0 when not known",
  sex: '"M", "F" or empty',
  nationality: "Country code with three letters, such as SWE; may be empty",
  phone: "Phone number",
  bib: "Text on the bib, when it is not the start number",
  status:
    "0 none yet, 1 OK, 2 no timing, 3 missing punch, 4 did not finish, 5 disqualified, 6 over the maximum time, 15 out of competition, 20 did not start, 21 cancelled, 99 not competing",
  finishTime: "Tenths of a second since midnight; 0 for none",
  fee: "Entry fee in whole kronor",
  paid: "Paid so far, in whole kronor",
  payMode: "0 not said, 1 invoice, 2 on site, 3 card, 4 Swish, 5 cash",
  cardFee: "Fee for a rented SI card in whole kronor; 0 for the runner's own card, below 0 for the event's card fee",
  cardReturned: "The rented card is back",
  courseId: "The variant this runner runs, for a class whose course has variations: `courseId` under `variants` in class.detail",
} as const;

const runnerCreateSchema = z.object({
  name: z.string().min(1).describe(RUNNER_SAYS.name),
  cardNo: z.number().int().nonnegative().nullable().optional().describe(RUNNER_SAYS.cardNo),
  clubName: z.string().optional().default("").describe(RUNNER_SAYS.clubName),
  eventorClubId: z.number().int().optional().describe(RUNNER_SAYS.eventorClubId),
  classId: z.number().int().describe(RUNNER_SAYS.classId), // seq
  startNo: z.number().int().optional().default(0).describe(RUNNER_SAYS.startNo),
  startTime: absoluteTimeSchema.optional().default(0).describe(RUNNER_SAYS.startTime),
  birthYear: z.number().int().optional().default(0).describe(RUNNER_SAYS.birthYear),
  sex: z.string().optional().default("").describe(RUNNER_SAYS.sex),
  nationality: z.string().optional().default("").describe(RUNNER_SAYS.nationality),
  phone: z.string().optional().default("").describe(RUNNER_SAYS.phone),
  status: runnerStatusValueSchema.optional().describe(RUNNER_SAYS.status),
  finishTime: absoluteTimeSchema.optional().describe(RUNNER_SAYS.finishTime),
  fee: z.number().int().optional().default(0).describe(RUNNER_SAYS.fee),
  paid: z.number().int().optional().default(0).describe(RUNNER_SAYS.paid),
  payMode: z.number().int().optional().default(0).describe(RUNNER_SAYS.payMode),
  cardFee: z.number().int().optional().default(0).describe(RUNNER_SAYS.cardFee),
  /** The runner's variant (course seq) in a pooled class; absent → the least-populated one (F6b). */
  courseId: z.number().int().positive().optional().describe(`${RUNNER_SAYS.courseId}. Without it the one with the fewest runners`),
});

const runnerUpdateSchema = z.object({
  name: z.string().min(1).optional().describe(RUNNER_SAYS.name),
  cardNo: z.number().int().nonnegative().nullable().optional().describe(RUNNER_SAYS.cardNo),
  clubName: z.string().optional().describe(RUNNER_SAYS.clubName),
  eventorClubId: z.number().int().nullable().optional().describe(`${RUNNER_SAYS.eventorClubId}; null for none. Send clubName with it`),
  classId: z.number().int().optional().describe(RUNNER_SAYS.classId),
  startNo: z.number().int().optional().describe(RUNNER_SAYS.startNo),
  startTime: absoluteTimeSchema.optional().describe(RUNNER_SAYS.startTime),
  birthYear: z.number().int().optional().describe(RUNNER_SAYS.birthYear),
  sex: z.string().optional().describe(RUNNER_SAYS.sex),
  nationality: z.string().optional().describe(RUNNER_SAYS.nationality),
  phone: z.string().optional().describe(RUNNER_SAYS.phone),
  /** Free-text bib; the inline editor's field was silently dropped before (package 11). */
  bib: z.string().optional().describe(RUNNER_SAYS.bib),
  status: runnerStatusValueSchema.optional().describe(RUNNER_SAYS.status),
  finishTime: absoluteTimeSchema.optional().describe(RUNNER_SAYS.finishTime),
  fee: z.number().int().optional().describe(RUNNER_SAYS.fee),
  paid: z.number().int().optional().describe(RUNNER_SAYS.paid),
  payMode: z.number().int().optional().describe(RUNNER_SAYS.payMode),
  cardFee: z.number().int().optional().describe(RUNNER_SAYS.cardFee),
  cardReturned: z.boolean().optional().describe(RUNNER_SAYS.cardReturned),
  /** The runner's variant (course seq) in a pooled class; null → re-dealt (F6b). */
  courseId: z.number().int().positive().nullable().optional().describe(`${RUNNER_SAYS.courseId}; null deals one`),
});

/** `clubId` of older web bundles: the club's Eventor id, with the name from the directory. */
const legacyClubId = z
  .number()
  .int()
  .nullable()
  .optional()
  .describe("The club's Eventor id alone: the name comes from the club directory. 0 or null for no club");

/**
 * Where a runner differs from Eventor's last value, for the list badge and
 * filter (docs/system/eventor-sync.md). `undefined` keys keep the JSON small
 * for runners that were never synced.
 */
function eventorFlags(
  r: {
    name: string; cardNo: number | null; eventorClubId: bigint | null; clubName: string;
    birthYear: number; sex: string; nationality: string; eventorSnapshot: unknown;
  },
  classEventorId: bigint | null,
): { differsFromEventor?: boolean; goneFromEventor?: boolean } {
  const snap = asRunnerSnapshot(r.eventorSnapshot);
  if (!snap) return {};
  const diff = runnerEventorDiff(
    {
      name: r.name,
      cardNo: r.cardNo,
      classEventorId: classEventorId === null ? null : Number(classEventorId),
      eventorClubId: r.eventorClubId === null ? null : Number(r.eventorClubId),
      clubName: r.clubName,
      birthYear: r.birthYear,
      sex: r.sex,
      nationality: r.nationality,
    },
    snap,
  );
  return {
    ...(diff.length > 0 ? { differsFromEventor: true } : {}),
    ...(snap.present === false ? { goneFromEventor: true } : {}),
  };
}

/** `eventorDiff` and `goneFromEventor` of the runner detail; classes shown by name. */
async function eventorDetail(
  db: import("../generated/prisma/client.js").PrismaClient,
  eventId: bigint,
  r: Parameters<typeof eventorFlags>[0] & { classId: string | null },
  cls: { name: string } | null,
): Promise<{ eventorDiff?: RunnerEventorDiff[]; goneFromEventor?: boolean }> {
  const snap = asRunnerSnapshot(r.eventorSnapshot);
  if (!snap) return {};
  const local = r.classId
    ? await db.class.findUnique({ where: { id: r.classId }, select: { eventorId: true } })
    : null;
  const diff = runnerEventorDiff(
    {
      name: r.name,
      cardNo: r.cardNo,
      classEventorId: local?.eventorId == null ? null : Number(local.eventorId),
      eventorClubId: r.eventorClubId === null ? null : Number(r.eventorClubId),
      clubName: r.clubName,
      birthYear: r.birthYear,
      sex: r.sex,
      nationality: r.nationality,
    },
    snap,
  );
  const eventorClass = diff.find((d) => d.field === "classId");
  const eventorClassRow =
    eventorClass && typeof eventorClass.eventor === "number"
      ? await db.class.findFirst({
          where: { eventId, eventorId: BigInt(eventorClass.eventor), removed: false },
          select: { name: true },
        })
      : null;
  return {
    eventorDiff: diff.map((d) =>
      d.field === "classId"
        ? { ...d, local: cls?.name ?? "", eventor: eventorClassRow?.name ?? String(d.eventor) }
        : d,
    ),
    ...(snap.present === false ? { goneFromEventor: true } : {}),
  };
}

/**
 * Apply an edit to a runner and journal it, in one transaction. The body of
 * `runner.update`, shared with `eventor.useEventorValue` so "use Eventor's
 * value" is an ordinary, journaled edit. `fields` is the portable (absolute
 * deciseconds, seq-keyed) input shape of `runner.update`.
 */
export async function updateRunnerFields(
  ctx: { db: import("../generated/prisma/client.js").PrismaClient; event: { id: bigint; zeroTime: number } },
  seq: number,
  fields: Record<string, unknown>,
): Promise<{ ok: true }> {
  const r = await getRunnerBySeq(ctx.db, ctx.event.id, seq);

  const cardNo =
    fields.cardNo === undefined ? undefined : (fields.cardNo as number | null);
  if (cardNo != null && cardNo !== r.cardNo) {
    await assertCardNotTaken(ctx.db, ctx.event.id, cardNo, r.id);
  }

  // A time typed by a person may not land on ZeroTime (RES-04). The journal
  // replay path (`events.push`) does not check: the origin already did.
  for (const k of ["startTime", "finishTime"] as const) {
    if (typeof fields[k] === "number") toRelativeChecked(fields[k] as number, ctx.event.zeroTime);
  }
  const data = await buildRunnerUpdateData(
    ctx.db,
    ctx.event.id,
    ctx.event.zeroTime,
    fields,
  );

  Object.assign(data, manualFlagsFor(fields, ctx.event.zeroTime, r));

  // Portable patch for the journal: the raw (absolute-ds / seq / numeric)
  // input fields, minus the routing keys. A peer replays it through this
  // same mutation, so it must NOT carry the DB-shaped `data` values.
  const journalFields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k === "id" || k === "data" || v === undefined) continue;
    journalFields[k] = v;
  }

  // The runner's variant (F6b): a course seq must be in the (new)
  // class's pool; a class change clears it and `null` asks for one —
  // both re-dealt from the pool below, the pick journaled as the seq.
  const targetClassId = (data.classId as string | undefined) ?? r.classId;
  const classChanged = data.classId !== undefined && data.classId !== r.classId;
  let redeal = false;
  if (fields.courseId === null || (classChanged && typeof fields.courseId !== "number")) {
    data.courseId = null;
    redeal = true;
  }

  // Table write + journal entry commit or roll back together.
  await ctx.db.$transaction(async (tx) => {
    if (typeof fields.courseId === "number") {
      // Read the pool in the write's transaction (a racing edit may drop the variant).
      const pool = targetClassId ? await poolOf(tx, targetClassId) : [];
      data.courseId = assertInPool(pool, fields.courseId).id;
    }
    await tx.runner.update({ where: { id: r.id }, data });
    if (redeal) {
      const v = targetClassId ? await assignVariant(tx, targetClassId, r.id) : null;
      journalFields.courseId = v?.seq ?? null;
    }
    await appendJournal(tx, {
      eventId: ctx.event.id,
      type: "runner.updated",
      payload: {
        cardNo: r.cardNo ?? null, // pre-edit card resolves the peer row
        runnerId: seq, // seq
        fields: journalFields,
      },
    });
  }).catch((err: unknown) => rethrowCardConflict(err, data.cardNo as number | null | undefined));
  return { ok: true };
}

// ─── Router ────────────────────────────────────────────────

export const runnerRouter = router({
  getById: viewProcedure
    .meta({
      mcp: {
        summary: "One runner in full: class, club, card, times, status, fees and contact details",
        description:
          "Times are tenths of a second since midnight, 0 for none. `status` is a number, see runner.update. `eventorDiff` lists the fields where the runner differs from what Eventor last said.",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ id: z.number().int().describe(RUNNER_SAYS.id) }))
    .query(async ({ ctx, input }): Promise<RunnerDetail> => {
      const r = await getRunnerBySeq(ctx.db, ctx.event.id, input.id);
      const zeroTime = ctx.event.zeroTime;

      const cls = r.classId
        ? await ctx.db.class.findUnique({
            where: { id: r.classId },
            select: { name: true, seq: true },
          })
        : null;
      const own = r.courseId
        ? await ctx.db.course.findUnique({
            where: { id: r.courseId },
            select: { seq: true, variantKey: true },
          })
        : null;

      const event = await ctx.db.event.findUnique({
        where: { id: ctx.event.id },
        select: { cardFeeCents: true },
      });
      const baseFee = event?.cardFeeCents ?? 0;
      const resolvedCardFee =
        r.cardFeeCents === 0
          ? 0
          : r.cardFeeCents > 0
            ? r.cardFeeCents
            : baseFee > 0
              ? baseFee
              : r.cardFeeCents;

      return {
        id: r.seq,
        name: r.name,
        cardNo: r.cardNo ?? 0,
        clubId: r.eventorClubId ? Number(r.eventorClubId) : 0,
        clubName: r.clubName,
        classId: cls?.seq ?? 0,
        className: cls?.name ?? "",
        startNo: r.startNo,
        startTime: toAbsolute(r.startTime, zeroTime),
        finishTime: toAbsolute(r.finishTime, zeroTime),
        status: runnerStatusToValue(r.status),
        birthYear: normalizeBirthYear(r.birthYear),
        sex: r.sex,
        nationality: r.nationality,
        phone: r.phone,
        fee: r.feeCents,
        paid: r.paidCents,
        payMode: r.payMode,
        cardFee: resolvedCardFee,
        cardReturned: r.cardReturned,
        bib: r.bib,
        entryDate: r.entryDate,
        transferFlags: r.transferFlags,
        courseId: own?.seq ?? 0,
        variantKey: own?.variantKey ?? null,
        ...(await eventorDetail(ctx.db, ctx.event.id, r, cls)),
      };
    }),

  findByCard: kioskOrRaceOperateProcedure
    .meta({ mcp: { hidden: "The runner of a card with less than race.lookupByCard and runner.list with a search answer." } })
    .input(z.object({ cardNo: z.number().int() }))
    .query(async ({ ctx, input }) => {
      if (input.cardNo <= 0) return null;
      const r = await ctx.db.runner.findFirst({
        where: { eventId: ctx.event.id, cardNo: input.cardNo, removed: false },
      });
      if (!r) return null;
      const zeroTime = ctx.event.zeroTime;
      const cls = r.classId
        ? await ctx.db.class.findUnique({
            where: { id: r.classId },
            select: { name: true, seq: true },
          })
        : null;
      return {
        id: r.seq,
        name: r.name,
        cardNo: r.cardNo ?? 0,
        clubId: r.eventorClubId ? Number(r.eventorClubId) : 0,
        clubName: r.clubName,
        classId: cls?.seq ?? 0,
        className: cls?.name ?? "",
        startTime: toAbsolute(r.startTime, zeroTime),
        finishTime: toAbsolute(r.finishTime, zeroTime),
        status: runnerStatusToValue(r.status),
      };
    }),

  list: viewProcedure
    .meta({
      mcp: {
        summary: "Lists the runners with class, club, SI card, start and finish time, status and fees",
        description:
          "By class, then start number. `id` is the runner's number, which other operations take. Times are tenths of a second since midnight, 0 for none. " +
          "`cardFee` below 0 is the event's card fee. `differsFromEventor` and `goneFromEventor` say that the entry in Eventor is another, or is gone. A large event has thousands: use the filters, `fields` and `limit`.",
        risk: "read",
        data: "personal",
      },
    })
    .input(
      z
        .object({
          classId: z.number().int().optional().describe("Only this class (`id` in class.list)"),
          eventorClubId: z.number().int().optional().describe("Only this club, by its Eventor id"),
          search: z.string().optional().describe("Part of the name or the club, or a whole SI card number"),
          statusFilter: z
            .string()
            .optional()
            .describe('"not-started", "in-forest", "finished", or one status as a number in a string, such as "3"'),
        })
        .optional(),
    )
    .query(async ({ ctx, input }): Promise<RunnerInfo[]> => {
      const eventId = ctx.event.id;
      const zeroTime = ctx.event.zeroTime;

      const where: Record<string, unknown> = { eventId, removed: false };
      if (input?.classId) {
        const cls = await ctx.db.class.findFirst({
          where: { eventId, seq: input.classId },
          select: { id: true },
        });
        if (!cls) return [];
        where.classId = cls.id;
      }
      if (input?.eventorClubId) where.eventorClubId = input.eventorClubId;
      if (input?.search) {
        const s = input.search.trim();
        where.OR = [
          { name: { contains: s, mode: "insensitive" } },
          { clubName: { contains: s, mode: "insensitive" } },
          ...(/^\d+$/.test(s)
            ? [{ cardNo: { equals: parseInt(s, 10) } }]
            : []),
        ];
      }

      const runners = await ctx.db.runner.findMany({
        where,
        include: { class: { select: { name: true, seq: true, eventorId: true } }, course: { select: { seq: true } } },
        orderBy: [{ class: { sortIndex: "asc" } }, { startNo: "asc" }],
      });

      const meosNow = eventNowDs(ctx.event);

      const punchCards = await ctx.db.punch.groupBy({
        by: ["cardNo"],
        where: { eventId, removed: false },
      });
      const punchCardNos = new Set(punchCards.map((p) => p.cardNo));

      const sf = input?.statusFilter;
      const filtered = sf
        ? runners.filter((r) => {
            const status = runnerStatusToValue(r.status);
            const hasPunches = r.cardNo != null && punchCardNos.has(r.cardNo);
            const hasStartedByTime = hasStartedByClock(r.startTime, zeroTime, meosNow);
            const finished =
              status === 1 ||
              status === 3 ||
              status === 4 ||
              status === 5 ||
              status === 6 ||
              (status === 0 && hasTime(r.finishTime));
            if (sf === "not-started")
              return !finished && !hasPunches && !hasStartedByTime;
            if (sf === "in-forest")
              return !finished && (hasPunches || hasStartedByTime);
            if (sf === "finished") return finished;
            const n = parseInt(sf, 10);
            if (!isNaN(n)) return status === n;
            return true;
          })
        : runners;

      return filtered.map(
        (r): RunnerInfo => ({
          id: r.seq,
          name: r.name,
          cardNo: r.cardNo ?? 0,
          clubId: r.eventorClubId ? Number(r.eventorClubId) : 0,
          clubName: r.clubName,
          classId: r.class?.seq ?? 0,
          className: r.class?.name ?? "",
          courseId: r.course?.seq ?? 0,
          startNo: r.startNo,
          startTime: toAbsolute(r.startTime, zeroTime),
          finishTime: toAbsolute(r.finishTime, zeroTime),
          status: runnerStatusToValue(r.status),
          fee: r.feeCents,
          paid: r.paidCents,
          payMode: r.payMode,
          cardFee: r.cardFeeCents,
          cardReturned: r.cardReturned,
          birthYear: normalizeBirthYear(r.birthYear),
          sex: r.sex,
          bib: r.bib,
          transferFlags: r.transferFlags,
          ...eventorFlags(r, r.class?.eventorId ?? null),
        }),
      );
    }),

  // Registration is a race-crew job (a station's queued `runner.registered`
  // needs `race.operate`, so the online path must not be stricter). Edit and
  // delete stay Event admin. docs/system/authentication.md.
  create: raceOperateRaceProcedure
    .meta({
      mcp: {
        summary: "Enters a runner in a class, with club, SI card, start time and fee",
        description: "Answers with the runner's number. A card another runner has is a CONFLICT that names them. The runner is not entered in Eventor.",
        risk: "write",
        data: "personal",
        example: { name: "Anna Andersson", clubName: "OK Exempel", eventorClubId: 1234, classId: 4, cardNo: 8123456, birthYear: 1990, sex: "F" },
      },
    })
    .input(runnerCreateSchema)
    .mutation(async ({ ctx, input }) => {
      await assertCardNotTaken(ctx.db, ctx.event.id, input.cardNo);
      // An Eventor club sent without its name takes the directory's (as
      // bulkUpdate does), so the row never has an id and no name.
      if (!input.clubName && input.eventorClubId && input.eventorClubId > 0) {
        const dir = await ctx.db.clubDirectory.findUnique({
          where: { eventorId: BigInt(input.eventorClubId) },
          select: { name: true },
        });
        if (dir?.name) input.clubName = dir.name;
      }
      const classUuid = await classSeqToId(ctx.db, ctx.event.id, input.classId);
      const cardNo = input.cardNo && input.cardNo > 0 ? input.cardNo : null;
      const now = new Date();
      const entryDate = nowMeosDate(now, eventTimeZone(ctx.event));
      const entryTime = nowMeosTime(now, eventTimeZone(ctx.event));

      // Table write + journal entry commit or roll back together.
      const created = await ctx.db.$transaction(async (tx) => {
        const c = await tx.runner.create({
          data: {
            eventId: ctx.event.id,
            name: input.name,
            // 0 (legacy sentinel) or absent → NULL (no card).
            cardNo,
            // A card already read in the event is linked at registration
            // (registration-and-readout.md §5a; API-11 keeps it current).
            cardId: cardNo != null ? await liveCardId(tx, ctx.event.id, cardNo) : null,
            clubName: input.clubName,
            // 0 is the legacy "no Eventor id" sentinel (WEB-06).
            eventorClubId: input.eventorClubId && input.eventorClubId > 0 ? input.eventorClubId : null,
            classId: classUuid,
            startNo: input.startNo,
            // Inputs are absolute deciseconds; storage is ZeroTime-relative.
            startTime:
              input.startTime > 0
                ? toRelativeChecked(input.startTime, ctx.event.zeroTime)
                : input.startTime,
            birthYear: input.birthYear,
            sex: input.sex,
            nationality: input.nationality,
            phone: input.phone,
            ...(input.status != null
              ? { status: valueToRunnerStatus(input.status) }
              : {}),
            ...(input.finishTime != null
              ? {
                  finishTime:
                    input.finishTime > 0
                      ? toRelativeChecked(input.finishTime, ctx.event.zeroTime)
                      : input.finishTime,
                }
              : {}),
            feeCents: input.fee,
            paidCents: input.paid,
            payMode: input.payMode,
            cardFeeCents: input.cardFee,
            entryDate,
            entryTime,
          },
          select: { id: true, seq: true },
        });
        // The runner's variant (F6b): the desk's pick from the pool, else the
        // least-populated one; null when the class's course has no variants.
        let variantSeq: number | null = null;
        if (input.courseId !== undefined) {
          const v = assertInPool(await poolOf(tx, classUuid), input.courseId);
          await tx.runner.update({ where: { id: c.id }, data: { courseId: v.id } });
          variantSeq = v.seq;
        } else {
          variantSeq = (await assignVariant(tx, classUuid, c.id))?.seq ?? null;
        }
        await appendJournal(tx, {
          eventId: ctx.event.id,
          type: "runner.registered",
          payload: {
            tempId: c.id,
            // The allocated seq travels with the entry so a follower node
            // inserts the same value instead of re-allocating (the
            // leaseholder is the only seq allocator during a lease).
            seq: c.seq,
            name: input.name,
            classId: input.classId, // seq
            clubName: input.clubName,
            eventorClubId:
              input.eventorClubId && input.eventorClubId > 0 ? input.eventorClubId : undefined,
            cardNo,
            startTime: input.startTime > 0 ? input.startTime : undefined,
            courseId: variantSeq,
            // The rest of the form (SYNC-12), so a follower stores the same row.
            startNo: input.startNo,
            birthYear: input.birthYear,
            sex: input.sex,
            nationality: input.nationality,
            phone: input.phone,
            fee: input.fee,
            paid: input.paid,
            payMode: input.payMode,
            cardFee: input.cardFee,
            entryDate,
            entryTime,
            ...(input.status != null ? { status: input.status } : {}),
            ...(input.finishTime != null ? { finishTime: input.finishTime } : {}),
          },
        });
        return c;
      }).catch((err: unknown) => rethrowCardConflict(err, cardNo));
      return { id: created.seq };
    }),

  /**
   * Update a runner.
   *
   * Accepts either a flat shape (`{ id, name?, cardNo?, ... }`) or the
   * legacy `{ id, data: { ... } }` wrapper that RunnerInlineDetail
   * still uses. Field semantics:
   *   - `clubId` (legacy): eventor club id — resolved server-side to
   *     `eventorClubId` + a `clubName` looked up from the directory.
   *   - `clubName`: free-text club (sent when there's no Eventor link).
   *   - `eventorClubId`: explicit Eventor club id (preferred new shape).
   */
  update: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Changes a runner: name, club, class, SI card, times, status, start number or fees",
        description:
          "Only the fields given are changed. A status or finish time set here is by hand: a later card read-out keeps it, but asks at the reader for 20, 21 and 99. Status 0 lets the read-out decide again. " +
          "A runner moved to a class whose course has variations gets one of its variants. " +
          "To change many alike, use runner.bulkUpdate. A later Eventor sync leaves alone what was changed here.",
        risk: "write",
        data: "personal",
        example: { id: 12, classId: 4, cardNo: 8123456 },
      },
    })
    .input(
      z.object({
        id: z.number().int().describe(RUNNER_SAYS.id),
        ...runnerUpdateSchema.shape,
        clubId: legacyClubId,
        data: runnerUpdateSchema
          .extend({ clubId: legacyClubId })
          .partial()
          .optional()
          .describe("The same fields in the form older web bundles send. Leave it out"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Merge legacy `data: { ... }` wrapper with the flat shape.
      const fields = { ...input, ...(input.data ?? {}) } as Record<
        string,
        unknown
      >;
      return updateRunnerFields(ctx, input.id, fields);
    }),

  /**
   * "Use Eventor's value": set one field of a runner to what Eventor last
   * said (the runner's snapshot). An ordinary, journaled runner edit, so it
   * works on a venue box too (this is a `runner.` procedure, not the
   * cloud-owned `eventor.` ones).
   */
  useEventorValue: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Sets one field of a runner to the value Eventor last had for it",
        description: "The fields that differ are in `eventorDiff` of runner.getById. It uses what the last sync read, and does not ask Eventor.",
        risk: "write",
        data: "personal",
      },
    })
    .input(
      z.object({
        runnerId: z.number().int().describe(RUNNER_SAYS.id),
        field: z.enum(EVENTOR_DIFF_FIELDS as unknown as [EventorDiffField, ...EventorDiffField[]]).describe("Which field"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const r = await getRunnerBySeq(ctx.db, ctx.event.id, input.runnerId);
      const snap = asRunnerSnapshot(r.eventorSnapshot);
      if (!snap) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "No Eventor value is recorded for this runner yet; sync from Eventor first.",
        });
      }
      const fields: Record<string, unknown> = {};
      switch (input.field) {
        case "name":
          if (snap.name) fields.name = snap.name;
          break;
        case "cardNo":
          if (snap.card_no != null) fields.cardNo = snap.card_no;
          break;
        case "classId": {
          if (snap.class_eventor_id == null) break;
          const cls = await ctx.db.class.findFirst({
            where: {
              eventId: ctx.event.id,
              eventorId: BigInt(snap.class_eventor_id),
              removed: false,
            },
            select: { seq: true },
          });
          if (!cls) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Eventor's class does not exist in this event.",
            });
          }
          fields.classId = cls.seq;
          break;
        }
        case "club":
          if (snap.club_eventor_id != null) {
            fields.eventorClubId = snap.club_eventor_id;
            fields.clubName = snap.club_name ?? "";
          }
          break;
        case "birthYear":
          if (snap.birth_year) fields.birthYear = snap.birth_year;
          break;
        case "sex":
          if (snap.sex) fields.sex = snap.sex;
          break;
        case "nationality":
          if (snap.nationality) fields.nationality = snap.nationality;
          break;
      }
      if (Object.keys(fields).length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Eventor has no value for this field.",
        });
      }
      // A card another runner holds is a CONFLICT (assertCardNotTaken).
      return updateRunnerFields(ctx, input.runnerId, fields);
    }),

  /** Soft-delete a runner. */
  delete: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Removes a runner from the event, with their start and result",
        description: "Nothing brings the runner back. Someone who does not start gets a status instead: runner.bulkDns, or runner.update with 21 for cancelled.",
        risk: "destructive",
        data: "personal",
        preview: { op: "runner.getById" },
      },
    })
    .input(z.object({ id: z.number().int().describe(RUNNER_SAYS.id) }))
    .mutation(async ({ ctx, input }) => {
      const r = await getRunnerBySeq(ctx.db, ctx.event.id, input.id);
      // Table write + journal entry commit or roll back together.
      await ctx.db.$transaction(async (tx) => {
        await tx.runner.update({
          where: { id: r.id },
          data: { removed: true },
        });
        await appendJournal(tx, {
          eventId: ctx.event.id,
          type: "runner.deleted",
          payload: { cardNo: r.cardNo ?? null, runnerId: input.id },
        });
      });
      return { ok: true };
    }),

  /** Mark several runners as DNS at once. */
  bulkDns: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Gives several runners the status did not start",
        description: "`count` in the answer is how many of the numbers were runners of the event. It replaces the status they had.",
        risk: "write",
        data: "personal",
      },
    })
    .input(z.object({ ids: z.array(z.number().int()).describe("The runners' numbers, `id` in runner.list") }))
    .mutation(async ({ ctx, input }) => {
      const rows = await ctx.db.runner.findMany({
        where: {
          eventId: ctx.event.id,
          seq: { in: input.ids },
          removed: false,
        },
        select: { id: true, seq: true, cardNo: true },
      });
      // updateMany + one journal entry per affected runner, atomically.
      await ctx.db.$transaction(async (tx) => {
        await tx.runner.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { status: "dns", statusManual: true },
        });
        for (const r of rows) {
          await appendJournal(tx, {
            eventId: ctx.event.id,
            type: "runner.updated",
            payload: {
              cardNo: r.cardNo ?? null,
              runnerId: r.seq,
              fields: { status: RunnerStatus.DNS },
            },
          });
        }
      });
      return { ok: true, count: rows.length };
    }),

  /** Apply the same change to many runners at once. */
  bulkUpdate: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Gives several runners the same class, club, status or start time",
        description: "Only the fields given are changed. `count` in the answer is how many of the numbers were runners of the event. For start times of a whole class, draw.execute is the way.",
        risk: "write",
        data: "personal",
        example: { ids: [12, 13, 20], classId: 4 },
      },
    })
    .input(
      z.object({
        ids: z.array(z.number().int()).describe("The runners' numbers, `id` in runner.list"),
        classId: z.number().int().optional().describe(RUNNER_SAYS.classId),
        clubName: z.string().optional().describe(RUNNER_SAYS.clubName),
        eventorClubId: z.number().int().nullable().optional().describe(`${RUNNER_SAYS.eventorClubId}; null for none. Alone it takes the name from the club directory`),
        status: runnerStatusValueSchema.optional().describe(RUNNER_SAYS.status),
        startTime: absoluteTimeSchema.optional().describe(`${RUNNER_SAYS.startTime}. All of them get this one`),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const rows = await ctx.db.runner.findMany({
        where: {
          eventId: ctx.event.id,
          seq: { in: input.ids },
          removed: false,
        },
        select: { id: true, seq: true, cardNo: true, classId: true },
      });
      const data: Record<string, unknown> = {};
      // Portable patch mirrors the applied change in absolute-ds / seq / numeric
      // form so a peer can replay it through the update path.
      const journalFields: Record<string, unknown> = {};
      if (input.classId !== undefined) {
        data.classId = await classSeqToId(ctx.db, ctx.event.id, input.classId);
        journalFields.classId = input.classId;
      }
      // A club is a name plus an optional Eventor id (WEB-10). 0 is the
      // legacy "no Eventor id" sentinel; an id sent without a name takes the
      // directory's name, so the two never disagree on the row or the peer.
      const clubId =
        input.eventorClubId === undefined
          ? undefined
          : input.eventorClubId && input.eventorClubId > 0
            ? input.eventorClubId
            : null;
      let clubName = input.clubName;
      if (clubName === undefined && clubId) {
        const dir = await ctx.db.clubDirectory.findUnique({
          where: { eventorId: BigInt(clubId) },
          select: { name: true },
        });
        if (dir?.name) clubName = dir.name;
      }
      if (clubName !== undefined) {
        data.clubName = clubName;
        journalFields.clubName = clubName;
      }
      if (clubId !== undefined) {
        data.eventorClubId = clubId;
        journalFields.eventorClubId = clubId;
      }
      if (input.status !== undefined) {
        data.status = valueToRunnerStatus(input.status);
        data.statusManual = input.status !== 0;
        journalFields.status = input.status;
      }
      if (input.startTime !== undefined) {
        data.startTime =
          input.startTime > 0
            ? toRelativeChecked(input.startTime, ctx.event.zeroTime)
            : input.startTime;
        journalFields.startTime = input.startTime;
      }
      // updateMany + one journal entry per affected runner, atomically.
      await ctx.db.$transaction(async (tx) => {
        await tx.runner.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data,
        });
        for (const r of rows) {
          // A class change clears the runner's variant and deals one of the
          // new class's pool (F6b); the pick travels as the seq.
          let fields = journalFields;
          if (data.classId !== undefined && data.classId !== r.classId) {
            await tx.runner.update({ where: { id: r.id }, data: { courseId: null } });
            const v = await assignVariant(tx, data.classId as string, r.id);
            fields = { ...journalFields, courseId: v?.seq ?? null };
          }
          await appendJournal(tx, {
            eventId: ctx.event.id,
            type: "runner.updated",
            payload: {
              cardNo: r.cardNo ?? null,
              runnerId: r.seq,
              fields,
            },
          });
        }
      });
      return { ok: true as const, count: rows.length };
    }),

  /** Toggle the rental-card-returned flag. Accepts `id` or `runnerId`. */
  setCardReturned: manageRaceProcedure
    .meta({
      mcp: { summary: "Notes that a runner's rented SI card is back, or that it is not", risk: "write", data: "personal" },
    })
    .input(
      z
        .object({
          id: z.number().int().optional().describe(RUNNER_SAYS.id),
          runnerId: z.number().int().optional().describe("The same as id, for older web bundles"),
          returned: z.boolean().describe("true when it is back"),
        })
        .refine((x) => (x.id ?? x.runnerId) != null, {
          message: "id or runnerId required",
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const seq = input.id ?? input.runnerId!;
      const r = await getRunnerBySeq(ctx.db, ctx.event.id, seq);
      // The runners table is venue-owned during a lease, so every write to it
      // is journaled — even rental-admin fields that don't affect results.
      await ctx.db.$transaction(async (tx) => {
        await tx.runner.update({
          where: { id: r.id },
          data: { cardReturned: input.returned },
        });
        await appendJournal(tx, {
          eventId: ctx.event.id,
          type: "runner.updated",
          payload: {
            cardNo: r.cardNo ?? null,
            runnerId: seq,
            fields: { cardReturned: input.returned },
          },
        });
      });
      return { ok: true as const };
    }),
});

import { z } from "zod";
import { markVenueSettingsChanged } from "../sync/shipper.js";
import { TRPCError } from "@trpc/server";
import { router, publicProcedure, authedProcedure, adminProcedure, viewProcedure, manageProcedure, manageRaceProcedure, kioskOrViewProcedure } from "../trpc.js";
import { prisma, sanitizeNameId, getZeroTime, isReservedEventSlug } from "../db.js";
import { kioskKeyMatches, capabilitiesForEventRow, assertNotNodeForward, type Context } from "../trpc.js";
import {
  grantSystemGroup,
  resolveEventCapabilities,
  parseCapabilities,
  effectiveCapabilities,
  isEventCompleted,
  coursesReleased,
  eventDayKey,
  eventDateString,
  courseReleaseInstant,
} from "../permissions.js";
import { updateCompetitionMeta } from "../liveresults.js";
import {
  EVENT_KINDS,
  SYSTEM_GROUP_IDS,
  isEventKind,
} from "@oxygen/shared";
import { randomBytes } from "node:crypto";
import { toAbsolute, hasTime, hasStartedByClock, eventNowDs } from "../timeConvert.js";
import { resolveCourseExpectedPositions } from "./course.js";
import { isWithdrawn, isFinished, WITHDRAWN_STATUSES } from "@oxygen/shared";
import type {
  EventInfo,
  EventDashboard,
  ClassInfo,
  CourseInfo,
  RunnerInfo,
  ClubInfo,
  StatusCounts,
  RunnerStatusValue,
} from "@oxygen/shared";
import { clearSheetsCache, testGoogleSheetPush } from "../sheetsBackup.js";
import { runnerStatusToValue, valueToRunnerStatus } from "../statusConvert.js";
import { ttlMemo } from "../ttl-memo.js";
import { firstFreeEventSlug, yearOf } from "../event-slug.js";
import { DAY_DS, isValidTimeZone } from "@oxygen/shared";
import { zeroTimeForResults } from "../timeConvert.js";
import { stopSimulationFor } from "./testLab.js";
import { lockEventLeaseAndSync } from "../event-locks.js";
import { getActiveLease, mayWriteEventData, writeRefusalError } from "../sync/lease.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { OxygenMeta } from "../mcp/meta.js";

/** Not offered to MCP clients (docs/system/mcp.md §1.4). */
const WEB_POLL: OxygenMeta = {
  mcp: { hidden: "Change poll for open web tabs; MCP reads carry version tokens instead." },
};
const KIOSK_KEY: OxygenMeta = { mcp: { hidden: "Answers with the kiosk key, which opens the event without sign-in." } };

/** `events.zero_time` default (09:00). */
const DEFAULT_ZERO_TIME = 324000;

const timeZoneSchema = z.string().min(1).refine(isValidTimeZone, { message: "Unknown time zone" }).describe("IANA name, such as Europe/Stockholm");

/** A calendar date, YYYY-MM-DD, that exists (2026-02-31 is refused). */
export const eventDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: "Date must be YYYY-MM-DD" })
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, {
    message: "Not a calendar date",
  })
  .refine((v) => v >= "1900-01-01" && v <= "2999-12-31", { message: "Date out of range" });

/** True once the race has timing data: a finish, a punch, a read card. */
async function timingDataPresent(
  db: Prisma.TransactionClient,
  eventId: bigint,
): Promise<boolean> {
  const [finished, teamsFinished, punches, cards, readouts] = await Promise.all([
    // Removed rows too: their starts shift with ZeroTime, their finishes would not.
    db.runner.count({ where: { eventId, finishTime: { not: 0 } } }),
    db.team.count({ where: { eventId, finishTime: { not: 0 } } }),
    db.punch.count({ where: { eventId } }),
    db.card.count({ where: { eventId } }),
    db.cardReadout.count({ where: { eventId } }),
  ]);
  return finished + teamsFinished + punches + cards + readouts > 0;
}

/**
 * `pg_database_size()` stats every file under the database directory,
 * which is not free on a shared-core Cloud SQL instance and was being
 * asked every 3 s per open tab by the load indicator. The figure only
 * moves slowly, so a minute-old answer is as good as a fresh one.
 */
const databaseSizeBytes = ttlMemo(60_000, async () => {
  const rows = await prisma().$queryRawUnsafe<Array<{ size: bigint }>>(
    `SELECT pg_database_size(current_database())::bigint AS size`,
  );
  return Number(rows[0]?.size ?? 0);
}).get;

const eventKindFields = {
  kind: z.enum(EVENT_KINDS).default("competition").describe("other needs a word of its own in kindCustom"),
  kindCustom: z.string().trim().max(80).default("").describe("The word for it, with kind other"),
};

function validateEventKind(
  value: { kind: (typeof EVENT_KINDS)[number]; kindCustom: string },
  ctx: z.RefinementCtx,
): void {
  if (value.kind === "other" && value.kindCustom.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["kindCustom"],
      message: "A custom event type is required for Other.",
    });
  }
  if (value.kind !== "other" && value.kindCustom.length > 0) {
    ctx.addIssue({
      code: "custom",
      path: ["kindCustom"],
      message: "A custom event type is only valid for Other.",
    });
  }
}

/**
 * Event router (formerly competition router). All operations on the active
 * orienteering event — listing, registration config, dashboard, etc.
 */
export const eventRouter = router({
  /** List all events from the registry. */
  list: authedProcedure
    .meta({
      mcp: {
        summary: "Lists the events: name, nameId, date and whether it is a test event",
        description: "Newest first. nameId is what every other operation takes as `event`. oxygen_events answers with the same list without the owners.",
        risk: "read",
        data: "personal",
      },
    })
    .query(async ({ ctx }): Promise<EventInfo[]> => {
    const rows = await prisma().event.findMany({
      where: { removed: false },
      orderBy: { date: "desc" },
    });
    const eventorIds = [
      ...new Set(
        rows
          .map((row) => row.eventorEventId)
          .filter((id): id is bigint => id != null)
          .map((id) => Number(id)),
      ),
    ];
    const metaByEventorId = new Map<number, number>();
    if (eventorIds.length > 0) {
      const meta = await prisma().eventorEventMeta.findMany({
        where: { eventorEventId: { in: eventorIds } },
        select: { eventorEventId: true, classificationId: true },
      });
      for (const row of meta) {
        if (row.classificationId > 0) {
          metaByEventorId.set(row.eventorEventId, row.classificationId);
        }
      }
    }

    const ownerByEventId = new Map<bigint, string>();
    // Events where the caller holds a direct Event admin grant (creator or
    // co-admin). Feeds `ownedByMe` for the selector's "My events" filter.
    const ownedByMe = new Set<bigint>();
    const me = ctx.authEnabled ? ctx.user?.id : undefined;
    if (rows.length > 0) {
      const ownerGrants = await prisma().eventPermission.findMany({
        where: {
          eventId: { in: rows.map((row) => row.id) },
          groupId: SYSTEM_GROUP_IDS.eventAdmin,
          userId: { not: null },
        },
        orderBy: { createdAt: "asc" },
        include: { user: { select: { displayName: true } } },
      });
      for (const grant of ownerGrants) {
        if (!ownerByEventId.has(grant.eventId) && grant.user) {
          ownerByEventId.set(grant.eventId, grant.user.displayName);
        }
        if (me && grant.userId === me) ownedByMe.add(grant.eventId);
      }
    }

    const manageById = new Map<bigint, boolean>();
    const visible = new Set<bigint>(rows.map((r) => r.id));
    if (ctx.authEnabled && ctx.user && !ctx.user.isAdmin) {
      visible.clear();
      const db = prisma();
      const allGrants = await db.eventPermission.findMany({
        where: {
          OR: [
            { userId: ctx.user.id },
            { clubGroup: { members: { some: { userId: ctx.user.id } } } },
          ],
        },
        include: { group: { select: { capabilities: true } } },
      });
      const grantsByEvent = new Map<bigint, import("@oxygen/shared").Capability[][]>();
      for (const g of allGrants) {
        const list = grantsByEvent.get(g.eventId) ?? [];
        list.push(parseCapabilities(g.group.capabilities));
        grantsByEvent.set(g.eventId, list);
      }
      const finished = await db.runner.groupBy({
        by: ["eventId"],
        where: {
          eventId: { in: rows.map((r) => r.id) },
          removed: false,
          OR: [{ finishTime: { not: 0 } }, { status: { in: ["ok", "missing_punch", "dnf", "dq", "over_max_time"] } }],
        },
        _count: { _all: true },
      });
      const finishedByEvent = new Map(finished.map((f) => [f.eventId, f._count._all]));
      for (const row of rows) {
        const caps = effectiveCapabilities({
          user: ctx.user,
          grants: grantsByEvent.get(row.id) ?? [],
          eventCompleted: isEventCompleted(row, finishedByEvent.get(row.id) ?? 0),
          coursesReleased: coursesReleased(row),
          authEnabled: true,
        });
        if (caps.size > 0) {
          visible.add(row.id);
          manageById.set(row.id, caps.has("event.manage"));
        }
      }
    } else if (ctx.authEnabled && !ctx.user) {
      // A forwarded node call (no user): only the events whose lease the node holds.
      visible.clear();
      const holder = ctx.nodeForward?.nodeId;
      if (holder) {
        const leases = await prisma().eventLease.findMany({
          where: { releasedAt: null, holderNodeId: holder, eventId: { in: rows.map((r) => r.id) } },
          select: { eventId: true },
        });
        for (const l of leases) {
          visible.add(l.eventId);
          manageById.set(l.eventId, true);
        }
      }
    } else {
      for (const row of rows) manageById.set(row.id, true);
    }

    return rows
      .filter((row) => visible.has(row.id) && (!ctx.mcp?.events || ctx.mcp.events.has(row.id)))
      .map((row) => {
        const classificationId = row.eventorEventId
          ? metaByEventorId.get(Number(row.eventorEventId))
          : undefined;
        return {
          ...toEventInfo(row, classificationId),
          canManage: manageById.get(row.id) ?? false,
          owner: ownerByEventId.get(row.id),
          ownedByMe: ownedByMe.has(row.id),
        };
      });
  }),

  /**
   * Verify the requested event exists. Returns its identity so the client
   * can confirm before setting `x-event-id` on subsequent requests.
   */
  select: publicProcedure
    .meta({ mcp: { hidden: "The web client's event picker check; an MCP call names its event itself." } })
    .input(z.object({ nameId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const event = await prisma().event.findUnique({
        where: { nameId: input.nameId },
      });
      if (!event || event.removed) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No event found with slug "${input.nameId}"`,
        });
      }
      if (ctx.authEnabled) {
        if (kioskKeyMatches(ctx.kioskKey, event.kioskKey)) {
          return { success: true, nameId: event.nameId, name: event.name };
        }
        if (!ctx.user) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "Not authenticated",
          });
        }
        const caps = await resolveEventCapabilities({
          db: prisma(),
          eventId: event.id,
          event,
          user: ctx.user,
          authEnabled: true,
        });
        if (!caps.has("event.view")) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Missing capability event.view",
          });
        }
      }
      return { success: true, nameId: event.nameId, name: event.name };
    }),

  /** Create a new empty event. */
  create: authedProcedure
    .meta({
      mcp: {
        summary: "Makes a new, empty event",
        description: "The answer has its nameId, which later calls name as their event. An event that is in Eventor is better made with eventor.importEvent. Whoever makes it becomes its Event admin.",
        risk: "write",
      },
    })
    .input(
      z.object({
        name: z.string().min(1).describe("Its name"),
        date: z.string().min(1).describe("Its date, YYYY-MM-DD"),
        nameId: z.string().describe("The name in addresses; made of the name when left out. The answer says what it became").optional(),
        /**
         * Planned first start (absolute deciseconds). ZeroTime is set one
         * hour before it, rounded down to the hour (RES-04). Absent: 09:00.
         */
        firstStart: z.number().int().min(0).max(DAY_DS - 1).describe("The first start as planned, tenths of a second since midnight: 10:00 is 360000. The zero time is set at least an hour before it").optional(),
        timeZone: timeZoneSchema.optional(),
        /** A throwaway event the Test Lab may fill with synthetic data (API-06). */
        isTestEvent: z.boolean().optional().default(false).describe("An event to try things in, whose courses are open at once"),
        ...eventKindFields,
      }).superRefine(validateEventKind),
    )
    .mutation(async ({ ctx, input }) => {
      assertNotNodeForward(ctx);
      const slug = sanitizeNameId(input.nameId ?? input.name);
      if (isReservedEventSlug(slug)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Slug "${slug}" is reserved.`,
        });
      }
      const existing = await prisma().event.findUnique({
        where: { nameId: slug },
      });
      if (existing && !existing.removed) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `An event with slug "${slug}" already exists.`,
        });
      }
      // The slug is unique over soft-deleted events too (MC-27): a name only a
      // deleted event holds gets the year (then a counter) instead of a raw
      // unique violation (EVT-11).
      const free = existing
        ? await firstFreeEventSlug(prisma(), slug, [
            ...(yearOf(input.date) ? [yearOf(input.date) as string] : []),
            ...Array.from({ length: 20 }, (_, i) => String(i + 2)),
          ])
        : slug;
      if (!free) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `An event with slug "${slug}" already exists.`,
        });
      }
      const created = await prisma().event.create({
        data: {
          nameId: free,
          name: input.name,
          date: new Date(input.date),
          kind: input.kind,
          kindCustom: input.kindCustom,
          isTestEvent: input.isTestEvent,
          ...(input.firstStart
            ? { zeroTime: zeroTimeForResults([input.firstStart], DEFAULT_ZERO_TIME) }
            : {}),
          ...(input.timeZone ? { timeZone: input.timeZone } : {}),
        },
      });
      if (ctx.user) {
        await grantSystemGroup(prisma(), {
          eventId: created.id,
          userId: ctx.user.id,
          groupId: SYSTEM_GROUP_IDS.eventAdmin,
          grantedBy: ctx.user.id,
        });
      }
      return { nameId: created.nameId, eventId: Number(created.id) };
    }),

  /** Date, ZeroTime and time zone, for the event settings card. */
  getTimeSettings: viewProcedure
    .meta({
      mcp: {
        summary: "The event's date, zero time and time zone, and whether they can still be moved",
        description: "zeroTime is tenths of a second since midnight.",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const row = await ctx.db.event.findUniqueOrThrow({
      where: { id: ctx.event.id },
      select: { zeroTime: true, timeZone: true, date: true },
    });
    const timing = await timingDataPresent(ctx.db, ctx.event.id);
    const lease = await getActiveLease(ctx.db, ctx.event.id);
    return {
      /** The event date, YYYY-MM-DD. */
      date: eventDateString(row.date),
      zeroTime: row.zeroTime,
      timeZone: row.timeZone,
      /** ZeroTime can be moved only before any finish, punch or card exists, and not under a lease. */
      zeroTimeLocked: timing || lease !== null,
      /** The date can be changed only when the event is not checked out to a venue. */
      dateLocked: lease !== null,
    };
  }),

  /**
   * Set the event's date, ZeroTime and time zone (RES-04, RES-06).
   *
   * The date shifts no stored times (they are time of day relative to
   * ZeroTime), so it may be changed after the race too, but not while the
   * event is checked out to a venue. The course embargo hangs on the date
   * (midnight after it, in the event's zone): without course access, an
   * earlier date is refused while the courses are still hidden, since it
   * would release them sooner.
   *
   * Moving ZeroTime keeps every drawn start at its clock time: stored
   * (relative) start times and class first starts shift by old − new. It is
   * refused once timing data exists (a finish, a punch, a read card) or while
   * a lease is held (the venue owns ZeroTime then), and when a drawn start
   * would land exactly on the new ZeroTime.
   */
  setTimeSettings: manageProcedure
    .meta({
      race: true,
      mcp: {
        summary: "Changes the event's date, time zone and zero time",
        description:
          "Start with event.getTimeSettings and send what is to stay as it is. Moving the zero time leaves every start at the same time of day. It is refused once there are finishes, punches or read-out cards. Confirmed, because the courses are open to everyone from the day after the date: an earlier date can show them before the race, and takes the right to see them.",
        risk: "destructive",
        preview: { op: "event.getTimeSettings" },
      },
    })
    .input(
      z.object({
        zeroTime: z.number().int().min(0).max(DAY_DS - 1).describe("Tenths of a second since midnight; an hour before the first start or earlier"),
        timeZone: timeZoneSchema,
        /** The event date, YYYY-MM-DD. Absent: unchanged. */
        date: eventDateSchema.describe("YYYY-MM-DD; stays when left out").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const eventId = ctx.event.id;
      const result = await ctx.db.$transaction(async (tx) => {
        await lockEventLeaseAndSync(tx, eventId);
        const row = await tx.event.findUniqueOrThrow({
          where: { id: eventId },
          select: {
            zeroTime: true,
            timeZone: true,
            date: true,
            isTestEvent: true,
            liveresultsTavid: true,
          },
        });
        const newDate = input.date ? new Date(`${input.date}T00:00:00Z`) : row.date;
        const dateChanged = eventDayKey(newDate) !== eventDayKey(row.date);
        // Neither a zone nor a date change may release the courses early (the
        // release is midnight after the event date at the venue): while they
        // are hidden, a change that moves the release instant earlier (an
        // earlier date, a zone further east, or both) needs course access,
        // not only one that would open them at once.
        if (
          !coursesReleased(row) &&
          courseReleaseInstant({ date: newDate, timeZone: input.timeZone }) < courseReleaseInstant(row)
        ) {
          assertCourseAccess(ctx.capabilities, "That date or time zone would release the courses sooner");
        }
        // The date belongs to the venue during a lease like the zero time
        // (it is a results-closure field: the settings refresh skips it and
        // nothing pushes it back), so it is refused on both nodes.
        if (dateChanged && (await getActiveLease(tx, eventId))) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "The date cannot be changed while the event is checked out to a venue. Check it in first.",
          });
        }
        const oldZero = row.zeroTime;
        const newZero = input.zeroTime;
        // The time zone shifts no data, but during a lease it belongs to the
        // venue box like the zero time (docs/system/offline-architecture.md
        // "The event row during a lease"): the cloud refuses a change, the
        // box keeps it out of its settings refresh and pushes it back.
        if (input.timeZone !== row.timeZone) {
          const verdict = await mayWriteEventData(tx, eventId);
          if (!verdict.ok) throw writeRefusalError(verdict);
        }
        if (newZero !== oldZero) {
          if (await getActiveLease(tx, eventId)) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message:
                "The zero time cannot be moved while the event is checked out to a venue. Check it in first.",
            });
          }
          if (await timingDataPresent(tx, eventId)) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message:
                "The zero time cannot be moved after the race has started (finish times, punches or read cards exist).",
            });
          }
          const delta = oldZero - newZero;
          // Relative 0 is "no time" and 1 is "drawn, no time": neither moves,
          // and no real time may land on either.
          // Removed rows shift too, so they are checked too.
          const collide = await tx.runner.count({
            where: { eventId, startTime: { in: [-delta, 1 - delta], notIn: [0, 1] } },
          });
          const collideClass = await tx.class.count({
            where: { eventId, firstStart: { in: [-delta, 1 - delta], not: 0 } },
          });
          const collideTeam = await tx.team.count({
            where: { eventId, startTime: { in: [-delta, 1 - delta], notIn: [0, 1] } },
          });
          if (collide + collideClass + collideTeam > 0) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "ZERO_TIME_COLLISION: a drawn start is exactly at the new zero time. Pick another zero time, or redraw first.",
            });
          }
          await tx.runner.updateMany({
            where: { eventId, startTime: { notIn: [0, 1] } },
            data: { startTime: { increment: delta } },
          });
          await tx.team.updateMany({
            where: { eventId, startTime: { notIn: [0, 1] } },
            data: { startTime: { increment: delta } },
          });
          await tx.class.updateMany({
            where: { eventId, firstStart: { not: 0 } },
            data: { firstStart: { increment: delta } },
          });
        }
        await tx.event.update({
          where: { id: eventId },
          data: { zeroTime: newZero, timeZone: input.timeZone, ...(dateChanged ? { date: newDate } : {}) },
        });
        return {
          date: eventDateString(newDate),
          zeroTime: newZero,
          timeZone: input.timeZone,
          dateChanged,
          liveresultsTavid: row.liveresultsTavid,
        };
      });
      // LiveResults keeps its own copy of the date (`login.compDate`, written
      // when the competition was made there): best effort, never blocks.
      if (result.dateChanged && result.liveresultsTavid && result.liveresultsTavid > 0) {
        void updateCompetitionMeta(result.liveresultsTavid, { compDate: result.date }).catch((err) =>
          console.error("[LiveResults] compDate update failed:", err),
        );
      }
      return { date: result.date, zeroTime: result.zeroTime, timeZone: result.timeZone };
    }),

  updateType: manageProcedure
    .meta({
      mcp: {
        summary: "Sets what kind of event it is: training, local, championship and so on",
        description: "It is a label; nothing else depends on it.",
        risk: "write",
      },
    })
    .input(z.object(eventKindFields).superRefine(validateEventKind))
    .mutation(async ({ ctx, input }) => {
      const event = await ctx.db.event.update({
        where: { id: ctx.event.id },
        data: {
          kind: input.kind,
          kindCustom: input.kindCustom,
        },
      });
      return toEventInfo(event);
    }),

  /**
   * Mark the event as a test event (API-06) or take the mark off. The Test
   * Lab refuses every other event. Turning it on is refused
   * (`PRECONDITION_FAILED`) unless the event is still empty: an Eventor link,
   * a lease, a card readout, a runner, a card or a punch each refuse it.
   * Turning it off is always allowed and halts a running simulation.
   */
  setTestEvent: manageProcedure
    .meta({
      mcp: {
        summary: "Marks the event as a test event, which synthetic data may be put in, or takes the mark off",
        description: "Only an empty event that is not linked to Eventor can be marked. The courses of a test event are open to instance admins at once.",
        risk: "write",
      },
    })
    .input(z.object({ enabled: z.boolean().describe("Whether it is a test event") }))
    .mutation(async ({ ctx, input }) => {
      const eventId = ctx.event.id;
      // A test event releases its courses at once: turning the mark on must
      // not be a way round the course embargo (permissions.ts `coursesReleased`).
      if (input.enabled && !ctx.capabilities?.has("courses.view")) {
        const layout = await ctx.db.course.count({ where: { eventId, removed: false } })
          + await ctx.db.control.count({ where: { eventId, removed: false } });
        if (layout > 0) assertCourseAccess(ctx.capabilities, "Marking a test event opens its courses to instance admins");
      }
      if (!input.enabled) {
        await ctx.db.event.update({ where: { id: eventId }, data: { isTestEvent: false } });
        stopSimulationFor(eventId);
        return { isTestEvent: false };
      }
      await ctx.db.$transaction(async (tx) => {
        await lockEventLeaseAndSync(tx, eventId);
        // Lock the event row: a concurrent child insert (a runner, a readout)
        // takes a key-share lock on it and so waits for this transaction.
        await tx.$queryRaw`SELECT id FROM oxygen.events WHERE id = ${eventId} FOR UPDATE`;
        const row = await tx.event.findUniqueOrThrow({
          where: { id: eventId },
          select: { eventorEventId: true },
        });
        const refuse = (message: string): never => {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message });
        };
        if (row.eventorEventId !== null) {
          refuse("An event linked to Eventor cannot be a test event.");
        }
        if (await getActiveLease(tx, eventId)) {
          refuse("An event checked out to a venue cannot become a test event.");
        }
        const where = { eventId };
        const [readouts, runners, cards, punches] = await Promise.all([
          tx.cardReadout.count({ where }),
          tx.runner.count({ where }),
          tx.card.count({ where }),
          tx.punch.count({ where }),
        ]);
        if (readouts + runners + cards + punches > 0) {
          refuse(
            "Only an empty event can become a test event: this one already has runners, cards, punches or card readouts.",
          );
        }
        await tx.event.update({ where: { id: eventId }, data: { isTestEvent: true } });
      });
      return { isTestEvent: true };
    }),

  /** What deleting an event is asked about first. */
  deletePreview: authedProcedure
    .meta({ mcp: { summary: "What an event holds, before it is deleted: its runners, courses and results", risk: "read" } })
    .input(z.object({ nameId: z.string().min(1).describe("The event") }))
    .query(async ({ ctx, input }) => {
      const event = await deletableEvent(ctx, input.nameId);
      const db = prisma();
      const live = { where: { eventId: event.id, removed: false } };
      const [classes, runners, finished, courses, controls, readouts, lease] = await Promise.all([
        db.class.count(live),
        db.runner.count(live),
        db.runner.count({ where: { ...live.where, finishTime: { gt: 0 } } }),
        db.course.count(live),
        db.control.count(live),
        db.cardReadout.count({ where: { eventId: event.id } }),
        getActiveLease(db, event.id),
      ]);
      return {
        nameId: event.nameId,
        name: event.name,
        date: eventDateString(event.date),
        classes,
        runners,
        finished,
        courses,
        controls,
        readouts,
        checkedOut: lease !== null,
      };
    }),

  /** The soft-deleted events: what `purgeDeleted` erases. */
  deleted: adminProcedure
    .meta({ mcp: { summary: "Lists the deleted events, whose data is still there until it is erased", risk: "admin" } })
    .query(async ({ ctx }) => {
      const rows = await prisma().event.findMany({
        where: { removed: true, ...(ctx.mcp?.events ? { id: { in: [...ctx.mcp.events] } } : {}) },
        select: { nameId: true, name: true, date: true, _count: { select: { runners: true, courses: true } } },
        orderBy: [{ date: "desc" }, { id: "desc" }],
      });
      return rows.map((e) => ({ nameId: e.nameId, name: e.name, date: eventDateString(e.date), runners: e._count.runners, courses: e._count.courses }));
    }),

  /** Soft-delete an event. */
  delete: authedProcedure
    .meta({
      mcp: {
        summary: "Deletes an event: it goes out of every list",
        description: "Its data stays until event.purgeDeleted, but nothing in Oxygen brings the event back.",
        risk: "destructive",
        preview: { op: "event.deletePreview" },
        eventField: "nameId",
      },
    })
    .input(z.object({ nameId: z.string().min(1).describe("The event") }))
    .mutation(async ({ ctx, input }) => {
      assertNotNodeForward(ctx);
      const event = await deletableEvent(ctx, input.nameId);
      await prisma().event.update({
        where: { id: event.id },
        data: { removed: true },
      });
      return { success: true, name: event.name };
    }),

  /** Hard-delete every soft-deleted event (and its cascading children). */
  purgeDeleted: adminProcedure
    .meta({
      mcp: {
        summary: "Erases every deleted event for good, with all that belongs to it",
        description: "All that event.deleted lists, not one of them. Only a backup brings anything back.",
        risk: "admin",
        preview: { op: "event.deleted" },
      },
    }).mutation(async () => {
    const result = await prisma().$transaction(async (tx) => {
      const doomed = await tx.event.findMany({
        where: { removed: true },
        select: { id: true },
      });
      if (doomed.length === 0) return { count: 0 };
      // Per-event settings rows have no foreign key: drop the ROC puller's
      // config/watermark/status and the LiveResults push status with the
      // event, so nothing keyed by a purged id is left behind (MC-28).
      // Matched in JS: `startsWith` is a LIKE, where `_` is a wildcard.
      const ids = new Set(doomed.map(({ id }) => String(id)));
      const candidates = await tx.setting.findMany({
        where: {
          OR: [
            { key: { startsWith: "online_input_" } },
            { key: { startsWith: "liveresults_" } },
          ],
        },
        select: { key: true },
      });
      const keys = candidates
        .map(({ key }) => key)
        .filter((key) => {
          const m = /^online_input_(\d+)_/.exec(key) ?? /^liveresults_(\d+)_status$/.exec(key);
          return m !== null && ids.has(m[1]);
        });
      if (keys.length > 0) await tx.setting.deleteMany({ where: { key: { in: keys } } });
      return tx.event.deleteMany({
        where: { id: { in: doomed.map((e) => e.id) } },
      });
    });
    return { purged: result.count };
  }),

  /** Return the currently selected event's slug. */
  current: viewProcedure
    .meta({ mcp: { hidden: "Echoes the selected event back to the web client; an MCP call names its event itself." } })
    .query(({ ctx }) => ({ nameId: ctx.event.nameId })),

  /** Full dashboard. */
  dashboard: kioskOrViewProcedure
    .meta({
      mcp: {
        summary: "The event at a glance: classes, courses, counts per status, organiser",
        description: "Whether the event has a map, classes, courses, runners and results yet is in contentSignals.",
        risk: "read",
      },
    })
    .query(
    async ({ ctx }): Promise<EventDashboard> => {
      const event = await ctx.db.event.findUnique({
        where: { id: ctx.event.id },
      });
      if (!event) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Event not found" });
      }

      const classes = await ctx.db.class.findMany({
        where: { eventId: ctx.event.id, removed: false },
        orderBy: { sortIndex: "asc" },
      });
      const courses = await ctx.db.course.findMany({
        where: { eventId: ctx.event.id, removed: false },
      });
      const totalControls = await ctx.db.control.count({
        where: { eventId: ctx.event.id, removed: false },
      });
      const mapCount = await ctx.db.mapFile.count({
        where: { eventId: ctx.event.id },
      });

      const runners = await ctx.db.runner.findMany({
        where: { eventId: ctx.event.id, removed: false },
        select: {
          classId: true,
          eventorClubId: true,
          clubName: true,
          status: true,
          startTime: true,
          finishTime: true,
          cardNo: true,
        },
      });

      // Distinct clubs with at least one participant.
      const clubKeys = new Set<string>();
      for (const r of runners) {
        const status = runnerStatusToValue(r.status);
        if (isWithdrawn(status)) continue;
        const key = r.eventorClubId
          ? `e:${r.eventorClubId.toString()}`
          : r.clubName
            ? `n:${r.clubName.toLowerCase()}`
            : "";
        if (key) clubKeys.add(key);
      }
      const clubCount = clubKeys.size;

      const runnerCountByClass = new Map<string, number>();

      const meosNow = eventNowDs(ctx.event);
      const zeroTime = event.zeroTime;

      const punchGroups = await ctx.db.punch.groupBy({
        by: ["cardNo"],
        _count: { id: true },
        where: { eventId: ctx.event.id, removed: false },
      });
      const punchMap = new Map<number, number>(
        punchGroups.map((p) => [p.cardNo, p._count.id]),
      );

      const statusCounts: StatusCounts = {
        notStarted: 0,
        inForest: 0,
        finished: 0,
        cancelled: 0,
        startListCount: 0,
        resultCount: 0,
      };
      let participantCount = 0;
      for (const r of runners) {
        const status = runnerStatusToValue(r.status);
        if (isWithdrawn(status)) {
          statusCounts.cancelled++;
          continue;
        }
        participantCount++;
        if (r.classId) {
          runnerCountByClass.set(
            r.classId,
            (runnerCountByClass.get(r.classId) ?? 0) + 1,
          );
        }

        const hasPunches = (punchMap.get(r.cardNo ?? -1) ?? 0) > 0;
        const hasStartedByTime = hasStartedByClock(r.startTime, zeroTime, meosNow);
        const finished = isFinished(status, r.finishTime);

        if (finished) {
          statusCounts.finished++;
          statusCounts.resultCount++;
        } else if (hasPunches || hasStartedByTime) {
          statusCounts.inForest++;
        } else {
          statusCounts.notStarted++;
          statusCounts.startListCount++;
        }
      }

      // Resolve course seq for each class' courseId UUID.
      const courseSeqById = new Map(courses.map((c) => [c.id, c.seq]));

      // Stage-0 variant pools (F6c: the offline readout's other-variant
      // match), each class's variants in key order.
      const poolRows = await ctx.db.classCoursePool.findMany({
        where: {
          stage: 0,
          class: { eventId: ctx.event.id },
          course: { removed: false, parentCourseId: { not: null } },
        },
        select: { classId: true, course: { select: { seq: true, variantKey: true } } },
      });
      const poolByClass = new Map<string, { seq: number; key: string }[]>();
      for (const r of poolRows) {
        const list = poolByClass.get(r.classId) ?? [];
        list.push({ seq: r.course.seq, key: r.course.variantKey ?? "" });
        poolByClass.set(r.classId, list);
      }
      const poolIdsOf = (classId: string): number[] =>
        (poolByClass.get(classId) ?? [])
          .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
          .map((v) => v.seq);
      const classInfos: ClassInfo[] = classes.map((c) => ({
        id: c.seq,
        name: c.name,
        courseId: c.courseId ? courseSeqById.get(c.courseId) ?? 0 : 0,
        sortIndex: c.sortIndex,
        runnerCount: runnerCountByClass.get(c.id) ?? 0,
        classFee: c.classFeeCents || undefined,
        allowQuickEntry: c.allowQuickEntry || undefined,
        sex: c.sex,
        lowAge: c.lowAge,
        highAge: c.highAge,
        classType: c.classType || undefined,
        freeStart: c.freeStart,
        noTiming: c.noTiming,
        // The offline readout applies the class's max time (RES-20).
        maxTime: c.maxTime || undefined,
        coursePoolIds: poolIdsOf(c.id),
      }));

      const courseInfos: CourseInfo[] = await Promise.all(
        courses.map(async (c): Promise<CourseInfo> => {
          const expectedPositions = await resolveCourseExpectedPositions(
            ctx.db,
            c.id,
          );
          return {
            id: c.seq,
            name: c.name,
            length: c.lengthM,
            controls: "", // deprecated raw string; clients use expectedPositions
            controlCount: expectedPositions.length,
            numberOfMaps: c.numberOfMaps > 0 ? c.numberOfMaps : undefined,
            orderMode: c.orderMode,
            expectedPositions,
            variantKey: c.variantKey,
          };
        }),
      );

      let organizer: { name: string; eventorId: number } | undefined;
      const orgEventorId =
        event.organizerEventorId > 0 ? event.organizerEventorId : 0;
      if (event.organizerName || orgEventorId > 0) {
        organizer = {
          name: event.organizerName,
          eventorId: orgEventorId,
        };
      }

      const info = toEventInfo(event);
      return {
        event: info,
        competition: info, // legacy alias kept for one release
        classes: classInfos,
        courses: courseInfos,
        totalRunners: participantCount,
        totalClubs: clubCount,
        totalCourses: courseInfos.length,
        totalControls,
        statusCounts,
        organizer,
        contentSignals: {
          hasMap: mapCount > 0,
          hasClasses: classInfos.length > 0,
          hasCourses: courseInfos.length > 0,
          hasRunners: participantCount > 0,
          hasResults: statusCounts.resultCount > 0,
        },
      };
    },
  ),

  /** Runners list, optionally filtered. */
  runners: viewProcedure
    .meta({
      mcp: {
        summary: "Lists the runners with club, class, card number, start and finish time and status",
        description: "Times are tenths of a second since midnight, 0 when there is none. id is the runner's number in the event.",
        risk: "read",
        data: "personal",
      },
    })
    .input(
      z
        .object({
          classId: z.string().uuid().describe("The class's internal UUID; to filter on its number, read the list and filter there").optional(),
          search: z.string().describe("Part of the runner's name").optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }): Promise<RunnerInfo[]> => {
      const where: Record<string, unknown> = {
        eventId: ctx.event.id,
        removed: false,
      };
      if (input?.classId) where.classId = input.classId;
      if (input?.search) where.name = { contains: input.search, mode: "insensitive" };

      const runners = await ctx.db.runner.findMany({
        where,
        include: { class: { select: { name: true, seq: true } } },
        orderBy: [{ class: { sortIndex: "asc" } }, { startNo: "asc" }],
      });

      const zeroTime = ctx.event.zeroTime;
      return runners.map(
        (r): RunnerInfo => ({
          id: r.seq,
          name: r.name,
          cardNo: r.cardNo ?? 0,
          clubId: r.eventorClubId ? Number(r.eventorClubId) : 0,
          clubName: r.clubName,
          classId: r.class?.seq ?? 0,
          className: r.class?.name ?? "",
          startNo: r.startNo,
          startTime: toAbsolute(r.startTime, zeroTime),
          finishTime: toAbsolute(r.finishTime, zeroTime),
          status: runnerStatusToValue(r.status),
        }),
      );
    }),

  /**
   * Clubs derived from the runner roster (with at least one participating
   * runner). Eventor-linked clubs are deduped by `eventor_club_id`; clubless
   * free-text names by lowercased `club_name`.
   */
  clubs: viewProcedure
    .meta({ mcp: { summary: "Lists the clubs that have runners in the event", risk: "read" } })
    .query(async ({ ctx }): Promise<ClubInfo[]> => {
    const runners = await ctx.db.runner.findMany({
      where: {
        eventId: ctx.event.id,
        removed: false,
        status: { notIn: WITHDRAWN_STATUSES.map(valueToRunnerStatus) },
      },
      select: { eventorClubId: true, clubName: true },
    });
    const byEventor = new Map<bigint, ClubInfo>();
    const byName = new Map<string, ClubInfo>();
    for (const r of runners) {
      if (r.eventorClubId) {
        if (!byEventor.has(r.eventorClubId)) {
          byEventor.set(r.eventorClubId, {
            id: Number(r.eventorClubId),
            name: r.clubName,
            eventorId: Number(r.eventorClubId),
          });
        }
      } else if (r.clubName) {
        const k = r.clubName.toLowerCase();
        if (!byName.has(k)) {
          byName.set(k, { id: 0, name: r.clubName });
        }
      }
    }
    const all = [...byEventor.values(), ...byName.values()];
    all.sort((a, b) => a.name.localeCompare(b.name));
    return all;
  }),

  /**
   * Change watermarks per table. Replaces `competition.counterState`
   * (which polled `oCounter`). Clients diff these to know what to invalidate.
   */
  changeWatermarks: viewProcedure
    .meta(WEB_POLL)
    .query(async ({ ctx }) => {
    const eventId = ctx.event.id;
    // Append-only tables (card_readouts, punches, event_log) use their
    // own timestamp columns; entity tables use updated_at.
    const entityTables = [
      "runners",
      "classes",
      "courses",
      "controls",
      "cards",
      "teams",
      "control_units",
    ] as const;
    const result: Record<string, string> = {};
    for (const t of entityTables) {
      const row = await ctx.db.$queryRawUnsafe<Array<{ max: Date | null }>>(
        `SELECT MAX(updated_at) AS max FROM oxygen.${t} WHERE event_id = $1`,
        eventId,
      );
      result[t] = row[0]?.max?.toISOString() ?? "";
    }
    // Append-only tables — clients invalidate when their max id changes.
    const punches = await ctx.db.$queryRawUnsafe<Array<{ max: Date | null }>>(
      `SELECT MAX(imported_at) AS max FROM oxygen.punches WHERE event_id = $1`,
      eventId,
    );
    result["punches"] = punches[0]?.max?.toISOString() ?? "";
    return result;
  }),

  /**
   * Legacy alias used by the web `useExternalChanges` hook. Maps the new
   * watermarks back onto the table keys the existing hook diffs against
   * (oRunner, oClass, …) so we don't have to update the hook for the
   * cutover release.
   *
   * The layout's tables (docs/course-layer.md §7) delete rows for good, which
   * a maximum does not see, and a long transaction commits rows older than the
   * newest: their marks hash the count and the sum of `updated_at`. Opaque;
   * '' for no map correction. `restored` is when the event last went back to a
   * restore point (docs/system/restore-points.md §6).
   */
  counterState: viewProcedure
    .meta(WEB_POLL)
    .query(async ({ ctx }) => {
    const eventId = ctx.event.id;
    // Every open tab polls this every 5 s. One statement with scalar
    // subselects instead of nine sequential round trips: on Cloud SQL
    // the round trip, not the scan, is what the poll was paying for.
    const ms = (column: string, table: string, extra = "") =>
      `(SELECT EXTRACT(EPOCH FROM MAX(${column})) * 1000 FROM oxygen.${table} WHERE event_id = $1${extra})`;
    const mark = (table: string, where = "event_id = $1") =>
      `(SELECT md5(COUNT(*)::text || ':' || COALESCE(SUM(EXTRACT(EPOCH FROM updated_at)), 0)::text) FROM oxygen.${table} WHERE ${where})`;
    const rows = await ctx.db.$queryRawUnsafe<
      Array<Record<string, number | string | null>>
    >(
      `SELECT
         ${ms("updated_at", "runners")}  AS "oRunner",
         ${ms("updated_at", "classes")}  AS "oClass",
         ${ms("updated_at", "courses")}  AS "oCourse",
         ${ms("updated_at", "controls")} AS "oControl",
         ${ms("updated_at", "cards")}    AS "oCard",
         ${ms("updated_at", "teams")}    AS "oTeam",
         ${ms("imported_at", "punches")} AS "oPunch",
         (SELECT EXTRACT(EPOCH FROM MAX(updated_at)) * 1000 FROM oxygen.events WHERE id = $1) AS "oEvent",
         ${ms("updated_at", "runners", " AND removed = false")} AS "oClub",
         ${mark("course_objects")} AS "courseObjects",
         ${mark("course_maps")}    AS "courseMaps",
         ${mark("page_objects")}   AS "pageObjects",
         ${mark("graphics", "event_id = $1 OR event_id IS NULL")} AS "graphics",
         (SELECT md5(document_hash || ':' || version::text || ':' || enabled::text) FROM oxygen.map_patches WHERE event_id = $1) AS "mapPatch",
         (SELECT md5(COUNT(*)::text || ':' || MAX(created_at)::text) FROM oxygen.restore_points WHERE event_id = $1) AS "restorePoints",
         ${ms("restored_at", "restore_points")} AS "restored"`,
      eventId,
    );
    const row = rows[0] ?? {};
    const out: Record<string, number | string> = {};
    for (const key of ["courseObjects", "courseMaps", "pageObjects", "graphics", "mapPatch", "restorePoints"]) out[key] = String(row[key] ?? "");
    for (const key of [
      "oRunner",
      "oClass",
      "oCourse",
      "oControl",
      "oCard",
      "oTeam",
      "oPunch",
      "oEvent",
      "oClub",
      "restored",
    ]) {
      out[key] = Math.floor(Number(row[key]) || 0);
    }
    return out;
  }),

  /**
   * Start-screen summary — runners with their start times for the active
   * event, plus event metadata. Used by the kiosk start-screen view.
   */
  startScreen: kioskOrViewProcedure
    .meta({
      mcp: {
        summary: "The runners with their start times, as the start screen shows them",
        risk: "read",
        data: "personal",
      },
    })
    .input(
      z.object({
        classId: z.number().int().describe("Only this class, by its number").optional(),
        windowSeconds: z.number().int().optional().default(1800).describe("The start screen sends its time window here; the answer does not depend on it"),
      }).optional(),
    )
    .query(async ({ ctx, input }) => {
      const event = await ctx.db.event.findUnique({
        where: { id: ctx.event.id },
        select: { name: true, zeroTime: true, date: true },
      });
      const where: Record<string, unknown> = {
        eventId: ctx.event.id,
        removed: false,
        // Relative: a start before ZeroTime is negative (RES-05).
        startTime: { not: 0 },
      };
      if (input?.classId) {
        const cls = await ctx.db.class.findFirst({
          where: { eventId: ctx.event.id, seq: input.classId },
          select: { id: true },
        });
        if (cls) where.classId = cls.id;
      }
      const runners = await ctx.db.runner.findMany({
        where,
        include: { class: { select: { name: true, seq: true } } },
        orderBy: [{ startTime: "asc" }, { startNo: "asc" }],
      });
      const zeroTime = event?.zeroTime ?? 324000;
      return {
        competitionName: event?.name ?? "",
        eventName: event?.name ?? "",
        zeroTime,
        date: event?.date.toISOString().slice(0, 10) ?? "",
        runners: runners.map((r) => ({
          id: r.seq,
          name: r.name,
          className: r.class?.name ?? "",
          classId: r.class?.seq ?? 0,
          clubName: r.clubName,
          clubId: r.eventorClubId ? Number(r.eventorClubId) : 0,
          clubExtId: r.eventorClubId ? Number(r.eventorClubId) : 0,
          startNo: r.startNo,
          startTime: toAbsolute(r.startTime, zeroTime),
          status: 0,
          bib: r.bib,
        })),
      };
    }),

  /**
   * Postgres status — surface cumulative DB stats for the load
   * indicator. The frontend differences successive snapshots to derive
   * rates (queries/sec, tuples/sec) so all counters here are
   * monotonically increasing values pulled straight from
   * `pg_stat_database` and `pg_stat_activity`.
   */
  dbStatus: authedProcedure
    .meta({ mcp: { hidden: "Database load figures for the web's load indicator, not event data." } })
    .query(async () => {
    try {
      // Polled every 3 s by every tab showing the load indicator, so the
      // stats and the active-backend count come back in one round trip.
      const stats = await prisma().$queryRawUnsafe<
        Array<{
          numbackends: number | bigint;
          xact_commit: number | bigint;
          xact_rollback: number | bigint;
          tup_returned: number | bigint;
          tup_fetched: number | bigint;
          tup_inserted: number | bigint;
          tup_updated: number | bigint;
          tup_deleted: number | bigint;
          blks_read: number | bigint;
          blks_hit: number | bigint;
          deadlocks: number | bigint;
          temp_bytes: number | bigint;
          stats_reset: Date | null;
          active: number | bigint;
        }>
      >(`
        SELECT numbackends, xact_commit, xact_rollback,
               tup_returned, tup_fetched, tup_inserted, tup_updated, tup_deleted,
               blks_read, blks_hit,
               deadlocks, temp_bytes,
               stats_reset,
               (SELECT count(*)::bigint FROM pg_stat_activity
                 WHERE datname = current_database() AND state = 'active') AS active
        FROM pg_stat_database
        WHERE datname = current_database()
      `);
      const row = stats[0];
      if (!row) return null;

      const dbSizeBytes = await databaseSizeBytes();

      const n = (v: number | bigint): number => Number(v);
      return {
        // Connection pool / activity
        backends: n(row.numbackends),
        activeBackends: n(row.active ?? 0),

        // Transaction throughput (xact_commit + xact_rollback ~ qps)
        xactCommit: n(row.xact_commit),
        xactRollback: n(row.xact_rollback),

        // Per-operation counters (rate-derived in the UI)
        tupReturned: n(row.tup_returned),
        tupFetched: n(row.tup_fetched),
        tupInserted: n(row.tup_inserted),
        tupUpdated: n(row.tup_updated),
        tupDeleted: n(row.tup_deleted),

        // Buffer cache
        blksRead: n(row.blks_read),
        blksHit: n(row.blks_hit),

        // Health
        deadlocks: n(row.deadlocks),
        tempBytes: n(row.temp_bytes),
        dbSizeBytes,

        // ISO timestamp the stats counters were last reset (uptime
        // proxy for the rate computations on the client).
        statsReset: row.stats_reset?.toISOString() ?? null,
      };
    } catch (err) {
      console.error("[dbStatus] query failed:", err);
      return null;
    }
  }),

  // ─── Registration config ────────────────────────────────

  getRegistrationConfig: viewProcedure
    .meta({
      mcp: {
        summary: "On-site registration: payment methods, Swish, receipt texts and the organiser's contact details",
        risk: "read",
        data: "personal",
      },
    })
    .query(async ({ ctx }) => {
    const event = await ctx.db.event.findUnique({ where: { id: ctx.event.id } });
    if (!event) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Event not found" });
    }
    let organizerDetails:
      | {
          name: string;
          street?: string;
          city?: string;
          zip?: string;
          phone?: string;
          email?: string;
          webUrl?: string;
        }
      | undefined;
    if (event.organizerEventorId > 0) {
      const club = await ctx.db.clubDirectory.findUnique({
        where: { eventorId: BigInt(event.organizerEventorId) },
      });
      if (club) {
        organizerDetails = {
          name: club.name,
          ...(event.street ? { street: event.street } : {}),
          ...(event.city ? { city: event.city } : {}),
          ...(event.zip ? { zip: event.zip } : {}),
          ...(event.phone ? { phone: event.phone } : {}),
          ...(event.email ? { email: event.email } : {}),
          ...(event.webUrl ? { webUrl: event.webUrl } : {}),
        };
      }
    }
    return {
      paymentMethods: event.paymentMethods?.split(",").filter(Boolean) ?? [
        "billed",
      ],
      swishNumber: event.swishNumber,
      swishPayeeName: event.swishPayeeName,
      printRegistrationReceipt: event.printRegistrationReceipt,
      registrationReceiptMessage: event.registrationReceiptMessage,
      finishReceiptMessage: event.finishReceiptMessage,
      organizerEventorId: event.organizerEventorId,
      orgNumber: event.orgNumber,
      vatExempt: event.vatExempt,
      receiptFriskvardNote: event.receiptFriskvardNote,
      organizerDetails,
    };
  }),

  setRegistrationConfig: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Changes on-site registration: payment methods, the Swish number, receipts, the organiser",
        description: "Confirmed, because people pay to the number that stands here. Fields left out keep their value; event.getRegistrationConfig has them.",
        risk: "destructive",
        data: "personal",
        preview: { op: "event.getRegistrationConfig" },
      },
    })
    .input(
      z.object({
        paymentMethods: z.array(z.string().describe("billed, on-site, card, cash or swish")).describe("How entries on the day are paid").optional(),
        swishNumber: z.string().describe("Who gets the Swish payments").optional(),
        swishPayeeName: z.string().describe("The name shown beside the number").optional(),
        printRegistrationReceipt: z.boolean().describe("Print a receipt when somebody enters").optional(),
        registrationReceiptMessage: z.string().describe("Text on that receipt").optional(),
        finishReceiptMessage: z.string().describe("Text on the receipt after the finish").optional(),
        organizerEventorId: z.number().describe("The organising club, by its Eventor id").optional(),
        orgNumber: z.string().describe("The organiser's registration number, for receipts").optional(),
        vatExempt: z.boolean().describe("The receipt says that no VAT is charged").optional(),
        receiptFriskvardNote: z.boolean().describe("The receipt has the note that a wellness allowance needs").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const data: Record<string, unknown> = {};
      if (input.paymentMethods !== undefined)
        data.paymentMethods = input.paymentMethods.join(",");
      if (input.swishNumber !== undefined) data.swishNumber = input.swishNumber;
      if (input.swishPayeeName !== undefined)
        data.swishPayeeName = input.swishPayeeName;
      if (input.printRegistrationReceipt !== undefined)
        data.printRegistrationReceipt = input.printRegistrationReceipt;
      if (input.registrationReceiptMessage !== undefined)
        data.registrationReceiptMessage = input.registrationReceiptMessage;
      if (input.finishReceiptMessage !== undefined)
        data.finishReceiptMessage = input.finishReceiptMessage;
      if (input.organizerEventorId !== undefined)
        data.organizerEventorId = input.organizerEventorId;
      if (input.orgNumber !== undefined) data.orgNumber = input.orgNumber;
      if (input.vatExempt !== undefined) data.vatExempt = input.vatExempt;
      if (input.receiptFriskvardNote !== undefined)
        data.receiptFriskvardNote = input.receiptFriskvardNote;

      if (Object.keys(data).length > 0) {
        await ctx.db.event.update({ where: { id: ctx.event.id }, data });
      }
      return { ok: true };
    }),

  // ─── Google Sheets backup ───────────────────────────────

  getGoogleSheetsConfig: manageProcedure.meta({ mcp: { hidden: "Returns the Sheets webhook URL, which is a write credential." } }).query(async ({ ctx }) => {
    const event = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { googleSheetsWebhookUrl: true },
    });
    return { webhookUrl: event?.googleSheetsWebhookUrl ?? "" };
  }),

  setGoogleSheetsConfig: manageRaceProcedure
    .meta({ mcp: { hidden: "Takes the address of the Sheets webhook, which is a write credential." } })
    .input(z.object({ webhookUrl: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.event.update({
        where: { id: ctx.event.id },
        data: { googleSheetsWebhookUrl: input.webhookUrl },
      });
      clearSheetsCache();
      // On a venue box the cloud pushes the readouts to the sheet: get the
      // URL there before the next shipped readout (no-op without a shipper).
      markVenueSettingsChanged();
      return { ok: true };
    }),

  testGoogleSheetsWebhook: manageProcedure
    .meta({ mcp: { hidden: "Takes the address of the Sheets webhook, which is a write credential." } })
    .input(z.object({ webhookUrl: z.string().url() }))
    .mutation(async ({ input }) => {
      return testGoogleSheetPush(input.webhookUrl);
    }),

  // ─── Rental card fee ────────────────────────────────────

  getCardFee: viewProcedure
    .meta({
      mcp: {
        summary: "The fee for a rented SI card, as the registration settings show it",
        description: "A whole amount in the event's currency (25 is 25 kr), not hundredths.",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const event = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { cardFeeCents: true },
    });
    return { cardFee: event?.cardFeeCents ?? 0 };
  }),

  setCardFee: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Sets the fee for a rented SI card",
        description: "A whole amount in the event's currency (25 is 25 kr), not hundredths.",
        risk: "write",
      },
    })
    .input(z.object({ cardFee: z.number().int().min(0).describe("The fee; 0 for none") }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.event.update({
        where: { id: ctx.event.id },
        data: { cardFeeCents: input.cardFee },
      });
      return { ok: true };
    }),

  getKioskKey: manageProcedure.meta(KIOSK_KEY).query(async ({ ctx }) => {
    assertCourseAccess(ctx.capabilities, "The kiosk key opens the courses");
    const row = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { kioskKey: true },
    });
    return { kioskKey: row?.kioskKey ?? null };
  }),

  regenerateKioskKey: manageRaceProcedure.meta(KIOSK_KEY).mutation(async ({ ctx }) => {
    assertCourseAccess(ctx.capabilities, "The kiosk key opens the courses");
    const kioskKey = randomBytes(24).toString("base64url");
    await ctx.db.event.update({
      where: { id: ctx.event.id },
      data: { kioskKey },
    });
    return { kioskKey };
  }),
});

// ─── Helpers ──────────────────────────────────────────────

/** An event by its nameId, for a caller who may delete it. */
async function deletableEvent(ctx: Context, nameId: string) {
  const event = await prisma().event.findUnique({
    where: { nameId },
  });
  // To a connection limited to some events, the others are not there.
  if (!event || event.removed || (ctx.mcp?.events && !ctx.mcp.events.has(event.id))) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Event "${nameId}" not found`,
    });
  }
  if (ctx.authEnabled) {
    if (!ctx.user) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Not authenticated" });
    }
    const caps = await capabilitiesForEventRow(ctx, event);
    if (!caps.has("event.manage")) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Missing capability event.manage",
      });
    }
  }
  return event;
}

/** Refuse unless the caller holds `courses.view` (the course embargo, docs/system/authentication.md "Course release"). */
function assertCourseAccess(caps: ReadonlySet<string> | undefined, why: string): void {
  if (!caps?.has("courses.view")) {
    throw new TRPCError({ code: "FORBIDDEN", message: `${why}: missing capability courses.view` });
  }
}

function toEventInfo(
  row: {
    id: bigint;
    nameId: string;
    name: string;
    annotation: string;
    date: Date;
    kind: string;
    kindCustom: string;
    isTestEvent: boolean;
    eventorEnv: string;
    eventorEventId: bigint | null;
  },
  classificationId?: number,
): EventInfo {
  return {
    id: Number(row.id),
    name: row.name,
    annotation: row.annotation,
    date: row.date.toISOString().slice(0, 10),
    nameId: row.nameId,
    kind: isEventKind(row.kind) ? row.kind : "competition",
    kindCustom: row.kindCustom,
    isTestEvent: row.isTestEvent,
    eventorEnv: row.eventorEnv as "prod" | "test" | undefined,
    eventorEventId: row.eventorEventId ? Number(row.eventorEventId) : undefined,
    classificationId,
  };
}

// Backward-compat alias. The tRPC root exposes this router under both
// `event.*` (preferred) and `competition.*` (legacy); the alias also
// lets server-side modules import `competitionRouter` by name without
// reaching across the rename. Safe to drop once both the API surface
// and every web import standardise on `event.*`.
export { eventRouter as competitionRouter };

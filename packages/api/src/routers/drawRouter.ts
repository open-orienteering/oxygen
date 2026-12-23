import { randomInt } from "node:crypto";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { Prisma } from "../generated/prisma/client.js";
import { router, viewProcedure, manageRaceProcedure } from "../trpc.js";
import { toRelativeChecked, toAbsolute } from "../timeConvert.js";
import { generateDrawPreview, MAX_DRAW_SEED, RESULT_STATUSES } from "../draw/index.js";
import type { DrawPreviewResult } from "@oxygen/shared";
import { WITHDRAWN_STATUSES, DEFAULT_EVENT_TIME_ZONE } from "@oxygen/shared";
import { valueToRunnerStatus } from "../statusConvert.js";
import { appendJournalMany } from "../journalEmit.js";
import { emitClassUpserted } from "../referenceJournal.js";
import { lockEventLeaseAndSync } from "../event-locks.js";
import { mayWriteEventData, writeRefusalError } from "../sync/lease.js";

const classDrawConfigSchema = z
  .object({
    classId: z.number().int().describe("The class's number, `id` in draw.defaults"),
    method: z
      .enum(["random", "clubSeparation", "seeded", "simultaneous"])
      .describe("random; clubSeparation keeps clubmates apart; seeded starts the best ranked last; simultaneous is a mass start"),
    interval: z.number().int().min(0).describe("Between two starts of the class, in tenths of a second: 1200 is two minutes. 0 only for simultaneous"),
    firstStart: z.number().int().optional().describe("The class's first start, in tenths of a second since midnight. Without it the draw places the class"),
    corridorHint: z.number().int().optional().describe("Keep the class in this start lane, `corridor` of an earlier preview"),
    orderHint: z.number().int().optional().describe("Place within its start lane, lowest first"),
    startOffset: z.number().int().optional().describe("Move the class later (or earlier, below 0) by this many tenths of a second"),
  })
  // An interval of 0 would give the whole class one start time; only a mass
  // start may do that (RES-13).
  .refine((c) => c.method === "simultaneous" || c.interval >= 10, {
    message: "The start interval must be at least one second unless the class has a mass start",
    path: ["interval"],
  });

const drawSettingsSchema = z
  .object({
    firstStart: z.number().int().describe("The first start of the draw, in tenths of a second since midnight. Not the event's zero time itself"),
    baseInterval: z.number().int().min(0).describe("The least time between any two starts, in tenths of a second: 600 is one minute"),
    maxParallelStarts: z.number().int().min(1).max(50).describe("How many classes may start at the same time, each in its own lane; 10 is usual"),
    detectCourseOverlap: z.boolean().describe("Keep classes with the same first control apart"),
    staggerOffset: z.number().int().min(0).optional().describe("Shift each start lane by this much against the one before, in tenths of a second"),
    minFirstControlGap: z.number().int().min(0).optional().describe("The least time between starts to the same first control, in tenths of a second; 600 without it"),
  })
  .describe("What holds for the whole draw");

const drawOptionsSchema = z
  .object({
    mode: z
      .enum(["all", "onlyMissing"])
      .default("all")
      .describe("all draws whole classes anew; onlyMissing places late entries after the class's last start and leaves the others"),
    force: z.boolean().default(false).describe("Also redraw runners who have started or finished. Leave it false"),
  })
  .default({ mode: "all", force: false })
  .describe("Which runners the draw touches");

const seedSchema = z.number().int().min(0).max(MAX_DRAW_SEED);

const uniqueClasses = z
  .array(classDrawConfigSchema)
  .min(1)
  .refine((cs) => new Set(cs.map((c) => c.classId)).size === cs.length, {
    message: "Each class may appear only once in a draw",
  })
  .describe("The classes to draw, each once");

const drawPreviewInputSchema = z.object({
  classes: uniqueClasses,
  settings: drawSettingsSchema,
  options: drawOptionsSchema,
  /** Reuse a seed (e.g. re-preview after a drag) so the order stays. */
  seed: seedSchema.optional().describe("`seed` of an earlier preview, to get the same order again; without it a new one is made"),
});

const drawExecuteInputSchema = z.object({
  classes: uniqueClasses,
  settings: drawSettingsSchema,
  options: drawOptionsSchema,
  /** The seed and token the preview returned (RES-15). */
  seed: seedSchema.describe("`seed` from the answer of draw.preview"),
  previewToken: z.string().min(1).describe("`previewToken` from the answer of draw.preview, with the same classes, settings and options"),
});

/**
 * A big draw is many rows in one transaction, so give it room, but stay well
 * inside nginx's 300 s `proxy_read_timeout` (lock wait and middleware count too).
 */
const DRAW_TX_OPTIONS = { timeout: 90_000, maxWait: 10_000 } as const;

const resultStatusSet = new Set<string>(RESULT_STATUSES);

export const STALE_PREVIEW_MESSAGE =
  "The draw preview is stale: runners or classes changed since it was made. Preview again before applying.";

const withdrawnEnums = WITHDRAWN_STATUSES.map(valueToRunnerStatus);

export const drawRouter = router({
  /** Default settings + per-class meta for the draw panel. */
  defaults: viewProcedure
    .meta({
      mcp: {
        summary: "What a start draw begins from: the classes with runners, drawn and started",
        description: "`suggestedFirstStart`, `zeroTime` and `firstStart` are tenths of a second since midnight. Read it first, then draw.preview.",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const eventId = ctx.event.id;
    const zeroTime = ctx.event.zeroTime;

    const classes = await ctx.db.class.findMany({
      where: { eventId, removed: false },
      include: { course: { select: { seq: true, name: true } } },
      orderBy: { sortIndex: "asc" },
    });

    const runners = await ctx.db.runner.findMany({
      where: {
        eventId,
        removed: false,
        status: { notIn: withdrawnEnums },
      },
      select: { classId: true, startTime: true, finishTime: true, status: true },
    });
    const countByClassId = new Map<string, number>();
    // Runners with a start time, and runners who have finished or have a
    // status: the panel preselects only undrawn classes (RES-03). The draw
    // itself also counts read cards and punches as "started".
    const drawnByClassId = new Map<string, number>();
    const startedByClassId = new Map<string, number>();
    const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
    for (const r of runners) {
      if (!r.classId) continue;
      bump(countByClassId, r.classId);
      if (r.startTime !== 0) bump(drawnByClassId, r.classId);
      if (r.finishTime !== 0 || resultStatusSet.has(r.status)) bump(startedByClassId, r.classId);
    }

    return {
      zeroTime,
      // One hour after ZeroTime, so the default draw never lands on it (RES-04).
      suggestedFirstStart: zeroTime + 36000,
      timeZone: ctx.event.timeZone ?? DEFAULT_EVENT_TIME_ZONE,
      classes: classes.map((c) => ({
        id: c.seq,
        name: c.name,
        courseId: c.course?.seq ?? 0,
        courseName: c.course?.name ?? "",
        runnerCount: countByClassId.get(c.id) ?? 0,
        drawnCount: drawnByClassId.get(c.id) ?? 0,
        startedCount: startedByClassId.get(c.id) ?? 0,
        firstStart: toAbsolute(c.firstStart, zeroTime),
        startInterval: c.startInterval,
        freeStart: c.freeStart,
        classType: c.classType,
      })),
    };
  }),

  /** Generate a draw preview without persisting. */
  preview: viewProcedure
    .meta({
      mcp: {
        summary: "Draws start times for classes and shows them, without saving anything",
        description:
          "Answers with every runner's start time and number, `warnings`, `blockers` (the draw cannot be saved), and the `seed` and `previewToken` that draw.execute takes. " +
          "Without a seed every call draws another order.",
        risk: "read",
        data: "personal",
        readsOnly: "The classes with their settings are too long for a query's address.",
        example: {
          classes: [{ classId: 4, method: "clubSeparation", interval: 1200 }],
          settings: { firstStart: 360000, baseInterval: 600, maxParallelStarts: 10, detectCourseOverlap: true },
        },
      },
    })
    .input(drawPreviewInputSchema)
    .mutation(async ({ ctx, input }): Promise<DrawPreviewResult> => {
      const seed = input.seed ?? randomInt(0, MAX_DRAW_SEED);
      const result = await generateDrawPreview(
        ctx.db,
        ctx.event.id,
        ctx.event.zeroTime,
        input.classes,
        input.settings,
        seed,
        input.options,
      );
      return {
        warnings: result.warnings,
        blockers: result.blockers,
        seed: result.seed,
        previewToken: result.previewToken,
        skippedStarted: result.skippedStarted,
        replaced: result.replaced,
        classes: result.classes.map((c) => ({
          classId: c.classId,
          className: c.className,
          courseName: c.courseName,
          corridor: c.corridor,
          computedFirstStart: c.computedFirstStart,
          interval: c.interval,
          skippedStarted: c.skippedStarted,
          replaced: c.replaced,
          entries: c.entries.map((e) => ({
            runnerId: e.runnerSeq,
            name: e.name,
            clubName: e.clubName,
            startTime: e.startTime,
            startNo: e.startNo,
          })),
        })),
      };
    }),

  /**
   * Execute the draw: writes start times + start numbers to runners,
   * and FirstStart + StartInterval to each class. Times are stored
   * ZeroTime-relative; the engine speaks absolute deciseconds.
   *
   * Applies exactly the previewed draw (RES-15): the draw is recomputed from
   * the preview's seed inside the transaction and refused if its token
   * differs. All of it commits or none of it does (RES-09), under the
   * per-event lock that also orders the Eventor sync and a checkout, with
   * the lease re-checked after taking it.
   */
  execute: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Saves the start draw that was previewed: start times and numbers for all its runners",
        description:
          "Send what draw.preview was given, with the seed and the previewToken it answered. It is refused when runners or classes changed since. " +
          "It replaces the start times the runners had (`replaced` counts them); runners who have started keep theirs. Nothing brings the old ones back.",
        risk: "destructive",
        data: "personal",
        preview: {
          op: "draw.preview",
          fields: [
            "previewToken", "warnings", "blockers", "replaced", "skippedStarted",
            "classes.className", "classes.computedFirstStart", "classes.interval", "classes.replaced", "classes.skippedStarted", "classes.entries",
          ],
        },
      },
    })
    .input(drawExecuteInputSchema)
    .mutation(
      async ({
        ctx,
        input,
      }): Promise<{
        success: boolean;
        totalDrawn: number;
        skippedStarted: number;
        replaced: number;
        warnings: string[];
      }> => {
        const eventId = ctx.event.id;
        const zeroTime = ctx.event.zeroTime;
        const configByClassSeq = new Map(input.classes.map((c) => [c.classId, c]));

        return ctx.db.$transaction(async (tx) => {
          await lockEventLeaseAndSync(tx, eventId);
          const verdict = await mayWriteEventData(tx, eventId);
          if (!verdict.ok) throw writeRefusalError(verdict);

          const result = await generateDrawPreview(
            tx,
            eventId,
            zeroTime,
            input.classes,
            input.settings,
            input.seed,
            input.options,
          );
          if (result.previewToken !== input.previewToken) {
            throw new TRPCError({ code: "CONFLICT", message: STALE_PREVIEW_MESSAGE });
          }
          if (result.blockers.length > 0) {
            throw new TRPCError({ code: "BAD_REQUEST", message: result.blockers.join(" ") });
          }

          const entries = result.classes.flatMap((c) => c.entries);
          if (entries.length > 0) {
            // One statement for every runner. Arrays keep the bind-parameter
            // count constant whatever the size of the draw.
            const ids = entries.map((e) => e.runnerId);
            const starts = entries.map((e) => toRelativeChecked(e.startTime, zeroTime));
            const nos = entries.map((e) => e.startNo);
            // The guards repeat the engine's rules at write time, so a runner
            // who finished (or got a start) after the load is not rewritten:
            // the count then falls short and the draw is refused as stale.
            const force = input.options.force;
            const onlyMissing = input.options.mode === "onlyMissing";
            const results = [...RESULT_STATUSES];
            const updated = await tx.$executeRaw(Prisma.sql`
              UPDATE oxygen.runners AS r
                 SET start_time = v.st, start_no = v.no
                FROM unnest(${ids}::uuid[], ${starts}::int[], ${nos}::int[]) AS v(id, st, no)
               WHERE r.id = v.id AND r.event_id = ${eventId} AND r.removed = false
                 AND (${force}::boolean OR (r.finish_time = 0 AND r.status::text <> ALL(${results}::text[])))
                 AND (NOT ${onlyMissing}::boolean OR r.start_time = 0)`);
            if (updated !== entries.length) {
              throw new TRPCError({ code: "CONFLICT", message: STALE_PREVIEW_MESSAGE });
            }
            await appendJournalMany(tx, {
              eventId,
              type: "start.adjusted",
              payloads: entries.map((e) => ({
                cardNo: e.cardNo,
                runnerId: e.runnerSeq,
                startTime: e.startTime, // absolute deciseconds (portable)
                startNo: e.startNo,
              })),
            });
          }

          for (const cls of result.classes) {
            const config = configByClassSeq.get(cls.classId);
            if (!config || !cls.writesClass) continue;
            // Class draw settings + class.upserted journal entry (reference
            // data journals as full-row LWW upserts).
            await tx.class.update({
              where: { id: cls.classUuid },
              data: {
                firstStart: toRelativeChecked(cls.computedFirstStart, zeroTime),
                // A mass start has no interval; storing 0 lets a later
                // late-entry draw recognise it.
                startInterval: config.method === "simultaneous" ? 0 : config.interval,
              },
            });
            await emitClassUpserted(tx, eventId, cls.classUuid);
          }

          return {
            success: true,
            totalDrawn: entries.length,
            skippedStarted: result.skippedStarted,
            replaced: result.replaced,
            warnings: result.warnings,
          };
        }, DRAW_TX_OPTIONS);
      },
    ),
});

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, viewProcedure, kioskOrViewProcedure, manageRaceProcedure } from "../trpc.js";
import {
  WITHDRAWN_STATUSES,
  type ClassSummary,
  type ClassManageDetail,
} from "@oxygen/shared";
import { valueToRunnerStatus, runnerStatusToValue } from "../statusConvert.js";
import { absoluteTimeSchema, toAbsolute, toRelativeChecked } from "../timeConvert.js";
import { emitClassUpserted } from "../referenceJournal.js";
import { emitRunnerVariants, syncClassPool } from "../course-variants.js";
import { distributeClassVariants, poolOf } from "../variants.js";

async function getClassBySeq(
  db: import("../generated/prisma/client.js").PrismaClient,
  eventId: bigint,
  seq: number,
) {
  const c = await db.class.findFirst({
    where: { eventId, seq, removed: false },
  });
  if (!c) {
    throw new TRPCError({ code: "NOT_FOUND", message: `Class ${seq} not found` });
  }
  return c;
}

async function courseSeqToId(
  db: import("../generated/prisma/client.js").PrismaClient,
  eventId: bigint,
  seq: number,
): Promise<string> {
  const c = await db.course.findFirst({
    where: { eventId, seq, removed: false },
    select: { id: true },
  });
  if (!c) {
    throw new TRPCError({ code: "NOT_FOUND", message: `Course ${seq} not found` });
  }
  return c.id;
}

const withdrawnEnums = WITHDRAWN_STATUSES.map(valueToRunnerStatus);

async function loadClassDetail(
  db: import("../generated/prisma/client.js").PrismaClient,
  { id: eventId, zeroTime }: { id: bigint; zeroTime: number },
  seq: number,
): Promise<ClassManageDetail> {
  const c = await getClassBySeq(db, eventId, seq);
  const course = c.courseId
    ? await db.course.findUnique({
        where: { id: c.courseId },
        select: { name: true, seq: true, lengthM: true },
      })
    : null;
  const courseControlCount = c.courseId
    ? await db.courseControl.count({ where: { courseId: c.courseId } })
    : 0;
  const runners = await db.runner.findMany({
    where: { eventId, classId: c.id, removed: false },
    select: { id: true, seq: true, name: true, status: true, courseId: true },
    orderBy: { startNo: "asc" },
  });
  // The class's variant pool with this class's runners on each (F6b).
  const pool = await poolOf(db, c.id);
  const perCourse = new Map<string, number>();
  for (const r of runners) if (r.courseId) perCourse.set(r.courseId, (perCourse.get(r.courseId) ?? 0) + 1);
  return {
    id: c.seq,
    name: c.name,
    longName: c.longName,
    courseId: course?.seq ?? 0,
    courseName: course?.name ?? "",
    courseIds: course ? [course.seq] : [],
    courseNames: course ? [course.name] : [],
    courseLength: course?.lengthM ?? 0,
    controlCount: courseControlCount,
    runnerCount: runners.length,
    sortIndex: c.sortIndex,
    sex: c.sex,
    lowAge: c.lowAge,
    highAge: c.highAge,
    freeStart: c.freeStart,
    noTiming: c.noTiming,
    allowQuickEntry: c.allowQuickEntry,
    classType: c.classType,
    classFee: c.classFeeCents,
    maxTime: c.maxTime,
    firstStart: toAbsolute(c.firstStart, zeroTime),
    startInterval: c.startInterval,
    runners: runners.map((r) => ({
      id: r.seq,
      name: r.name,
      status: runnerStatusToValue(r.status),
    })),
    variants: pool.map((v) => ({ variantKey: v.variantKey, courseId: v.seq, runnerCount: perCourse.get(v.id) ?? 0 })),
  };
}

/** What each field of a class is, for the inputs below (docs/system/mcp.md §1.3). */
const CLASS_SAYS = {
  id: "The class's number, `id` in class.list",
  ids: "The classes' numbers, `id` in class.list",
  name: "The short name, such as D21",
  longName: "The name in full; may be empty",
  courseId: "The number of the course the class runs, `id` in course.list",
  sortIndex: "Place in lists, lowest first",
  sex: '"M", "F" or empty for both',
  lowAge: "Youngest age; 0 for none",
  highAge: "Oldest age; 0 for none",
  classType: "Free text such as Elite, Open or Youth; may be empty",
  classFee: "Entry fee in whole kronor",
  noTiming: "Results without times and places",
  freeStart: "The runners start when they like, without a drawn start time",
  allowQuickEntry: "Entries on the day are open for the class",
  firstStart: "The class's first start, in tenths of a second since midnight; 0 for none, and never the event's zero time itself. Runners' own start times stay: a draw sets both",
  startInterval: "Between two starts, in tenths of a second",
  maxTime: "Maximum running time in tenths of a second; 0 for none",
} as const;

export const classRouter = router({
  // Kiosk devices read classes for the post-readout map's course labels.
  list: kioskOrViewProcedure
    .meta({
      mcp: {
        summary: "Lists the classes with their course, number of runners, ages, fee and settings",
        description: "`id` is the class's number, which other operations take. `runnerCount` is without cancelled runners. `maxTime` is tenths of a second, `classFee` whole kronor.",
        risk: "read",
      },
    })
    .input(z.object({ search: z.string().optional().describe("Part of the class's name") }).optional())
    .query(async ({ ctx, input }): Promise<ClassSummary[]> => {
      const eventId = ctx.event.id;
      const classes = await ctx.db.class.findMany({
        where: { eventId, removed: false },
        include: { course: { select: { name: true, lengthM: true, seq: true } } },
        orderBy: { sortIndex: "asc" },
      });

      const runners = await ctx.db.runner.findMany({
        where: { eventId, removed: false, status: { notIn: withdrawnEnums } },
        select: { classId: true },
      });
      const counts = new Map<string, number>();
      for (const r of runners) {
        if (r.classId) counts.set(r.classId, (counts.get(r.classId) ?? 0) + 1);
      }

      const courseIds = classes
        .map((c) => c.courseId)
        .filter((id): id is string => !!id);
      const grouped = courseIds.length
        ? await ctx.db.courseControl.groupBy({
            by: ["courseId"],
            _count: { courseId: true },
            where: { courseId: { in: courseIds } },
          })
        : [];
      const controlCountMap = new Map<string, number>(
        grouped.map((g) => [g.courseId, g._count.courseId]),
      );
      void controlCountMap;

      const result = classes.map((c): ClassSummary => {
        const courseSeq = c.course?.seq ?? 0;
        const courseName = c.course?.name ?? "";
        return {
          id: c.seq,
          name: c.name,
          courseId: courseSeq,
          courseName,
          courseIds: courseSeq ? [courseSeq] : [],
          courseNames: courseSeq ? [courseName] : [],
          runnerCount: counts.get(c.id) ?? 0,
          sortIndex: c.sortIndex,
          sex: c.sex,
          lowAge: c.lowAge,
          highAge: c.highAge,
          freeStart: c.freeStart,
          noTiming: c.noTiming,
          allowQuickEntry: c.allowQuickEntry,
          classType: c.classType,
          classFee: c.classFeeCents,
          maxTime: c.maxTime,
        };
      });

      if (input?.search) {
        const s = input.search.toLowerCase();
        return result.filter((c) => c.name.toLowerCase().includes(s));
      }
      return result;
    }),

  detail: viewProcedure
    .meta({
      mcp: {
        summary: "One class in full, with its runners and the variants of its course",
        description: "`firstStart` is tenths of a second since midnight, `startInterval` tenths of a second. The runners are in start number order with their status.",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ id: z.number().int().describe(CLASS_SAYS.id) }))
    .query(async ({ ctx, input }) => loadClassDetail(ctx.db, ctx.event, input.id)),

  getById: viewProcedure
    .meta({ mcp: { hidden: "Same answer as class.detail, kept for older web bundles." } })
    .input(z.object({ id: z.number().int() }))
    .query(async ({ ctx, input }) => loadClassDetail(ctx.db, ctx.event, input.id)),

  create: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Creates a class, with the course it runs, ages, fee and settings",
        description: "Answers with the class's number. Several of the club's usual classes at once: class.createFromPresets.",
        risk: "write",
        example: { name: "D21", courseId: 3, sex: "F", sortIndex: 10, classFee: 150 },
      },
    })
    .input(
      z.object({
        name: z.string().min(1).describe(CLASS_SAYS.name),
        longName: z.string().optional().default("").describe(CLASS_SAYS.longName),
        courseId: z.number().int().optional().describe(CLASS_SAYS.courseId),
        sortIndex: z.number().int().optional().default(0).describe(CLASS_SAYS.sortIndex),
        sex: z.string().optional().default("").describe(CLASS_SAYS.sex),
        lowAge: z.number().int().optional().default(0).describe(CLASS_SAYS.lowAge),
        highAge: z.number().int().optional().default(0).describe(CLASS_SAYS.highAge),
        classType: z.string().optional().default("").describe(CLASS_SAYS.classType),
        classFee: z.number().int().optional().default(0).describe(CLASS_SAYS.classFee),
        noTiming: z.boolean().optional().default(false).describe(CLASS_SAYS.noTiming),
        freeStart: z.boolean().optional().default(false).describe(CLASS_SAYS.freeStart),
        allowQuickEntry: z.boolean().optional().default(false).describe(CLASS_SAYS.allowQuickEntry),
        firstStart: absoluteTimeSchema.optional().default(0).describe(CLASS_SAYS.firstStart),
        startInterval: z.number().int().optional().default(0).describe(CLASS_SAYS.startInterval),
        maxTime: z.number().int().min(0).optional().default(0).describe(CLASS_SAYS.maxTime),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const courseUuid = input.courseId
        ? await courseSeqToId(ctx.db, ctx.event.id, input.courseId)
        : null;
      // Table write + class.upserted journal entry commit together.
      const created = await ctx.db.$transaction(async (tx) => {
        const c = await tx.class.create({
          data: {
            eventId: ctx.event.id,
            name: input.name,
            longName: input.longName,
            courseId: courseUuid,
            sortIndex: input.sortIndex,
            sex: input.sex,
            lowAge: input.lowAge,
            highAge: input.highAge,
            classType: input.classType,
            classFeeCents: input.classFee,
            noTiming: input.noTiming,
            freeStart: input.freeStart,
            allowQuickEntry: input.allowQuickEntry,
            firstStart: toRelativeChecked(input.firstStart, ctx.event.zeroTime),
            startInterval: input.startInterval,
            maxTime: input.maxTime,
          },
          select: { id: true, seq: true },
        });
        // A class on a root course pools its variants (docs/course-layer.md §12).
        if (courseUuid) await syncClassPool(tx, c.id);
        await emitClassUpserted(tx, ctx.event.id, c.id);
        return c;
      });
      return { id: created.seq };
    }),

  createFromPresets: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Creates classes from the club's class presets, skipping names the event has",
        description: "`skipped` in the answer names those. The classes have no course yet: class.update gives them one.",
        risk: "write",
      },
    })
    .input(
      z.object({
        presetIds: z.array(z.string().uuid()).min(1).describe("Ids of presets, from classPreset.list"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const presetIds = [...new Set(input.presetIds)];
      const presets = await ctx.db.clubClassPreset.findMany({
        where: { id: { in: presetIds } },
        orderBy: [{ sortIndex: "asc" }, { name: "asc" }],
      });
      if (presets.length !== presetIds.length) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "One or more class presets were not found",
        });
      }

      const existing = await ctx.db.class.findMany({
        where: { eventId: ctx.event.id, removed: false },
        select: { name: true },
      });
      const taken = new Set(existing.map((row) => row.name));
      const skipped = presets
        .filter((preset) => taken.has(preset.name))
        .map((preset) => preset.name);
      const toCreate = presets.filter((preset) => !taken.has(preset.name));
      if (toCreate.length === 0) {
        return { created: 0, skipped };
      }

      const created = await ctx.db.$transaction(async (tx) => {
        let count = 0;
        for (const preset of toCreate) {
          const row = await tx.class.create({
            data: {
              eventId: ctx.event.id,
              name: preset.name,
              sex: preset.sex,
              lowAge: preset.lowAge,
              highAge: preset.highAge,
              classType: preset.classType,
              noTiming: preset.noTiming,
              freeStart: preset.freeStart,
              allowQuickEntry: preset.allowQuickEntry,
              sortIndex: preset.sortIndex,
            },
            select: { id: true },
          });
          await emitClassUpserted(tx, ctx.event.id, row.id);
          count++;
        }
        return count;
      });

      return { created, skipped };
    }),

  update: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Changes a class: its name, course, ages, fee, maximum time or settings",
        description: "Only the fields given are changed. When the new course has variations its variants are dealt to the runners.",
        risk: "write",
        example: { id: 4, courseId: 3, maxTime: 108000 },
      },
    })
    .input(
      z.object({
        id: z.number().int().describe(CLASS_SAYS.id),
        name: z.string().min(1).optional().describe(CLASS_SAYS.name),
        longName: z.string().optional().describe(CLASS_SAYS.longName),
        courseId: z.number().int().nullable().optional().describe(`${CLASS_SAYS.courseId}; null for none`),
        sortIndex: z.number().int().optional().describe(CLASS_SAYS.sortIndex),
        sex: z.string().optional().describe(CLASS_SAYS.sex),
        lowAge: z.number().int().optional().describe(CLASS_SAYS.lowAge),
        highAge: z.number().int().optional().describe(CLASS_SAYS.highAge),
        classFee: z.number().int().optional().describe(CLASS_SAYS.classFee),
        allowQuickEntry: z.boolean().optional().describe(CLASS_SAYS.allowQuickEntry),
        firstStart: absoluteTimeSchema.optional().describe(CLASS_SAYS.firstStart),
        startInterval: z.number().int().optional().describe(CLASS_SAYS.startInterval),
        maxTime: z.number().int().min(0).optional().describe(CLASS_SAYS.maxTime),
        noTiming: z.boolean().optional().describe(CLASS_SAYS.noTiming),
        freeStart: z.boolean().optional().describe(CLASS_SAYS.freeStart),
        classType: z.string().optional().describe(CLASS_SAYS.classType),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const c = await getClassBySeq(ctx.db, ctx.event.id, input.id);
      const data: Record<string, unknown> = {};
      if (input.name !== undefined) data.name = input.name;
      if (input.longName !== undefined) data.longName = input.longName;
      if (input.courseId !== undefined) {
        data.courseId =
          input.courseId === null
            ? null
            : await courseSeqToId(ctx.db, ctx.event.id, input.courseId);
      }
      if (input.sortIndex !== undefined) data.sortIndex = input.sortIndex;
      if (input.sex !== undefined) data.sex = input.sex;
      if (input.lowAge !== undefined) data.lowAge = input.lowAge;
      if (input.highAge !== undefined) data.highAge = input.highAge;
      if (input.classFee !== undefined) data.classFeeCents = input.classFee;
      if (input.allowQuickEntry !== undefined)
        data.allowQuickEntry = input.allowQuickEntry;
      if (input.firstStart !== undefined) data.firstStart = toRelativeChecked(input.firstStart, ctx.event.zeroTime);
      if (input.startInterval !== undefined)
        data.startInterval = input.startInterval;
      if (input.maxTime !== undefined) data.maxTime = input.maxTime;
      if (input.noTiming !== undefined) data.noTiming = input.noTiming;
      if (input.freeStart !== undefined) data.freeStart = input.freeStart;
      if (input.classType !== undefined) data.classType = input.classType;
      await ctx.db.$transaction(async (tx) => {
        // Read inside the transaction: the guard compares with the row as it is now.
        const before = await tx.class.findUniqueOrThrow({ where: { id: c.id }, select: { courseId: true } });
        await tx.class.update({ where: { id: c.id }, data });
        // The pool follows the course, the runners the pool (F6b): journaled
        // after the class so a peer holds the pool first.
        // Only a changed course re-syncs the pool (an unchanged one must not touch the runners, WEB-09).
        const sync = input.courseId !== undefined && data.courseId !== before.courseId ? await syncClassPool(tx, c.id) : null;
        await emitClassUpserted(tx, ctx.event.id, c.id);
        if (sync) await emitRunnerVariants(tx, ctx.event.id, sync.runners);
      });
      return { ok: true };
    }),

  bulkUpdate: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Gives several classes the same course, fee, maximum time or settings",
        description: "Only the fields given are changed. A number the event does not have is skipped; `count` is how many were found. When the new course has variations its variants are dealt to the runners.",
        risk: "write",
        example: { ids: [4, 5], courseId: 3 },
      },
    })
    .input(
      z.object({
        ids: z.array(z.number().int()).describe(CLASS_SAYS.ids),
        courseId: z.number().int().nullable().optional().describe(`${CLASS_SAYS.courseId}; null for none`),
        sortIndex: z.number().int().optional().describe(CLASS_SAYS.sortIndex),
        classFee: z.number().int().optional().describe(CLASS_SAYS.classFee),
        firstStart: absoluteTimeSchema.optional().describe(CLASS_SAYS.firstStart),
        startInterval: z.number().int().optional().describe(CLASS_SAYS.startInterval),
        maxTime: z.number().int().min(0).optional().describe(CLASS_SAYS.maxTime),
        freeStart: z.boolean().optional().describe(CLASS_SAYS.freeStart),
        noTiming: z.boolean().optional().describe(CLASS_SAYS.noTiming),
        allowQuickEntry: z.boolean().optional().describe(CLASS_SAYS.allowQuickEntry),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const rows = await ctx.db.class.findMany({
        where: { eventId: ctx.event.id, seq: { in: input.ids } },
        select: { id: true, courseId: true },
      });
      const data: Record<string, unknown> = {};
      if (input.courseId !== undefined) {
        data.courseId =
          input.courseId === null
            ? null
            : await courseSeqToId(ctx.db, ctx.event.id, input.courseId);
      }
      if (input.sortIndex !== undefined) data.sortIndex = input.sortIndex;
      if (input.classFee !== undefined) data.classFeeCents = input.classFee;
      if (input.firstStart !== undefined) data.firstStart = toRelativeChecked(input.firstStart, ctx.event.zeroTime);
      if (input.startInterval !== undefined)
        data.startInterval = input.startInterval;
      if (input.maxTime !== undefined) data.maxTime = input.maxTime;
      if (input.freeStart !== undefined) data.freeStart = input.freeStart;
      if (input.noTiming !== undefined) data.noTiming = input.noTiming;
      if (input.allowQuickEntry !== undefined)
        data.allowQuickEntry = input.allowQuickEntry;
      await ctx.db.$transaction(async (tx) => {
        const before = new Map((await tx.class.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { id: true, courseId: true } })).map((r) => [r.id, r.courseId]));
        await tx.class.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data,
        });
        for (const r of rows) {
          const sync = input.courseId !== undefined && data.courseId !== before.get(r.id) ? await syncClassPool(tx, r.id) : null;
          await emitClassUpserted(tx, ctx.event.id, r.id);
          if (sync) await emitRunnerVariants(tx, ctx.event.id, sync.runners);
        }
      });
      return { ok: true as const, count: rows.length };
    }),

  /**
   * Deal the class's variant pool over its runners (F6b;
   * docs/course-controls-and-matching.md "Forked courses and variants"):
   * round-robin in start order (`random` shuffles first), so consecutive
   * starters get different variants; `onlyUnassigned` deals only the
   * runners without one. Raced runners keep theirs (`skipped`). One
   * `runner.updated { courseId }` per changed runner; the class row is
   * untouched.
   */
  distributeVariants: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Deals the variants of a class's course over its runners, evenly",
        description: "For a course with variations (forks or loops). Runners who have raced keep theirs; `skipped` counts them. `counts` in the answer is the runners on each variant.",
        risk: "write",
      },
    })
    .input(
      z.object({
        classId: z.number().int().describe(CLASS_SAYS.id),
        mode: z.enum(["startOrder", "random"]).default("startOrder").describe("startOrder gives runners who start after each other different variants; random shuffles first"),
        onlyUnassigned: z.boolean().default(true).describe("Only the runners without a variant; false deals all of them anew"),
        seed: z.number().int().optional().describe("Makes random come out the same again"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const c = await getClassBySeq(ctx.db, ctx.event.id, input.classId);
      const result = await ctx.db.$transaction(async (tx) => {
        const r = await distributeClassVariants(tx, c.id, {
          mode: input.mode,
          onlyUnassigned: input.onlyUnassigned,
          seed: input.seed,
        });
        await emitRunnerVariants(tx, ctx.event.id, r.changes);
        return r;
      });
      const counts = await ctx.db.runner.groupBy({
        by: ["courseId"],
        where: { classId: c.id, removed: false },
        _count: { _all: true },
      });
      const byCourse = new Map(counts.map((g) => [g.courseId, g._count._all]));
      return {
        changed: result.changes.length,
        skipped: result.skipped,
        counts: result.pool.map((v) => ({
          variantKey: v.variantKey,
          courseId: v.seq,
          runnerCount: byCourse.get(v.id) ?? 0,
        })),
      };
    }),

  /** What `class.delete` leaves behind: its runners stay in the event, in a class no list of classes shows. */
  deletePreview: viewProcedure
    .meta({
      mcp: {
        summary: "Shows what deleting a class would leave behind: its course and how many runners",
        risk: "read",
      },
    })
    .input(z.object({ id: z.number().int().describe(CLASS_SAYS.id) }))
    .query(async ({ ctx, input }) => {
      const c = await getClassBySeq(ctx.db, ctx.event.id, input.id);
      const [course, runners] = await Promise.all([
        c.courseId ? ctx.db.course.findUnique({ where: { id: c.courseId }, select: { seq: true, name: true } }) : null,
        ctx.db.runner.findMany({
          where: { eventId: ctx.event.id, classId: c.id, removed: false },
          select: { startTime: true, finishTime: true, status: true },
        }),
      ]);
      return {
        id: c.seq,
        name: c.name,
        course: course && { id: course.seq, name: course.name },
        runners: runners.length,
        withStartTime: runners.filter((r) => r.startTime !== 0).length,
        withResult: runners.filter((r) => r.finishTime !== 0 || !(r.status === "unknown" || withdrawnEnums.includes(r.status))).length,
      };
    }),

  delete: manageRaceProcedure
    .meta({
      mcp: {
        summary: "Deletes a class; its runners stay in the event, still in the deleted class",
        description: "Move the runners to another class first (runner.bulkUpdate): afterwards no list of classes shows theirs. The course stays.",
        risk: "destructive",
        preview: { op: "class.deletePreview" },
      },
    })
    .input(z.object({ id: z.number().int().describe(CLASS_SAYS.id) }))
    .mutation(async ({ ctx, input }) => {
      const c = await getClassBySeq(ctx.db, ctx.event.id, input.id);
      await ctx.db.$transaction(async (tx) => {
        await tx.class.update({
          where: { id: c.id },
          data: { removed: true },
        });
        // Deletes are upserts with removed: true on the wire.
        await emitClassUpserted(tx, ctx.event.id, c.id);
      });
      return { ok: true };
    }),

  reorder: manageRaceProcedure
    .meta({
      mcp: { summary: "Puts the classes in a new order, the one lists and results have", risk: "write" },
    })
    .input(z.object({ orderedIds: z.array(z.number().int()).describe("The numbers of all classes, first to last. One left out keeps the place number it has") }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.$transaction(async (tx) => {
        for (let i = 0; i < input.orderedIds.length; i++) {
          const c = await tx.class.findFirst({
            where: { eventId: ctx.event.id, seq: input.orderedIds[i] },
            select: { id: true },
          });
          if (c) {
            await tx.class.update({
              where: { id: c.id },
              data: { sortIndex: i },
            });
            await emitClassUpserted(tx, ctx.event.id, c.id);
          }
        }
      });
      return { ok: true };
    }),
});

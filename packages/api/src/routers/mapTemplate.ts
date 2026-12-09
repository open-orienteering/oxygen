import { TRPCError } from "@trpc/server";
import {
  courseMapObjectSchema,
  isFlatRow,
  mapTemplateSettingsSchema,
  paperOrientationSchema,
  paperSizeSchema,
  type CourseMapObject,
  type MapTemplateSettings,
} from "@oxygen/shared";
import { z } from "zod";
import {
  Prisma,
  type MapTemplate,
} from "../generated/prisma/client.js";
import { layoutOnPage, syncTemplateKey } from "../course-maps/auto-sheets.js";
import { nextObjectVersion } from "../course-objects.js";
import { whyUnreadable } from "../unreadable.js";
import { baseVersionSchema } from "../version-conflict.js";
import {
  coursesEditProcedure,
  coursesViewProcedure,
  router,
} from "../trpc.js";

const templateFields = {
  name: z.string().trim().min(1).max(120),
  paper: paperSizeSchema,
  paperWidthMm: z.number().finite().positive().max(2_000).nullable().optional(),
  paperHeightMm: z.number().finite().positive().max(2_000).nullable().optional(),
  orientation: paperOrientationSchema,
  printScale: z.number().int().positive().max(100_000),
  settings: mapTemplateSettingsSchema,
  objects: z.array(courseMapObjectSchema),
};

function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function templateConflict(error: unknown, name: string): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Map template "${name}" already exists`,
    });
  }
  throw error;
}

type ParsedMapTemplate = Omit<MapTemplate, "settings" | "objects" | "version"> & {
  settings: MapTemplateSettings;
  objects: CourseMapObject[];
  /** Concurrency token (docs/course-layout.md §2), a decimal HLC. */
  version: string;
  /** Sheets pointing at the template. */
  sheetCount?: number;
};

function parseTemplate(row: MapTemplate & { _count?: { maps: number } }): ParsedMapTemplate {
  const { _count, ...rest } = row;
  return {
    ...rest,
    settings: mapTemplateSettingsSchema.parse(row.settings),
    objects: z.array(courseMapObjectSchema).parse(row.objects),
    version: row.version.toString(),
    ...(_count ? { sheetCount: _count.maps } : {}),
  };
}

/**
 * An event's templates are not written any more (slice K, K7b; research 11-layout-model §5): a map has its own
 * layout, and what a template was for is a club template loaded into it (`layout.loadTemplate`). The four
 * procedures keep their inputs until the old client is gone (K17), so a caller gets a typed refusal instead of an
 * unknown procedure; nothing is read or written.
 */
function templatesRetired(): TRPCError {
  return new TRPCError({
    code: "PRECONDITION_FAILED",
    message: "An event's templates are no longer edited: each map has its own layout, and a layout to reuse is a club template",
  });
}

export const mapTemplateRouter = router({
  list: coursesViewProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db.mapTemplate.findMany({
      where: { eventId: ctx.event.id },
      orderBy: [{ seq: "asc" }],
      include: { _count: { select: { maps: true } } },
    });
    return rows.map(parseTemplate);
  }),

  create: coursesEditProcedure
    .input(
      z
        .object(templateFields)
        .superRefine((value, ctx) => {
          if (
            value.paper === "custom" &&
            (!value.paperWidthMm || !value.paperHeightMm)
          ) {
            ctx.addIssue({
              code: "custom",
              message: "Custom paper requires width and height",
            });
          }
        }),
    )
    .mutation((): never => {
      throw templatesRetired();
    }),

  update: coursesEditProcedure
    .input(
      z
        .object({
          id: z.number().int().positive(),
          ...templateFields,
          /** The `version` the client edited from. Kept in the input until K17; the procedure refuses every input (K7b). */
          baseVersion: baseVersionSchema,
        })
        .partial()
        .required({ id: true }),
    )
    .mutation((): never => {
      throw templatesRetired();
    }),

  duplicate: coursesEditProcedure
    .input(z.object({ id: z.number().int().positive(), name: z.string().trim().min(1) }))
    .mutation((): never => {
      throw templatesRetired();
    }),

  delete: coursesEditProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation((): never => {
      throw templatesRetired();
    }),

  applyToCourses: coursesEditProcedure
    .input(
      z.object({
        templateId: z.number().int().positive(),
        courseIds: z.array(z.number().int().positive()).min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const template = await ctx.db.mapTemplate.findFirst({
        where: { seq: input.templateId, eventId: ctx.event.id },
      });
      if (!template) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Map template not found" });
      }
      const courses = await ctx.db.course.findMany({
        where: {
          eventId: ctx.event.id,
          seq: { in: input.courseIds },
          removed: false,
        },
        select: { id: true, name: true },
        // A stated order: what a refusal part-way rolls back does not depend on how the rows are stored.
        orderBy: { seq: "asc" },
      });
      /** The course sheets this wrote and their new tokens (the editor's own chain, docs/course-editor.md §3). */
      const sheets: { seq: number; version: string }[] = [];
      if (courses.length !== new Set(input.courseIds).size) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "One or more courses were not found",
        });
      }
      // The layout a course without a map gets: the template's page. A template whose values make no layout a
      // row may store (a scale out of range, custom paper without sizes) is refused, as `courseMap.create` does.
      const newLayout = () => {
        try {
          return layoutOnPage(template, "course");
        } catch (error) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `Template "${template.name}" does not make a layout: ${whyUnreadable(error)}` });
        }
      };
      return ctx.db.$transaction(async (tx) => {
        let created = 0;
        let updated = 0;
        for (const course of courses) {
          // The course's own sheets; class sheets keep their class's template (docs/course-layout.md §6).
          // A setter map of the course is not the course's map (K7b): it is fitted to its own group and, made
          // since K7b, has its own layout. It is neither re-pointed nor a reason to refuse.
          const existing = await tx.courseMap.findMany({
            where: { eventId: ctx.event.id, courseId: course.id, classId: null, kind: "course" },
            select: { id: true, seq: true, name: true, layout: true },
          });
          // A map with its own layout reads nothing of a template: re-pointing it would change nothing it prints,
          // so the whole call is refused (K7b) and nothing of it is written, also for the courses before this one.
          const own = existing.find((map) => isFlatRow(map));
          if (own) {
            throw new TRPCError({
              code: "CONFLICT",
              message: `Map "${own.name}" has its own layout, which a template does not change; load a club template into it instead`,
            });
          }
          if (existing.length === 0) {
            // A new map has its own layout (K7b): the template's page and sizes, none of its objects; the
            // template is the row's anchor.
            await tx.courseMap.create({
              data: {
                eventId: ctx.event.id,
                courseId: course.id,
                templateId: template.id,
                layout: json(newLayout()),
                name: course.name,
                kind: "course",
                version: nextObjectVersion(),
              },
            });
            created += 1;
          } else {
            const version = nextObjectVersion();
            await tx.courseMap.updateMany({
              where: { id: { in: existing.map((map) => map.id) } },
              data: { templateId: template.id, version },
            });
            for (const map of existing) sheets.push({ seq: map.seq, version: version.toString() });
            updated += existing.length;
          }
        }
        return { created, updated, sheets };
      });
    }),

  listClub: coursesViewProcedure.query(async ({ ctx }) => {
    const templates = await ctx.db.clubMapTemplate.findMany({
      orderBy: [{ name: "asc" }],
      select: { id: true, name: true, payload: true },
    });
    return templates.map((template) => {
      const payload = z
        .object({
          paper: paperSizeSchema,
          orientation: paperOrientationSchema,
          printScale: z.number().int().positive(),
        })
        .safeParse(template.payload);
      return {
        id: template.id,
        name: template.name,
        paper: payload.success ? payload.data.paper : null,
        orientation: payload.success ? payload.data.orientation : null,
        printScale: payload.success ? payload.data.printScale : null,
      };
    });
  }),

  saveToClub: coursesEditProcedure
    .input(z.object({ templateId: z.number().int().positive(), name: z.string().trim().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const template = await ctx.db.mapTemplate.findFirst({
        where: { seq: input.templateId, eventId: ctx.event.id },
      });
      if (!template) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Map template not found" });
      }
      const payload = {
        paper: template.paper,
        paperWidthMm: template.paperWidthMm,
        paperHeightMm: template.paperHeightMm,
        orientation: template.orientation,
        printScale: template.printScale,
        settings: template.settings,
        objects: template.objects,
      };
      try {
        return await ctx.db.clubMapTemplate.create({
          data: {
            name: input.name,
            payload: json(payload),
            uploadedBy: ctx.user?.id,
          },
          select: { id: true, name: true },
        });
      } catch (error) {
        templateConflict(error, input.name);
      }
    }),

  loadFromClub: coursesEditProcedure
    .input(
      z.object({
        clubTemplateId: z.coerce.bigint().positive(),
        name: z.string().trim().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const source = await ctx.db.clubMapTemplate.findUnique({
        where: { id: input.clubTemplateId },
      });
      if (!source) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Club map template not found",
        });
      }
      const payload = z
        .object({
          paper: paperSizeSchema,
          paperWidthMm: z.number().nullable(),
          paperHeightMm: z.number().nullable(),
          orientation: paperOrientationSchema,
          printScale: z.number().int().positive(),
          settings: mapTemplateSettingsSchema,
          objects: z.array(courseMapObjectSchema),
        })
        .parse(source.payload);
      // Every layout object is page-anchored (F12 stripped the map-anchored
      // ones from club payloads), so the template loads whole.
      try {
        const template = parseTemplate(
          await ctx.db.$transaction(async (tx) => {
            const row = await tx.mapTemplate.create({
              data: {
                eventId: ctx.event.id,
                name: input.name,
                paper: payload.paper,
                paperWidthMm: payload.paperWidthMm,
                paperHeightMm: payload.paperHeightMm,
                orientation: payload.orientation,
                printScale: payload.printScale,
                settings: json(payload.settings),
                objects: json(payload.objects),
                version: nextObjectVersion(),
              },
            });
            return syncTemplateKey(tx, row.id);
          }),
        );
        return { template };
      } catch (error) {
        templateConflict(error, input.name);
      }
    }),

  deleteClub: coursesEditProcedure
    .input(z.object({ id: z.coerce.bigint().positive() }))
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.db.clubMapTemplate.deleteMany({
        where: { id: input.id },
      });
      if (result.count === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Club map template not found",
        });
      }
      return { ok: true as const };
    }),
});

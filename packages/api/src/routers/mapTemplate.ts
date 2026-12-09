import { TRPCError } from "@trpc/server";
import {
  courseMapObjectSchema,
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
import { afterTemplateDeleted, layoutOnPage, syncTemplateKey } from "../course-maps/auto-sheets.js";
import { nextObjectVersion } from "../course-objects.js";
import { baseVersionSchema, versionConflict } from "../version-conflict.js";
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

/** Lock a template row and return its token; null when it is gone. */
async function lockTemplateVersion(db: Prisma.TransactionClient, id: string): Promise<bigint | null> {
  const rows = await db.$queryRaw<{ version: bigint }[]>`
    SELECT "version" FROM "oxygen"."map_templates" WHERE "id" = ${id}::uuid FOR UPDATE`;
  return rows[0]?.version ?? null;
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
    .mutation(async ({ ctx, input }) => {
      try {
        return parseTemplate(
          await ctx.db.$transaction(async (tx) => {
            const row = await tx.mapTemplate.create({
              data: {
                eventId: ctx.event.id,
                name: input.name,
                paper: input.paper,
                paperWidthMm: input.paperWidthMm,
                paperHeightMm: input.paperHeightMm,
                orientation: input.orientation,
                printScale: input.printScale,
                settings: json(input.settings),
                objects: json(input.objects),
                version: nextObjectVersion(),
              },
            });
            return syncTemplateKey(tx, row.id);
          }),
        );
      } catch (error) {
        templateConflict(error, input.name);
      }
    }),

  update: coursesEditProcedure
    .input(
      z
        .object({
          id: z.number().int().positive(),
          ...templateFields,
          /** The `version` the client edits from (docs/course-layout.md §2); omitted: last writer wins. */
          baseVersion: baseVersionSchema,
        })
        .partial()
        .required({ id: true }),
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.db.mapTemplate.findFirst({
        where: { eventId: ctx.event.id, seq: input.id },
      });
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Map template not found" });
      }
      const { id: _publicId, settings, objects, baseVersion, ...fields } = input;
      void _publicId;
      try {
        const row = await ctx.db.$transaction(async (tx) => {
          const version = await lockTemplateVersion(tx, existing.id);
          if (baseVersion !== undefined && version !== null && version !== BigInt(baseVersion)) {
            const now = await tx.mapTemplate.findUniqueOrThrow({ where: { id: existing.id } });
            throw versionConflict({ kind: "template", id: now.seq, version: now.version.toString(), current: parseTemplate(now), differing: null });
          }
          await tx.mapTemplate.update({
            where: { id: existing.id },
            data: {
              ...fields,
              ...(settings === undefined ? {} : { settings: json(settings) }),
              ...(objects === undefined ? {} : { objects: json(objects) }),
              version: nextObjectVersion(),
            },
          });
          return syncTemplateKey(tx, existing.id);
        });
        return parseTemplate(row);
      } catch (error) {
        templateConflict(error, input.name ?? existing.name);
      }
    }),

  duplicate: coursesEditProcedure
    .input(z.object({ id: z.number().int().positive(), name: z.string().trim().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const source = await ctx.db.mapTemplate.findFirst({
        where: { seq: input.id, eventId: ctx.event.id },
      });
      if (!source) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Map template not found" });
      }
      try {
        // A copy shares its source's key, so it is that key's extra template
        // (docs/course-layout.md §5 "Extra templates").
        return parseTemplate(
          await ctx.db.$transaction(async (tx) => {
            const row = await tx.mapTemplate.create({
              data: {
                eventId: ctx.event.id,
                name: input.name,
                paper: source.paper,
                paperWidthMm: source.paperWidthMm,
                paperHeightMm: source.paperHeightMm,
                orientation: source.orientation,
                printScale: source.printScale,
                settings: json(source.settings),
                objects: json(source.objects),
                version: nextObjectVersion(),
              },
            });
            return syncTemplateKey(tx, row.id);
          }),
        );
      } catch (error) {
        templateConflict(error, input.name);
      }
    }),

  delete: coursesEditProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.$transaction(async (tx) => {
        const row = await tx.mapTemplate.findFirst({ where: { seq: input.id, eventId: ctx.event.id } });
        if (!row) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Map template not found" });
        }
        await tx.mapTemplate.delete({ where: { id: row.id } });
        await afterTemplateDeleted(tx, ctx.event.id, row.autoKey, row.isExtra);
      });
      return { ok: true as const };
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
      });
      /** The course sheets this wrote and their new tokens (the editor's own chain, docs/course-editor.md §3). */
      const sheets: { seq: number; version: string }[] = [];
      if (courses.length !== new Set(input.courseIds).size) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "One or more courses were not found",
        });
      }
      return ctx.db.$transaction(async (tx) => {
        let created = 0;
        let updated = 0;
        for (const course of courses) {
          // The course's own sheets; class sheets keep their class's template (docs/course-layout.md §6).
          const existing = await tx.courseMap.findMany({
            where: { eventId: ctx.event.id, courseId: course.id, classId: null },
            select: { id: true, seq: true },
          });
          if (existing.length === 0) {
            // A new map has its own layout (K7b): the template's page and sizes, none of its objects; the
            // template is the row's anchor.
            await tx.courseMap.create({
              data: {
                eventId: ctx.event.id,
                courseId: course.id,
                templateId: template.id,
                layout: json(layoutOnPage(template, "course")),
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

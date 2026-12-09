/**
 * `clubTemplate`: the club's page template library (slice K, K8a; docs/course-layout.md §9; research
 * 11-layout-model §4). Any signed-in user reads and edits it, as the club's maps (`clubMap`): there is no
 * event in these calls. Cloud-owned (`clubTemplate.` in `CLOUD_OWNED_PREFIXES`): a venue box forwards every
 * write and has no library of its own.
 *
 * Loading a template into a map and saving a map as one are `layout.loadTemplate` / `layout.saveAsTemplate`
 * (K8b); the old library's `mapTemplate.listClub` / `saveToClub` / `loadFromClub` / `deleteClub` stay on
 * `club_map_templates` until K17.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { pageTemplateSchema, templateRefSchema, type ClubTemplateItem, type PageTemplate } from "@oxygen/shared";
import { router, authedProcedure } from "../trpc.js";
import { prisma } from "../db.js";
import { Prisma } from "../generated/prisma/client.js";
import { clubTemplateItem, findClubTemplate, listClubTemplates, notClubGraphics, templateGraphicIds } from "../club-templates.js";

const nameSchema = z.string().trim().min(1).max(120);
/** More objects than any page holds; keeps one row from growing without bound. */
const MAX_TEMPLATE_OBJECTS = 500;
const templateSchema = pageTemplateSchema.refine((t) => t.objects.length <= MAX_TEMPLATE_OBJECTS, { message: `A template holds at most ${MAX_TEMPLATE_OBJECTS} objects` });

const json = (value: unknown) => value as Prisma.InputJsonValue;

function nameConflict(error: unknown, name: string): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw new TRPCError({ code: "CONFLICT", message: `A template named "${name}" already exists` });
  }
  throw error;
}

/** A stored template's images are club graphics: an event's graphic, or an id that names none, is refused. */
async function requireClubGraphics(template: PageTemplate): Promise<void> {
  const bad = await notClubGraphics(prisma(), templateGraphicIds(template));
  if (bad.length > 0) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `A template's images must be club graphics; not one: ${bad.join(", ")}` });
  }
}

function itemOrThrow(row: Parameters<typeof clubTemplateItem>[0]): ClubTemplateItem {
  const item = clubTemplateItem(row);
  if (!item) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The stored template does not parse" });
  return item;
}

const notFound = () => new TRPCError({ code: "NOT_FOUND", message: "Template not found" });

export const clubTemplateRouter = router({
  /** The library: the club's templates by name, the old club templates not yet converted, the built-ins. */
  list: authedProcedure.query(() => listClubTemplates(prisma())),

  create: authedProcedure
    .input(z.object({ name: nameSchema, template: templateSchema }))
    .mutation(async ({ ctx, input }) => {
      await requireClubGraphics(input.template);
      try {
        const row = await prisma().clubPageTemplate.create({ data: { name: input.name, payload: json(input.template), createdBy: ctx.user?.id ?? null } });
        return { template: itemOrThrow(row) };
      } catch (error) {
        nameConflict(error, input.name);
      }
    }),

  /** The name, the template or both. Last writer wins: the library has no version token. */
  update: authedProcedure
    .input(z.object({ id: z.string().uuid(), name: nameSchema.optional(), template: templateSchema.optional() }).refine((v) => v.name !== undefined || v.template !== undefined, { message: "Nothing to change" }))
    .mutation(async ({ input }) => {
      if (input.template) await requireClubGraphics(input.template);
      try {
        const row = await prisma().clubPageTemplate.update({
          where: { id: input.id },
          data: { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.template ? { payload: json(input.template) } : {}) },
        });
        return { template: itemOrThrow(row) };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") throw notFound();
        nameConflict(error, input.name ?? "");
      }
    }),

  /**
   * A new club template from any template of the list. From an old row, an image that is not a club graphic
   * (an event's, or one that is gone) is left out and counted: the copy must not carry into other events an
   * id they cannot read, and nothing here may copy an event's graphic for a caller who holds no grant on it.
   */
  duplicate: authedProcedure
    .input(z.object({ from: templateRefSchema, name: nameSchema }))
    .mutation(async ({ ctx, input }) => {
      const source = await findClubTemplate(prisma(), input.from);
      if (!source) throw notFound();
      const bad = new Set(await notClubGraphics(prisma(), templateGraphicIds(source.template)));
      const objects = source.template.objects.filter((o) => !(o.kind === "image" && bad.has(o.graphicId)));
      const template: PageTemplate = { ...source.template, objects };
      try {
        const row = await prisma().clubPageTemplate.create({ data: { name: input.name, payload: json(template), createdBy: ctx.user?.id ?? null } });
        return { template: itemOrThrow(row), skippedImages: source.template.objects.length - objects.length };
      } catch (error) {
        nameConflict(error, input.name);
      }
    }),

  /**
   * Removes a club template, or an old one that has not been converted. A converted template takes the old
   * row it came from with it, so the old one does not come back into the list. A built-in cannot be named.
   */
  remove: authedProcedure
    .input(z.object({ ref: z.discriminatedUnion("source", [templateRefSchema.options[0], templateRefSchema.options[1]]) }))
    .mutation(async ({ input }) => {
      const { ref } = input;
      await prisma().$transaction(async (tx) => {
        if (ref.source === "club") {
          const row = await tx.clubPageTemplate.findUnique({ where: { id: ref.id }, select: { legacyId: true } });
          if (!row) throw notFound();
          await tx.clubPageTemplate.delete({ where: { id: ref.id } });
          if (row.legacyId !== null) await tx.clubMapTemplate.deleteMany({ where: { id: row.legacyId } });
          return;
        }
        const id = BigInt(ref.id);
        if (await tx.clubPageTemplate.findUnique({ where: { legacyId: id }, select: { id: true } })) throw notFound();
        const gone = await tx.clubMapTemplate.deleteMany({ where: { id } });
        if (gone.count === 0) throw notFound();
      });
      return { ok: true as const };
    }),
});

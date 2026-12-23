/**
 * `clubTemplate`: the club's page template library (slice K, K8a; docs/course-layout.md §9; research
 * 11-layout-model §4). Any signed-in user reads and edits it, as the club's maps (`clubMap`): there is no
 * event in these calls. Cloud-owned (`clubTemplate.` in `CLOUD_OWNED_MUTATION_PREFIXES`): a venue box has no
 * library of its own and forwards every write, and the cloud refuses a forwarded one (`clubWriteProcedure`):
 * the library is changed on the cloud, by a person signed in there.
 *
 * Loading a template into a map and saving a map as one are `layout.loadTemplate` / `layout.saveAsTemplate`
 * (K8b). The old library's four procedures on `club_map_templates` are gone (K17a); an old row is still listed
 * and read here until it is converted (docs/course-layout.md §9).
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { templateRefSchema, type ClubTemplateItem, type PageTemplate } from "@oxygen/shared";
import { router, authedProcedure } from "../trpc.js";
import { prisma } from "../db.js";
import { Prisma } from "../generated/prisma/client.js";
import { graphicVersion } from "../course-maps/graphics.js";
import { clubTemplateItem, findClubTemplate, listClubTemplates, notClubGraphics, storedTemplateSchema, templateGraphicIds, templateNameSchema } from "../club-templates.js";

// The bounds of a template a caller sends and of its name are the library's own (`club-templates.ts`): the
// conversion of the old templates (K16b) keeps the name's, and converts a template that reads whatever its size.
export { storedTemplateSchema, templateNameSchema };

/**
 * A write of the library: a signed-in user, not a venue box. A forwarded call carries the box's credentials
 * and no person (`ctx.nodeForward`), and `authedProcedure` admits it with or without a lease; with sign-in off
 * at the box that is any device on its network. The club's library is not a box's to change.
 */
const clubWriteProcedure = authedProcedure.use(({ ctx, next }) => {
  if (!ctx.user && ctx.nodeForward) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Do this on the cloud: a venue box may not change the club's templates" });
  }
  return next();
});

const json = (value: unknown) => value as Prisma.InputJsonValue;

export function nameConflict(error: unknown, name: string): never {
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
  list: authedProcedure
    .meta({
      mcp: {
        summary: "Lists the club's page templates for printed maps, and the built-in ones",
        description: "layout.loadTemplate puts one on a map; `ref` says which.",
        risk: "read",
      },
    })
    .query(() => listClubTemplates(prisma())),

  /**
   * The club's graphics by id, for the cards of the club's page (K10a): the id and the bytes' version, which
   * keys `GET /api/club/graphics/:id/thumb.png`. The version is `graphics.list`'s: the byte count and the time
   * of the last change, so a member reads those two of every club graphic. No name, pixel size or bytes, no
   * event's graphic, and nothing is written: `graphics.list` sizes unsized rows as it reads, and this query is
   * asked without an event.
   */
  graphics: authedProcedure
    .meta({ mcp: { hidden: "Tells the web client which images it can show on the templates' cards." } }).query(async (): Promise<{ id: number; version: string }[]> => {
    const rows = await prisma().graphic.findMany({ where: { eventId: null }, orderBy: { id: "asc" }, select: { id: true, sizeBytes: true, updatedAt: true } });
    return rows.map((row) => ({ id: Number(row.id), version: graphicVersion(row) }));
  }),

  create: clubWriteProcedure
    .meta({
      mcp: {
        summary: "Adds a page template for printed maps to the club's library",
        description: "Easier made from a map that looks right: layout.saveAsTemplate. Its images must be club images. A name can be used once.",
        risk: "destructive",
        preview: { op: "clubTemplate.list", fields: ["ref", "name", "paper", "updatedAt"] },
      },
    })
    .input(z.object({ name: templateNameSchema.describe("Its name"), template: storedTemplateSchema.describe("The page") }))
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
  update: clubWriteProcedure
    .meta({
      mcp: {
        summary: "Changes the name or the content of a page template of the club's library",
        description: "Maps that it was put on before stay as they are. The whole template is sent, as clubTemplate.list answers it.",
        risk: "destructive",
        preview: { op: "clubTemplate.list", fields: ["ref", "name", "paper", "updatedAt"] },
      },
    })
    .input(z.object({ id: z.string().uuid().describe("The template, by the id of a club ref"), name: templateNameSchema.describe("Its new name").optional(), template: storedTemplateSchema.describe("The whole page, in place of the old").optional() }).refine((v) => v.name !== undefined || v.template !== undefined, { message: "Nothing to change" }))
    .mutation(async ({ input }) => {
      if (input.template) await requireClubGraphics(input.template);
      try {
        // In one transaction: a row whose stored payload does not parse is refused whole, not renamed and then answered as an error.
        return await prisma().$transaction(async (tx) => {
          const row = await tx.clubPageTemplate.update({
            where: { id: input.id },
            data: { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.template ? { payload: json(input.template) } : {}) },
          });
          return { template: itemOrThrow(row) };
        });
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
  duplicate: clubWriteProcedure
    .meta({
      mcp: {
        summary: "Makes a new page template in the club's library as a copy of another, or of a built-in one",
        description: "skippedImages counts images of an old template that are no club images and were left out.",
        risk: "destructive",
        preview: { op: "clubTemplate.list", fields: ["ref", "name", "paper", "updatedAt"] },
      },
    })
    .input(z.object({ from: templateRefSchema.describe("The template to copy, by its ref in clubTemplate.list"), name: templateNameSchema.describe("The copy's name") }))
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
  remove: clubWriteProcedure
    .meta({
      mcp: {
        summary: "Deletes a page template from the club's library",
        description: "Maps that it was put on stay as they are. Nothing brings it back.",
        risk: "destructive",
        preview: { op: "clubTemplate.list", fields: ["ref", "name", "paper", "updatedAt"] },
      },
    })
    .input(z.object({ ref: z.discriminatedUnion("source", [templateRefSchema.options[0], templateRefSchema.options[1]]).describe("The template, by its ref in clubTemplate.list; a built-in one stays") }))
    .mutation(async ({ input }) => {
      const { ref } = input;
      await prisma().$transaction(async (tx) => {
        if (ref.source === "club") {
          const row = await tx.clubPageTemplate.findUnique({ where: { id: ref.id }, select: { legacyId: true } });
          // `deleteMany` and its count: a second remove of the same row finds none, where `delete` would throw.
          const gone = await tx.clubPageTemplate.deleteMany({ where: { id: ref.id } });
          if (!row || gone.count === 0) throw notFound();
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

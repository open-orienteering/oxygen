import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  MAX_GRAPHIC_UPLOAD_BYTES,
  graphicPixelSize,
  graphicVersion,
  prepareGraphicUpload,
} from "../course-maps/graphics.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { printGate } from "../course-maps/print-worker-host.js";
import {
  coursesEditProcedure,
  coursesViewProcedure,
  router,
  assertMayChangeShared,
} from "../trpc.js";

export interface GraphicListItem {
  id: number;
  name: string;
  mime: string;
  sizeBytes: number;
  /** Pixel size (J2): a PNG's own, an SVG's viewBox at 4096 px on its longer side; null when unreadable. */
  widthPx: number | null;
  heightPx: number | null;
  /** True for club-library graphics shared across events. */
  club: boolean;
  /**
   * The bytes' version for content-keyed URLs (`thumb.png?v=`): an id's bytes can be replaced
   * (a checkout's import, an id reused after deletes), so a cached thumbnail is keyed by this.
   */
  version: string;
}

const listSelect = {
  id: true,
  name: true,
  mime: true,
  sizeBytes: true,
  widthPx: true,
  heightPx: true,
  eventId: true,
  updatedAt: true,
} as const;

function listItem(row: {
  id: bigint;
  name: string;
  mime: string;
  sizeBytes: number;
  widthPx: number | null;
  heightPx: number | null;
  eventId: bigint | null;
  updatedAt: Date;
}): GraphicListItem {
  return {
    id: Number(row.id),
    name: row.name,
    mime: row.mime,
    sizeBytes: row.sizeBytes,
    // 0 marks a row the backfill could not size: no size.
    widthPx: row.widthPx || null,
    heightPx: row.heightPx || null,
    club: row.eventId === null,
    version: graphicVersion(row),
  };
}

export interface GraphicUses {
  id: number;
  name: string;
  club: boolean;
  /** Printed maps with it among their own objects (or their old template's), by seq. */
  maps: { seq: number; name: string }[];
  /** `courseObject` ids. */
  mapObjects: number[];
  /** `pageObject` ids. */
  pageObjects: number[];
  /** Names of the club's page templates, the old ones not yet converted included. */
  clubTemplates: string[];
  /** How many other events use it; not which. */
  otherEvents: number;
}

/** Everything that names a graphic. An event's own is used in that event alone. */
async function usesOfGraphic(db: PrismaClient, eventId: bigint, id: bigint, club: boolean): Promise<Omit<GraphicUses, "id" | "name" | "club">> {
  // An event's own image is used there alone; the club's anywhere.
  const only = club ? null : eventId;
  const image = `$[*] ? (@.kind == "image" && @.graphicId == ${id})`;
  const rows = await db.$queryRaw<{ kind: "map" | "mapObject" | "pageObject" | "template"; event_id: bigint | null; seq: number; name: string }[]>`
    SELECT 'map' AS kind, m."event_id", m."seq", m."name" FROM "oxygen"."course_maps" m
      LEFT JOIN "oxygen"."map_templates" t ON t."id" = m."template_id" AND m."layout" IS NULL
      WHERE (${only}::bigint IS NULL OR m."event_id" = ${only})
        AND (jsonb_path_exists(COALESCE(m."layout"->'objects', m."objects"), ${image}::jsonpath) OR jsonb_path_exists(t."objects", ${image}::jsonpath))
    UNION ALL SELECT 'mapObject', "event_id", "seq", '' FROM "oxygen"."course_objects"
      WHERE (${only}::bigint IS NULL OR "event_id" = ${only}) AND "kind" = 'image' AND "props"->>'graphicId' = ${String(id)}
    UNION ALL SELECT 'pageObject', "event_id", "seq", '' FROM "oxygen"."page_objects"
      WHERE (${only}::bigint IS NULL OR "event_id" = ${only}) AND jsonb_path_exists("object", ${image}::jsonpath)
    UNION ALL SELECT 'template', NULL, 0, "name" FROM "oxygen"."club_page_templates" WHERE jsonb_path_exists("payload"->'objects', ${image}::jsonpath)
    UNION ALL SELECT 'template', NULL, 0, o."name" FROM "oxygen"."club_map_templates" o WHERE jsonb_path_exists(o."payload"->'objects', ${image}::jsonpath)
      AND NOT EXISTS (SELECT 1 FROM "oxygen"."club_page_templates" n WHERE n."legacy_id" = o."id")
    ORDER BY 1, 3, 4`;
  const here = (kind: string) => rows.filter((row) => row.kind === kind && row.event_id === eventId);
  return {
    maps: here("map").map(({ seq, name }) => ({ seq, name })),
    mapObjects: here("mapObject").map(({ seq }) => seq),
    pageObjects: here("pageObject").map(({ seq }) => seq),
    clubTemplates: rows.filter(({ kind }) => kind === "template").map(({ name }) => name),
    otherEvents: new Set(rows.flatMap((row) => (row.event_id === null || row.event_id === eventId ? [] : [row.event_id]))).size,
  };
}

export const graphicsRouter = router({
  /** Event graphics first, then the shared club library. */
  list: coursesViewProcedure
    .meta({
      mcp: {
        summary: "Lists the uploaded images, the event's own first and then the club library",
        description: "About the files only: name, type and size in pixels. courseObject and courseMap objects refer to one by its id.",
        risk: "read",
      },
    })
    .query(async ({ ctx }): Promise<GraphicListItem[]> => {
    const rows = await ctx.db.graphic.findMany({
      where: { OR: [{ eventId: ctx.event.id }, { eventId: null }] },
      orderBy: [{ eventId: { sort: "desc", nulls: "last" } }, { name: "asc" }],
      select: listSelect,
    });
    // The backfill of rows the migration could not size (SVGs, J2): this query writes, once per
    // row — the size, or 0 × 0 for bytes that cannot be sized, so they are not read again.
    for (const row of rows) {
      if (row.widthPx !== null && row.heightPx !== null) continue;
      const held = await ctx.db.graphic.findUnique({ where: { id: row.id }, select: { data: true } });
      if (!held) continue;
      const size = graphicPixelSize(held.data, row.mime) ?? { widthPx: 0, heightPx: 0 };
      // The row's trigger stamps `updated_at`, so the version moves once: one thumbnail refetch.
      const stamped = await ctx.db.graphic.update({ where: { id: row.id }, data: size, select: { updatedAt: true } });
      row.updatedAt = stamped.updatedAt;
      row.widthPx = size.widthPx;
      row.heightPx = size.heightPx;
    }
    return rows.map(listItem);
  }),

  upload: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Adds an SVG or PNG image to the event, or to the club library",
        description:
          "Send the file with oxygen_file (purpose graphic) and name it here. An SVG may hold no scripts, outside links or embedded fonts; a large PNG is made smaller. " +
          "The answer's id goes into the image objects of courseObject and courseMap.",
        risk: "write",
        files: { fileDataBase64: { takes: ["svg", "png"], as: "base64" } },
      },
    })
    .input(
      z.object({
        name: z.string().trim().min(1).max(120).describe("What the image is called in the lists"),
        scope: z.enum(["event", "club"]).default("event").describe("event: for this event alone. club: in the shared library, for every event"),
        fileDataBase64: z
          .string()
          .min(1)
          // Base64 inflates ~4/3, so cap the encoded payload accordingly.
          .max(Math.ceil((MAX_GRAPHIC_UPLOAD_BYTES * 4) / 3) + 1024)
          .describe("The image, SVG or PNG, at most 16 MB, in base64"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.scope === "club") assertMayChangeShared(ctx);
      let prepared: Awaited<ReturnType<typeof prepareGraphicUpload>>;
      try {
        // Decoding up to 64 MP, up to three times: through the print gate, as other image work.
        prepared = await printGate(() => prepareGraphicUpload(Buffer.from(input.fileDataBase64, "base64")));
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error ? error.message : "Unsupported graphic",
        });
      }
      const row = await ctx.db.graphic.create({
        data: {
          eventId: input.scope === "club" ? null : ctx.event.id,
          name: input.name,
          mime: prepared.mime,
          data: Uint8Array.from(prepared.data),
          sizeBytes: prepared.data.byteLength,
          widthPx: prepared.widthPx,
          heightPx: prepared.heightPx,
        },
        select: listSelect,
      });
      return listItem(row);
    }),

  /** Copy an event graphic into the shared club library. */
  saveToClub: coursesEditProcedure
    .meta({ mcp: { summary: "Copies an image of the event into the club's library, for all its events", risk: "write" } })
    .input(
      z.object({
        id: z.number().int().positive().describe("The image's id (graphics.list)"),
        name: z.string().trim().min(1).max(120).describe("Its name there; default the one it has").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertMayChangeShared(ctx);
      const source = await ctx.db.graphic.findFirst({
        where: { id: BigInt(input.id), eventId: ctx.event.id },
      });
      if (!source) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Graphic not found" });
      }
      const row = await ctx.db.graphic.create({
        data: {
          eventId: null,
          name: input.name ?? source.name,
          mime: source.mime,
          data: source.data,
          sizeBytes: source.sizeBytes,
          widthPx: source.widthPx,
          heightPx: source.heightPx,
        },
        select: listSelect,
      });
      return listItem(row);
    }),

  usage: coursesViewProcedure
    .meta({ mcp: { summary: "Where an image is used: maps, objects, club templates and how many other events", risk: "read" } })
    .input(z.object({ id: z.number().int().positive().describe("The image's id (graphics.list)") }))
    .query(async ({ ctx, input }): Promise<GraphicUses> => {
      const graphic = await ctx.db.graphic.findFirst({
        where: { id: BigInt(input.id), OR: [{ eventId: ctx.event.id }, { eventId: null }] },
        select: { id: true, name: true, eventId: true },
      });
      if (!graphic) throw new TRPCError({ code: "NOT_FOUND", message: "Graphic not found" });
      return { id: input.id, name: graphic.name, club: graphic.eventId === null, ...(await usesOfGraphic(ctx.db, ctx.event.id, graphic.id, graphic.eventId === null)) };
    }),

  /** Deletes an event graphic, or a club graphic (shared, like club templates). */
  delete: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Deletes an image of the event, or one from the club's library",
        description:
          "It cannot be brought back, and every map that has it loses it; an image of the club may be in other events too.",
        risk: "destructive",
        preview: { op: "graphics.usage" },
      },
    })
    .input(z.object({ id: z.number().int().positive().describe("The image's id (graphics.list)") }))
    .mutation(async ({ ctx, input }) => {
      const own = await ctx.db.graphic.count({ where: { id: BigInt(input.id), eventId: ctx.event.id } });
      if (own === 0) assertMayChangeShared(ctx);
      const result = await ctx.db.graphic.deleteMany({
        where: {
          id: BigInt(input.id),
          OR: [{ eventId: ctx.event.id }, { eventId: null }],
        },
      });
      if (result.count === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Graphic not found" });
      }
      return { ok: true as const };
    }),
});

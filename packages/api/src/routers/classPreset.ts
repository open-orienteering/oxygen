import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { ClubClassPreset } from "@oxygen/shared";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../db.js";
import { authedProcedure, router } from "../trpc.js";

const sexSchema = z.enum(["", "M", "F"]).describe("M, F or empty for both");
const presetFields = {
  name: z.string().trim().min(1).describe("The class's name, such as D21; no other preset has it"),
  sex: sexSchema.optional(),
  lowAge: z.number().int().optional().describe("Youngest age; 0 for none"),
  highAge: z.number().int().optional().describe("Oldest age; 0 for none"),
  classType: z.string().optional().describe("Free text such as Elite, Open or Youth; may be empty"),
  noTiming: z.boolean().optional().describe("Results without times and places"),
  freeStart: z.boolean().optional().describe("The runners start when they like"),
  allowQuickEntry: z.boolean().optional().describe("Entries on the day are open for the class"),
  sortIndex: z.number().int().optional().describe("Place in lists, lowest first"),
};
const idField = z.string().uuid().describe("The preset's id, from classPreset.list");

function conflict(error: unknown, name: string): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Class preset "${name}" already exists`,
    });
  }
  throw error;
}

function toPreset(row: {
  id: string;
  name: string;
  sex: string;
  lowAge: number;
  highAge: number;
  classType: string;
  noTiming: boolean;
  freeStart: boolean;
  allowQuickEntry: boolean;
  sortIndex: number;
  createdAt: Date;
  updatedAt: Date;
}): ClubClassPreset {
  return {
    id: row.id,
    name: row.name,
    sex: row.sex as ClubClassPreset["sex"],
    lowAge: row.lowAge,
    highAge: row.highAge,
    classType: row.classType,
    noTiming: row.noTiming,
    freeStart: row.freeStart,
    allowQuickEntry: row.allowQuickEntry,
    sortIndex: row.sortIndex,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const classPresetRouter = router({
  list: authedProcedure
    .meta({
      mcp: {
        summary: "Lists the club's class presets, from which an event's classes are made",
        description: "They are shared by all events. class.createFromPresets makes classes from them.",
        risk: "read",
      },
    })
    .query(async () => {
    const rows = await prisma().clubClassPreset.findMany({
      orderBy: [{ sortIndex: "asc" }, { name: "asc" }],
    });
    return rows.map(toPreset);
  }),

  create: authedProcedure
    .meta({
      mcp: {
        summary: "Adds a class preset for all of the club's events",
        risk: "destructive",
        preview: { op: "classPreset.list" },
      },
    })
    .input(z.object(presetFields))
    .mutation(async ({ input }) => {
      try {
        const row = await prisma().clubClassPreset.create({
          data: {
            name: input.name,
            sex: input.sex ?? "",
            lowAge: input.lowAge ?? 0,
            highAge: input.highAge ?? 0,
            classType: input.classType ?? "",
            noTiming: input.noTiming ?? false,
            freeStart: input.freeStart ?? false,
            allowQuickEntry: input.allowQuickEntry ?? false,
            sortIndex: input.sortIndex ?? 0,
          },
        });
        return toPreset(row);
      } catch (error) {
        conflict(error, input.name);
      }
    }),

  update: authedProcedure
    .meta({
      mcp: {
        summary: "Changes one of the club's class presets, for all events",
        description: "Only the fields given are changed. Classes already made from it stay as they are.",
        risk: "destructive",
        preview: { op: "classPreset.list" },
      },
    })
    .input(z.object({ id: idField, ...presetFields }).partial().required({ id: true }))
    .mutation(async ({ input }) => {
      const { id, ...fields } = input;
      try {
        const row = await prisma().clubClassPreset.update({
          where: { id },
          data: fields,
        });
        return toPreset(row);
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2025"
        ) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Class preset ${id} not found`,
          });
        }
        conflict(error, input.name ?? id);
      }
    }),

  delete: authedProcedure
    .meta({
      mcp: {
        summary: "Deletes one of the club's class presets, for all events",
        description: "Classes already made from it stay.",
        risk: "destructive",
        preview: { op: "classPreset.list" },
      },
    })
    .input(z.object({ id: idField }))
    .mutation(async ({ input }) => {
      try {
        await prisma().clubClassPreset.delete({ where: { id: input.id } });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2025"
        ) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Class preset ${input.id} not found`,
          });
        }
        throw error;
      }
      return { ok: true as const };
    }),
});

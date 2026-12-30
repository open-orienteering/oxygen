/**
 * Templates by key and sheets (docs/course-layout.md §5–§6; research 08
 * §4.4, §4.6, §6 `layout.autoSheets`). Layout data is cloud-owned and not
 * journaled (08 §4.8). Class print overrides are retired (slice K, K14):
 * nothing sets one (the refusing procedure went with K17a), `classOverrides`
 * still reads what is stored, and the override columns stay out of
 * `class.upserted` (`referenceJournal.ts`) until they are dropped.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  autoSheets,
  ensureAllControlsSheet,
  MAX_ASSIGNED_CONTROLS,
  MAX_SETTER_GROUPS,
  adoptToSetters,
  assignToSetters,
  type AdoptedSetters,
  type AssignedToSetters,
  moveToSetter,
  recalculateSheet,
  setterMaps,
  type AutoSheetsResult,
  type RecalculatedSheet,
  type SetterMapsResult,
} from "../course-maps/auto-sheets.js";
import { coursesEditProcedure, coursesViewProcedure, router } from "../trpc.js";
import { baseVersionSchema } from "../version-conflict.js";
import { layoutTemplateProcedures } from "./layoutTemplates.js";
import { lockMap } from "./pageObject.js";

/** A map's seq as the movers take it: a number the column can hold, so one beyond it is BAD_REQUEST and not a failed query. */
const seqInput = z.number().int().positive().max(2_147_483_647);

/** "All courses" on a large event creates many sheets in one transaction: more than Prisma's 5 s default. */
const AUTO_SHEETS_TX = { timeout: 60_000, maxWait: 10_000 };

export interface ClassOverrideRow {
  seq: number;
  name: string;
  printScale: number | null;
  /** The `sheet_template_id` template's seq. */
  sheetTemplateSeq: number | null;
  /** The class's own sheets (seqs). */
  sheets: number[];
}

export const layoutRouter = router({
  // `saveAsTemplate`, `loadTemplate` (K8b; docs/course-layout.md §9).
  ...layoutTemplateProcedures,
  /**
   * Ensure a course's first map, made with its own layout (K7b;
   * docs/course-layout.md §6 "A new map's layout"), and its part maps
   * (`autoSheets`; no class sheets since K14); without `courseId`,
   * every course of the event (Export ▾ "all courses"). `allControls: true` also
   * ensures the event's all-controls sheet (`ensureAllControlsSheet`);
   * alone (`{ allControls: true }`) it runs only that part. Idempotent.
   */
  autoSheets: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Makes the printed maps that a course lacks, one for each part between map exchanges",
        description:
          "Changes none that is there. A new map gets the paper and scale that most of the event's course maps have (the first: A4 at the map's scale), turned the way that fits best, but not made to fit: `validation` in courseMap.list says what falls outside.",
        risk: "write",
      },
    })
    .input(z.object({
      courseId: z.number().int().positive().describe("The course's number; every course when both fields are left out").optional(),
      allControls: z.boolean().describe("Also the map of all controls; that one only, when there is no courseId").optional(),
    }))
    .mutation(async ({ ctx, input }): Promise<AutoSheetsResult> => {
      const onlyAllControls = input.allControls === true && input.courseId === undefined;
      const courses = onlyAllControls
        ? []
        : await ctx.db.course.findMany({
            // Every course is every root and plain course: a variant prints on its root's sheets (F8); asked by seq, `autoSheets` sends it there.
            where: { eventId: ctx.event.id, removed: false, ...(input.courseId !== undefined ? { seq: input.courseId } : { parentCourseId: null }) },
            select: { id: true },
            orderBy: { seq: "asc" },
          });
      if (input.courseId !== undefined && courses.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
      return ctx.db.$transaction(async (tx) => {
        const out: AutoSheetsResult = { createdSheets: [], createdTemplates: [], courseSheets: [], allControlsSheet: null };
        for (const c of courses) {
          const r = await autoSheets(tx, ctx.event.id, c.id);
          out.createdSheets.push(...r.createdSheets);
          out.createdTemplates.push(...r.createdTemplates);
          out.courseSheets.push(...r.courseSheets);
        }
        if (input.allControls) {
          const a = await ensureAllControlsSheet(tx, ctx.event.id);
          out.allControlsSheet = a.sheet;
          if (a.createdSheet) out.createdSheets.push(a.sheet);
          if (a.createdTemplate !== null && !out.createdTemplates.includes(a.createdTemplate)) out.createdTemplates.push(a.createdTemplate);
        }
        return out;
      }, AUTO_SHEETS_TX);
    }),

  /**
   * Setter maps (docs/course-layout.md §8; 08 §4.6, §6 `layout.setterMaps`):
   * the event's setter sheets replaced by `groups` sheets of geographically
   * grouped controls, each with its own A4 layout fitted to its group (K7b).
   * Regenerating replaces them (edits on the old ones are lost).
   *
   * Setter maps are the event's only (slice K, K11), and the input is strict:
   * a call that names `courseId`, as callers did until K11, is BAD_REQUEST. An
   * input that dropped the unknown key would replace the event's setter maps
   * for a caller that asked for one course's.
   */
  setterMaps: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Makes the maps for those who set out the controls, one per area",
        description:
          "It deletes the setter maps the event has, with all that was changed on them, and makes new ones. layout.assignToSetters moves controls between them afterwards.",
        risk: "write",
      },
    })
    .input(z.object({ groups: z.number().int().min(1).max(MAX_SETTER_GROUPS).describe("How many people set out controls") }).strict())
    .mutation(({ ctx, input }): Promise<SetterMapsResult> =>
      ctx.db.$transaction((tx) => setterMaps(tx, ctx.event.id, { groups: input.groups }), AUTO_SHEETS_TX),
    ),

  /**
   * *Add to nearest setter map* (CRS-002, §8 "Controls added after generation"): each of the event's controls that is
   * in no setter map joins the map whose group centroid is nearest. Windows stay until *Recalculate*. No course and
   * a strict input, as `setterMaps` (K11).
   */
  adoptToSetters: coursesEditProcedure
    .meta({ mcp: { summary: "Puts the controls that are on no setter map on the nearest one", risk: "write" } })
    .input(z.object({}).strict())
    .mutation(({ ctx }): Promise<AdoptedSetters> => ctx.db.$transaction((tx) => adoptToSetters(tx, ctx.event.id), AUTO_SHEETS_TX)),

  /**
   * *Move here* (§8 "Assign to setter maps"; slice K, K19a): the controls named (public ids) leave the event's
   * setter maps that hold them and join the map of their move; `sheet: null` is no setter map (what an undo
   * needs for a control that was in none). One write for any number of controls and maps; windows stay. Strict,
   * as `setterMaps`. A sheet named twice would make the order of the moves decide where a control ends, and a
   * control named twice likewise: both are refused before anything is read.
   */
  assignToSetters: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Moves controls to other setter maps, or off them",
        description:
          "The maps' windows stay: layout.recalculateSheet fits one to its controls.",
        risk: "write",
      },
    })
    .input(
      z
        .object({
          moves: z
            .array(z.object({
              sheet: seqInput.nullable().describe("The setter map's number (seq); null takes them off the setter maps"),
              controls: z.array(z.number().int().positive()).min(1).max(MAX_ASSIGNED_CONTROLS).describe("The controls' ids"),
            }).strict())
            .min(1)
            // Every setter map there can be, and none.
            .max(MAX_SETTER_GROUPS + 1)
            .describe("One entry per setter map that gets controls"),
        })
        .strict()
        .superRefine((input, ctx) => {
          const sheets = input.moves.map((m) => m.sheet);
          if (new Set(sheets).size !== sheets.length) ctx.addIssue({ code: "custom", path: ["moves"], message: "A setter map is named once" });
          const controls = input.moves.flatMap((m) => m.controls);
          if (new Set(controls).size !== controls.length) ctx.addIssue({ code: "custom", path: ["moves"], message: "A control is named once" });
        }),
    )
    .mutation(({ ctx, input }): Promise<AssignedToSetters> =>
      // The generator's time: a mover waits for a Generate that holds the event's setter lock.
      ctx.db.$transaction((tx) => assignToSetters(tx, ctx.event.id, input.moves), AUTO_SHEETS_TX),
    ),

  /** *Move to next setter* (§8): the control (public id) leaves the event's setter map that holds it for `sheet`; windows stay. */
  moveToSetter: coursesEditProcedure
    .meta({ mcp: { summary: "Moves one control from its setter map to another", risk: "write" } })
    .input(z.object({
      controlId: z.number().int().positive().describe("The control's id"),
      sheet: seqInput.describe("The number (seq) of the setter map it goes to"),
    }))
    .mutation(async ({ ctx, input }) =>
      // The generator's time: a mover waits for a Generate that holds the event's setter lock.
      ctx.db.$transaction((tx) => moveToSetter(tx, ctx.event.id, { controlId: input.controlId, sheetSeq: input.sheet }), AUTO_SHEETS_TX),
    ),

  /** *Recalculate* (§6, §8): an all-controls or setter sheet refitted — scale, orientation, centred window, the block's position. */
  recalculateSheet: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Fits the All controls map or a setter map to its controls again: scale, paper turn, window",
        description:
          "For after controls were added or moved. The control description goes back to its standard place, and so does the frame when the paper turns. The objects on it stay.",
        risk: "write",
      },
    })
    .input(z.object({
      sheet: z.number().int().positive().describe("The map's number (seq)"),
      baseVersion: baseVersionSchema.describe("The map's version as you read it").optional(),
    }))
    .mutation(async ({ ctx, input }): Promise<RecalculatedSheet> =>
      ctx.db.$transaction(async (tx) => {
        if (input.baseVersion !== undefined) await lockMap(tx, ctx.event.id, input.sheet, input.baseVersion);
        return recalculateSheet(tx, ctx.event.id, input.sheet);
      }),
    ),

  /** A course's classes with what is stored of their retired print overrides and their old class rows (Export ▾'s class list). */
  classOverrides: coursesViewProcedure
    .meta({ mcp: { summary: "A course's classes with the print settings of their own that old events have", risk: "read" } })
    .input(z.object({ courseId: z.number().int().positive().describe("The course's number") }))
    .query(async ({ ctx, input }): Promise<ClassOverrideRow[]> => {
      const rows = await ctx.db.class.findMany({
        where: { eventId: ctx.event.id, removed: false, course: { seq: input.courseId } },
        select: {
          seq: true,
          name: true,
          printScale: true,
          sheetTemplate: { select: { seq: true } },
          sheets: { select: { seq: true }, orderBy: [{ sortOrder: "asc" }, { seq: "asc" }] },
        },
        orderBy: [{ sortIndex: "asc" }, { seq: "asc" }],
      });
      return rows.map((r) => ({
        seq: r.seq,
        name: r.name,
        printScale: r.printScale,
        sheetTemplateSeq: r.sheetTemplate?.seq ?? null,
        sheets: r.sheets.map((s) => s.seq),
      }));
    }),
});

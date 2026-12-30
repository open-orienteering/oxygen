/**
 * `fieldMark.*` (docs/course-editor.md §9 "Field tasks"; slice L, row L1): controls put out in the forest and
 * collected. Reads need `courses.view`, writes `courses.review` (as a check-off). The writes are cloud-owned
 * (forwarded from a venue box, `@oxygen/shared` `cloud-ownership.ts`), not lease-guarded and not journaled: the
 * marks are made exactly while an event is usually checked out (race morning, after the race).
 */

import { z } from "zod";
import { FIELD_MARKS, FIELD_MARK_VIAS, type FieldMarkState } from "@oxygen/shared";
import { coursesReviewProcedure, coursesViewProcedure, router } from "../trpc.js";
import { currentActorId } from "../auth.js";
import { getControlByCode } from "./control.js";
import { publicControlId } from "../control-id.js";
import { listFieldMarks, setFieldMark } from "../field-marks.js";

const fixSchema = z.object({
  lat: z.number().min(-90).max(90).describe("Degrees north"),
  lng: z.number().min(-180).max(180).describe("Degrees east"),
  accuracyM: z.number().min(0).max(10_000).describe("Metres"),
  distanceM: z.number().min(0).max(100_000).describe("Metres from there to the control"),
});

export const fieldMarkRouter = router({
  /** The state per control, only controls with a mark set, by the control's public id. */
  list: coursesViewProcedure
    .meta({
      mcp: {
        summary: "Which controls have been put out in the forest and which collected, when and by whom",
        description: "Only controls with a mark are listed.",
        risk: "read",
        data: "personal",
      },
    }).query(async ({ ctx }): Promise<{ controls: FieldMarkState[] }> => ({
    controls: await listFieldMarks(ctx.db, ctx.event.id),
  })),

  /**
   * Set or clear one mark. `id` is minted by the device (the outbox's op id): a replay inserts nothing.
   * `at` is when it happened on the device, clamped to [now − 24 h, now + 1 min]. Returns the control's state.
   */
  set: coursesReviewProcedure
    .meta({
      mcp: {
        summary: "Marks a control as put out or as collected, or takes the mark away",
        risk: "write",
        data: "personal",
      },
    })
    .input(z.object({
      id: z.string().uuid().describe("A new UUID that names this change; the same one again changes nothing"),
      controlId: z.number().int().describe("The control, by id in control.list"),
      mark: z.enum(FIELD_MARKS).describe("out: put in the forest. collected: brought back"),
      on: z.boolean().describe("false takes the mark away"),
      at: z.string().datetime({ offset: true }).describe("When it was done, ISO 8601 with the offset; at most a day ago"),
      via: z.enum(FIELD_MARK_VIAS).describe("tap: somebody said so. gps: a phone was there"),
      fix: fixSchema.nullable().describe("Where the phone was; leave it out for tap").optional(),
    }))
    .mutation(async ({ ctx, input }): Promise<FieldMarkState> => {
      const c = await getControlByCode(ctx.db, ctx.event.id, input.controlId);
      return setFieldMark(ctx.db, ctx.event.id, currentActorId(), {
        id: input.id, controlUuid: c.id, publicId: publicControlId(c), mark: input.mark, on: input.on, at: new Date(input.at), via: input.via, fix: input.fix ?? null,
      });
    }),
});

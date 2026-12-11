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
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).max(10_000),
  distanceM: z.number().min(0).max(100_000),
});

export const fieldMarkRouter = router({
  /** The state per control, only controls with a mark set, by the control's public id. */
  list: coursesViewProcedure.query(async ({ ctx }): Promise<{ controls: FieldMarkState[] }> => ({
    controls: await listFieldMarks(ctx.db, ctx.event.id),
  })),

  /**
   * Set or clear one mark. `id` is minted by the device (the outbox's op id): a replay inserts nothing.
   * `at` is when it happened on the device, clamped to [now − 24 h, now + 1 min]. Returns the control's state.
   */
  set: coursesReviewProcedure
    .input(z.object({
      id: z.string().uuid(),
      controlId: z.number().int(),
      mark: z.enum(FIELD_MARKS),
      on: z.boolean(),
      at: z.string().datetime({ offset: true }),
      via: z.enum(FIELD_MARK_VIAS),
      fix: fixSchema.nullable().optional(),
    }))
    .mutation(async ({ ctx, input }): Promise<FieldMarkState> => {
      const c = await getControlByCode(ctx.db, ctx.event.id, input.controlId);
      return setFieldMark(ctx.db, ctx.event.id, currentActorId(), {
        id: input.id, controlUuid: c.id, publicId: publicControlId(c), mark: input.mark, on: input.on, at: new Date(input.at), via: input.via, fix: input.fix ?? null,
      });
    }),
});

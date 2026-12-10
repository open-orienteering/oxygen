import { TRPCError } from "@trpc/server";
import { frozenKindOf, type FrozenRowIds } from "@oxygen/shared";

/**
 * A frozen row (`isFrozenMapRow`) is listed, printed and deletable, and no write changes it: an old class row
 * (`class_id` set; slice K, K14; docs/course-layout.md §6 "Old class rows") or an old setter map of one course
 * (kind `setter` with a course; K11, §8 "Old setter maps of one course"). Checked under the row lock, before
 * the version token. The message names which it is.
 */
export function frozenRow(row: FrozenRowIds): TRPCError {
  const what = frozenKindOf(row) === "setter" ? "old setter map of one course" : "old class layout";
  return new TRPCError({ code: "PRECONDITION_FAILED", message: `This is an ${what}: it can be printed or deleted, not changed` });
}

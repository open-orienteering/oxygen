import { TRPCError } from "@trpc/server";
import { frozenKindOf, type FrozenRowIds } from "@oxygen/shared";

/**
 * A frozen row (`isFrozenMapRow`) is listed, printed and deletable, and no write changes it: an old class row
 * (`class_id` set; slice K, K14; docs/course-layout.md §6 "Old class rows") or an old setter map of one course
 * (kind `setter` with a course; K11, §8 "Old setter maps of one course"). A stale version token
 * gets the same answer: the row's own writers check under the row lock and before the token, a template load
 * before it locks. The message names which it is.
 */
export function frozenRow(row: FrozenRowIds): TRPCError {
  const what = frozenKindOf(row) === "setter" ? "old setter map of one course" : "old class layout";
  return new TRPCError({ code: "PRECONDITION_FAILED", message: `This is an ${what}: it can be printed or deleted, not changed` });
}

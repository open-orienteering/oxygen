/**
 * What Layout mode's sheet parts share (`SheetActions` in the panel, `SetterSection` in the Maps list):
 * the page's write wrappers and the reload after a sheet or template write.
 */

import { trpc, type EventClient } from "../../../lib/trpc";
import type { EditorWrites } from "../../../lib/editor/write-client";

export type Run = <T>(op: () => Promise<T>) => Promise<T | undefined>;
export type Record_ = (undo: () => Promise<unknown>, redo: () => Promise<unknown>) => unknown;

/**
 * *Recalculate* of an all-controls or setter map (F10, §6, §8): refitted on the server, no token sent, queued
 * with the row's own writes and its answer's version adopted. Not an undo entry. One write for the Paper
 * section's button and the distribute view's row (K19c).
 */
export const recalculateSheetWrite = (writes: EditorWrites, client: EventClient, seq: number) =>
  writes.writeRowUnversioned("sheet", seq, () => client.layout.recalculateSheet.mutate({ sheet: seq }));

/**
 * Reload what a sheet or template write changes. `leaving`: the shown row is
 * gone — the reads are only marked stale (the next target's read fetches
 * itself), so the deleted one is not read again before the view moves.
 */
export function useRefresh() {
  const utils = trpc.useUtils();
  return async (leaving = false) => {
    await Promise.all([
      utils.courseMap.list.invalidate(),
      utils.courseMap.resolveSheet.invalidate(undefined, leaving ? { refetchType: "none" } : undefined),
      utils.layout.classOverrides.invalidate(),
    ]);
  };
}

/**
 * The objects' drafts when their list is read again (docs/course-editor.md §7): a finished edit's draft goes, the
 * stored object shows it; one whose gesture is still going stays, or what others changed would snap the drag back.
 */

/** `drafts` without those whose gesture is over; the same map when nothing goes. */
export function draftsAfterList<T>(drafts: ReadonlyMap<number, T>, dragging: (id: number) => boolean): Map<number, T> {
  const kept = [...drafts].filter(([id]) => dragging(id));
  return kept.length === drafts.size ? (drafts as Map<number, T>) : new Map(kept);
}

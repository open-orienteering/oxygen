/**
 * One step of GPS auto-marking over every fix since the last step (docs/course-editor.md §9 "Field tasks",
 * "In the Oxygen app"; `useAutoMark`). Pure: the hook hands it the fixes, the rows and the page's visibility.
 *
 * - The Oxygen app's fixes (`native`) are judged at their own time (no age rule: they may arrive late, in a
 *   burst after a frozen page or a drain); the page's own fixes at `now`, and skipped while the page is hidden.
 * - A control marked by an earlier fix of the batch counts as done for the later ones (the rows only show it
 *   after the write's refetch).
 * - A mark carries the time of the fix that made it.
 */

import { autoStep, type AutoState } from "./auto-mark";
import { markedFor, type FieldRow, type FieldTask } from "./field";
import type { GeolocationFix } from "../geo-watch";

type Pt = { x: number; y: number };

export interface BatchMark {
  id: number;
  at: string;
  fix: { lat: number; lng: number; accuracyM: number; distanceM: number };
}

export interface BatchResult {
  state: AutoState;
  marks: BatchMark[];
  /** The last judged fix was too poor; null when no fix was judged. */
  weak: boolean | null;
  /** The last judged fix had two controls or more within the radius (none is marked); null when none was judged. */
  close: boolean | null;
}

export function autoBatch(prev: AutoState, fixes: readonly GeolocationFix[], rows: readonly FieldRow[], task: Exclude<FieldTask, "check">, mapScale: number, opts: { hidden: boolean; now: number; toPaper: (fix: GeolocationFix) => Pt | null }): BatchResult {
  let state = prev;
  let weak: boolean | null = null;
  let close: boolean | null = null;
  const marks: BatchMark[] = [];
  const made = new Set<number>();
  for (const f of fixes) {
    if (opts.hidden && !f.native) continue;
    const pt = opts.toPaper(f);
    if (!pt) continue;
    const at = f.timestamp ?? opts.now;
    const step = autoStep(
      state,
      { pt, accuracyM: f.accuracy, timestamp: at, speed: f.speed ?? null },
      rows.map((r) => ({ id: r.id, kind: r.kind, pt: r.pt, done: made.has(r.id) || markedFor(r, task) })),
      mapScale,
      f.native ? at : opts.now,
    );
    state = step.state;
    weak = step.weak;
    close = !!step.close;
    if (step.mark) {
      made.add(step.mark.id);
      marks.push({ id: step.mark.id, at: new Date(at).toISOString(), fix: { lat: f.lat, lng: f.lng, accuracyM: Math.round(f.accuracy * 10) / 10, distanceM: step.mark.distanceM } });
    }
  }
  return { state, marks, weak, close };
}

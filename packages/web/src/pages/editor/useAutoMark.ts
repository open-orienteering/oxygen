/**
 * GPS auto-marking in Field mode (docs/course-editor.md §9 "Field tasks", row L4): while placing or collecting,
 * each new fix goes through `autoStep` (`lib/editor/auto-mark.ts`) against the list in scope; a control the
 * setter has stood at is marked at once, with a buzz or beep. Off while the GPS is paused.
 *
 * Every fix counts, not only the newest one React rendered: `takeFixes` hands over all fixes since the last step,
 * in order. The Oxygen app's fixes (docs/system/android-app.md) keep coming with the screen off, may arrive late
 * and in a burst (a frozen page, the drain after a gap), so each is judged at its own time (the age rule does not
 * apply to them) and a mark carries the time of the fix that made it. The page's own fixes are skipped while the
 * page is hidden, as before.
 */

import { useEffect, useRef, useState } from "react";
import { AUTO_START, autoStep, type AutoState } from "../../lib/editor/auto-mark";
import { markedFor, type FieldRow, type FieldTask } from "../../lib/editor/field";
import { signalFieldMark } from "../../lib/editor/field-feedback";
import type { GeolocationFix } from "../../hooks/useGeolocationWatch";

type Pt = { x: number; y: number };

export interface AutoMarkMade {
  id: number;
  at: string;
  fix: { lat: number; lng: number; accuracyM: number; distanceM: number };
}

export function useAutoMark({ active, task, rows, fix, takeFixes, toPaper, mapScale, onMark }: {
  /** Field mode, Place or Collect, allowed to write, GPS not paused. */
  active: boolean;
  task: FieldTask;
  rows: readonly FieldRow[];
  /** The newest fix: a new one runs a step. */
  fix: GeolocationFix | null;
  /** Every fix since the last call, oldest first (`useGeolocationWatch`). */
  takeFixes: () => GeolocationFix[];
  /** A fix on paper (mm), null without a georeference. */
  toPaper: (fix: GeolocationFix) => Pt | null;
  mapScale: number | null;
  onMark: (task: "out" | "collected", made: AutoMarkMade) => void;
}): { weak: boolean } {
  const state = useRef<AutoState>(AUTO_START);
  // Tagged with the task and active flag it was found under, so a new task shows no old "too weak".
  const [weak, setWeak] = useState<{ key: string; on: boolean }>({ key: "", on: false });
  const key = `${task}|${active}`;
  const rowsRef = useRef(rows);
  const onMarkRef = useRef(onMark);
  const toPaperRef = useRef(toPaper);
  const takeRef = useRef(takeFixes);
  // Before the step's effect below (effects run in order), so a fix sees this render's rows and callbacks.
  useEffect(() => { rowsRef.current = rows; onMarkRef.current = onMark; toPaperRef.current = toPaper; takeRef.current = takeFixes; });

  // A new task or a pause starts over.
  useEffect(() => { state.current = AUTO_START; }, [task, active]);

  useEffect(() => {
    const fixes = takeRef.current();
    if (!active || task === "check" || !fix || !mapScale) return;
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    // Marked in this batch: the rows only show them after the write's refetch.
    const madeNow = new Set<number>();
    let weakNow: boolean | null = null;
    for (const f of fixes) {
      if (hidden && !f.native) continue;
      const pt = toPaperRef.current(f);
      if (!pt) continue;
      const at = f.timestamp ?? Date.now();
      const step = autoStep(
        state.current,
        { pt, accuracyM: f.accuracy, timestamp: at, speed: f.speed ?? null },
        rowsRef.current.map((r) => ({ id: r.id, kind: r.kind, pt: r.pt, done: madeNow.has(r.id) || markedFor(r, task) })),
        mapScale,
        f.native ? at : Date.now(),
      );
      state.current = step.state;
      weakNow = step.weak;
      if (step.mark) {
        madeNow.add(step.mark.id);
        signalFieldMark();
        onMarkRef.current(task, {
          id: step.mark.id,
          at: new Date(at).toISOString(),
          fix: { lat: f.lat, lng: f.lng, accuracyM: Math.round(f.accuracy * 10) / 10, distanceM: step.mark.distanceM },
        });
      }
    }
    if (weakNow !== null) setWeak({ key: `${task}|${active}`, on: weakNow });
  }, [active, task, fix, mapScale]);

  return { weak: active && task !== "check" && weak.key === key && weak.on };
}

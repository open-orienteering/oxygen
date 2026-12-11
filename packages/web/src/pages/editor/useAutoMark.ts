/**
 * GPS auto-marking in Field mode (docs/course-editor.md §9 "Field tasks", row L4): while placing or collecting,
 * each new fix goes through `autoStep` (`lib/editor/auto-mark.ts`) against the list in scope; a control the
 * setter has stood at is marked at once, with a buzz or beep. Off while the GPS is paused or the page hidden.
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

export function useAutoMark({ active, task, rows, fix, paperFix, mapScale, onMark }: {
  /** Field mode, Place or Collect, allowed to write, GPS not paused. */
  active: boolean;
  task: FieldTask;
  rows: readonly FieldRow[];
  fix: GeolocationFix | null;
  paperFix: Pt | null;
  mapScale: number | null;
  onMark: (task: "out" | "collected", made: AutoMarkMade) => void;
}): { weak: boolean } {
  const state = useRef<AutoState>(AUTO_START);
  // Tagged with the task and active flag it was found under, so a new task shows no old "too weak".
  const [weak, setWeak] = useState<{ key: string; on: boolean }>({ key: "", on: false });
  const key = `${task}|${active}`;
  const rowsRef = useRef(rows);
  const onMarkRef = useRef(onMark);
  // Before the step's effect below (effects run in order), so a fix sees this render's rows and callback.
  useEffect(() => { rowsRef.current = rows; onMarkRef.current = onMark; });

  // A new task or a pause starts over.
  useEffect(() => { state.current = AUTO_START; }, [task, active]);

  useEffect(() => {
    if (!active || task === "check" || !fix || !paperFix || !mapScale) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const step = autoStep(
      state.current,
      { pt: paperFix, accuracyM: fix.accuracy, timestamp: fix.timestamp ?? Date.now(), speed: fix.speed ?? null },
      rowsRef.current.map((r) => ({ id: r.id, kind: r.kind, pt: r.pt, done: markedFor(r, task) })),
      mapScale,
      Date.now(),
    );
    state.current = step.state;
    setWeak({ key: `${task}|${active}`, on: step.weak });
    if (step.mark) {
      signalFieldMark();
      onMarkRef.current(task, {
        id: step.mark.id,
        at: new Date(fix.timestamp ?? Date.now()).toISOString(),
        fix: { lat: fix.lat, lng: fix.lng, accuracyM: Math.round(fix.accuracy * 10) / 10, distanceM: step.mark.distanceM },
      });
    }
  }, [active, task, fix, paperFix, mapScale]);

  return { weak: active && task !== "check" && weak.key === key && weak.on };
}

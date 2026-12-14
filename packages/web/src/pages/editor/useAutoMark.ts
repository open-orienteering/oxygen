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
import { AUTO_START, type AutoState } from "../../lib/editor/auto-mark";
import { autoBatch, type BatchMark } from "../../lib/editor/auto-batch";
import type { FieldRow, FieldTask } from "../../lib/editor/field";
import { signalFieldMark } from "../../lib/editor/field-feedback";
import type { GeolocationFix } from "../../hooks/useGeolocationWatch";

type Pt = { x: number; y: number };

export type AutoMarkMade = BatchMark;

export function useAutoMark({ active, ready = true, decide = true, task, rows, fix, takeFixes, toPaper, mapScale, onMark }: {
  /** Field mode, Place or Collect, allowed to write, GPS not paused. */
  active: boolean;
  /**
   * The page's data for judging is there: the list in scope (the picked setter map's, not the course's while the
   * setter maps load), the marks. Until then the fixes wait (a reload hands the app's fixes over at once).
   */
  ready?: boolean;
  /**
   * The page marks (default). False while the Oxygen app marks by itself (`useNativeMarks`): the fixes still go
   * through the rule for the card's "too weak" and "two controls this close", but nothing is marked or signalled.
   */
  decide?: boolean;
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
}): { weak: boolean; close: boolean } {
  const state = useRef<AutoState>(AUTO_START);
  // Tagged with the task and active flag it was found under, so a new task shows no old "too weak".
  const [weak, setWeak] = useState<{ key: string; on: boolean }>({ key: "", on: false });
  const [close, setClose] = useState<{ key: string; on: boolean }>({ key: "", on: false });
  const key = `${task}|${active}`;
  const rowsRef = useRef(rows);
  const onMarkRef = useRef(onMark);
  const toPaperRef = useRef(toPaper);
  const takeRef = useRef(takeFixes);
  // Before the step's effect below (effects run in order), so a fix sees this render's rows and callbacks.
  useEffect(() => { rowsRef.current = rows; onMarkRef.current = onMark; toPaperRef.current = toPaper; takeRef.current = takeFixes; });

  // The map's georeference is there (it loads after the fixes on a reload): a step runs when it comes.
  const paperOk = !!fix && !!toPaper(fix);

  // A new task or a pause starts over.
  useEffect(() => { state.current = AUTO_START; }, [task, active]);

  useEffect(() => {
    // Taken also when not marking, so an old batch is never judged later.
    if (!active || task === "check") { takeRef.current(); return; }
    // Not ready yet (the map still loading after a reload): the fixes wait, so a burst the app hands over at once
    // (its fixes from before the reload) is judged when the map is there, not dropped.
    if (!ready || !fix || !mapScale || !toPaperRef.current(fix)) return;
    const fixes = takeRef.current();
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    const r = autoBatch(state.current, fixes, rowsRef.current, task, mapScale, { hidden, now: Date.now(), toPaper: toPaperRef.current });
    state.current = r.state;
    if (r.weak !== null) setWeak({ key: `${task}|${active}`, on: r.weak });
    if (r.close !== null) setClose({ key: `${task}|${active}`, on: r.close });
    if (!decide) return;
    for (const m of r.marks) {
      signalFieldMark(rowsRef.current.find((row) => row.id === m.id)?.code);
      onMarkRef.current(task, m);
    }
  }, [active, ready, decide, task, fix, mapScale, paperOk]);

  const on = active && task !== "check";
  return { weak: on && weak.key === key && weak.on, close: on && close.key === key && close.on };
}

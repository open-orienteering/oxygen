/**
 * Field mode's GPS watch (docs/course-editor.md §9): running while `active`, stopped otherwise and on unmount;
 * resilient (row L3: restarts after a timeout, pauses while the page is hidden). Inside the Oxygen app
 * (docs/system/android-app.md) placing and collecting take the app's GPS instead, which keeps going with the
 * screen off; checking stays on the page's own GPS (the user's pick, 2026-12-12: the app's GPS only while placing
 * or collecting).
 *
 * In the app (the review of 2026-12-13):
 * - **Only a tap starts the app's GPS.** A page that opens (or reloads) with Place or Collect kept from before takes
 *   up a GPS that already runs (`resume`) and never starts a stopped one: `tap()` (the task picker) or `restart()`
 *   (Start GPS) does.
 * - **A tap on Place or Collect starts it again** after the app stopped it (`restart`): picking the task it already
 *   has changes nothing the effect sees.
 * - **It stops when the work is done**: every control in scope done for the task (`FIELD_DONE_STOP_MS` later, so an
 *   undo keeps it), or no GPS mark and no touch on the page for `FIELD_IDLE_STOP_MS`. `stopped` says why.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useGeolocationWatch } from "../../hooks/useGeolocationWatch";
import type { FieldTask } from "../../lib/editor/field";

/** Everything in scope done for the task: the app's GPS stops this long after. */
export const FIELD_DONE_STOP_MS = 60_000;
/** No GPS mark and no touch for this long: the app's GPS stops (the app's own away and idle stops are 30 min too). */
export const FIELD_IDLE_STOP_MS = 30 * 60_000;
/** Moving this far (m) from where the setter was last at work counts as work for the idle stop. */
export const FIELD_MOVED_M = 50;

export type FieldGpsStopped = "done" | "idle" | null;

export function useFieldFix(active: boolean, task: FieldTask) {
  const geo = useGeolocationWatch({ resilient: true, native: task !== "check" });
  const { start, stop, native, watching } = geo;
  /** A tap on Place or Collect in this page: from then on the app's GPS may be started, not only taken up. */
  const tapped = useRef(false);
  const [stopped, setStopped] = useState<FieldGpsStopped>(null);
  // `native` is in the list: a new task can swap the watch, and the new one must be started.
  useEffect(() => {
    if (active) start(native && !tapped.current ? { resume: true } : undefined);
    else {
      stop();
      // Leaving Field mode: coming back takes up a running GPS only, like opening the page.
      tapped.current = false;
    }
  }, [active, start, stop, native]);

  /** The task picker's tap (before the task changes): the start that follows may start the app's GPS. */
  const tap = useCallback(() => { tapped.current = true; setStopped(null); }, []);
  /** Start GPS, or a tap on Place / Collect while already on one: starts the app's GPS again after it stopped. */
  const restart = useCallback(() => { tapped.current = true; setStopped(null); if (active && native) start(); }, [active, native, start]);
  /** The page stops the app's GPS itself (`useFieldGpsStop`), saying why. */
  const stopFor = useCallback((why: Exclude<FieldGpsStopped, null>) => { stop(); setStopped(why); }, [stop]);

  return { ...geo, tap, restart, stopFor, stopped: watching ? null : stopped };
}

/**
 * The page's own stops of the app's GPS (see above): `appGps` is the app's GPS wanted for Place or Collect;
 * `activity()` is a sign the setter is at work (a GPS mark, standing at a control); a touch on the page counts too.
 */
export function useFieldGpsStop({ appGps, watching, allDone, stopFor, fix }: {
  appGps: boolean;
  watching: boolean;
  allDone: boolean;
  stopFor: (why: "done" | "idle") => void;
  /** The newest fix: moving more than `FIELD_MOVED_M` from where the setter was last at work counts as work. */
  fix?: { lat: number; lng: number } | null;
}) {
  useEffect(() => {
    if (!appGps || !watching || !allDone) return;
    const t = setTimeout(() => stopFor("done"), FIELD_DONE_STOP_MS);
    return () => clearTimeout(t);
  }, [appGps, watching, allDone, stopFor]);

  const lastActive = useRef(0);
  const activeAt = useRef<{ lat: number; lng: number } | null>(null);
  const activity = useCallback(() => { lastActive.current = Date.now(); activeAt.current = null; }, []);
  // A long leg or a drive between controls with the phone in the pocket is still work.
  useEffect(() => {
    if (!fix) return;
    const at = activeAt.current;
    if (!at) { activeAt.current = { lat: fix.lat, lng: fix.lng }; return; }
    const dy = (fix.lat - at.lat) * 111_320;
    const dx = (fix.lng - at.lng) * 111_320 * Math.cos((at.lat * Math.PI) / 180);
    if (Math.hypot(dx, dy) > FIELD_MOVED_M) { lastActive.current = Date.now(); activeAt.current = { lat: fix.lat, lng: fix.lng }; }
  }, [fix]);
  useEffect(() => {
    if (!appGps || !watching) return;
    lastActive.current = Date.now();
    const onTouch = () => { lastActive.current = Date.now(); };
    document.addEventListener("pointerdown", onTouch, { passive: true });
    const timer = setInterval(() => {
      if (Date.now() - lastActive.current >= FIELD_IDLE_STOP_MS) stopFor("idle");
    }, 30_000);
    return () => { document.removeEventListener("pointerdown", onTouch); clearInterval(timer); };
  }, [appGps, watching, stopFor]);
  return { activity };
}

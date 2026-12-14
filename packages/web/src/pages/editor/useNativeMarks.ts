/**
 * Marking in the Oxygen app (docs/system/android-app.md "Marking in the app"; `lib/native-marks.ts`): hands the app
 * the controls of the task (`mark.targets`) and keeps what it answers (`mark.state`). While the app decides, the page
 * does not mark (its rule still runs for the card's "too weak" and "two controls this close"), and the app's marks
 * show through the page's overlay until they are on the server.
 *
 * In a browser, or with an app older than 0.2 (no answer within `NATIVE_ACK_MS`), the page marks as before.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { nativeChannel, type NativeChannel, type NativeMark, type NativeMarkTask, type ToApp } from "../../lib/native-bridge";
import { NATIVE_ACK_MS, appMarkCounts, buildTargets, newMarks, newlySent, seenOf } from "../../lib/native-marks";
import type { FieldRow } from "../../lib/editor/field";

type Pt = { x: number; y: number };
type LatLng = { lat: number; lng: number };

export interface NativeMarks {
  /** The page knows who decides (the app answered, or it did not in time); until then GPS fixes wait. */
  settled: boolean;
  /** The app marks; the page does not. */
  deciding: boolean;
  /** The app's marks kept for this event (pending ones are shown through the overlay). */
  marks: NativeMark[];
  /** `expired`: the app's own send hit the sign-in; the marks wait for the page's sign-in. */
  auth: "ok" | "expired" | null;
  counts: { pending: number; failed: number };
}

const NONE: NativeMark[] = [];

export function useNativeMarks({ enabled, event, task, scope, rows, toGeo, watching, onSent, onNew }: {
  /** In the app, Field mode, allowed to mark, marks kept on this server, the list and its marks loaded. */
  enabled: boolean;
  event: string;
  /** null: Check (the app marks nothing). */
  task: NativeMarkTask | null;
  /** The list in scope (`course:<id>` or `setter:<seq>`): a change starts the app's rule over. */
  scope: string;
  rows: readonly FieldRow[];
  toGeo: (pt: Pt) => LatLng | null;
  /** The app's GPS runs for the page: a new run gets the targets again. */
  watching: boolean;
  /** Marks the app got onto the server (this event's): the page reads the marks again. */
  onSent: () => void;
  /** Marks the app made since the last state (this event's; the setter is at work). */
  onNew: () => void;
}): NativeMarks {
  const [channel] = useState<NativeChannel | null>(() => nativeChannel());
  const on = enabled && !!channel;
  // `fresh`: the app has answered targets of this run (their `rev`), not only a state left over from before (another
  // event, a GPS run that ended): only then does the app decide. It holds until the next run.
  const [answer, setAnswer] = useState<{ fresh: boolean; deciding: boolean; auth: "ok" | "expired" | null; marks: NativeMark[] } | null>(null);
  const [late, setLate] = useState(false);
  const [poke, setPoke] = useState(0);
  const rev = useRef(0);
  const lastMarks = useRef<NativeMark[] | null>(null);
  const posted = useRef(false);
  const cb = useRef({ onSent, onNew });
  useEffect(() => { cb.current = { onSent, onNew }; });

  const marks = answer?.marks ?? NONE;
  const want = on && watching && task !== null;

  // `seen` grows once the rows show the app's marks (`seenOf`); it starts over with the event.
  const seenRef = useRef({ event, seen: 0, shown: new Set<string>() });
  if (seenRef.current.event !== event) seenRef.current = { event, seen: 0, shown: new Set<string>() };
  const seen = useMemo(() => {
    const s = seenRef.current;
    s.seen = seenOf(marks, event, s.seen, rows, s.shown);
    return s.seen;
  }, [marks, event, rows]);

  // A new run of the app's marking (the GPS on, a task picked, another event): the next answer decides again.
  useEffect(() => {
    if (!want) return;
    setLate(false);
    setAnswer((a) => (a && a.fresh ? { ...a, fresh: false } : a));
  }, [want, event]);

  // The message's content without `rev`: posted again only when it changes (or on a poke).
  const body = useMemo(() => {
    if (!want || !task) return null;
    return JSON.stringify({ event, task, scope, seen, controls: buildTargets(rows, task, toGeo) });
  }, [want, event, task, scope, rows, toGeo, seen]);

  // The app's answers; also a GPS that (re)started, which may have lost the targets.
  useEffect(() => {
    if (!on || !channel) return;
    return channel.subscribe((m) => {
      if (m.type === "mark.state") {
        const mine = m.marks.filter((x) => x.event === event);
        const was = lastMarks.current;
        lastMarks.current = mine;
        // The first state after the page (re)opens is what was there already: no reread, no activity.
        if (was) {
          if (newlySent(was, mine).length > 0) cb.current.onSent();
          if (newMarks(was, mine).length > 0) cb.current.onNew();
        }
        const fresh = posted.current && m.rev === rev.current;
        setAnswer((prev) => ({ fresh: fresh || !!prev?.fresh, deciding: m.deciding, auth: m.auth, marks: m.marks }));
      } else if (m.type === "gps.state" && m.running) setPoke((n) => n + 1);
    });
  }, [on, channel, event]);
  useEffect(() => { lastMarks.current = null; }, [event]);

  // Shown again (the screen back on): the app may have gone on without the page.
  useEffect(() => {
    if (!on) return;
    const h = () => { if (document.visibilityState === "visible") setPoke((n) => n + 1); };
    document.addEventListener("visibilitychange", h);
    return () => document.removeEventListener("visibilitychange", h);
  }, [on]);

  // The targets, and an empty list once they are no longer wanted (Check, Field mode left, the GPS off): the app
  // stops marking.
  useEffect(() => {
    if (!channel) return;
    if (body !== null) {
      rev.current += 1;
      posted.current = true;
      channel.post({ type: "mark.targets", rev: rev.current, ...(JSON.parse(body) as Omit<Extract<ToApp, { type: "mark.targets" }>, "type" | "rev">) });
    } else if (posted.current) {
      rev.current += 1;
      posted.current = false;
      channel.post({ type: "mark.targets", rev: rev.current, event, task: null, scope: "", seen, controls: [] });
    }
  }, [channel, body, poke, event, seen]);
  useEffect(() => () => {
    if (!channel || !posted.current) return;
    posted.current = false;
    rev.current += 1;
    channel.post({ type: "mark.targets", rev: rev.current, event, task: null, scope: "", seen: 0, controls: [] });
  }, [channel, event]);

  // An app that never answers (older than 0.2): the page decides after a moment.
  const fresh = !!answer?.fresh;
  useEffect(() => {
    if (!want || fresh) return;
    const t = setTimeout(() => setLate(true), NATIVE_ACK_MS);
    return () => clearTimeout(t);
  }, [want, fresh, event]);

  const deciding = want && fresh && !!answer?.deciding;
  const settled = !want || fresh || late;
  const counts = useMemo(() => appMarkCounts(marks, event), [marks, event]);
  return useMemo(() => ({ settled, deciding, marks, auth: answer?.auth ?? null, counts }), [settled, deciding, marks, answer?.auth, counts]);
}

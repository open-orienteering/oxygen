/**
 * Field mode's GPS from the Oxygen Android app (docs/system/android-app.md, docs/course-editor.md §9 "The GPS while
 * placing or collecting"). Same shape as `createGeoWatch` (`lib/geo-watch.ts`), but the fixes come from the app's
 * foreground service over the bridge (`lib/native-bridge.ts`), so they keep coming with the screen off: the watch
 * never pauses when the page is hidden and needs no secure origin.
 *
 * **Every fix, in order.** The service numbers its fixes (`seq`, one up per fix) and keeps the recent ones. A fix
 * that skips a number (a message lost while the page was frozen) is held back, the missing ones are asked for
 * (`gps.drain`), and the held fixes follow the answer, so `onFix` sees the fixes in the order they were taken. No
 * answer within `DRAIN_TIMEOUT_MS`: the held fixes go on without the missing ones. When the page is shown again
 * the watch asks for anything after the last fix it has, in case the last messages were lost.
 */

import type { GeolocationFix, GeoWatch, GeoWatchState } from "./geo-watch";
import type { NativeChannel, NativeFix } from "./native-bridge";

export const DRAIN_TIMEOUT_MS = 3_000;

export interface NativeGeoWatchDeps {
  channel: NativeChannel;
  doc: { visibilityState: string; addEventListener(t: "visibilitychange", f: () => void): void; removeEventListener(t: "visibilitychange", f: () => void): void } | null;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
}

const toFix = (f: NativeFix): GeolocationFix => ({ lat: f.lat, lng: f.lng, accuracy: f.accuracy, timestamp: f.timestamp, speed: f.speed, native: true });

export function createNativeGeoWatch(deps: NativeGeoWatchDeps, onChange: (patch: Partial<GeoWatchState>) => void, onFix?: (fix: GeolocationFix) => void): GeoWatch {
  let wanted = false;
  let unsubscribe: (() => void) | null = null;
  /** The last fix passed on; null before the first. */
  let lastSeq: number | null = null;
  /** Fixes after a gap, waiting for the drain's answer. */
  let held: NativeFix[] = [];
  let drainTimer: unknown = null;

  const emit = (f: NativeFix) => {
    lastSeq = f.seq;
    const fix = toFix(f);
    onFix?.(fix);
    onChange({ position: fix, error: null });
  };
  const draining = () => drainTimer != null;
  const endDrain = () => {
    if (drainTimer != null) deps.clearTimeout(drainTimer);
    drainTimer = null;
    const rest = held.sort((a, b) => a.seq - b.seq);
    held = [];
    for (const f of rest) if (lastSeq === null || f.seq > lastSeq) emit(f);
  };
  const askDrain = () => {
    if (lastSeq === null || draining()) return;
    deps.channel.post({ type: "gps.drain", after: lastSeq });
    drainTimer = deps.setTimeout(() => { drainTimer = null; endDrain(); }, DRAIN_TIMEOUT_MS);
  };

  const onFixMsg = (f: NativeFix) => {
    if (lastSeq !== null && f.seq <= lastSeq) return; // seen already
    if (draining()) { held.push(f); return; }
    if (lastSeq === null || f.seq === lastSeq + 1) { emit(f); return; }
    held.push(f);
    askDrain();
  };

  const onVisibility = () => {
    if (wanted && deps.doc?.visibilityState === "visible") askDrain();
  };

  const stop = () => {
    const was = wanted;
    wanted = false;
    unsubscribe?.();
    unsubscribe = null;
    if (drainTimer != null) deps.clearTimeout(drainTimer);
    drainTimer = null;
    held = [];
    lastSeq = null;
    deps.doc?.removeEventListener("visibilitychange", onVisibility);
    if (was) deps.channel.post({ type: "gps.stop" });
    onChange({ paused: false, watching: false });
  };

  return {
    start() {
      if (wanted) return;
      wanted = true;
      onChange({ error: null, paused: false, watching: true });
      unsubscribe = deps.channel.subscribe((m) => {
        if (!wanted) return;
        switch (m.type) {
          case "gps.fix": onFixMsg(m.fix); break;
          case "gps.fixes":
            if (!draining()) { for (const f of m.fixes) onFixMsg(f); break; }
            for (const f of [...m.fixes].sort((a, b) => a.seq - b.seq)) if (lastSeq === null || f.seq > lastSeq) emit(f);
            endDrain();
            break;
          case "gps.error":
            if (m.error === "denied") { stop(); onChange({ error: "denied" }); } else onChange({ error: "unavailable" });
            break;
          case "gps.state":
            if (!m.running) { wanted = false; unsubscribe?.(); unsubscribe = null; deps.doc?.removeEventListener("visibilitychange", onVisibility); onChange({ watching: false }); }
            break;
        }
      });
      deps.doc?.addEventListener("visibilitychange", onVisibility);
      deps.channel.post({ type: "gps.start" });
    },
    stop,
    dispose: stop,
  };
}

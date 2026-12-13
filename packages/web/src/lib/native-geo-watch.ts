/**
 * Field mode's GPS from the Oxygen Android app (docs/system/android-app.md, docs/course-editor.md §9 "The GPS while
 * placing or collecting"). Same shape as `createGeoWatch` (`lib/geo-watch.ts`), but the fixes come from the app's
 * foreground service over the bridge (`lib/native-bridge.ts`), so they keep coming with the screen off: the watch
 * never pauses when the page is hidden and needs no secure origin.
 *
 * **Every fix, in order.** The service numbers its fixes (`seq`, one up per fix) and keeps the recent ones. A fix
 * that skips a number (a message lost while the page was frozen) is held back, the missing ones are asked for
 * (`gps.drain`), and the held fixes follow the answer, so `onFix` sees the fixes in the order they were taken. No
 * answer within `DRAIN_TIMEOUT_MS`: the held fixes go on without the missing ones. A gap still open after the
 * answer is asked for once more, then given up. When the page is shown again the watch asks for anything after the
 * last fix it has, in case the last messages were lost (live fixes wait for that answer, at most the timeout).
 * A lower number with a newer time means the app's GPS started over: the count starts over with it. The app
 * stopping its GPS (`gps.state`) ends the watch and clears the fix; picking the task again starts it.
 *
 * **On start** the watch asks for every fix the app holds (`gps.drain` after 0), so a page that reloaded while the
 * GPS ran judges the fixes taken before it came back; live fixes wait for that answer. `resume` takes up a GPS that
 * runs and never starts one (a page that opens with Place kept from before). While the watch is wanted it tells the
 * app it is alive every `HEARTBEAT_MS` also without fixes (indoors, a car), so the app's idle stop only catches a
 * page that stopped running.
 */

import type { GeolocationFix, GeoWatch, GeoWatchStartOptions, GeoWatchState } from "./geo-watch";
import type { NativeChannel, NativeFix } from "./native-bridge";

export const DRAIN_TIMEOUT_MS = 3_000;
/** How often (by the fixes' own time) the page tells the app it still takes them (`gps.alive`). */
export const ALIVE_EVERY_MS = 30_000;
/** While wanted, `gps.alive` at least this often by the clock, fixes or not. */
export const HEARTBEAT_MS = 60_000;
/**
 * A stop is sent this long after the watch ends, and dropped when a watch starts in the meantime: a page that
 * remounts while it loads (a reload in the pocket) ends one watch and starts the next at once, which must not stop
 * the app's GPS between them.
 */
export const STOP_GRACE_MS = 1_500;

/** The stop waiting for its grace (one per page: there is one app). */
let pendingStop: { cancel: () => void } | null = null;

export interface NativeGeoWatchDeps {
  channel: NativeChannel;
  doc: { visibilityState: string; addEventListener(t: "visibilitychange", f: () => void): void; removeEventListener(t: "visibilitychange", f: () => void): void } | null;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
  /**
   * The time of the newest fix passed on in this tab (`sessionStorage`), kept across a reload: the start's drain
   * from 0 passes on only fixes newer than it, so a reload does not judge again what the page before it judged
   * (an undone mark marked again, a placing fix judged under Collect).
   */
  memo?: { get(): number; set(ts: number): void };
}

const toFix = (f: NativeFix): GeolocationFix => ({ lat: f.lat, lng: f.lng, accuracy: f.accuracy, timestamp: f.timestamp, speed: f.speed, native: true });

export function createNativeGeoWatch(deps: NativeGeoWatchDeps, onChange: (patch: Partial<GeoWatchState>) => void, onFix?: (fix: GeolocationFix) => void): GeoWatch {
  let wanted = false;
  let unsubscribe: (() => void) | null = null;
  /** The last fix passed on (its number and time); null before the first. */
  let lastSeq: number | null = null;
  let lastTs = 0;
  /** Fixes after a gap, waiting for the drain's answer. */
  let held: NativeFix[] = [];
  let drainTimer: unknown = null;
  /** The pending drain's `after` (an answer to another one is not this one's). */
  let drainAfter: number | null = null;
  /** The gap a drain was already asked for once (not asked again: the fixes go on without it). */
  let retriedAfter: number | null = null;

  /** The fix time of the last `gps.alive`. */
  let aliveTs = -Infinity;
  /** Fixes at or before this time were passed on by an earlier page in this tab (`memo`). */
  let floor = -Infinity;
  /** Releasing a drain's answer: no `gps.alive` per fix (a two-hour drain would post hundreds). */
  let releasing = false;
  let memoAt = 0;
  const emit = (f: NativeFix) => {
    lastSeq = f.seq;
    lastTs = f.timestamp;
    if (f.timestamp <= floor) return;
    // The app stops its GPS when the page has stopped taking fixes for long (docs/system/android-app.md "Stopping").
    if (!releasing && (f.timestamp - aliveTs >= ALIVE_EVERY_MS || f.timestamp < aliveTs)) { aliveTs = f.timestamp; deps.channel.post({ type: "gps.alive" }); }
    if (deps.memo && (f.timestamp - memoAt >= 2_000 || f.timestamp < memoAt)) { memoAt = f.timestamp; deps.memo.set(f.timestamp); }
    const fix = toFix(f);
    onFix?.(fix);
    onChange({ position: fix, error: null });
  };
  const draining = () => drainTimer != null;
  const clearDrain = () => {
    if (drainTimer != null) deps.clearTimeout(drainTimer);
    drainTimer = null;
    drainAfter = null;
  };
  const askDrain = (from: number | null = lastSeq) => {
    if (from === null || draining()) return;
    drainAfter = from;
    deps.channel.post({ type: "gps.drain", after: from });
    drainTimer = deps.setTimeout(() => { drainTimer = null; drainAfter = null; release(true); }, DRAIN_TIMEOUT_MS);
  };
  /**
   * Passes on the held fixes that follow on without a gap. At a gap: asked for once more (`retry`), else the rest
   * go on without the missing ones.
   */
  const release = (giveUp: boolean) => {
    releasing = true;
    try { releaseHeld(giveUp); } finally { releasing = false; }
  };
  const releaseHeld = (giveUp: boolean) => {
    held = held.filter((f) => lastSeq === null || f.seq > lastSeq).sort((a, b) => a.seq - b.seq);
    while (held.length && (lastSeq === null || held[0].seq <= lastSeq + 1)) {
      const f = held.shift()!;
      if (lastSeq === null || f.seq > lastSeq) emit(f); // a fix both held and in the answer is passed on once
    }
    if (!held.length) return;
    if (!giveUp && retriedAfter !== lastSeq) { retriedAfter = lastSeq; askDrain(lastSeq); return; }
    const rest = held;
    held = [];
    for (const f of rest) if (lastSeq === null || f.seq > lastSeq) emit(f);
  };

  const onFixMsg = (f: NativeFix) => {
    if (lastSeq !== null && f.seq <= lastSeq) {
      // A lower number with a newer time: the app's GPS started over (a new service), so the count starts over too.
      if (f.timestamp <= lastTs) return;
      clearDrain();
      held = [];
      retriedAfter = null;
      lastSeq = null;
    }
    if (draining()) { held.push(f); return; }
    if (lastSeq === null || f.seq === lastSeq + 1) { emit(f); return; }
    held.push(f);
    askDrain(lastSeq);
  };

  const onVisibility = () => {
    if (wanted && deps.doc?.visibilityState === "visible") askDrain(lastSeq);
  };

  let heartbeat: unknown = null;
  const beat = () => {
    heartbeat = deps.setTimeout(() => {
      heartbeat = null;
      if (!wanted) return;
      deps.channel.post({ type: "gps.alive" });
      beat();
    }, HEARTBEAT_MS);
  };

  /** Ends the watch; `tellApp`: ask the app to stop its GPS (not when the app stopped it). */
  const end = (tellApp: boolean) => {
    const was = wanted;
    wanted = false;
    if (heartbeat != null) deps.clearTimeout(heartbeat);
    heartbeat = null;
    unsubscribe?.();
    unsubscribe = null;
    clearDrain();
    held = [];
    lastSeq = null;
    lastTs = 0;
    retriedAfter = null;
    deps.doc?.removeEventListener("visibilitychange", onVisibility);
    if (was && tellApp) {
      pendingStop?.cancel();
      const h = deps.setTimeout(() => { if (pendingStop === mine) pendingStop = null; deps.channel.post({ type: "gps.stop" }); }, STOP_GRACE_MS);
      const mine = { cancel: () => deps.clearTimeout(h) };
      pendingStop = mine;
    }
  };
  const stop = () => {
    end(true);
    onChange({ paused: false, watching: false });
  };

  return {
    start(opts?: GeoWatchStartOptions) {
      // Already wanted: a tap still asks the app (it takes a running GPS up, and starts one whose stop was lost).
      if (wanted) { if (!opts?.resume) deps.channel.post({ type: "gps.start" }); return; }
      wanted = true;
      floor = deps.memo?.get() ?? -Infinity;
      // A stop still in its grace is dropped: this watch takes the app's GPS over.
      pendingStop?.cancel();
      pendingStop = null;
      onChange({ error: null, paused: false, watching: true });
      unsubscribe = deps.channel.subscribe((m) => {
        if (!wanted) return;
        switch (m.type) {
          case "gps.fix": onFixMsg(m.fix); break;
          case "gps.fixes":
            if (!draining() || m.after !== drainAfter) { for (const f of m.fixes) onFixMsg(f); break; }
            clearDrain();
            held.push(...m.fixes);
            release(false);
            break;
          case "gps.error":
            if (m.error === "denied") { stop(); onChange({ error: "denied" }); } else onChange({ error: "unavailable" });
            break;
          case "gps.state":
            // The app stopped its GPS (the notification's Stop, a timeout, the system), or a resume found it stopped:
            // no fix any more, and nothing to show.
            if (!m.running) { end(false); onChange({ watching: false, position: null, paused: false }); }
            // `running: true` (the answer to a start) needs nothing: the start's drain already counts afresh, and a
            // fix with a lower number and a newer time is read as a new run.
            break;
        }
      });
      deps.doc?.addEventListener("visibilitychange", onVisibility);
      deps.channel.post(opts?.resume ? { type: "gps.start", resume: true } : { type: "gps.start" });
      // Every fix the app holds (none for a GPS that starts now), then the live ones.
      askDrain(0);
      beat();
    },
    stop,
    dispose: stop,
  };
}

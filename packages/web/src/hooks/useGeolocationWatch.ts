import { useCallback, useEffect, useRef, useState } from "react";
import { browserGeoWatchDeps, createGeoWatch, type GeolocationFix, type GeoWatch, type GeoWatchStartOptions, type GeoWatchState } from "../lib/geo-watch";
import { nativeChannel } from "../lib/native-bridge";
import { createNativeGeoWatch } from "../lib/native-geo-watch";

export type { GeolocationFix, GeolocationWatchError } from "../lib/geo-watch";
export { WATCH_RESTART_MS } from "../lib/geo-watch";

export interface GeolocationWatchOptions {
  /** Field mode (row L3, `lib/geo-watch.ts`): restarts after a timeout, pauses while the page is hidden. */
  resilient?: boolean;
  /**
   * Take the fixes from the Oxygen app's GPS service when the page runs in the app (`lib/native-geo-watch.ts`;
   * docs/system/android-app.md): they keep coming with the screen off. In a browser this is ignored.
   */
  native?: boolean;
}

/**
 * At most this many fixes wait for `takeFixes` (a consumer that stops taking them does not grow the list). As many
 * as the Oxygen app keeps (two hours at a fix a second), so a page that stalled hands every one of them on.
 */
export const MAX_WAITING = 7_200;

/** The newest app fix this tab passed on (`createNativeGeoWatch`'s `memo`), kept across a reload. */
const NATIVE_MEMO_KEY = "oxygen.gps.passedOn";
const NATIVE_MEMO = {
  get(): number {
    try { return Number(sessionStorage.getItem(NATIVE_MEMO_KEY)) || 0; } catch { return 0; }
  },
  set(ts: number) {
    try { sessionStorage.setItem(NATIVE_MEMO_KEY, String(ts)); } catch { /* storage off */ }
  },
};

/**
 * Starts / stops the GPS watch with cleanup on unmount. Position updates are forwarded as React state; callers
 * decide how to center the map. `takeFixes` hands over every fix since its last call, in order (the state holds
 * only the newest). `native` is true while the fixes come from the app.
 */
export function useGeolocationWatch(opts: GeolocationWatchOptions = {}) {
  const resilient = !!opts.resilient;
  const native = !!opts.native && resilient && nativeChannel() !== null;
  const [state, setState] = useState<GeoWatchState>({ watching: false, position: null, error: null, paused: false });
  const watch = useRef<GeoWatch | null>(null);
  const waiting = useRef<GeolocationFix[]>([]);
  useEffect(() => {
    const onChange = (patch: Partial<GeoWatchState>) => setState((s) => ({ ...s, ...patch }));
    const onFix = (fix: GeolocationFix) => {
      waiting.current.push(fix);
      if (waiting.current.length > MAX_WAITING) waiting.current.splice(0, waiting.current.length - MAX_WAITING);
    };
    const channel = native ? nativeChannel() : null;
    const w = channel
      ? createNativeGeoWatch({ channel, doc: typeof document !== "undefined" ? document : null, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), memo: NATIVE_MEMO }, onChange, onFix)
      : createGeoWatch(browserGeoWatchDeps(), resilient, onChange, onFix);
    watch.current = w;
    waiting.current = [];
    // The other watch's fix is not this one's (a swap between the page's GPS and the app's).
    setState((s) => ({ ...s, position: null }));
    return () => { w.dispose(); if (watch.current === w) watch.current = null; };
  }, [resilient, native]);
  const start = useCallback((o?: GeoWatchStartOptions) => watch.current?.start(o), []);
  const stop = useCallback(() => watch.current?.stop(), []);
  const takeFixes = useCallback(() => { const out = waiting.current; waiting.current = []; return out; }, []);
  return { ...state, start, stop, takeFixes, native };
}

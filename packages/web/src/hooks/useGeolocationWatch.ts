import { useCallback, useEffect, useRef, useState } from "react";
import { browserGeoWatchDeps, createGeoWatch, type GeolocationFix, type GeoWatch, type GeoWatchState } from "../lib/geo-watch";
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

/** At most this many fixes wait for `takeFixes` (a consumer that stops taking them does not grow the list). */
const MAX_WAITING = 2_000;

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
      ? createNativeGeoWatch({ channel, doc: typeof document !== "undefined" ? document : null, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) }, onChange, onFix)
      : createGeoWatch(browserGeoWatchDeps(), resilient, onChange, onFix);
    watch.current = w;
    waiting.current = [];
    return () => { w.dispose(); if (watch.current === w) watch.current = null; };
  }, [resilient, native]);
  const start = useCallback(() => watch.current?.start(), []);
  const stop = useCallback(() => watch.current?.stop(), []);
  const takeFixes = useCallback(() => { const out = waiting.current; waiting.current = []; return out; }, []);
  return { ...state, start, stop, takeFixes, native };
}

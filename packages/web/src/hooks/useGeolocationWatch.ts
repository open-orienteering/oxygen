import { useCallback, useEffect, useRef, useState } from "react";
import { browserGeoWatchDeps, createGeoWatch, type GeoWatch, type GeoWatchState } from "../lib/geo-watch";

export type { GeolocationFix, GeolocationWatchError } from "../lib/geo-watch";
export { WATCH_RESTART_MS } from "../lib/geo-watch";

export interface GeolocationWatchOptions {
  /** Field mode (row L3, `lib/geo-watch.ts`): restarts after a timeout, pauses while the page is hidden. */
  resilient?: boolean;
}

/**
 * Starts / stops `navigator.geolocation.watchPosition` with cleanup on
 * unmount. Position updates are forwarded as React state; callers decide
 * how to center the map.
 */
export function useGeolocationWatch(opts: GeolocationWatchOptions = {}) {
  const resilient = !!opts.resilient;
  const [state, setState] = useState<GeoWatchState>({ watching: false, position: null, error: null, paused: false });
  const watch = useRef<GeoWatch | null>(null);
  useEffect(() => {
    const w = createGeoWatch(browserGeoWatchDeps(), resilient, (patch) => setState((s) => ({ ...s, ...patch })));
    watch.current = w;
    return () => { w.dispose(); if (watch.current === w) watch.current = null; };
  }, [resilient]);
  const start = useCallback(() => watch.current?.start(), []);
  const stop = useCallback(() => watch.current?.stop(), []);
  return { ...state, start, stop };
}

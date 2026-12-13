/**
 * The GPS watch behind `useGeolocationWatch`, without React (docs/course-editor.md §9 "Field tasks", row L3), so
 * its rules are unit-tested with a fake `navigator.geolocation` and document.
 *
 * - **Plain**: any error ends the watch, as it always did.
 * - **Resilient** (Field mode, the viewer's My location button): a timeout or a lost position does not end the watch: it starts again after
 *   `WATCH_RESTART_MS`. While the page is hidden (screen locked, another app) the browser delivers nothing: the
 *   watch reports `paused` from then until a fix taken after that moment arrives, and is started afresh when the
 *   page is shown again. A denial ends it.
 */

export type GeolocationFix = {
  lat: number;
  lng: number;
  accuracy: number;
  /** When the device took the fix (ms since the epoch); absent where a caller builds a fix by hand. */
  timestamp?: number;
  /** Ground speed in m/s when the device reports one, else null. */
  speed?: number | null;
  /** From the Oxygen app's GPS service (`lib/native-geo-watch.ts`): it also arrives with the screen off. */
  native?: boolean;
};

export type GeolocationWatchError = "unsupported" | "insecure" | "denied" | "unavailable" | "timeout" | "unknown";

export interface GeoWatchState {
  watching: boolean;
  position: GeolocationFix | null;
  error: GeolocationWatchError | null;
  paused: boolean;
}

/** How long a resilient watch waits before it starts again after a timeout or a lost position. */
export const WATCH_RESTART_MS = 2_000;

type PositionLike = { coords: { latitude: number; longitude: number; accuracy: number; speed?: number | null }; timestamp?: number };
type ErrorLike = { code: number; PERMISSION_DENIED: number; POSITION_UNAVAILABLE: number; TIMEOUT: number };

export interface GeoWatchDeps {
  geolocation: {
    watchPosition(ok: (p: PositionLike) => void, err: (e: ErrorLike) => void, opts: PositionOptions): number;
    clearWatch(id: number): void;
  } | null;
  secure: boolean;
  doc: { visibilityState: string; addEventListener(t: "visibilitychange", f: () => void): void; removeEventListener(t: "visibilitychange", f: () => void): void } | null;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
}

export interface GeoWatchStartOptions {
  /** The Oxygen app's GPS (`lib/native-geo-watch.ts`): take it up only if it runs, never start it. The page's own GPS ignores it. */
  resume?: boolean;
}

export interface GeoWatch {
  start(opts?: GeoWatchStartOptions): void;
  stop(): void;
  dispose(): void;
}

export function browserGeoWatchDeps(): GeoWatchDeps {
  return {
    geolocation: typeof navigator !== "undefined" && navigator.geolocation ? navigator.geolocation : null,
    secure: typeof window !== "undefined" && window.isSecureContext,
    doc: typeof document !== "undefined" ? document : null,
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
}

const OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 5_000, timeout: 15_000 };

/** `onFix` sees every fix in order (the state only holds the newest, and React may batch several into one render). */
export function createGeoWatch(deps: GeoWatchDeps, resilient: boolean, onChange: (patch: Partial<GeoWatchState>) => void, onFix?: (fix: GeolocationFix) => void): GeoWatch {
  let id: number | null = null;
  let restart: unknown = null;
  let wanted = false;
  /** While paused: a fix taken before this time is an old one handed back. */
  let pausedSince: number | null = null;

  const clearRestart = () => { if (restart != null) deps.clearTimeout(restart); restart = null; };
  const clear = () => { if (id != null && deps.geolocation) deps.geolocation.clearWatch(id); id = null; };

  const begin = () => {
    clear();
    onChange({ watching: true });
    id = deps.geolocation!.watchPosition(
      (pos) => {
        const at = pos.timestamp || deps.now();
        if (pausedSince != null) {
          if (at < pausedSince) return;
          pausedSince = null;
          onChange({ paused: false });
        }
        const speed = pos.coords.speed;
        const position: GeolocationFix = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy, timestamp: at, speed: typeof speed === "number" && Number.isFinite(speed) ? speed : null };
        onFix?.(position);
        onChange({ position, error: null });
      },
      (err) => {
        const code: GeolocationWatchError = err.code === err.PERMISSION_DENIED ? "denied"
          : err.code === err.POSITION_UNAVAILABLE ? "unavailable"
            : err.code === err.TIMEOUT ? "timeout" : "unknown";
        clear();
        if (resilient && code !== "denied" && wanted) {
          onChange({ error: code });
          clearRestart();
          restart = deps.setTimeout(() => { restart = null; if (wanted) begin(); }, WATCH_RESTART_MS);
          return;
        }
        // Ended (a denial, or the plain watch's error): showing the page again does not restart it.
        wanted = false;
        onChange({ error: code, watching: false });
      },
      OPTIONS,
    );
  };

  const onVisibility = () => {
    if (!wanted || !deps.doc) return;
    if (deps.doc.visibilityState === "hidden") {
      pausedSince = deps.now();
      onChange({ paused: true });
    } else {
      clearRestart();
      begin();
    }
  };
  if (resilient && deps.doc) deps.doc.addEventListener("visibilitychange", onVisibility);

  const stop = () => {
    wanted = false;
    clearRestart();
    clear();
    pausedSince = null;
    onChange({ paused: false, watching: false });
  };

  return {
    start() {
      onChange({ error: null });
      if (!deps.geolocation) { onChange({ error: "unsupported", watching: false }); return; }
      if (!deps.secure) { onChange({ error: "insecure", watching: false }); return; }
      wanted = true;
      clearRestart();
      begin();
    },
    stop,
    dispose() {
      stop();
      if (resilient && deps.doc) deps.doc.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

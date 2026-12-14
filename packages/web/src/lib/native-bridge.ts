/**
 * The Oxygen Android app's bridge (docs/system/android-app.md). The app is a WebView around any Oxygen instance;
 * it injects `window.oxygenNative` (Android's `WebViewCompat.addWebMessageListener`, allowed only for the instance
 * the user picked) so Field mode can run the GPS in a native foreground service that keeps going with the screen
 * off. Messages are JSON strings in both directions, each with the protocol version `v`.
 *
 * In a browser there is no `window.oxygenNative` and nothing here does anything.
 */

export const NATIVE_PROTOCOL = 1;

/** A fix from the app's GPS service; `seq` counts up by one per fix since the service started. */
export interface NativeFix {
  seq: number;
  lat: number;
  lng: number;
  accuracy: number;
  /** When the device took the fix (ms since the epoch). */
  timestamp: number;
  speed: number | null;
}

/** One control the app may mark (`mark.targets`): its public id, code, position (WGS 84), and whether it is done for the task. */
export interface NativeTarget {
  id: number;
  code: string;
  lat: number;
  lng: number;
  done: boolean;
}

/** What the app's GPS decides (`mark.targets`; app 0.2): place, collect, or nothing (Check, Field mode left). */
export type NativeMarkTask = "out" | "collected";

/** A mark the app made and keeps until it is sent (`mark.state`). `n` counts up per app; `at` is the fix's time (ms). */
export interface NativeMark {
  n: number;
  opId: string;
  event: string;
  controlId: number;
  mark: NativeMarkTask;
  at: number;
  fix: { lat: number; lng: number; accuracyM: number; distanceM: number } | null;
  /** `pending`: kept, not sent yet; `sent`: the server has it; `failed`: refused (`error` is the server's code). */
  status: "pending" | "sent" | "failed";
  error: string | null;
}

/** Page → app. */
export type ToApp =
  /**
   * Start the app's GPS (a tap on Place or Collect). `resume`: only take up a GPS that already runs (the page
   * reloaded, the setter did not tap): the app answers `gps.state` and never starts a stopped GPS for it (app 0.1.6;
   * an older app starts it).
   */
  | { type: "gps.start"; resume?: boolean }
  | { type: "gps.stop" }
  /** Send again every buffered fix with `seq` greater than `after`. */
  | { type: "gps.drain"; after: number }
  /** A GPS mark was made: buzz and beep (the page's own vibration and audio do not run with the screen off). */
  | { type: "signal.mark"; label?: string }
  /** One line for the app's GPS notification (the control at hand or the next one, its distance); the app adds the
   *  time it came, so a stale time on the lock screen says the page stopped (app 0.1.3; older apps ignore it). */
  | { type: "gps.note"; text: string }
  /** The page still takes the fixes (at most every 30 s, from the fixes it handles): the app stops its GPS after a
   *  long silence from a page that has sent one (app 0.1.4; older apps ignore it). */
  | { type: "gps.alive" }
  /** A download the page made (`saveBlob`): the WebView cannot fetch a `blob:` link, so the app saves the bytes in
   *  Downloads (app 0.1.6; older apps ignore it, and nothing is saved). */
  | { type: "file.save"; name: string; mime: string; base64: string }
  /**
   * The controls the app's GPS marks by itself (app 0.2; docs/system/android-app.md "Marking in the app"): sent when
   * they change, when the watch starts and when the page is shown again. `task` null takes them away. `seen`: the
   * highest app mark `n` the page has taken in, so the app reads a stale `done: false` of a page that slept through its
   * mark as not done yet, not as an undo. The app answers `mark.state`; an older app does not answer, and the page
   * marks as before.
   */
  | { type: "mark.targets"; rev: number; event: string; task: NativeMarkTask | null; scope: string; seen: number; controls: NativeTarget[] };

/** App → page. */
export type FromApp =
  | { type: "gps.fix"; fix: NativeFix }
  /** The answer to `gps.drain`: the buffered fixes after `after`, oldest first (may be empty). */
  | { type: "gps.fixes"; after: number; fixes: NativeFix[] }
  /** `denied`: no location permission (the watch ends); `unavailable`: no fix for now (it goes on). */
  | { type: "gps.error"; error: "denied" | "unavailable" }
  /**
   * `false`: the service stopped on its own (the notification's Stop, a timeout, the system), or a `resume` found it
   * stopped. `true`: the answer to a start (app 0.1.6): the GPS runs, its count may have started over.
   */
  | { type: "gps.state"; running: boolean }
  /**
   * The app's marking (app 0.2): the answer to `mark.targets` and sent on every change. `deciding`: the app holds the
   * targets and its GPS runs, so it marks (the page does not). `auth`: whether the app's own send got through the
   * sign-in (`expired`: the marks wait for the page's next sign-in). `marks`: what the app still keeps for this event.
   */
  | { type: "mark.state"; rev: number; deciding: boolean; auth: "ok" | "expired" | null; marks: NativeMark[] };

export interface NativeChannel {
  post(msg: ToApp): void;
  /** Every well-formed message of this protocol version; returns the unsubscribe. */
  subscribe(fn: (msg: FromApp) => void): () => void;
}

/** What Android injects: a `postMessage(string)` and message events whose `data` is the app's string. */
export interface InjectedObject {
  postMessage(data: string): void;
  addEventListener(type: "message", fn: (e: { data: unknown }) => void): void;
  removeEventListener(type: "message", fn: (e: { data: unknown }) => void): void;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parseFix(v: unknown): NativeFix | null {
  if (!v || typeof v !== "object") return null;
  const f = v as Record<string, unknown>;
  if (!num(f.seq) || !num(f.lat) || !num(f.lng) || !num(f.accuracy) || !num(f.timestamp)) return null;
  return { seq: f.seq, lat: f.lat, lng: f.lng, accuracy: f.accuracy, timestamp: f.timestamp, speed: num(f.speed) ? f.speed : null };
}

function parseMark(v: unknown): NativeMark | null {
  if (!v || typeof v !== "object") return null;
  const m = v as Record<string, unknown>;
  if (!Number.isInteger(m.n) || typeof m.opId !== "string" || typeof m.event !== "string" || !Number.isInteger(m.controlId) || !num(m.at)) return null;
  if (m.mark !== "out" && m.mark !== "collected") return null;
  if (m.status !== "pending" && m.status !== "sent" && m.status !== "failed") return null;
  const f = m.fix as Record<string, unknown> | null | undefined;
  const fix = f && typeof f === "object" && num(f.lat) && num(f.lng) && num(f.accuracyM) && num(f.distanceM)
    ? { lat: f.lat, lng: f.lng, accuracyM: f.accuracyM, distanceM: f.distanceM } : null;
  return { n: m.n as number, opId: m.opId, event: m.event, controlId: m.controlId as number, mark: m.mark, at: m.at, fix, status: m.status, error: typeof m.error === "string" ? m.error : null };
}

/** One message from the app, or null when it is not one this page understands (another version, bad JSON). */
export function parseFromApp(data: unknown): FromApp | null {
  let m: unknown;
  try { m = typeof data === "string" ? JSON.parse(data) : data; } catch { return null; }
  if (!m || typeof m !== "object") return null;
  const o = m as Record<string, unknown>;
  if (o.v !== NATIVE_PROTOCOL) return null;
  switch (o.type) {
    case "gps.fix": { const fix = parseFix(o.fix); return fix ? { type: "gps.fix", fix } : null; }
    case "gps.fixes": {
      if (!num(o.after) || !Array.isArray(o.fixes)) return null;
      const fixes = o.fixes.map(parseFix).filter((f): f is NativeFix => f !== null);
      return { type: "gps.fixes", after: o.after, fixes };
    }
    case "gps.error": return o.error === "denied" || o.error === "unavailable" ? { type: "gps.error", error: o.error } : null;
    case "gps.state": return typeof o.running === "boolean" ? { type: "gps.state", running: o.running } : null;
    case "mark.state": {
      if (!num(o.rev) || typeof o.deciding !== "boolean" || !Array.isArray(o.marks)) return null;
      const auth = o.auth === "ok" || o.auth === "expired" ? o.auth : null;
      // A malformed mark is dropped alone, not the whole state.
      return { type: "mark.state", rev: o.rev, deciding: o.deciding, auth, marks: o.marks.map(parseMark).filter((m): m is NativeMark => m !== null) };
    }
    default: return null;
  }
}

/** The channel over an injected object. */
export function channelOver(obj: InjectedObject): NativeChannel {
  return {
    post: (msg) => obj.postMessage(JSON.stringify({ v: NATIVE_PROTOCOL, ...msg })),
    subscribe(fn) {
      const h = (e: { data: unknown }) => { const m = parseFromApp(e.data); if (m) fn(m); };
      obj.addEventListener("message", h);
      return () => obj.removeEventListener("message", h);
    },
  };
}

/** The app's channel when this page runs inside the Oxygen app, else null. */
export function nativeChannel(): NativeChannel | null {
  if (typeof window === "undefined") return null;
  const obj = (window as unknown as { oxygenNative?: InjectedObject }).oxygenNative;
  if (!obj || typeof obj.postMessage !== "function" || typeof obj.addEventListener !== "function") return null;
  return channelOver(obj);
}

/** Inside the Oxygen app (the bridge is there). */
export function inNativeApp(): boolean {
  return nativeChannel() !== null;
}

// ─── Back (the app's Back button) ──────────────────────────────────

/** Handlers for the app's Back, newest first; each returns true when it used the press. */
const backHandlers: (() => boolean)[] = [];

/**
 * The app's Back button asks the page first (`window.oxygenBack()`, called by the app; docs/system/android-app.md
 * "Back"): the newest handler that uses the press (returns true) stops it; when none does, the app goes back in the
 * WebView's history. In a browser nothing calls it. Returns the unregister.
 */
export function onAppBack(handler: () => boolean): () => void {
  backHandlers.unshift(handler);
  if (typeof window !== "undefined") (window as unknown as { oxygenBack?: () => boolean }).oxygenBack = runAppBack;
  return () => {
    const i = backHandlers.indexOf(handler);
    if (i >= 0) backHandlers.splice(i, 1);
  };
}

/** What `window.oxygenBack` runs: true when a handler used the press. */
export function runAppBack(): boolean {
  for (const h of [...backHandlers]) {
    try { if (h()) return true; } catch { /* a broken handler does not keep Back from working */ }
  }
  return false;
}

/**
 * Keeps the screen on (docs/course-editor.md §9 "Field tasks", row L3): a locked phone gets no GPS in a browser,
 * so Field mode's Place and Collect hold a screen wake lock. The browser drops the lock when the page is hidden
 * (or on low battery); it is asked for again when the page is shown. Safari / iOS 16.4+, Chrome 84+, Firefox 126+;
 * a Home Screen app on iOS from 18.4. Without React, so it is unit-tested with fakes; `useWakeLock` wraps it.
 */

/** `on`: kept on; `off`: not held (released by the browser, or not asked); `refused`; `unsupported`. */
export type WakeLockState = "on" | "off" | "refused" | "unsupported";

export interface WakeSentinel {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: "release", fn: () => void): void;
}

export interface WakeLockDeps {
  api: { request(type: "screen"): Promise<WakeSentinel> } | null;
  doc: { visibilityState: string; addEventListener(t: "visibilitychange", f: () => void): void; removeEventListener(t: "visibilitychange", f: () => void): void };
}

/** Holds the lock until the returned function is called; reports each state through `onState`. */
export function keepScreenOn(deps: WakeLockDeps, onState: (s: WakeLockState) => void): () => void {
  if (!deps.api) { onState("unsupported"); return () => undefined; }
  const api = deps.api;
  let sentinel: WakeSentinel | null = null;
  let asking = false;
  let gone = false;
  const ask = async () => {
    if (gone || asking || deps.doc.visibilityState !== "visible" || (sentinel && !sentinel.released)) return;
    asking = true;
    try {
      const s = await api.request("screen");
      if (gone) { void s.release(); return; }
      sentinel = s;
      onState("on");
      s.addEventListener("release", () => { if (!gone) onState("off"); });
    } catch {
      if (!gone) onState("refused");
    } finally {
      asking = false;
    }
  };
  const onVisibility = () => { if (deps.doc.visibilityState === "visible") void ask(); };
  deps.doc.addEventListener("visibilitychange", onVisibility);
  void ask();
  return () => {
    gone = true;
    deps.doc.removeEventListener("visibilitychange", onVisibility);
    if (sentinel && !sentinel.released) void sentinel.release();
  };
}

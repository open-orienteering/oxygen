import { useEffect, useState } from "react";
import { keepScreenOn, type WakeLockDeps, type WakeLockState } from "../lib/wake-lock";

export type { WakeLockState } from "../lib/wake-lock";

/** Keeps the screen on while `active` (`lib/wake-lock.ts`, row L3). */
export function useWakeLock(active: boolean): WakeLockState {
  const [state, setState] = useState<WakeLockState>("off");
  useEffect(() => {
    if (!active || typeof document === "undefined") { setState("off"); return; }
    const api = (navigator as Navigator & { wakeLock?: WakeLockDeps["api"] }).wakeLock ?? null;
    const release = keepScreenOn({ api, doc: document }, setState);
    return () => { release(); setState("off"); };
  }, [active]);
  return state;
}

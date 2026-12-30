import { useSyncExternalStore } from "react";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { createWideLayoutHold } from "./wide-layout-hold";

/**
 * Breakpoint (in px) above which the two-pane layout activates. The default
 * is 2200, but power users can override it from DevTools via
 *   localStorage.setItem("oxygen.mapPane.breakpoint", "1920")
 * and reloading. We deliberately don't expose this in a Settings UI yet —
 * it's a niche knob that depends on physical monitor size.
 */
export const DEFAULT_WIDE_BREAKPOINT = 2200;

export function getWideBreakpoint(): number {
  if (typeof window === "undefined") return DEFAULT_WIDE_BREAKPOINT;
  try {
    const raw = window.localStorage.getItem("oxygen.mapPane.breakpoint");
    if (!raw) return DEFAULT_WIDE_BREAKPOINT;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 768) return DEFAULT_WIDE_BREAKPOINT;
    return parsed;
  } catch {
    return DEFAULT_WIDE_BREAKPOINT;
  }
}

const wideQuery = () => `(min-width: ${getWideBreakpoint()}px)`;

const layoutHold = typeof document === "undefined" ? null : createWideLayoutHold(document);
const subscribeToHold = (listener: () => void) => layoutHold?.subscribe(listener) ?? (() => {});

/**
 * Reactive hook: true when the viewport is at or above the configured
 * wide-screen breakpoint. Reads the breakpoint synchronously from
 * localStorage per render so a power-user tweak takes effect on the first
 * re-render after reload. While a map panel is fullscreen the answer stays
 * what it was before (see `wide-layout-hold.ts`).
 */
export function useIsWideViewport(): boolean {
  const matches = useMediaQuery(wideQuery());
  return useSyncExternalStore(
    subscribeToHold,
    () => layoutHold?.resolve(matches) ?? matches,
    () => false,
  );
}

/** Make a map panel fullscreen without letting the layout switch under it. */
export function requestMapFullscreen(element: Element): Promise<void> {
  return layoutHold?.request(element, window.matchMedia(wideQuery()).matches) ?? Promise.resolve();
}

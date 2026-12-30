/**
 * Holds the wide/narrow layout still while a map panel is fullscreen.
 *
 * Fullscreen can make the viewport of a narrow window wider than the
 * wide-layout breakpoint. Switching layout at that point unmounts the
 * inline panel, which is the fullscreen element, so the browser drops
 * straight out of fullscreen again
 * (docs/bugfixes/fullscreen-exits-in-narrow-window.md).
 *
 * The viewport change can arrive before `fullscreenchange`, both ways, so
 * the hold starts when fullscreen is requested and outlasts its end by
 * `SETTLE_MS`.
 */
export const SETTLE_MS = 1000;

export interface WideLayoutHold {
  /** The layout to use when the media query says `matches`. */
  resolve(matches: boolean): boolean;
  subscribe(listener: () => void): () => void;
  /** Make `element` fullscreen with the layout held at `isWide`. */
  request(element: Element, isWide: boolean): Promise<void>;
}

export function createWideLayoutHold(doc: Pick<Document, "fullscreenElement" | "addEventListener" | "removeEventListener">): WideLayoutHold {
  let held: boolean | null = null;
  /** Requests the browser has not answered: a double click makes two, and refusing one must not free the other. */
  let pending = 0;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  const release = () => {
    clearTimeout(settleTimer);
    doc.removeEventListener("fullscreenchange", onFullscreenChange);
    held = null;
    listeners.forEach((listener) => listener());
  };
  const onFullscreenChange = () => {
    clearTimeout(settleTimer);
    if (!doc.fullscreenElement) settleTimer = setTimeout(release, SETTLE_MS);
  };

  return {
    resolve: (matches) => held ?? matches,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async request(element, isWide) {
      clearTimeout(settleTimer);
      // A request during the settle time keeps the layout already held.
      held ??= isWide;
      doc.addEventListener("fullscreenchange", onFullscreenChange);
      pending += 1;
      let refused = false;
      try {
        await element.requestFullscreen();
      } catch {
        refused = true;
      }
      pending -= 1;
      if (refused && pending === 0 && !doc.fullscreenElement) release();
    },
  };
}

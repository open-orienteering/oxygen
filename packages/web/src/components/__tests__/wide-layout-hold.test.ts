import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWideLayoutHold, SETTLE_MS } from "../wide-layout-hold";

/** A document whose fullscreen state the test drives, and an element whose request it settles. */
function setup() {
  const target = new EventTarget();
  const doc = Object.assign(target, { fullscreenElement: null as Element | null });
  const requests: { resolve: () => void; reject: (e: Error) => void }[] = [];
  const element = {
    requestFullscreen: () => new Promise<void>((resolve, reject) => { requests.push({ resolve, reject }); }),
  } as unknown as Element;
  const change = (el: Element | null) => {
    doc.fullscreenElement = el;
    doc.dispatchEvent(new Event("fullscreenchange"));
  };
  const hold = createWideLayoutHold(doc as unknown as Document);
  const changed = vi.fn();
  hold.subscribe(changed);
  return { hold, element, change, changed, requests };
}

describe("wide layout hold (issue #375)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("follows the media query when nothing is fullscreen", () => {
    const { hold } = setup();
    expect(hold.resolve(true)).toBe(true);
    expect(hold.resolve(false)).toBe(false);
  });

  it("keeps the narrow layout from the request on, before fullscreenchange arrives", () => {
    const { hold, element, change } = setup();
    void hold.request(element, false);
    expect(hold.resolve(true)).toBe(false);
    change(element);
    vi.advanceTimersByTime(SETTLE_MS * 10);
    expect(hold.resolve(true)).toBe(false);
  });

  it("lets go once the viewport has had time to shrink back", () => {
    const { hold, element, change, changed } = setup();
    void hold.request(element, false);
    change(element);
    change(null);
    expect(hold.resolve(true)).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(hold.resolve(true)).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("lets go when the browser refuses fullscreen", async () => {
    const { hold, element, requests } = setup();
    const done = hold.request(element, false);
    requests[0].reject(new TypeError("denied"));
    await done;
    expect(hold.resolve(true)).toBe(true);
  });

  it("keeps the hold when only the second request of a double click is refused", async () => {
    const { hold, element, change, requests } = setup();
    void hold.request(element, false);
    const second = hold.request(element, false);
    requests[1].reject(new TypeError("denied"));
    await second;
    expect(hold.resolve(true)).toBe(false);
    change(element);
    expect(hold.resolve(true)).toBe(false);
  });

  it("keeps the first layout when fullscreen is asked for again while it settles", () => {
    const { hold, element, change } = setup();
    void hold.request(element, false);
    change(element);
    change(null);
    void hold.request(element, true);
    vi.advanceTimersByTime(SETTLE_MS * 2);
    expect(hold.resolve(true)).toBe(false);
  });
});

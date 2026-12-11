/** Keeping the screen on in Field mode's Place and Collect (docs/course-editor.md §9 "Field tasks", row L3). */
import { describe, expect, it } from "vitest";
import { keepScreenOn, type WakeLockDeps, type WakeLockState, type WakeSentinel } from "../wake-lock";

function fakes(refuse = false) {
  let visibility = "visible";
  let listeners: (() => void)[] = [];
  const sentinels: (WakeSentinel & { fire(): void })[] = [];
  const deps: WakeLockDeps = {
    api: {
      request: async () => {
        if (refuse) throw new Error("NotAllowedError");
        let onRelease: (() => void) | null = null;
        const s = {
          released: false,
          release: async () => { s.released = true; onRelease?.(); },
          addEventListener: (_t: "release", fn: () => void) => { onRelease = fn; },
          fire: () => { s.released = true; onRelease?.(); },
        };
        sentinels.push(s);
        return s;
      },
    },
    doc: {
      get visibilityState() { return visibility; },
      addEventListener: (_t, f) => { listeners.push(f); },
      removeEventListener: (_t, f) => { listeners = listeners.filter((x) => x !== f); },
    },
  };
  const show = (v: string) => { visibility = v; for (const f of listeners) f(); };
  return { deps, sentinels, show, listeners: () => listeners };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("keepScreenOn", () => {
  it("holds the lock, asks again when the page is shown after the browser dropped it, and lets go", async () => {
    const f = fakes();
    const states: WakeLockState[] = [];
    const release = keepScreenOn(f.deps, (s) => states.push(s));
    await tick();
    expect(states).toEqual(["on"]);
    f.show("hidden");
    f.sentinels[0].fire();
    expect(states.at(-1)).toBe("off");
    f.show("visible");
    await tick();
    expect(states.at(-1)).toBe("on");
    expect(f.sentinels).toHaveLength(2);
    release();
    expect(f.sentinels[1].released).toBe(true);
    expect(f.listeners()).toHaveLength(0);
  });

  it("reports a refusal and a browser without the API", async () => {
    const states: WakeLockState[] = [];
    keepScreenOn(fakes(true).deps, (s) => states.push(s));
    await tick();
    expect(states).toEqual(["refused"]);
    const f = fakes();
    keepScreenOn({ ...f.deps, api: null }, (s) => states.push(s));
    expect(states.at(-1)).toBe("unsupported");
  });

  it("a lock granted after release is let go at once", async () => {
    const f = fakes();
    const states: WakeLockState[] = [];
    const release = keepScreenOn(f.deps, (s) => states.push(s));
    release();
    await tick();
    expect(f.sentinels[0].released).toBe(true);
    expect(states).toEqual([]);
  });
});

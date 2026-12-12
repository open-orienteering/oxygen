/**
 * Field mode's GPS watch (docs/course-editor.md §9 "Field tasks", row L3; `lib/geo-watch.ts`): a resilient watch
 * starts again after a timeout or a lost position and pauses while the page is hidden; the viewer's plain watch
 * ends on any error, as before.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { WATCH_RESTART_MS, createGeoWatch, type GeoWatchDeps, type GeoWatchState } from "../geo-watch";

type Ok = Parameters<NonNullable<GeoWatchDeps["geolocation"]>["watchPosition"]>[0];
type Err = Parameters<NonNullable<GeoWatchDeps["geolocation"]>["watchPosition"]>[1];

let watches: { id: number; ok: Ok; err: Err; cleared: boolean }[];
let timers: { fn: () => void; at: number; done: boolean }[];
let clock: number;
let visibility: string;
let listeners: (() => void)[];
let state: GeoWatchState;

function deps(over: Partial<GeoWatchDeps> = {}): GeoWatchDeps {
  let next = 1;
  return {
    geolocation: {
      watchPosition: (ok, err) => { const id = next++; watches.push({ id, ok, err, cleared: false }); return id; },
      clearWatch: (id) => { const w = watches.find((x) => x.id === id); if (w) w.cleared = true; },
    },
    secure: true,
    doc: {
      get visibilityState() { return visibility; },
      addEventListener: (_t, f) => { listeners.push(f); },
      removeEventListener: (_t, f) => { listeners = listeners.filter((x) => x !== f); },
    },
    now: () => clock,
    setTimeout: (fn, ms) => { const t = { fn, at: clock + ms, done: false }; timers.push(t); return t; },
    clearTimeout: (h) => { (h as { done: boolean }).done = true; },
    ...over,
  };
}

const advance = (ms: number) => {
  clock += ms;
  for (const t of timers) if (!t.done && t.at <= clock) { t.done = true; t.fn(); }
};
const live = () => watches.filter((w) => !w.cleared);
const fail = (code: 1 | 2 | 3) => live().at(-1)!.err({ code, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
const fix = (timestamp: number, accuracy = 5, speed: number | null = 0.4) =>
  live().at(-1)!.ok({ coords: { latitude: 59.3, longitude: 18.1, accuracy, speed }, timestamp });
const setVisibility = (v: string) => { visibility = v; for (const f of listeners) f(); };

function make(resilient: boolean, over: Partial<GeoWatchDeps> = {}) {
  return createGeoWatch(deps(over), resilient, (p) => { state = { ...state, ...p }; });
}

beforeEach(() => {
  watches = [];
  timers = [];
  clock = 10_000;
  visibility = "visible";
  listeners = [];
  state = { watching: false, position: null, error: null, paused: false };
});

describe("createGeoWatch", () => {
  it("carries the fix's time and speed", () => {
    make(true).start();
    fix(1_000, 6, 1.2);
    expect(state.position).toEqual({ lat: 59.3, lng: 18.1, accuracy: 6, timestamp: 1_000, speed: 1.2 });
    fix(2_000, 6, null);
    expect(state.position?.speed).toBeNull();
  });

  it("a plain watch ends on a timeout, as before", () => {
    make(false).start();
    fail(3);
    expect(state).toMatchObject({ watching: false, error: "timeout" });
    advance(WATCH_RESTART_MS * 3);
    expect(live()).toHaveLength(0);
  });

  it("a resilient watch starts again after a timeout or a lost position, and stays on", () => {
    make(true).start();
    fail(3);
    expect(state).toMatchObject({ watching: true, error: "timeout" });
    expect(live()).toHaveLength(0);
    advance(WATCH_RESTART_MS);
    expect(live()).toHaveLength(1);
    fail(2);
    advance(WATCH_RESTART_MS);
    fix(15_000);
    expect(state.error).toBeNull();
    expect(state.position?.timestamp).toBe(15_000);
  });

  it("a denial ends even a resilient watch; stop cancels a pending restart", () => {
    const w = make(true);
    w.start();
    fail(1);
    expect(state).toMatchObject({ watching: false, error: "denied" });
    advance(WATCH_RESTART_MS * 2);
    expect(live()).toHaveLength(0);
    // Hidden and shown again: a denied watch stays ended.
    setVisibility("hidden");
    setVisibility("visible");
    expect(live()).toHaveLength(0);
    w.start();
    fail(3);
    w.stop();
    advance(WATCH_RESTART_MS * 2);
    expect(live()).toHaveLength(0);
    expect(state.watching).toBe(false);
  });

  it("pauses while hidden, restarts when shown, and ignores an old fix until a new one comes", () => {
    make(true).start();
    fix(9_000);
    setVisibility("hidden");
    expect(state.paused).toBe(true);
    clock = 60_000;
    setVisibility("visible");
    expect(live()).toHaveLength(1);
    fix(9_500);
    expect(state.paused).toBe(true);
    expect(state.position?.timestamp).toBe(9_000);
    fix(61_000);
    expect(state.paused).toBe(false);
    expect(state.position?.timestamp).toBe(61_000);
  });

  it("a plain watch ignores the page's visibility; dispose stops listening", () => {
    make(false).start();
    expect(listeners).toHaveLength(0);
    const w = make(true);
    expect(listeners).toHaveLength(1);
    w.dispose();
    expect(listeners).toHaveLength(0);
  });

  it("reports an unsupported or insecure page", () => {
    make(true, { geolocation: null }).start();
    expect(state.error).toBe("unsupported");
    make(true, { secure: false }).start();
    expect(state.error).toBe("insecure");
  });

  it("hands every fix to onFix in order, the state keeping the newest", () => {
    const got: number[] = [];
    createGeoWatch(deps(), true, (p) => { state = { ...state, ...p }; }, (x) => got.push(x.timestamp!)).start();
    fix(1_000);
    fix(2_000);
    fix(3_000);
    expect(got).toEqual([1_000, 2_000, 3_000]);
    expect(state.position?.timestamp).toBe(3_000);
  });
});

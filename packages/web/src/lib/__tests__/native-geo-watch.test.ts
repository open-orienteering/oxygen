/**
 * Field mode's GPS from the Oxygen app (docs/system/android-app.md, docs/course-editor.md §9 "The GPS while placing
 * or collecting"; `lib/native-geo-watch.ts`): every fix in order, a gap filled by a drain, no pause while hidden.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { GeolocationFix, GeoWatchState } from "../geo-watch";
import type { FromApp, NativeFix, ToApp } from "../native-bridge";
import { DRAIN_TIMEOUT_MS, HEARTBEAT_MS, createNativeGeoWatch, type NativeGeoWatchDeps } from "../native-geo-watch";

let posted: ToApp[];
let sub: ((m: FromApp) => void) | null;
let timers: { fn: () => void; done: boolean; ms: number }[];
let visibility: string;
let visListeners: (() => void)[];
let state: GeoWatchState;
let seen: GeolocationFix[];

const deps = (): NativeGeoWatchDeps => ({
  channel: { post: (m) => posted.push(m), subscribe: (fn) => { sub = fn; return () => { sub = null; }; } },
  doc: {
    get visibilityState() { return visibility; },
    addEventListener: (_t, f) => { visListeners.push(f); },
    removeEventListener: (_t, f) => { visListeners = visListeners.filter((x) => x !== f); },
  },
  setTimeout: (fn, ms) => { const t = { fn, done: false, ms }; timers.push(t); return t; },
  clearTimeout: (h) => { (h as { done: boolean }).done = true; },
});
const f = (seq: number): NativeFix => ({ seq, lat: 59, lng: 18, accuracy: 5, timestamp: 1_000 * seq, speed: null });
const send = (m: FromApp) => sub?.(m);
const seqs = () => seen.map((x) => x.timestamp! / 1_000);
const runTimers = () => { for (const t of timers.splice(0)) if (!t.done) t.fn(); };

/** Starts the watch and answers its first drain (every fix the app holds: none here). */
function begin(w: ReturnType<typeof make>) {
  w.start();
  send({ type: "gps.fixes", after: 0, fixes: [] });
}

function make() {
  return createNativeGeoWatch(deps(), (p) => { state = { ...state, ...p }; }, (x) => seen.push(x));
}

beforeEach(() => {
  posted = []; sub = null; timers = []; visibility = "visible"; visListeners = []; seen = [];
  state = { watching: false, position: null, error: null, paused: false };
});

describe("createNativeGeoWatch", () => {
  it("asks the app to start, passes fixes on as native, and stops the app's GPS on stop", () => {
    const w = make();
    begin(w);
    expect(posted).toEqual([{ type: "gps.start" }, { type: "gps.drain", after: 0 }]);
    expect(state.watching).toBe(true);
    send({ type: "gps.fix", fix: f(1) });
    send({ type: "gps.fix", fix: f(2) });
    expect(seqs()).toEqual([1, 2]);
    expect(state.position).toMatchObject({ native: true, timestamp: 2_000 });
    w.stop();
    expect(state.watching).toBe(false);
    expect(sub).toBeNull();
    // Sent after its grace (a remount's next start would drop it).
    expect(posted.some((m) => m.type === "gps.stop")).toBe(false);
    runTimers();
    expect(posted.at(-1)).toEqual({ type: "gps.stop" });
  });

  it("a watch that starts within the stop's grace (a remount while loading) keeps the app's GPS: no stop is sent", () => {
    const a = make();
    begin(a);
    a.dispose();
    const b = make();
    b.start({ resume: true });
    runTimers();
    expect(posted.filter((m) => m.type === "gps.stop")).toHaveLength(0);
    expect(posted).toContainEqual({ type: "gps.start", resume: true });
  });

  it("tells the app it still takes fixes: on the first, then every 30 s of fix time (gps.alive)", () => {
    const w = make();
    begin(w);
    send({ type: "gps.fix", fix: { ...f(1), timestamp: 0 } });
    send({ type: "gps.fix", fix: { ...f(2), timestamp: 29_000 } });
    send({ type: "gps.fix", fix: { ...f(3), timestamp: 30_000 } });
    expect(posted.filter((m) => m.type === "gps.alive")).toHaveLength(2);
    w.stop();
  });

  it("does not pause while the page is hidden", () => {
    const w = make();
    begin(w);
    visibility = "hidden";
    visListeners.forEach((l) => l());
    send({ type: "gps.fix", fix: f(1) });
    expect(state.paused).toBe(false);
    expect(seqs()).toEqual([1]);
  });

  it("holds fixes after a gap, drains the missing ones, then passes all on in order", () => {
    const w = make();
    begin(w);
    send({ type: "gps.fix", fix: f(1) });
    send({ type: "gps.fix", fix: f(4) });
    send({ type: "gps.fix", fix: f(5) });
    expect(seqs()).toEqual([1]);
    expect(posted.at(-1)).toEqual({ type: "gps.drain", after: 1 });
    send({ type: "gps.fixes", after: 1, fixes: [f(3), f(2), f(4)] });
    expect(seqs()).toEqual([1, 2, 3, 4, 5]);
    send({ type: "gps.fix", fix: f(6) });
    expect(seqs()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("goes on without the missing fixes when the drain is not answered", () => {
    const w = make();
    begin(w);
    send({ type: "gps.fix", fix: f(1) });
    send({ type: "gps.fix", fix: f(3) });
    expect(timers[0].ms).toBe(DRAIN_TIMEOUT_MS);
    runTimers();
    expect(seqs()).toEqual([1, 3]);
    send({ type: "gps.fix", fix: f(4) });
    expect(seqs()).toEqual([1, 3, 4]);
  });

  it("skips a fix it has already passed on", () => {
    const w = make();
    begin(w);
    send({ type: "gps.fix", fix: f(1) });
    send({ type: "gps.fix", fix: f(2) });
    send({ type: "gps.fix", fix: f(2) });
    send({ type: "gps.fixes", after: 0, fixes: [f(1), f(2)] });
    expect(seqs()).toEqual([1, 2]);
  });

  it("asks for anything newer when the page is shown again", () => {
    const w = make();
    begin(w);
    send({ type: "gps.fix", fix: f(7) });
    visibility = "visible";
    visListeners.forEach((l) => l());
    expect(posted.at(-1)).toEqual({ type: "gps.drain", after: 7 });
    send({ type: "gps.fixes", after: 7, fixes: [f(8), f(9)] });
    expect(seqs()).toEqual([7, 8, 9]);
  });

  it("a denial ends the watch; a lost position does not", () => {
    const w = make();
    begin(w);
    send({ type: "gps.error", error: "unavailable" });
    expect(state).toMatchObject({ error: "unavailable", watching: true });
    send({ type: "gps.error", error: "denied" });
    expect(state).toMatchObject({ error: "denied", watching: false });
    expect(sub).toBeNull();
  });

  it("the app stopping its GPS ends the watch without asking it to stop again", () => {
    const w = make();
    begin(w);
    send({ type: "gps.state", running: false });
    expect(state.watching).toBe(false);
    w.stop();
    expect(posted.filter((m) => m.type === "gps.stop")).toHaveLength(0);
  });
});

describe("createNativeGeoWatch: restarts and second gaps", () => {
  it("a second gap inside the held fixes is drained once more, then given up", () => {
    const w = make();
    begin(w);
    send({ type: "gps.fix", fix: f(1) });
    send({ type: "gps.fix", fix: f(5) });
    send({ type: "gps.fix", fix: f(8) });
    expect(posted.at(-1)).toEqual({ type: "gps.drain", after: 1 });
    // A partial answer: 2–4 come, 6–7 do not.
    send({ type: "gps.fixes", after: 1, fixes: [f(2), f(3), f(4)] });
    expect(seqs()).toEqual([1, 2, 3, 4, 5]);
    expect(posted.at(-1)).toEqual({ type: "gps.drain", after: 5 });
    send({ type: "gps.fixes", after: 5, fixes: [f(6), f(7)] });
    expect(seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("an answer to another drain is not taken as this one's", () => {
    const w = make();
    begin(w);
    send({ type: "gps.fix", fix: f(1) });
    send({ type: "gps.fix", fix: f(3) });
    send({ type: "gps.fixes", after: 9, fixes: [] });
    expect(seqs()).toEqual([1]);
    send({ type: "gps.fixes", after: 1, fixes: [f(2)] });
    expect(seqs()).toEqual([1, 2, 3]);
  });

  it("a lower number with a newer time is the app's GPS started over: counted from there", () => {
    const w = make();
    begin(w);
    send({ type: "gps.fix", fix: f(4) });
    send({ type: "gps.fix", fix: { ...f(1), timestamp: 50_000 } });
    send({ type: "gps.fix", fix: { ...f(2), timestamp: 51_000 } });
    expect(seen.map((x) => x.timestamp)).toEqual([4_000, 50_000, 51_000]);
  });

  it("the app stopping its GPS clears the fix and the pending drain", () => {
    const w = make();
    begin(w);
    send({ type: "gps.fix", fix: f(1) });
    send({ type: "gps.fix", fix: f(3) });
    send({ type: "gps.state", running: false });
    expect(state).toMatchObject({ watching: false, position: null });
    runTimers();
    expect(seqs()).toEqual([1]);
    // Started again: counts afresh.
    begin(w);
    send({ type: "gps.fix", fix: f(1) });
    expect(seqs()).toEqual([1, 1]);
  });

  it("a resume only takes up a running GPS: the app's 'not running' ends the watch", () => {
    const w = make();
    w.start({ resume: true });
    expect(posted[0]).toEqual({ type: "gps.start", resume: true });
    send({ type: "gps.state", running: false });
    expect(state).toMatchObject({ watching: false, position: null });
    expect(posted.filter((m) => m.type === "gps.stop")).toHaveLength(0);
  });

  it("on start, judges every fix the app holds (a reload while the GPS ran), live fixes after them", () => {
    const w = make();
    w.start({ resume: true });
    send({ type: "gps.state", running: true });
    send({ type: "gps.fix", fix: f(41) });
    expect(seqs()).toEqual([]);
    send({ type: "gps.fixes", after: 0, fixes: [f(38), f(39), f(40)] });
    expect(seqs()).toEqual([38, 39, 40, 41]);
  });

  it("a reload's drain passes on only fixes newer than the ones an earlier page of the tab passed on (memo)", () => {
    let stored = 0;
    const memo = { get: () => stored, set: (ts: number) => { stored = ts; } };
    const a = createNativeGeoWatch({ ...deps(), memo }, (p) => { state = { ...state, ...p }; }, (x) => seen.push(x));
    begin(a);
    send({ type: "gps.fix", fix: f(1) });
    send({ type: "gps.fix", fix: f(2) });
    expect(stored).toBe(2_000);
    a.dispose();
    seen = [];
    const b = createNativeGeoWatch({ ...deps(), memo }, (p) => { state = { ...state, ...p }; }, (x) => seen.push(x));
    b.start({ resume: true });
    send({ type: "gps.fixes", after: 0, fixes: [f(1), f(2), f(3), f(4)] });
    expect(seqs()).toEqual([3, 4]);
    // The count went on through the skipped ones: no gap asked for.
    send({ type: "gps.fix", fix: f(5) });
    expect(seqs()).toEqual([3, 4, 5]);
  });

  it("tells the app it is alive every minute also without fixes, and not after a stop", () => {
    const w = make();
    begin(w);
    const beats = () => timers.filter((t) => !t.done && t.ms === HEARTBEAT_MS);
    expect(beats()).toHaveLength(1);
    runTimers();
    expect(posted.filter((m) => m.type === "gps.alive")).toHaveLength(1);
    expect(beats()).toHaveLength(1);
    w.stop();
    runTimers();
    expect(posted.filter((m) => m.type === "gps.alive")).toHaveLength(1);
  });
});

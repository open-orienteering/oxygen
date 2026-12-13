/** GPS auto-marking while placing or collecting (docs/course-editor.md §9 "Field tasks", row L4). */
import { describe, expect, it } from "vitest";
import { AUTO_MARK, AUTO_START, autoStep, type AutoFix, type AutoRow, type AutoState } from "../auto-mark";

// 1:10 000: 1 mm on paper is 10 m on the ground.
const SCALE = 10_000;
const mm = (m: number) => m / 10;
const rows = (over: Partial<Record<number, Partial<AutoRow>>> = {}): AutoRow[] => ([
  { id: 1, kind: "start", pt: { x: 0, y: 0 }, done: false },
  { id: 31, kind: "control", pt: { x: mm(100), y: 0 }, done: false },
  { id: 32, kind: "control", pt: { x: mm(200), y: 0 }, done: false },
  { id: 33, kind: "control", pt: null, done: false },
] as AutoRow[]).map((r) => ({ ...r, ...over[r.id] }));

/** Feeds fixes `stepMs` apart at ground metres `xs` (y 0); returns the marks and the last state. */
function walk(xs: number[], o: { stepMs?: number; accuracyM?: number; speed?: number | null; rowsAt?: (i: number) => AutoRow[]; state?: AutoState; t0?: number } = {}) {
  let state = o.state ?? AUTO_START;
  const marks: number[] = [];
  let weak = false;
  const t0 = o.t0 ?? 1_000_000;
  xs.forEach((x, i) => {
    const ts = t0 + i * (o.stepMs ?? 2_000);
    const fix: AutoFix = { pt: { x: mm(x), y: 0 }, accuracyM: o.accuracyM ?? 5, timestamp: ts, speed: o.speed === undefined ? 0.3 : o.speed };
    const r = autoStep(state, fix, o.rowsAt ? o.rowsAt(i) : rows(), SCALE, ts + 500);
    state = r.state;
    weak = r.weak;
    if (r.mark) marks.push(r.mark.id);
  });
  return { marks, state, weak };
}

describe("autoStep", () => {
  it("marks a control after three fixes over five seconds within ten metres", () => {
    expect(walk([98, 101, 103]).marks).toEqual([]);
    expect(walk([98, 101, 103, 99]).marks).toEqual([31]);
  });

  it("does not mark when walking past at running pace or when the device reports speed", () => {
    expect(walk([80, 95, 105, 120], { stepMs: 1_000 }).marks).toEqual([]);
    expect(walk([100, 100, 100, 100], { speed: 3.5 }).marks).toEqual([]);
    // No speed reported: the dwell alone decides.
    expect(walk([100, 100, 100, 100], { speed: null }).marks).toEqual([31]);
  });

  it("does not mark when walking through the circle at an ordinary pace (review 2026-12-13)", () => {
    // 1.5 m/s with a reported speed: never standing.
    expect(walk([92, 93.5, 95, 96.5, 98, 99.5, 101, 102.5, 104, 105.5], { stepMs: 1_000, speed: 1.5 }).marks).toEqual([]);
    // No speed reported, an ordinary walk (1.4 m/s): more than the spread from where the count began within 5 s.
    expect(walk([90, 91.4, 92.8, 94.2, 95.6, 97, 98.4, 99.8, 101.2, 102.6, 104, 105.4, 106.8, 108.2], { stepMs: 1_000, speed: null }).marks).toEqual([]);
    // Standing still with the usual jitter, no speed: marked.
    expect(walk([98, 102, 99, 103, 98, 101], { stepMs: 1_000, speed: null }).marks).toEqual([31]);
  });

  it("says when two controls are too close to mark", () => {
    const close = rows({ 32: { pt: { x: mm(108), y: 0 } } });
    const r = autoStep(AUTO_START, { pt: { x: mm(104), y: 0 }, accuracyM: 5, timestamp: 1, speed: 0 }, close, SCALE, 1);
    expect(r.close).toBe(true);
    expect(autoStep(AUTO_START, { pt: { x: mm(100), y: 0 }, accuracyM: 5, timestamp: 1, speed: 0 }, rows(), SCALE, 1).close).toBe(false);
  });

  it("widens the radius to the fix's accuracy up to twenty metres, and no further", () => {
    expect(walk([115, 115, 115, 115], { accuracyM: 8 }).marks).toEqual([]);
    expect(walk([115, 115, 115, 115], { accuracyM: 18 }).marks).toEqual([31]);
    expect(walk([125, 125, 125, 125], { accuracyM: 20 }).marks).toEqual([]);
  });

  it("a weak or old fix counts nothing and says so", () => {
    const w = walk([100, 100, 100, 100], { accuracyM: 25 });
    expect(w.marks).toEqual([]);
    expect(w.weak).toBe(true);
    const fix: AutoFix = { pt: { x: mm(100), y: 0 }, accuracyM: 5, timestamp: 0, speed: 0 };
    expect(autoStep(AUTO_START, fix, rows(), SCALE, AUTO_MARK.maxAgeMs + 1).weak).toBe(true);
  });

  it("skips a fix seen before (same time)", () => {
    const fix: AutoFix = { pt: { x: mm(100), y: 0 }, accuracyM: 5, timestamp: 5, speed: 0 };
    const a = autoStep(AUTO_START, fix, rows(), SCALE, 10);
    expect(autoStep(a.state, fix, rows(), SCALE, 10).state).toBe(a.state);
  });

  it("keeps the candidate through a fix just outside, starts over beyond the hysteresis", () => {
    expect(walk([100, 100, 115, 100, 100]).marks).toEqual([31]);
    expect(walk([100, 100, 130, 100, 100]).marks).toEqual([]);
  });

  it("marks only controls of the list, never the start, never one already done", () => {
    expect(walk([0, 0, 0, 0]).marks).toEqual([]);
    expect(walk([100, 100, 100, 100], { rowsAt: () => rows({ 31: { done: true } }) }).marks).toEqual([]);
  });

  it("marks nothing when two controls are within the radius", () => {
    const close = (): AutoRow[] => [{ id: 31, kind: "control", pt: { x: mm(100), y: 0 }, done: false }, { id: 32, kind: "control", pt: { x: mm(108), y: 0 }, done: false }];
    expect(walk([104, 104, 104, 104], { rowsAt: close }).marks).toEqual([]);
  });

  it("an un-mark while standing there is not marked again until the setter has been 30 m away", () => {
    const first = walk([100, 100, 100, 100]);
    expect(first.marks).toEqual([31]);
    // The page shows it done, then the setter undoes it.
    const done = walk([100], { state: first.state, rowsAt: () => rows({ 31: { done: true } }), t0: 2_000_000 });
    const again = walk([100, 100, 100, 100, 100], { state: done.state, t0: 3_000_000 });
    expect(again.marks).toEqual([]);
    expect(again.state.suppressed.has(31)).toBe(true);
    const away = walk([140], { state: again.state, t0: 4_000_000 });
    expect(away.state.suppressed.has(31)).toBe(false);
    expect(walk([100, 100, 100, 100], { state: away.state, t0: 5_000_000 }).marks).toEqual([31]);
  });

  it("a poor fix far away does not re-arm an un-marked control", () => {
    const first = walk([100, 100, 100, 100]);
    const done = walk([100], { state: first.state, rowsAt: () => rows({ 31: { done: true } }), t0: 2_000_000 });
    const again = walk([100], { state: done.state, t0: 3_000_000 });
    expect(again.state.suppressed.has(31)).toBe(true);
    // A ±50 m fix jumping 60 m away: too poor to count, still suppressed.
    const jump = walk([160], { state: again.state, accuracyM: 50, t0: 4_000_000 });
    expect(jump.weak).toBe(true);
    expect(jump.state.suppressed.has(31)).toBe(true);
    expect(walk([100, 100, 100, 100], { state: jump.state, t0: 5_000_000 }).marks).toEqual([]);
  });

  it("an undo before the next fix is still an un-mark: not marked again", () => {
    const first = walk([100, 100, 100, 100]);
    expect(first.state.done.has(31)).toBe(true);
    // The very next fix already sees it not done (undone at once).
    expect(walk([100, 100, 100, 100, 100], { state: first.state, t0: 2_000_000 }).marks).toEqual([]);
  });

  it("moves on to the next control", () => {
    expect(walk([100, 100, 100, 100, 150, 200, 200, 200, 200], { rowsAt: (i) => rows(i >= 4 ? { 31: { done: true } } : {}) }).marks).toEqual([31, 32]);
  });
});

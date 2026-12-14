/**
 * Shared test vectors for the arrival rule (docs/system/android-app.md "Marking in the app"): the Oxygen app runs a
 * Kotlin port of `autoStep` in its GPS service, and replays this file in its own unit tests (copied into the app's
 * `src/test/resources`). Here the file is checked against `autoStep`; `UPDATE_VECTORS=1` writes it anew after a
 * change of the rule (then copy it to the app and port the change).
 *
 * Units: metres on the ground, as the app works (`mapScale` 1000: 1 "mm" is 1 m).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AUTO_MARK, AUTO_START, autoStep, type AutoRow, type AutoState } from "../auto-mark";

const FILE = new URL("../../../../../../docs/system/android-app/auto-mark-vectors.json", import.meta.url);

type Row = { id: number; kind: AutoRow["kind"]; x: number; y: number };
type In = { x: number; y: number; accuracyM: number; timestamp: number; speed: number | null; now: number; done: number[] };
type Expect = { mark: number | null; distanceM: number | null; weak: boolean; close: boolean; candidate: number | null; count: number; suppressed: number[] };
type Case = { name: string; rows: Row[]; steps: { fix: Omit<In, "now" | "done">; now: number; done: number[]; expect: Expect }[] };

const ROWS: Row[] = [
  { id: 1, kind: "start", x: 0, y: 0 },
  { id: 31, kind: "control", x: 100, y: 0 },
  { id: 32, kind: "control", x: 200, y: 0 },
  { id: 33, kind: "control", x: 300, y: 40 },
  { id: 2, kind: "finish", x: 400, y: 0 },
];

/** Fixes every `stepMs` from t0 at the points given; `done` per step (default none). */
function steps(pts: [number, number][], o: { stepMs?: number; accuracyM?: number | ((i: number) => number); speed?: number | null | ((i: number) => number | null); lagMs?: number; done?: (i: number) => number[]; sameTsAt?: number } = {}): In[] {
  const t0 = 1_800_000_000_000;
  return pts.map(([x, y], i) => {
    const ts = t0 + (o.sameTsAt !== undefined && i > o.sameTsAt ? i - 1 : i) * (o.stepMs ?? 2000);
    const acc = typeof o.accuracyM === "function" ? o.accuracyM(i) : o.accuracyM ?? 5;
    const sp = typeof o.speed === "function" ? o.speed(i) : o.speed === undefined ? 0.3 : o.speed;
    return { x, y, accuracyM: acc, timestamp: ts, speed: sp, now: ts + (o.lagMs ?? 500), done: o.done ? o.done(i) : [] };
  });
}

const line = (from: number, to: number, n: number, y = 0): [number, number][] => Array.from({ length: n }, (_, i) => [from + ((to - from) * i) / Math.max(1, n - 1), y]);
const stand = (x: number, y: number, n: number, jitter = 1): [number, number][] => Array.from({ length: n }, (_, i) => [x + (i % 2 ? jitter : -jitter), y + (i % 3 ? jitter : 0)]);

/** A small deterministic generator for the random walks. */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

function randomWalk(seed: number): In[] {
  const r = lcg(seed);
  let x = r() * 300, y = r() * 60 - 20;
  const out: [number, number][] = [];
  const speeds: (number | null)[] = [];
  const accs: number[] = [];
  for (let i = 0; i < 40; i++) {
    const still = r() < 0.4;
    if (!still) { x += (r() - 0.5) * 8; y += (r() - 0.5) * 8; }
    out.push([Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
    speeds.push(r() < 0.2 ? null : Math.round((still ? r() * 0.8 : r() * 3) * 100) / 100);
    accs.push(Math.round((2 + r() * 22) * 10) / 10);
  }
  return steps(out, { stepMs: 1000 + Math.floor(r() * 2000), accuracyM: (i) => accs[i], speed: (i) => speeds[i] });
}

const INPUTS: { name: string; rows?: Row[]; ins: In[] }[] = [
  { name: "dwell marks", ins: steps(stand(100, 0, 6)) },
  { name: "walk-through at 1.4 m/s does not mark", ins: steps(line(70, 130, 30), { stepMs: 1000, speed: 1.4 }) },
  { name: "slow walk without a reported speed", ins: steps(line(85, 115, 12), { stepMs: 2000, speed: null }) },
  { name: "weak accuracy", ins: steps(stand(100, 0, 6), { accuracyM: 25 }) },
  { name: "stale fix", ins: steps(stand(100, 0, 6), { lagMs: 15_000 }) },
  { name: "duplicate timestamp", ins: steps(stand(100, 0, 6), { sameTsAt: 2 }) },
  { name: "two controls close", rows: [{ id: 41, kind: "control", x: 100, y: 0 }, { id: 42, kind: "control", x: 108, y: 0 }], ins: steps(stand(104, 0, 6)) },
  { name: "hysteresis band keeps the candidate", ins: steps([[100, 0], [101, 0], [115, 0], [101, 0], [100, 0], [100, 1]]) },
  { name: "spread over 6 m starts over", ins: steps([[96, 0], [104, 0], [96, 0], [104, 0], [96, 0], [104, 0], [96, 0]]) },
  { name: "speed over 2.5 m/s", ins: steps(stand(100, 0, 6), { speed: 3 }) },
  { name: "moving over 1 m/s while near", ins: steps(stand(100, 0, 6), { speed: 1.2 }) },
  { name: "done control is not marked", ins: steps(stand(100, 0, 6), { done: () => [31] }) },
  { name: "start and finish are never marked", ins: steps([...stand(0, 0, 5), ...stand(400, 0, 5)]) },
  { name: "undo while standing, re-armed past 30 m", ins: steps([...stand(100, 0, 6), ...stand(100, 0, 4), ...line(100, 140, 5), ...line(140, 100, 5), ...stand(100, 0, 5)], { done: (i) => (i >= 4 && i < 7 ? [31] : []) }) },
  { name: "radius clamps to accuracy", ins: steps(stand(117, 0, 6), { accuracyM: 18 }) },
  { name: "radius at least 10 m", ins: steps(stand(112, 0, 6), { accuracyM: 3 }) },
  { name: "two controls in a row", ins: steps([...stand(100, 0, 5), ...line(105, 195, 10), ...stand(200, 0, 5)], { done: (i) => (i >= 4 ? [31] : []) }) },
  ...Array.from({ length: 20 }, (_, k) => ({ name: `random walk ${k + 1}`, ins: randomWalk(1000 + k) })),
];

function run(name: string, rows: Row[], ins: In[]): Case {
  let state: AutoState = AUTO_START;
  return {
    name, rows,
    steps: ins.map((s) => {
      const r = autoStep(state, { pt: { x: s.x, y: s.y }, accuracyM: s.accuracyM, timestamp: s.timestamp, speed: s.speed },
        rows.map((row) => ({ id: row.id, kind: row.kind, pt: { x: row.x, y: row.y }, done: s.done.includes(row.id) })), 1000, s.now);
      state = r.state;
      return {
        fix: { x: s.x, y: s.y, accuracyM: s.accuracyM, timestamp: s.timestamp, speed: s.speed }, now: s.now, done: s.done,
        expect: { mark: r.mark?.id ?? null, distanceM: r.mark?.distanceM ?? null, weak: r.weak, close: !!r.close, candidate: r.state.candidate, count: r.state.count, suppressed: [...r.state.suppressed].sort((a, b) => a - b) },
      };
    }),
  };
}

const built = () => ({
  about: "Arrival rule vectors: packages/web/src/lib/editor/__tests__/auto-mark.vectors.test.ts writes them from autoStep; the Oxygen app's AutoMark.kt replays them. Metres, mapScale 1000.",
  constants: AUTO_MARK,
  cases: INPUTS.map((c) => run(c.name, c.rows ?? ROWS, c.ins)),
});

describe("arrival rule vectors (the app's port replays them)", () => {
  it("the checked-in file is what autoStep gives", () => {
    const now = built();
    if (process.env.UPDATE_VECTORS) writeFileSync(FILE, JSON.stringify(now) + "\n");
    expect(JSON.parse(readFileSync(FILE, "utf8"))).toEqual(now);
  });

  it("the cases show the rule's outcomes, not only quiet walks", () => {
    const cases = built().cases;
    const marks = (name: string) => cases.find((c) => c.name === name)!.steps.filter((s) => s.expect.mark !== null).map((s) => s.expect.mark);
    expect(marks("dwell marks")).toEqual([31]);
    expect(marks("walk-through at 1.4 m/s does not mark")).toEqual([]);
    expect(marks("two controls close")).toEqual([]);
    expect(marks("done control is not marked")).toEqual([]);
    expect(marks("start and finish are never marked")).toEqual([]);
    expect(marks("undo while standing, re-armed past 30 m")).toEqual([31, 31]);
    expect(marks("two controls in a row")).toEqual([31, 32]);
    expect(cases.some((c) => c.name.startsWith("random") && c.steps.some((s) => s.expect.mark !== null))).toBe(true);
    expect(cases.some((c) => c.steps.some((s) => s.expect.weak))).toBe(true);
    expect(cases.some((c) => c.steps.some((s) => s.expect.close))).toBe(true);
  });
});

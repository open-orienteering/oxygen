/**
 * Auto-marking over a batch of fixes (docs/course-editor.md §9 "Field tasks", "In the Oxygen app";
 * `lib/editor/auto-batch.ts`).
 */
import { describe, expect, it } from "vitest";
import { AUTO_MARK, AUTO_START } from "../auto-mark";
import { autoBatch } from "../auto-batch";
import type { FieldRow } from "../field";
import type { GeolocationFix } from "../../geo-watch";

// 1:10 000; a fix's `lat` is its ground metres east of the origin (see `toPaper`).
const SCALE = 10_000;
const mm = (m: number) => m / 10;
const toPaper = (f: GeolocationFix) => ({ x: mm(f.lat), y: 0 });
const row = (id: number, x: number, over: Partial<FieldRow> = {}): FieldRow => ({ id, code: String(id), kind: "control", pt: { x: mm(x), y: 0 }, distanceM: null, bearingDeg: null, checked: false, out: false, collected: false, ...over });
const ROWS = [row(31, 100), row(32, 200)];
const T0 = 1_000_000;
/** Fixes 2 s apart at ground metres `xs`. */
const fixes = (xs: number[], o: { native?: boolean; t0?: number } = {}): GeolocationFix[] =>
  xs.map((x, i) => ({ lat: x, lng: 0, accuracy: 5, timestamp: (o.t0 ?? T0) + i * 2_000, speed: 0.3, ...(o.native ? { native: true } : {}) }));

describe("autoBatch", () => {
  it("an app fix is judged at its own time: a late burst still marks, dated by the fix that made it", () => {
    const late = T0 + 10 * 60_000;
    const r = autoBatch(AUTO_START, fixes([100, 100, 100, 100], { native: true }), ROWS, "out", SCALE, { hidden: true, now: late, toPaper });
    expect(r.marks.map((m) => m.id)).toEqual([31]);
    expect(r.marks[0].at).toBe(new Date(T0 + 6_000).toISOString());
    expect(r.marks[0].fix).toMatchObject({ distanceM: 0, accuracyM: 5 });
    expect(r.weak).toBe(false);
  });

  it("a page fix is judged at now: the same late burst is too old to count", () => {
    const late = T0 + 10 * 60_000;
    expect(late - T0).toBeGreaterThan(AUTO_MARK.maxAgeMs);
    const r = autoBatch(AUTO_START, fixes([100, 100, 100, 100]), ROWS, "out", SCALE, { hidden: false, now: late, toPaper });
    expect(r.marks).toEqual([]);
    expect(r.weak).toBe(true);
  });

  it("skips the page's own fixes while hidden, not the app's", () => {
    const now = T0 + 6_500;
    expect(autoBatch(AUTO_START, fixes([100, 100, 100, 100]), ROWS, "out", SCALE, { hidden: true, now, toPaper })).toMatchObject({ marks: [], weak: null });
    expect(autoBatch(AUTO_START, fixes([100, 100, 100, 100]), ROWS, "out", SCALE, { hidden: false, now, toPaper }).marks.map((m) => m.id)).toEqual([31]);
  });

  it("a control marked earlier in the batch counts as done for the later fixes", () => {
    // Standing at 31, then at 32, all in one batch: each marked once.
    const r = autoBatch(AUTO_START, fixes([100, 100, 100, 100, 100, 100, 200, 200, 200, 200], { native: true }), ROWS, "out", SCALE, { hidden: true, now: 0, toPaper });
    expect(r.marks.map((m) => m.id)).toEqual([31, 32]);
  });

  it("a row already marked for the task is left alone; a fix off the map is skipped", () => {
    const r = autoBatch(AUTO_START, fixes([100, 100, 100, 100], { native: true }), [row(31, 100, { out: true })], "out", SCALE, { hidden: true, now: 0, toPaper });
    expect(r.marks).toEqual([]);
    expect(autoBatch(AUTO_START, fixes([100], { native: true }), ROWS, "out", SCALE, { hidden: true, now: 0, toPaper: () => null })).toMatchObject({ marks: [], weak: null, state: AUTO_START });
  });
});

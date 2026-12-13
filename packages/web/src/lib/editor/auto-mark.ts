/**
 * GPS auto-marking while placing or collecting (docs/course-editor.md §9 "Field tasks", row L4). Pure, no DOM:
 * the page feeds it each fix (`useAutoMark`), and a future native app with background GPS can feed it the same way.
 *
 * A control is marked when the setter has stood at it: the fix is close enough, for long enough, slowly enough,
 * and no other control of the list is as close. The user's pick (2026-12-11): mark at once, with a buzz or beep;
 * undo is the row's toggle or Undo.
 *
 * 1. **Good fixes only**: accuracy ±`maxAccuracyM` or better, at most `maxAgeMs` old; a fix already seen (same
 *    time) is skipped. A worse fix starts the count over and reports `weak`.
 * 2. **Close enough**: within `R = clamp(accuracy, minRadiusM, maxRadiusM)` of the control (unrounded ground
 *    metres), and not faster than `maxSpeedMps` when the device reports a speed.
 * 3. **Long enough, standing**: `dwellFixes` counting fixes in a row spanning at least `dwellMs`, all within
 *    `dwellSpreadM` of the first of them and none faster than `dwellMaxSpeedMps` when a speed is reported: walking
 *    through the circle at an ordinary pace does not count (the review of 2026-12-13), stopping to hang the control
 *    does. A fix that breaks this starts the count over from itself. A fix farther than `R + hysteresisM` from the
 *    candidate starts over.
 * 4. **Only the list in scope** (the picked setter map's controls, else the course's), controls only: start and
 *    finish are marked by hand. Two controls within R: nothing is marked, and the step says so (`close`).
 * 5. **Never un-marks**; a control that was un-marked while the setter stood at it (an undone auto-mark) is not
 *    marked again until the fix has been more than `rearmM` from it.
 *
 * The numbers are first guesses, for the forest test to tune (as D9's).
 */

type Pt = { x: number; y: number };

export const AUTO_MARK = {
  maxAccuracyM: 20,
  maxAgeMs: 10_000,
  minRadiusM: 10,
  maxRadiusM: 20,
  maxSpeedMps: 2.5,
  hysteresisM: 10,
  dwellFixes: 3,
  dwellMs: 5_000,
  dwellSpreadM: 10,
  dwellMaxSpeedMps: 1,
  rearmM: 30,
} as const;

/** A fix on paper with what the rules need. */
export interface AutoFix {
  pt: Pt;
  accuracyM: number;
  /** When the device took it (ms). */
  timestamp: number;
  speed: number | null;
}

export interface AutoRow {
  id: number;
  kind: "control" | "start" | "finish";
  pt: Pt | null;
  /** Already marked for the task. */
  done: boolean;
}

export interface AutoState {
  candidate: number | null;
  count: number;
  /** The candidate's first counting fix (ms). */
  since: number;
  /** Where that fix was (paper mm). */
  anchor: Pt | null;
  lastTs: number | null;
  /** Controls un-marked while the setter stood at them: not marked again before `rearmM`. */
  suppressed: ReadonlySet<number>;
  /** The controls done at the last step (an un-mark shows as done → not done). */
  done: ReadonlySet<number>;
}

export const AUTO_START: AutoState = { candidate: null, count: 0, since: 0, anchor: null, lastTs: null, suppressed: new Set(), done: new Set() };

export interface AutoStep {
  state: AutoState;
  /** The control to mark now, and how far the fix was from it (m). */
  mark: { id: number; distanceM: number } | null;
  /** The fix was too poor (or too old) to count. */
  weak: boolean;
  /** Two controls or more within the radius: none is marked (mark by hand). */
  close?: boolean;
}

const groundM = (a: Pt, b: Pt, mapScale: number) => (Math.hypot(b.x - a.x, b.y - a.y) * mapScale) / 1000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function autoStep(prev: AutoState, fix: AutoFix, rows: readonly AutoRow[], mapScale: number, now: number): AutoStep {
  if (prev.lastTs === fix.timestamp) return { state: prev, mark: null, weak: false, close: false };
  const controls = rows.filter((r): r is AutoRow & { pt: Pt } => r.kind === "control" && !!r.pt);
  const dist = new Map(controls.map((r) => [r.id, groundM(fix.pt, r.pt, mapScale)]));
  const doneNow = new Set(controls.filter((r) => r.done).map((r) => r.id));
  const R = clamp(fix.accuracyM, AUTO_MARK.minRadiusM, AUTO_MARK.maxRadiusM);
  const good = fix.accuracyM <= AUTO_MARK.maxAccuracyM && now - fix.timestamp <= AUTO_MARK.maxAgeMs;
  // An un-mark while standing at a control (an undone auto-mark): leave it alone until a good fix shows the setter
  // has walked off (a poor fix's jump does not re-arm it).
  const suppressed = new Set(good ? [...prev.suppressed].filter((id) => (dist.get(id) ?? Infinity) <= AUTO_MARK.rearmM) : prev.suppressed);
  for (const id of prev.done) if (!doneNow.has(id) && (dist.get(id) ?? Infinity) <= R + AUTO_MARK.hysteresisM) suppressed.add(id);
  const base = { ...prev, lastTs: fix.timestamp, suppressed, done: doneNow };
  const reset = (weak = false, close = false): AutoStep => ({ state: { ...base, candidate: null, count: 0, since: 0, anchor: null }, mark: null, weak, close });

  if (!good) return reset(true);
  if (fix.speed !== null && fix.speed > AUTO_MARK.maxSpeedMps) return reset();
  const within = controls.filter((r) => dist.get(r.id)! <= R);
  if (within.length === 0) {
    const d = prev.candidate !== null ? dist.get(prev.candidate) : undefined;
    // Between R and R + hysteresis: this fix does not count, the candidate is kept.
    if (d !== undefined && d <= R + AUTO_MARK.hysteresisM) return { state: base, mark: null, weak: false, close: false };
    return reset();
  }
  if (within.length > 1) return reset(false, true);
  const [r] = within;
  if (r.done || suppressed.has(r.id)) return reset();
  // Still standing: near where the count began, and not moving on (a reported speed). Else the count begins here.
  const moving = fix.speed !== null && fix.speed > AUTO_MARK.dwellMaxSpeedMps;
  const same = prev.candidate === r.id && !moving && !!prev.anchor && groundM(prev.anchor, fix.pt, mapScale) <= AUTO_MARK.dwellSpreadM;
  const count = same ? prev.count + 1 : 1;
  const since = same ? prev.since : fix.timestamp;
  const anchor = same ? prev.anchor : fix.pt;
  if (count >= AUTO_MARK.dwellFixes && fix.timestamp - since >= AUTO_MARK.dwellMs) {
    // Counted as done from now: an undo before the next fix is still seen as an un-mark (and not marked again).
    return { state: { ...base, candidate: null, count: 0, since: 0, anchor: null, done: new Set([...doneNow, r.id]) }, mark: { id: r.id, distanceM: Math.round(dist.get(r.id)!) }, weak: false, close: false };
  }
  return { state: { ...base, candidate: r.id, count, since, anchor }, mark: null, weak: false, close: false };
}

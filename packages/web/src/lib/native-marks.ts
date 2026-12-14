/**
 * GPS marks made by the Oxygen app itself (docs/system/android-app.md "Marking in the app"; the race-day field test
 * of 2026-12-13): the phone froze the page with the screen off, so the page's arrival rule, beep and send only ran on
 * unlock. From app 0.2 the page hands the app the controls of the task (`mark.targets`); the app's GPS service runs
 * the same rule (a port of `autoStep`, held to it by shared test vectors), beeps at once, keeps each mark on disk and
 * sends it itself (`fieldMark.set` with the WebView's sign-in). The page shows the app's marks (`mark.state`) and never
 * sends them. Pure helpers; the hook is `pages/editor/useNativeMarks.ts`.
 */

import type { ControlMarkEntry } from "./offline/control-outbox";
import type { FieldRow } from "./editor/field";
import type { NativeMark, NativeMarkTask, NativeTarget } from "./native-bridge";

type Pt = { x: number; y: number };
type LatLng = { lat: number; lng: number };

/** How long the page waits for the app's first `mark.state` before it marks by itself (an app older than 0.2). */
export const NATIVE_ACK_MS = 2000;

/** The task's controls for the app: controls only (start and finish are marked by hand), with a position. */
export function buildTargets(rows: readonly FieldRow[], task: NativeMarkTask, toGeo: (pt: Pt) => LatLng | null): NativeTarget[] {
  const out: NativeTarget[] = [];
  for (const r of rows) {
    if (r.kind !== "control" || !r.pt) continue;
    const g = toGeo(r.pt);
    if (!g) continue;
    out.push({ id: r.id, code: r.code, lat: round7(g.lat), lng: round7(g.lng), done: task === "out" ? r.out : r.collected });
  }
  return out;
}

const round7 = (v: number) => Math.round(v * 1e7) / 1e7;

/**
 * The app's marks that are not on the server yet, as outbox entries for the page's overlay (shown at once, as the
 * page's own queued marks are). Sent marks are the server's (the refetch shows them); refused ones are not shown.
 */
export function appMarkEntries(marks: readonly NativeMark[], event: string): ControlMarkEntry[] {
  return marks
    .filter((m) => m.event === event && m.status === "pending")
    .sort((a, b) => a.n - b.n)
    .map((m) => ({
      kind: "mark", competitionId: event, controlId: m.controlId, mark: m.mark, on: true, at: new Date(m.at).toISOString(), via: "gps",
      fix: m.fix, opId: m.opId, status: "pending", rev: 0, attempts: 0, createdAt: m.at,
    }));
}

/** The highest app mark the page has taken in: `seen` of the next `mark.targets`. */
export function seenOf(marks: readonly NativeMark[], event: string, prev: number): number {
  let seen = prev;
  for (const m of marks) if (m.event === event && m.n > seen) seen = m.n;
  return seen;
}

/** Marks that turned `sent` since the last state (the page refetches the marks then). */
export function newlySent(prev: readonly NativeMark[], next: readonly NativeMark[]): NativeMark[] {
  const was = new Map(prev.map((m) => [m.opId, m.status]));
  return next.filter((m) => m.status === "sent" && was.get(m.opId) !== "sent");
}

/** Marks that are new to the page (a beep was heard; the page counts it as the setter's activity). */
export function newMarks(prev: readonly NativeMark[], next: readonly NativeMark[]): NativeMark[] {
  const was = new Set(prev.map((m) => m.opId));
  return next.filter((m) => !was.has(m.opId));
}

/** Counts for the page's "N marks waiting" line. */
export function appMarkCounts(marks: readonly NativeMark[], event: string): { pending: number; failed: number } {
  let pending = 0, failed = 0;
  for (const m of marks) {
    if (m.event !== event) continue;
    if (m.status === "pending") pending++;
    else if (m.status === "failed") failed++;
  }
  return { pending, failed };
}

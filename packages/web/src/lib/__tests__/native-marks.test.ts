/** Marking in the Oxygen app (docs/system/android-app.md "Marking in the app"; `lib/native-marks.ts`). */
import { describe, expect, it } from "vitest";
import { appMarkCounts, appMarkEntries, buildTargets, newMarks, newlySent, seenOf } from "../native-marks";
import type { FieldRow } from "../editor/field";
import type { NativeMark } from "../native-bridge";

const row = (id: number, kind: FieldRow["kind"], pt: FieldRow["pt"], o: Partial<FieldRow> = {}): FieldRow =>
  ({ id, code: String(id), kind, pt, distanceM: null, bearingDeg: null, checked: false, out: false, collected: false, ...o });
const toGeo = (pt: { x: number; y: number }) => (pt.x < 0 ? null : { lat: 59 + pt.y / 1e5, lng: 18 + pt.x / 1e5 + 1e-9 });

const mark = (n: number, o: Partial<NativeMark> = {}): NativeMark =>
  ({ n, opId: `op-${n}`, event: "ev", controlId: 30 + n, mark: "out", at: 1_797_166_800_000 + n, fix: null, status: "pending", error: null, ...o });

describe("buildTargets", () => {
  it("controls with a position and a place on the earth only, done for the task, rounded to 7 decimals", () => {
    const rows = [row(1, "start", { x: 0, y: 0 }), row(31, "control", { x: 10, y: 20 }, { out: true }), row(32, "control", null), row(33, "control", { x: -1, y: 0 }), row(34, "control", { x: 5, y: 5 }, { collected: true }), row(2, "finish", { x: 1, y: 1 })];
    expect(buildTargets(rows, "out", toGeo)).toEqual([
      { id: 31, code: "31", lat: 59.0002, lng: 18.0001, done: true },
      { id: 34, code: "34", lat: 59.00005, lng: 18.00005, done: false },
    ]);
    expect(buildTargets(rows, "collected", toGeo).map((t) => t.done)).toEqual([false, true]);
  });
});

describe("the app's marks on the page", () => {
  it("pending marks of this event become overlay entries in order; sent and refused ones do not", () => {
    const e = appMarkEntries([mark(2), mark(1, { status: "sent" }), mark(3, { event: "other" }), mark(0, { status: "failed" }), mark(5, { mark: "collected" })], "ev");
    expect(e.map((x) => [x.controlId, x.mark, x.on, x.via, x.opId])).toEqual([[32, "out", true, "gps", "op-2"], [35, "collected", true, "gps", "op-5"]]);
    expect(e[0].at).toBe(new Date(1_797_166_800_002).toISOString());
  });
  it("seen only grows, per event", () => {
    expect(seenOf([mark(2), mark(7, { event: "other" })], "ev", 0)).toBe(2);
    expect(seenOf([mark(2)], "ev", 5)).toBe(5);
  });
  it("tells new and newly sent marks", () => {
    const before = [mark(1), mark(2, { status: "sent" })];
    const after = [mark(1, { status: "sent" }), mark(2, { status: "sent" }), mark(3)];
    expect(newlySent(before, after).map((m) => m.n)).toEqual([1]);
    expect(newMarks(before, after).map((m) => m.n)).toEqual([3]);
  });
  it("counts pending and refused marks of the event", () => {
    expect(appMarkCounts([mark(1), mark(2, { status: "failed" }), mark(3, { status: "sent" }), mark(4, { event: "x" })], "ev")).toEqual({ pending: 1, failed: 1 });
  });
});

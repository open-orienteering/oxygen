import { describe, expect, it } from "vitest";
import { fieldMarkIsSet, fieldMarkStates, type FieldMarkRow } from "../field-marks.js";

const row = (controlId: number, mark: FieldMarkRow["mark"], isSet: boolean, minute: number, via: FieldMarkRow["via"] = "tap"): FieldMarkRow => ({
  controlId, mark, isSet, via, at: new Date(Date.UTC(2026, 11, 13, 8, minute)).toISOString(),
});

describe("fieldMarkStates (docs/course-editor.md §9 \"Field tasks\")", () => {
  it("is empty without rows, and leaves out controls with nothing set", () => {
    expect(fieldMarkStates([])).toEqual([]);
    expect(fieldMarkStates([row(31, "out", true, 0), row(31, "out", false, 1)])).toEqual([]);
  });

  it("takes the newest row per mark by time, not by order", () => {
    const s = fieldMarkStates([row(31, "out", false, 5), row(31, "out", true, 2)]);
    expect(s).toEqual([]);
    const t = fieldMarkStates([row(31, "out", true, 5, "gps"), row(31, "out", false, 2)]);
    expect(t).toEqual([{ controlId: 31, out: { at: row(0, "out", true, 5).at, via: "gps", by: null }, collected: null }]);
  });

  it("a tie in time goes to the row given last", () => {
    expect(fieldMarkStates([row(31, "out", true, 3), row(31, "out", false, 3)])).toEqual([]);
    expect(fieldMarkStates([row(31, "out", false, 3), row(31, "out", true, 3)])).toHaveLength(1);
  });

  it("out and collected are independent: a collect needs no put-out", () => {
    const [s] = fieldMarkStates([row(32, "collected", true, 4)]);
    expect(s.out).toBeNull();
    expect(s.collected?.via).toBe("tap");
  });

  it("putting a control out again after a collect shows it out, not collected; undoing that put-out brings the collect back", () => {
    const placed = [row(33, "out", true, 1), row(33, "collected", true, 2), row(33, "out", true, 3)];
    const [s] = fieldMarkStates(placed);
    expect(fieldMarkIsSet(s, "out")).toBe(true);
    expect(fieldMarkIsSet(s, "collected")).toBe(false);
    const [u] = fieldMarkStates([...placed, row(33, "out", false, 4)]);
    expect(fieldMarkIsSet(u, "out")).toBe(false);
    expect(fieldMarkIsSet(u, "collected")).toBe(true);
  });

  it("a collect after the put-out keeps both", () => {
    const [s] = fieldMarkStates([row(34, "out", true, 1), row(34, "collected", true, 9)]);
    expect(fieldMarkIsSet(s, "out")).toBe(true);
    expect(fieldMarkIsSet(s, "collected")).toBe(true);
  });

  it("sorts by control and keeps controls apart", () => {
    const s = fieldMarkStates([row(40, "out", true, 1), row(35, "collected", true, 1)]);
    expect(s.map((x) => x.controlId)).toEqual([35, 40]);
    expect(fieldMarkIsSet(undefined, "out")).toBe(false);
  });
});

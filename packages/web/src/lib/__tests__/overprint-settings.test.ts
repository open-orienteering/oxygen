import { describe, expect, it } from "vitest";
import { OVERPRINT_MAX_PCT, OVERPRINT_MIN_PCT, overprintFields, overprintOfFields, overprintPct } from "../overprint-settings";

describe("the event's overprint setting (K13, docs/course-layout.md §10 \"Where it is set\")", () => {
  it("shows a stored multiplier in per cent to one decimal, 100 for a missing key", () => {
    expect(overprintPct(undefined)).toBe(100);
    expect(overprintPct(1.2)).toBe(120);
    expect(overprintPct(0.8)).toBe(80);
    expect(overprintPct(1.125)).toBe(112.5);
    // What the field shows stores what was read: an untouched field does not drift.
    expect(overprintOfFields({ circle: String(overprintPct(1.125)), line: "100", number: "100" })).toEqual({ circle: 1.125 });
  });

  it("stores the fields as multipliers, 100 % left out; a comma is a decimal point", () => {
    expect(overprintOfFields({ circle: "100", line: "100", number: "100" })).toEqual({});
    expect(overprintOfFields({ circle: "120", line: "100", number: "90" })).toEqual({ circle: 1.2, number: 0.9 });
    expect(overprintOfFields({ circle: "112,5", line: " 100 ", number: "100" })).toEqual({ circle: 1.125 });
    expect(Object.keys(overprintOfFields({ circle: "50", line: "200", number: "150" })!)).toEqual(["circle", "line", "number"]);
  });

  it("a field that still shows what is stored keeps the stored number; a changed field is read to one decimal", () => {
    // A converted template's 0.4 mm line over the 0.35 mm default: shown as 114.3, stored as it was.
    const stored = { line: 0.4 / 0.35, number: 5 };
    const shown = overprintFields(stored);
    expect(shown).toEqual({ circle: "100", line: "114.3", number: "500" });
    expect(overprintOfFields(shown, stored)).toEqual(stored);
    // Another field saved: the two that were not touched are not rewritten, the one out of the setting's bounds included.
    expect(overprintOfFields({ ...shown, circle: "120" }, stored)).toEqual({ circle: 1.2, ...stored });
    // A touched field is what was typed, within the bounds and to one decimal.
    expect(overprintOfFields({ ...shown, line: "114.34" }, stored)).toEqual({ line: 1.143, number: 5 });
    expect(overprintOfFields({ ...shown, number: "501" }, stored)).toBeNull();
    expect(overprintOfFields({ ...shown, number: "100" }, stored)).toEqual({ line: 0.4 / 0.35 });
    expect(Object.keys(overprintOfFields({ ...shown, circle: "120" }, stored)!)).toEqual(["circle", "line", "number"]);
  });

  it("no value when a field is empty, not a number or out of bounds", () => {
    const ok = { circle: "100", line: "100", number: "100" };
    for (const bad of ["", "x", String(OVERPRINT_MIN_PCT - 1), String(OVERPRINT_MAX_PCT + 1), "-10"]) {
      expect(overprintOfFields({ ...ok, line: bad }), bad).toBeNull();
    }
    expect(overprintOfFields({ ...ok, line: String(OVERPRINT_MIN_PCT) })).toEqual({ line: OVERPRINT_MIN_PCT / 100 });
    expect(overprintOfFields({ ...ok, line: String(OVERPRINT_MAX_PCT) })).toEqual({ line: OVERPRINT_MAX_PCT / 100 });
  });
});

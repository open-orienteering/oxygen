import { describe, expect, it } from "vitest";
import { nextSetterSheet, setterGroupListed, setterRowInputs, setterSheetsOf, setterToolsOf, type SetterSheetRow } from "../setter-maps";
import { fieldRows } from "../field";

const row = (seq: number, courseId: number | null, index: number | null, kind = "setter"): SetterSheetRow => ({
  seq, name: `S${seq}`, kind, courseId, sortOrder: 0, setter: index === null ? null : { index, controls: [], unassigned: [] },
});

describe("setter maps in the editor (course-layout.md §8)", () => {
  it("lists the event's setter sheets by setter number; other kinds and an old setter map of one course (K11) are left out", () => {
    const rows = [row(9, null, 2), row(4, null, 1), row(5, 3, 1), row(6, null, null, "all_controls"), row(7, 3, 1, "course")];
    expect(setterSheetsOf(rows).map((r) => r.seq)).toEqual([4, 9]);
    expect(setterSheetsOf([row(5, 3, 1)])).toEqual([]);
  });

  it("the group's tools (K11): an editor always gets Generate, and Add to nearest with controls missing; a reader the warning alone; nothing before the list is read", () => {
    const missing = (seq: number, index: number, unassigned: number[]): SetterSheetRow => ({ ...row(seq, null, index), setter: { index, controls: [], unassigned } });
    expect(setterToolsOf(undefined, true)).toBeNull();
    expect(setterToolsOf(undefined, false)).toBeNull();
    expect(setterToolsOf([], true)).toEqual({ count: 0, generate: true, unassigned: [], adopt: false });
    expect(setterToolsOf([row(4, null, 1), row(9, null, 2)], true)).toEqual({ count: 2, generate: true, unassigned: [], adopt: false });
    expect(setterToolsOf([missing(9, 2, [87, 88]), missing(4, 1, [87, 88])], true)).toEqual({ count: 2, generate: true, unassigned: [87, 88], adopt: true });
    // A reader: nothing to press, and nothing at all while no control is missing.
    expect(setterToolsOf([], false)).toBeNull();
    expect(setterToolsOf([row(4, null, 1)], false)).toBeNull();
    expect(setterToolsOf([missing(4, 1, [87])], false)).toEqual({ count: 1, generate: false, unassigned: [87], adopt: false });
    // An old setter map of one course reports nothing and is not counted.
    expect(setterToolsOf([{ ...row(5, 3, 1), setter: { index: 1, controls: [], unassigned: [] } }], false)).toBeNull();
    expect(setterToolsOf([row(5, 3, 1)], true)?.count).toBe(0);
  });

  it("the Setter maps group is listed with a map in it or with tools: a reader of an event without setter maps does not see it", () => {
    expect(setterGroupListed(0, null)).toBe(false);
    expect(setterGroupListed(2, null)).toBe(true);
    expect(setterGroupListed(0, setterToolsOf([], true))).toBe(true);
    expect(setterGroupListed(0, setterToolsOf([], false))).toBe(false);
  });

  it("the next setter wraps from the last to the first; none with one sheet", () => {
    const sheets = [row(4, null, 1), row(9, null, 2), row(11, null, 3)];
    expect(nextSetterSheet(sheets, 4)?.seq).toBe(9);
    expect(nextSetterSheet(sheets, 11)?.seq).toBe(4);
    expect(nextSetterSheet(sheets, 99)).toBeNull();
    expect(nextSetterSheet([row(4, null, 1)], 4)).toBeNull();
  });

  it("a setter's Field rows: the sheet's order, ends as such, other kinds as controls, unknown ones left out", () => {
    const info = new Map([
      [31, { code: "31", kind: "control", pt: { x: 0, y: 0.1 } }],
      [1, { code: "S", kind: "start", pt: { x: 0, y: 0 } }],
      [9001, { code: "", kind: "map_issue", pt: { x: 10, y: 0 } }],
    ]);
    const inputs = setterRowInputs([31, 9001, 77, 1], info);
    expect(inputs.map((r) => [r.id, r.kind])).toEqual([[31, "control"], [9001, "control"], [1, "start"]]);
    // Through the course list's rule: distance and bearing from the fix, the checked set.
    const rows = fieldRows(inputs, { x: 0, y: 0 }, 10000, new Set([9001]));
    expect(rows.map((r) => [r.distanceM, r.bearingDeg, r.checked])).toEqual([[1, 0, false], [100, 90, true], [0, 0, false]]);
  });
});

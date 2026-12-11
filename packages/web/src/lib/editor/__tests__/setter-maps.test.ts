import { describe, expect, it } from "vitest";
import { defaultMapAppearance } from "@oxygen/shared";
import { SETTER_COLOURS, UNASSIGNED_COLOUR, emphasisOf, lassoedControls, moveHereOf, nextSetterSheet, recalculateClick, setterBadgeRadiusPx, setterColour, setterGroupListed, setterRowInputs, setterSheetsOf, setterToolsOf, setterViewOf, toggledControls, type SetterSheetRow } from "../setter-maps";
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
    expect(setterToolsOf([], true)).toEqual({ count: 0, generate: true, unassigned: [], adopt: false, distribute: true });
    expect(setterToolsOf([row(4, null, 1), row(9, null, 2)], true)).toEqual({ count: 2, generate: true, unassigned: [], adopt: false, distribute: true });
    expect(setterToolsOf([missing(9, 2, [87, 88]), missing(4, 1, [87, 88])], true)).toEqual({ count: 2, generate: true, unassigned: [87, 88], adopt: true, distribute: true });
    // A reader: nothing to press but Distribute controls (K19b), which shows the groups; nothing at all in an event without setter maps.
    expect(setterToolsOf([], false)).toBeNull();
    expect(setterToolsOf([row(4, null, 1)], false)).toEqual({ count: 1, generate: false, unassigned: [], adopt: false, distribute: true });
    expect(setterToolsOf([missing(4, 1, [87])], false)).toEqual({ count: 1, generate: false, unassigned: [87], adopt: false, distribute: true });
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

describe("distributing controls between setter maps (K19b, course-layout.md §8)", () => {
  const sheet = (seq: number, index: number, controls: number[], unassigned: number[] = []): SetterSheetRow => ({ ...row(seq, null, index), name: `Setter ${index}`, setter: { index, controls, unassigned } });

  it("a colour for each setter number, the ninth the first's again; none is the overprint purple, the unassigned grey or black", () => {
    expect(new Set(SETTER_COLOURS).size).toBe(8);
    expect(setterColour(1)).toBe(SETTER_COLOURS[0]);
    expect(setterColour(8)).toBe(SETTER_COLOURS[7]);
    expect(setterColour(9)).toBe(SETTER_COLOURS[0]);
    expect(setterColour(0)).toBe(SETTER_COLOURS[0]);
    for (const c of SETTER_COLOURS) expect([UNASSIGNED_COLOUR, defaultMapAppearance.purple.toLowerCase(), "#7c3aed", "#0f172a", "#000000"]).not.toContain(c);
  });

  it("the view: the event's setter maps in setter order with their colour, each control's map, the controls in none", () => {
    const view = setterViewOf([sheet(9, 2, [41, 42], [50]), sheet(4, 1, [31, 32], [50]), { ...sheet(5, 1, [31, 99]), courseId: 3 }, row(6, null, null, "all_controls")]);
    expect(view.sheets.map((s) => [s.seq, s.index, s.name, s.colour, s.controls])).toEqual([[4, 1, "Setter 1", SETTER_COLOURS[0], [31, 32]], [9, 2, "Setter 2", SETTER_COLOURS[1], [41, 42]]]);
    expect([31, 32, 41, 42].map((id) => view.of.get(id)?.seq)).toEqual([4, 4, 9, 9]);
    // In no setter map of the event; an old setter map of one course holds nothing for the view.
    expect(view.of.has(50)).toBe(false);
    expect(view.of.has(99)).toBe(false);
    expect(view.unassigned).toEqual([50]);
    // A control two maps hold: the first in setter order.
    expect(setterViewOf([sheet(9, 2, [31]), sheet(4, 1, [31])]).of.get(31)?.seq).toBe(4);
    expect(setterViewOf([])).toEqual({ sheets: [], of: new Map(), unassigned: [] });
  });

  it("Move here: the selected controls that are not in that map already; disabled with nothing selected, or with all of them there", () => {
    const view = setterViewOf([sheet(4, 1, [31, 32]), sheet(9, 2, [41, 42])]);
    expect(moveHereOf(view, [], 9)).toEqual({ blocked: "none" });
    expect(moveHereOf(view, [41, 42], 9)).toEqual({ blocked: "allHere" });
    expect(moveHereOf(view, [32, 41, 31], 9)).toEqual({ controls: [32, 31] });
    // A control in no setter map goes too.
    expect(moveHereOf(view, [50], 4)).toEqual({ controls: [50] });
    // A control two setter maps hold is sent to either of them: the move takes it out of the other.
    const doubled = setterViewOf([sheet(4, 1, [31, 32]), sheet(9, 2, [31, 42])]);
    expect(moveHereOf(doubled, [31], 4)).toEqual({ controls: [31] });
    expect(moveHereOf(doubled, [31, 42], 9)).toEqual({ controls: [31] });
    expect(moveHereOf(doubled, [32], 4)).toEqual({ blocked: "allHere" });
  });

  it("a click selects the control alone (again: nothing); Shift adds it to, or takes it out of, the selection", () => {
    expect(toggledControls([], "31", false)).toEqual(["31"]);
    expect(toggledControls(["31", "32"], "41", false)).toEqual(["41"]);
    expect(toggledControls(["31", "32"], "31", false)).toEqual(["31"]);
    expect(toggledControls(["31"], "31", false)).toEqual([]);
    expect(toggledControls(["31"], "32", true)).toEqual(["31", "32"]);
    expect(toggledControls(["31", "32"], "31", true)).toEqual(["32"]);
  });

  it("a click on nothing drops the selection; a Shift-click on nothing keeps it", () => {
    expect(toggledControls(["31", "32"], null, false)).toEqual([]);
    expect(toggledControls(["31", "32"], null, true)).toEqual(["31", "32"]);
    expect(toggledControls([], null, true)).toEqual([]);
  });

  it("K19c, the lasso adds the controls inside it to the picked ones, each once, in the order picked then found", () => {
    expect(lassoedControls([], ["31", "32"])).toEqual(["31", "32"]);
    expect(lassoedControls(["41", "31"], ["31", "32"])).toEqual(["41", "31", "32"]);
    expect(lassoedControls(["41"], [])).toEqual(["41"]);
    expect(lassoedControls(["41"], ["32", "32"])).toEqual(["41", "32"]);
  });

  it("K19c, one setter map emphasised: its controls are on, every other off, the controls in none too; a control of two maps is on for either; no map, or a map that is gone, emphasises nothing", () => {
    const view = setterViewOf([sheet(4, 1, [31, 32]), sheet(9, 2, [31, 42], [50])]);
    expect([31, 32, 42, 50].map((id) => emphasisOf(view, 4, id))).toEqual(["on", "on", "off", "off"]);
    expect([31, 32, 42, 50].map((id) => emphasisOf(view, 9, id))).toEqual(["on", "off", "on", "off"]);
    expect(emphasisOf(view, null, 31)).toBeNull();
    expect(emphasisOf(view, 77, 31)).toBeNull();
  });

  it("K19c, a setter map's controls outside its frame are counted from the list's validation: 0 without it, other issues not counted", () => {
    const issue = (code: string) => ({ code, message: "", controlId: "x" });
    const rows = [
      { ...sheet(4, 1, [31, 32]), validation: { issues: [issue("control_outside_frame"), issue("map_scale_missing"), issue("control_outside_frame")] } },
      { ...sheet(9, 2, [41]), validation: { issues: [] } },
      sheet(12, 3, [51]),
    ];
    expect(setterViewOf(rows).sheets.map((s) => [s.seq, s.outside])).toEqual([[4, 2], [9, 0], [12, 0]]);
  });

  it("K19c, Recalculate on a row asks by a second click: the first arms, a later one sends, a double-click's second click never confirms, and another row's button arms anew", () => {
    expect(recalculateClick(null, 4, false)).toBe("arm");
    expect(recalculateClick(null, 4, true)).toBe("arm");
    expect(recalculateClick(4, 4, true)).toBe("ignore");
    expect(recalculateClick(4, 4, false)).toBe("send");
    expect(recalculateClick(4, 9, false)).toBe("arm");
  });

  it("the setter number's disc is 8 px at working zooms, 2.2 mm of the map when zoomed out, and never under 5.5 px", () => {
    expect(setterBadgeRadiusPx(10)).toBe(8);
    expect(setterBadgeRadiusPx(4)).toBe(8);
    expect(setterBadgeRadiusPx(3)).toBeCloseTo(6.6, 6);
    expect(setterBadgeRadiusPx(1)).toBe(5.5);
    expect(setterBadgeRadiusPx(0)).toBe(5.5);
  });
});

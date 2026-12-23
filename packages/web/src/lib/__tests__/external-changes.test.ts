/** Which queries an answer of the change poll reads again (docs/course-layer.md §7 "Presence and live refresh"). */
import { describe, expect, it } from "vitest";
import { follow, targetsOf, type CounterState } from "../external-changes";

const base: CounterState = {
  oControl: 1, oCourse: 1, oClass: 1, oRunner: 1, oClub: 1, oCard: 1, oPunch: 1, oTeam: 1, oEvent: 1,
  courseObjects: "a", courseMaps: "a", pageObjects: "a", graphics: "a", mapPatch: "",
};
const moved = (over: CounterState) => targetsOf(base, { ...base, ...over }).sort();

describe("targetsOf", () => {
  it("reads nothing on the first answer or when nothing moved", () => {
    expect(targetsOf(null, base)).toEqual([]);
    expect(targetsOf(base, { ...base })).toEqual([]);
  });

  it("maps each of the layout's tables to what reads it", () => {
    expect(moved({ courseObjects: "b" })).toEqual(["courseMap", "courseObject"]);
    expect(moved({ courseMaps: "b" })).toEqual(["courseMap", "layout"]);
    expect(moved({ pageObjects: "b" })).toEqual(["courseMap", "pageObject"]);
    expect(moved({ graphics: "b" })).toEqual(["graphics"]);
    expect(moved({ mapPatch: "b" })).toEqual(["course.mapMetadata"]);
    expect(targetsOf({ restorePoints: "a" }, { restorePoints: "b" })).toEqual(["restorePoint"]);
    expect(targetsOf({ restored: 0 }, { restored: 5 })).toEqual(expect.arrayContaining(["courseMap", "legRoute", "restorePoint"]));
  });

  it("reads the printed maps again when what they draw moved", () => {
    expect(moved({ oCourse: 2 })).toEqual(["competition", "course", "courseMap", "layout"]);
    expect(moved({ oControl: 2 })).toEqual(["control", "course", "courseMap"]);
    expect(moved({ oEvent: 2 })).toEqual(["competition", "course.getOverprint", "course.getOverprintCuts", "courseMap"]);
  });

  it("names a target once, and no single query of a router read again whole", () => {
    expect(moved({ courseObjects: "b", pageObjects: "b", oEvent: 2, oControl: 2, mapPatch: "b" }))
      .toEqual(["competition", "control", "course", "courseMap", "courseObject", "pageObject"]);
  });

  it("follows a watermark that emptied (every row deleted, the correction gone), and takes a key it never saw as a baseline", () => {
    expect(targetsOf({ mapPatch: "x" }, { mapPatch: "" })).toEqual(["course.mapMetadata"]);
    expect(targetsOf({ oCourse: 1 }, { oCourse: 1, courseMaps: "a" })).toEqual([]);
  });
});

describe("follow", () => {
  it("holds the baseline while held and reads the union once after", () => {
    const read: string[] = [];
    let at = follow(null, base, false, (t) => read.push(t));
    at = follow(at, { ...base, courseObjects: "b" }, true, (t) => read.push(t));
    at = follow(at, { ...base, courseObjects: "c", graphics: "b" }, true, (t) => read.push(t));
    expect(read).toEqual([]);
    const last = { ...base, courseObjects: "c", graphics: "b" };
    at = follow(at, last, false, (t) => read.push(t));
    expect(read.sort()).toEqual(["courseMap", "courseObject", "graphics"]);
    follow(at, last, false, (t) => read.push(t));
    expect(read).toHaveLength(3);
  });

  it("a first answer that comes during a hold is the baseline: what moves before the release is still read", () => {
    const read: string[] = [];
    const at = follow(null, base, true, (t) => read.push(t));
    const after = follow(at, { ...base, graphics: "b" }, false, (t) => read.push(t));
    expect(read).toEqual(["graphics"]);
    expect(after?.graphics).toBe("b");
  });
});

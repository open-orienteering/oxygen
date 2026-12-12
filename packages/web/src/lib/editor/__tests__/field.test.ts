import { describe, expect, it } from "vitest";
import { mapGeo } from "@oxygen/shared";
import {
  bearingDeg, detentHeights, distanceM, fieldRows, markedFor, nextForTask, hereFor, taskCount, fixToPaper, initialModeFor, bandCentreOffsetPx, metreStepMm, nearestDetent, nudge,
  NUDGE_FINE_MM, type DetentHeights,
} from "../field";

/** Nackareservatet origin (SWEREF99 TM), OCAD units, 1:15 000 — as `projection.test.ts`. */
const nacka: mapGeo.PaperFrame = {
  unitsPerMm: 100,
  mapScale: 15000,
  georeferencing: { crs: { authority: "EPSG", code: 3006, name: "SWEREF99 TM" }, paperOrigin: { x: 687000, y: 6574000 }, gridRotationDeg: 0, gridScaleFactor: 1 },
};

describe("fixToPaper (docs/course-editor.md §9: the fix through mapGeo)", () => {
  it("puts a fix on paper where mapGeo puts it, and back", () => {
    const at = mapGeo.paperToWgs84(nacka, 12_000, -3_400)!;
    const p = fixToPaper(nacka, { lat: at.lat, lng: at.lng, accuracy: 5 })!;
    expect(p.x).toBeCloseTo(120, 6);
    expect(p.y).toBeCloseTo(-34, 6);
    expect(p.accuracyMm).toBeCloseTo((5 * 1000) / 15000, 9);
  });

  it("is null without a frame", () => {
    expect(fixToPaper(null, { lat: 59, lng: 18, accuracy: 3 })).toBeNull();
  });
});

describe("distance and bearing from the fix (§9)", () => {
  it("metres on the ground at the map scale", () => {
    expect(distanceM({ x: 0, y: 0 }, { x: 3, y: 4 }, 10000)).toBe(50);
    expect(distanceM({ x: 0, y: 0 }, { x: 3, y: 4 }, 15000)).toBe(75);
  });

  it("bearing from paper north, clockwise, 0–359", () => {
    expect(bearingDeg({ x: 0, y: 0 }, { x: 0, y: 10 })).toBe(0);
    expect(bearingDeg({ x: 0, y: 0 }, { x: 10, y: 0 })).toBe(90);
    expect(bearingDeg({ x: 0, y: 0 }, { x: 0, y: -10 })).toBe(180);
    expect(bearingDeg({ x: 0, y: 0 }, { x: -10, y: 0 })).toBe(270);
    // Just west of north wraps to 359, never 360.
    expect(bearingDeg({ x: 0, y: 0 }, { x: -0.001, y: 10 })).toBe(0);
    expect(bearingDeg({ x: 0, y: 0 }, { x: -0.2, y: 10 })).toBe(359);
  });

  it("the course's rows in course order, blank without a fix", () => {
    const rows = [
      { id: 1, code: "S1", kind: "start" as const, pt: { x: 0, y: 0 } },
      { id: 31, code: "31", kind: "control" as const, pt: { x: 0, y: 10 } },
      { id: 32, code: "32", kind: "control" as const, pt: null },
    ];
    const withFix = fieldRows(rows, { x: 0, y: 0 }, 10000, new Set([31]));
    expect(withFix.map((r) => [r.id, r.distanceM, r.bearingDeg, r.checked])).toEqual([
      [1, 0, 0, false],
      [31, 100, 0, true],
      [32, null, null, false],
    ]);
    expect(fieldRows(rows, null, 10000, new Set()).every((r) => r.distanceM === null && r.bearingDeg === null)).toBe(true);
  });

  it("carries the field marks; the task picks what the row's toggle shows and what the count counts (§9 \"Field tasks\")", () => {
    const rows = [
      { id: 1, code: "S1", kind: "start" as const, pt: null },
      { id: 31, code: "31", kind: "control" as const, pt: null },
      { id: 32, code: "32", kind: "control" as const, pt: null },
      { id: 33, code: "33", kind: "control" as const, pt: null },
    ];
    const marks = new Map([[31, { out: { at: "x" }, collected: null }], [32, { out: { at: "x" }, collected: { at: "y" } }], [1, { out: { at: "x" }, collected: null }]]);
    const r = fieldRows(rows, null, 10000, new Set([33]), marks);
    expect(r.map((x) => [x.id, x.checked, x.out, x.collected])).toEqual([[1, false, true, false], [31, false, true, false], [32, false, true, true], [33, true, false, false]]);
    expect(markedFor(r[2], "check")).toBe(false);
    expect(markedFor(r[2], "out")).toBe(true);
    expect(markedFor(r[2], "collected")).toBe(true);
    // The start is not counted, as for check-offs.
    expect(taskCount(r, "out")).toEqual({ done: 2, count: 3 });
    expect(taskCount(r, "collected")).toEqual({ done: 1, count: 3 });
    expect(taskCount(r, "check")).toEqual({ done: 1, count: 3 });
    expect(fieldRows(rows, null, 10000, new Set())[1]).toMatchObject({ out: false, collected: false });
  });

  it("Next: the nearest control not done for the task; the first in list order without a fix; all done (row L4)", () => {
    const rows = [
      { id: 1, code: "S1", kind: "start" as const, pt: { x: 0, y: 0 } },
      { id: 31, code: "31", kind: "control" as const, pt: { x: 0, y: 30 } },
      { id: 32, code: "32", kind: "control" as const, pt: { x: 0, y: 5 } },
      { id: 33, code: "33", kind: "control" as const, pt: { x: 0, y: 1 } },
    ];
    const marks = new Map([[33, { out: { at: "x" }, collected: null }]]);
    const withFix = fieldRows(rows, { x: 0, y: 0 }, 10000, new Set(), marks);
    expect(nextForTask(withFix, "check")).toBeNull();
    expect(nextForTask(withFix, "out")?.row?.id).toBe(32);
    expect(nextForTask(withFix, "collected")?.row?.id).toBe(33);
    expect(nextForTask(fieldRows(rows, null, 10000, new Set(), marks), "out")?.row?.id).toBe(31);
    const all = new Map([31, 32, 33].map((id) => [id, { out: { at: "x" }, collected: null }]));
    expect(nextForTask(fieldRows(rows, null, 10000, new Set(), all), "out")).toEqual({ row: null, allDone: true });
    expect(nextForTask(fieldRows(rows.slice(0, 1), null, 10000, new Set()), "out")).toBeNull();
  });
});

describe("nudge pad (§9 \"Precision\")", () => {
  it("one metre on the ground in paper mm", () => {
    expect(metreStepMm(10000)).toBeCloseTo(0.1, 12);
    expect(metreStepMm(15000)).toBeCloseTo(1 / 15, 12);
  });

  it("moves along paper axes, y up", () => {
    const p = { x: 10, y: 20 };
    expect(nudge(p, "up", NUDGE_FINE_MM)).toEqual({ x: 10, y: 20.1 });
    expect(nudge(p, "down", NUDGE_FINE_MM)).toEqual({ x: 10, y: 19.9 });
    expect(nudge(p, "right", metreStepMm(10000)).x).toBeCloseTo(10.1, 12);
    // Rounded to the µm (a stored position needs no more).
    expect(nudge(p, "left", metreStepMm(15000)).x).toBe(9.933);
  });
});

describe("bottom sheet detents (§10)", () => {
  const h: DetentHeights = detentHeights(800);

  it("peek, half and full from the panel height", () => {
    expect(h.peek).toBe(120);
    expect(h.half).toBe(360);
    expect(h.full).toBe(744);
    // A short panel never inverts the order.
    const short = detentHeights(200);
    expect(short.peek).toBeLessThanOrEqual(short.half);
    expect(short.half).toBeLessThanOrEqual(short.full);
  });

  it("a released drag snaps to the nearest detent", () => {
    expect(nearestDetent(100, h)).toBe("peek");
    expect(nearestDetent(300, h)).toBe("half");
    expect(nearestDetent(600, h)).toBe("full");
  });

  it("centres the selection in the band above the sheet", () => {
    expect(bandCentreOffsetPx(360)).toEqual({ x: 0, y: -180 });
    expect(bandCentreOffsetPx(0)).toEqual({ x: 0, y: 0 });
  });
});

describe("initial mode (§1, §10)", () => {
  it("Field on a phone, Course otherwise", () => {
    expect(initialModeFor({ phone: true })).toBe("field");
    expect(initialModeFor({ phone: false })).toBe("course");
  });

  it("the URL's mode wins on both devices; Layout on a phone is Field (F31)", () => {
    expect(initialModeFor({ phone: true, url: "course" })).toBe("course");
    expect(initialModeFor({ phone: false, url: "field" })).toBe("field");
    expect(initialModeFor({ phone: false, url: "layout" })).toBe("layout");
    expect(initialModeFor({ phone: true, url: "layout" })).toBe("field");
    // Map mode is desktop only too (§13, G6).
    expect(initialModeFor({ phone: false, url: "map" })).toBe("map");
    expect(initialModeFor({ phone: true, url: "map" })).toBe("field");
    expect(initialModeFor({ phone: true, url: null })).toBe("field");
  });
});

describe("hereFor (§9 \"At a control\")", () => {
  const row = (id: number, distanceM: number | null, kind: "control" | "start" | "finish" = "control") =>
    ({ id, code: String(id), kind, pt: { x: 0, y: 0 }, distanceM, bearingDeg: 0, checked: false, out: id === 31, collected: false });
  it("names the nearest control within R, marked or not; none without a fix", () => {
    expect(hereFor([row(31, 4), row(32, 8)], 5, null)?.id).toBe(31); // 31 is placed already: still named
    expect(hereFor([row(31, 12)], 5, null)).toBeNull(); // R = 10 m at ±5 m
    expect(hereFor([row(31, 12)], 15, null)?.id).toBe(31); // R = 15 m at ±15 m
    expect(hereFor([row(31, 4)], null, null)).toBeNull();
    expect(hereFor([row(1, 2, "start"), row(31, null)], 5, null)).toBeNull(); // start/finish and unplaced rows are not
  });
  it("keeps the control until R + 10 m, then lets go; a nearer control takes over", () => {
    expect(hereFor([row(31, 18)], 5, 31)?.id).toBe(31);
    expect(hereFor([row(31, 21)], 5, 31)).toBeNull();
    expect(hereFor([row(31, 9), row(32, 3)], 5, 31)?.id).toBe(32);
    expect(hereFor([row(31, 3), row(32, 9)], 5, 31)?.id).toBe(31);
  });
});

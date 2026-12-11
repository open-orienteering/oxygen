import { describe, expect, it } from "vitest";
import { mapWindowForFrame, pageToMap, type MapRect } from "@oxygen/shared";
import { defaultSheetFor, fitPatch, frameFit, type SheetRow } from "../frame-fit";
import { imageRing } from "../hit";

// A4 portrait, 8 mm margins: the frame 194 × 281 page mm; map 1:15 000 printed at 1:10 000.
const frame: MapRect = { x: 8, y: 8, width: 194, height: 281 };
const centre = { x: 40, y: -12 };
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe("frameFit (J23)", () => {
  it("untilted: the box is the window about its centre, no rotation", () => {
    const w = mapWindowForFrame(frame, centre, 15000, 10000);
    const fit = frameFit(w);
    expect(fit.rotationDeg).toBe(0);
    near(fit.geometry[0], { x: 40 - 129.333333 / 2, y: -12 - 187.333333 / 2 });
    expect(fit.geometry[1].x - fit.geometry[0].x).toBeCloseTo(194 / 1.5, 6);
    expect(fit.geometry[1].y - fit.geometry[0].y).toBeCloseTo(281 / 1.5, 6);
  });

  for (const tilt of [-6.37, 12]) {
    it(`tilted ${tilt}°: the turned box is the frame through pageToMap, its top-left the frame's (upright on the page)`, () => {
      const w = mapWindowForFrame(frame, centre, 15000, 10000, tilt);
      const fit = frameFit(w);
      expect(fit.rotationDeg).toBe(-tilt);
      const ring = imageRing(fit.geometry, fit.rotationDeg);
      // imageRing: (x0, y0) (x1, y0) (x1, y1) (x0, y1) in y-up map mm = the page's bottom-left, bottom-right, top-right, top-left.
      const page = [{ x: frame.x, y: frame.y + frame.height }, { x: frame.x + frame.width, y: frame.y + frame.height }, { x: frame.x + frame.width, y: frame.y }, { x: frame.x, y: frame.y }];
      ring.forEach((c, i) => near(c, pageToMap(page[i], frame, w)));
    });
  }

  it("a turn under 0.05° is none", () => {
    expect(frameFit(mapWindowForFrame(frame, centre, 15000, 10000, 0.03)).rotationDeg).toBe(0);
  });
});

describe("fitPatch (J23)", () => {
  const w = mapWindowForFrame(frame, centre, 15000, 10000, 5);
  it("sets the box and the rotation; crop, flips and the rest are kept", () => {
    const props = { graphicId: 3, crop: { x: 0.1, y: 0, width: 0.8, height: 1 }, flipH: true, opacity: 0.5, knockout: true, rotationDeg: 30 };
    const out = fitPatch({ geometry: [{ x: 0, y: 0 }, { x: 30, y: 20 }], props }, w)!;
    expect(out.props).toEqual({ ...props, rotationDeg: -5 });
    expect(out.geometry).toEqual(frameFit(w).geometry);
  });
  it("an untilted fit removes the rotation's key", () => {
    const flat = mapWindowForFrame(frame, centre, 15000, 10000);
    expect(fitPatch({ geometry: [{ x: 0, y: 0 }, { x: 30, y: 20 }], props: { graphicId: 3, rotationDeg: 30 } }, flat)!.props).toEqual({ graphicId: 3 });
  });
  it("already fitted: nothing to write", () => {
    const fit = frameFit(w);
    expect(fitPatch({ geometry: [fit.geometry[1], fit.geometry[0]], props: { graphicId: 3, rotationDeg: -5 } }, w)).toBeNull();
  });
});

describe("defaultSheetFor (Layout mode's default sheet, shared with J23)", () => {
  const row = (over: Partial<SheetRow>): SheetRow => ({ seq: 1, kind: "course", courseId: 7, class: null, templateId: 1, sortOrder: 0, ...over });
  const rows = [
    row({ seq: 1, kind: "all_controls", courseId: null }),
    row({ seq: 2, sortOrder: 1 }),
    row({ seq: 3, sortOrder: 0 }),
    row({ seq: 4, sortOrder: -1, templateId: null }),
    row({ seq: 5, class: { seq: 9 } }),
    row({ seq: 6, courseId: 8 }),
  ];
  it("view All: the all-controls sheet", () => expect(defaultSheetFor(rows, { view: "all", courseId: 7 })).toBe(1));
  it("a course: its first own sheet with a template, by sortOrder then seq", () => expect(defaultSheetFor(rows, { view: "course", courseId: 7 })).toBe(3));
  it("an old class row is never the default (K14), even first in order or alone", () => {
    expect(defaultSheetFor([...rows, row({ seq: 7, sortOrder: -5, class: { seq: 9 } })], { view: "course", courseId: 7 })).toBe(3);
    expect(defaultSheetFor([row({ seq: 5, class: { seq: 9 } })], { view: "course", courseId: 7 })).toBeNull();
  });
  it("none: null", () => {
    expect(defaultSheetFor(rows, { view: "course", courseId: 99 })).toBeNull();
    expect(defaultSheetFor(rows, { view: "course", courseId: null })).toBeNull();
    expect(defaultSheetFor([], { view: "all", courseId: null })).toBeNull();
  });
});

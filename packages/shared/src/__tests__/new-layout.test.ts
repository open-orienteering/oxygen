import { describe, expect, it } from "vitest";
import { defaultTemplateSettings } from "../course-maps/auto-template.js";
import { getPaperDimensions } from "../course-maps/geometry.js";
import { mostCommonLayout, newMapLayout, newSetterLayout, type CountedLayout } from "../course-maps/new-layout.js";
import { courseMapLayoutSchema, defaultMapAppearance, type CourseMapLayout, type CourseMapObject } from "../course-maps/schema.js";

/**
 * docs/course-layout.md §6 "A new map's layout" (slice K, K7b; research 11-layout-model §7 Q8): the layout a map
 * made by the server gets.
 */
const logo: CourseMapObject = { id: "logo", anchor: "page", kind: "rectangle", x: 10, y: 10, width: 20, height: 10, fillMode: "whiteout" };
const a4 = (over: Partial<CourseMapLayout> = {}): CourseMapLayout => ({
  paper: "A4",
  orientation: "portrait",
  printScale: 10000,
  printMarginMm: 5,
  mapFrame: { x: 10, y: 40, width: 190, height: 247 },
  description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
  objects: [logo],
  ...over,
});
const counted = (...layouts: CourseMapLayout[]): CountedLayout[] => layouts.map((layout, i) => ({ seq: i + 1, layout }));
const small = { mapScale: 10000, extentMm: { width: 60, height: 80 } };

describe("mostCommonLayout (Q8)", () => {
  it("is null without a course map", () => {
    expect(mostCommonLayout([])).toBeNull();
  });

  it("is the page most course maps print on: paper, orientation and scale together", () => {
    const a3 = a4({ paper: "A3", mapFrame: { x: 5, y: 5, width: 287, height: 410 } });
    const at7500 = a4({ printScale: 7500 });
    expect(mostCommonLayout(counted(a3, at7500, a4(), a4()))).toMatchObject({ paper: "A4", printScale: 10000 });
    expect(mostCommonLayout(counted(a3, a3, a4(), at7500))).toMatchObject({ paper: "A3" });
    expect(mostCommonLayout(counted(a4({ orientation: "landscape" }), a4({ orientation: "landscape" }), a4()))).toMatchObject({ orientation: "landscape" });
  });

  it("a tie goes to the page of the map with the lowest seq", () => {
    const at7500 = a4({ printScale: 7500 });
    expect(mostCommonLayout(counted(at7500, a4()))).toMatchObject({ printScale: 7500 });
    expect(mostCommonLayout([{ seq: 9, layout: at7500 }, { seq: 3, layout: a4() }])).toMatchObject({ printScale: 10000 });
  });

  it("among the maps of that page, takes the margin, frame and block most of them have: one dragged block does not split the first vote", () => {
    const dragged = a4({ description: { visible: true, x: 20, y: 200, cellSizeMm: 6 } });
    const other = a4({ printScale: 7500 });
    // Three maps at 1:10 000 (one with its block dragged) against two at 1:7500: the page is 1:10 000, the block the usual one.
    const got = mostCommonLayout(counted(dragged, other, other, a4(), a4()))!;
    expect(got).toMatchObject({ printScale: 10000, description: { x: 150, y: 12 } });
    // Each with a block of its own: the lowest seq's.
    expect(mostCommonLayout(counted(dragged, a4()))!.description).toEqual(dragged.description);
  });

  it("carries the whole block (spot, shown or hidden, cell size), the margin and the frame, and never objects or sizes", () => {
    const layout = a4({ description: { visible: false, x: 20, y: 30, cellSizeMm: 7 }, appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } });
    const got = mostCommonLayout(counted(layout))!;
    expect(got).toEqual({ paper: "A4", orientation: "portrait", printScale: 10000, printMarginMm: 5, mapFrame: layout.mapFrame, description: layout.description, objects: [] });
    expect(got).not.toHaveProperty("appearance");
  });

  it("two custom papers of different sizes are different pages", () => {
    const custom = (w: number) => a4({ paper: "custom", paperWidthMm: w, paperHeightMm: 400 });
    expect(mostCommonLayout(counted(custom(300), custom(320), custom(320)))).toMatchObject({ paper: "custom", paperWidthMm: 320, paperHeightMm: 400 });
  });
});

describe("newMapLayout: a course's first map and All controls", () => {
  it("without a course map in the event: A4 portrait at the map's scale, the standard frame and block, nothing on the page", () => {
    const standard = defaultTemplateSettings(getPaperDimensions("A4", "portrait"), 3);
    const got = newMapLayout(null, { mapScale: 7500, extentMm: { width: 60, height: 80 } });
    expect(got).toEqual({ paper: "A4", orientation: "portrait", printScale: 7500, printMarginMm: 3, mapFrame: standard.mapFrame, description: standard.description, objects: [] });
    expect(newMapLayout(null, { mapScale: null, extentMm: { width: 0, height: 0 } }).printScale).toBe(10000);
    expect(courseMapLayoutSchema.safeParse(got).success).toBe(true);
  });

  it("is the common layout as it is when the controls fit it", () => {
    const common = mostCommonLayout(counted(a4()))!;
    expect(newMapLayout(common, small)).toEqual(common);
  });

  it("turns the page when the controls only fit the other way: frame and block on the standard spots of the turned page, margin, scale, visibility and cell size kept", () => {
    const common = mostCommonLayout(counted(a4({ description: { visible: false, x: 20, y: 200, cellSizeMm: 7 } })))!;
    // 252 mm wide at print scale: only the landscape page holds it.
    const got = newMapLayout(common, { mapScale: 10000, extentMm: { width: 252, height: 60 } });
    const standard = defaultTemplateSettings(getPaperDimensions("A4", "landscape"), 5);
    expect(got).toEqual({
      paper: "A4", orientation: "landscape", printScale: 10000, printMarginMm: 5,
      mapFrame: standard.mapFrame,
      description: { visible: false, x: standard.description.x, y: standard.description.y, cellSizeMm: 7 },
      objects: [],
    });
  });

  it("measures the fit at the layout's print scale, not the map's", () => {
    const common = mostCommonLayout(counted(a4({ printScale: 5000 })))!;
    // 110 mm on a 1:10 000 map is 220 mm at 1:5000: wider than a portrait A4.
    expect(newMapLayout(common, { mapScale: 10000, extentMm: { width: 110, height: 40 } }).orientation).toBe("landscape");
    expect(newMapLayout(common, { mapScale: 5000, extentMm: { width: 110, height: 40 } }).orientation).toBe("portrait");
  });

  it("keeps a custom paper's sizes when it turns", () => {
    const common = mostCommonLayout(counted(a4({ paper: "custom", paperWidthMm: 200, paperHeightMm: 300, mapFrame: { x: 5, y: 5, width: 190, height: 290 } })))!;
    const got = newMapLayout(common, { mapScale: 10000, extentMm: { width: 260, height: 60 } });
    expect(got).toMatchObject({ paper: "custom", orientation: "landscape", paperWidthMm: 200, paperHeightMm: 300 });
    expect(courseMapLayoutSchema.safeParse(got).success).toBe(true);
  });
});

describe("newSetterLayout", () => {
  it("is A4 at the largest standard scale that holds the group, with 5 mm cells", () => {
    const got = newSetterLayout(null, { mapScale: 10000, extentMm: { width: 30, height: 40 } });
    expect(got).toMatchObject({ paper: "A4", orientation: "portrait", printScale: 4000, printMarginMm: 3, objects: [] });
    expect(got.description).toMatchObject({ visible: true, cellSizeMm: 5 });
    expect(newSetterLayout(null, { mapScale: 10000, extentMm: { width: 150, height: 200 } }).printScale).toBe(10000);
  });

  it("on the common layout's page it keeps that layout's margin, frame and block spot", () => {
    const common = mostCommonLayout(counted(a4()))!;
    const got = newSetterLayout(common, { mapScale: 10000, extentMm: { width: 30, height: 40 } });
    expect(got).toEqual({ ...common, printScale: 4000, description: { ...common.description, cellSizeMm: 5 } });
  });

  it("always shows its block: where the common layout hides it, on the standard spot of the page, at 5 mm, the frame kept", () => {
    const hidden = mostCommonLayout(counted(a4({ description: { visible: false, x: 20, y: 30, cellSizeMm: 7 } })))!;
    const got = newSetterLayout(hidden, { mapScale: 10000, extentMm: { width: 30, height: 40 } });
    const spot = defaultTemplateSettings(getPaperDimensions("A4", "portrait"), 5).description;
    expect(got.description).toEqual({ visible: true, x: spot.x, y: spot.y, cellSizeMm: 5 });
    expect(got.mapFrame).toEqual(hidden.mapFrame);
    // Turned as well: the standard spot of the turned page.
    const turned = newSetterLayout({ ...hidden, orientation: "landscape", mapFrame: { x: 5, y: 5, width: 287, height: 200 } }, { mapScale: 10000, extentMm: { width: 30, height: 200 } });
    const turnedSpot = defaultTemplateSettings(getPaperDimensions("A4", "portrait"), 5).description;
    expect(turned).toMatchObject({ orientation: "portrait", description: { visible: true, x: turnedSpot.x, y: turnedSpot.y, cellSizeMm: 5 } });
  });

  it("tries the common layout's orientation first and turns when the other holds a larger scale", () => {
    const landscape = mostCommonLayout(counted(a4({ orientation: "landscape", mapFrame: { x: 5, y: 5, width: 287, height: 200 } })))!;
    expect(newSetterLayout(landscape, { mapScale: 10000, extentMm: { width: 30, height: 30 } }).orientation).toBe("landscape");
    // Tall: portrait holds it at 1:7500, landscape only at a smaller scale.
    const tall = newSetterLayout(landscape, { mapScale: 10000, extentMm: { width: 30, height: 200 } });
    expect(tall).toMatchObject({ orientation: "portrait", printMarginMm: 5 });
    expect(tall.mapFrame).toEqual(defaultTemplateSettings(getPaperDimensions("A4", "portrait"), 5).mapFrame);
  });

  it("from an A3 or a custom common layout: A4, the standard frame and spot inside that layout's margin, no custom sizes", () => {
    const a3 = mostCommonLayout(counted(a4({ paper: "A3", mapFrame: { x: 5, y: 5, width: 287, height: 410 } })))!;
    const standard = defaultTemplateSettings(getPaperDimensions("A4", "portrait"), 5);
    expect(newSetterLayout(a3, { mapScale: 10000, extentMm: { width: 30, height: 40 } })).toEqual({
      paper: "A4", orientation: "portrait", printScale: 4000, printMarginMm: 5, mapFrame: standard.mapFrame,
      description: { visible: true, x: standard.description.x, y: standard.description.y, cellSizeMm: 5 }, objects: [],
    });
    const custom = mostCommonLayout(counted(a4({ paper: "custom", paperWidthMm: 200, paperHeightMm: 300 })))!;
    const got = newSetterLayout(custom, { mapScale: 10000, extentMm: { width: 30, height: 40 } });
    expect(got).not.toHaveProperty("paperWidthMm");
    expect(courseMapLayoutSchema.safeParse(got).success).toBe(true);
  });
});

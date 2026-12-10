import { describe, expect, it } from "vitest";
import { course, defaultMapAppearance, type CourseMapObject } from "@oxygen/shared";
import { cropChange, sizeChange } from "../../../lib/editor/style-fields";
import { drawnObjects, duplicatePageObject, pastePageObject, FILL_MODES, geometryOf, rectOfStyleGeometry, transformPathOf, styleChangeOf, styleGeometryOf, styleShowOf, layoutRequestOf, namesSheet, numbersSheet, withLabelOffset, onOtherPaper, pathObject, placeObject, sheetKeyOf, snapshotOf, withMargin, withObjects, withPaper, written, type EditorSheet } from "../layout/model";

const own = { id: "s", kind: "text" as const, anchor: "page" as const, x: 20, y: 30, text: "{course}", fontSizeMm: 4, color: "#000000" };
const furniture = { id: "t", kind: "text" as const, anchor: "page" as const, x: 20, y: 280, text: "{event}", fontSizeMm: 3, color: "#000000" };
const layout = {
  paper: "A4" as const, orientation: "portrait" as const, printScale: 10000, printMarginMm: 3,
  mapFrame: { x: 10, y: 10, width: 190, height: 277 }, description: { visible: true, x: 140, y: 12, cellSizeMm: 6 },
};

/**
 * The read of a map (`courseMap.resolveSheet`). `flat`: the map stores its layout. Otherwise an older map: its
 * document is its template's object under its own, and its legacy columns hold values no model may read.
 */
function sheet(form: "flat" | "older" = "flat"): EditorSheet {
  const window = { minX: 30 - 142.5, minY: 10 - 207.75, width: 285, height: 415.5 };
  const objects = form === "flat" ? [own] : [furniture, own];
  return {
    scope: "sheet",
    sheet: {
      seq: 4, name: "A", kind: "course", courseSeq: 2, classSeq: null, sectionIndex: 0, setter: null, version: "5", windowCenter: { x: 30, y: 10 },
      // Stale on a flat row, and not the model's on an older one: the document is what the map is.
      overrides: { printScale: 4000, description: { visible: false, x: 1, y: 1, cellSizeMm: 9 }, controlNames: true }, objects: [{ ...own, id: "stale" }],
      layout: form === "flat" ? { ...layout, objects } : null, controlNames: false, under: form === "flat" ? 0 : 1,
    },
    template: { seq: 1, name: "A4", paper: "A3", orientation: "landscape", paperWidthMm: null, paperHeightMm: null, printScale: 7500, settings: { printMarginMm: 9, mapFrame: { x: 1, y: 1, width: 5, height: 5 }, description: { visible: false, x: 150, y: 12, cellSizeMm: 6 }, appearance: defaultMapAppearance }, objects: [{ ...furniture, id: "stale-t" }], autoKey: "A4-portrait-7500", isExtra: false, version: "3" },
    variantKey: null,
    courseSeq: 2,
    document: { ...layout, objects, appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } },
    window,
    page: { textValues: { course: "A", scale: "1:10000" } } as EditorSheet["page"],
    sharedObjects: [],
    block: { rows: [{ code: "31", kind: "control", sequence: 1 }], header: null, title: "A" },
    appearance: { circle: 1, line: 1, number: 1 }, labelMode: "sequence", windows: [window], controls: [], descriptionRowCount: 1, descriptionHeaderRows: 1, mapScale: 15000,
  } as unknown as EditorSheet;
}

describe("Layout model: the map's own layout (docs/course-layout.md §2; K7a)", () => {
  it("the snapshot is the map's document without its symbol sizes: paper, scale, margin, frame, block and objects, whatever form the row has", () => {
    for (const form of ["flat", "older"] as const) {
      const snap = snapshotOf(sheet(form));
      expect(snap.centre).toEqual({ x: 30, y: 10 });
      expect(snap.layout).toEqual({ ...layout, objects: form === "flat" ? [own] : [furniture, own] });
      expect(snap.layout).not.toHaveProperty("appearance");
      expect(snap.controlNames).toBe(false);
    }
  });

  it("nothing of the legacy columns or the template reaches it: other values there change nothing", () => {
    const s = sheet("older");
    const other = { ...s, sheet: { ...s.sheet!, overrides: {}, objects: [] }, template: { ...s.template, paper: "A5", printScale: 500, objects: [], settings: { ...s.template.settings, printMarginMm: 1 } } } as EditorSheet;
    expect(snapshotOf(other)).toEqual(snapshotOf(s));
    const g = geometryOf(s, snapshotOf(s));
    expect(geometryOf(other, snapshotOf(other))).toEqual(g);
    expect(layoutRequestOf(other, snapshotOf(other), g)).toEqual(layoutRequestOf(s, snapshotOf(s), g));
  });

  it("a map that stores its layout is not an older one; an older map says how many of its objects were its template's", () => {
    expect(snapshotOf(sheet("flat")).older).toBeNull();
    expect(snapshotOf(sheet("older")).older).toBe(1);
    // A read from a server that does not say (a box on an earlier image): none under.
    const s = sheet("older");
    const { under: _u, ...unsaid } = s.sheet!;
    expect(snapshotOf({ ...s, sheet: unsaid } as EditorSheet).older).toBe(0);
    // Never more than the map has.
    expect(snapshotOf({ ...s, sheet: { ...s.sheet!, under: 9 } } as EditorSheet).older).toBe(2);
  });

  it("once written the layout is the map's own (`written`); a snapshot that already is stays the same object", () => {
    const older = snapshotOf(sheet("older"));
    expect(written(older)).toEqual({ ...older, older: null });
    const flat = snapshotOf(sheet("flat"));
    expect(written(flat)).toBe(flat);
  });

  it("withObjects replaces the map's objects and nothing else", () => {
    const snap = snapshotOf(sheet("older"));
    expect(withObjects(snap, [own])).toEqual({ ...snap, layout: { ...snap.layout, objects: [own] } });
  });

  it("the sheet key names the print scale, paper and orientation (course-layout.md §5)", () => {
    expect(sheetKeyOf(snapshotOf(sheet()).layout)).toBe("1:10000 A4 portrait");
    expect(sheetKeyOf({ printScale: 4000, paper: "custom", orientation: "landscape", paperWidthMm: 300.2, paperHeightMm: 200 })).toBe("1:4000 300×200 landscape");
  });

  it("geometry: A4 portrait, the printable margin, the map's own frame, the window at the print scale", () => {
    const g = geometryOf(sheet(), snapshotOf(sheet()));
    expect(g.paper).toEqual({ widthMm: 210, heightMm: 297 });
    expect(g.printable).toEqual({ x: 3, y: 3, width: 204, height: 291 });
    expect(g.frame).toEqual(layout.mapFrame);
    expect(g.window.width).toBeCloseTo(190 / 1.5, 9);
    expect(g.window.minX + g.window.width / 2).toBeCloseTo(30, 9);
    // A custom paper's page is its own sizes.
    const snap = snapshotOf(sheet());
    const custom = geometryOf(sheet(), { ...snap, layout: { ...snap.layout, paper: "custom", orientation: "landscape", paperWidthMm: 300, paperHeightMm: 200 } });
    expect(custom.paper).toEqual({ widthMm: 300, heightMm: 200 });
  });

  it("another paper or orientation: the frame inside the margin and the block on the standard spot of the new page, the objects where they were; the same paper is no change", () => {
    const snap = snapshotOf(sheet());
    expect(withPaper(snap, { paper: "A4", orientation: "portrait" })).toBe(snap);
    const a3 = withPaper(snap, { paper: "A3", orientation: "landscape" });
    expect(a3.layout).toMatchObject({ paper: "A3", orientation: "landscape", printScale: 10000, printMarginMm: 3, mapFrame: { x: 3, y: 3, width: 414, height: 291 }, description: { visible: true, x: 420 - 3 - 48, y: 7, cellSizeMm: 6 } });
    expect(a3.layout.objects).toBe(snap.layout.objects);
    expect(a3.centre).toEqual(snap.centre);
    expect(geometryOf(sheet(), a3).paper).toEqual({ widthMm: 420, heightMm: 297 });
    expect(withPaper(snap, { paper: "A4", orientation: "landscape" }).layout.mapFrame).toEqual({ x: 3, y: 3, width: 291, height: 204 });
  });

  it("another margin: the frame keeps its distance to it; the same margin is no change", () => {
    const snap = snapshotOf(sheet());
    expect(withMargin(snap, 3)).toBe(snap);
    expect(withMargin(snap, 8).layout).toMatchObject({ printMarginMm: 8, mapFrame: { x: 15, y: 15, width: 180, height: 267 } });
    expect(withMargin(snap, 0).layout.mapFrame).toEqual({ x: 7, y: 7, width: 196, height: 283 });
    // Never thinner than 10 mm.
    expect(withMargin(snap, 50).layout.mapFrame).toMatchObject({ width: 96, height: 183 });
    expect(withMargin({ ...snap, layout: { ...snap.layout, mapFrame: { x: 10, y: 10, width: 40, height: 40 } } }, 28).layout.mapFrame).toEqual({ x: 35, y: 35, width: 10, height: 10 });
  });

  it("Q12: the shared objects that name the map and are on another paper are counted", () => {
    const rows = [{ paper: "A4-portrait" }, { paper: "A3-landscape" }, { paper: "A4-landscape" }, { paper: "custom300x200-landscape" }];
    expect(onOtherPaper(rows, { paper: "A4", orientation: "portrait" })).toBe(3);
    expect(onOtherPaper(rows, { paper: "A3", orientation: "landscape" })).toBe(3);
    expect(onOtherPaper(rows, { paper: "custom", orientation: "landscape", paperWidthMm: 300, paperHeightMm: 200 })).toBe(3);
    expect(onOtherPaper([], { paper: "A4", orientation: "portrait" })).toBe(0);
    expect(onOtherPaper([{ paper: "A4-portrait" }], { paper: "A4", orientation: "portrait" })).toBe(0);
  });

  it("the layout request: the map's objects, the scale's text value, the block where the snapshot puts it", () => {
    const s = sheet();
    const base = snapshotOf(s);
    const snap = { ...base, layout: { ...base.layout, printScale: 5000, description: { visible: true, x: 100, y: 20, cellSizeMm: 7 } } };
    const r = layoutRequestOf(s, snap, geometryOf(s, snap));
    expect(r.page.objects).toEqual([own]);
    expect(r.page.textValues).toMatchObject({ course: "A", scale: "1:5000" });
    expect(r).not.toHaveProperty("overprintScale");
    expect(r.page.description).toMatchObject({ x: 100, y: 20, cellSizeMm: 7, title: "A" });
    expect(r.page.description!.rows).toHaveLength(1);
    const hidden = { ...snap, layout: { ...snap.layout, description: { ...snap.layout.description, visible: false } } };
    expect(layoutRequestOf(s, hidden, geometryOf(s, snap)).page.description).toBeNull();
    expect(r.appearance).toEqual({ circle: 1, line: 1, number: 1 });
  });

  it("the overprint sizes are the read's (the map's own or the event's, K13); the snapshot holds none", () => {
    const s = { ...sheet(), appearance: { circle: 1.2, line: 1, number: 0.9 } };
    const snap = snapshotOf(s);
    expect(layoutRequestOf(s, snap, geometryOf(s, snap)).appearance).toEqual({ circle: 1.2, line: 1, number: 0.9 });
  });

  it("shared page objects are drawn under the map's own: the read's, or the ones Layout mode shows (K6a)", () => {
    const stamp = { id: "stamp", kind: "rectangle" as const, anchor: "page" as const, x: 5, y: 5, width: 20, height: 10, fillMode: "none" as const };
    const s = { ...sheet(), sharedObjects: [{ id: 7, object: stamp, scope: { courses: "all" as const }, paper: "A4-portrait", z: 0, version: "9" }] };
    const snap = snapshotOf(s);
    expect(layoutRequestOf(s, snap, geometryOf(s, snap)).page.objects).toEqual([stamp, own]);
    // The page's own state wins: a body mid-drag, a row removed.
    const moved = { ...stamp, x: 50 };
    expect(layoutRequestOf(s, snap, geometryOf(s, snap), [moved]).page.objects).toEqual([moved, own]);
    expect(layoutRequestOf(s, snap, geometryOf(s, snap), []).page.objects).toEqual([own]);
    // Never part of what a gesture stores.
    expect(snap.layout.objects).toEqual([own]);
  });

  it("an older map is drawn as it prints until its first write: its template's objects under the shared ones; written, every object of the map is above them", () => {
    const stamp = { id: "stamp", kind: "rectangle" as const, anchor: "page" as const, x: 5, y: 5, width: 20, height: 10, fillMode: "none" as const };
    const snap = snapshotOf(sheet("older"));
    expect(drawnObjects(snap, [stamp])).toEqual([furniture, stamp, own]);
    expect(drawnObjects(written(snap), [stamp])).toEqual([stamp, furniture, own]);
    expect(drawnObjects(snap, [])).toEqual([furniture, own]);
    const s = sheet("older");
    expect(layoutRequestOf(s, snap, geometryOf(s, snap), [stamp]).page.objects).toEqual([furniture, stamp, own]);
  });

  it("a course sheet's part reaches the layer request (course-layer.md §11, F5)", () => {
    const s = sheet();
    const part = { ...s, sheet: { ...s.sheet!, sectionIndex: 1 } };
    expect(layoutRequestOf(part, snapshotOf(part), geometryOf(part, snapshotOf(part))).section).toBe(1);
  });

  it("what the sheet prints of the controls (K2): every control on All controls, the group on a setter sheet, the course on a course's sheet", () => {
    const of = (over: object) => {
      const s = sheet();
      const e = { ...s, sheet: { ...s.sheet!, ...over } } as EditorSheet;
      return layoutRequestOf(e, snapshotOf(e), geometryOf(e, snapshotOf(e))).sites;
    };
    expect(of({ kind: "all_controls" })).toBe("all");
    expect(of({ kind: "setter", setter: { index: 1, controls: [31, 45], unassigned: [] } })).toEqual(["31", "45"]);
    expect(of({ kind: "setter", setter: null })).toEqual([]);
    expect(of({ kind: "course" })).toBe("course");
    expect(of({ kind: "course", classSeq: 7 })).toBe("course");
  });

  it("moved numbers (K12, course-layout.md §8): the read's record in the snapshot and the layer request on All controls and an event's setter map; never on a course's map or a frozen row", () => {
    const record = { "31": { dx: -4, dy: 2 }, "77": { dx: 1, dy: 1 } };
    const of = (over: Record<string, unknown>) => {
      const s = sheet();
      return { ...s, sheet: { ...s.sheet!, courseSeq: null, classSeq: null, labelOffsets: record, ...over } } as EditorSheet;
    };
    const request = (s: EditorSheet, snap = snapshotOf(s)) => layoutRequestOf(s, snap, geometryOf(s, snap)).labelOffsets;
    for (const s of [of({ kind: "all_controls" }), of({ kind: "setter", setter: { index: 1, controls: [31], unassigned: [] } })]) {
      expect(numbersSheet(s)).toBe(true);
      // The whole record, also the entry of a control the map does not draw: a save sends it back as it is.
      expect(snapshotOf(s).labelOffsets).toEqual(record);
      expect(request(s)).toEqual(record);
      expect(request(s, { ...snapshotOf(s), labelOffsets: {} })).toBeUndefined();
    }
    for (const s of [of({ kind: "course", courseSeq: 3 }), of({ kind: "setter", courseSeq: 3 }), of({ kind: "all_controls", classSeq: 7 })]) {
      expect(numbersSheet(s)).toBe(false);
      expect(snapshotOf(s).labelOffsets).toEqual({});
      // A stale snapshot value still draws nothing there.
      expect(request(s, { ...snapshotOf(s), labelOffsets: record })).toBeUndefined();
    }
  });

  it("withLabelOffset: one key set or removed; the same record is the same snapshot (no write)", () => {
    const s = sheet();
    const snap = { ...snapshotOf(s), labelOffsets: { "31": { dx: -4, dy: 2 } } };
    expect(withLabelOffset(snap, "32", { dx: 1, dy: 0 }).labelOffsets).toEqual({ "31": { dx: -4, dy: 2 }, "32": { dx: 1, dy: 0 } });
    expect(withLabelOffset(snap, "31", { dx: 5, dy: 5 }).labelOffsets).toEqual({ "31": { dx: 5, dy: 5 } });
    expect(withLabelOffset(snap, "31", null).labelOffsets).toEqual({});
    expect(withLabelOffset(snap, "31", { dx: -4, dy: 2 })).toBe(snap);
    expect(withLabelOffset(snap, "99", null)).toBe(snap);
    expect(snap.labelOffsets).toEqual({ "31": { dx: -4, dy: 2 } });
  });

  it("controlNames (course-layout.md §8): a setter sheet's Show names as the read says it, in the snapshot and the layer request; an all-controls or course sheet never", () => {
    const named = (kind: string, on: boolean) => {
      const s = sheet();
      // The read's own answer, not the legacy override (which says the opposite here).
      return { ...s, sheet: { ...s.sheet!, kind, controlNames: on, overrides: { controlNames: !on || undefined } } } as EditorSheet;
    };
    const s = named("setter", true);
    expect(namesSheet(s)).toBe(true);
    expect(snapshotOf(s).controlNames).toBe(true);
    expect(layoutRequestOf(s, snapshotOf(s), geometryOf(s, snapshotOf(s))).controlNames).toBe(true);
    const off = named("setter", false);
    expect(snapshotOf(off).controlNames).toBe(false);
    expect(layoutRequestOf(off, snapshotOf(off), geometryOf(off, snapshotOf(off))).controlNames).toBeUndefined();
    expect(namesSheet(named("all_controls", true))).toBe(false);
    expect(snapshotOf(named("all_controls", true)).controlNames).toBe(false);
    const course = named("course", true);
    expect(namesSheet(course)).toBe(false);
    expect(snapshotOf(course).controlNames).toBe(false);
    // A stale snapshot value still draws nothing on a course sheet.
    expect(layoutRequestOf(course, { ...snapshotOf(course), controlNames: true }, geometryOf(course, snapshotOf(course))).controlNames).toBeUndefined();
  });

  it("the white-out-outside fill mode stays in the inspector although the O tool is gone (D14)", () => {
    expect(FILL_MODES).toContain("whiteoutInverted");
  });

  it("placement: each rail kind at the click, clamped to the printable area", () => {
    const printable = { x: 3, y: 3, width: 204, height: 291 };
    const header = placeObject("header", { x: 50, y: 20 }, printable)!;
    expect(header).toMatchObject({ kind: "text", anchor: "page", x: 50, y: 20, fontSizeMm: 6 });
    expect(placeObject("whiteout", { x: 50, y: 50 }, printable)).toMatchObject({ kind: "rectangle", fillMode: "whiteout" });
    expect(placeObject("whiteout", { x: 50, y: 50 }, printable)).not.toHaveProperty("stroke");
    expect(placeObject("image", { x: 1, y: 1 }, printable, 9)).toMatchObject({ kind: "image", graphicId: 9, x: 3, y: 3 });
    expect(placeObject("image", { x: 1, y: 1 }, printable)).toBeNull();
    expect(placeObject("line", { x: 50, y: 50 }, printable)).toMatchObject({ kind: "path", closed: false });
  });

  it("a drawn polygon (P, D16): a closed page path with the drawn points and createObjectAt's defaults", () => {
    const points = [{ x: 40, y: 60 }, { x: 90, y: 60, hOut: { x: 0, y: 5 } }, { x: 60, y: 110 }];
    const o = pathObject(points, { x: 3, y: 3, width: 204, height: 291 });
    expect(o).toMatchObject({ kind: "path", anchor: "page", closed: true, points, stroke: "#000000", strokeWidthMm: 0.35, fillMode: "none" });
    expect(o.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("page objects' style fields (J8, docs/course-layout.md §3 \"Style fields\")", () => {
  const printable = { x: 3, y: 3, width: 204, height: 291 };
  const img = { id: "i", kind: "image" as const, anchor: "page" as const, graphicId: 1, x: 50, y: 50, width: 40, height: 20 };
  const rect = { id: "r", kind: "rectangle" as const, anchor: "page" as const, x: 10, y: 10, width: 20, height: 10, fillMode: "whiteout" as const };
  const text = { id: "t", kind: "text" as const, anchor: "page" as const, x: 10, y: 10, text: "A", fontSizeMm: 4, color: "#000000" };
  const line = { id: "l", kind: "line" as const, anchor: "page" as const, x1: 0, y1: 0, x2: 5, y2: 5, stroke: "#000000", strokeWidthMm: 0.3 };

  it("which fields each kind shows", () => {
    expect(styleShowOf(img)).toEqual({ blend: true, rotation: true, flip: true, size: true, crop: true, lock: true, knockout: true });
    expect(styleShowOf(rect)).toEqual({ blend: false, rotation: true, flip: false, size: true, crop: false, lock: false, knockout: false });
    expect(styleShowOf({ ...rect, fillMode: "solid" as const })).toMatchObject({ blend: true });
    expect(styleShowOf(text)).toMatchObject({ blend: true, rotation: true, size: false });
    expect(styleShowOf(line)).toMatchObject({ blend: true, rotation: false, size: false });
  });

  it("the y-down adapter round-trips a page box", () => {
    expect(styleGeometryOf(img)).toEqual([{ x: 50, y: -70 }, { x: 90, y: -50 }]);
    expect(rectOfStyleGeometry(styleGeometryOf(img)!)).toEqual({ x: 50, y: 50, width: 40, height: 20 });
    expect(styleGeometryOf(text)).toBeUndefined();
  });

  it("a commit is the whole next object: a removed key stays removed; a box applied and kept on the page", () => {
    const withOpacity = { ...img, opacity: 0.5 };
    const { opacity: _o, ...plain } = withOpacity;
    expect(styleChangeOf(withOpacity, { props: plain }, printable)).toEqual(img);
    expect(styleChangeOf(img, { geometry: [{ x: 60, y: -65 }, { x: 80, y: -55 }] }, printable)).toMatchObject({ x: 60, y: 55, width: 20, height: 10 });
    expect(styleChangeOf(img, { geometry: [{ x: -10, y: -65 }, { x: 10, y: -55 }] }, printable)).toMatchObject({ x: 3, width: 20 });
  });

  it("a rotation is kept on the page by the turned box; opacity alone moves nothing; a size is at most the printable area", () => {
    const edge = { ...img, x: 165, y: 5 };
    const turned = styleChangeOf(edge, { props: { ...edge, rotationDeg: 90 } }, printable) as typeof img;
    // 40 × 20 turned 90° is 20 wide, 40 tall about its centre (185, 15): pushed down to the top margin.
    expect(turned.y + turned.height / 2 - 20).toBeCloseTo(3, 6);
    expect(turned.x).toBe(165);
    const header = { ...text, x: 200, text: "A long header text" };
    expect(styleChangeOf(header, { props: { ...header, opacity: 0.5 } }, printable)).toMatchObject({ x: 200 });
    const big = styleChangeOf(img, { geometry: sizeChange(styleGeometryOf(img)!, "width", 1000, true) }, printable) as typeof img;
    expect(big.width).toBeCloseTo(204, 6);
    expect(big.height).toBeCloseTo(102, 6);
    expect(big.x).toBeCloseTo(3, 6);
    const wide = styleChangeOf({ ...rect, fillMode: "solid" as const }, { geometry: sizeChange(styleGeometryOf(rect)!, "width", 500, false) }, printable) as typeof rect;
    expect([wide.x, wide.width, wide.height]).toEqual([3, 204, 10]);
  });

  // The renderer's rule: the page box flipped to y-up (`flipPageObject`), turned by `course.imageCorners`, the source
  // (u, v) placed bilinearly in the crop; back to page mm y-down.
  const H = 297;
  function place(o: CourseMapObject & { kind: "image" }, u: number, v: number) {
    const crop = o.crop ?? { x: 0, y: 0, width: 1, height: 1 };
    const [bl, br, tr, tl] = course.imageCorners({ x: o.x, y: H - o.y - o.height, width: o.width, height: o.height }, o);
    const s = (u - crop.x) / crop.width, t = (v - crop.y) / crop.height;
    const top = { x: tl.x + (tr.x - tl.x) * s, y: tl.y + (tr.y - tl.y) * s };
    const bot = { x: bl.x + (br.x - bl.x) * s, y: bl.y + (br.y - bl.y) * s };
    return { x: top.x + (bot.x - top.x) * t, y: H - (top.y + (bot.y - top.y) * t) };
  }
  for (const style of [{ rotationDeg: 30, flipH: true }, { rotationDeg: -70, flipV: true }, { rotationDeg: 90, flipH: true, flipV: true, crop: { x: 0.1, y: 0.2, width: 0.6, height: 0.5 } }]) {
    it(`a crop through the adapter keeps a source pixel in place on the page: ${JSON.stringify(style)}`, () => {
      const o = { ...img, x: 80, y: 100, ...style } as CourseMapObject & { kind: "image" };
      const r = cropChange(styleGeometryOf(o)!, o, o.crop, { x: 0.25, y: 0.3, width: 0.4, height: 0.3 });
      const n = styleChangeOf(o, { props: { ...o, crop: r.crop }, geometry: r.geometry }, printable) as typeof o;
      const a = place(o, 0.4, 0.45), b = place(n, 0.4, 0.45);
      expect(b.x).toBeCloseTo(a.x, 6);
      expect(b.y).toBeCloseTo(a.y, 6);
    });
  }

  it("a crop on a page image in y-down page mm: left 25 % and top 50 % keep the visible pixels in place", () => {
    const left = cropChange(styleGeometryOf(img)!, {}, undefined, { x: 0.25, y: 0, width: 0.75, height: 1 });
    expect(rectOfStyleGeometry(left.geometry)).toEqual({ x: 60, y: 50, width: 30, height: 20 });
    const top = cropChange(styleGeometryOf(img)!, {}, undefined, { x: 0, y: 0.5, width: 1, height: 0.5 });
    expect(rectOfStyleGeometry(top.geometry)).toEqual({ x: 50, y: 60, width: 40, height: 10 });
  });
});

describe("a line's or path's turn and flip (J9, docs/course-layout.md §3 \"Rotate and flip a line or path\")", () => {
  const printable = { x: 3, y: 3, width: 204, height: 291 };
  const path = { id: "p", kind: "path" as const, anchor: "page" as const, closed: true, fillMode: "none" as const,
    points: [{ x: 50, y: 50, hOut: { x: 5, y: 0 } }, { x: 70, y: 50 }, { x: 70, y: 60 }, { x: 50, y: 60 }] };
  it("a quarter turn clockwise as seen on the page turns vertices and handles about the bounds' centre", () => {
    const r = transformPathOf(path, { kind: "rotate", deg: 90 }, printable) as typeof path;
    // Centre (60, 55); the top-left vertex goes to the top-right, its rightward handle points down the page.
    expect(r.points[0].x).toBeCloseTo(65, 6);
    expect(r.points[0].y).toBeCloseTo(45, 6);
    expect(r.points[0].hOut!.x).toBeCloseTo(0, 6);
    expect(r.points[0].hOut!.y).toBeCloseTo(5, 6);
    expect(r.closed).toBe(true);
  });
  it("a flip mirrors about the centre and keeps the bounds; the legacy line kind; kept on the page; boxes refused", () => {
    const f = transformPathOf(path, { kind: "flip", axis: "h" }, printable) as typeof path;
    expect(f.points.map((p) => p.x)).toEqual([70, 50, 50, 70]);
    expect(f.points[0].hOut).toEqual({ x: -5, y: 0 });
    const line = { id: "l", kind: "line" as const, anchor: "page" as const, x1: 10, y1: 10, x2: 30, y2: 20, stroke: "#000000", strokeWidthMm: 0.3 };
    expect(transformPathOf(line, { kind: "flip", axis: "v" }, printable)).toMatchObject({ x1: 10, y1: 20, x2: 30, y2: 10 });
    const edge = { ...line, x1: 4, y1: 10, x2: 44, y2: 10 };
    const turned = transformPathOf(edge, { kind: "rotate", deg: 90 }, printable) as typeof line;
    expect(Math.min(turned.y1, turned.y2)).toBeCloseTo(3, 6);
    const long = { ...line, x1: 100, y1: 20, x2: 100, y2: 270 };
    const across = transformPathOf(long, { kind: "rotate", deg: 90 }, printable) as typeof line;
    expect(Math.min(across.x1, across.x2)).toBeCloseTo(3, 6);
    expect(transformPathOf(path, { kind: "rotate", deg: 360 }, printable)).toBeNull();
    expect(transformPathOf({ id: "t", kind: "text", anchor: "page", x: 1, y: 1, text: "A", fontSizeMm: 4, color: "#000000" }, { kind: "rotate", deg: 90 }, printable)).toBeNull();
  });
});

describe("duplicate and paste of a page object (J12, docs/course-layout.md §2 \"Keys\")", () => {
  const printable = { x: 3, y: 3, width: 204, height: 291 };
  const rect = { id: "r", anchor: "page", kind: "rectangle", x: 20, y: 30, width: 10, height: 6 } as CourseMapObject;

  it("duplicate: 3 mm down-right on the page with a new id; kept on the printable area", () => {
    const d = duplicatePageObject(rect, printable) as typeof rect & { x: number; y: number };
    expect(d.id).not.toBe("r");
    expect([d.x, d.y]).toEqual([23, 33]);
    const edge = duplicatePageObject({ ...rect, x: 200, y: 290 } as CourseMapObject, printable) as typeof rect & { x: number; y: number; width: number };
    expect(edge.x + edge.width).toBeLessThanOrEqual(207 + 1e-9);
  });

  it("a knockout page image (J15) keeps its flag through duplicate and paste", () => {
    const img = { id: "i", anchor: "page", kind: "image", graphicId: 1, x: 20, y: 30, width: 10, height: 6, knockout: true } as CourseMapObject;
    expect(duplicatePageObject(img, printable)).toMatchObject({ knockout: true });
    expect(pastePageObject(img, { x: 100, y: 100 }, printable)).toMatchObject({ knockout: true });
  });

  it("paste: centred on the point, a new id, kept on the printable area", () => {
    const p = pastePageObject(rect, { x: 100, y: 100 }, printable) as typeof rect & { x: number; y: number };
    expect([p.x, p.y]).toEqual([95, 97]);
    expect(p.id).not.toBe("r");
    const out = pastePageObject(rect, { x: 0, y: 0 }, printable) as typeof rect & { x: number; y: number };
    expect([out.x, out.y]).toEqual([3, 3]);
  });
});


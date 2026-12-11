import { describe, expect, it, vi } from "vitest";
import type { CourseMapObject } from "@oxygen/shared";
import type { ToolPointer } from "../../../components/MapViewer";
import { sheetWindow, toView, upOf, type SheetGeometry } from "../../../lib/editor/layout";
import { rotationAt } from "../../../lib/editor/transform-gestures";
import { LAYOUT_KEYS, SELECTED_CONTROL_COLOUR, distributeShapes, layoutBinding, type DistributeSite, type LayoutBindingContext, type LayoutGesture } from "../layout/bindings";
import { UNASSIGNED_COLOUR } from "../../../lib/editor/setter-maps";
import type { GestureRef } from "../tools/bindings";
import type { PolygonState } from "../tools/polygon";

// A4, frame 10 mm in, map at the print scale (1 page mm = 1 paper mm), centred on (0, 0): page (105, 148.5) is paper (0, 0).
const frame = { x: 10, y: 10, width: 190, height: 277 };
const g: SheetGeometry = {
  paper: { widthMm: 210, heightMm: 297 },
  printable: { x: 3, y: 3, width: 204, height: 291 },
  frame,
  window: sheetWindow(frame, { x: 0, y: 0 }, 10000, 10000),
};
const at = (x: number, y: number, over: Partial<ToolPointer> = {}): ToolPointer => ({ pt: toView({ x, y }, g), target: null, shift: false, mmPerPx: 0.1, ...over });
const view = (x: number, y: number) => toView({ x, y }, g);

const box: CourseMapObject = { id: "box", kind: "rectangle", anchor: "page", x: 50, y: 50, width: 30, height: 20, fillMode: "none" };
const logo: CourseMapObject = { id: "logo", kind: "image", anchor: "page", graphicId: 9, x: 150, y: 250, width: 30, height: 30 };

function ctx(over: Partial<Omit<LayoutBindingContext, "onPreview" | "onCommit" | "onSelect" | "onPlace">> = {}) {
  const gesture: { current: LayoutGesture } = { current: null };
  const fns = { onPreview: vi.fn(), onCommit: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
  const c: LayoutBindingContext = {
    geometry: g, editable: [box], description: { visible: true, x: 140, y: 12, cellSizeMm: 6 }, block: { x: 140, y: 12, width: 48, height: 30 },
    centre: { x: 0, y: 0 }, selection: null, tool: { kind: "select" }, snapping: false, gesture,
    ...fns,
    ...over,
  };
  return { ...c, ...fns };
}

describe("Layout binding (docs/course-layout.md §2, §3; 08 §5.3 Layout column)", () => {
  it("the rail's keys: no white-out-outside tool (D14), the polygon stays", () => {
    expect(Object.keys(LAYOUT_KEYS)).toEqual(["V", "H", "T", "I", "D", "W", "L", "R", "P"]);
    expect(Object.values(LAYOUT_KEYS)).not.toContain("whiteoutOutside");
    expect(LAYOUT_KEYS.O).toBeUndefined();
  });

  it("is exclusive: course targets stay off, a drag on nothing pans", () => {
    const c = ctx();
    const b = layoutBinding(c);
    expect(b.exclusive).toBe(true);
    expect(b.onPointerDown!(at(120, 200))).toBe(false);
  });

  it("a read-only page (an old class row, K14): the sheet is drawn, nothing is selected, pressed, dragged or placed", () => {
    const c = ctx({ readOnly: true, selection: { kind: "object", id: "box" }, tool: { kind: "place", what: "text" } });
    const b = layoutBinding(c);
    expect(b.exclusive).toBe(true);
    const ids = b.shapes!.flatMap((s) => ("testId" in s && s.testId ? [s.testId] : []));
    expect(ids).toEqual(expect.arrayContaining(["editor-layout-paper", "editor-layout-frame", "editor-layout-description"]));
    expect(ids).not.toContain("editor-layout-selection");
    expect(b.cursor).toBeUndefined();
    expect(b.onPointerDown?.(at(60, 60)) ?? false).toBe(false);
    b.onClick?.(at(60, 60));
    b.onDoubleClick?.(at(60, 60));
    b.onPointerDrag?.(view(70, 70));
    b.onPointerUp?.(view(70, 70));
    expect(c.gesture.current).toBeNull();
    for (const fn of [c.onSelect, c.onCommit, c.onPreview, c.onPlace]) expect(fn).not.toHaveBeenCalled();
  });

  it("draws the sheet on the UI layer; page images are the map engine's (J6), not a UI shape", () => {
    const shapes = layoutBinding(ctx()).shapes!;
    const ids = shapes.flatMap((s) => ("testId" in s && s.testId ? [s.testId] : []));
    expect(ids).toEqual(expect.arrayContaining(["editor-layout-paper", "editor-layout-printable", "editor-layout-frame", "editor-layout-description"]));
    expect(ids).not.toContain("editor-layout-image");
    // K1: the paper line is drawn when Layout gives one.
    expect(ids).not.toContain("editor-layout-paper-line");
    const line = layoutBinding({ ...ctx(), paperLine: "A4 · Portrait · 1:10 000" }).shapes!.find((s) => s.kind === "text" && s.testId === "editor-layout-paper-line");
    expect(line).toMatchObject({ text: "A4 · Portrait · 1:10 000" });
  });

  it("click on an object selects it; a drag moves it by the page offset and commits once", () => {
    const c = ctx();
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(60, 60))).toBe(true);
    expect(c.onSelect).toHaveBeenCalledWith({ kind: "object", id: "box" });
    b.onPointerDrag!(view(65, 58));
    const preview = c.onPreview.mock.calls[0][0];
    const moved = preview.objects[0] as Extract<CourseMapObject, { kind: "rectangle" }>;
    expect(moved.x).toBeCloseTo(55, 6);
    expect(moved.y).toBeCloseTo(48, 6);
    b.onPointerUp!(view(65, 58));
    expect(c.onPreview).toHaveBeenLastCalledWith(null);
    expect(c.onCommit).toHaveBeenCalledTimes(1);
  });

  it("a click without movement selects only; snapping moves in whole millimetres", () => {
    const c = ctx({ snapping: true });
    const b = layoutBinding(c);
    b.onPointerDown!(at(60, 60));
    b.onPointerUp!(view(60, 60));
    expect(c.onCommit).not.toHaveBeenCalled();
    b.onPointerDown!(at(60, 60));
    b.onPointerDrag!(view(62.4, 60.6));
    b.onPointerUp!(view(62.4, 60.6));
    const o = c.onCommit.mock.calls[0][0].objects[0] as Extract<CourseMapObject, { kind: "rectangle" }>;
    expect(o.x).toBeCloseTo(52, 6);
    expect(o.y).toBeCloseTo(51, 6);
  });

  it("the selected object's handle resizes it inside the printable area", () => {
    const c = ctx({ selection: { kind: "object", id: "box" } });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(80, 70))).toBe(true);
    b.onPointerDrag!(view(300, 80));
    b.onPointerUp!(view(300, 80));
    const o = c.onCommit.mock.calls[0][0].objects[0] as Extract<CourseMapObject, { kind: "rectangle" }>;
    expect(o.x + o.width).toBeCloseTo(207, 6);
    expect(o.height).toBeCloseTo(30, 6);
  });

  it("nothing on the page is locked (K7a): an object that was a template's is taken as any other; a click on no object selects the frame, off it nothing", () => {
    const c = ctx({ editable: [logo, box] });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(160, 260))).toBe(true);
    b.onPointerUp!(view(160, 260));
    expect(c.onSelect).toHaveBeenCalledWith({ kind: "object", id: "logo" });
    const empty = ctx();
    const e = layoutBinding(empty);
    expect(e.onPointerDown!(at(160, 260))).toBe(false);
    e.onClick!(at(160, 260));
    expect(empty.onSelect).toHaveBeenCalledWith({ kind: "frame" });
    e.onClick!(at(5, 5));
    expect(empty.onSelect).toHaveBeenLastCalledWith(null);
  });

  it("align map: the selected frame dragged moves the window centre by the drag (paper mm)", () => {
    const c = ctx({ selection: { kind: "frame" }, centre: { x: 0, y: 0 } });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(120, 200))).toBe(true);
    b.onPointerDrag!(view(130, 190));
    expect(c.onPreview.mock.calls[0][0].centre.x).toBeCloseTo(10, 6);
    expect(c.onPreview.mock.calls[0][0].centre.y).toBeCloseTo(10, 6);
    b.onPointerUp!(view(130, 190));
    expect(c.onCommit).toHaveBeenCalledWith({ centre: expect.objectContaining({ x: expect.closeTo(10, 6), y: expect.closeTo(10, 6) }) });
  });

  it("the block moves by its own drag, kept on the printable area", () => {
    const c = ctx();
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(150, 20))).toBe(true);
    expect(c.onSelect).toHaveBeenCalledWith({ kind: "description" });
    b.onPointerDrag!(view(200, 20));
    b.onPointerUp!(view(200, 20));
    const d = c.onCommit.mock.calls[0][0].description;
    expect(d.x).toBeCloseTo(207 - 48, 6);
    expect(d.y).toBeCloseTo(12, 6);
  });

  it("an armed placement tool: drag pans, a click places at the page point", () => {
    const c = ctx({ tool: { kind: "place", what: "image", graphicId: 9 } });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(60, 60))).toBe(false);
    b.onClick!(at(40, 100));
    const [what, page, graphic] = c.onPlace.mock.calls[0];
    expect(what).toBe("image");
    expect(page.x).toBeCloseTo(40, 6);
    expect(page.y).toBeCloseTo(100, 6);
    expect(graphic).toBe(9);
  });
});

describe("P: polygons drawn with the course editor's area flow (D16, docs/course-layout.md §3)", () => {
  function drawing(poly: PolygonState, over: Partial<Omit<LayoutBindingContext, "onPreview" | "onCommit" | "onSelect" | "onPlace">> = {}) {
    const draw = { gesture: { current: null } as GestureRef, hover: null, onHover: vi.fn(), onPoly: vi.fn(), onPath: vi.fn(), onCancel: vi.fn() };
    const c = ctx({ tool: { kind: "draw", poly }, draw, ...over });
    return { c, draw, b: layoutBinding(c) };
  }
  const empty: PolygonState = { kind: "layout_path", vertices: [] };

  it("arms the polygon flow: exclusive, crosshair, the sheet still drawn under the preview", () => {
    const { b } = drawing({ kind: "layout_path", vertices: [view(40, 60), view(90, 60)] });
    expect(b.exclusive).toBe(true);
    expect(b.cursor).toBe("crosshair");
    const ids = b.shapes!.flatMap((s) => ("testId" in s && s.testId ? [s.testId] : []));
    expect(ids).toEqual(expect.arrayContaining(["editor-layout-paper", "editor-layout-frame", "editor-polygon", "editor-polygon-vertex"]));
  });

  it("a press places a vertex at the pointer; with the grid on, on whole page millimetres", () => {
    const { b, draw } = drawing(empty);
    expect(b.onPointerDown!(at(40.4, 60.3))).toBe(true);
    const v = draw.onPoly.mock.calls[0][0].vertices[0];
    expect(v.x).toBeCloseTo(view(40.4, 60.3).x, 9);
    const snapped = drawing(empty, { snapping: true });
    snapped.b.onPointerDown!(at(40.4, 60.6));
    const w = snapped.draw.onPoly.mock.calls[0][0].vertices[0];
    expect(w.x).toBeCloseTo(view(40, 61).x, 9);
    expect(w.y).toBeCloseTo(view(40, 61).y, 9);
  });

  it("a click on the first vertex closes: one path in page mm, handles mapped, vertices clamped", () => {
    // View mm here are page mm mirrored (y up): a handle 10 view mm up is 10 page mm up the page.
    const a = view(40, 60);
    // Vertices 0 and 2 placed with Alt (corners), vertex 1 pulled by a click-drag.
    const poly: PolygonState = {
      kind: "layout_path",
      vertices: [{ ...a, corner: true }, { ...view(90, 60), hOut: { x: 0, y: 10 }, hIn: { x: 0, y: -10 }, pulled: true }, { ...view(300, 110), corner: true }],
    };
    const { b, draw } = drawing(poly);
    expect(b.onPointerDown!(at(40, 60))).toBe(false);
    b.onClick!(at(40, 60));
    expect(draw.onPath).toHaveBeenCalledTimes(1);
    const pts = draw.onPath.mock.calls[0][0];
    expect(pts).toHaveLength(3);
    expect(pts[0].x).toBeCloseTo(40, 9);
    expect(pts[0].y).toBeCloseTo(60, 9);
    expect(pts[1].hOut.x).toBeCloseTo(0, 9);
    expect(pts[1].hOut.y).toBeCloseTo(-10, 9);
    expect(pts[2].x).toBeCloseTo(207, 9);
    expect(pts[0].hOut).toBeUndefined();
    // Plain clicks are smooth (F18): every vertex of the ring gets handles, wrapped at the close; no flag is stored.
    const plain = drawing({ kind: "layout_path", vertices: [a, view(90, 60), view(90, 110)] });
    plain.b.onClick!(at(40, 60));
    const smooth = plain.draw.onPath.mock.calls[0][0];
    expect(smooth.every((q: { hOut?: unknown; hIn?: unknown }) => q.hOut && q.hIn)).toBe(true);
    smooth.forEach((q: object) => expect(q).not.toHaveProperty("corner"));
  });

  it("right-click cancels", () => {
    const { b, draw } = drawing(empty);
    b.onContextMenu!(at(50, 50));
    expect(draw.onCancel).toHaveBeenCalled();
  });
});

describe("V on a selected path: the course editor's geometry gestures (D16, docs/course-layout.md §3)", () => {
  type Path = Extract<CourseMapObject, { kind: "path" }>;
  const poly: Path = {
    id: "poly", kind: "path", anchor: "page", closed: true, fillMode: "none", stroke: "#000000", strokeWidthMm: 0.35,
    points: [{ x: 40, y: 60 }, { x: 90, y: 60, hIn: { x: -5, y: 0 }, hOut: { x: 5, y: 0 } }, { x: 90, y: 110 }, { x: 40, y: 110 }],
  };
  const edit = (over: Partial<Omit<LayoutBindingContext, "onPreview" | "onCommit" | "onSelect" | "onPlace">> = {}) => {
    const onVertexFocus = vi.fn();
    const c = ctx({ editable: [box, poly], selection: { kind: "object", id: "poly" }, onVertexFocus, ...over });
    return { c, onVertexFocus, b: layoutBinding(c) };
  };
  const committed = (c: ReturnType<typeof ctx>): Path => c.onCommit.mock.calls[c.onCommit.mock.calls.length - 1][0].objects.find((o: CourseMapObject) => o.id === "poly");

  it("draws the outline along its curves, a handle per vertex (focused active) and a grip per Bézier handle", () => {
    const { b } = edit({ focusedVertex: 2 });
    const shapes = b.shapes!;
    const outline = shapes.filter((s) => "testId" in s && s.testId === "editor-layout-selection");
    expect(outline).toHaveLength(1);
    expect(outline[0].kind === "line" && outline[0].points.length).toBeGreaterThan(4);
    const handles = shapes.filter((s) => s.kind === "handle" && s.testId === "editor-layout-handle");
    expect(handles).toHaveLength(4);
    expect(handles.find((h) => h.kind === "handle" && h.active)).toMatchObject({ data: { index: "2", focused: "true" } });
    expect(shapes.filter((s) => s.kind === "grip" && s.testId === "editor-layout-grip")).toHaveLength(2);
  });

  it("a vertex drag moves that vertex by the page offset, clamped to the printable area, in whole mm with the grid", () => {
    const { c, b } = edit({ snapping: true });
    expect(b.onPointerDown!(at(90, 110))).toBe(true);
    b.onPointerDrag!(view(95.4, 120.6));
    expect(c.onPreview.mock.calls[0][0].objects[1].points[2]).toEqual({ x: 95, y: 121 });
    b.onPointerUp!(view(400, 121));
    const o = committed(c);
    expect(o.points[2].x).toBeCloseTo(207, 9);
    expect(o.points.slice(0, 2)).toEqual(poly.points.slice(0, 2));
    expect(c.onCommit).toHaveBeenCalledTimes(1);
  });

  it("Alt-drag on a vertex moves it (F18), snapped with the grid as any vertex drag; Alt-click toggles corner / smooth in page mm", () => {
    const { c, b } = edit({ snapping: true });
    expect(b.onPointerDown!(at(40, 110, { alt: true }))).toBe(true);
    b.onPointerDrag!(view(41.4, 120.6), { shift: false, alt: true });
    b.onPointerUp!(view(41.4, 120.6));
    expect(committed(c).points[3]).toEqual({ x: 41, y: 121 });
    const r = edit();
    r.b.onPointerDown!(at(90, 60, { alt: true }));
    r.b.onPointerUp!(view(90, 60));
    expect(committed(r.c).points[1]).toEqual({ x: 90, y: 60 });
    // A corner becomes smooth: (next − prev) / 6 in page mm, the ring wrapped at vertex 3.
    const s = edit();
    s.b.onPointerDown!(at(40, 110, { alt: true }));
    s.b.onPointerUp!(view(40, 110));
    const v = committed(s.c).points[3];
    expect(v.hOut!.x).toBeCloseTo(-50 / 6, 9);
    expect(v.hOut!.y).toBeCloseTo(-50 / 6, 9);
    expect(v.hIn!.y).toBeCloseTo(50 / 6, 9);
  });

  it("a grip drag moves its handle, the mirrored pair kept; Alt held breaks it", () => {
    const { c, b } = edit();
    expect(b.onPointerDown!(at(95, 60))).toBe(true);
    b.onPointerDrag!(view(95, 64), { shift: false, alt: false });
    b.onPointerUp!(view(95, 64));
    const v = committed(c).points[1];
    expect(v.hOut!.y).toBeCloseTo(4, 9);
    expect(v.hIn!.y).toBeCloseTo(-4, 9);
    const r = edit();
    r.b.onPointerDown!(at(95, 60));
    r.b.onPointerDrag!(view(95, 64), { shift: false, alt: true });
    r.b.onPointerUp!(view(95, 64));
    expect(committed(r.c).points[1].hIn).toEqual({ x: -5, y: 0 });
  });

  it("a click on a vertex focuses it, without a write", () => {
    const { c, b, onVertexFocus } = edit();
    b.onPointerDown!(at(40, 110));
    b.onPointerUp!(view(40, 110));
    expect(onVertexFocus).toHaveBeenCalledWith(3);
    expect(c.onCommit).not.toHaveBeenCalled();
  });

  it("a double-click on an edge inserts a smooth vertex there (Alt: a corner) and focuses it; off the edge nothing", () => {
    const { c, b, onVertexFocus } = edit();
    b.onDoubleClick!(at(65, 110.2));
    expect(onVertexFocus).toHaveBeenCalledWith(3);
    const o = committed(c);
    expect(o.points).toHaveLength(5);
    expect(o.points[3].x).toBeCloseTo(65, 6);
    expect(o.points[3].y).toBeCloseTo(110, 6);
    expect(o.points[3].hOut!.x).toBeCloseTo(-50 / 6, 6);
    expect(o.points[3].hOut!.y).toBeCloseTo(0, 6);
    const a = edit();
    a.b.onDoubleClick!(at(65, 110.2, { alt: true }));
    expect(committed(a.c).points[3].hOut).toBeUndefined();
    const r = edit();
    r.b.onDoubleClick!(at(65, 85));
    expect(r.c.onCommit).not.toHaveBeenCalled();
  });

  it("the edge drags the whole path; a press inside the selected closed path pans", () => {
    const { c, b } = edit({ editable: [poly] });
    expect(b.onPointerDown!(at(65, 60))).toBe(true);
    b.onPointerDrag!(view(70, 65));
    b.onPointerUp!(view(70, 65));
    expect(committed(c).points[0]).toEqual({ x: 45, y: 65 });
    expect(committed(c).points[1].hOut).toEqual({ x: 5, y: 0 });
    expect(edit({ editable: [poly] }).b.onPointerDown!(at(65, 85))).toBe(false);
  });

});

describe("an image corner drag and the lock (J8, docs/course-layout.md §3)", () => {
  const img: CourseMapObject = { id: "img", kind: "image", anchor: "page", graphicId: 9, x: 50, y: 50, width: 40, height: 20 };
  const dragCorner = (lock: boolean | undefined, shift: boolean) => {
    const c = ctx({ editable: [img], selection: { kind: "object", id: "img" }, aspectLock: lock });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(90, 70, { shift }))).toBe(true);
    b.onPointerDrag!(view(100, 90));
    b.onPointerUp!(view(100, 90));
    const o = c.onCommit.mock.calls[0][0].objects[0] as Extract<CourseMapObject, { kind: "image" }>;
    return o.width / o.height;
  };
  it("locked keeps the ratio and Shift frees it; unlocked is free and Shift keeps it", () => {
    expect(dragCorner(true, false)).toBeCloseTo(2, 6);
    expect(dragCorner(true, true)).not.toBeCloseTo(2, 2);
    expect(dragCorner(false, false)).not.toBeCloseTo(2, 2);
    expect(dragCorner(false, true)).toBeCloseTo(2, 6);
  });
});

describe("transform handles (J9, docs/course-layout.md §3 \"Transform handles\")", () => {
  const img: CourseMapObject = { id: "img", kind: "image", anchor: "page", graphicId: 9, x: 50, y: 50, width: 40, height: 20 };
  const sel = (o: CourseMapObject, over: Partial<LayoutBindingContext> = {}) => ctx({ editable: [o], selection: { kind: "object", id: o.id }, ...over });
  const committed = (c: ReturnType<typeof ctx>) => c.onCommit.mock.calls[0][0].objects[0] as Extract<CourseMapObject, { kind: "image" | "rectangle" }>;
  // The knob: 24 px above the top edge's middle at 0.1 mm/px (pagePerView 1) → 2.4 mm above (70, 50).
  const knob = { x: 70, y: 50 - 2.4 };

  it("draws the turned box, its corners and the knob; a path gets no knob", () => {
    const ids = layoutBinding(sel({ ...img, rotationDeg: 30 })).shapes!.flatMap((s) => ("testId" in s && s.testId ? [s.testId] : []));
    expect(ids.filter((i) => i === "editor-layout-handle")).toHaveLength(4);
    expect(ids).toContain("editor-layout-rotate");
    const path: CourseMapObject = { id: "p", kind: "path", anchor: "page", closed: true, points: [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 20, y: 30 }], fillMode: "none" };
    const pathIds = layoutBinding(sel(path)).shapes!.flatMap((s) => ("testId" in s && s.testId ? [s.testId] : []));
    expect(pathIds).not.toContain("editor-layout-rotate");
  });

  it("a knob drag turns about the centre by the pointer's angle, Shift in 15° steps; a cancel writes nothing", () => {
    const c = sel(img);
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(knob.x, knob.y))).toBe(true);
    // From straight above the centre (70, 60) to straight right of it: a quarter turn clockwise.
    b.onPointerDrag!(view(90, 60));
    b.onPointerUp!(view(90, 60));
    expect(committed(c).rotationDeg).toBeCloseTo(90, 6);
    const s = sel(img);
    const bs = layoutBinding(s);
    bs.onPointerDown!(at(knob.x, knob.y));
    bs.onPointerDrag!(view(80, 50), { shift: true, alt: false });
    bs.onPointerUp!(view(80, 50));
    expect((committed(s).rotationDeg ?? 0) % 15).toBe(0);
    const n = sel(img);
    const bn = layoutBinding(n);
    bn.onPointerDown!(at(knob.x, knob.y));
    bn.onPointerDrag!(view(90, 60));
    bn.onPointerUp!(null);
    expect(n.onCommit).not.toHaveBeenCalled();
    expect(n.onPreview).toHaveBeenLastCalledWith(null);
  });

  it("a text turns about its anchor", () => {
    const text: CourseMapObject = { id: "t", kind: "text", anchor: "page", x: 100, y: 100, text: "Header", fontSizeMm: 5, color: "#000000" };
    const c = sel(text);
    const b = layoutBinding(c);
    const k = (b.shapes!.find((s) => "testId" in s && s.testId === "editor-layout-rotate") as { from: { x: number; y: number } }).from;
    const kPage = { x: toPageOf(k).x, y: toPageOf(k).y - 2.4 };
    expect(b.onPointerDown!(at(kPage.x, kPage.y))).toBe(true);
    // The anchor is the pivot: a pointer straight right of the anchor from straight above it is +90.
    b.onPointerDrag!(view(100 + 20, 100));
    b.onPointerUp!(view(120, 100));
    const o = c.onCommit.mock.calls[0][0].objects[0] as Extract<CourseMapObject, { kind: "text" }>;
    expect([o.x, o.y]).toEqual([100, 100]);
    // The angle about the anchor, not about the box's centre.
    expect(o.rotationDeg).toBeCloseTo(rotationAt(0, upOf({ x: 100, y: 100 }), upOf(kPage), upOf({ x: 120, y: 100 }), false), 6);
  });

  it("a corner of a turned image keeps its opposite drawn corner; Shift pressed mid-drag frees the lock", () => {
    const turned = { ...img, rotationDeg: 30 } as CourseMapObject;
    const c = sel(turned, { aspectLock: true });
    const b = layoutBinding(c);
    const handles = b.shapes!.filter((s) => "testId" in s && s.testId === "editor-layout-handle") as unknown as { x: number; y: number; data: { handle: string } }[];
    const se = handles.find((h) => h.data.handle === "se")!, nw = handles.find((h) => h.data.handle === "nw")!;
    const sePage = toPageOf(se), nwPage = toPageOf(nw);
    expect(b.onPointerDown!(at(sePage.x, sePage.y))).toBe(true);
    b.onPointerDrag!(view(sePage.x + 2, sePage.y + 12), { shift: true, alt: false });
    b.onPointerUp!(view(sePage.x + 2, sePage.y + 12));
    const o = committed(c);
    const after = layoutBinding(sel(o)).shapes!.filter((s) => "testId" in s && s.testId === "editor-layout-handle") as unknown as { x: number; y: number; data: { handle: string } }[];
    const nwAfter = toPageOf(after.find((h) => h.data.handle === "nw")!);
    expect(nwAfter.x).toBeCloseTo(nwPage.x, 6);
    expect(nwAfter.y).toBeCloseTo(nwPage.y, 6);
    expect(o.width / o.height).not.toBeCloseTo(2, 2);
  });

  it("an unturned locked corner stays on the printable area, the ratio kept (J9 review (1))", () => {
    const low = { ...img, y: 274 } as CourseMapObject;
    const c = sel(low, { aspectLock: true });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(90, 294))).toBe(true);
    b.onPointerDrag!(view(150, 294));
    b.onPointerUp!(view(150, 294));
    const o = committed(c);
    expect(o.y + o.height).toBeLessThanOrEqual(294 + 1e-9);
    expect([o.x, o.y]).toEqual([50, 274]);
    expect(o.width / o.height).toBeCloseTo(2, 6);
  });

  it("a move keeps a turned box on the page as drawn, without a jump (J9 review (3))", () => {
    // 100 × 10 at 90°: drawn x 5..15, y 55..155 (on the page by its turned extent).
    const tall: CourseMapObject = { id: "tall", kind: "rectangle", anchor: "page", x: -40, y: 100, width: 100, height: 10, fillMode: "none", rotationDeg: 90 };
    const c = sel(tall);
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(10, 100))).toBe(true);
    b.onPointerDrag!(view(10, 101));
    b.onPointerUp!(view(10, 101));
    expect(committed(c)).toMatchObject({ x: -40, y: 101 });
    const up = sel(tall);
    const bu = layoutBinding(up);
    bu.onPointerDown!(at(10, 100));
    bu.onPointerDrag!(view(10, 20));
    bu.onPointerUp!(view(10, 20));
    // Its drawn top (centre y − 50) stops at the top margin.
    expect(committed(up).y + 5 - 50).toBeCloseTo(3, 6);
  });

  it("a turned text's corner drag is taken into its frame: down the page widens a 90° text", () => {
    const text: CourseMapObject = { id: "t", kind: "text", anchor: "page", x: 100, y: 100, text: "Header", fontSizeMm: 5, color: "#000000", rotationDeg: 90 };
    const c = sel(text);
    const b = layoutBinding(c);
    const handles = b.shapes!.filter((s) => "testId" in s && s.testId === "editor-layout-handle") as unknown as { x: number; y: number; data: { handle: string } }[];
    const ne = toPageOf(handles.find((h) => h.data.handle === "ne")!);
    expect(b.onPointerDown!(at(ne.x, ne.y))).toBe(true);
    b.onPointerDrag!(view(ne.x, ne.y + 5));
    b.onPointerUp!(view(ne.x, ne.y + 5));
    const o = c.onCommit.mock.calls[0][0].objects[0] as Extract<CourseMapObject, { kind: "text" }>;
    expect(o.maxWidthMm! - 5 * 6 * 0.55).toBeCloseTo(5, 6);
  });

  it("a rectangle keeps its ratio only with Shift", () => {
    const c = sel(box);
    const b = layoutBinding(c);
    b.onPointerDown!(at(80, 70, { shift: true }));
    b.onPointerDrag!(view(110, 75));
    b.onPointerUp!(view(110, 75));
    expect(committed(c).width / committed(c).height).toBeCloseTo(1.5, 6);
  });

  it("crop mode: a double-click on the selected image enters it; only its edges take a press; an edge drag is one write of box and crop", () => {
    const onCropMode = vi.fn();
    const enter = layoutBinding(sel(img, { onCropMode }));
    enter.onDoubleClick!(at(60, 60));
    expect(onCropMode).toHaveBeenCalledWith("img");
    const c = sel(img, { cropMode: "img", onCropMode });
    const b = layoutBinding(c);
    const ids = b.shapes!.flatMap((s) => ("testId" in s && s.testId ? [s.testId] : []));
    expect(ids.filter((i) => i === "editor-layout-crop-edge")).toHaveLength(4);
    expect(ids).not.toContain("editor-layout-rotate");
    expect(ids).not.toContain("editor-layout-handle");
    // The right edge's middle (90, 60) dragged to 80: three quarters kept.
    expect(b.onPointerDown!(at(90, 60))).toBe(true);
    b.onPointerDrag!(view(80, 60));
    b.onPointerUp!(view(80, 60));
    expect(c.onCommit).toHaveBeenCalledTimes(1);
    const o = committed(c) as Extract<CourseMapObject, { kind: "image" }>;
    expect(o.crop).toEqual({ x: 0, y: 0, width: 0.75, height: 1 });
    expect([o.x, o.width]).toEqual([50, 30]);
  });
});

function toPageOf(p: { x: number; y: number }) {
  // The test geometry's page ↔ view is a translation (1 page mm = 1 paper mm, y flipped about the page centre).
  const o = toView({ x: 0, y: 0 }, g), one = toView({ x: 1, y: 1 }, g);
  return { x: (p.x - o.x) / (one.x - o.x), y: (p.y - o.y) / (one.y - o.y) };
}

describe("shared page objects on the page (K6a, docs/course-layout.md §3 \"In Layout mode\")", () => {
  // Under the map's own box, partly: (40..70, 40..60) against the box at (50..80, 50..70).
  const stamp: CourseMapObject = { id: "stamp", kind: "rectangle", anchor: "page", x: 40, y: 40, width: 30, height: 20, fillMode: "none" };
  const shared = [{ id: 7, object: stamp }];

  it("a press on a shared object selects it by its row and moves it: the change names the row, not the map's objects", () => {
    const c = ctx({ shared });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(40, 50))).toBe(true);
    expect(c.onSelect).toHaveBeenCalledWith({ kind: "shared", id: 7 });
    b.onPointerDrag!(view(45, 53));
    const moved = (change: { shared: { id: number; object: { x: number; y: number } } }) => {
      expect(Object.keys(change)).toEqual(["shared"]);
      expect(change.shared.id).toBe(7);
      expect(change.shared.object).toMatchObject({ id: "stamp", width: 30, height: 20 });
      expect(change.shared.object.x).toBeCloseTo(45, 6);
      expect(change.shared.object.y).toBeCloseTo(43, 6);
    };
    moved(c.onPreview.mock.calls[0][0]);
    b.onPointerUp!(view(45, 53));
    expect(c.onCommit).toHaveBeenCalledTimes(1);
    moved(c.onCommit.mock.calls[0][0]);
  });

  it("the map's own object is above: where they overlap the press takes the own one", () => {
    const c = ctx({ shared });
    expect(layoutBinding(c).onPointerDown!(at(50, 55))).toBe(true);
    expect(c.onSelect).toHaveBeenCalledWith({ kind: "object", id: "box" });
  });

  it("one id on both lists: each is selected and moved on its own", () => {
    const twin = [{ id: 7, object: { ...stamp, id: "box" } as CourseMapObject }];
    const own = ctx({ shared: twin, selection: { kind: "object", id: "box" } });
    const b = layoutBinding(own);
    b.onPointerDown!(at(80, 60));
    b.onPointerDrag!(view(81, 60));
    expect(own.onPreview.mock.calls[0][0]).toHaveProperty("objects");
    expect(own.onPreview.mock.calls[0][0]).not.toHaveProperty("shared");
    const row = ctx({ shared: twin, selection: { kind: "shared", id: 7 } });
    const b2 = layoutBinding(row);
    // The selection's handles are the shared object's: its top-left corner.
    expect(b2.onPointerDown!(at(40, 40))).toBe(true);
    b2.onPointerDrag!(view(38, 38));
    const change = row.onPreview.mock.calls[0][0];
    expect(change).not.toHaveProperty("objects");
    expect(change.shared.id).toBe(7);
    expect(change.shared.object.id).toBe("box");
    for (const [k, v] of Object.entries({ x: 38, y: 38, width: 32, height: 22 })) expect(change.shared.object[k], k).toBeCloseTo(v, 6);
  });

  it("the selected shared object takes the knob, a crop edge and a path's vertices as an own one does", () => {
    const turned = ctx({ shared, selection: { kind: "shared", id: 7 } });
    const shapes = layoutBinding(turned).shapes!;
    expect(shapes.some((s) => "testId" in s && s.testId === "editor-layout-rotate")).toBe(true);
    const path: CourseMapObject = { id: "p", kind: "path", anchor: "page", closed: true, fillMode: "none", points: [{ x: 20, y: 100 }, { x: 40, y: 100 }, { x: 30, y: 120 }] };
    const c = ctx({ shared: [{ id: 8, object: path }], selection: { kind: "shared", id: 8 } });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(at(20, 100))).toBe(true);
    b.onPointerDrag!(view(22, 103));
    b.onPointerUp!(view(22, 103));
    const committed = c.onCommit.mock.calls[0][0];
    expect(committed.shared.id).toBe(8);
    expect(committed.shared.object.points[0].x).toBeCloseTo(22, 6);
    expect(committed.shared.object.points[0].y).toBeCloseTo(103, 6);
    const pic: CourseMapObject = { id: "pic", kind: "image", anchor: "page", graphicId: 9, x: 100, y: 100, width: 40, height: 20 };
    const crop = ctx({ shared: [{ id: 9, object: pic }], selection: { kind: "shared", id: 9 }, cropMode: "pic" });
    const b3 = layoutBinding(crop);
    // The right edge's middle.
    expect(b3.onPointerDown!(at(140, 110))).toBe(true);
    b3.onPointerDrag!(view(130, 110));
    expect(crop.onPreview.mock.calls[0][0].shared.id).toBe(9);
  });
});

describe("moved numbers (K12, docs/course-layout.md §8 \"Moved numbers\")", () => {
  // Control 31 at paper (10, 20), its number's centre at (14, 23) as the canvas draws it, in a box of 5 × 4 mm.
  const numbers = (id: string) => (id === "31" ? { site: { x: 10, y: 20 }, label: { x: 14, y: 23 }, size: { w: 5, h: 4 } } : null);
  const on31: Partial<ToolPointer> = { target: { kind: "number", id: "31" } };
  const press = (x: number, y: number, over: Partial<ToolPointer> = on31): ToolPointer => ({ pt: { x, y }, target: null, shift: false, mmPerPx: 0.1, ...over });

  it("a press on a number selects it and arms the drag; the number goes with the pointer from where it was grabbed, one commit", () => {
    const c = ctx({ numbers });
    const b = layoutBinding(c);
    // Grabbed a little off its centre.
    expect(b.onPointerDown!(press(14.5, 22.5))).toBe(true);
    expect(c.onSelect).toHaveBeenCalledWith({ kind: "number", id: "31" });
    b.onPointerDrag!({ x: 19.5, y: 19.5 });
    expect(c.onPreview).toHaveBeenLastCalledWith({ labelOffset: { id: "31", offset: { dx: 9, dy: 0 } } });
    b.onPointerUp!({ x: 20.5, y: 18.5 });
    expect(c.onPreview).toHaveBeenLastCalledWith(null);
    expect(c.onCommit).toHaveBeenCalledTimes(1);
    expect(c.onCommit).toHaveBeenCalledWith({ labelOffset: { id: "31", offset: { dx: 10, dy: -1 } } });
  });

  it("a click on a number selects it and writes nothing; with the grid on a drag is still free (no 1 mm steps)", () => {
    const c = ctx({ numbers, snapping: true });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(press(14, 23))).toBe(true);
    b.onPointerUp!({ x: 14, y: 23 });
    expect(c.onCommit).not.toHaveBeenCalled();
    expect(b.onPointerDown!(press(14, 23))).toBe(true);
    b.onPointerDrag!({ x: 14.33, y: 23.41 });
    b.onPointerUp!({ x: 14.33, y: 23.41 });
    expect(c.onCommit).toHaveBeenCalledWith({ labelOffset: { id: "31", offset: { dx: 4.33, dy: 3.41 } } });
  });

  it("Escape during the drag (the viewer ends it with no point): the preview is dropped and nothing is written", () => {
    const c = ctx({ numbers });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(press(14, 23))).toBe(true);
    b.onPointerDrag!({ x: 20, y: 30 });
    expect(c.onPreview).toHaveBeenLastCalledWith({ labelOffset: { id: "31", offset: { dx: 10, dy: 10 } } });
    b.onPointerUp!(null);
    expect(c.onPreview).toHaveBeenLastCalledWith(null);
    expect(c.onCommit).not.toHaveBeenCalled();
    // The next release is no late commit of the cancelled drag.
    b.onPointerUp!({ x: 20, y: 30 });
    expect(c.onCommit).not.toHaveBeenCalled();
  });

  it("the number's centre stays inside the map frame", () => {
    const c = ctx({ numbers });
    const b = layoutBinding(c);
    b.onPointerDown!(press(14, 23));
    // Far out to the right and up: the frame's right edge is paper x 95, its top paper y 138.5.
    b.onPointerDrag!({ x: 500, y: 900 });
    b.onPointerUp!({ x: 500, y: 900 });
    expect(c.onCommit).toHaveBeenCalledWith({ labelOffset: { id: "31", offset: { dx: 85, dy: 118.5 } } });
  });

  it("what lies over it wins: the map's own object, a shared one and the block take the press before the number", () => {
    const over = (o: Partial<LayoutBindingContext>, x: number, y: number) => {
      const c = ctx({ numbers, ...o });
      expect(layoutBinding(c).onPointerDown!({ ...at(x, y), ...on31 })).toBe(true);
      return c.onSelect.mock.calls[0][0];
    };
    expect(over({}, 60, 60)).toEqual({ kind: "object", id: "box" });
    expect(over({ editable: [], shared: [{ id: 4, object: box }] }, 60, 60)).toEqual({ kind: "shared", id: 4 });
    expect(over({ editable: [] }, 150, 20)).toEqual({ kind: "description" });
    // And the number is taken before the frame aligns the map.
    expect(over({ editable: [], selection: { kind: "frame" } }, 100, 150)).toEqual({ kind: "number", id: "31" });
  });

  it("no numbers to move: a course's map (no lookup), a number the lookup does not know, a read-only page, an armed placement", () => {
    const off = ctx({});
    expect(layoutBinding(off).onPointerDown!(press(14, 23))).toBe(false);
    expect(off.onSelect).not.toHaveBeenCalled();
    const unknown = ctx({ numbers });
    expect(layoutBinding(unknown).onPointerDown!(press(14, 23, { target: { kind: "number", id: "99" } }))).toBe(false);
    // A circle is not a number: the control itself is never moved here.
    expect(layoutBinding(unknown).onPointerDown!(press(10, 20, { target: { kind: "site", id: "31" } }))).toBe(false);
    expect(layoutBinding(ctx({ numbers, readOnly: true })).onPointerDown).toBeUndefined();
    expect(layoutBinding(ctx({ numbers, tool: { kind: "place", what: "text" } })).onPointerDown!(press(14, 23))).toBe(false);
  });

  it("the selected number is outlined on the UI layer, around it and never over its digits; a number that is no longer drawn is not", () => {
    const handle = (c: LayoutBindingContext) => layoutBinding(c).shapes!.filter((s) => s.testId === "editor-layout-number");
    expect(handle(ctx({ numbers, selection: { kind: "number", id: "31" } }))).toEqual([{
      kind: "line", closed: true, dashed: true, color: "#2563eb", widthPx: 1.5, testId: "editor-layout-number", data: { id: "31" },
      points: [{ x: 11.5, y: 21 }, { x: 16.5, y: 21 }, { x: 16.5, y: 25 }, { x: 11.5, y: 25 }],
    }]);
    expect(handle(ctx({ numbers, selection: { kind: "number", id: "99" } }))).toEqual([]);
    expect(handle(ctx({ numbers }))).toEqual([]);
    expect(handle(ctx({ selection: { kind: "number", id: "31" } }))).toEqual([]);
  });
});

describe("the distribute view (K19b, docs/course-layout.md §8 \"Distributing controls\")", () => {
  // 31 and 32 in setter map 1 (blue), 41 in map 2, 50 in none; paper mm as the canvas drew them.
  const sites: DistributeSite[] = [
    { id: "31", x: 10, y: 20, rMm: 4, badge: { x: 16, y: 23 }, setter: { index: 1, colour: "#2563eb" } },
    { id: "32", x: 30, y: 20, rMm: 4, badge: { x: 36, y: 23 }, setter: { index: 1, colour: "#2563eb" } },
    { id: "41", x: 50, y: 20, rMm: 4, badge: { x: 56, y: 23 }, setter: { index: 2, colour: "#ea580c" } },
    { id: "50", x: 70, y: 20, rMm: 4, badge: { x: 74, y: 20 }, setter: null },
  ];
  const click = (id: string | null, kind: "site" | "number" = "site", shift = false): ToolPointer =>
    ({ pt: { x: 0, y: 0 }, target: id === null ? null : { kind, id }, shift, mmPerPx: 0.1 });
  const shapesOf = (b: ReturnType<typeof layoutBinding>, testId: string) => (b.shapes ?? []).filter((s) => "testId" in s && s.testId === testId);
  /** A ring or a number disc as the assertions read it. */
  const as_ = (s: unknown) => s as { data: { id: string; setter: string }; color: string; dashed?: boolean; text: string; x: number; y: number; rMm: number };

  it("off: no ring is drawn, and a click on a control selects the frame or nothing as before", () => {
    const c = ctx();
    const b = layoutBinding(c);
    expect(shapesOf(b, "editor-layout-setter-ring")).toEqual([]);
    b.onClick!({ ...at(105, 148.5), target: { kind: "site", id: "31" } });
    expect(c.onSelect).toHaveBeenCalledWith({ kind: "frame" });
  });

  it("draws a ring and a number disc per control in its setter map's colour; a control in none a dashed grey ring and a dash", () => {
    const b = layoutBinding(ctx({ distribute: { sites, select: true } }));
    expect(distributeShapes(sites, [])).toEqual(b.shapes!.filter((s) => "testId" in s && /setter-(ring|number)|control-selected/.test(s.testId ?? "")));
    const rings = shapesOf(b, "editor-layout-setter-ring");
    expect(rings.map((s) => [as_(s).data, as_(s).color, !!as_(s).dashed])).toEqual([
      [{ id: "31", setter: "1" }, "#2563eb", false], [{ id: "32", setter: "1" }, "#2563eb", false],
      [{ id: "41", setter: "2" }, "#ea580c", false], [{ id: "50", setter: "" }, UNASSIGNED_COLOUR, true],
    ]);
    expect(rings[0]).toMatchObject({ kind: "circle", x: 10, y: 20, rMm: 4, widthPx: 3 });
    expect(shapesOf(b, "editor-layout-setter-number").map((s) => [as_(s).text, as_(s).x, as_(s).y, as_(s).color])).toEqual([
      ["1", 16, 23, "#2563eb"], ["1", 36, 23, "#2563eb"], ["2", 56, 23, "#ea580c"], ["–", 74, 20, UNASSIGNED_COLOUR],
    ]);
    expect(shapesOf(b, "editor-layout-control-selected")).toEqual([]);
  });

  it("the picked controls wear a black ring outside their own", () => {
    const b = layoutBinding(ctx({ distribute: { sites, select: true }, selection: { kind: "controls", ids: ["41", "31"] } }));
    expect(shapesOf(b, "editor-layout-control-selected").map((s) => [as_(s).data.id, as_(s).rMm > 4, as_(s).color])).toEqual([
      ["31", true, SELECTED_CONTROL_COLOUR], ["41", true, SELECTED_CONTROL_COLOUR],
    ]);
  });

  it("a click picks the control alone, by its circle or its number; Shift adds one and takes one out; a click on nothing drops them and does not select the frame", () => {
    const c = ctx({ distribute: { sites, select: true } });
    layoutBinding(c).onClick!(click("31"));
    expect(c.onSelect).toHaveBeenLastCalledWith({ kind: "controls", ids: ["31"] });
    layoutBinding({ ...c, selection: { kind: "controls", ids: ["31"] } }).onClick!(click("41", "number", true));
    expect(c.onSelect).toHaveBeenLastCalledWith({ kind: "controls", ids: ["31", "41"] });
    layoutBinding({ ...c, selection: { kind: "controls", ids: ["31", "41"] } }).onClick!(click("31", "site", true));
    expect(c.onSelect).toHaveBeenLastCalledWith({ kind: "controls", ids: ["41"] });
    layoutBinding({ ...c, selection: { kind: "controls", ids: ["31", "41"] } }).onClick!(click("32"));
    expect(c.onSelect).toHaveBeenLastCalledWith({ kind: "controls", ids: ["32"] });
    // On nothing, inside the frame: no frame selection in this view.
    layoutBinding({ ...c, selection: { kind: "controls", ids: ["31"] } }).onClick!({ ...at(105, 148.5) });
    expect(c.onSelect).toHaveBeenLastCalledWith(null);
    // A Shift-click on nothing keeps the picked controls (a miss does not lose a long pick).
    layoutBinding({ ...c, selection: { kind: "controls", ids: ["31", "41"] } }).onClick!({ ...at(105, 148.5), shift: true });
    expect(c.onSelect).toHaveBeenLastCalledWith({ kind: "controls", ids: ["31", "41"] });
    // A site the view does not ring (not drawn as one of the event's controls) picks nothing.
    layoutBinding(c).onClick!(click("999"));
    expect(c.onSelect).toHaveBeenLastCalledWith(null);
  });

  it("a press on a control takes no gesture (a drag from it pans); a reader's click picks nothing", () => {
    const c = ctx({ distribute: { sites, select: true } });
    expect(layoutBinding(c).onPointerDown!(click("31"))).toBe(false);
    expect(layoutBinding(c).onPointerDown!(click("31", "number"))).toBe(false);
    expect(c.gesture.current).toBeNull();
    const reader = ctx({ distribute: { sites, select: false } });
    layoutBinding(reader).onClick!(click("31"));
    expect(reader.onSelect).toHaveBeenLastCalledWith(null);
    expect(shapesOf(layoutBinding(reader), "editor-layout-setter-ring")).toHaveLength(4);
  });

  it("no number is pressed while the view is on, even when the binding can move numbers: the press is left for the click, which picks the control", () => {
    const numbers = () => ({ site: { x: 10, y: 20 }, label: { x: 14, y: 23 }, size: { w: 6, h: 4 } });
    // The lookup alone: a press on a number takes the drag (K12b).
    const moving = ctx({ numbers });
    expect(layoutBinding(moving).onPointerDown!(click("31", "number"))).toBe(true);
    expect(moving.gesture.current).toMatchObject({ kind: "number", id: "31" });
    // With the view on the same press is not taken, and nothing is selected by it.
    const c = ctx({ numbers, distribute: { sites, select: true } });
    expect(layoutBinding(c).onPointerDown!(click("31", "number"))).toBe(false);
    expect(c.gesture.current).toBeNull();
    expect(c.onSelect).not.toHaveBeenCalled();
    layoutBinding(c).onClick!(click("31", "number"));
    expect(c.onSelect).toHaveBeenLastCalledWith({ kind: "controls", ids: ["31"] });
  });

  // ─── K19c: the lasso, one setter map emphasised ───
  /** A Shift-press or a plain one at a paper point, on nothing unless a target is given. */
  const press = (x: number, y: number, shift = true, target: ToolPointer["target"] = null): ToolPointer => ({ pt: { x, y }, target, shift, mmPerPx: 0.1 });

  it("K19c: no align drag in the view, even with the frame selected (a press inside the frame is not taken)", () => {
    const plain = ctx({ selection: { kind: "frame" } });
    expect(layoutBinding(plain).onPointerDown!(at(105, 148.5))).toBe(true);
    expect(plain.gesture.current).toMatchObject({ kind: "align" });
    const c = ctx({ distribute: { sites, select: true }, selection: { kind: "frame" } });
    expect(layoutBinding(c).onPointerDown!(at(105, 148.5))).toBe(false);
    expect(c.gesture.current).toBeNull();
  });

  it("K19c lasso: a Shift-press on nothing is taken, the drag reports its outline, and the release adds the controls inside it to the picked ones; nothing is committed", () => {
    const onLasso = vi.fn();
    const c = ctx({ distribute: { sites, select: true, onLasso }, selection: { kind: "controls", ids: ["41"] } });
    const b = layoutBinding(c);
    expect(b.onPointerDown!(press(5, 15))).toBe(true);
    expect(c.gesture.current).toMatchObject({ kind: "lasso" });
    expect(onLasso).toHaveBeenLastCalledWith([{ x: 5, y: 15 }]);
    // Round 31 (10, 20) and 32 (30, 20); 41 (50, 20) and 50 (70, 20) stay outside.
    for (const q of [{ x: 35, y: 15 }, { x: 35, y: 25 }, { x: 5, y: 25 }]) b.onPointerDrag!(q);
    expect(onLasso).toHaveBeenLastCalledWith([{ x: 5, y: 15 }, { x: 35, y: 15 }, { x: 35, y: 25 }, { x: 5, y: 25 }]);
    b.onPointerUp!({ x: 5, y: 25 });
    expect(onLasso).toHaveBeenLastCalledWith(null);
    expect(c.onSelect).toHaveBeenCalledTimes(1);
    expect(c.onSelect).toHaveBeenLastCalledWith({ kind: "controls", ids: ["41", "31", "32"] });
    expect(c.onCommit).not.toHaveBeenCalled();
    expect(c.gesture.current).toBeNull();
  });

  it("K19c lasso: not from a ringed control or its number (a Shift-click there), not without Shift, not for a reader, not with a tool armed; a page object under the press takes it", () => {
    const onLasso = vi.fn();
    const d = { sites, select: true, onLasso };
    for (const p of [press(10, 20, true, { kind: "site", id: "31" }), press(16, 23, true, { kind: "number", id: "31" }), press(5, 15, false)]) {
      const c = ctx({ distribute: d });
      expect(layoutBinding(c).onPointerDown!(p)).toBe(false);
      expect(c.gesture.current).toBeNull();
    }
    const reader = ctx({ distribute: { ...d, select: false } });
    expect(layoutBinding(reader).onPointerDown!(press(5, 15))).toBe(false);
    const armed = ctx({ distribute: d, tool: { kind: "place", what: "text" } });
    expect(layoutBinding(armed).onPointerDown!(press(5, 15)) ?? false).toBe(false);
    // The rectangle on the page (50..80, 50..70 page mm) is pressed as always.
    const over = ctx({ distribute: d });
    expect(layoutBinding(over).onPointerDown!(at(60, 60, { shift: true }))).toBe(true);
    expect(over.gesture.current).toMatchObject({ kind: "move", id: "box" });
    // A site the view does not ring is nothing: the lasso starts there.
    const other = ctx({ distribute: d });
    expect(layoutBinding(other).onPointerDown!(press(5, 15, true, { kind: "site", id: "999" }))).toBe(true);
    expect(onLasso).toHaveBeenCalledTimes(1);
  });

  it("K19c lasso: fewer than three points, nothing inside, or a cancelled drag (Escape, the pointer leaving) picks nothing and keeps what was picked", () => {
    const run = (points: Array<{ x: number; y: number }>, end: { x: number; y: number } | null) => {
      const onLasso = vi.fn();
      const c = ctx({ distribute: { sites, select: true, onLasso }, selection: { kind: "controls", ids: ["41"] } });
      const b = layoutBinding(c);
      b.onPointerDown!(press(points[0].x, points[0].y));
      for (const q of points.slice(1)) b.onPointerDrag!(q);
      b.onPointerUp!(end);
      expect(onLasso).toHaveBeenLastCalledWith(null);
      expect(c.gesture.current).toBeNull();
      return c.onSelect;
    };
    // A Shift-click on nothing (one point) and a two-point drag.
    expect(run([{ x: 5, y: 15 }], { x: 5, y: 15 })).not.toHaveBeenCalled();
    expect(run([{ x: 5, y: 15 }, { x: 35, y: 25 }], { x: 35, y: 25 })).not.toHaveBeenCalled();
    // An outline round no control.
    expect(run([{ x: 5, y: 40 }, { x: 35, y: 40 }, { x: 35, y: 50 }, { x: 5, y: 50 }], { x: 5, y: 50 })).not.toHaveBeenCalled();
    // Round 31 and 32, cancelled.
    expect(run([{ x: 5, y: 15 }, { x: 35, y: 15 }, { x: 35, y: 25 }, { x: 5, y: 25 }], null)).not.toHaveBeenCalled();
  });

  it("K19c lasso: the outline in flight is a closed dashed line in the selection's colour", () => {
    const lasso = [{ x: 5, y: 15 }, { x: 35, y: 15 }, { x: 35, y: 25 }];
    const b = layoutBinding(ctx({ distribute: { sites, select: true, lasso } }));
    expect(shapesOf(b, "editor-layout-lasso")).toEqual([expect.objectContaining({ kind: "line", points: lasso, closed: true, dashed: true, color: SELECTED_CONTROL_COLOUR })]);
    expect(shapesOf(layoutBinding(ctx({ distribute: { sites, select: true } })), "editor-layout-lasso")).toEqual([]);
    // One point is no outline yet.
    expect(shapesOf(layoutBinding(ctx({ distribute: { sites, select: true, lasso: [lasso[0]] } })), "editor-layout-lasso")).toEqual([]);
  });

  it("K19c emphasis: the emphasised map's rings are filled and marked on, every other ring is an outline and marked off; discs and the picked ring are unchanged, and without emphasis no mark is set", () => {
    const some: DistributeSite[] = sites.map((s) => ({ ...s, emphasis: s.setter?.index === 2 ? "on" : "off" }));
    const b = layoutBinding(ctx({ distribute: { sites: some, select: true }, selection: { kind: "controls", ids: ["31"] } }));
    const rings = shapesOf(b, "editor-layout-setter-ring").map((s) => s as unknown as { data: Record<string, string>; fill?: string; widthPx: number; color: string });
    expect(rings.map((r) => [r.data.id, r.data.emphasis])).toEqual([["31", "off"], ["32", "off"], ["41", "on"], ["50", "off"]]);
    expect(rings[2].fill).toBe("#ea580c73");
    expect(rings[2].widthPx).toBe(3);
    for (const r of [rings[0], rings[1], rings[3]]) { expect(r.fill).toBeUndefined(); expect(r.widthPx).toBe(1.5); }
    // Colours stay the maps' own.
    expect(rings.map((r) => r.color)).toEqual(["#2563eb", "#2563eb", "#ea580c", UNASSIGNED_COLOUR]);
    expect(shapesOf(b, "editor-layout-setter-number")).toEqual(shapesOf(layoutBinding(ctx({ distribute: { sites, select: true } })), "editor-layout-setter-number"));
    expect(shapesOf(b, "editor-layout-control-selected")).toHaveLength(1);
    // No emphasis: the K19b ring, with no mark.
    const plain = shapesOf(layoutBinding(ctx({ distribute: { sites, select: true } })), "editor-layout-setter-ring").map((s) => s as unknown as { data: Record<string, string>; fill?: string });
    expect(plain.every((r) => !("emphasis" in r.data) && /2e$/.test(r.fill ?? ""))).toBe(true);
  });
});

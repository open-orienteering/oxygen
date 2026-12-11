/**
 * Layout mode's viewer binding (docs/course-layout.md §2, §3; 08 §5.3
 * Layout column): click selects a page or map object of the scope, drag
 * moves it, a handle resizes it, the block moves, the selected frame
 * aligns the map; with a placement tool armed a click places; `P` draws a
 * polygon with the course editor's area flow (`areaBinding`, D16), and a
 * selected path takes the course editor's geometry gestures
 * (`lib/editor/geometry-gestures.ts`) in page mm.
 * Exclusive: the course layer's own targets stay off (Layout mode locks
 * course edits, 08 §5.4) and a drag on nothing pans. The object maths are
 * `lib/map-layout-editor.ts`'s.
 */

import type { CourseMapObject, DescriptionBlockSettings, MapRect } from "@oxygen/shared";
import type { EditorToolBinding, ToolPointer, ToolShape } from "../../../components/MapViewer";
import {
  alignedCentre, gridSnap, handleAt, isTurnable, layoutObjectAt, objectHandles, objectPivot, objectRing, pageDelta, pagePerView, pathFromView,
  pathRule, rectInView, ringShapes, selectionShapes, sheetShapes, toPage, toView, upOf, type SheetGeometry, type TurnedObject,
} from "../../../lib/editor/layout";
import {
  cropEdge, edgeHandles, knobBase, resizeBox, rotationAt, ROTATE_STEM_PX, uncroppedRing, type BoxEdge,
} from "../../../lib/editor/transform-gestures";
import { stylePatch } from "../../../lib/editor/style-fields";
import { rectOfStyleGeometry, styleChangeOf, styleGeometryOf } from "./model";
import { clampPagePoint, constrainDescription, constrainMapObjectExtent, resizeMapObject, translateMapObject, type ResizeHandle } from "../../../lib/map-layout-editor";
import {
  draggedGeometry, dragGeometry, geometryShapes, insertAtEdge, pressGeometry, releaseGeometry, type GeometryDrag,
} from "../../../lib/editor/geometry-gestures";
import { courseMapObjectPageBounds } from "@oxygen/shared";
import { areaBinding, HANDLE_PX, type GestureRef } from "../tools/bindings";
import { pointInPolygon, type PolygonState } from "../tools/polygon";
import { mapVertices, type Vertex } from "../../../lib/editor/geometry-edit";
import { UNASSIGNED_COLOUR, lassoedControls, toggledControls } from "../../../lib/editor/setter-maps";

type Pt = { x: number; y: number };
type PathObject = Extract<CourseMapObject, { kind: "path" }>;

/** `shared`: a shared page object by its row (seq): body ids are not unique on a page (K6a, docs/course-layout.md §3). */
export type LayoutSelection = { kind: "object"; id: string } | { kind: "shared"; id: number } | { kind: "frame" } | { kind: "description" }
  /** A control's number on All controls or a setter map, by control id (K12, docs/course-layout.md §8 "Moved numbers"). */
  | { kind: "number"; id: string }
  /** Controls picked in the distribute view, by control id in the order picked (K19b, §8 "Distributing controls"). Never empty. */
  | { kind: "controls"; ids: string[] } | null;

/** A control as the distribute view rings it (K19b): where the canvas drew it, and its setter map (null: in none). */
export interface DistributeSite {
  id: string;
  /** The control's centre, paper mm, and the ring's radius. */
  x: number;
  y: number;
  rMm: number;
  /** Where the setter number goes: the right end of the control's code as drawn, else the ring's right side. */
  badge: Pt;
  setter: { index: number; colour: string } | null;
  /** One setter map is emphasised (K19c): this control is of it (`on`: ring filled) or not (`off`: an outline). Absent: none is. */
  emphasis?: "on" | "off";
}

/** The selection mark of the distribute view: a black ring outside the setter map's. */
export const SELECTED_CONTROL_COLOUR = "#0f172a";

/** What the rail arms (08 §5.2 Layout tools; `L` / `R` / `P` added, `O` removed again, docs/course-layout.md §3). */
export type PlaceKind = "header" | "text" | "image" | "whiteout" | "line" | "rectangle" | "path" | "description";
/** `P` is a drawing (`draw`, the polygon flow in the viewer's paper mm); the other tools place by a click. */
export type LayoutTool = { kind: "select" } | { kind: "place"; what: Exclude<PlaceKind, "path">; graphicId?: number } | { kind: "draw"; poly: PolygonState };

/** The rail's keys (the page owns the keyboard). */
export const LAYOUT_KEYS: Record<string, PlaceKind | "select"> = {
  V: "select", H: "header", T: "text", I: "image", D: "description", W: "whiteout", L: "line", R: "rectangle", P: "path",
};

/** What Layout mode shows: a sheet (a map of the event). */
export type LayoutTarget = { sheet: number };

/** A gesture on an object: `shared` when the object is a shared page object's (its row's seq), else the scope's own by `id`. */
type OnObject = { id: string; shared?: number };

export type LayoutGesture =
  | ({ kind: "move"; from: Pt; base: CourseMapObject; moved: boolean } & OnObject)
  | ({ kind: "resize"; handle: ResizeHandle; from: Pt; base: CourseMapObject; moved: boolean } & OnObject)
  /** A rectangle's or image's corner in its own frame (J9): the opposite drawn corner fixed; `lock` the press's, Shift live. */
  | ({ kind: "box"; corner: number; base: Extract<CourseMapObject, { kind: "rectangle" | "image" }>; lock: boolean; shift: boolean; to: Pt; moved: boolean } & OnObject)
  /** The rotate knob (J9): the pointer's turn about the pivot from `press` (page mm), Shift snapping to 15°. */
  | ({ kind: "rotate"; base: TurnedObject; press: Pt; shift: boolean; to: Pt; moved: boolean } & OnObject)
  /** A crop edge of the image in crop mode (J9). */
  | ({ kind: "crop"; edge: BoxEdge; base: Extract<CourseMapObject, { kind: "image" }>; to: Pt; moved: boolean } & OnObject)
  | { kind: "description"; from: Pt; base: DescriptionBlockSettings; moved: boolean }
  | { kind: "align"; from: Pt; base: Pt; moved: boolean }
  /** A control's number (K12): `site` and `label` (the number's centre) as drawn at the press, `from` the press, all paper mm. */
  | { kind: "number"; id: string; from: Pt; site: Pt; label: Pt; moved: boolean }
  /** A vertex or a handle grip of the selected path, in page mm (`geometry-gestures.ts`). */
  | ({ kind: "geometry"; base: PathObject; drag: GeometryDrag } & OnObject)
  /** The distribute view's lasso (K19c): the outline so far, paper mm. */
  | { kind: "lasso"; points: Pt[] }
  | null;

/**
 * What one gesture changes: the scope's objects, the block's settings, the window centre; or one shared page
 * object's body (`shared`, K6a), which is a write of its own row and never part of the map's snapshot.
 */
export interface LayoutChange {
  objects?: CourseMapObject[];
  description?: DescriptionBlockSettings;
  centre?: Pt;
  shared?: { id: number; object: CourseMapObject };
  /** One number's place (K12): its centre relative to its control, map mm, y up. Part of the map's snapshot. */
  labelOffset?: { id: string; offset: { dx: number; dy: number } };
}

/** A shared page object the page draws: its row's seq and its body. */
export interface SharedOnPage {
  id: number;
  object: CourseMapObject;
}

export interface LayoutBindingContext {
  geometry: SheetGeometry;
  /** The map's own objects: every one can be selected and changed (K7a: nothing on the page is locked). */
  editable: readonly CourseMapObject[];
  /** The shared page objects the map draws, in draw order (K6a): under the scope's own, selected and edited by row. */
  shared?: readonly SharedOnPage[];
  description: DescriptionBlockSettings;
  /** The block on the page while it is shown. */
  block: MapRect | null;
  centre: Pt;
  selection: LayoutSelection;
  tool: LayoutTool;
  /** 1 mm steps (08 §5.3 "Grid 1 mm"). */
  snapping: boolean;
  /** The line above the paper (K1, §2): paper · orientation · scale. */
  paperLine?: string;
  /**
   * The numbers a press can take (K12, §8 "Moved numbers"): by control id, the control's place and its number's
   * centre as the canvas draws them (paper mm), null for a control that draws no number. Given on the shown All
   * controls map or an event's setter map only; absent, no number is pressed (a course's map, a preview).
   */
  numbers?: (id: string) => { site: Pt; label: Pt; size: { w: number; h: number } } | null;
  /**
   * The distribute view (K19b, §8 "Distributing controls"): given while it is on. Every site is ringed in its
   * setter map's colour with the setter number; with `select` a click on a control (its circle or its number)
   * picks it alone and Shift-click adds or takes it out. Editor overlay only: nothing of it is printed.
   * K19c: with `select`, a Shift-press on anything but a ringed control draws a lasso; its outline in flight is
   * the page's (`onLasso` with the points so far, null when it ends; `lasso` to draw), and the release adds the
   * controls inside it to the picked ones.
   */
  distribute?: { sites: readonly DistributeSite[]; select: boolean; lasso?: readonly Pt[] | null; onLasso?: (points: Pt[] | null) => void };
  /** An old class row (K14, §6 "Old class rows"): the page is drawn and nothing on it is selected, moved or placed. */
  readOnly?: boolean;
  /** An image corner drag keeps the ratio while on; Shift inverts it (J8; live during the drag, J9). */
  aspectLock?: boolean;
  /** The image in crop mode (J9): its edges crop, its corners and knob are hidden. */
  cropMode?: string | null;
  onCropMode?: (id: string | null) => void;
  gesture: { current: LayoutGesture };
  onPreview: (change: LayoutChange | null) => void;
  onCommit: (change: LayoutChange) => void;
  onSelect: (selection: LayoutSelection) => void;
  onPlace: (what: Exclude<PlaceKind, "path">, page: Pt, graphicId?: number) => void;
  /** The selected path's focused vertex (a click on its handle): `Delete` removes it. */
  focusedVertex?: number | null;
  onVertexFocus?: (index: number | null) => void;
  /**
   * `P`'s drawing (the course editor's area flow, docs/course-layout.md §3), with `tool.kind === "draw"`:
   * its gesture and hover live in the page; `onPath` gets the closed path on the page (page mm, clamped).
   */
  draw?: {
    gesture: GestureRef;
    hover: Pt | null;
    onHover: (p: ToolPointer | null) => void;
    onPoly: (poly: PolygonState) => void;
    onPath: (points: Vertex[]) => void;
    onCancel: () => void;
  };
}

const inRect = (p: Pt, r: MapRect) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
const step = (d: Pt, on: boolean): Pt => (on ? { x: Math.round(d.x), y: Math.round(d.y) } : d);

/** The change that puts `next` in the place of the object a gesture is on: its shared row, or the scope's objects. */
function put(c: Pick<LayoutBindingContext, "editable">, on: OnObject, next: CourseMapObject): LayoutChange {
  if (on.shared !== undefined) return { shared: { id: on.shared, object: next } };
  return { objects: c.editable.map((o) => (o.id === on.id ? next : o)) };
}

/** What a drag from `g.from` to `to` changes. */
export function gestureChange(c: Pick<LayoutBindingContext, "geometry" | "editable" | "block" | "snapping">, g: NonNullable<LayoutGesture>, to: Pt): LayoutChange {
  const { printable } = c.geometry;
  // The distribute view's lasso (K19c) changes nothing on the page: it only picks.
  if (g.kind === "lasso") return {};
  if (g.kind === "align") return { centre: alignedCentre(g.base, g.from, to) };
  if (g.kind === "number") {
    // The number goes with the pointer from where it was grabbed (no grid: it sits against map detail, not the
    // page), its centre kept inside the map frame; stored to 10 µm.
    const centre = { x: g.label.x + (to.x - g.from.x), y: g.label.y + (to.y - g.from.y) };
    const kept = toView(clampPagePoint(toPage(centre, c.geometry), c.geometry.frame), c.geometry);
    const mm = (v: number) => Math.round(v * 100) / 100 || 0;
    return { labelOffset: { id: g.id, offset: { dx: mm(kept.x - g.site.x), dy: mm(kept.y - g.site.y) } } };
  }
  // The drag's own state (`dragGeometry` updates it with the keys held); `to` is already in it.
  if (g.kind === "geometry") return g.drag.moved ? pathChange(c, g, g.base, draggedGeometry(g.drag), movedVertex(g.drag)) : {};
  if (g.kind === "box" || g.kind === "rotate" || g.kind === "crop") return put(c, g, transformed(c, g));
  const d = step(pageDelta(g.from, to, c.geometry), c.snapping);
  if (g.kind === "description") {
    const b = c.block;
    return { description: constrainDescription({ ...g.base, x: g.base.x + d.x, y: g.base.y + d.y }, b?.width ?? 0, b?.height ?? 0, printable) };
  }
  // A move keeps the object on the page as drawn (a turned box by its turned extent, J9 review (3)); a turned
  // text's corner is taken into its frame and, as a turned box's, not clamped.
  const turnedText = g.base.kind === "text" && !!(g.base.rotationDeg ?? 0);
  const next = g.kind === "move"
    ? constrainMapObjectExtent(translateMapObject(g.base, d.x, d.y), printable)
    : resizeMapObject(g.base, g.handle, ...turnedDelta(g.base, d), turnedText ? {} : { printable });
  return put(c, g, next);
}

/** A drag's page offset in a turned text's own frame (its handles sit on the turned corners, J9). */
function turnedDelta(o: CourseMapObject, d: Pt): [number, number] {
  const deg = o.kind === "text" ? o.rotationDeg ?? 0 : 0;
  if (!deg) return [d.x, d.y];
  const r = (-deg * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
  // y-up turn by −deg (the inverse of the drawn turn), back to y-down.
  const u = upOf(d);
  return [u.x * cos + u.y * sin, -(-u.x * sin + u.y * cos)];
}

/** The box ring's corner index (`boxRing`: sw, se, ne, nw on the page) of a resize handle. */
const CORNER: Partial<Record<ResizeHandle, number>> = { sw: 0, se: 1, ne: 2, nw: 3 };

/** Layout's smallest box side, page mm (as `resizeMapObject`'s). */
const MIN_BOX_MM = 2;

/** The object a box, rotate or crop drag leaves (J9, docs/course-layout.md §3 "Transform handles"). */
function transformed(c: Pick<LayoutBindingContext, "geometry" | "snapping">, g: Extract<NonNullable<LayoutGesture>, { kind: "box" | "rotate" | "crop" }>): CourseMapObject {
  const { printable } = c.geometry;
  if (g.kind === "rotate") {
    const deg = rotationAt(g.base.rotationDeg ?? 0, upOf(objectPivot(g.base)), upOf(g.press), upOf(g.to), g.shift);
    // Kept on the printable area by the drawn extent, as the rotation field (J8 review (1)).
    return styleChangeOf(g.base, { props: stylePatch(g.base, { rotationDeg: deg }) }, printable);
  }
  if (g.kind === "crop") {
    const r = cropEdge(styleGeometryOf(g.base)!, g.base, g.edge, upOf(g.to));
    return styleChangeOf(g.base, { props: stylePatch(g.base, { crop: r.crop }), geometry: r.geometry }, printable);
  }
  const deg = g.base.rotationDeg ?? 0;
  // An unturned box: the corner on the printable area and the 1 mm grid, as before. A turned one is not clamped
  // (validation flags a corner off the page, `object_outside_page`).
  const lock = g.lock !== g.shift;
  const pt = deg ? g.to : gridSnap(clampPagePoint(g.to, printable), c.snapping);
  const r = rectOfStyleGeometry(resizeBox(styleGeometryOf(g.base)!, deg, g.corner, upOf(pt), lock, MIN_BOX_MM));
  return { ...g.base, ...(deg ? r : keptOnPage(r, g.corner, lock, printable)) };
}

/**
 * An unturned box resized from corner `corner` kept on the printable area, its opposite corner fixed: a locked
 * resize projects the pointer onto the diagonal, so the corner can pass the margin though the pointer did not; the
 * box is scaled back whole (the ratio kept), an unlocked one side by side (J9 review (1)).
 */
function keptOnPage(r: MapRect, corner: number, lock: boolean, printable: MapRect): MapRect {
  // `boxRing`'s page corners: sw 0, se 1, ne 2, nw 3; the dragged side's direction on the page.
  const right = corner === 1 || corner === 2, down = corner === 0 || corner === 1;
  const fx = right ? r.x : r.x + r.width, fy = down ? r.y : r.y + r.height;
  const maxW = right ? printable.x + printable.width - fx : fx - printable.x;
  const maxH = down ? printable.y + printable.height - fy : fy - printable.y;
  let w = r.width, h = r.height;
  if (lock) {
    const k = Math.min(1, maxW / w, maxH / h);
    w *= k;
    h *= k;
  } else {
    w = Math.min(w, maxW);
    h = Math.min(h, maxH);
  }
  return { x: right ? fx : fx - w, y: down ? fy : fy - h, width: w, height: h };
}

/**
 * The pointer on the page for a geometry drag: a vertex moved with the grid on goes in whole millimetres from where
 * it was (the offset snapped, as a move); handles are free.
 */
function geometryPoint(c: Pick<LayoutBindingContext, "geometry" | "snapping">, d: GeometryDrag, to: Pt): Pt {
  const page = toPage(to, c.geometry);
  if (!c.snapping || d.kind !== "object" || d.vertex === null) return page;
  return { x: d.from.x + Math.round(page.x - d.from.x), y: d.from.y + Math.round(page.y - d.from.y) };
}

/** The vertex a drag moves (Alt or not, F18), −1 for none. */
const movedVertex = (d: GeometryDrag): number => (d.kind === "object" && d.vertex !== null ? d.vertex : -1);

/** The path's page points stored, in its shared row or among the scope's objects; the `moved` vertex kept on the printable area. */
function pathChange(c: Pick<LayoutBindingContext, "geometry" | "editable">, on: OnObject, base: PathObject, points: readonly Vertex[], moved = -1): LayoutChange {
  const page = points.map((v, i) => (i === moved ? { ...v, ...clampPagePoint(v, c.geometry.printable) } : v));
  return put(c, on, { ...base, points: page });
}

const PATH_IDS = { outline: "editor-layout-selection", handle: "editor-layout-handle", grip: "editor-layout-grip" };

/** The handle tolerance in page mm at the current zoom. */
const tolerance = (p: ToolPointer, g: SheetGeometry) => HANDLE_PX * p.mmPerPx * pagePerView(g);

export function layoutBinding(c: LayoutBindingContext): EditorToolBinding {
  const g = c.geometry;
  if (c.readOnly) {
    // The sheet and the block's place (tests and the canvas mirror read it); no handler, so a drag pans.
    const shapes: ToolShape[] = [...sheetShapes(g, false, c.paperLine)];
    if (c.block) shapes.push({ kind: "line", points: rectInView(c.block, g), closed: true, color: "transparent", widthPx: 0, testId: "editor-layout-description" });
    return { exclusive: true, shapes };
  }
  const sel = c.selection;
  const sharedRow = sel?.kind === "shared" ? c.shared?.find((r) => r.id === sel.id) ?? null : null;
  const selected = sel?.kind === "object" ? c.editable.find((o) => o.id === sel.id) ?? null : sharedRow?.object ?? null;
  /** Where a gesture on the selected object writes. */
  const on: OnObject | null = selected ? { id: selected.id, ...(sharedRow ? { shared: sharedRow.id } : {}) } : null;

  // Images are drawn by the map engine with the page layer (J6), not on the UI layer.
  const shapes: ToolShape[] = [...sheetShapes(g, c.selection?.kind === "frame", c.paperLine)];
  if (c.distribute) {
    shapes.push(...distributeShapes(c.distribute.sites, sel?.kind === "controls" ? sel.ids : []));
    const lasso = c.distribute.lasso;
    // The selection's colour, not Course mode's blue: blue is the first setter map's.
    if (lasso && lasso.length >= 2) shapes.push({ kind: "line", points: [...lasso], closed: true, dashed: true, color: SELECTED_CONTROL_COLOUR, widthPx: 1.5, testId: "editor-layout-lasso" });
  }
  if (selected?.kind === "path" && c.tool.kind !== "draw") {
    // The course editor's selected path (§7 "Editing geometry"): its outline along the curves, handles, grips.
    const inView = mapVertices(selected.points, (q) => toView(q, g));
    shapes.push(...geometryShapes(inView, selected.closed, { selected: true, focused: c.focusedVertex ?? null, ids: PATH_IDS }));
  } else if (selected && isTurnable(selected) && c.tool.kind !== "draw") {
    // The drawn (turned) box, its corners and the rotate knob (J9); in crop mode the edges and the whole graphic.
    const ring = objectRing(selected);
    if (selected.kind === "image" && c.cropMode === selected.id) {
      const full = uncroppedRing(styleGeometryOf(selected)!, selected).map(upOf);
      shapes.push({ kind: "line", points: full.map((q) => toView(q, g)), closed: true, color: "#94a3b8", dashed: true, widthPx: 1, testId: "editor-layout-crop-full" });
      shapes.push(...ringShapes(ring, [], g, "editor-layout-selection"));
      for (const h of edgeHandles(ring.map(upOf))) shapes.push({ kind: "handle", ...toView(upOf(h.at), g), testId: "editor-layout-crop-edge", data: { edge: h.edge } });
    } else {
      shapes.push(...ringShapes(ring, objectHandles(selected), g, "editor-layout-selection"));
      const k = knobBase(ring.map(upOf));
      shapes.push({
        kind: "grip", from: toView(upOf(k.at), g), ...toView(upOf({ x: k.at.x + k.normal.x, y: k.at.y + k.normal.y }), g),
        lengthPx: ROTATE_STEM_PX, testId: "editor-layout-rotate",
      });
    }
  } else if (selected && c.tool.kind !== "draw") {
    shapes.push(...selectionShapes(courseMapObjectPageBounds(selected), objectHandles(selected), g, "editor-layout-selection"));
  }
  // The selected number (K12): outlined by the box the placer reserves for it, so the mark is around the digits
  // and never over them; the number itself is the course layer's.
  const number = sel?.kind === "number" ? c.numbers?.(sel.id) ?? null : null;
  if (number && sel?.kind === "number") {
    const { x, y } = number.label, hw = number.size.w / 2, hh = number.size.h / 2;
    shapes.push({
      kind: "line", closed: true, dashed: true, color: "#2563eb", widthPx: 1.5, testId: "editor-layout-number", data: { id: sel.id },
      points: [{ x: x - hw, y: y - hh }, { x: x + hw, y: y - hh }, { x: x + hw, y: y + hh }, { x: x - hw, y: y + hh }],
    });
  }
  if (c.block && c.selection?.kind === "description") shapes.push(...selectionShapes(c.block, [], g, "editor-layout-selection"));
  if (c.block) shapes.push({ kind: "line", points: rectInView(c.block, g), closed: true, color: "transparent", widthPx: 0, testId: "editor-layout-description" });

  const placing = c.tool.kind === "place" ? c.tool : null;
  if (c.tool.kind === "draw" && c.draw) return drawBinding(c, c.tool.poly, c.draw, shapes);

  return {
    exclusive: true,
    cursor: placing ? "crosshair" : undefined,
    shapes,
    onPointerDown: (p) => {
      if (placing) return false;
      const page = toPage(p.pt, g);
      const tol = tolerance(p, g);
      if (selected?.kind === "path") {
        // A vertex or a grip; the edge falls through to the move below (topmost first, kept on the printable area).
        const d = pressGeometry(selected.points, pathRule(selected), { pt: page, reach: tol, alt: p.alt, shift: p.shift }, false);
        if (d && !(d.kind === "object" && d.vertex === null)) {
          c.gesture.current = { kind: "geometry", ...on!, base: selected, drag: d };
          return true;
        }
      } else if (selected && selected.kind === "image" && c.cropMode === selected.id) {
        // Crop mode (J9): the edges only; the body still moves below.
        const ring = objectRing(selected).map(upOf);
        const up = upOf(page);
        const e = edgeHandles(ring).find((h) => Math.hypot(h.at.x - up.x, h.at.y - up.y) <= tol);
        if (e) {
          c.gesture.current = { kind: "crop", ...on!, edge: e.edge, base: selected, to: page, moved: false };
          return true;
        }
      } else if (selected) {
        if (isTurnable(selected)) {
          // The knob first: it sits outside the box, a fixed screen distance above its top edge.
          const k = knobBase(objectRing(selected).map(upOf));
          const stem = ROTATE_STEM_PX * p.mmPerPx * pagePerView(g);
          const knob = upOf({ x: k.at.x + k.normal.x * stem, y: k.at.y + k.normal.y * stem });
          if (Math.hypot(knob.x - page.x, knob.y - page.y) <= tol) {
            c.gesture.current = { kind: "rotate", ...on!, base: selected, press: page, shift: !!p.shift, to: page, moved: false };
            return true;
          }
        }
        const h = handleAt(page, objectHandles(selected), tol);
        if (h) {
          const corner = CORNER[h];
          if ((selected.kind === "rectangle" || selected.kind === "image") && corner !== undefined) {
            // The aspect lock is the image's (on by default); a rectangle has none, so Shift alone keeps its ratio.
            const lock = selected.kind === "image" ? c.aspectLock ?? false : false;
            c.gesture.current = { kind: "box", ...on!, corner, base: selected, lock, shift: !!p.shift, to: page, moved: false };
          } else {
            c.gesture.current = { kind: "resize", ...on!, handle: h, from: p.pt, base: selected, moved: false };
          }
          return true;
        }
      }
      const i = layoutObjectAt(page, c.editable, tol);
      if (i >= 0) {
        const o = c.editable[i];
        c.onSelect({ kind: "object", id: o.id });
        c.gesture.current = { kind: "move", id: o.id, from: p.pt, base: o, moved: false };
        return true;
      }
      // Then the shared page objects, which are drawn under the map's own (K6a).
      const rows = c.shared ?? [];
      const j = layoutObjectAt(page, rows.map((r) => r.object), tol);
      if (j >= 0) {
        const r = rows[j];
        c.onSelect({ kind: "shared", id: r.id });
        c.gesture.current = { kind: "move", id: r.object.id, shared: r.id, from: p.pt, base: r.object, moved: false };
        return true;
      }
      if (c.block && inRect(page, c.block)) {
        c.onSelect({ kind: "description" });
        c.gesture.current = { kind: "description", from: p.pt, base: c.description, moved: false };
        return true;
      }
      // A control's number (K12): under the page's objects and the block, before the frame.
      // Not in the distribute view (K19b): a number there means its control, and a click picks it.
      if (c.numbers && !c.distribute && p.target?.kind === "number") {
        const n = c.numbers(p.target.id);
        if (n) {
          c.onSelect({ kind: "number", id: p.target.id });
          c.gesture.current = { kind: "number", id: p.target.id, from: p.pt, site: n.site, label: n.label, moved: false };
          return true;
        }
      }
      if (c.distribute) {
        // The lasso (K19c): a Shift-press on anything but a ringed control, for who may pick. A Shift-press on a
        // ringed control stays a Shift-click (not taken: a drag from it pans). No align drag in this view.
        const on = p.target;
        const ringed = !!on && (on.kind === "site" || on.kind === "number") && c.distribute.sites.some((s) => s.id === on.id);
        if (!c.distribute.select || !p.shift || ringed) return false;
        c.gesture.current = { kind: "lasso", points: [p.pt] };
        c.distribute.onLasso?.([p.pt]);
        return true;
      }
      // Align map: only the selected frame drags (08 §5.3 "frame drag = align map"); else a drag pans.
      if (c.selection?.kind === "frame" && inRect(page, g.frame)) {
        c.gesture.current = { kind: "align", from: p.pt, base: c.centre, moved: false };
        return true;
      }
      return false;
    },
    onPointerDrag: (pt, mods) => {
      const gst = c.gesture.current;
      if (!gst) return;
      if (gst.kind === "geometry") {
        if (dragGeometry(gst.drag, geometryPoint(c, gst.drag, pt), mods)) c.onPreview(gestureChange(c, gst, pt));
        return;
      }
      if (gst.kind === "lasso") {
        gst.points.push(pt);
        c.distribute?.onLasso?.([...gst.points]);
        return;
      }
      gst.moved = true;
      if (gst.kind === "box" || gst.kind === "rotate" || gst.kind === "crop") {
        gst.to = toPage(pt, g);
        // Shift is read live (J9): pressed or let go mid-drag, the lock or the snap follows.
        if (mods && gst.kind !== "crop") gst.shift = mods.shift;
      }
      c.onPreview(gestureChange(c, gst, pt));
    },
    onPointerUp: (pt) => {
      const gst = c.gesture.current;
      c.gesture.current = null;
      c.onPreview(null);
      if (gst?.kind === "geometry") {
        // A drag writes; a click focuses the vertex, Alt-click toggles it corner / smooth (§7 "Editing geometry").
        const r = releaseGeometry(gst.drag, pt ? geometryPoint(c, gst.drag, pt) : null, pathRule(gst.base));
        if (r?.kind === "commit") c.onCommit(pathChange(c, gst, gst.base, r.geometry, movedVertex(gst.drag)));
        else if (r?.kind === "focus") c.onVertexFocus?.(r.index);
        return;
      }
      if (gst?.kind === "lasso") {
        // Released: the ringed controls whose centre is inside join the picked ones. Fewer than three points (a
        // Shift-click on nothing), nothing inside, or a cancelled drag (`pt` null) leaves the selection as it was.
        c.distribute?.onLasso?.(null);
        if (!pt || !c.distribute || gst.points.length < 3) return;
        const inside = c.distribute.sites.filter((s) => pointInPolygon(s, gst.points)).map((s) => s.id);
        if (inside.length > 0) c.onSelect({ kind: "controls", ids: lassoedControls(sel?.kind === "controls" ? sel.ids : [], inside) });
        return;
      }
      if (gst && pt && gst.moved) {
        if (gst.kind === "box" || gst.kind === "rotate" || gst.kind === "crop") gst.to = toPage(pt, g);
        c.onCommit(gestureChange(c, gst, pt));
      }
      // A click anywhere else unfocuses the vertex.
      else if (pt) c.onVertexFocus?.(null);
    },
    onDoubleClick: (p) => {
      if (placing) return;
      // On the selected image: crop mode (J9).
      if (selected?.kind === "image" && c.cropMode !== selected.id && layoutObjectAt(toPage(p.pt, g), [selected], 0) === 0) {
        c.onCropMode?.(selected.id);
        return;
      }
      // On the selected path's edge, off its vertices: a smooth vertex there (Alt: a corner), focused.
      if (selected?.kind !== "path") return;
      const inserted = insertAtEdge(selected.points, pathRule(selected), toPage(p.pt, g), tolerance(p, g), !!p.alt);
      if (!inserted) return;
      c.onVertexFocus?.(inserted.index);
      c.onCommit(pathChange(c, on!, selected, inserted.geometry));
    },
    onClick: (p) => {
      const page = toPage(p.pt, g);
      if (placing) {
        c.onPlace(placing.what, page, placing.graphicId);
        return;
      }
      if (c.distribute) {
        // A control, by its circle or its number; a click on nothing drops the picked controls, a Shift-click on
        // nothing keeps them (the frame is not selected in this view: a stray click must not arm *align map*).
        const on = p.target;
        const hit = c.distribute.select && on && (on.kind === "site" || on.kind === "number") ? on.id : null;
        const id = hit !== null && c.distribute.sites.some((s) => s.id === hit) ? hit : null;
        const ids = toggledControls(sel?.kind === "controls" ? sel.ids : [], id, p.shift);
        c.onSelect(ids.length > 0 ? { kind: "controls", ids } : null);
        return;
      }
      c.onSelect(inRect(page, g.frame) ? { kind: "frame" } : null);
    },
  };
}

/**
 * The distribute view's overlay (K19b): per control a ring in its setter map's colour, lightly filled, and the
 * setter number on a disc of that colour; a control in no setter map a dashed grey ring and a dash; a picked
 * control a black ring outside its own.
 */
export function distributeShapes(sites: readonly DistributeSite[], selected: readonly string[]): ToolShape[] {
  const picked = new Set(selected);
  const out: ToolShape[] = [];
  for (const s of sites) {
    const colour = s.setter?.colour ?? UNASSIGNED_COLOUR;
    const data = { id: s.id, setter: s.setter ? String(s.setter.index) : "" };
    // One setter map emphasised (K19c): its rings filled more, every other a thin outline.
    const ring = s.emphasis === "on" ? { fill: `${colour}73`, widthPx: 3 } : s.emphasis === "off" ? { widthPx: 1.5 } : { fill: `${colour}2e`, widthPx: 3 };
    out.push({ kind: "circle", x: s.x, y: s.y, rMm: s.rMm, color: colour, ...ring, dashed: !s.setter, testId: "editor-layout-setter-ring", data: s.emphasis ? { ...data, emphasis: s.emphasis } : data });
    if (picked.has(s.id)) out.push({ kind: "circle", x: s.x, y: s.y, rMm: s.rMm * 1.3, color: SELECTED_CONTROL_COLOUR, widthPx: 2.5, testId: "editor-layout-control-selected", data: { id: s.id } });
    out.push({ kind: "badge", x: s.badge.x, y: s.badge.y, text: s.setter ? String(s.setter.index) : "–", color: colour, testId: "editor-layout-setter-number", data });
  }
  return out;
}

/**
 * `P` (D16): the course editor's area flow drawn in the viewer's paper mm
 * over the sheet, a vertex on the 1 mm page grid when snapping
 * (`toView ∘ gridSnap ∘ toPage`), the finished path mapped onto the page.
 */
function drawBinding(c: LayoutBindingContext, poly: PolygonState, d: NonNullable<LayoutBindingContext["draw"]>, sheet: readonly ToolShape[]): EditorToolBinding {
  const g = c.geometry;
  const flow = areaBinding({
    gesture: d.gesture, poly, hover: d.hover, onHover: d.onHover, onPoly: d.onPoly, onCancel: d.onCancel,
    snap: (pt) => (c.snapping ? toView(gridSnap(toPage(pt, g), true), g) : pt),
    onDone: (vertices) => d.onPath(pathFromView(vertices, g, g.printable)),
  });
  return { ...flow, shapes: [...sheet, ...(flow.shapes ?? [])] };
}

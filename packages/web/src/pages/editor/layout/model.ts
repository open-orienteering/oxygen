/**
 * Layout mode's model (docs/course-layout.md §2): the map being edited as
 * one snapshot (what one gesture changes and one write stores) and
 * everything drawn from it: the page geometry, the page request the GL
 * layer draws (the composer's input), the objects of the page.
 *
 * The snapshot is the map's own layout, whole (K7a): paper, orientation,
 * scale, margin, frame, block and objects. Nothing of it is a template's:
 * an older map (a row made on a template, not written since) is read as
 * the layout it resolves to, and its first save stores that layout on the
 * map (`courseMap.saveLayout`'s whole-layout form).
 */

import {
  courseMapObjectPageBounds as courseMapObjectPageBoundsOf,
  getPaperDimensions,
  isWhiteoutObject,
  layoutOnPaper,
  paperKeyOf,
  type CourseMapLayoutInput,
  type CourseMapObject,
  type LabelOffsets,
  type MapFillMode,
  type MapRect,
  type PathVertex,
  type SharedPageObject,
} from "@oxygen/shared";
import type { LayoutRequest } from "../../../lib/course-layer-request";
import { sheetWindow, windowCentre, type SheetGeometry } from "../../../lib/editor/layout";
import { constrainMapObjectExtent, createImageObjectAt, createObjectAt, translateMapObject } from "../../../lib/map-layout-editor";
import { flipVertices, rotateVertices } from "../../../lib/editor/transform-gestures";
import type { PlaceKind } from "./bindings";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@oxygen/api";

type Pt = { x: number; y: number };

/**
 * The inspector's fill modes. `whiteoutInverted` stays selectable although
 * Layout has no tool for it (docs/course-layout.md §3, D14): objects that
 * have it stay editable and a polygon can still be made one.
 */
export const FILL_MODES: MapFillMode[] = ["none", "solid", "whiteout", "whiteoutInverted", "outOfBounds"];

/** The header text's size on paper (the rail's `H`). */
export const HEADER_SIZE_MM = 6;

export type EditorSheet = inferRouterOutputs<AppRouter>["courseMap"]["resolveSheet"];

/** A moved number's centre relative to its control, map mm, y up (K12, docs/course-layout.md §8 "Moved numbers"). */
export type LabelOffset = LabelOffsets[string];

/** What a Layout gesture edits and `courseMap.saveLayout` stores: the map's layout, its window centre, a setter map's Show names, the moved numbers. */
export interface LayoutSnapshot {
  /** The window centre, paper mm. */
  centre: Pt;
  /** The map's whole layout as it is saved: everything but the symbol sizes, which the server keeps. */
  layout: CourseMapLayoutInput;
  /** A setter map's "Show names" (docs/course-layout.md §8); false on every other map. */
  controlNames: boolean;
  /**
   * The moved numbers of All controls or a setter map by control id, as the read answers them (every stored entry,
   * also of a control the map does not draw now): a save sends the whole record, so it is never `{}` by default
   * on such a map. `{}` on every other map, where the server ignores it.
   */
  labelOffsets: Readonly<Record<string, LabelOffset>>;
  /**
   * Null: the map stores this layout. A number: an older map not written since it was made on a template; that
   * many of `layout.objects`, from the bottom, were the template's. They are drawn under the shared page objects,
   * as the map prints, until the first write, which stores the layout and draws every object of the map above them.
   */
  older: number | null;
}

/** A sheet that may show control names (docs/course-layout.md §8): a setter sheet only. */
export function namesSheet(s: Pick<EditorSheet, "sheet">): boolean {
  return s.sheet?.kind === "setter";
}

/**
 * A sheet whose numbers can be moved (K12): All controls and an event's setter map. Not a course's map (its
 * numbers are the course's), not an old setter map of one course or an old class row (frozen, §6).
 */
export function numbersSheet(s: Pick<EditorSheet, "sheet">): boolean {
  const sh = s.sheet;
  return !!sh && (sh.kind === "all_controls" || sh.kind === "setter") && sh.courseSeq === null && sh.classSeq === null;
}

/** The snapshot with one number moved (`offset`) or back to automatic placement (null); the same record: the snapshot. */
export function withLabelOffset(snap: LayoutSnapshot, id: string, offset: LabelOffset | null): LayoutSnapshot {
  const had = snap.labelOffsets[id];
  if (offset === null) {
    if (!had) return snap;
    const { [id]: _gone, ...rest } = snap.labelOffsets;
    return { ...snap, labelOffsets: rest };
  }
  if (had && had.dx === offset.dx && had.dy === offset.dy) return snap;
  return { ...snap, labelOffsets: { ...snap.labelOffsets, [id]: { dx: offset.dx, dy: offset.dy } } };
}

/** The snapshot of what the server holds: the map's resolved document without its symbol sizes, whatever form the row has. */
export function snapshotOf(s: EditorSheet): LayoutSnapshot {
  const { appearance: _sizes, ...layout } = s.document;
  const older = s.sheet && s.sheet.layout === null ? Math.min(layout.objects.length, Math.max(0, s.sheet.under ?? 0)) : null;
  return { centre: windowCentre(s.window), layout, controlNames: namesSheet(s) && s.sheet?.controlNames === true, labelOffsets: numbersSheet(s) ? s.sheet?.labelOffsets ?? {} : {}, older };
}

/** The snapshot as it is once written: the map stores it. */
export function written(snap: LayoutSnapshot): LayoutSnapshot {
  return snap.older === null ? snap : { ...snap, older: null };
}

/** The snapshot with its objects replaced. */
export function withObjects(snap: LayoutSnapshot, objects: CourseMapObject[]): LayoutSnapshot {
  return { ...snap, layout: { ...snap.layout, objects } };
}

/** A paper as the Paper section's fields give it. */
export type PaperChoice = Pick<CourseMapLayoutInput, "paper" | "orientation" | "paperWidthMm" | "paperHeightMm">;

/**
 * The snapshot on another paper or orientation (docs/course-layout.md §2 "Paper"): the frame and the block go
 * to the new page's standard spots (`layoutOnPaper`), the objects stay where they are. The same page: the snapshot.
 */
export function withPaper(snap: LayoutSnapshot, paper: PaperChoice): LayoutSnapshot {
  const layout = layoutOnPaper(snap.layout, paper);
  return layout === snap.layout ? snap : { ...snap, layout };
}

/** The snapshot with another margin: the frame keeps its distance to the margin (at least 10 mm a side). */
export function withMargin(snap: LayoutSnapshot, marginMm: number): LayoutSnapshot {
  const d = marginMm - snap.layout.printMarginMm, f = snap.layout.mapFrame;
  if (d === 0) return snap;
  return { ...snap, layout: { ...snap.layout, printMarginMm: marginMm, mapFrame: { x: f.x + d, y: f.y + d, width: Math.max(10, f.width - 2 * d), height: Math.max(10, f.height - 2 * d) } } };
}

/**
 * How many shared page objects name this map and are not drawn on it because they are on another paper
 * (research 11 §7 Q12): `inScope` are the event's shared objects whose scope names the map.
 */
export function onOtherPaper(inScope: readonly Pick<SharedPageObject, "paper">[], layout: PaperChoice): number {
  const paper = paperKeyOf(layout);
  return inScope.filter((o) => o.paper !== paper).length;
}

/** The status bar's sheet key (docs/course-layout.md §5): `1:10000 A4 portrait`. */
export function sheetKeyOf(layout: Pick<CourseMapLayoutInput, "printScale" | "paper" | "orientation" | "paperWidthMm" | "paperHeightMm">): string {
  const paper = layout.paper === "custom" ? `${Math.round(layout.paperWidthMm ?? 0)}×${Math.round(layout.paperHeightMm ?? 0)}` : layout.paper;
  return `1:${layout.printScale} ${paper} ${layout.orientation}`;
}

export function geometryOf(s: Pick<EditorSheet, "mapScale" | "window">, snap: LayoutSnapshot): SheetGeometry {
  const l = snap.layout;
  const paper = getPaperDimensions(l.paper, l.orientation, l.paper === "custom" ? { width: l.paperWidthMm ?? 210, height: l.paperHeightMm ?? 297 } : undefined);
  const m = l.printMarginMm;
  return {
    paper: { widthMm: paper.width, heightMm: paper.height },
    printable: { x: m, y: m, width: Math.max(0.001, paper.width - 2 * m), height: Math.max(0.001, paper.height - 2 * m) },
    frame: l.mapFrame,
    window: sheetWindow(l.mapFrame, snap.centre, s.mapScale, l.printScale, s.window.rotationDeg ?? 0),
  };
}

/**
 * The page's objects in the order they are drawn, as the map prints (course-print.md §5): the shared page
 * objects under the map's own; on an older map not written yet, its template's objects under those.
 */
export function drawnObjects(snap: LayoutSnapshot, shared: readonly CourseMapObject[]): CourseMapObject[] {
  const under = snap.older ?? 0;
  return [...snap.layout.objects.slice(0, under), ...shared, ...snap.layout.objects.slice(under)];
}

/**
 * The sheet as the course layer and the page part draw it (the composer's
 * input, `resolveSheet`): the page's objects (`drawnObjects`; `shared` is
 * the read's unless Layout mode gives what it shows, K6a), the scale's
 * text value and overprint, the block where the snapshot puts it, and a
 * course sheet's part (`section_index`, course-layer.md §11).
 */
export function layoutRequestOf(s: EditorSheet, snap: LayoutSnapshot, g: SheetGeometry, shared: readonly CourseMapObject[] = s.sharedObjects.map((o) => o.object)): LayoutRequest {
  const d = snap.layout.description;
  const sites = sheetSitesOf(s);
  return {
    page: {
      paper: { heightMm: g.paper.heightMm },
      frame: g.frame,
      window: g.window,
      objects: drawnObjects(snap, shared),
      textValues: { ...s.page.textValues, scale: `1:${snap.layout.printScale}` },
      description: d.visible ? { x: d.x, y: d.y, cellSizeMm: d.cellSizeMm, rows: s.block.rows, header: s.block.header, title: s.block.title } : null,
    },
    // The server's answer for this map (K13, course-layout.md §10): its own sizes, else the event's. The sizes
    // are not edited in Layout mode.
    appearance: s.appearance,
    ...(namesSheet(s) && snap.controlNames ? { controlNames: true } : {}),
    ...(numbersSheet(s) && Object.keys(snap.labelOffsets).length ? { labelOffsets: snap.labelOffsets } : {}),
    ...(s.sheet?.kind === "course" && s.sheet.sectionIndex !== undefined ? { section: s.sheet.sectionIndex } : {}),
    ...(sites !== undefined ? { sites } : {}),
  };
}

/**
 * What the sheet prints of the event's controls (K2, `LayoutRequest.sites`): every placed control on the all-controls
 * sheet, the group on a setter sheet (the ids `resolveSheet` answers beside the block, so the two cannot disagree; a
 * sheet without a readable group draws none, as it prints), the course on a course's sheet.
 */
export function sheetSitesOf(s: Pick<EditorSheet, "sheet">): LayoutRequest["sites"] {
  if (!s.sheet) return undefined;
  if (s.sheet.kind === "all_controls") return "all";
  if (s.sheet.kind === "setter") return (s.sheet.setter?.controls ?? []).map(String);
  return "course";
}

/**
 * `P`'s drawn polygon (docs/course-layout.md §3, D16): a closed page path
 * with the drawn points (page mm, already clamped) and the defaults of
 * `createObjectAt("path")`.
 */
export function pathObject(points: PathVertex[], printable: MapRect): Extract<CourseMapObject, { kind: "path" }> {
  const o = createObjectAt("path", points[0] ?? { x: printable.x, y: printable.y }, printable);
  if (o.kind !== "path") throw new Error("createObjectAt(\"path\") made no path");
  return { ...o, points, closed: true };
}

/**
 * A new object of a rail tool at a page point (docs/course-layout.md §3),
 * clamped to the printable area by `lib/map-layout-editor.ts`'s creators.
 * The block is not an object: the rail's `D` shows it (`description`).
 */
export function placeObject(
  what: Exclude<PlaceKind, "description" | "path">, at: Pt, printable: MapRect, graphicId?: number,
  size?: { widthPx: number | null; heightPx: number | null } | null,
): CourseMapObject | null {
  switch (what) {
    case "header": {
      const o = createObjectAt("text", at, printable);
      return o.kind === "text" ? { ...o, fontSizeMm: HEADER_SIZE_MM } : o;
    }
    case "text":
      return createObjectAt("text", at, printable);
    case "image":
      return graphicId === undefined ? null : createImageObjectAt(graphicId, at, printable, size);
    case "whiteout": {
      const o = createObjectAt("rectangle", at, printable);
      if (o.kind !== "rectangle") return o;
      // A white-out has no border.
      const { stroke: _stroke, strokeWidthMm: _width, ...plain } = o;
      return { ...plain, fillMode: "whiteout" };
    }
    case "line":
    case "rectangle":
      return createObjectAt(what, at, printable);
  }
}

// ─── Style fields (J8; docs/course-layout.md §3 "Style fields") ───

/** Which style fields a page object shows: opacity always; blend off white-outs; rotation on text, rectangle, image; flip, crop and knockout (J15) on image; size on rectangle and image, the lock on image. */
export function styleShowOf(o: CourseMapObject): { blend: boolean; rotation: boolean; flip: boolean; size: boolean; crop: boolean; lock: boolean; knockout: boolean } {
  const image = o.kind === "image";
  return {
    blend: !isWhiteoutObject(o),
    rotation: o.kind === "text" || o.kind === "rectangle" || image,
    flip: image,
    size: image || o.kind === "rectangle",
    crop: image,
    lock: image,
    knockout: image,
  };
}

/**
 * A rectangle's or image's box as the shared style fields take it: two corners, y-up (`lib/editor/style-fields.ts`
 * works in a course object's y-up paper mm). Page mm are y-down, so y is negated; `rotationDeg` is clockwise as
 * seen in both spaces.
 */
export function styleGeometryOf(o: CourseMapObject): [Pt, Pt] | undefined {
  if (o.kind !== "rectangle" && o.kind !== "image") return undefined;
  return [{ x: o.x, y: -(o.y + o.height) }, { x: o.x + o.width, y: -o.y }];
}

/** The page box (y-down, top-left) of a style-field geometry. */
export function rectOfStyleGeometry(g: readonly Pt[]): MapRect {
  const x0 = Math.min(g[0].x, g[1].x), x1 = Math.max(g[0].x, g[1].x), y0 = Math.min(g[0].y, g[1].y), y1 = Math.max(g[0].y, g[1].y);
  return { x: x0, y: -y1, width: x1 - x0, height: y1 - y0 };
}

/**
 * A style field's commit on page object `o` as the whole next object (default values removed, not merged). A size
 * or crop sets the box from `geometry`, no larger than the printable area (an image scaled down whole, so it keeps
 * its ratio). A change of box or rotation is then kept on the printable area by its drawn extent; opacity, blend and
 * flips move nothing (docs/course-layout.md §3 "Style fields").
 */
export function styleChangeOf(o: CourseMapObject, next: { props?: CourseMapObject; geometry?: readonly Pt[] }, printable: MapRect): CourseMapObject {
  let out = next.props ?? o;
  let boxChanged = false;
  if (next.geometry && (out.kind === "rectangle" || out.kind === "image")) {
    const r = rectOfStyleGeometry(next.geometry);
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    let { width, height } = r;
    if (out.kind === "image") {
      const k = Math.min(1, printable.width / width, printable.height / height);
      width *= k;
      height *= k;
    } else {
      width = Math.min(width, printable.width);
      height = Math.min(height, printable.height);
    }
    out = { ...out, x: cx - width / 2, y: cy - height / 2, width, height };
    boxChanged = true;
  }
  const turned = "rotationDeg" in out && (out.rotationDeg ?? 0) !== ("rotationDeg" in o ? (o.rotationDeg ?? 0) : 0);
  return boxChanged || turned ? constrainMapObjectExtent(out, printable) : out;
}

/** A line's or path's inspector transform (J9): turn by `deg` clockwise as seen, or mirror across H / V. */
export type PathTransform = { kind: "rotate"; deg: number } | { kind: "flip"; axis: "h" | "v" };

/**
 * A line or path transformed about the centre of its bounds, baked into its vertices and Bézier handles (lines and
 * paths store no angle, docs/course-layout.md §3 "Rotate and flip a line or path"), kept on the printable area
 * (`constrainMapObjectExtent`: one larger than the area is pinned at its top-left). Null for any other kind (those
 * turn by their field and knob) and for a whole turn.
 */
export function transformPathOf(o: CourseMapObject, op: PathTransform, printable: MapRect): CourseMapObject | null {
  if (o.kind !== "path" && o.kind !== "line") return null;
  // A whole turn changes nothing: no write, no empty undo entry.
  if (op.kind === "rotate" && op.deg % 360 === 0) return null;
  const b = courseMapObjectPageBoundsOf(o);
  const about = { x: b.x + b.width / 2, y: -(b.y + b.height / 2) };
  // Page mm are y-down: the shared maths turn and mirror in y-up, so y (and each handle's y) is negated round it.
  const up = <V extends { x: number; y: number; hIn?: Pt; hOut?: Pt }>(v: V): V => ({
    ...v, y: -v.y, ...(v.hIn ? { hIn: { x: v.hIn.x, y: -v.hIn.y } } : {}), ...(v.hOut ? { hOut: { x: v.hOut.x, y: -v.hOut.y } } : {}),
  });
  const apply = <V extends { x: number; y: number; hIn?: Pt; hOut?: Pt }>(vs: readonly V[]): V[] =>
    (op.kind === "rotate" ? rotateVertices(vs.map(up), op.deg, about) : flipVertices(vs.map(up), op.axis, about)).map(up);
  if (o.kind === "line") {
    const [a, c] = apply([{ x: o.x1, y: o.y1 }, { x: o.x2, y: o.y2 }]);
    return constrainMapObjectExtent({ ...o, x1: a.x, y1: a.y, x2: c.x, y2: c.y }, printable);
  }
  return constrainMapObjectExtent({ ...o, points: apply(o.points) }, printable);
}

/** `Ctrl+D` on a page object (J12; docs/course-layout.md §2 "Keys"): a copy 3 mm down-right on the page, a new id, kept on the printable area. */
export function duplicatePageObject(o: CourseMapObject, printable: MapRect): CourseMapObject {
  return constrainMapObjectExtent({ ...translateMapObject(o, 3, 3), id: crypto.randomUUID() } as CourseMapObject, printable);
}

/** `Ctrl+V` of a page object (J12): its page bounds' centre on `at` (page mm), a new id, kept on the printable area. */
export function pastePageObject(o: CourseMapObject, at: Pt, printable: MapRect): CourseMapObject {
  const b = courseMapObjectPageBoundsOf(o);
  const moved = translateMapObject(o, at.x - (b.x + b.width / 2), at.y - (b.y + b.height / 2));
  return constrainMapObjectExtent({ ...moved, id: crypto.randomUUID() } as CourseMapObject, printable);
}

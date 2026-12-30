/**
 * Course objects (docs/course-layer.md §8; 08 §4.5): `course_objects` rows
 * with a kind, a vertex path in paper mm and kind props — their schema,
 * scope rule and drawing onto the 7xx set. Map-anchored layout objects
 * were moved into them by F12 (§3.6, retired).
 *
 * The page layer (`page-layer.ts`, course-print.md §4.4) draws a sheet's
 * page-anchored layout objects through the same builder: white-out,
 * white-out outside, 709 hatch and plain text / line / path / rectangle in
 * their own colours, in page mm, plus images the page backends draw.
 */

import { z } from "zod";
import { type CourseMapObject, type MapPoint, type PathVertex, mapFontFamilySchema, mapImageCropSchema, MAP_TEXT_HINT, objectBlendSchema, objectOpacitySchema, objectRotationSchema, pathVertexSchema, pointSchema, textAlignSchema } from "../course-maps/schema.js";
import { expandMapText } from "../course-maps/text.js";
import { COORD_FLAG, type RenderPath, makePath } from "../render/pass-stream.js";
import type { GraphicOutline } from "../render/trace-outline.js";
import { type RenderSymbol, parseRenderSymbol } from "../render/symbol.js";
import { objectAlpha } from "../render/symbolise.js";
import type { CourseSymbolSet } from "./symbols.js";
import type { CourseFilterRegion, CourseLayerImage, CourseLayerWarning, CourseRenderObject, CourseViewOptions } from "./types.js";

const um = (mm: number) => Math.round(mm * 1000);

// ─── Course objects: stored shape (§8.1) ────────────────────

export const COURSE_OBJECT_KINDS = [
  "oob_area", "oob_line", "whiteout", "toner_saver", "marked_route", "text", "image", "filter_region", "inset_frame",
] as const;
export type CourseObjectKind = (typeof COURSE_OBJECT_KINDS)[number];

const hexSchema = z.string().regex(/^#[0-9a-f]{6}$/i).describe("#rrggbb");
const exceptCutoutsSchema = z.boolean().describe("Whether it leaves out where an image with `knockout` is");
const indexList = z.array(z.number().int().min(0));

/** Vertices with at least `min` (and at most `max`) points; the issue message is the rule code. */
const vertices = (min: number, max = Infinity, vertex: z.ZodType<PathVertex> = pathVertexSchema) =>
  z.array(vertex).superRefine((v, ctx) => {
    if (v.length < min || v.length > max) {
      ctx.addIssue({ code: "custom", message: `OBJECT_GEOMETRY: ${min === max ? min : `${min}${max === Infinity ? "+" : `–${max}`}`} vertices, got ${v.length}` });
    }
  });

/** What an MCP client reads about the two parts of a body (docs/system/mcp.md §1.3). */
const ON_MAP = "In millimetres on the map's paper, x to the east and y to the north, as a control's position.";
const AREA = `The corners of the area, at least three. ${ON_MAP}`;
const LINE = `The points of the line, at least two. ${ON_MAP}`;
const LOOK = "How it looks";

/**
 * One course object without its row fields: the kind, its geometry (paper
 * mm, y-up, the layout path's vertex / Bézier shape) and its props. Areas
 * take ≥ 3 vertices, lines ≥ 2, a text its anchor, an image two opposite
 * corners. Props are strict: unknown keys are refused, not dropped (the
 * object itself is not, so the API can intersect it with its row fields).
 */
export const courseObjectBodySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("oob_area"),
    geometry: vertices(3).describe(AREA),
    /**
     * `border`: 709 alone, 709.b with a solid boundary, 709.c dashed (default `none`). `hatch`: `709` the
     * out-of-bounds stripes (default), `710` the dangerous area's cross-hatch (course-layer.md §3.1).
     */
    props: z.strictObject({
      border: z.enum(["none", "solid", "dashed"]).describe("The line around it; default none").optional(),
      hatch: z.enum(["709", "710"]).describe("709: out of bounds, striped (the default); 710: dangerous, cross-hatched").optional(),
    }).describe(LOOK),
  }),
  z.object({
    kind: z.literal("oob_line"),
    geometry: vertices(2).describe(LINE),
    /** 708 out-of-bounds boundary (default) or 711 out-of-bounds route. */
    props: z.strictObject({ symbol: z.enum(["708", "711"]).describe("708: a boundary not to cross (the default); 711: a route not to use").optional() }).describe(LOOK),
  }),
  /** Opacity and blend (J4); no rotation: a vertex path turns by its vertices. */
  z.object({
    kind: z.literal("whiteout"),
    geometry: vertices(3).describe(AREA),
    props: z.strictObject({
      opacity: objectOpacitySchema.optional(),
      blend: objectBlendSchema.optional(),
      /** Keep clear of cut-outs (J22, docs/course-layer.md §3.6): drawn with holes at the knockout images' footprints. */
      exceptCutouts: exceptCutoutsSchema.optional(),
    }).describe(LOOK),
  }),
  z.object({
    kind: z.literal("toner_saver"),
    /** The hull: white-out is drawn outside it, inside the map frame. */
    geometry: vertices(3).describe(`${AREA} The map is covered outside it`),
    /** How the hull was generated (D5 regenerates from them); the drawn shape is the stored one. */
    props: z.strictObject({
      marginMm: z.number().min(0).describe("What the shape was made with; changing it does not change the shape").optional(),
      holeRadiusMm: z.number().min(0).describe("What the shape was made with, likewise").optional(),
    }).describe(LOOK),
  }),
  z.object({ kind: z.literal("marked_route"), geometry: vertices(2).describe(LINE), props: z.strictObject({}).describe("Empty: {}") }),
  z.object({
    kind: z.literal("text"),
    geometry: vertices(1, 1).describe(`One point on the text's baseline. ${ON_MAP}`),
    props: z.strictObject({
      text: z.string().describe(MAP_TEXT_HINT),
      /** Paper mm at the map's scale, like the 7xx symbols. */
      fontSizeMm: z.number().finite().positive().max(100).describe("In millimetres on the map's paper, so it grows with the print scale"),
      fontFamily: mapFontFamilySchema.optional(),
      /** Default: upper purple. */
      color: hexSchema.describe("#rrggbb; the course's purple when left out").optional(),
      align: textAlignSchema.optional(),
      opacity: objectOpacitySchema.optional(),
      blend: objectBlendSchema.optional(),
      /** Clockwise as seen, about the anchor point (J4). */
      rotationDeg: objectRotationSchema.optional(),
    }).describe("The text and how it looks"),
  }),
  z.object({
    kind: z.literal("image"),
    geometry: vertices(2, 2).describe(`Two opposite corners. ${ON_MAP}`),
    props: z.strictObject({
      graphicId: z.number().int().positive().describe("The image's id (graphics.list)"),
      crop: mapImageCropSchema.describe("The part of the image that shows; leave out for all of it").optional(),
      opacity: objectOpacitySchema.optional(),
      blend: objectBlendSchema.optional(),
      /** Clockwise as seen, about the box centre, after the flips (J4). */
      rotationDeg: objectRotationSchema.optional(),
      flipH: z.boolean().describe("Mirrored left to right").optional(),
      flipV: z.boolean().describe("Mirrored top to bottom").optional(),
      /** Cut out graphics below (J15): the box masks the images under it. */
      knockout: z.boolean().describe("Whether it cuts away the images below it").optional(),
      /** While attached, the control's circle is not drawn where this image is (J18, docs/course-layer.md §8.1). */
      hideControlCircle: z.boolean().describe("When attached: hides the control's circle under the image").optional(),
      /** While attached, the control's number (and leader) is not drawn where this image is (J18). */
      hideControlNumber: z.boolean().describe("When attached: hides the control's number under the image").optional(),
    }).describe("The image and how it looks"),
  }),
  z.object({
    kind: z.literal("filter_region"),
    /** A polygon: Bézier handles are refused. */
    geometry: vertices(3, Infinity, pointSchema.strict()).describe(`${AREA} Straight sides only`),
    /** D3's region (`map-rendering.md` §4.11), stored as the layer takes it. */
    props: z.strictObject({
      mode: z.enum(["clip", "hide"]).describe("clip cuts what it removes at the edge; hide removes whole whatever touches the area"),
      symbols: z.union([
        z.literal("all"),
        indexList.describe("Indices into the map's list of symbols"),
        z.strictObject({ colours: indexList.describe("Indices into the map's list of colours") }),
      ]).describe("What of the map it removes inside the area"),
      invert: z.boolean().describe("Removes everything but `symbols` instead").optional(),
      /** Keep clear of cut-outs (J21, docs/course-layer.md §8.1): the knockout images' footprints are taken out of the region. */
      exceptCutouts: exceptCutoutsSchema.optional(),
    }).describe(LOOK),
  }),
  /** Reserved (micro insets, 08 §4.5): typed, refused on write, never drawn. */
  z.object({ kind: z.literal("inset_frame"), geometry: vertices(2).describe("Not in use: this kind is refused"), props: z.strictObject({}).describe("Empty: {}") }),
]);
export type CourseObjectBody = z.infer<typeof courseObjectBodySchema>;

/** `{ all: true }`, or the courses and classes the object belongs to (a class: the courses it runs). */
export function courseObjectScopeSchemaOf<S extends z.ZodType<string | number>>(id: S) {
  return z.union([
    z.strictObject({ all: z.literal(true).describe("On every map") }),
    z.strictObject({
      courses: z.array(id).describe("The courses it is on"),
      classes: z.array(id).describe("Classes whose courses it is on too; [] for none"),
    }),
  ]);
}
export type CourseObjectScope<Id = number> = { all: true } | { courses: Id[]; classes: Id[] };

/**
 * An object attached to a control (J10, §8.1 "Attachment"): drawn translated by the control's position minus `at`
 * (the control's position when the geometry was last written), and only where that control is drawn. The control
 * is a UUID in the row, its public id on the wire, the layer's site id in the layer input.
 */
export interface CourseObjectAttach<Id = string> { controlId: Id; at: MapPoint }
export function courseObjectAttachSchemaOf<S extends z.ZodType<string | number>>(id: S) {
  return z.strictObject({
    controlId: id.describe("The control's id, as in control.list"),
    at: z.strictObject({ x: z.number().finite().describe("Millimetres"), y: z.number().finite().describe("Millimetres") }).describe("Where the control is now (its xpos and ypos): the object keeps its distance from it"),
  });
}
/** The kinds that cannot attach: the toner saver's hull is generated from the course; `inset_frame` is reserved. */
export const UNATTACHABLE_KINDS: readonly CourseObjectKind[] = ["toner_saver", "inset_frame"];

/** What the course layer takes: the body plus an id for the object's `ref`, and its attachment (site id). */
export type CourseLayerObject = CourseObjectBody & { id: number | string; attach?: CourseObjectAttach<string | number>; outline?: GraphicOutline };

/**
 * J19: an image's graphic outline (`graphics.outline`, `render.traceOutline`), read-only — the API adds it to an
 * image object when its graphic has one (never written, never in `props`); the knockout footprint when `knockout`.
 */
export type { GraphicOutline } from "../render/trace-outline.js";

/** A course object on the tRPC wire: public ids (course / class seq), the row's token. */
export type CourseObject = CourseObjectBody & {
  /** Public id (`seq`). */
  id: number;
  scope: CourseObjectScope<number>;
  z: number;
  /** Concurrency token (decimal HLC), sent back as `baseVersion` (§7). */
  version: string;
  /**
   * The courses (public ids) the scope resolves to — named courses plus the
   * courses of named classes, forking pools included — resolved by the
   * server with print's rule; `null` for `{ all: true }`.
   */
  inCourses: number[] | null;
  /** The control (public id) it follows (J10); absent when unattached, or detached by its control's delete. */
  attach?: CourseObjectAttach<number>;
  /** J19: an image's graphic outline, read-only (`CourseLayerObject.outline`). */
  outline?: GraphicOutline;
};

/**
 * Whether an object is drawn with a course (§8.2). `drawn` = the drawn
 * courses and the classes that run them; `null` = no course (all-controls
 * view): `all`-scoped objects only.
 */
export function courseObjectInScope<Id>(scope: CourseObjectScope<Id>, drawn: { courses: readonly Id[]; classes: readonly Id[] } | null): boolean {
  if ("all" in scope) return true;
  if (!drawn) return false;
  return scope.courses.some((c) => drawn.courses.includes(c)) || scope.classes.some((c) => drawn.classes.includes(c));
}

/** A scope with course / class UUIDs: a `course_objects` row's (the wire names them by public id). */
export type StoredScope = CourseObjectScope<string>;
/** A `course_objects` row as the layer, the snapshot and the print pipeline read it: body + UUID scope. */
export type StoredCourseObject = CourseObjectBody & { id: string; seq: number; scope: StoredScope; z: number; version: bigint; attach?: CourseObjectAttach<string>; outline?: GraphicOutline };

/** A vertex path moved by (`dx`, `dy`); Bézier handles are offsets and stay as they are. */
export function translateGeometry<V extends MapPoint>(geometry: readonly V[], dx: number, dy: number): V[] {
  return geometry.map((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
}

/**
 * The controls an attached image hides (J18, §8.1 "Attachment"): site ids whose circle and whose number the image's
 * `hideControlCircle` / `hideControlNumber` take away. Only attached images count (a free image's flags are inert);
 * the caller passes the objects in scope, and an image whose control is not drawn hides nothing because its control
 * draws nothing.
 */
export function attachedHides(objects: readonly CourseLayerObject[]): { circle: Set<string>; number: Set<string> } {
  const circle = new Set<string>(), number = new Set<string>();
  for (const o of objects) {
    if (o.kind !== "image" || !o.attach) continue;
    const id = String(o.attach.controlId);
    if (o.props.hideControlCircle) circle.add(id);
    if (o.props.hideControlNumber) number.add(id);
  }
  return { circle, number };
}

/**
 * The objects as drawn (J10, §8.3): an attached one translated by its site's position minus `at`, without its
 * `attach`; one whose site is not among `sites` (not drawn in this view) left out. Without any attached object the
 * input itself is returned, so an unattached scene is exactly as before.
 */
export function resolveAttached<O extends { geometry: readonly PathVertex[]; attach?: CourseObjectAttach<string | number> }>(objects: readonly O[], sites: readonly { id: string; x: number; y: number }[]): readonly O[] {
  if (!objects.some((o) => o.attach)) return objects;
  const at = new Map(sites.map((s) => [s.id, s]));
  return objects.flatMap((o) => {
    if (!o.attach) return [o];
    const site = at.get(String(o.attach.controlId));
    if (!site) return [];
    const { attach, ...rest } = o;
    return [{ ...rest, geometry: translateGeometry(o.geometry, site.x - attach.at.x, site.y - attach.at.y) } as unknown as O];
  });
}

/** The objects drawn with a course (UUID), or with no course (`null`: `all`-scoped only). */
export function objectsInScope(objects: readonly StoredCourseObject[], courseId: string | null, byCourse: ReadonlyMap<string, string[]>): StoredCourseObject[] {
  const drawn = courseId === null ? null : { courses: [courseId], classes: byCourse.get(courseId) ?? [] };
  return objects.filter((o) => courseObjectInScope(o.scope, drawn));
}

const FONT = { sans: "liberation-sans", condensed: "liberation-sans-narrow", serif: "liberation-serif", mono: "liberation-mono" } as const;

/** Hex colours course objects draw in (a text's own colour), in object order. */
export function objectColours(objects: readonly CourseLayerObject[]): string[] {
  return objects.flatMap((o) => (o.kind === "text" && o.props.color ? [o.props.color] : []));
}

/** Hex colours page-anchored layout objects draw in (stroke, solid fill, text), in object order. */
export function pageObjectColours(objects: readonly CourseMapObject[]): string[] {
  const out: string[] = [];
  for (const o of objects) {
    if (o.kind === "text") out.push(o.color);
    else if (o.kind === "line") out.push(o.stroke);
    else if (o.kind === "path" || o.kind === "rectangle") {
      if (o.fillMode === "solid" && o.fill) out.push(o.fill);
      if (o.stroke && o.strokeWidthMm !== undefined && o.fillMode !== "outOfBounds") out.push(o.stroke);
    }
  }
  return out;
}

/**
 * The toner saver's own white row (§3.6, P1): on top of the layer's
 * stack, above upper purple and the course-object rows, so the white-out
 * outside covers everything the map layer draws — the map's text in rows
 * above purple, 709 areas, object text. The page layer comes after it.
 */
export const TONER_WHITE_ID = "course:toner-saver-white";

/** Whether the layer draws a white-out outside (a `toner_saver` course object). */
export function hasTonerSaver(objects: readonly CourseLayerObject[]): boolean {
  return objects.some((o) => o.kind === "toner_saver");
}

/** A stored path's construction as a render path: a handle on either end makes the segment a cubic. */
function vertexPath(points: readonly PathVertex[], closed: boolean): { coords: number[]; flags: number[] } {
  const coords: number[] = [um(points[0].x), um(points[0].y)];
  const flags: number[] = [0];
  const segment = (a: PathVertex, b: PathVertex) => {
    if (a.hOut || b.hIn) {
      const c1 = a.hOut ? { x: a.x + a.hOut.x, y: a.y + a.hOut.y } : a;
      const c2 = b.hIn ? { x: b.x + b.hIn.x, y: b.y + b.hIn.y } : b;
      coords.push(um(c1.x), um(c1.y), um(c2.x), um(c2.y));
      flags.push(COORD_FLAG.bezierFirst, COORD_FLAG.bezierSecond);
    }
    coords.push(um(b.x), um(b.y));
    flags.push(0);
  };
  for (let i = 1; i < points.length; i++) segment(points[i - 1], points[i]);
  // A closed path closes itself; only a curved closing segment needs its points.
  const last = points[points.length - 1];
  if (closed && points.length > 1 && (last.hOut || points[0].hIn)) segment(last, points[0]);
  return { coords, flags };
}

/** A stored rotation as the builders read it: 0, absent and whole turns are no rotation. */
const turnOf = (deg: number | undefined): number => (deg && deg % 360 !== 0 ? deg : 0);

/**
 * A rectangle's corners (y-up), turned `rotationDeg` clockwise as seen
 * about the box centre (J4). The stored box stays the unrotated one.
 */
const rectVertices = (o: { x: number; y: number; width: number; height: number }, rotationDeg = 0): PathVertex[] => {
  const corners = [
    { x: o.x, y: o.y }, { x: o.x + o.width, y: o.y }, { x: o.x + o.width, y: o.y + o.height }, { x: o.x, y: o.y + o.height },
  ];
  const deg = turnOf(rotationDeg);
  if (!deg) return corners;
  const cx = o.x + o.width / 2, cy = o.y + o.height / 2;
  const r = (deg * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
  // Clockwise in y-up: (dx, dy) → (dx cos + dy sin, −dx sin + dy cos).
  return corners.map((p) => {
    const dx = p.x - cx, dy = p.y - cy;
    return { x: cx + dx * cos + dy * sin, y: cy - dx * sin + dy * cos };
  });
};

/** A text's symbolise angle: counter-clockwise in y-up, so the stored clockwise rotation negated; absent at 0. */
const textAngle = (rotationDeg: number | undefined): { angleDeg?: number } => {
  const deg = turnOf(rotationDeg);
  return deg ? { angleDeg: -deg } : {};
};

/** How an image is placed past its box (J4): opacity and blend, rotation clockwise as seen about the centre, after the flips. */
export interface ImageStyle { opacity?: number; blend?: "multiply"; rotationDeg?: number; flipH?: boolean; flipV?: boolean; knockout?: boolean }

/**
 * An image's quad corners (y-up mm), in the order an image render object
 * takes them (§3.10): the visible part's bottom-left, bottom-right,
 * top-right, top-left — flipped in the box first, then the box turned.
 */
export function imageCorners(box: { x: number; y: number; width: number; height: number }, style: ImageStyle): PathVertex[] {
  const [bl, br, tr, tl] = rectVertices(box, style.rotationDeg);
  const h = style.flipH, v = style.flipV;
  if (h && v) return [tr, tl, bl, br];
  if (h) return [br, bl, tl, tr];
  if (v) return [tl, tr, br, bl];
  return [bl, br, tr, tl];
}

/** Dashes as legacy print draws them: dash max(2, 5w), gap max(1, 2.5w), page mm. */
const dashFor = (dashed: boolean, widthMm: number) =>
  dashed ? { layout: "ocad" as const, dashUm: um(Math.max(2, 5 * widthMm)), gapUm: um(Math.max(1, 2.5 * widthMm)) } : undefined;

export interface ObjectBuild {
  objects: CourseRenderObject[];
  images: CourseLayerImage[];
  warnings: CourseLayerWarning[];
}

/** What both builders read of the view: the white-out-outside ring and the text values. */
type ObjectView = Pick<CourseViewOptions, "window" | "textValues">;

/** The shared part of the two builders: symbols deduplicated by content, white-out outside, text symbols. */
function objectBuilder(
  set: CourseSymbolSet,
  symbols: RenderSymbol[],
  colourOf: (hex: string) => number,
  view: ObjectView,
  tonerWhite: number | undefined,
  /** The graphics row images draw in (J5); absent = images are not drawn. */
  graphicsRow: number | undefined,
) {
  const out: ObjectBuild = { objects: [], images: [], warnings: [] };
  const known = new Map<string, number>();
  const symbol = (body: Record<string, unknown>): number => {
    const key = JSON.stringify(body);
    let i = known.get(key);
    if (i === undefined) {
      i = symbols.length;
      symbols.push(parseRenderSymbol({ id: `course:object/${known.size}`, code: "object", name: "Layout object", ...body }));
      known.set(key, i);
    }
    return i;
  };
  /** White-out outside `shape`: the ring (the map frame) with the shape as an even-odd hole. */
  const whiteoutOutside = (shape: { coords: number[]; flags: number[] }, ref: CourseRenderObject["ref"], what: string, alpha: ReturnType<typeof objectAlpha> = {}) => {
    if (!view.window || view.window.length < 3) {
      out.warnings.push({ code: "WINDOW_MISSING", ref, message: `${what} needs viewOptions.window; not drawn` });
      return;
    }
    const ring = view.window.flatMap((p: MapPoint) => [um(p.x), um(p.y)]);
    const flags = [...new Array(view.window.length).fill(0), ...shape.flags];
    flags[view.window.length] |= COORD_FLAG.hole;
    const symbolIdx = tonerWhite === undefined ? set.idx.whiteout : symbol({ type: "area", fill: tonerWhite });
    out.objects.push({ symbolIdx, path: makePath([...ring, ...shape.coords], flags, true), ref, ...alpha });
  };
  const textSymbol = (fontFamily: keyof typeof FONT | undefined, sizeUm: number, colour: number, align: "left" | "center" | "right" | undefined) =>
    symbol({ type: "text", fontFamily: FONT[fontFamily ?? "sans"], fontSizeUm: sizeUm, colour, align: align === "center" ? "centre" : (align ?? "left") });
  /** An image (J5): one render object in the graphics row — its quad's corners and the graphic — and a fetch-list entry. */
  const image = (graphicId: number, crop: CourseLayerImage["crop"], box: { x: number; y: number; width: number; height: number }, style: ImageStyle, ref: CourseRenderObject["ref"], outline?: GraphicOutline) => {
    if (graphicsRow === undefined) return;
    const corners = imageCorners(box, style).flatMap((p) => [um(p.x), um(p.y)]);
    out.objects.push({
      symbolIdx: symbol({ type: "area", fill: graphicsRow }),
      path: makePath(corners, undefined, true),
      // J19: the outline only where it cuts (a knockout image with a traced silhouette).
      image: { graphicId, ...(crop ? { crop } : {}), ...(style.knockout && outline?.length ? { outline } : {}) },
      ref,
      ...objectAlpha(style),
      ...(style.knockout ? { knockout: true } : {}),
    });
    out.images.push({ graphicId, sizeUm: [um(box.width), um(box.height)], ...(crop ? { crop } : {}) });
  };
  return { out, symbol, whiteoutOutside, textSymbol, image };
}

/**
 * Course objects onto the 7xx set (§8.3), symbols added to `symbols`.
 * Geometry and text sizes are paper mm like the course symbols, so nothing
 * is divided by the print enlargement. `filter_region` is not an object
 * (the layer lifts it into `regions`); `inset_frame` is reserved.
 */
export function courseObjects(
  input: readonly CourseLayerObject[],
  set: CourseSymbolSet,
  symbols: RenderSymbol[],
  colourOf: (hex: string) => number,
  view: ObjectView,
  upperPurple: number,
  /** The colour a toner saver fills: the map layer's toner white row (the set's white-out when absent). */
  tonerWhite: number | undefined,
  /** The `course:graphics` row `image` objects draw in (J5). */
  graphicsRow: number | undefined,
): ObjectBuild {
  const b = objectBuilder(set, symbols, colourOf, view, tonerWhite, graphicsRow);
  for (const o of input) {
    const ref = { kind: "object" as const, id: courseObjectRefId(o.id) };
    const area = (closed: boolean) => {
      const shape = vertexPath(o.geometry, closed);
      return { shape, path: makePath(shape.coords, shape.flags, closed) };
    };
    switch (o.kind) {
      case "oob_area": {
        const border = o.props.border ?? "none";
        const idx = o.props.hatch === "710"
          ? border === "solid" ? set.idx.dangerousAreaBorder : border === "dashed" ? set.idx.dangerousAreaDashed : set.idx.dangerousArea
          : border === "solid" ? set.idx.oobAreaBorder : border === "dashed" ? set.idx.oobAreaDashed : set.idx.oobArea;
        b.out.objects.push({ symbolIdx: idx, path: area(true).path, ref });
        break;
      }
      case "oob_line":
        b.out.objects.push({ symbolIdx: o.props.symbol === "711" ? set.idx.forbiddenRoute : set.idx.restrictedLine, path: area(false).path, ref });
        break;
      case "marked_route":
        b.out.objects.push({ symbolIdx: set.idx.markedRoute, path: area(false).path, ref });
        break;
      case "whiteout":
        b.out.objects.push({ symbolIdx: set.idx.whiteout, path: area(true).path, ref, ...objectAlpha(o.props) });
        break;
      case "toner_saver":
        b.whiteoutOutside(area(true).shape, ref, `toner saver ${o.id}`);
        break;
      case "text": {
        const text = expandMapText(o.props.text, view.textValues ?? {});
        if (!text) break;
        const colour = o.props.color ? colourOf(o.props.color) : upperPurple;
        const p = o.geometry[0];
        b.out.objects.push({
          symbolIdx: b.textSymbol(o.props.fontFamily, um(o.props.fontSizeMm), colour, o.props.align),
          path: makePath([um(p.x), um(p.y)]), text, ref, ...textAngle(o.props.rotationDeg), ...objectAlpha(o.props),
        });
        break;
      }
      case "image": {
        const [p, q] = o.geometry;
        b.image(o.props.graphicId, o.props.crop, { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), width: Math.abs(p.x - q.x), height: Math.abs(p.y - q.y) }, o.props, ref, (o as CourseLayerObject).outline);
        break;
      }
      case "filter_region":
      case "inset_frame":
        break;
    }
  }
  return b.out;
}

/**
 * A sheet's page-anchored layout objects (course-print.md §4.4), flipped
 * to y-up page mm by the caller (`flipPageObject`), symbols added to
 * `symbols`. Sizes are page mm as stored: the page layer is not enlarged.
 * A white-out outside fills the ring `view.window` (the frame) with the
 * set's white-out.
 */
export function pageObjects(
  input: readonly CourseMapObject[],
  set: CourseSymbolSet,
  symbols: RenderSymbol[],
  colourOf: (hex: string) => number,
  view: ObjectView,
  /** The `page:graphics` row page images draw in (J5). */
  graphicsRow?: number,
): ObjectBuild {
  const b = objectBuilder(set, symbols, colourOf, view, undefined, graphicsRow);
  const strokeSymbol = (hex: string, widthMm: number, dashed: boolean) => {
    const dash = dashFor(dashed, widthMm);
    return b.symbol({ type: "line", main: { colour: colourOf(hex), widthUm: um(widthMm), ...(dash ? { dash } : {}) } });
  };
  for (const o of input) {
    const ref = { kind: "object" as const, id: o.id };
    /** Opacity and blend go on every render object the page object emits: fill and stroke alike (J4). */
    const alpha = objectAlpha(o);
    if (o.kind === "image") {
      b.image(o.graphicId, o.crop, o, o, ref);
      continue;
    }
    if (o.kind === "text") {
      const text = expandMapText(o.text, view.textValues ?? {});
      if (!text) continue;
      b.out.objects.push({
        symbolIdx: b.textSymbol(o.fontFamily, um(o.fontSizeMm), colourOf(o.color), o.align),
        path: makePath([um(o.x), um(o.y)]), text, ref, ...textAngle(o.rotationDeg), ...alpha,
      });
      continue;
    }
    if (o.kind === "line") {
      b.out.objects.push({ symbolIdx: strokeSymbol(o.stroke, o.strokeWidthMm, o.dash === "dashed"), path: makePath([um(o.x1), um(o.y1), um(o.x2), um(o.y2)]), ref, ...alpha });
      continue;
    }

    const fillMode = o.fillMode ?? "none";
    // A rotated rectangle is its turned corners in every fill mode; a 709 hatch stays upright (no object angle).
    const vertices = o.kind === "rectangle" ? rectVertices(o, o.rotationDeg) : o.points;
    const closed = o.kind === "rectangle" || o.closed || fillMode === "whiteout" || fillMode === "whiteoutInverted" || fillMode === "outOfBounds";
    const shape = vertexPath(vertices, closed);
    const shapePath = makePath(shape.coords, shape.flags, closed);
    const hasStroke = !!o.stroke && o.strokeWidthMm !== undefined;

    if (fillMode === "whiteout") b.out.objects.push({ symbolIdx: set.idx.whiteout, path: shapePath, ref, ...alpha });
    else if (fillMode === "solid" && o.fill) b.out.objects.push({ symbolIdx: b.symbol({ type: "area", fill: colourOf(o.fill) }), path: shapePath, ref, ...alpha });
    else if (fillMode === "outOfBounds") {
      const idx = !hasStroke ? set.idx.oobArea : o.dash === "dashed" ? set.idx.oobAreaDashed : set.idx.oobAreaBorder;
      b.out.objects.push({ symbolIdx: idx, path: shapePath, ref, ...alpha });
      continue; // the library entry draws the boundary: stored colour and width are not read
    } else if (fillMode === "whiteoutInverted") b.whiteoutOutside(shape, ref, `white-out outside ${o.id}`, alpha);
    if (hasStroke) b.out.objects.push({ symbolIdx: strokeSymbol(o.stroke!, o.strokeWidthMm!, o.dash === "dashed"), path: shapePath, ref, ...alpha });
  }
  return b.out;
}

/** A course object's `ref.id`: distinct from a sheet's layout-object ids. */
export const courseObjectRefId = (id: number | string) => `course-object:${id}`;

/** A `filter_region` course object as the layer's region input (one outer ring). */
export function filterRegionOf(o: Extract<CourseLayerObject, { kind: "filter_region" }>): CourseFilterRegion {
  return {
    rings: [o.geometry.map((p) => ({ x: p.x, y: p.y }))],
    mode: o.props.mode,
    symbols: o.props.symbols,
    ...(o.props.invert ? { invert: true } : {}),
    ...(o.props.exceptCutouts ? { exceptCutouts: true } : {}),
  };
}

export type { RenderPath };

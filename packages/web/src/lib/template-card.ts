/**
 * A page template as a card (docs/course-layout.md §9 "In Layout mode"; research 11 §7 Q15; slice K row K9a):
 * the template's objects, its frame and the block's spot on blank paper, as plain shapes in page mm. Pure, and
 * no course is drawn: a card is a sketch of the furniture, cheap enough for a list of them (an SVG, no GL).
 *
 * What the sketch leaves out on purpose: a text's wrapping and font, an image's crop and flips, opacity and
 * blend. The page itself shows those once a card is picked (the preview draws the real thing).
 */

import { getPaperDimensions, type CourseMapObject, type PageTemplate, type PathVertex } from "@oxygen/shared";

/** A card draws this many objects at most: a converted old template may hold more than the library's bound (§9). */
export const CARD_OBJECT_CAP = 500;

/** The block on a card: eight columns of the cell, and this many rows (a course decides the real number). */
const CARD_BLOCK_ROWS = 8;
const STANDARD_CELL_MM = 6;
/** The outline of an object that would otherwise not be seen on white paper. */
const GHOST = "#9ca3af";
/** ISOM 709's purple, translucent: the out-of-bounds hatch as one tone. */
const OUT_OF_BOUNDS = "#c800ff40";

export type CardShape =
  | { kind: "frame"; x: number; y: number; width: number; height: number }
  | { kind: "block"; x: number; y: number; width: number; height: number; cell: number }
  | { kind: "rect"; x: number; y: number; width: number; height: number; rotationDeg: number; fill: string | null; stroke: string | null; strokeWidth: number; dashed: boolean }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; stroke: string; strokeWidth: number; dashed: boolean }
  | { kind: "path"; d: string; fill: string | null; stroke: string | null; strokeWidth: number; dashed: boolean }
  | { kind: "text"; x: number; y: number; text: string; size: number; color: string; anchor: "start" | "middle" | "end"; rotationDeg: number }
  | { kind: "image"; x: number; y: number; width: number; height: number; rotationDeg: number; graphicId: number };

export interface TemplateCardDrawing {
  /** The page, mm: the card's aspect and the shapes' coordinate system. */
  width: number;
  height: number;
  /** In draw order: the frame, the block's spot, then the objects as the template orders them. */
  shapes: CardShape[];
  /** Objects beyond the cap, not drawn. */
  more: number;
}

const n = (v: number) => String(Math.round(v * 100) / 100);

/** A path's vertices as SVG path data: a segment with a handle at either end is a cubic. */
function pathData(points: readonly PathVertex[], closed: boolean): string {
  const out = [`M${n(points[0].x)} ${n(points[0].y)}`];
  const segment = (a: PathVertex, b: PathVertex) => {
    if (!a.hOut && !b.hIn) return `L${n(b.x)} ${n(b.y)}`;
    const c1 = { x: a.x + (a.hOut?.x ?? 0), y: a.y + (a.hOut?.y ?? 0) };
    const c2 = { x: b.x + (b.hIn?.x ?? 0), y: b.y + (b.hIn?.y ?? 0) };
    return `C${n(c1.x)} ${n(c1.y)} ${n(c2.x)} ${n(c2.y)} ${n(b.x)} ${n(b.y)}`;
  };
  for (let i = 1; i < points.length; i += 1) out.push(segment(points[i - 1], points[i]));
  if (closed) {
    const last = points[points.length - 1], first = points[0];
    if (last.hOut || first.hIn) out.push(segment(last, first));
    out.push("Z");
  }
  return out.join(" ");
}

/** The fill and outline of a rectangle or closed path on the card. */
function paint(o: { fillMode?: string; fill?: string; stroke?: string; strokeWidthMm?: number; dash?: string }, closed = true) {
  const mode = closed ? o.fillMode ?? "none" : "none";
  const fill = mode === "solid" ? o.fill ?? null : mode === "whiteout" ? "#ffffff" : mode === "outOfBounds" ? OUT_OF_BOUNDS : null;
  if (o.stroke) return { fill, stroke: o.stroke, strokeWidth: o.strokeWidthMm ?? 0.35, dashed: o.dash === "dashed" };
  // No outline of its own and no colour to see on white paper: a ghost outline says the object is there.
  const unseen = fill === null || fill === "#ffffff";
  return { fill, stroke: unseen ? GHOST : null, strokeWidth: 0.35, dashed: unseen };
}

function shapeOf(o: CourseMapObject): CardShape {
  switch (o.kind) {
    case "rectangle":
      return { kind: "rect", x: o.x, y: o.y, width: o.width, height: o.height, rotationDeg: o.rotationDeg ?? 0, ...paint(o) };
    case "line":
      return { kind: "line", x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, stroke: o.stroke, strokeWidth: o.strokeWidthMm, dashed: o.dash === "dashed" };
    case "path":
      return { kind: "path", d: pathData(o.points, o.closed === true), ...paint(o, o.closed === true) };
    case "text":
      return {
        kind: "text",
        x: o.x,
        y: o.y,
        text: (o.text.split("\n")[0] ?? "").slice(0, 80),
        size: o.fontSizeMm,
        color: o.color,
        anchor: o.align === "center" ? "middle" : o.align === "right" ? "end" : "start",
        rotationDeg: o.rotationDeg ?? 0,
      };
    case "image":
      return { kind: "image", x: o.x, y: o.y, width: o.width, height: o.height, rotationDeg: o.rotationDeg ?? 0, graphicId: o.graphicId };
  }
}

export function cardShapesOf(t: PageTemplate): TemplateCardDrawing {
  const page = getPaperDimensions(t.paper, t.orientation, t.paper === "custom" ? { width: t.paperWidthMm ?? 210, height: t.paperHeightMm ?? 297 } : undefined);
  const shapes: CardShape[] = [];
  if (t.mapFrame) shapes.push({ kind: "frame", ...t.mapFrame });
  if (t.description) {
    const cell = t.description.cellSizeMm ?? STANDARD_CELL_MM;
    shapes.push({ kind: "block", x: t.description.x, y: t.description.y, width: cell * 8, height: cell * CARD_BLOCK_ROWS, cell });
  }
  const drawn = t.objects.slice(0, CARD_OBJECT_CAP);
  return { width: page.width, height: page.height, shapes: [...shapes, ...drawn.map(shapeOf)], more: t.objects.length - drawn.length };
}

import { describe, expect, it } from "vitest";
import { BUILTIN_PAGE_TEMPLATES, type CourseMapObject, type PageTemplate } from "@oxygen/shared";
import { CARD_OBJECT_CAP, cardShapesOf } from "../template-card";

const base = { anchor: "page" as const };
const template = (objects: CourseMapObject[], over: Partial<PageTemplate> = {}): PageTemplate => ({ paper: "A4", orientation: "portrait", objects, ...over });

describe("a template's card: its furniture on blank paper (docs/course-layout.md §9 \"In Layout mode\", Q15, K9a)", () => {
  it("is the template's page in mm, whatever the paper", () => {
    expect(cardShapesOf(template([]))).toMatchObject({ width: 210, height: 297, shapes: [], more: 0 });
    expect(cardShapesOf(template([], { orientation: "landscape" }))).toMatchObject({ width: 297, height: 210 });
    expect(cardShapesOf(template([], { paper: "custom", paperWidthMm: 300, paperHeightMm: 500 }))).toMatchObject({ width: 300, height: 500 });
  });

  it("draws the frame and the block's spot under the objects, only where the template has them (Q1)", () => {
    const framed = cardShapesOf(template([], { mapFrame: { x: 10, y: 20, width: 190, height: 260 }, description: { x: 150, y: 24, cellSizeMm: 5 } }));
    expect(framed.shapes).toEqual([
      { kind: "frame", x: 10, y: 20, width: 190, height: 260 },
      // Eight columns of the template's cell; the rows are a course's, so the card shows a fixed few.
      { kind: "block", x: 150, y: 24, width: 40, height: 40, cell: 5 },
    ]);
    // No cell size in the template: the block keeps the map's, the card draws the standard one.
    expect(cardShapesOf(template([], { description: { x: 1, y: 2 } })).shapes).toEqual([{ kind: "block", x: 1, y: 2, width: 48, height: 48, cell: 6 }]);
  });

  it("draws each kind of object where it is on the page, in the template's order", () => {
    const objects: CourseMapObject[] = [
      { ...base, id: "r", kind: "rectangle", x: 10, y: 10, width: 50, height: 20, fillMode: "solid", fill: "#ff0000", stroke: "#000000", strokeWidthMm: 0.5, rotationDeg: 30 },
      { ...base, id: "l", kind: "line", x1: 0, y1: 5, x2: 100, y2: 5, stroke: "#0000ff", strokeWidthMm: 1, dash: "dashed" },
      { ...base, id: "p", kind: "path", points: [{ x: 0, y: 0, hOut: { x: 5, y: 0 } }, { x: 20, y: 10, hIn: { x: -5, y: 0 } }, { x: 0, y: 10 }], closed: true, fillMode: "none", stroke: "#00ff00", strokeWidthMm: 0.3 },
      { ...base, id: "t", kind: "text", x: 105, y: 15, text: "{event}\nsecond line", fontSizeMm: 6, color: "#112233", align: "center" },
      { ...base, id: "i", kind: "image", graphicId: 7, x: 150, y: 250, width: 40, height: 30 },
    ];
    expect(cardShapesOf(template(objects)).shapes).toEqual([
      { kind: "rect", x: 10, y: 10, width: 50, height: 20, rotationDeg: 30, fill: "#ff0000", stroke: "#000000", strokeWidth: 0.5, dashed: false },
      { kind: "line", x1: 0, y1: 5, x2: 100, y2: 5, stroke: "#0000ff", strokeWidth: 1, dashed: true },
      { kind: "path", d: "M0 0 C5 0 15 10 20 10 L0 10 Z", fill: null, stroke: "#00ff00", strokeWidth: 0.3, dashed: false },
      // A card is a sketch: the first line only.
      { kind: "text", x: 105, y: 15, text: "{event}", size: 6, color: "#112233", anchor: "middle", rotationDeg: 0 },
      { kind: "image", x: 150, y: 250, width: 40, height: 30, rotationDeg: 0, graphicId: 7 },
    ]);
  });

  it("shows a fill that is not a plain colour as a sketch of it: white, the outside left white, the purple hatch", () => {
    const rect = (id: string, fillMode: "none" | "whiteout" | "whiteoutInverted" | "outOfBounds"): CourseMapObject => ({ ...base, id, kind: "rectangle", x: 0, y: 0, width: 10, height: 10, fillMode });
    const fills = cardShapesOf(template([rect("a", "none"), rect("b", "whiteout"), rect("c", "whiteoutInverted"), rect("d", "outOfBounds")])).shapes.map((s) => (s.kind === "rect" ? [s.fill, s.stroke, s.dashed] : null));
    expect(fills).toEqual([
      // Nothing to see: an outline so that the card shows the object is there.
      [null, "#9ca3af", true],
      ["#ffffff", "#9ca3af", true],
      [null, "#9ca3af", true],
      ["#c800ff40", null, false],
    ]);
  });

  it("draws at most a bounded number of objects and says how many it left out", () => {
    const many = Array.from({ length: CARD_OBJECT_CAP + 3 }, (_, n): CourseMapObject => ({ ...base, id: `l${n}`, kind: "line", x1: 0, y1: n, x2: 10, y2: n, stroke: "#000000", strokeWidthMm: 0.2 }));
    const card = cardShapesOf(template(many));
    expect(card.shapes).toHaveLength(CARD_OBJECT_CAP);
    expect(card.more).toBe(3);
  });

  it("a built-in's card has its title line, its frame and its block", () => {
    const card = cardShapesOf(BUILTIN_PAGE_TEMPLATES[0].template);
    expect(card.shapes.map((s) => s.kind)).toEqual(["frame", "block", "text", "text", "text"]);
    expect(card.shapes.filter((s) => s.kind === "text").map((s) => (s.kind === "text" ? s.anchor : null))).toEqual(["start", "middle", "end"]);
  });
});

import { describe, expect, it } from "vitest";
import {
  BUILTIN_PAGE_TEMPLATES,
  courseMapObjectPageBounds,
  getPaperDimensions,
  pageTemplateOfLegacy,
  pageTemplatePaperKey,
  pageTemplateSchema,
  templateRefSchema,
  type PageTemplate,
} from "../course-maps/index.js";

// Slice K, K8a (docs/course-layout.md §9; research 11-layout-model §4): the club's page template, the old
// `club_map_templates` payload read as one, and the built-in templates.

const text = (id: string, x = 10, y = 10) => ({ id, kind: "text" as const, anchor: "page" as const, x, y, text: "{event}", fontSizeMm: 4, color: "#000000" });
const frame = { x: 5, y: 20, width: 200, height: 272 };

describe("the page template (`pageTemplateSchema`, K8a)", () => {
  it("takes a paper and objects alone; the description's spot, the frame and the margin are optional", () => {
    const bare = pageTemplateSchema.parse({ paper: "A4", orientation: "portrait", objects: [] });
    expect(bare).toEqual({ paper: "A4", orientation: "portrait", objects: [] });
    const whole: PageTemplate = pageTemplateSchema.parse({
      paper: "A3", orientation: "landscape", objects: [text("a")],
      description: { x: 150, y: 12, cellSizeMm: 6 }, mapFrame: frame, printMarginMm: 5,
    });
    expect(whole.description).toEqual({ x: 150, y: 12, cellSizeMm: 6 });
    expect(whole.mapFrame).toEqual(frame);
    expect(whole.printMarginMm).toBe(5);
    // A spot without a cell size is a spot: the map keeps its cell size.
    expect(pageTemplateSchema.parse({ ...bare, description: { x: 1, y: 2 } }).description).toEqual({ x: 1, y: 2 });
  });

  it("has no scale, no sizes and no visibility: such keys, and any other unknown key, are stripped", () => {
    const parsed = pageTemplateSchema.parse({
      paper: "A4", orientation: "portrait", objects: [], printScale: 10000,
      appearance: { purple: "#a626ff", circleRadiusMm: 3, lineWidthMm: 0.35, numberHeightMm: 4 },
      description: { x: 1, y: 2, visible: false }, settings: { printMarginMm: 9 }, name: "x",
    });
    expect(parsed).toEqual({ paper: "A4", orientation: "portrait", objects: [], description: { x: 1, y: 2 } });
  });

  it("a custom paper needs both sizes; the bounds are the layout's", () => {
    const custom = { paper: "custom", orientation: "portrait", objects: [] };
    expect(pageTemplateSchema.safeParse(custom).success).toBe(false);
    expect(pageTemplateSchema.safeParse({ ...custom, paperWidthMm: 210 }).success).toBe(false);
    expect(pageTemplateSchema.safeParse({ ...custom, paperWidthMm: 210, paperHeightMm: 500 }).success).toBe(true);
    expect(pageTemplateSchema.safeParse({ ...custom, paperWidthMm: 210, paperHeightMm: 2001 }).success).toBe(false);
    expect(pageTemplateSchema.safeParse({ paper: "A4", orientation: "portrait", objects: [], printMarginMm: 51 }).success).toBe(false);
    expect(pageTemplateSchema.safeParse({ paper: "A4", orientation: "portrait", objects: [], description: { x: 1, y: 2, cellSizeMm: 2 } }).success).toBe(false);
    expect(pageTemplateSchema.safeParse({ paper: "A4", orientation: "portrait", objects: [{ id: "a", kind: "blob" }] }).success).toBe(false);
  });

  it("its paper key is the shared objects' (`paperKeyOf`)", () => {
    expect(pageTemplatePaperKey({ paper: "A4", orientation: "portrait" })).toBe("A4-portrait");
    expect(pageTemplatePaperKey({ paper: "custom", paperWidthMm: 210.4, paperHeightMm: 500, orientation: "landscape" })).toBe("custom210x500-landscape");
  });
});

describe("a template reference (`templateRefSchema`, K8a)", () => {
  it("names a club row by uuid, an old row by its number, a built-in by its id", () => {
    expect(templateRefSchema.parse({ source: "club", id: "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b" }).source).toBe("club");
    expect(templateRefSchema.parse({ source: "legacy", id: "12" })).toEqual({ source: "legacy", id: "12" });
    expect(templateRefSchema.parse({ source: "builtin", id: "a3-landscape" })).toEqual({ source: "builtin", id: "a3-landscape" });
    for (const bad of [
      { source: "club", id: "12" }, { source: "legacy", id: "0" }, { source: "legacy", id: "1.5" }, { source: "legacy", id: 12 }, { source: "legacy", id: "9".repeat(19) },
      { source: "builtin", id: "a5-portrait" }, { source: "event", id: "1" }, { id: "a4-portrait" },
    ]) expect(templateRefSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe("an old club template read as a page template (`pageTemplateOfLegacy`, K8a)", () => {
  const settings = {
    printMarginMm: 5, mapFrame: frame,
    description: { visible: false, x: 150, y: 12, cellSizeMm: 7 },
    appearance: { purple: "#ff00ff", circleRadiusMm: 3, lineWidthMm: 0.5, numberHeightMm: 5 },
  };
  const old = { paper: "A4", paperWidthMm: null, paperHeightMm: null, orientation: "portrait", printScale: 7500, settings, objects: [text("logo")] };

  it("carries the paper, the objects, the frame, the margin and the block's spot and cell size", () => {
    expect(pageTemplateOfLegacy(old)).toEqual({
      paper: "A4", orientation: "portrait", objects: [text("logo")],
      description: { x: 150, y: 12, cellSizeMm: 7 }, mapFrame: frame, printMarginMm: 5,
    });
  });

  it("drops the scale, the sizes, the purple and whether the block is shown", () => {
    const t = pageTemplateOfLegacy(old)!;
    expect(JSON.stringify(t)).not.toMatch(/printScale|appearance|purple|visible|circleRadiusMm/);
  });

  it("a custom paper keeps its sizes; null sizes of a standard paper are left out", () => {
    const custom = pageTemplateOfLegacy({ ...old, paper: "custom", paperWidthMm: 210, paperHeightMm: 500 })!;
    expect(custom).toMatchObject({ paper: "custom", paperWidthMm: 210, paperHeightMm: 500 });
    expect("paperWidthMm" in pageTemplateOfLegacy(old)!).toBe(false);
  });

  it("an old white-out kind becomes a rectangle or a path with the fill", () => {
    const t = pageTemplateOfLegacy({ ...old, objects: [{ id: "w", kind: "whiteoutRect", anchor: "page", x: 1, y: 2, width: 3, height: 4 }] })!;
    expect(t.objects[0]).toMatchObject({ id: "w", kind: "rectangle", fillMode: "whiteout" });
  });

  it("a payload that does not parse is no template: never guessed at", () => {
    for (const bad of [
      null, undefined, "x", 12, [], {},
      { ...old, paper: "B4" },
      { ...old, settings: undefined },
      { ...old, settings: { ...settings, mapFrame: { x: 1 } } },
      { ...old, objects: [{ id: "m", kind: "text", anchor: "map", x: 1, y: 2, text: "t", fontSizeMm: 4, color: "#000000" }] },
      { ...old, paper: "custom" },
    ]) expect(pageTemplateOfLegacy(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("the built-in templates (`BUILTIN_PAGE_TEMPLATES`, Q7, K8a)", () => {
  it("are four: A4 and A3, portrait and landscape, each named and with an id a reference takes", () => {
    expect(BUILTIN_PAGE_TEMPLATES.map((b) => b.id)).toEqual(["a4-portrait", "a4-landscape", "a3-portrait", "a3-landscape"]);
    for (const b of BUILTIN_PAGE_TEMPLATES) {
      expect(templateRefSchema.safeParse({ source: "builtin", id: b.id }).success, b.id).toBe(true);
      expect(b.name.trim()).not.toBe("");
      expect(pageTemplatePaperKey(b.template).toLowerCase(), b.id).toBe(b.id);
    }
    expect(new Set(BUILTIN_PAGE_TEMPLATES.map((b) => b.name)).size).toBe(4);
  });

  it("each parses as a page template unchanged, and holds text with placeholders only", () => {
    for (const b of BUILTIN_PAGE_TEMPLATES) {
      expect(pageTemplateSchema.parse(b.template), b.id).toEqual(b.template);
      expect(b.template.objects.length, b.id).toBeGreaterThan(0);
      for (const o of b.template.objects) {
        expect(o.kind, `${b.id} ${o.id}`).toBe("text");
        if (o.kind === "text") expect(o.text, `${b.id} ${o.id}`).toMatch(/\{(event|course|scale|classes|date|length)\}/);
      }
      expect(new Set(b.template.objects.map((o) => o.id)).size, b.id).toBe(b.template.objects.length);
    }
  });

  it("each lays the page out whole: the frame inside the margin, every object on the page and clear of the frame, the block's spot inside the frame", () => {
    for (const b of BUILTIN_PAGE_TEMPLATES) {
      const t = b.template;
      const paper = getPaperDimensions(t.paper, t.orientation);
      const m = t.printMarginMm!, f = t.mapFrame!;
      expect(m, b.id).toBeGreaterThanOrEqual(3);
      expect(f.x, b.id).toBeGreaterThanOrEqual(m);
      expect(f.y, b.id).toBeGreaterThanOrEqual(m);
      expect(f.x + f.width, b.id).toBeLessThanOrEqual(paper.width - m + 1e-9);
      expect(f.y + f.height, b.id).toBeLessThanOrEqual(paper.height - m + 1e-9);
      for (const o of t.objects) {
        const box = courseMapObjectPageBounds(o);
        expect(box.x, `${b.id} ${o.id} left`).toBeGreaterThanOrEqual(m);
        expect(box.y, `${b.id} ${o.id} top`).toBeGreaterThanOrEqual(m);
        expect(box.x + box.width, `${b.id} ${o.id} right`).toBeLessThanOrEqual(paper.width - m + 1e-9);
        // The title strip is above the frame.
        expect(box.y + box.height, `${b.id} ${o.id} above the frame`).toBeLessThanOrEqual(f.y + 1e-9);
      }
      const d = t.description!;
      expect(d.x, b.id).toBeGreaterThanOrEqual(f.x);
      expect(d.y, b.id).toBeGreaterThanOrEqual(f.y);
      expect(d.x, b.id).toBeLessThan(f.x + f.width);
    }
  });
});

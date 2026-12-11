import { describe, expect, it } from "vitest";
import {
  applyPageTemplate,
  BUILTIN_PAGE_TEMPLATES,
  courseMapLayoutSchema,
  courseMapObjectPageBounds,
  defaultMapAppearance,
  pageTemplateOfSheet,
  type CourseMapLayout,
  getPaperDimensions,
  layoutOnPaper,
  standardDescriptionSpot,
  pageTemplateOfLegacy,
  sameLayoutOfParts,
  sharedAfterReplace,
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

// Slice K, K8b (docs/course-layout.md §9 "Loading a template", "Saving a map as a template"; research 11 §2
// decisions 4 to 6, §7 Q1, Q2, Q5, Q20): a template copied into a map's layout, and a map's page as a template.

describe("a template copied into a layout (`applyPageTemplate`, K8b)", () => {
  const own = text("own", 30, 30);
  const layout = (over: Partial<CourseMapLayout> = {}): CourseMapLayout => ({
    paper: "A4", orientation: "portrait", printScale: 7500, printMarginMm: 3,
    mapFrame: { x: 3, y: 3, width: 204, height: 291 },
    description: { visible: false, x: 150, y: 7, cellSizeMm: 5 },
    objects: [own],
    ...over,
  });
  const ids = () => { let n = 0; return () => `new-${++n}`; };
  const furniture: PageTemplate = { paper: "A4", orientation: "portrait", objects: [text("t1"), text("t2", 100, 10)] };
  const whole: PageTemplate = { ...furniture, description: { x: 160, y: 22, cellSizeMm: 7 }, mapFrame: frame, printMarginMm: 5 };

  it("add, as the map's own: the template's objects under the map's own, each with a new id, their bodies unchanged", () => {
    const { layout: out, placed } = applyPageTemplate(layout(), furniture, { mode: "add", place: "own", newId: ids() });
    expect(out.objects.map((o) => o.id)).toEqual(["new-1", "new-2", "own"]);
    expect(out.objects[0]).toEqual({ ...furniture.objects[0], id: "new-1" });
    expect(placed).toEqual(out.objects.slice(0, 2));
    // Loading the same template again adds a second copy: nothing remembers where an object came from (Q5).
    const again = applyPageTemplate(out, furniture, { mode: "add", place: "own", newId: () => "x" + out.objects.length });
    expect(again.layout.objects).toHaveLength(5);
  });

  it("replace, as the map's own: the template's objects alone", () => {
    const { layout: out } = applyPageTemplate(layout(), furniture, { mode: "replace", place: "own", newId: ids() });
    expect(out.objects.map((o) => o.id)).toEqual(["new-1", "new-2"]);
  });

  it("as a shared set: the layout gets none of the objects (add keeps its own, replace empties them); they are handed back", () => {
    const add = applyPageTemplate(layout(), furniture, { mode: "add", place: "shared", newId: ids() });
    expect(add.layout.objects).toEqual([own]);
    expect(add.placed.map((o) => o.id)).toEqual(["new-1", "new-2"]);
    const replace = applyPageTemplate(layout(), furniture, { mode: "replace", place: "shared", newId: ids() });
    expect(replace.layout.objects).toEqual([]);
    expect(replace.placed).toHaveLength(2);
  });

  it("a template without frame, margin and spot leaves them alone on the same paper (Q1)", () => {
    const before = layout();
    const { layout: out } = applyPageTemplate(before, furniture, { mode: "add", place: "own", newId: ids() });
    expect({ ...out, objects: [] }).toEqual({ ...before, objects: [] });
  });

  it("a template's frame, margin and spot are the map's after the load; the block stays hidden or shown as it was (Q20)", () => {
    for (const visible of [false, true]) {
      const { layout: out } = applyPageTemplate(layout({ description: { visible, x: 150, y: 7, cellSizeMm: 5 } }), whole, { mode: "add", place: "own", newId: ids() });
      expect(out.mapFrame).toEqual(frame);
      expect(out.printMarginMm).toBe(5);
      expect(out.description).toEqual({ visible, x: 160, y: 22, cellSizeMm: 7 });
    }
    // A spot without a cell size keeps the map's.
    const spot = applyPageTemplate(layout(), { ...furniture, description: { x: 1, y: 2 } }, { mode: "add", place: "own", newId: ids() }).layout;
    expect(spot.description).toEqual({ visible: false, x: 1, y: 2, cellSizeMm: 5 });
  });

  it("never touches the scale or the map's own overprint sizes", () => {
    const sized = layout({ appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } });
    const { layout: out } = applyPageTemplate(sized, { ...whole, paper: "A3", orientation: "landscape" }, { mode: "replace", place: "own", newId: ids() });
    expect(out.printScale).toBe(7500);
    expect(out.appearance).toEqual(sized.appearance);
    expect(applyPageTemplate(layout(), whole, { mode: "add", place: "own", newId: ids() }).layout).not.toHaveProperty("appearance");
  });

  it("another paper: the map takes the template's paper (Q2); without a frame and a spot they are the standard ones of the new page", () => {
    const { layout: out } = applyPageTemplate(layout(), { ...furniture, paper: "A3", orientation: "landscape" }, { mode: "add", place: "own", newId: ids() });
    expect(out).toMatchObject({ paper: "A3", orientation: "landscape", printMarginMm: 3 });
    expect(out.mapFrame).toEqual({ x: 3, y: 3, width: 414, height: 291 });
    // The standard spot: top right inside the margin; the size and the visibility are the map's.
    expect(out.description).toEqual({ visible: false, x: 420 - 3 - 48, y: 7, cellSizeMm: 5 });
    // With its own frame and spot those apply.
    const framed = applyPageTemplate(layout(), { ...whole, paper: "A3", orientation: "landscape" }, { mode: "add", place: "own", newId: ids() }).layout;
    expect(framed.mapFrame).toEqual(frame);
    expect(framed.description).toMatchObject({ x: 160, y: 22 });
  });

  it("a custom paper carries its sizes in and out; a margin that leaves no page gives a frame on the whole page, never a throw", () => {
    const custom: PageTemplate = { ...furniture, paper: "custom", paperWidthMm: 300, paperHeightMm: 500 };
    const to = applyPageTemplate(layout(), custom, { mode: "add", place: "own", newId: ids() }).layout;
    expect(to).toMatchObject({ paper: "custom", paperWidthMm: 300, paperHeightMm: 500 });
    expect(to.mapFrame).toEqual({ x: 3, y: 3, width: 294, height: 494 });
    const back = applyPageTemplate(to, furniture, { mode: "add", place: "own", newId: ids() }).layout;
    expect(back).not.toHaveProperty("paperWidthMm");
    expect(back).not.toHaveProperty("paperHeightMm");
    const tiny = applyPageTemplate(layout(), { ...furniture, paper: "custom", paperWidthMm: 40, paperHeightMm: 40, printMarginMm: 30 }, { mode: "add", place: "own", newId: ids() }).layout;
    expect(tiny.mapFrame).toEqual({ x: 0, y: 0, width: 40, height: 40 });
  });

  it("the result is a layout the schema takes, for every built-in onto every paper", () => {
    for (const b of BUILTIN_PAGE_TEMPLATES) {
      for (const start of [layout(), layout({ paper: "A3", orientation: "landscape", mapFrame: { x: 3, y: 3, width: 414, height: 291 } })]) {
        const { layout: out } = applyPageTemplate(start, b.template, { mode: "replace", place: "own", newId: ids() });
        expect(courseMapLayoutSchema.parse(out), b.id).toEqual(out);
      }
    }
  });
});

describe("a map's page as a template (`pageTemplateOfSheet`, K8b)", () => {
  const layout: CourseMapLayout = {
    paper: "A4", orientation: "landscape", printScale: 7500, printMarginMm: 4,
    mapFrame: { x: 4, y: 16, width: 289, height: 190 },
    description: { visible: false, x: 240, y: 18, cellSizeMm: 5 },
    appearance: { ...defaultMapAppearance, circleRadiusMm: 3 },
    objects: [text("own"), text("b")],
  };

  it("keeps the paper, the frame, the margin and the block's spot and size; drops the scale, the sizes and whether the block is shown", () => {
    const t = pageTemplateOfSheet(layout, []);
    expect(t).toEqual({
      paper: "A4", orientation: "landscape", objects: layout.objects,
      description: { x: 240, y: 18, cellSizeMm: 5 }, mapFrame: layout.mapFrame, printMarginMm: 4,
    });
    expect(pageTemplateSchema.parse(t)).toEqual(t);
  });

  it("the shared objects the map draws go in under its own, as they are drawn (Q11); an id used twice is made unique", () => {
    const t = pageTemplateOfSheet(layout, [text("s1"), text("own", 50, 50)]);
    expect(t.objects.map((o) => o.id)).toEqual(["s1", "own", "own-2", "b"]);
    expect(t.objects[1]).toMatchObject({ x: 50, y: 50 });
    expect(new Set(t.objects.map((o) => o.id)).size).toBe(4);
  });

  it("a legacy row's template objects are drawn under the shared ones: they are stored first (`under`)", () => {
    const t = pageTemplateOfSheet(layout, [text("s1"), text("s2")], 1);
    expect(t.objects.map((o) => o.id)).toEqual(["own", "s1", "s2", "b"]);
    expect(pageTemplateOfSheet(layout, [text("s1")], 2).objects.map((o) => o.id)).toEqual(["own", "b", "s1"]);
  });

  it("a custom paper keeps its sizes; a template saved and loaded onto its own map changes nothing but the ids", () => {
    const custom: CourseMapLayout = { ...layout, paper: "custom", paperWidthMm: 300, paperHeightMm: 200 };
    expect(pageTemplateOfSheet(custom, [])).toMatchObject({ paper: "custom", paperWidthMm: 300, paperHeightMm: 200 });
    const round = applyPageTemplate(layout, pageTemplateOfSheet(layout, []), { mode: "replace", place: "own", newId: (() => { let n = 0; return () => `n${++n}`; })() }).layout;
    expect({ ...round, objects: round.objects.map((o) => ({ ...o, id: "" })) }).toEqual({ ...layout, objects: layout.objects.map((o) => ({ ...o, id: "" })) });
  });
});

// Slice K, K7a (docs/course-layout.md §2 "Paper"): a map changes its own paper.
describe("a layout on another paper (`layoutOnPaper`, K7a)", () => {
  const layout: CourseMapLayout = courseMapLayoutSchema.parse({
    paper: "A4", orientation: "portrait", printScale: 7500, printMarginMm: 5,
    mapFrame: { x: 10, y: 30, width: 190, height: 250 }, description: { visible: false, x: 20, y: 40, cellSizeMm: 5 },
    objects: [text("a", 180, 280)],
  });

  it("the same paper and orientation gives the layout itself", () => {
    expect(layoutOnPaper(layout, { paper: "A4", orientation: "portrait" })).toBe(layout);
    const custom = { ...layout, paper: "custom" as const, paperWidthMm: 300, paperHeightMm: 200 };
    expect(layoutOnPaper(custom, { paper: "custom", orientation: "portrait", paperWidthMm: 300, paperHeightMm: 200 })).toBe(custom);
  });

  it("another paper: the frame is the standard one inside the margin, the block is on the standard spot; the rest stays", () => {
    const a3 = layoutOnPaper(layout, { paper: "A3", orientation: "landscape" });
    const page = getPaperDimensions("A3", "landscape");
    expect(a3).toEqual({
      ...layout, paper: "A3", orientation: "landscape",
      mapFrame: { x: 5, y: 5, width: page.width - 10, height: page.height - 10 },
      description: { visible: false, ...standardDescriptionSpot(page, 5), cellSizeMm: 5 },
    });
    // The objects are where they were: one off the new page is the map's validation issue, not moved here.
    expect(a3.objects).toBe(layout.objects);
    expect(courseMapLayoutSchema.parse(a3)).toEqual(a3);
  });

  it("turning the page is a paper change too", () => {
    const turned = layoutOnPaper(layout, { paper: "A4", orientation: "landscape" });
    expect(turned.mapFrame).toEqual({ x: 5, y: 5, width: 287, height: 200 });
    expect(turned.description).toMatchObject({ x: 297 - 5 - 48, y: 9 });
  });

  it("a custom paper carries its sizes in; a standard paper drops them; a layout without sizes of its own stays without", () => {
    const custom = layoutOnPaper(layout, { paper: "custom", orientation: "landscape", paperWidthMm: 300, paperHeightMm: 200 });
    expect(custom).toMatchObject({ paper: "custom", paperWidthMm: 300, paperHeightMm: 200, mapFrame: { x: 5, y: 5, width: 290, height: 190 } });
    const back = layoutOnPaper(custom, { paper: "A5", orientation: "portrait" });
    expect(back).not.toHaveProperty("paperWidthMm");
    expect(back).not.toHaveProperty("paperHeightMm");
    expect(courseMapLayoutSchema.parse(back)).toEqual(back);
    expect(back).not.toHaveProperty("appearance");
    // A margin that leaves no page: the whole page, never a throw.
    expect(layoutOnPaper({ ...layout, printMarginMm: 200 }, { paper: "A5", orientation: "portrait" }).mapFrame).toEqual({ x: 0, y: 0, width: 148, height: 210 });
  });
});

describe("the same layout of a course's other parts (`sameLayoutOfParts`, Q10, K9a)", () => {
  const row = (seq: number, sectionIndex: number, sortOrder = 0) => ({ seq, sectionIndex, sortOrder });
  const seqs = (rows: { seq: number }[]) => rows.map((r) => r.seq);

  it("a course of one part has no other part", () => {
    expect(sameLayoutOfParts([row(1, 0)], row(1, 0))).toEqual([]);
    // A second layout of the same part is not another part.
    expect(sameLayoutOfParts([row(1, 0), row(2, 0, 1)], row(1, 0))).toEqual([]);
  });

  it("two and three parts: the other parts' maps, whichever part is named", () => {
    const course = [row(1, 0), row(2, 1), row(3, 2)];
    expect(seqs(sameLayoutOfParts(course, row(1, 0)))).toEqual([2, 3]);
    expect(seqs(sameLayoutOfParts(course, row(2, 1)))).toEqual([1, 3]);
    expect(sameLayoutOfParts(course, row(2, 1))[0]).toBe(course[0]);
  });

  it("second layouts are paired by their place in each part: by sort order, then seq, however the rows are given", () => {
    // Part 0: maps 1 and 4 (a second layout); part 1: maps 2 and 3, where 3 is sorted first.
    const course = [row(4, 0, 1), row(2, 1, 1), row(1, 0, 0), row(3, 1, 0)];
    expect(seqs(sameLayoutOfParts(course, row(1, 0)))).toEqual([3]);
    expect(seqs(sameLayoutOfParts(course, row(4, 0)))).toEqual([2]);
    expect(seqs(sameLayoutOfParts(course, row(2, 1)))).toEqual([4]);
    // The same sort order: the lower seq is first.
    expect(seqs(sameLayoutOfParts([row(1, 0), row(5, 0), row(2, 1), row(6, 1)], row(5, 0)))).toEqual([6]);
  });

  it("unequal numbers of layouts: a part without a map at that place is left out", () => {
    const course = [row(1, 0, 0), row(4, 0, 1), row(2, 1, 0), row(3, 2, 0), row(5, 2, 1)];
    expect(seqs(sameLayoutOfParts(course, row(4, 0)))).toEqual([5]);
    expect(seqs(sameLayoutOfParts(course, row(1, 0)))).toEqual([2, 3]);
  });

  it("a map that is not one of the rows (a class's map, All controls) has no parts", () => {
    expect(sameLayoutOfParts([row(1, 0), row(2, 1)], row(9, 0))).toEqual([]);
    expect(sameLayoutOfParts([], row(9, 0))).toEqual([]);
  });
});

describe("a shared page object under a Replace load (`sharedAfterReplace`, K15b)", () => {
  // The event's live root courses in seq order, as the server reads them (uuids) and as the page names them (public ids).
  const live = ["a", "b", "c"];

  describe("onto all courses: the rule of K8b, unchanged", () => {
    it("an object for all courses, or for some, leaves the courses: deleted", () => {
      expect(sharedAfterReplace({ courses: "all" }, "all", live)).toEqual({ is: "deleted" });
      expect(sharedAfterReplace({ courses: ["b"] }, "all", live)).toEqual({ is: "deleted" });
      // A list that names only a removed course is a list all the same.
      expect(sharedAfterReplace({ courses: ["gone"] }, "all", live)).toEqual({ is: "deleted" });
    });

    it("one that All controls or the setter maps draw keeps its row with no course", () => {
      expect(sharedAfterReplace({ courses: "all", allControls: true }, "all", live)).toEqual({ is: "offCourses", scope: { courses: [], allControls: true } });
      expect(sharedAfterReplace({ courses: ["a", "c"], setter: true }, "all", live)).toEqual({ is: "offCourses", scope: { courses: [], setter: true } });
    });

    it("one that is on no course already is not touched", () => {
      expect(sharedAfterReplace({ courses: [], allControls: true }, "all", live)).toEqual({ is: "untouched" });
      expect(sharedAfterReplace({ courses: [] }, "all", live)).toEqual({ is: "untouched" });
    });
  });

  describe("onto ticked courses", () => {
    it("an object for all courses becomes one for the courses that are not ticked, in the order of `live`", () => {
      expect(sharedAfterReplace({ courses: "all" }, ["b"], live)).toEqual({ is: "narrowed", scope: { courses: ["a", "c"] } });
      expect(sharedAfterReplace({ courses: "all" }, ["c", "a"], live)).toEqual({ is: "narrowed", scope: { courses: ["b"] } });
      // The flags are never changed.
      expect(sharedAfterReplace({ courses: "all", allControls: true, setter: true }, ["a"], live)).toEqual({
        is: "narrowed",
        scope: { courses: ["b", "c"], allControls: true, setter: true },
      });
    });

    it("an object for all courses when every live course is ticked: as onto all courses", () => {
      expect(sharedAfterReplace({ courses: "all" }, ["c", "b", "a"], live)).toEqual({ is: "deleted" });
      expect(sharedAfterReplace({ courses: "all", setter: true }, ["a", "b", "c"], live)).toEqual({ is: "offCourses", scope: { courses: [], setter: true } });
    });

    it("a list that names no ticked course is not touched", () => {
      expect(sharedAfterReplace({ courses: ["a"] }, ["b", "c"], live)).toEqual({ is: "untouched" });
      expect(sharedAfterReplace({ courses: [], allControls: true }, ["b"], live)).toEqual({ is: "untouched" });
      expect(sharedAfterReplace({ courses: ["gone"] }, ["a", "b", "c"], live)).toEqual({ is: "untouched" });
    });

    it("a list that names a ticked course loses the ticked ones and keeps the others in their order", () => {
      expect(sharedAfterReplace({ courses: ["c", "a", "b"] }, ["a"], live)).toEqual({ is: "narrowed", scope: { courses: ["c", "b"] } });
      // A removed course's id stays in the list while a live course is left in it.
      expect(sharedAfterReplace({ courses: ["gone", "a", "b"], allControls: true }, ["a"], live)).toEqual({
        is: "narrowed",
        scope: { courses: ["gone", "b"], allControls: true },
      });
    });

    it("a list left without a live course: deleted, or kept with no course for All controls and the setter maps", () => {
      expect(sharedAfterReplace({ courses: ["a", "b"] }, ["a", "b"], live)).toEqual({ is: "deleted" });
      expect(sharedAfterReplace({ courses: ["a"], setter: true }, ["a", "c"], live)).toEqual({ is: "offCourses", scope: { courses: [], setter: true } });
      // Only a removed course is left beside the ticked one: no map draws the object on a course any more.
      expect(sharedAfterReplace({ courses: ["gone", "a"] }, ["a"], live)).toEqual({ is: "deleted" });
      expect(sharedAfterReplace({ courses: ["gone", "a"], allControls: true }, ["a"], live)).toEqual({ is: "offCourses", scope: { courses: [], allControls: true } });
    });

    it("reads public ids as it reads uuids", () => {
      expect(sharedAfterReplace({ courses: "all" }, [2], [1, 2, 3])).toEqual({ is: "narrowed", scope: { courses: [1, 3] } });
      expect(sharedAfterReplace({ courses: [3, 1] }, [1, 3], [1, 2, 3])).toEqual({ is: "deleted" });
      expect(sharedAfterReplace({ courses: [2] }, [1], [1, 2, 3])).toEqual({ is: "untouched" });
    });

    it("does not change the scope it is given", () => {
      const scope = { courses: ["a", "b"], setter: true as const };
      sharedAfterReplace(scope, ["a"], live);
      expect(scope).toEqual({ courses: ["a", "b"], setter: true });
    });
  });
});

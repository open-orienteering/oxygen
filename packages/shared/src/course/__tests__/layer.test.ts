/** `courseLayer()` through `symbolise` with a document (course-layer.md §1, §3). */

import { describe, expect, it } from "vitest";
import { bandOpacity, courseLayer, courseRenderInput, legLine } from "../layer.js";
import { courseObjectBodySchema } from "../objects.js";
import { knockoutCutouts } from "../cutouts.js";
import { courseDocumentContext } from "../context.js";
import { SITES, layerInput, linear, site, sprintContext } from "./helpers.js";
import { materialiseLibrary } from "../../symbol-library/index.js";
import { symbolise } from "../../render/symbolise.js";
import { makePath } from "../../render/pass-stream.js";
import { flattenRings, pointInRings } from "../../render/geometry.js";
import { liberation } from "../../render/__tests__/fonts.js";
import type { RenderObject } from "../../render/symbolise.js";
import type { CourseLayerObject } from "../objects.js";
import type { CourseLegProps } from "../types.js";

/** A tiny ISOM "document": a 516 power line (black) across the first leg, resolved on the palette stack. */
function isomDocument(): { objects: RenderObject[]; symbols: ReturnType<typeof materialiseLibrary>["symbols"] } {
  const lib = materialiseLibrary("ISOM2017-2");
  const i = lib.library.entries.findIndex((e) => e.id === "ISOM2017-2:516");
  return { symbols: [lib.symbols[i]], objects: [{ symbolIdx: 0, path: makePath([25000, 0, 25000, 20000]) }] };
}

const fonts = () => [liberation().sans];
const colourId = (layer: ReturnType<typeof courseLayer>, i: number) => layer.colours[i].paletteIds?.[0] ?? layer.colours[i].id;

describe("courseLayer + courseRenderInput → one symbolise call", () => {
  it("J4: a 50 % white-out's fill pass and a 30° text's passes carry opacity; the text's glyphs turn −30°", () => {
    const objects: CourseLayerObject[] = [
      { id: 1, kind: "whiteout", geometry: [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }, { x: 5, y: 15 }], props: { opacity: 0.5, blend: "multiply" } },
      { id: 2, kind: "text", geometry: [{ x: 20, y: 20 }], props: { text: "Lucka", fontSizeMm: 3, opacity: 0.4, rotationDeg: 30 } },
    ];
    const layer = courseLayer(layerInput({ objects }));
    const input = courseRenderInput(isomDocument(), layer);
    const { stream } = symbolise({ ...input, fonts: fonts() });
    const passesOf = (id: string) => {
      const k = layer.objects.findIndex((o) => o.ref.id === id) + input.courseObjectOffset;
      return stream.passes.filter((_, j) => stream.objectIdx[j] === k);
    };
    const white = passesOf("course-object:1");
    expect(white.map((p) => p.kind)).toEqual(["fill"]);
    expect(white[0]).toMatchObject({ opacity: 0.5, blend: "multiply" });
    const text = passesOf("course-object:2");
    expect(text.length).toBeGreaterThan(0);
    for (const p of text) {
      expect(p.opacity).toBe(0.4);
      if (p.kind === "text") expect([...p.angles!].every((a) => Math.abs(a + 30) < 1e-4)).toBe(true);
    }
  });

  it("controlNames (§3.5): the 704 objects carry \"<code> - <name>\" and symbolise warning-free, a non-ASCII name included", () => {
    const sites = SITES.map((x) => (x.id === "31" ? { ...x, name: "Å" } : x.id === "32" ? { ...x, name: "K" } : x));
    const numbers = (controlNames?: boolean) => {
      const layer = courseLayer(layerInput({ sites, structure: null, viewOptions: { allControls: true, ...(controlNames ? { controlNames } : {}) } }));
      return { layer, texts: layer.objects.filter((o) => o.ref.kind === "number").map((o) => o.text).sort() };
    };
    const on = numbers(true);
    expect(on.texts).toEqual(["31 - Å", "32 - K", "33", "99"]);
    const { warnings } = symbolise({ ...courseRenderInput(isomDocument(), on.layer), fonts: fonts() });
    expect(warnings).toEqual([]);
    expect(numbers().texts).toEqual(["31", "32", "33", "99"]);
  });

  it("draws warning-free, lower purple under black, numbers upper purple (ISOM, user decision 2026-10-24)", () => {
    const layer = courseLayer(layerInput());
    const input = courseRenderInput(isomDocument(), layer);
    const { stream, warnings } = symbolise({ ...input, fonts: fonts() });
    expect(warnings).toEqual([]);
    expect(layer.warnings).toEqual([]);
    const colours = stream.passes.map((p) => colourId(layer, p.colour));
    // The document's black was re-indexed onto the completed stack.
    expect(colours).toContain("black100");
    const lastLower = colours.lastIndexOf("purple-lower");
    expect(lastLower).toBeLessThan(colours.indexOf("black100"));
    const text = stream.passes.filter((p) => p.kind === "text");
    expect(text).toHaveLength(3);
    expect(text.every((p) => colourId(layer, p.colour) === "purple-upper")).toBe(true);
    for (const p of stream.passes) expect(p.colour).toBeLessThan(layer.colours.length);
    // Course objects follow the document's: pass objectIdx ≥ the offset for course symbols.
    stream.passes.forEach((p, k) => {
      if (input.symbols[stream.symbolIdx[k]].id.startsWith("ISOM2017-2:516")) expect(stream.objectIdx[k]).toBe(0);
      else expect(stream.objectIdx[k]).toBeGreaterThanOrEqual(input.courseObjectOffset);
    });
  });

  it("emits a turned start, gapped circles as open arcs, one stroke per leg piece", () => {
    const layer = courseLayer(layerInput({ cutFeatures: [{ x: 42.5, y: 10 }] }));
    const start = layer.objects.find((o) => o.ref.kind === "site" && o.ref.id === "S")!;
    expect(start.angleDeg).toBeCloseTo(-90, 9);
    const arcs = layer.objects.filter((o) => o.ref.kind === "site" && o.ref.id === "31");
    expect(arcs).toHaveLength(1);
    expect(arcs[0].path.closed).toBe(false);
    expect(layer.objects.filter((o) => o.ref.kind === "site" && o.ref.id === "32")[0].path.closed).toBe(true);
    expect(layer.objects.filter((o) => o.ref.kind === "leg")).toHaveLength(4);
  });

  it("auto cuts off: the same objects as without cut features (one rule for the layer and the artifact)", () => {
    const off = courseLayer(layerInput({ cutFeatures: [{ x: 42.5, y: 10 }, { x: 25, y: 10.2 }], viewOptions: { autoCuts: false } }));
    const none = courseLayer(layerInput({ viewOptions: { autoCuts: false } }));
    expect(off.objects).toEqual(none.objects);
    expect(off.objects.filter((o) => o.ref.kind === "site" && o.ref.id === "31")[0].path.closed).toBe(true);
    const on = courseLayer(layerInput({ cutFeatures: [{ x: 42.5, y: 10 }, { x: 25, y: 10.2 }] }));
    expect(on.objects).not.toEqual(off.objects);
  });

  it("knockout numbers: an upper-white halo pass below the upper-purple text", () => {
    const layer = courseLayer(layerInput({ appearance: { numberStyle: "knockout" } }));
    const { stream } = symbolise({ ...courseRenderInput(isomDocument(), layer), fonts: fonts() });
    const text = stream.passes.map((p, k) => ({ p, k })).filter(({ p }) => p.kind === "text");
    const halo = text.filter(({ p }) => p.kind === "text" && p.haloWidthUm);
    expect(halo.map(({ p }) => colourId(layer, p.colour))).toEqual(["white-upper", "white-upper", "white-upper"]);
    expect(Math.max(...halo.map(({ k }) => k))).toBeLessThan(Math.min(...text.filter(({ p }) => p.kind === "text" && !p.haloWidthUm).map(({ k }) => k)));
  });

  it("sprint documents: 6 mm circles, numbers upper purple, the stack gains only the graphics row (J5)", () => {
    const layer = courseLayer(layerInput({ document: sprintContext() }));
    const upper = layer.colours.findIndex((c) => c.paletteIds?.includes("purple-upper"));
    expect(layer.colours[upper - 1].id).toBe("course:graphics");
    expect(layer.remap!.every((n, i) => n === (i < upper - 1 ? i : i + 1))).toBe(true);
    const circle = layer.objects.find((o) => o.ref.kind === "site" && o.ref.id === "32")!;
    expect(Math.max(...Array.from(circle.path.coords).filter((_, i) => i % 2 === 1))).toBe(40000 + 3000);
    const number = layer.symbols[layer.objects.find((o) => o.ref.kind === "number")!.symbolIdx];
    expect(number.type === "text" && colourId(layer, number.colour)).toBe("purple-upper");
  });
});

describe("leg styles (§10.1, F1)", () => {
  const styled = () =>
    courseLayer(layerInput({
      structure: linear(undefined, {
        items: [{ siteId: "S" }, { siteId: "31", leg: { style: "marked_route", bends: [{ x: 25, y: 20 }] } }, { siteId: "32", leg: { style: "none" } }, { siteId: "33" }],
      }),
    }));

  it("a marked route draws 707 through its bends: upper purple, dashed, over black", () => {
    const layer = styled();
    const route = layer.objects.filter((o) => o.ref.kind === "leg" && o.ref.id === "c1:0");
    expect(route).toHaveLength(1);
    expect(layer.symbols[route[0].symbolIdx].id).toContain("707");
    // The bend is a vertex of the drawn path.
    const c = route[0].path.coords;
    expect([...c].some((v, i) => i % 2 === 0 && v === 25000 && c[i + 1] === 20000)).toBe(true);
    expect(layer.symbols[layer.objects.find((o) => o.ref.kind === "leg" && o.ref.id === "c1:2")!.symbolIdx].id).toContain("705");

    const input = courseRenderInput(isomDocument(), layer);
    const { stream } = symbolise({ ...input, fonts: fonts() });
    const routeIdx = layer.objects.indexOf(route[0]) + input.courseObjectOffset;
    const passes = stream.passes.map((p, k) => ({ p, k })).filter(({ k }) => stream.objectIdx[k] === routeIdx);
    expect(passes.length).toBeGreaterThan(0);
    expect(passes.every(({ p }) => colourId(layer, p.colour) === "purple-upper")).toBe(true);
    const slices = passes.reduce((n, { p }) => n + (p.kind === "stroke" ? (p.slices?.length ?? 1) : 0), 0);
    expect(slices).toBeGreaterThan(3);
    const colours = stream.passes.map((p) => colourId(layer, p.colour));
    expect(Math.min(...passes.map(({ k }) => k))).toBeGreaterThan(colours.lastIndexOf("black100"));
  });

  it("a none leg draws nothing; its number and the others' are unchanged", () => {
    const layer = styled();
    expect(layer.objects.filter((o) => o.ref.kind === "leg" && o.ref.id === "c1:1")).toEqual([]);
    expect(layer.derivation.courses[0].legs[1].pieces.length).toBeGreaterThan(0);
    expect(layer.derivation.sites.find((s) => s.id === "32")!.label!.text).toBe("2");
    expect(layer.objects.filter((o) => o.ref.kind === "number").map((o) => o.text)).toEqual(["1", "2", "3"]);
  });
});

describe("variation tints (§12.7, F7)", () => {
  // The spine S → 31 → 33 → F with a none leg across the group, and the alternatives as tinted branches.
  const structures = () => [
    linear(["S", "31", "33", "F"], { id: "c1", items: [{ siteId: "S" }, { siteId: "31" }, { siteId: "33", leg: { style: "none" } }, { siteId: "F" }] }),
    { ...linear(["31", "32", "33"]), id: "c1:g:A", tint: "A" },
    { ...linear(["31", "33"]), id: "c1:g:B", tint: "B" },
  ];
  const legSymbol = (layer: ReturnType<typeof courseLayer>, id: string) =>
    layer.symbols[layer.objects.find((o) => o.ref.kind === "leg" && o.ref.id === id)!.symbolIdx];

  it("with allVariations, each tint has its row on top and the tinted courses' legs and own circles use it", () => {
    const layer = courseLayer(layerInput({ structure: structures(), viewOptions: { allVariations: true } }));
    const ids = layer.colours.map((c) => c.id);
    expect(ids.slice(-2)).toEqual(["course-tint:A", "course-tint:B"]);
    expect(layer.colours.at(-1)!.cmyk).not.toEqual(layer.colours.at(-2)!.cmyk);
    const a = legSymbol(layer, "c1:g:A:0"), b = legSymbol(layer, "c1:g:B:0");
    expect(a.type === "line" && colourId(layer, a.main!.colour)).toBe("course-tint:A");
    expect(b.type === "line" && colourId(layer, b.main!.colour)).toBe("course-tint:B");
    expect(legSymbol(layer, "c1:0").id).not.toContain("tint");
    // 32 is visited by A alone: tinted; 31 by the spine too: plain purple.
    const circleOf = (id: string) => layer.symbols[layer.objects.find((o) => o.ref.kind === "site" && o.ref.id === id)!.symbolIdx];
    const c32 = circleOf("32");
    expect(c32.type === "line" && colourId(layer, c32.main!.colour)).toBe("course-tint:A");
    expect(circleOf("31").id).not.toContain("tint");
  });

  it("without the option a tint is ignored: the layer equals the untinted structures'", () => {
    const tinted = courseLayer(layerInput({ structure: structures() }));
    const plain = courseLayer(layerInput({ structure: structures().map(({ tint: _t, ...s }) => s) }));
    expect(tinted).toEqual(plain);
    expect(tinted.colours.some((c) => c.id.startsWith("course-tint:"))).toBe(false);
  });

  it("the tint rows stay below a toner saver's white", () => {
    const toner = { id: "t", kind: "toner_saver", geometry: [{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 90 }], props: { marginMm: 5 } } as unknown as CourseLayerObject;
    const window = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const layer = courseLayer(layerInput({ structure: structures(), objects: [toner], viewOptions: { allVariations: true, window } }));
    expect(layer.colours.map((c) => c.id).slice(-3)).toEqual(["course-tint:A", "course-tint:B", "course:toner-saver-white"]);
  });
});

describe("crossings and map-issue points (§10.3, F4)", () => {
  const P = site("P", "crossing_point", 25, 10);
  const MI = site("MI", "map_issue", 50, 60);
  const sites = [site("S", "start", 10, 10), site("31", "control", 40, 10), site("32", "control", 60, 40), P, MI];
  const layerOf = (crossing: CourseLegProps["crossing"], over: Parameters<typeof layerInput>[0] = {}) =>
    courseLayer(layerInput({ sites, structure: linear(undefined, { items: [{ siteId: "S" }, { siteId: "31", leg: { crossing } }, { siteId: "32" }] }), ...over }));
  const siteObjects = (layer: ReturnType<typeof courseLayer>, id: string) => layer.objects.filter((o) => o.ref.kind === "site" && o.ref.id === id);
  const xs = (o: { path: { coords: ArrayLike<number> } }) => Array.from(o.path.coords).filter((_, i) => i % 2 === 0);
  const ys = (o: { path: { coords: ArrayLike<number> } }) => Array.from(o.path.coords).filter((_, i) => i % 2 === 1);

  it("ISOM: one 710 line along the leg over the body length, lower purple, under black's top", () => {
    const layer = layerOf({ controlId: "P" });
    const [o] = siteObjects(layer, "P");
    expect(layer.symbols[o.symbolIdx].id).toBe("ISOM2017-2:710");
    // Due east, 3.0 mm centred on the site.
    expect(xs(o)).toEqual([23500, 26500]);
    expect(ys(o)).toEqual([10000, 10000]);
    const section = siteObjects(layerOf({ controlId: "P", section: true }), "P")[0];
    expect(xs(section)).toEqual([22000, 28000]);
    const input = courseRenderInput(isomDocument(), layer);
    const { stream } = symbolise({ ...input, fonts: fonts() });
    const k = layer.objects.indexOf(o) + input.courseObjectOffset;
    const passes = stream.passes.filter((_, j) => stream.objectIdx[j] === k);
    expect(passes.length).toBeGreaterThan(0);
    expect(passes.every((p) => colourId(layer, p.colour) === "purple-lower")).toBe(true);
  });

  it("ISSprOM: 710.1 turned along the leg; a section is two 710.2 lines in upper purple", () => {
    const sprint = { document: sprintContext() };
    const [pt] = siteObjects(layerOf({ controlId: "P" }, sprint), "P");
    const layer = layerOf({ controlId: "P" }, sprint);
    expect(layer.symbols[pt.symbolIdx].id).toBe("ISSprOM2019-2:710.1");
    expect(pt.angleDeg).toBeCloseTo(0, 9);
    const sec = siteObjects(layerOf({ controlId: "P", section: true }, sprint), "P");
    expect(sec).toHaveLength(2);
    const secLayer = layerOf({ controlId: "P", section: true }, sprint);
    expect(sec.every((o) => secLayer.symbols[o.symbolIdx].id === "ISSprOM2019-2:710.2")).toBe(true);
    expect(ys(sec[0])).toEqual([10750, 10750]);
    // The second runs the other way, so its ends curve outwards too.
    expect(ys(sec[1])).toEqual([9250, 9250]);
    expect(xs(sec[1])).toEqual([28000, 22000]);
  });

  it("702 only with setter marks; the leg draws through the crossing in one piece", () => {
    expect(siteObjects(layerOf({ controlId: "P" }), "MI")).toEqual([]);
    const marked = layerOf({ controlId: "P" }, { viewOptions: { setterMarks: true } });
    const [mi] = siteObjects(marked, "MI");
    expect(marked.symbols[mi.symbolIdx].id).toBe("ISOM2017-2:702");
    expect(mi.angleDeg).toBeUndefined();
    const legs = marked.objects.filter((o) => o.ref.kind === "leg" && o.ref.id === "c1:0");
    expect(legs).toHaveLength(1);
    // No number for a crossing or a map-issue point.
    expect(marked.objects.filter((o) => o.ref.kind === "number").map((o) => o.ref.id)).toEqual(["31", "32"]);
  });
});

describe("filter regions (map-rendering §4.11)", () => {
  const square = [{ x: 20, y: -5 }, { x: 30, y: -5 }, { x: 30, y: 25 }, { x: 20, y: 25 }];
  const hole = [{ x: 24, y: 0 }, { x: 26, y: 0 }, { x: 26, y: 2 }];
  it("rings in mm become one closed µm path with hole flags; document colours move onto the completed stack", () => {
    const layer = courseLayer(layerInput({ regions: [{ rings: [square, hole], mode: "clip", symbols: { colours: [0, 20] }, invert: true }] }));
    expect(layer.remap).not.toBeNull();
    const [r] = layer.regions;
    expect(r.path.closed).toBe(true);
    expect(Array.from(r.path.coords.slice(0, 4))).toEqual([20000, -5000, 30000, -5000]);
    expect(Array.from(r.path.flags)).toEqual([0, 0, 0, 0, 16, 0, 0]);
    expect(r).toMatchObject({ mode: "clip", invert: true, symbols: { colours: [layer.remap![0], layer.remap![20]] } });
  });
  it("hide removes the document's 516 under the region but never the course over it", () => {
    const layer = courseLayer(layerInput({ regions: [{ rings: [square], mode: "hide", symbols: "all" }] }));
    const input = courseRenderInput(isomDocument(), layer);
    expect(input.regionObjectLimit).toBe(1);
    const plain = symbolise({ ...courseRenderInput(isomDocument(), courseLayer(layerInput())), fonts: fonts() });
    const { stream, hidden, warnings } = symbolise({ ...input, fonts: fonts() });
    expect(warnings).toEqual([]);
    expect(hidden).toEqual([0]);
    expect(stream.objectIdx.includes(0)).toBe(false);
    expect(stream.passes.length).toBe(plain.stream.passes.filter((_, k) => plain.stream.objectIdx[k] !== 0).length);
  });
  it("a stored filter_region course object (§8.3) acts exactly like the explicit region, after the explicit ones", () => {
    const stored: CourseLayerObject = { id: 4, kind: "filter_region", geometry: square, props: { mode: "hide", symbols: "all" } };
    const layer = courseLayer(layerInput({ objects: [stored] }));
    const explicit = courseLayer(layerInput({ regions: [{ rings: [square], mode: "hide", symbols: "all" }] }));
    expect(layer.regions).toEqual(explicit.regions);
    expect(layer.objects.filter((o) => o.ref.kind === "object")).toEqual([]);
    const { hidden } = symbolise({ ...courseRenderInput(isomDocument(), layer), fonts: fonts() });
    expect(hidden).toEqual([0]);
    const both = courseLayer(layerInput({ objects: [stored], regions: [{ rings: [square, hole], mode: "clip", symbols: "all" }] }));
    expect(both.regions.map((r) => r.mode)).toEqual(["clip", "hide"]);
  });
});

describe("corridors (§10.2, F2)", () => {
  // S (10, 10) → 31 (40, 10) at 1:15 000: 60 m = 4 mm, the edge at y = 8 / 12, the band to 5 / 15.
  const corridor = { widthM: 60, edge: true, whiteMm: 3, whiteOpacity: 1 };
  const withLeg = (leg: CourseLegProps, over: Parameters<typeof layerInput>[0] = {}) =>
    courseLayer(layerInput({ structure: linear(undefined, { items: [{ siteId: "S" }, { siteId: "31", leg }, { siteId: "32" }] }), ...over }));
  const far = [{ x: 80, y: 80 }, { x: 90, y: 80 }, { x: 90, y: 90 }];

  it("J13: below opacity 1 the band is one translucent white fill, not a clip; the minimum wins; 0 draws no band", () => {
    const opaque = withLeg({ corridor });
    const half = withLeg({ corridor: { ...corridor, whiteOpacity: 0.5 } });
    expect(half.regions).toHaveLength(0);
    const fills = half.objects.filter((o) => o.ref?.kind === "corridor" && o.ref.id === "band");
    expect(fills).toHaveLength(1);
    expect(fills[0].opacity).toBe(0.5);
    expect(half.symbols[fills[0].symbolIdx].id).toBe("course:whiteout");
    expect(flattenRings(fills[0].path)).toEqual(flattenRings(opaque.regions.at(-1)!.path));
    // Opaque: as before, no band object and the same symbols.
    expect(opaque.objects.some((o) => o.ref?.kind === "corridor" && o.ref.id === "band")).toBe(false);
    expect(half.symbols).toEqual(opaque.symbols);
    // What rounds to 1 is opaque; 0 draws neither a clip nor a fill.
    expect(withLeg({ corridor: { ...corridor, whiteOpacity: 0.99996 } }).regions.at(-1)!.mode).toBe("clip");
    const none = withLeg({ corridor: { ...corridor, whiteOpacity: 0 } });
    expect(none.regions).toHaveLength(0);
    expect(none.objects.some((o) => o.ref?.kind === "corridor" && o.ref.id === "band")).toBe(false);
  });

  it("J13: bandOpacity is the minimum over legs with a white band; a leg without one does not count", () => {
    const leg = (whiteOpacity: number, whiteMm = 3, points = [{ x: 0, y: 0 }, { x: 10, y: 0 }]) => ({ from: "a", to: "b", points, style: "line" as const, gaps: [], pieces: [], corridor: { widthMm: 4, whiteMm, edge: true, ...(whiteOpacity < 1 ? { whiteOpacity } : {}) } });
    const course = (legs: ReturnType<typeof leg>[]) => ({ id: "c", orderMode: "ordered" as const, sequence: [], legs });
    expect(bandOpacity([course([leg(1), leg(0.6)]), course([leg(0.5)])])).toBe(0.5);
    expect(bandOpacity([course([leg(1), leg(0.2, 0)])])).toBe(1);
    // A leg of one point makes no band run: it does not count either.
    expect(bandOpacity([course([leg(1), leg(0.2, 3, [{ x: 0, y: 0 }])])])).toBe(1);
    expect(bandOpacity([])).toBe(1);
  });

  it("the band is one clip region of every symbol, after the explicit and the stored regions", () => {
    const stored: CourseLayerObject = { id: 4, kind: "filter_region", geometry: far, props: { mode: "hide", symbols: "all" } };
    const layer = withLeg({ corridor }, { objects: [stored], regions: [{ rings: [far], mode: "hide", symbols: "all" }] });
    expect(layer.regions.map((r) => r.mode)).toEqual(["hide", "hide", "clip"]);
    const band = layer.regions.at(-1)!;
    expect(band.symbols).toBe("all");
    expect(band.invert).toBeUndefined();
    const rings = flattenRings(band.path);
    expect(pointInRings(rings, 25000, 13500)).toBe(true);
    expect(pointInRings(rings, 25000, 6500)).toBe(true);
    expect(pointInRings(rings, 25000, 10000)).toBe(false);
    expect(pointInRings(rings, 25000, 16000)).toBe(false);
  });

  it("masks the map's 516 across the band and never a course pass", () => {
    const layer = withLeg({ corridor });
    const input = courseRenderInput(isomDocument(), layer);
    const { stream, warnings } = symbolise({ ...input, fonts: fonts() });
    expect(warnings).toEqual([]);
    const masked = stream.passes.map((_, k) => stream.maskIdx?.[k] ?? -1);
    const doc = masked.filter((_, k) => stream.objectIdx[k] < input.courseObjectOffset);
    expect(doc.length).toBeGreaterThan(0);
    expect(doc.every((m) => m >= 0)).toBe(true);
    expect(masked.filter((_, k) => stream.objectIdx[k] >= input.courseObjectOffset).every((m) => m === -1)).toBe(true);
  });

  it("the edge: 705/edge strokes of the inside, ref kind corridor; none without edge; a `none` leg keeps both", () => {
    // F19: h 2 < R 2.5, so the edge is two open pieces from the 701 to the opened circle of 31.
    const layer = withLeg({ corridor });
    const edges = layer.objects.filter((o) => o.ref.kind === "corridor");
    expect(edges).toHaveLength(2);
    // F19: the round-capped 705/edge, not the leg's 705.
    expect(layer.symbols[edges[0].symbolIdx].id).toBe(`${layer.symbols[layer.objects.find((o) => o.ref.kind === "leg")!.symbolIdx].id}/edge`);
    for (const e of edges) {
      expect(e.path.closed).toBe(false);
      expect(e.ref).toEqual({ kind: "corridor", id: "c1:0" });
      // Its points lie on the edge: 2 mm from the leg's line, from the 701 to where the side meets 31's circle.
      const c = e.path.coords;
      for (let i = 0; i < c.length; i += 2) {
        expect(Math.abs(Math.abs(c[i + 1] - 10000) - 2000)).toBeLessThan(30);
        expect(c[i]).toBeLessThan(38530);
      }
    }
    // A corridor as wide as the circle keeps today's closed outline round both ends (answer 1).
    const wide = withLeg({ corridor: { ...corridor, widthM: 120 } }).objects.filter((o) => o.ref.kind === "corridor");
    expect(wide.map((o) => o.path.closed)).toEqual([true]);
    expect(withLeg({ corridor: { ...corridor, edge: false } }).objects.some((o) => o.ref.kind === "corridor")).toBe(false);
    const none = withLeg({ style: "none", corridor });
    expect(none.objects.some((o) => o.ref.kind === "leg" && o.ref.id === "c1:0")).toBe(false);
    expect(none.objects.some((o) => o.ref.kind === "corridor")).toBe(true);
    expect(none.regions).toHaveLength(1);
  });

  describe("openings (F19): drawn, not cuts", () => {
    const circleOf = (layer: ReturnType<typeof courseLayer>, id: string) => layer.objects.filter((o) => o.ref.kind === "site" && o.ref.id === id);
    const ends = (o: { path: { coords: ArrayLike<number> } }) => {
      const c = o.path.coords;
      return [[c[0], c[1]], [c[c.length - 2], c[c.length - 1]]];
    };

    it("the circle at an edged corridor's end opens between the junctions; the derivation's cuts are unchanged", () => {
      const layer = withLeg({ corridor });
      const plain = withLeg({});
      const arcs = circleOf(layer, "31");
      expect(arcs).toHaveLength(1);
      expect(arcs[0].path.closed).toBe(false);
      // The leg comes from the west: the junctions (40 − 1.5, 10 ± 2).
      const js = ends(arcs[0]).sort((a, b) => a[1] - b[1]);
      expect(Math.hypot(js[0][0] - 38500, js[0][1] - 8000)).toBeLessThan(30);
      expect(Math.hypot(js[1][0] - 38500, js[1][1] - 12000)).toBeLessThan(30);
      expect(circleOf(plain, "31")[0].path.closed).toBe(true);
      // Never a cut: the derivation is the plain one's, the start drawn alike.
      expect(layer.derivation.sites).toEqual(plain.derivation.sites);
      expect(circleOf(layer, "S")).toEqual(circleOf(plain, "S"));
    });

    it("a leg with a smooth bend (F16's default) opens the circle too", () => {
      const layer = withLeg({ corridor, bends: [{ x: 25, y: 13, hIn: { x: -5, y: 0 }, hOut: { x: 5, y: 0 } }] });
      expect(layer.derivation.courses[0].legs[0].points.length).toBeGreaterThan(10);
      const arcs = circleOf(layer, "31");
      expect(arcs).toHaveLength(1);
      expect(arcs[0].path.closed).toBe(false);
      expect(layer.derivation.sites.find((x) => x.id === "31")!.cuts).toEqual([]);
    });

    it("edge: false or h ≥ R: the circle stays whole (answers 1 and 3)", () => {
      expect(circleOf(withLeg({ corridor: { ...corridor, edge: false } }), "31")[0].path.closed).toBe(true);
      expect(circleOf(withLeg({ corridor: { ...corridor, widthM: 75 } }), "31")[0].path.closed).toBe(true);
    });

    it("merges with a stored gap it overlaps, and stays with auto cuts off", () => {
      const sites = SITES.map((x) => (x.id === "31" ? { ...x, circleGaps: [{ start: 250, end: 290 }] } : x));
      const merged = withLeg({ corridor }, { sites });
      expect(circleOf(merged, "31")).toHaveLength(1);
      expect(merged.derivation.sites.find((x) => x.id === "31")!.cuts).toEqual([{ start: 250, end: 290 }]);
      const off = withLeg({ corridor }, { viewOptions: { autoCuts: false } });
      expect(circleOf(off, "31")[0].path.closed).toBe(false);
    });

    it("a corridor passing a control it does not end at leaves its circle whole", () => {
      // 99 moved onto S → 31's corridor, beside the leg.
      const sites = SITES.map((x) => (x.id === "99" ? { ...x, x: 25, y: 11 } : x));
      const layer = withLeg({ corridor }, { sites, viewOptions: { allControls: true } });
      expect(circleOf(layer, "99")[0].path.closed).toBe(true);
    });
  });

  it("legLine (F14): 705 unless the leg has a corridor, 707 always, none never", () => {
    expect(legLine({ style: "line" })).toBe("line");
    expect(legLine({ style: "line", corridor })).toBeNull();
    expect(legLine({ style: "marked_route" })).toBe("marked_route");
    expect(legLine({ style: "marked_route", corridor })).toBe("marked_route");
    expect(legLine({ style: "none" })).toBeNull();
    expect(legLine({ style: "none", corridor })).toBeNull();
  });

  it("a corridor leg draws no 705 (F14): no leg object, the edge and band kept, the pieces and numbers unchanged; 707 kept", () => {
    const layer = withLeg({ corridor });
    expect(layer.objects.filter((o) => o.ref.kind === "leg").map((o) => o.ref.id)).toEqual(["c1:1"]);
    expect(layer.objects.filter((o) => o.ref.kind === "corridor")).toHaveLength(2);
    expect(layer.regions).toHaveLength(1);
    const plain = withLeg({});
    expect(layer.derivation.courses[0].legs[0].pieces).toEqual(plain.derivation.courses[0].legs[0].pieces);
    expect(layer.objects.filter((o) => o.ref.kind === "number").map((o) => [o.text, o.path.coords])).toEqual(
      plain.objects.filter((o) => o.ref.kind === "number").map((o) => [o.text, o.path.coords]));
    const route = withLeg({ style: "marked_route", corridor });
    const drawn = route.objects.filter((o) => o.ref.kind === "leg" && o.ref.id === "c1:0");
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((o) => route.symbols[o.symbolIdx].id.includes("707"))).toBe(true);
  });

  it("no band without whiteMm; no corridor, nothing new", () => {
    expect(withLeg({ corridor: { ...corridor, whiteMm: 0 } }).regions).toEqual([]);
    const plain = withLeg({});
    expect(plain.regions).toEqual([]);
    expect(plain.objects).toEqual(courseLayer(layerInput({ structure: linear(undefined, { items: [{ siteId: "S" }, { siteId: "31" }, { siteId: "32" }] }) })).objects);
  });
});

describe("course objects as F12 moved layout objects (§3.6 retired, §8.3)", () => {
  const box = [{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 25 }, { x: 20, y: 25 }];
  const area = (id: string, kind: "whiteout" | "toner_saver" | "oob_area", props: Record<string, unknown> = {}): CourseLayerObject =>
    ({ id, kind, geometry: box, props }) as CourseLayerObject;
  const ref = (id: string) => `course-object:${id}`;

  it("white-out at upper white, 709 / 709.b / 709.c by border, text in its own row on top at paper mm", () => {
    const objects: CourseLayerObject[] = [
      area("wo", "whiteout"),
      area("b", "oob_area", { border: "solid" }),
      area("c", "oob_area", { border: "dashed" }),
      { id: "t", kind: "text", geometry: [{ x: 5, y: 5 }], props: { text: "{course}", fontSizeMm: 2, color: "#0000ff" } },
    ];
    const layer = courseLayer(layerInput({ objects, viewOptions: { textValues: { course: "Lång" } } }));
    const byRef = (id: string) => layer.objects.filter((o) => o.ref.kind === "object" && o.ref.id === ref(id));
    const sym = (id: string) => layer.symbols[byRef(id)[0].symbolIdx];
    expect(sym("wo")).toMatchObject({ type: "area", fill: layer.colours.findIndex((c) => c.paletteIds?.includes("white-upper")) });
    expect(sym("b").id).toBe("ISOM2017-2:709.b");
    expect(byRef("b")).toHaveLength(1);
    expect(sym("c").id).toBe("ISOM2017-2:709.c");
    expect(layer.colours.at(-1)!.id).toBe("course-object:#0000ff");
    expect(byRef("t")[0].text).toBe("Lång");
    // Sizes are paper mm: the migration divided a layout text's page size by the enlargement once.
    expect(sym("t")).toMatchObject({ type: "text", fontSizeUm: 2000 });
  });

  it("white-out outside: the window ring with the shape as a hole; warned without a window", () => {
    const window = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const layer = courseLayer(layerInput({ objects: [area("ts", "toner_saver")], viewOptions: { window } }));
    const ring = layer.objects.find((o) => o.ref.kind === "object")!;
    expect(ring.path.coords.length).toBe(16);
    expect(ring.path.flags[4] & 16).toBe(16);
    const missing = courseLayer(layerInput({ objects: [area("ts", "toner_saver")] }));
    expect(missing.objects.filter((o) => o.ref.kind === "object")).toEqual([]);
    expect(missing.warnings.map((w) => w.code)).toEqual(["WINDOW_MISSING"]);
  });

  it("a toner saver fills a white row on top of the stack, above upper purple and every object colour (P1); none without one", () => {
    const window = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const text: CourseLayerObject = { id: 6, kind: "text", geometry: [{ x: 5, y: 5 }], props: { text: "x", fontSizeMm: 3, color: "#0000ff" } };
    const saver: CourseLayerObject = { id: 7, kind: "toner_saver", geometry: [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 60 }], props: {} };
    const oob: CourseLayerObject = { id: 8, kind: "oob_area", geometry: [{ x: 70, y: 70 }, { x: 90, y: 70 }, { x: 90, y: 90 }], props: {} };
    const layer = courseLayer(layerInput({ objects: [text, oob, saver], viewOptions: { window } }));
    const ring = layer.objects.find((o) => o.path.flags.some((f) => f & 16))!;
    const fill = layer.symbols[ring.symbolIdx];
    if (fill.type !== "area") throw new Error("the ring is not an area");
    const row = fill.fill ?? -1;
    expect(row).toBe(layer.colours.length - 1);
    expect(layer.colours[row]).toMatchObject({ id: "course:toner-saver-white", cmyk: [0, 0, 0, 0] });
    // Symbolised with the document: the ring is the last pass — after the map's black, the course's upper
    // purple (numbers, the 709 area) and the text's own row.
    const { stream } = symbolise({ ...courseRenderInput(isomDocument(), layer), fonts: fonts() });
    const ids = stream.passes.map((p) => colourId(layer, p.colour));
    expect(ids.at(-1)).toBe("course:toner-saver-white");
    expect(ids.filter((id) => id === "course:toner-saver-white")).toHaveLength(1);
    expect(ids).toEqual(expect.arrayContaining(["black100", "purple-upper", "course-object:#0000ff"]));
    // A plain white-out stays at upper white, and no row is added without a toner saver.
    const plain = courseLayer(layerInput({ objects: [area("wo", "whiteout")], viewOptions: { window } }));
    expect(plain.colours.some((c) => c.id === "course:toner-saver-white")).toBe(false);
    // Nor when the saver is not drawn (no window: the viewer, WINDOW_MISSING).
    expect(courseLayer(layerInput({ objects: [saver] })).colours.some((c) => c.id === "course:toner-saver-white")).toBe(false);
  });

  it("image objects draw in course:graphics — above upper white and the map, below upper purple — and are listed to fetch (J5)", () => {
    const img: CourseLayerObject = { id: "img", kind: "image", geometry: [{ x: 4, y: 6 }, { x: 1, y: 2 }], props: { graphicId: 3, crop: { x: 0, y: 0.5, width: 1, height: 0.5 }, opacity: 0.5 } };
    const layer = courseLayer(layerInput({ objects: [img] }));
    expect(layer.images).toEqual([{ graphicId: 3, crop: { x: 0, y: 0.5, width: 1, height: 0.5 }, sizeUm: [3000, 4000] }]);
    const input = courseRenderInput(isomDocument(), layer);
    const { stream, warnings } = symbolise({ ...input, fonts: fonts() });
    expect(warnings).toEqual([]);
    const at = stream.passes.findIndex((p) => p.kind === "image");
    expect(stream.passes[at]).toEqual({ kind: "image", colour: layer.colours.findIndex((c) => c.id === "course:graphics"), graphicId: 3, quad: [3000, 0, 0, 4000, 1000, 2000], crop: { x: 0, y: 0.5, width: 1, height: 0.5 }, opacity: 0.5 });
    const ids = stream.passes.map((p) => colourId(layer, p.colour));
    // Every map colour and upper white under it; upper purple (numbers, 7xx) over it.
    expect(ids.slice(0, at).every((id) => id !== "purple-upper")).toBe(true);
    expect(ids.slice(at + 1)).toContain("purple-upper");
    expect(ids.slice(at + 1).every((id) => id !== "black100" && id !== "purple-lower")).toBe(true);
  });
});

describe("knockout images (J15, docs/course-layer.md §3.6)", () => {
  const overlay: CourseLayerObject = { id: "ov", kind: "image", geometry: [{ x: 0, y: 0 }, { x: 80, y: 60 }], props: { graphicId: 1 } };
  const lucka = (over: Partial<CourseLayerObject> = {}): CourseLayerObject =>
    ({ id: "lu", kind: "image", geometry: [{ x: 35, y: 5 }, { x: 45, y: 15 }], props: { graphicId: 2, knockout: true }, ...over }) as CourseLayerObject;
  const streamOf = (objects: CourseLayerObject[]) => {
    const layer = courseLayer(layerInput({ objects }));
    return { layer, stream: symbolise({ ...courseRenderInput(isomDocument(), layer), fonts: fonts() }).stream };
  };
  const maskOf = (s: ReturnType<typeof streamOf>["stream"], graphicId: number) => {
    const i = s.passes.findIndex((p) => p.kind === "image" && p.graphicId === graphicId);
    return i < 0 ? undefined : (s.maskIdx?.[i] ?? -1);
  };

  it("cuts the overlay below it by its box; nothing else of the course or the map is masked", () => {
    const { stream } = streamOf([overlay, lucka()]);
    expect(maskOf(stream, 1)).toBe(0);
    expect(maskOf(stream, 2)).toBe(-1);
    // The footprint: the box (35…45, 5…15 mm) inset 50 µm.
    expect(Array.from(stream.masks![0].regions[0].coords)).toEqual([35050, 5050, 44950, 5050, 44950, 14950, 35050, 14950]);
    stream.passes.forEach((p, i) => {
      if (p.kind !== "image") expect(stream.maskIdx![i]).toBe(-1);
    });
    expect(streamOf([overlay, lucka({ props: { graphicId: 2 } } as Partial<CourseLayerObject>)]).stream.maskIdx).toBeUndefined();
  });

  it("an attached knockout cuts where it is drawn; one whose control is not drawn cuts nothing", () => {
    // Control 31 is at (40, 10); attached when it was at (30, 0): drawn 10 mm right and up.
    const { stream } = streamOf([overlay, lucka({ geometry: [{ x: 25, y: -5 }, { x: 35, y: 5 }], attach: { controlId: "31", at: { x: 30, y: 0 } } } as Partial<CourseLayerObject>)]);
    expect(Array.from(stream.masks![0].regions[0].coords)).toEqual([35050, 5050, 44950, 5050, 44950, 14950, 35050, 14950]);
    expect(streamOf([overlay, lucka({ attach: { controlId: "99", at: { x: 40, y: 10 } } } as Partial<CourseLayerObject>)]).stream.maskIdx).toBeUndefined();
  });

  it("J19: with its graphic's outline it cuts by the outline, where it is drawn (attached included)", () => {
    const tri = [[0.5, 0, 1, 1, 0, 1]];
    const { stream } = streamOf([overlay, lucka({ outline: tri })]);
    expect(Array.from(stream.masks![0].regions[0].coords)).toEqual([40000, 15000, 45000, 5000, 35000, 5000]);
    const moved = streamOf([overlay, lucka({ outline: tri, geometry: [{ x: 25, y: -5 }, { x: 35, y: 5 }], attach: { controlId: "31", at: { x: 30, y: 0 } } } as Partial<CourseLayerObject>)]);
    expect(Array.from(moved.stream.masks![0].regions[0].coords)).toEqual([40000, 15000, 45000, 5000, 35000, 5000]);
    // The outline rides only on a knockout image.
    const layer = courseLayer(layerInput({ objects: [overlay, { ...lucka({ outline: tri }), props: { graphicId: 2 } } as CourseLayerObject] }));
    expect(layer.objects.find((o) => o.image?.graphicId === 2)?.image).toEqual({ graphicId: 2 });
  });

  it("is a strict image prop: other kinds refuse it", () => {
    expect(courseObjectBodySchema.safeParse({ kind: "image", geometry: [{ x: 0, y: 0 }, { x: 1, y: 1 }], props: { graphicId: 1, knockout: true } }).success).toBe(true);
    expect(courseObjectBodySchema.safeParse({ kind: "whiteout", geometry: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], props: { knockout: true } }).success).toBe(false);
  });
});

describe("keep clear of cut-outs (J21, J22; docs/course-layer.md §8.3, §3.6)", () => {
  const sheet = [{ x: 0, y: -10 }, { x: 80, y: -10 }, { x: 80, y: 60 }, { x: 0, y: 60 }];
  const region = (props: Record<string, unknown> = {}, geometry = sheet): CourseLayerObject =>
    ({ id: "fr", kind: "filter_region", geometry, props: { mode: "clip", symbols: "all", exceptCutouts: true, ...props } }) as CourseLayerObject;
  const hatch = (x: number, y: number, over: Record<string, unknown> = {}): CourseLayerObject =>
    ({ id: `h${x}:${y}`, kind: "image", geometry: [{ x, y }, { x: x + 10, y: y + 10 }], props: { graphicId: 2, knockout: true }, ...over }) as CourseLayerObject;
  const regionsOf = (objects: CourseLayerObject[]) => courseLayer(layerInput({ objects })).regions;
  const inside = (r: { path: ReturnType<typeof makePath> }, xMm: number, yMm: number) => pointInRings(flattenRings(r.path), xMm * 1000, yMm * 1000);

  it("a hatch wholly inside leaves one region with a hole at its footprint; mode, symbols and invert kept", () => {
    const regions = regionsOf([region({ invert: true, symbols: [0] }), hatch(35, 5)]);
    expect(regions).toHaveLength(1);
    expect(regions[0]).toMatchObject({ mode: "clip", symbols: [0], invert: true });
    expect(inside(regions[0], 40, 10)).toBe(false);
    expect(inside(regions[0], 30, 10)).toBe(true);
    // The hole is the footprint (the box inset 50 µm): just inside the box edge stays in the region.
    expect(inside(regions[0], 35.02, 10)).toBe(true);
    expect(inside(regions[0], 35.08, 10)).toBe(false);
  });

  it("the footprints equal the masks applyKnockouts cuts the overlay with", () => {
    const overlay: CourseLayerObject = { id: "ov", kind: "image", geometry: [{ x: 0, y: 0 }, { x: 80, y: 60 }], props: { graphicId: 1 } };
    const tri = [[0.5, 0, 1, 1, 0, 1]];
    const turned = hatch(35, 5, { outline: tri, props: { graphicId: 2, knockout: true, rotationDeg: 30, flipH: true, crop: { x: 0, y: 0, width: 1, height: 0.8 } } });
    const layer = courseLayer(layerInput({ objects: [overlay, turned] }));
    const { stream } = symbolise({ ...courseRenderInput(isomDocument(), layer), fonts: fonts() });
    const i = stream.passes.findIndex((p) => p.kind === "image" && p.graphicId === 1);
    const masks = stream.masks![stream.maskIdx![i]].regions;
    expect(knockoutCutouts(layer.objects).map((c) => c.path)).toEqual(masks);
  });

  it("overlapping hatches make one merged hole; a hatch across the edge a notch; a band of hatches splits the region", () => {
    const merged = regionsOf([region(), hatch(30, 5), hatch(35, 5)]);
    expect(merged).toHaveLength(1);
    expect(flattenRings(merged[0].path)).toHaveLength(2);
    expect(inside(merged[0], 32, 10)).toBe(false);
    expect(inside(merged[0], 43, 10)).toBe(false);
    const notch = regionsOf([region(), hatch(-5, 20)]);
    expect(notch).toHaveLength(1);
    expect(flattenRings(notch[0].path)).toHaveLength(1);
    expect(inside(notch[0], 2, 25)).toBe(false);
    expect(inside(notch[0], 2, 35)).toBe(true);
    // A strip of overlapping 10 mm hatches across the whole sheet height cuts it in two.
    const band = [-15, -6, 3, 12, 21, 30, 39, 48, 57].map((y) => hatch(35, y));
    const split = regionsOf([region({ mode: "hide", symbols: [0] }), ...band]);
    expect(split).toHaveLength(2);
    for (const r of split) expect(r).toMatchObject({ mode: "hide", symbols: [0] });
    expect(split.some((r) => inside(r, 10, 10))).toBe(true);
    expect(split.some((r) => inside(r, 70, 10))).toBe(true);
    expect(split.some((r) => inside(r, 40, 10))).toBe(false);
  });

  it("a region wholly covered goes; an unflagged region, or one no hatch meets, is today's region", () => {
    expect(regionsOf([region({}, [{ x: 37, y: 7 }, { x: 43, y: 7 }, { x: 43, y: 13 }]), hatch(35, 5)])).toEqual([]);
    const plain = regionsOf([region({ exceptCutouts: undefined })]);
    expect(regionsOf([region({ exceptCutouts: undefined }), hatch(35, 5)])).toEqual(plain);
    expect(regionsOf([region()])).toEqual(plain);
    const far = [{ x: 60, y: 40 }, { x: 70, y: 40 }, { x: 70, y: 50 }];
    expect(regionsOf([region({}, far), hatch(35, 5)])).toEqual(regionsOf([region({ exceptCutouts: undefined }, far)]));
  });

  it("only knockout images drawn in this layer count: not a plain image, not an attached one whose control is not drawn", () => {
    const plain = regionsOf([region()]);
    expect(regionsOf([region(), hatch(35, 5, { props: { graphicId: 2 } })])).toEqual(plain);
    expect(regionsOf([region(), hatch(35, 5, { attach: { controlId: "99", at: { x: 40, y: 10 } } })])).toEqual(plain);
    // Attached to 31 (at (40, 10)) when it was at (30, 0): drawn 10 mm right and up.
    const moved = regionsOf([region(), hatch(25, -5, { attach: { controlId: "31", at: { x: 30, y: 0 } } })]);
    expect(inside(moved[0], 40, 10)).toBe(false);
    expect(inside(moved[0], 30, 0)).toBe(true);
  });

  it("hide mode: an object wholly inside a hatch is kept; one crossing what remains is dropped", () => {
    // The 516 runs x = 25 mm, y = 0…20.
    const covering = hatch(20, -2, { geometry: [{ x: 20, y: -2 }, { x: 30, y: 22 }] });
    const keep = symbolise({ ...courseRenderInput(isomDocument(), courseLayer(layerInput({ objects: [region({ mode: "hide" }), covering] }))), fonts: fonts() });
    expect(keep.hidden).toEqual([]);
    const part = symbolise({ ...courseRenderInput(isomDocument(), courseLayer(layerInput({ objects: [region({ mode: "hide" }), hatch(20, 5)] }))), fonts: fonts() });
    expect(part.hidden).toEqual([0]);
  });

  it("is a strict prop of filter_region (J21) and whiteout (J22) only", () => {
    const tri = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }];
    expect(courseObjectBodySchema.safeParse({ kind: "filter_region", geometry: tri, props: { mode: "clip", symbols: "all", exceptCutouts: true } }).success).toBe(true);
    expect(courseObjectBodySchema.safeParse({ kind: "whiteout", geometry: tri, props: { exceptCutouts: true } }).success).toBe(true);
    expect(courseObjectBodySchema.safeParse({ kind: "oob_area", geometry: tri, props: { exceptCutouts: true } }).success).toBe(false);
    expect(courseObjectBodySchema.safeParse({ kind: "image", geometry: [{ x: 0, y: 0 }, { x: 1, y: 1 }], props: { graphicId: 1, exceptCutouts: true } }).success).toBe(false);
  });

  it("J22: a flagged white-out draws with holes at the footprints, opacity and ref kept; unflagged it is unchanged", () => {
    const veil = (props: Record<string, unknown>): CourseLayerObject => ({ id: "w", kind: "whiteout", geometry: sheet, props: { opacity: 0.68, ...props } }) as CourseLayerObject;
    const of = (objects: CourseLayerObject[]) => courseLayer(layerInput({ objects })).objects.filter((o) => o.ref.kind === "object" && o.ref.id === "course-object:w");
    const [plain] = of([veil({}), hatch(35, 5)]);
    expect(of([veil({})])).toEqual([plain]);
    const [holed] = of([veil({ exceptCutouts: true }), hatch(35, 5)]);
    expect(holed).toMatchObject({ symbolIdx: plain.symbolIdx, opacity: 0.68 });
    expect(inside(holed, 40, 10)).toBe(false);
    expect(inside(holed, 30, 10)).toBe(true);
    // Split in two: still one object, both pieces drawn; wholly covered: nothing drawn.
    const band = [-15, -6, 3, 12, 21, 30, 39, 48, 57].map((y) => hatch(35, y));
    const split = of([veil({ exceptCutouts: true }), ...band]);
    expect(split).toHaveLength(1);
    expect(inside(split[0], 10, 10) && inside(split[0], 70, 10)).toBe(true);
    expect(of([{ ...veil({ exceptCutouts: true }), geometry: [{ x: 37, y: 7 }, { x: 43, y: 7 }, { x: 43, y: 13 }] } as CourseLayerObject, hatch(35, 5)])).toEqual([]);
    // A curved white-out is flattened before the cut.
    const curved = { ...veil({ exceptCutouts: true }), geometry: [{ x: 0, y: -10 }, { x: 80, y: -10, hIn: { x: -20, y: -10 } }, { x: 80, y: 60 }, { x: 0, y: 60 }] } as CourseLayerObject;
    const [c] = of([curved, hatch(35, 5)]);
    expect(inside(c, 40, 10)).toBe(false);
    expect(inside(c, 30, 10)).toBe(true);
  });
});

describe("an attached image hides its control (J18, docs/course-layer.md §8.1)", () => {
  const hatch = (props: Record<string, unknown>, attach: CourseLayerObject["attach"] = { controlId: "31", at: { x: 40, y: 10 } }): CourseLayerObject =>
    ({ id: "h", kind: "image", geometry: [{ x: 35, y: 5 }, { x: 45, y: 15 }], props: { graphicId: 2, ...props }, ...(attach ? { attach } : {}) }) as CourseLayerObject;
  const refs = (objects: CourseLayerObject[], over: Partial<Parameters<typeof layerInput>[0]> = {}) =>
    courseLayer(layerInput({ objects, ...over })).objects.map((o) => `${o.ref.kind}:${o.ref.id}`);

  it("hideControlCircle leaves out that control's circle; hideControlNumber its number; the legs and the other controls stay", () => {
    const plain = refs([hatch({})]);
    expect(plain).toContain("site:31");
    expect(plain).toContain("number:31");
    const noCircle = refs([hatch({ hideControlCircle: true })]);
    expect(noCircle).not.toContain("site:31");
    expect(noCircle).toContain("number:31");
    const noNumber = refs([hatch({ hideControlNumber: true })]);
    expect(noNumber).toContain("site:31");
    expect(noNumber).not.toContain("number:31");
    const both = refs([hatch({ hideControlCircle: true, hideControlNumber: true })]);
    expect(both.filter((r) => r.startsWith("leg:"))).toEqual(plain.filter((r) => r.startsWith("leg:")));
    expect(both.filter((r) => r.endsWith(":32"))).toEqual(plain.filter((r) => r.endsWith(":32")));
  });

  it("a free image's flags do nothing; a hidden number stays hidden even when labels name the control", () => {
    const free = refs([hatch({ hideControlCircle: true, hideControlNumber: true }, null as never)]);
    expect(free).toContain("site:31");
    expect(free).toContain("number:31");
    expect(refs([hatch({ hideControlNumber: true })], { viewOptions: { labelMode: "sequence", labels: { "31": "X" } } })).not.toContain("number:31");
  });

  it("are strict image props", () => {
    const body = (kind: string, props: Record<string, unknown>) => ({ kind, geometry: kind === "image" ? [{ x: 0, y: 0 }, { x: 1, y: 1 }] : [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], props });
    expect(courseObjectBodySchema.safeParse(body("image", { graphicId: 1, hideControlCircle: true, hideControlNumber: false })).success).toBe(true);
    expect(courseObjectBodySchema.safeParse(body("whiteout", { hideControlCircle: true })).success).toBe(false);
  });
});

describe("courseDocumentContext", () => {
  const colours = layerInput().document.colours;
  it("reads the matched library and factor; unmatched documents choose by scale", () => {
    expect(courseDocumentContext({ colours, library: { id: "ISOM2017-2", version: "x" }, documentFactor: 1.5, mapScale: 10000 })).toMatchObject({ libraryId: "ISOM2017-2", documentFactor: 1.5, mapScale: 10000 });
    expect(courseDocumentContext({ colours, library: null, documentFactor: 1, mapScale: 10000 })).toMatchObject({ libraryId: "ISOM2017-2", documentFactor: 1.5, mapScale: 10000 });
    expect(courseDocumentContext({ colours, library: null, documentFactor: 1, mapScale: 4000 })).toMatchObject({ libraryId: "ISSprOM2019-2", documentFactor: 1, mapScale: 4000 });
  });

  it("never takes an overlay library as the document's (map-symbols.md §12)", () => {
    expect(courseDocumentContext({ colours, library: { id: "ISSkiOM2019", version: "x" }, documentFactor: 1, mapScale: 10000 })).toMatchObject({ libraryId: "ISOM2017-2", documentFactor: 1.5 });
  });

  it("a site at the origin is not drawn", () => {
    const layer = courseLayer(layerInput({ sites: [site("31", "control", 0, 0)], structure: linear(["31"]) }));
    expect(layer.objects).toEqual([]);
  });
});

describe("attached objects (J10, docs/course-layer.md §8.3)", () => {
  const img = (over: Partial<CourseLayerObject> = {}): CourseLayerObject =>
    ({ id: "img", kind: "image", geometry: [{ x: 38, y: 8 }, { x: 42, y: 12 }], props: { graphicId: 3 }, ...over }) as CourseLayerObject;
  const oob = (over: Partial<CourseLayerObject> = {}): CourseLayerObject =>
    ({ id: "oob", kind: "oob_area", geometry: [{ x: 35, y: 5, hOut: { x: 1, y: 0 } }, { x: 45, y: 5 }, { x: 40, y: 15 }], props: {}, ...over }) as CourseLayerObject;
  const shifted = (o: CourseLayerObject, dx: number, dy: number) => ({ ...o, geometry: o.geometry.map((v) => ({ ...v, x: v.x + dx, y: v.y + dy })) }) as CourseLayerObject;

  it("draws an attached object where its control is now: the same as the object stored at the translated place", () => {
    // Control 31 is at (40, 10); attached when it was at (30, 0): drawn 10 mm right and up.
    const attach = { controlId: "31", at: { x: 30, y: 0 } };
    for (const o of [img(), oob()]) {
      const attached = courseLayer(layerInput({ objects: [{ ...o, attach }] }));
      const placed = courseLayer(layerInput({ objects: [shifted(o, 10, 10)] }));
      expect(attached.objects).toEqual(placed.objects);
      expect(attached.images).toEqual(placed.images);
      expect(attached.colours).toEqual(placed.colours);
    }
  });

  it("is not drawn where its control is not; a filter region follows or drops; a scene without attach is unchanged", () => {
    const on99 = img({ attach: { controlId: "99", at: { x: 80, y: 80 } } });
    // 99 is not on the course: the attached image is left out (its images list empty).
    expect(courseLayer(layerInput({ objects: [on99] })).images).toEqual([]);
    // The all-controls view draws 99.
    expect(courseLayer(layerInput({ structure: null, viewOptions: { allControls: true }, objects: [on99] })).images).toHaveLength(1);
    const region = { id: "r", kind: "filter_region", geometry: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }], props: { mode: "hide", symbols: "all" } } as CourseLayerObject;
    const follows = courseLayer(layerInput({ objects: [{ ...region, attach: { controlId: "31", at: { x: 40, y: 10 } } }] }));
    const plain = courseLayer(layerInput({ objects: [region] }));
    expect(follows.regions).toEqual(plain.regions);
    expect(courseLayer(layerInput({ objects: [{ ...region, attach: { controlId: "99", at: { x: 0, y: 0 } } }] })).regions).toEqual(courseLayer(layerInput()).regions);
    const objects = [img(), oob()];
    expect(courseLayer(layerInput({ objects }))).toEqual(courseLayer(layerInput({ objects: objects.map((o) => ({ ...o })) })));
  });
});

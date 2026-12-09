import { describe, expect, it } from "vitest";
import { courseSymbols } from "../symbols.js";
import { getSymbolLibrary } from "../../symbol-library/index.js";
import { arcPath, circleWithGaps } from "../arcs.js";
import { courseColourStack } from "../colour-stack.js";
import { paletteStack } from "../../symbol-library/palette.js";
import type { DocumentColour } from "../../map-document/header.js";
import { COORD_FLAG } from "../../render/pass-stream.js";
import type { AreaSymbol, LineSymbol, PointSymbol, TextSymbol } from "../../render/symbol.js";

const stack = (spec: "ISOM2017-2" | "ISSprOM2019-2") =>
  courseColourStack(paletteStack("iof2024", spec).map((c): DocumentColour => ({ ...c, paletteIds: [c.id.slice(c.id.indexOf(":") + 1)] })));

describe("courseSymbols (course-layer.md §3.1)", () => {
  it("resolves ISOM 7xx at the library dimensions, roles from the entries", () => {
    const { index } = stack("ISOM2017-2");
    const s = courseSymbols({ libraryId: "ISOM2017-2", documentFactor: 1 }, index, {});
    expect(s.circleRadiusUm).toBe(2500);
    expect(s.finishRadiusUm).toBe(3000);
    expect(s.startRadiusUm).toBeCloseTo(6000 / Math.sqrt(3), -1);
    expect(s.lineWidthUm).toBe(350);
    expect(s.digitHeightUm).toBe(4000);
    const circle = s.symbols[s.idx.circle] as LineSymbol;
    expect(circle.main).toMatchObject({ colour: index.get("purple-lower"), widthUm: 350, cap: "flat" });
    const number = s.symbols[s.idx.number] as TextSymbol;
    expect(number).toMatchObject({ colour: index.get("purple-upper"), align: "centre", digitHeightUm: 4000 });
    expect(number.halo).toBeUndefined();
    expect((s.symbols[s.idx.leader] as LineSymbol).main!.colour).toBe(index.get("purple-upper"));
    expect((s.symbols[s.idx.markedRoute] as LineSymbol).main!.colour).toBe(index.get("purple-upper"));
    expect((s.symbols[s.idx.whiteout] as { fill?: number }).fill).toBe(index.get("white-upper"));
    expect((s.symbols[s.idx.start] as PointSymbol).orientation).toBe("object");
  });

  // K13 (course-layout.md §10 "The default"): the default sizes checked against the IOF documents on 2026-12-09.
  // ISOM 2017-2 (adjusted January 2019) §3.7: "The dimensions of the course planning symbols are specified in mm at
  // the printed scale of 1:15 000. For larger map scales the symbols shall be enlarged proportionally (to 150% for
  // 1:10 000, to 300% for 1:5 000)"; §2.9.1 says the same of an enlarged map. ISSprOM 2019-2 §4.7: "… at the printed
  // scale of 1:4 000 … (to 133% for 1:3 000)". The millimetres are the documents' figure labels (701 side, 703 and
  // 706 centre-line diameters, 705 width) and text (703 footprint 75 m / 24 m, 704 "Arial, 4.0 mm").
  it.each([
    ["ISOM2017-2", 15000, { side: 6.0, circle: 5.0, finish: 6.0, finishInner: 4.0, line: 0.35, digit: 4.0 }, [15000, 10000, 7500, 5000]],
    ["ISSprOM2019-2", 4000, { side: 7.0, circle: 6.0, finish: 7.0, finishInner: 5.0, line: 0.35, digit: 4.0 }, [4000, 3000]],
  ] as const)("the default sizes are the IOF documents', enlarged with the map: %s", (libraryId, reference, mm, scales) => {
    expect(getSymbolLibrary(libraryId).referenceScale).toBe(reference);
    const { index } = stack(libraryId);
    // Within half a micrometre (the symbols are built in whole micrometres); the start's corner radius, which
    // the side is read from, within 5 µm.
    for (const scale of scales) {
      const f = reference / scale;
      const s = courseSymbols({ libraryId, documentFactor: f }, index, {});
      expect(s.circleRadiusUm, `703 at 1:${scale}`).toBeCloseTo((mm.circle * 1000 * f) / 2, 0);
      expect(s.finishRadiusUm, `706 at 1:${scale}`).toBeCloseTo((mm.finish * 1000 * f) / 2, 0);
      // The inner ring of 706, centre line to centre line as the documents' "(CC)" says.
      const rings = (s.symbols[s.idx.finish] as PointSymbol).glyph.parts.filter((p) => p.kind === "ring").map((p) => p.diameterUm! - p.widthUm!).sort((a, b) => a - b);
      expect(rings).toHaveLength(2);
      // A diameter and a width, each in whole micrometres: within one.
      expect(Math.abs(rings[0] - mm.finishInner * 1000 * f), `706 inner at 1:${scale}`).toBeLessThanOrEqual(1);
      expect(s.startRadiusUm, `701 at 1:${scale}`).toBeCloseTo((mm.side * 1000 * f) / Math.sqrt(3), -1);
      expect(s.lineWidthUm, `705 at 1:${scale}`).toBeCloseTo(mm.line * 1000 * f, 0);
      expect(s.digitHeightUm, `704 at 1:${scale}`).toBeCloseTo(mm.digit * 1000 * f, 0);
    }
  });

  it("scales by the document factor (ISOM at 1:10 000 → 7.5 mm circles)", () => {
    const { index } = stack("ISOM2017-2");
    const s = courseSymbols({ libraryId: "ISOM2017-2", documentFactor: 1.5 }, index, {});
    expect(s.circleRadiusUm).toBeCloseTo(3750, 6);
    expect(s.lineWidthUm).toBeCloseTo(525, 6);
    expect(s.digitHeightUm).toBeCloseTo(6000, 6);
  });

  it("ISSprOM: 6 mm circles, upper-purple numbers, 711 borrowed from ISOM", () => {
    const { index } = stack("ISSprOM2019-2");
    const s = courseSymbols({ libraryId: "ISSprOM2019-2", documentFactor: 1 }, index, {});
    expect(s.circleRadiusUm).toBe(3000);
    expect((s.symbols[s.idx.number] as TextSymbol).colour).toBe(index.get("purple-upper"));
    expect(s.symbols[s.idx.forbiddenRoute].id).toBe("ISOM2017-2:711");
  });

  it("crossing and map-issue symbols (§10.3): ISOM's 710 line, ISSprOM's 710.1 point and 710.2 section; 702 upper", () => {
    const isom = stack("ISOM2017-2");
    const s = courseSymbols({ libraryId: "ISOM2017-2", documentFactor: 1 }, isom.index, {});
    expect(s.idx.crossing.point).toBeUndefined();
    const l710 = s.symbols[s.idx.crossing.line!] as LineSymbol;
    expect(l710.id).toBe("ISOM2017-2:710");
    expect(l710.type).toBe("line");
    expect(l710.borders?.left?.colour).toBe(isom.index.get("purple-lower"));
    const m702 = s.symbols[s.idx.mapIssue] as PointSymbol;
    expect(m702.id).toBe("ISOM2017-2:702");
    expect(m702.glyph.parts[0].colour).toBe(isom.index.get("purple-upper"));

    const spr = stack("ISSprOM2019-2");
    const t = courseSymbols({ libraryId: "ISSprOM2019-2", documentFactor: 1 }, spr.index, {});
    expect(t.idx.crossing.line).toBeUndefined();
    const p = t.symbols[t.idx.crossing.point!] as PointSymbol;
    expect(p.id).toBe("ISSprOM2019-2:710.1");
    expect(p.glyph.parts[0].colour).toBe(spr.index.get("purple-lower"));
    const sec = t.symbols[t.idx.crossing.section!] as LineSymbol;
    expect(sec.id).toBe("ISSprOM2019-2:710.2");
    expect(sec.main!.colour).toBe(spr.index.get("purple-upper"));
  });

  it("appearance multipliers: circle geometry, line widths, digit height", () => {
    const { index } = stack("ISOM2017-2");
    const s = courseSymbols({ libraryId: "ISOM2017-2", documentFactor: 1 }, index, { circle: 1.2, line: 2, number: 1.25 });
    expect(s.circleRadiusUm).toBeCloseTo(3000, 6);
    expect((s.symbols[s.idx.circle] as LineSymbol).main!.widthUm).toBe(700);
    expect(s.finishRadiusUm).toBeCloseTo(3600, 6);
    expect(s.lineWidthUm).toBe(700);
    expect(s.digitHeightUm).toBe(5000);
    const start = s.symbols[s.idx.start] as PointSymbol;
    expect(start.glyph.parts[0].widthUm).toBe(700);
  });

  it("the corridor edge (F19): 705 with round caps, its own id, scaled like 705", () => {
    const { index } = stack("ISOM2017-2");
    const s = courseSymbols({ libraryId: "ISOM2017-2", documentFactor: 1.5 }, index, { line: 2 });
    const leg = s.symbols[s.idx.leg] as LineSymbol;
    const edge = s.edge;
    expect(edge.id).toBe(`${leg.id}/edge`);
    expect(edge.code).toBe("705");
    expect(edge.main).toEqual({ ...leg.main!, cap: "round" });
    expect(edge.main!.widthUm).toBeCloseTo(350 * 1.5 * 2, 6);
    expect(leg.main!.cap).not.toBe("round");
    // Not in the set's symbols: the layer appends it only when it draws an edge.
    expect(s.symbols.some((x) => x.id === edge.id)).toBe(false);
    const t = courseSymbols({ libraryId: "ISSprOM2019-2", documentFactor: 1 }, stack("ISSprOM2019-2").index, {});
    expect(t.edge.main!.cap).toBe("round");
  });

  it("knockout numbers: upper purple with a 0.15 mm upper-white outline", () => {
    const { index } = stack("ISOM2017-2");
    const s = courseSymbols({ libraryId: "ISOM2017-2", documentFactor: 1 }, index, { numberStyle: "knockout" });
    const number = s.symbols[s.idx.number] as TextSymbol;
    expect(number.colour).toBe(index.get("purple-upper"));
    expect(number.halo).toEqual({ colour: index.get("white-upper"), widthUm: 150 });
    expect((s.symbols[s.idx.leader] as LineSymbol).main!.colour).toBe(index.get("purple-upper"));
  });
});

describe("dangerous area (course-layer.md §3.1, §8.1)", () => {
  for (const spec of ["ISOM2017-2", "ISSprOM2019-2"] as const) {
    it(`${spec}: 709's stripes in both diagonals; 709.b / 709.c's borders over them`, () => {
      const { index } = stack(spec);
      const s = courseSymbols({ libraryId: spec, documentFactor: 1.5 }, index, {});
      const oob = s.symbols[s.idx.oobArea] as AreaSymbol;
      const [h] = oob.hatches!;
      for (const [k, of] of [["dangerousArea", "oobArea"], ["dangerousAreaBorder", "oobAreaBorder"], ["dangerousAreaDashed", "oobAreaDashed"]] as const) {
        const d = s.symbols[s.idx[k]] as AreaSymbol, base = s.symbols[s.idx[of]] as AreaSymbol;
        expect(d.type).toBe("area");
        expect(d.code).toBe("710");
        expect(d.id.startsWith("course:dangerous")).toBe(true);
        expect(d.hatches).toEqual([h, { ...h, angleDeg: h.angleDeg + 90 }]);
        expect(d.border).toEqual(base.border);
      }
      expect((s.symbols[s.idx.dangerousArea] as AreaSymbol).border).toBeUndefined();
      // Scaled with the document like 709 itself.
      expect(h.spacingUm).toBeCloseTo(1800, 6);
    });
  }
});

describe("arcs", () => {
  const onCircle = (coords: Int32Array, flags: Uint8Array, r: number) => {
    for (let i = 0; i < flags.length; i++) {
      if (flags[i] & (COORD_FLAG.bezierFirst | COORD_FLAG.bezierSecond)) continue;
      expect(Math.hypot(coords[2 * i], coords[2 * i + 1])).toBeCloseTo(r, -1);
    }
  };
  const midpoint = (c: Int32Array, i: number) => {
    // Cubic at t = 0.5 from the four points starting at vertex i.
    const p = (k: number) => [c[2 * (i + k)], c[2 * (i + k) + 1]];
    const [a, b, d, e] = [p(0), p(1), p(2), p(3)];
    return [0, 1].map((j) => (a[j] + 3 * b[j] + 3 * d[j] + e[j]) / 8);
  };

  it("a full circle is one closed path of four cubics within 1 µm of the circle", () => {
    const [path] = circleWithGaps(0, 0, 2500, []);
    expect(path.closed).toBe(true);
    expect(path.flags.length).toBe(13);
    onCircle(path.coords, path.flags, 2500);
    for (const i of [0, 3, 6, 9]) expect(Math.abs(Math.hypot(...midpoint(path.coords, i)) - 2500)).toBeLessThan(1);
  });

  it("gaps leave open arcs; an arc through north is one path", () => {
    const paths = circleWithGaps(0, 0, 2500, [{ start: 80, end: 100 }]);
    expect(paths).toHaveLength(1);
    expect(paths[0].closed).toBe(false);
    // Starts at compass 100° (just south of east) and ends at 80°.
    const [x0, y0] = [paths[0].coords[0], paths[0].coords[1]];
    expect(Math.atan2(x0, y0) * (180 / Math.PI)).toBeCloseTo(100, 0);
    const n = paths[0].flags.length;
    expect(Math.atan2(paths[0].coords[2 * n - 2], paths[0].coords[2 * n - 1]) * (180 / Math.PI)).toBeCloseTo(80, 0);
    expect(circleWithGaps(0, 0, 2500, [{ start: 80, end: 100 }, { start: 260, end: 280 }])).toHaveLength(2);
  });

  it("arcPath runs clockwise for a decreasing angle", () => {
    const p = arcPath(0, 0, 1000, 90, 0);
    expect([p.coords[0], p.coords[1]]).toEqual([0, 1000]);
    expect([p.coords[6], p.coords[7]]).toEqual([1000, 0]);
  });
});

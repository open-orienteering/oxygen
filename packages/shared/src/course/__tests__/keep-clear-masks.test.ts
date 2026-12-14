/**
 * Slice M row M1 (course-print.md Pending "Printable PDFs", map-rendering.md §4.11, §5.3): why a sheet whose
 * whole-sheet filter region keeps clear of cut-outs (J21) writes masks that alternate within one colour, and
 * that the operators then write the whole-sheet region once.
 */
import { describe, expect, it } from "vitest";
import { keepClearOfCutouts, type Cutout } from "../cutouts.js";
import { filterStream } from "../../render/filter-region.js";
import { makePath, type RenderPath } from "../../render/pass-stream.js";
import { pathBounds } from "../../render/path.js";
import { passStreamFromJson } from "../../render/stream-json.js";
import { passStreamOperators } from "../../print/operators.js";

const box = (x0: number, y0: number, x1: number, y1: number): RenderPath => makePath([x0, y0, x1, y0, x1, y1, x0, y1], undefined, true);
const cutout = (p: RenderPath): Cutout => ({ path: p, bounds: pathBounds(p) });

describe("J21 keep-clear regions under alternating masks (M1)", () => {
  // Three door footprints overlapping at their ends: a frame round (40, 40)–(60, 60) that encloses a pocket.
  const doors = [box(30, 30, 70, 40), box(30, 60, 70, 70), box(30, 30, 40, 70), box(60, 40, 70, 70)].map((b) =>
    makePath(Array.from(b.coords, (v) => v * 1000), undefined, true),
  );
  const sheet = box(0, 0, 200_000, 200_000);
  const pieces = keepClearOfCutouts(sheet, doors.map(cutout));

  it("the subtraction splits the whole-sheet region into the sheet with holes and the pocket the doors enclose", () => {
    expect(pieces).toHaveLength(2);
    const [w, pocket] = [...pieces].sort((a, b) => pathBounds(b).maxX - pathBounds(a).maxX);
    expect(pathBounds(w)).toEqual({ minX: 0, minY: 0, maxX: 200_000, maxY: 200_000 });
    expect(pathBounds(pocket)).toEqual({ minX: 40_000, minY: 40_000, maxX: 60_000, maxY: 60_000 });
  });

  it("objects near the pocket get {W, pocket}, the others {W}: one colour's passes alternate between the masks", () => {
    // Fills of one colour in document order, alternating far from and near the pocket.
    const fill = (x: number, y: number) => ({ kind: "fill", colour: 2, path: { coords: [x, y, x + 2000, y, x + 2000, y + 2000], closed: true } });
    const at = [[150_000, 150_000], [45_000, 45_000], [150_000, 10_000], [50_000, 50_000], [10_000, 150_000]];
    const json = { objectIdx: at.map((_, k) => k), symbolIdx: at.map(() => 0), passes: at.map(([x, y]) => fill(x, y)) };
    const stream = passStreamFromJson(json as never);
    const r = filterStream(stream, pieces.map((path) => ({ path, mode: "clip" as const, symbols: "all" as const })));
    expect(r.masks.map((m) => m.regions.length)).toEqual([1, 2]);
    expect(Array.from(r.maskIdx!)).toEqual([0, 1, 0, 1, 0]);

    const masked = passStreamFromJson({ ...json, masks: r.masks.map((m) => ({ regions: m.regions.map((p) => ({ coords: Array.from(p.coords), flags: Array.from(p.flags), closed: true })) })), maskIdx: Array.from(r.maskIdx!) } as never);
    const o = passStreamOperators(masked, { colours: [{ cmyk: [0, 0, 0, 0] }, { cmyk: [0, 0, 0, 0] }, { cmyk: [0, 0, 0, 1] }], mode: "cmyk", resources: {} as never });
    const clips = o.split("\n").filter((l) => l.endsWith(" W* n"));
    // Before M1: W five times and the pocket twice. Now W once (kept open) and the pocket once per run under it.
    expect(clips).toHaveLength(3);
    expect(clips.filter((l) => l.includes(" 200000 200000 l"))).toHaveLength(1);
    expect(o.split("\n").filter((l) => l === "q")).toHaveLength(3);
  });
});

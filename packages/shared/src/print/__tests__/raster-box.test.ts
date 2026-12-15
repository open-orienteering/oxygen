/**
 * M2 (course-print.md §6.3): the pixel box a PNG graphic is resampled to under an export quality.
 */
import { describe, expect, it } from "vitest";
import { type PrintSheet, parsePrintQuality, printGraphicBoxes, svgRasterBox, svgRasterDpi } from "../course-pages.js";

const sheet = (objects: unknown[], course: unknown[] = [], over: Partial<PrintSheet> = {}): PrintSheet =>
  ({
    paper: { widthMm: 210, heightMm: 297 },
    frame: { x: 0, y: 0, width: 200, height: 280 },
    window: { minX: 0, minY: 0, width: 200, height: 280 },
    objects,
    course: { structure: null, sites: [], appearance: {}, viewOptions: {}, objects: course },
    ...over,
  }) as unknown as PrintSheet;
const page = (graphicId: number, width: number, height: number, crop?: unknown) => ({ id: `i${graphicId}`, anchor: "page", kind: "image", graphicId, x: 0, y: 0, width, height, ...(crop ? { crop } : {}) });
const onMap = (graphicId: number, w: number, h: number) => ({ id: `m${graphicId}`, kind: "image", geometry: [{ x: 0, y: 0 }, { x: w, y: h }], props: { graphicId } });

describe("printGraphicBoxes (M2)", () => {
  // 1200 × 600 px at 25.4 × 12.7 mm is 1200 dpi.
  const sizes = new Map<number, [number, number]>([[1, [1200, 600]]]);

  it("one placement over the cap: resampled to the cap, aspect kept", () => {
    expect(printGraphicBoxes([sheet([page(1, 25.4, 12.7)])], sizes, "high").get(1)).toEqual([600, 300]);
    expect(printGraphicBoxes([sheet([page(1, 25.4, 12.7)])], sizes, "draft").get(1)).toEqual([300, 150]);
  });

  it("under the cap, Original, or of unknown size: no box", () => {
    expect(printGraphicBoxes([sheet([page(1, 101.6, 50.8)])], sizes, "high").has(1)).toBe(false);
    expect(printGraphicBoxes([sheet([page(1, 25.4, 12.7)])], sizes, "original").size).toBe(0);
    expect(printGraphicBoxes([sheet([page(2, 25.4, 12.7)])], sizes, "high").size).toBe(0);
  });

  it("the crop counts: half the source shown at a size needs the whole at twice it", () => {
    expect(printGraphicBoxes([sheet([page(1, 12.7, 12.7, { x: 0, y: 0, width: 0.5, height: 1 })])], sizes, "high").get(1)).toEqual([600, 300]);
  });

  it("two sizes of one graphic: the larger wins, over every printed sheet; a sheet with no copies does not count", () => {
    const sheets = [sheet([page(1, 12.7, 6.35)]), sheet([page(1, 25.4, 12.7)]), { ...sheet([page(1, 76.2, 38.1)]), copies: 0 }];
    expect(printGraphicBoxes(sheets, sizes, "high").get(1)).toEqual([600, 300]);
  });

  it("a course image counts at its map size times frame width over window width", () => {
    // 12.7 mm on the map, printed at twice the window's scale: 25.4 mm on paper.
    const s = sheet([], [onMap(1, 12.7, 6.35)], { window: { minX: 0, minY: 0, width: 100, height: 140 } as never });
    expect(printGraphicBoxes([s], sizes, "high").get(1)).toEqual([600, 300]);
  });

  it("the largest need over both axes decides; never larger than the stored size", () => {
    // Placed squashed: 25.4 mm wide, 25.4 mm high → height needs 600 px of 600.
    expect(printGraphicBoxes([sheet([page(1, 25.4, 25.4)])], sizes, "high").has(1)).toBe(false);
  });
});

describe("quality helpers (M2)", () => {
  it("SVG density: Draft 300, High and Original 600", () => {
    expect([svgRasterDpi("draft"), svgRasterDpi("high"), svgRasterDpi("original"), svgRasterDpi(undefined)]).toEqual([300, 600, 600, 600]);
    expect(svgRasterBox(25.4, 12.7, undefined, 300)).toEqual([300, 150]);
  });

  it("parsePrintQuality: absent, one of three, or null", () => {
    expect(parsePrintQuality(undefined)).toBeUndefined();
    expect(parsePrintQuality("draft")).toBe("draft");
    expect(parsePrintQuality("ultra")).toBeNull();
    expect(parsePrintQuality(["high"])).toBeNull();
    expect(parsePrintQuality("")).toBeNull();
  });
});

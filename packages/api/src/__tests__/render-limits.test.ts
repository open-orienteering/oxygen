/** How large a picture may be (docs/course-print.md §8.8). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRenderQuery, renderBox, RenderInputError, renderMaxDpi } from "../course-maps/render-limits.js";

const A4 = { widthMm: 210, heightMm: 297 };
const A3 = { widthMm: 297, heightMm: 420 };

afterEach(() => vi.unstubAllEnvs());

describe("renderBox", () => {
  it("draws a whole sheet at 150 dpi, and at no more", () => {
    expect(renderBox(A4, {})).toMatchObject({ dpi: 150, widthPx: 1240, heightPx: 1754, left: 0, top: 0, notes: [] });
    const more = renderBox(A4, { dpi: 300 });
    expect(more).toMatchObject({ dpi: 150, notes: [expect.stringContaining("whole sheet")] });
  });

  it("draws a region at up to 300 dpi, where it lies on the paper", () => {
    expect(renderBox(A4, { region: { x: 25.4, y: 50.8, width: 50.8, height: 25.4 }, dpi: 300 })).toEqual({
      dpi: 300,
      widthPx: 600,
      heightPx: 300,
      left: 300,
      top: 600,
      regionMm: { x: 25.4, y: 50.8, width: 50.8, height: 25.4 },
      notes: [],
    });
  });

  it("lowers the dpi of an A3 sheet until its long side fits, and says so", () => {
    const box = renderBox(A3, {});
    expect(box.dpi).toBe(120);
    expect(Math.max(box.widthPx, box.heightPx)).toBeLessThanOrEqual(2000);
    expect(box.notes).toEqual([expect.stringContaining("120 dpi")]);
  });

  it("cuts a region at the paper's edge and refuses one outside it", () => {
    const box = renderBox(A4, { region: { x: 200, y: 290, width: 50, height: 50 } });
    expect(box.regionMm).toEqual({ x: 200, y: 290, width: 10, height: 7 });
    expect(box.notes).toEqual([expect.stringContaining("cut")]);
    expect(() => renderBox(A4, { region: { x: 210, y: 0, width: 50, height: 50 } })).toThrow(RenderInputError);
  });

  it("MCP_RENDER_MAX_DPI lowers the limits and never raises them", () => {
    const region = { x: 0, y: 0, width: 20, height: 20 };
    vi.stubEnv("MCP_RENDER_MAX_DPI", "100");
    expect(renderBox(A4, {}).dpi).toBe(100);
    expect(renderBox(A4, { region, dpi: 300 }).dpi).toBe(100);
    expect(renderBox(A4, {}).notes.join()).not.toContain("region");
    vi.stubEnv("MCP_RENDER_MAX_DPI", "600");
    expect(renderBox(A4, { dpi: 300 }).dpi).toBe(150);
    expect(renderBox(A4, { region, dpi: 1200 }).dpi).toBe(300);
  });

  it("a limit that is no number turns pictures off: it says what may leave", () => {
    for (const raw of ["0", "off", "-1", "99.5"]) {
      vi.stubEnv("MCP_RENDER_MAX_DPI", raw);
      expect(renderMaxDpi(), raw).toBe(0);
    }
    vi.stubEnv("MCP_RENDER_MAX_DPI", " ");
    expect(renderMaxDpi()).toBe(300);
  });

  it("holds for landscape, long and tiny paper", () => {
    expect(renderBox({ widthMm: 297, heightMm: 210 }, {})).toMatchObject({ dpi: 150, widthPx: 1754, heightPx: 1240 });
    expect(renderBox({ widthMm: 2000, heightMm: 300 }, {})).toMatchObject({ dpi: 25, widthPx: 1969 });
    expect(renderBox({ widthMm: 10, heightMm: 10 }, { dpi: 25 })).toMatchObject({ widthPx: 10, heightPx: 10 });
  });
});

describe("parseRenderQuery", () => {
  it("reads the query as the tool's input", () => {
    expect(parseRenderQuery({ sheet: "3", variant: "AB", region: "1,2,30,40", dpi: "200" })).toEqual({
      sheet: 3,
      variant: "AB",
      region: { x: 1, y: 2, width: 30, height: 40 },
      dpi: 200,
    });
    expect(parseRenderQuery({ sheet: "3" })).toEqual({ sheet: 3 });
  });

  it.each([{}, { sheet: "x" }, { sheet: "1", region: "1,2,3" }, { sheet: "1", region: "1,2,30," }, { sheet: "1", dpi: "24" }, { sheet: ["1", "2"] }])(
    "refuses %o",
    (query) => {
      expect(() => parseRenderQuery(query)).toThrow(RenderInputError);
    },
  );
});

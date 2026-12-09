import { describe, expect, it } from "vitest";
import { layoutLabel } from "../useCourseMapsOverview";

/** docs/course-maps.md, "The Courses page's overview" (K7a): a map's layout as the Layout column and the `layout:` search name it. */
describe("layoutLabel", () => {
  const orientation = (o: "portrait" | "landscape") => (o === "landscape" ? "Landscape" : "Portrait");

  it("names a standard paper, its orientation and the scale", () => {
    expect(layoutLabel({ paper: "A4", orientation: "portrait", printScale: 10000 }, orientation)).toBe("A4 · Portrait · 1:10000");
    expect(layoutLabel({ paper: "A3", orientation: "landscape", printScale: 7500 }, orientation)).toBe("A3 · Landscape · 1:7500");
  });

  it("names a custom paper by its sizes in whole mm", () => {
    expect(layoutLabel({ paper: "custom", orientation: "landscape", paperWidthMm: 320.4, paperHeightMm: 450, printScale: 4000 }, orientation)).toBe("320×450 mm · Landscape · 1:4000");
    // Sizes a custom paper should always carry: without them the label still reads.
    expect(layoutLabel({ paper: "custom", orientation: "portrait", printScale: 4000 }, orientation)).toBe("0×0 mm · Portrait · 1:4000");
  });

  it("reads anything but landscape as portrait", () => {
    expect(layoutLabel({ paper: "A4", orientation: "", printScale: 15000 }, orientation)).toBe("A4 · Portrait · 1:15000");
  });
});

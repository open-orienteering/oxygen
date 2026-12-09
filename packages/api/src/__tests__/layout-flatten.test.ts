/**
 * The flatten of existing maps (slice K, K16a; docs/course-layout.md §6 "Carrying existing rows over";
 * research 11-layout-model §5 "The flatten job"): the pure parts. What a row's own layout is and how many of its
 * objects are its template's, which templates' objects become shared page objects and which are copied into
 * each map, the event's overprint sizes, and what the dry run says.
 */
import { describe, expect, it } from "vitest";
import { type CourseMapObject, defaultMapAppearance, ownLayoutOfRow } from "@oxygen/shared";
import { liftedLayout, readRowLayout } from "../course-maps/flatten.js";

const text = (id: string, value = id): CourseMapObject => ({ id, anchor: "page", kind: "text", x: 10, y: 10, text: value, fontSizeMm: 4, color: "#000000" }) as CourseMapObject;

const settings = { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance: defaultMapAppearance };
const template = (over: Record<string, unknown> = {}) => ({ paper: "A4", orientation: "portrait", paperWidthMm: null, paperHeightMm: null, printScale: 10000, settings, objects: [text("title"), text("logo")], ...over });
const legacy = (over: Record<string, unknown> = {}) => ({ name: "Blå", kind: "course", props: {}, overrides: { printScale: 7500 }, objects: [text("own")], layout: null, template: template(), ...over });

describe("a row's own layout (K16a step 1)", () => {
  it("a legacy row: the resolved layout and how many leading objects are its template's; lifted, those are left out", () => {
    const read = readRowLayout(legacy());
    if (typeof read === "string") throw new Error(read);
    expect(read.layout).toEqual(ownLayoutOfRow(legacy()));
    expect(read.under).toBe(2);
    expect(read.layout.objects.map((o) => o.id)).toEqual(["title", "logo", "own"]);
    const lifted = liftedLayout(read);
    expect(lifted.objects.map((o) => o.id)).toEqual(["own"]);
    expect({ ...lifted, objects: [] }).toEqual({ ...read.layout, objects: [] });
    // Without own objects every object is the template's.
    const bare = readRowLayout(legacy({ objects: [] }));
    expect(bare).toMatchObject({ under: 2 });
  });

  it("a flat row has no template objects; a row without a template has no layout; stored JSON that does not parse is unreadable", () => {
    const flat = { ...legacy(), layout: ownLayoutOfRow(legacy()) };
    expect(readRowLayout(flat)).toEqual({ layout: flat.layout, under: 0 });
    expect(readRowLayout(legacy({ template: null }))).toBe("noLayout");
    expect(readRowLayout(legacy({ overrides: { printScale: "big" } }))).toBe("unreadable");
    expect(readRowLayout(legacy({ objects: "none" }))).toBe("unreadable");
    expect(readRowLayout(legacy({ template: template({ settings: { mapFrame: 3 } }) }))).toBe("unreadable");
    expect(readRowLayout({ ...legacy(), layout: { paper: "A9" } })).toBe("unreadable");
  });
});

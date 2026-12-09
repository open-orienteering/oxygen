/**
 * `resolveSheet` (docs/course-print.md §5): the resolved layout as the
 * composer's page input — paper, frame, window, the course layer's
 * structure and sites, the authored leg gaps of the stored structure and
 * the controls' circle gaps, label offsets, all-controls, the description block.
 */

import { describe, expect, it } from "vitest";
import { defaultMapAppearance } from "../course-maps/schema.js";
import { resolveSheet, type ResolveSheetInput } from "../course-maps/resolve-sheet.js";

const template = {
  paper: "A4",
  orientation: "portrait",
  paperWidthMm: null,
  paperHeightMm: null,
  printScale: 10000,
  settings: {
    printMarginMm: 3,
    mapFrame: { x: 8, y: 8, width: 194, height: 281 },
    description: { visible: true, x: 150, y: 12, cellSizeMm: 6 },
    appearance: { ...defaultMapAppearance, circleRadiusMm: defaultMapAppearance.circleRadiusMm * 1.2 },
  },
  objects: [{ id: "t", anchor: "page", kind: "text", x: 10, y: 280, text: "{course}", fontSizeMm: 4, color: "#000000" }],
};

// The start and finish rows the caller resolves (`layoutCourseEnds`); the
// layout reads no GeoJSON (course-print.md §5.2).
const start = { id: "S1", codes: "", name: "Start 1", status: "start", kind: "start", xpos: -30, ypos: 0 };
const finish = { id: "F1", codes: "", name: "Mål 1", status: "finish", kind: "finish", xpos: 30, ypos: 0 };

const controls = [
  { id: "c31", codes: "31", xpos: -20, ypos: 0, description: { d: "2.004" }, labelOffset: { dx: 0, dy: 6 } },
  { id: "c32", codes: "32", xpos: 20, ypos: 0 },
];

const base = (over: Partial<ResolveSheetInput> = {}): ResolveSheetInput => ({
  kind: "course",
  template,
  course: { name: "Blue", lengthM: 2300, climbM: 45, start, finish, classes: [{ name: "H21" }], controls },
  mapScale: 15000,
  meridianTiltDeg: 2,
  event: { name: "Test", date: new Date("2026-10-24T00:00:00Z") },
  mapName: "Blue map",
  ...over,
});

describe("resolveSheet", () => {
  it("paper, frame and window from the layout; the window rotation is −tilt", () => {
    const { sheet, layout } = resolveSheet(base());
    expect(sheet.paper).toEqual({ widthMm: 210, heightMm: 297 });
    expect(sheet.frame).toEqual(template.settings.mapFrame);
    expect(sheet.window).toEqual(layout.window);
    expect(sheet.window.rotationDeg).toBe(-2);
    expect(sheet.course.viewOptions).toEqual({ allControls: false, labelMode: "sequence" });
    expect(sheet.course.appearance.circle).toBeCloseTo(1.2, 9);
    expect(sheet.label).toBe("Blue");
    expect(sheet.textValues.course).toBe("Blue");
    expect(sheet.objects).toHaveLength(1);
  });

  it("structure: start → controls → finish with roles, sites unique, label offsets from the stored positions", () => {
    const { sheet } = resolveSheet(base());
    const s = sheet.course.structure;
    if (!s || Array.isArray(s)) throw new Error("one structure");
    const one = s as Exclude<typeof s, readonly unknown[]>;
    expect(one.items.map((i) => [i.siteId, i.role])).toEqual([["S1", "start"], ["c31", "control"], ["c32", "control"], ["F1", "finish"]]);
    expect(sheet.course.sites.map((x) => x.id)).toEqual(["S1", "c31", "c32", "F1"]);
    expect(one.labelOffsets).toEqual({ c31: { dx: 0, dy: 6 } });
  });

  const U31 = "00000000-0000-4000-8000-000000000031";
  const U32 = "00000000-0000-4000-8000-000000000032";
  const uuidControls = [{ ...controls[0], id: U31, circleGaps: [{ start: 10, end: 40 }] }, { ...controls[1], id: U32 }];
  const stored = (items: unknown[]) => ({ version: 1, id: "00000000-0000-4000-8000-0000000000c1", orderMode: "ordered", items });

  it("no stored structure: no authored legs or gaps — the course layer derives them", () => {
    const one = resolveSheet(base()).sheet.course.structure as { items: { leg?: unknown }[] };
    expect(one.items.every((i) => i.leg === undefined)).toBe(true);
  });

  it("the stored structure's leg gaps land on the item the leg runs into, aligned past the start and finish", () => {
    const gaps = [{ from: 0.4, to: 0.6 }];
    const input = base({
      course: { ...base().course!, controls: uuidControls },
      structure: stored([{ siteId: U31 }, { siteId: U32, leg: { gaps } }]),
    });
    const one = resolveSheet(input).sheet.course.structure as { items: { siteId: string; leg?: unknown }[] };
    expect(one.items.map((i) => [i.siteId, i.leg])).toEqual([["S1", undefined], [U31, undefined], [U32, { gaps }], ["F1", undefined]]);
    // An invalid column is ignored.
    const bad = resolveSheet({ ...input, structure: { nope: true } }).sheet.course.structure as { items: { leg?: unknown }[] };
    expect(bad.items.every((i) => i.leg === undefined)).toBe(true);
  });

  it("the whole stored leg reaches the sheet: style and bends print with the gaps (F1, course-layer.md §10.1)", () => {
    const leg = { style: "marked_route" as const, bends: [{ x: 12, y: 3 }], gaps: [{ from: 0.4, to: 0.6 }] };
    const input = base({
      course: { ...base().course!, controls: uuidControls },
      structure: stored([{ siteId: U31, leg: { style: "none" as const } }, { siteId: U32, leg }]),
    });
    const one = resolveSheet(input).sheet.course.structure as { items: { siteId: string; leg?: unknown }[] };
    expect(one.items.map((i) => [i.siteId, i.leg])).toEqual([["S1", undefined], [U31, undefined], [U32, leg], ["F1", undefined]]);
  });

  it("a structure whose first site is not in the layout (an explicit start the layout does not draw) aligns on the first shared site", () => {
    const gaps = [{ from: 0.2, to: 0.3 }];
    const input = base({
      course: { ...base().course!, controls: uuidControls },
      structure: stored([{ siteId: "00000000-0000-4000-8000-0000000000aa" }, { siteId: U31 }, { siteId: U32, leg: { gaps } }]),
    });
    const one = resolveSheet(input).sheet.course.structure as { items: { siteId: string; leg?: unknown }[] };
    expect(one.items.find((i) => i.siteId === U32)!.leg).toEqual({ gaps });
  });

  it("sites carry the controls' circle gaps", () => {
    const { sheet } = resolveSheet(base({ course: { ...base().course!, controls: uuidControls } }));
    expect(sheet.course.sites.find((x) => x.id === U31)!.circleGaps).toEqual([{ start: 10, end: 40 }]);
    expect(sheet.course.sites.find((x) => x.id === U32)!.circleGaps).toBeUndefined();
  });

  it("description block from the template position with the IOF header; hidden → null", () => {
    const { sheet } = resolveSheet(base());
    expect(sheet.description).toMatchObject({ x: 150, y: 12, cellSizeMm: 6, title: "Blue", header: { eventName: "Test", courseName: "Blue" } });
    expect(sheet.description!.rows.map((r) => r.kind ?? "control")).toEqual(["start", "control", "control", "finish"]);
    const hidden = resolveSheet(base({ template: { ...template, settings: { ...template.settings, description: { ...template.settings.description, visible: false } } } }));
    expect(hidden.sheet.description).toBeNull();
  });

  it("all-controls: no structure, every placed control a site, code labels", () => {
    const { sheet } = resolveSheet(
      base({
        kind: "all_controls",
        course: null,
        allControls: [
          { id: "a", codes: "41", xpos: 1, ypos: 2 },
          { id: "b", codes: "42", xpos: 3, ypos: 4 },
          { id: "z", codes: "43", xpos: 0, ypos: 0 },
          { id: "s", codes: "", status: "start", xpos: 5, ypos: 5 },
        ],
      }),
    );
    expect(sheet.course.structure).toBeNull();
    expect(sheet.course.viewOptions).toMatchObject({ allControls: true, labelMode: "code" });
    expect(sheet.course.sites.map((s) => [s.id, s.kind])).toEqual([["s", "start"], ["a", "control"], ["b", "control"]]);
    expect(sheet.label).toBe("Blue map");
  });

  it("controlNames (course-layout.md §8): a setter sheet's override reaches the view options with the names on the sites; the all-controls and course sheets ignore it", () => {
    const allControls = [
      { id: "a", codes: "41", name: "K", xpos: 1, ypos: 2 },
      { id: "b", codes: "42", name: "", xpos: 3, ypos: 4 },
    ];
    const on = resolveSheet(base({ kind: "setter", course: null, allControls, overrides: { controlNames: true } })).sheet;
    expect(on.course.viewOptions.controlNames).toBe(true);
    expect(on.course.sites.map((s) => [s.id, s.name])).toEqual([["a", "K"], ["b", undefined]]);
    const off = resolveSheet(base({ kind: "setter", course: null, allControls })).sheet;
    expect("controlNames" in off.course.viewOptions).toBe(false);
    const all = resolveSheet(base({ kind: "all_controls", course: null, allControls, overrides: { controlNames: true } }));
    expect(all.layout.controlNames).toBe(false);
    expect("controlNames" in all.sheet.course.viewOptions).toBe(false);
    const course = resolveSheet(base({ overrides: { controlNames: true } }));
    expect(course.layout.controlNames).toBe(false);
    expect("controlNames" in course.sheet.course.viewOptions).toBe(false);
  });

  it("the event's auto cuts off reach the sheet's view options (course-layer.md §3.4); on or absent adds no key", () => {
    expect(resolveSheet(base({ autoCuts: false })).sheet.course.viewOptions.autoCuts).toBe(false);
    expect("autoCuts" in resolveSheet(base({ autoCuts: true })).sheet.course.viewOptions).toBe(false);
    expect("autoCuts" in resolveSheet(base()).sheet.course.viewOptions).toBe(false);
  });

  it("free order: ordered flag carried, no legs", () => {
    const { sheet } = resolveSheet(base({ course: { ...base().course!, orderMode: "free_order" } }));
    expect((sheet.course.structure as { orderMode: string }).orderMode).toBe("free_order");
    expect(sheet.course.viewOptions.labelMode).toBe("code");
  });
});

describe("shared page objects on the sheet (K5a, course-print.md §5)", () => {
  const rect = (id: string) => ({ id, anchor: "page" as const, kind: "rectangle" as const, x: 10, y: 10, width: 20, height: 10, fillMode: "none" as const });
  const ids = (input: ResolveSheetInput) => resolveSheet(input).sheet.objects.map((o) => o.id);

  it("are drawn between the template's objects and the map's own, and are not part of the map's document", () => {
    const input = base({ objects: [rect("own")], sharedObjects: [rect("s1"), rect("s2")] });
    expect(ids(input)).toEqual(["t", "s1", "s2", "own"]);
    expect(resolveSheet(input).layout.document.objects.map((o) => o.id)).toEqual(["t", "own"]);
    // Without own objects they come last; without a template's, first.
    expect(ids(base({ sharedObjects: [rect("s1")] }))).toEqual(["t", "s1"]);
    expect(ids(base({ template: { ...template, objects: [] }, objects: [rect("own")], sharedObjects: [rect("s1")] }))).toEqual(["s1", "own"]);
  });

  it("none, or an empty list, leaves the sheet as it was", () => {
    const plain = resolveSheet(base({ objects: [rect("own")] }));
    expect(resolveSheet(base({ objects: [rect("own")], sharedObjects: [] })).sheet).toEqual(plain.sheet);
    expect(plain.sheet.objects).toBe(plain.layout.document.objects);
  });
});


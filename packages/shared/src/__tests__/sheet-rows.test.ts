/**
 * Course-map rows → sheets (docs/course-print.md §4.6, §5; course-layout.md
 * §6, §8): the class, variant and all-variations rows, the shared window of
 * a root's pages, a setter sheet's group, and `sheetForMapRow` as
 * `resolveSheet` over `sheetInputForMapRow`. The integration tests
 * (`setter-maps`, `variant-pages`, `course-crossings`) cover the rows as the
 * database gives them; these pin the pure rules.
 */

import { describe, expect, it } from "vitest";
import { allControlsSheetPropsSchema, defaultMapAppearance, labelOffsetsSchema, setterSheetPropsSchema, type CourseMapObject } from "../course-maps/schema.js";
import { layoutTemplateSource, storedLayoutOf } from "../course-maps/resolve-layout.js";
import { resolveSheet } from "../course-maps/resolve-sheet.js";
import { courseLayer } from "../course/layer.js";
import { isomContext } from "../course/__tests__/helpers.js";
import type { StoredCourseObject } from "../course/objects.js";
import {
  type MapRowContext,
  type PrintMapRow,
  type StoredPageObject,
  allVariationsRow,
  allVariationsSuffix,
  isFlatRow,
  frozenKindOf,
  isFrozenMapRow,
  labelOffsetsOfRow,
  layoutSourceOfRow,
  ownLayoutOfRow,
  rowForClass,
  rowForVariant,
  setterControlIds,
  pageObjectInScope,
  leftOnAnotherPaper,
  type MapOnPaper,
  sharedObjectsOfMapRow,
  sharedWindowCentre,
  sheetForMapRow,
  sheetInputForMapRow,
} from "../course-maps/sheet-rows.js";

const template = (printScale: number) => ({
  paper: "A4",
  orientation: "portrait",
  paperWidthMm: null,
  paperHeightMm: null,
  printScale,
  settings: { printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance: defaultMapAppearance },
  objects: [],
});

const S = { id: "S1", seq: 1, codes: "", name: "Start 1", status: "start", kind: "start", xpos: -30, ypos: 0 };
const F = { id: "F1", seq: 2, codes: "", name: "Mål 1", status: "finish", kind: "finish", xpos: 30, ypos: 0 };
const A = { id: "A", seq: 3, codes: "31", name: "", status: "ok", kind: "control", xpos: -10, ypos: 10 };
const B = { id: "B", seq: 4, codes: "32", name: "", status: "ok", kind: "control", xpos: 10, ypos: -10 };
const C = { id: "C", seq: 5, codes: "33", name: "", status: "ok", kind: "control", xpos: 40, ypos: 40 };

const ctx: MapRowContext = {
  event: { name: "Test", date: new Date("2026-10-24T00:00:00Z") },
  allControls: [S, F, A, B, C],
  mapInfo: { scale: 10000, meridianTiltDeg: 0 },
};

const courseOf = (structure: unknown = null) => ({
  id: "course-1",
  name: "Blue",
  lengthM: 2300,
  climbM: 45,
  orderMode: "ordered" as const,
  structure,
  startName: "Start 1",
  finishControlId: "F1",
  firstAsStart: false,
  lastAsFinish: false,
  descriptionInstructions: null,
  classes: [{ name: "H21" }, { name: "D21" }],
  courseControls: [{ control: A }, { control: B }],
});

const row = (over: Partial<PrintMapRow> = {}): PrintMapRow => ({
  name: "Blue map",
  kind: "course",
  overrides: {},
  objects: [],
  windowCenter: null,
  template: template(10000),
  course: courseOf(),
  ...over,
});

/** A root with one group: S → (A | B) → F. */
const grouped = {
  version: 1,
  id: "course-1",
  orderMode: "ordered",
  items: [
    { siteId: "S1" },
    { kind: "variation", id: "g", alternatives: [{ label: "A", items: [{ siteId: "A" }] }, { label: "B", items: [{ siteId: "B" }] }] },
    { siteId: "F1" },
  ],
};

describe("rowForClass (course-layout.md §6)", () => {
  it("a course sheet printed for a class takes the class's template and scale; the header names that class only", () => {
    const own = template(7500);
    const out = rowForClass(row({ overrides: { printScale: 15000 } }), { name: "D21", printScale: 5000, sheetTemplate: own }, false);
    expect(out.template).toBe(own);
    expect(out.overrides).toEqual({ printScale: 5000 });
    expect(out.course?.classes).toEqual([{ name: "D21" }]);
  });

  it("a class template without a class scale drops the sheet's scale override; a class sheet keeps its own", () => {
    const own = template(7500);
    expect(rowForClass(row({ overrides: { printScale: 15000 } }), { name: "D21", printScale: null, sheetTemplate: own }, false).overrides).toEqual({});
    const classSheet = rowForClass(row({ overrides: { printScale: 15000 } }), { name: "D21", printScale: 5000, sheetTemplate: own }, true);
    expect(classSheet.overrides).toEqual({ printScale: 15000 });
    expect(classSheet.template).toEqual(template(10000));
  });
});

describe("rowForVariant and allVariationsRow (course-print.md §4.6)", () => {
  it("draws the child's course but keeps the root's id and classes", () => {
    const child = { ...courseOf(), name: "Blue AB", lengthM: 2500, variantKey: "AB", courseControls: [{ control: B }] };
    const out = rowForVariant(row({ course: courseOf(grouped) }), child);
    expect(out.variantKey).toBe("AB");
    expect(out.rootStructure).toEqual(grouped);
    expect(out.course).toMatchObject({ id: "course-1", name: "Blue AB", lengthM: 2500, classes: [{ name: "H21" }, { name: "D21" }] });
  });

  it("names the all-variations page by its keys, cut after five", () => {
    expect(allVariationsSuffix(["AB", "BA"])).toBe("AB/BA");
    expect(allVariationsSuffix(["A", "B", "C", "D", "E", "F"])).toBe("A/B/C/D/E/…");
    expect(allVariationsRow(row(), ["AB", "BA"]).course?.name).toBe("Blue AB/BA");
  });
});

describe("sharedWindowCentre (course-print.md §4.6)", () => {
  it("is null without groups", () => {
    expect(sharedWindowCentre(null, { start: S, finish: F }, ctx.allControls)).toBeNull();
  });

  it("centres a root's pages on every alternative and the ends", () => {
    expect(sharedWindowCentre(grouped, { start: S, finish: F }, ctx.allControls)).toEqual({ x: 0, y: 0 });
  });
});

describe("sheetInputForMapRow / sheetForMapRow", () => {
  it("resolves the course's ends by the sequence rule and is resolveSheet over the input", () => {
    const input = sheetInputForMapRow(row(), ctx);
    expect(input.course?.start?.id).toBe("S1");
    expect(input.course?.finish?.id).toBe("F1");
    expect(input.course?.controls.map((c) => c.id)).toEqual(["A", "B"]);
    expect(sheetForMapRow(row(), ctx)).toEqual(resolveSheet(input).sheet);
  });

  it("a setter sheet lists its group's sites only, with no course", () => {
    expect(setterControlIds({ setter: 1, controlIds: ["A", "C"] })).toEqual(new Set(["A", "C"]));
    expect(setterControlIds("nonsense")).toEqual(new Set());
    const input = sheetInputForMapRow(row({ kind: "setter", props: { setter: 1, controlIds: ["A", "C"] }, course: null }), ctx);
    expect(input.course).toBeNull();
    expect(input.allControls?.map((c) => c.id)).toEqual(["A", "C"]);
  });

  it("an attached object prints where its control (a row UUID) is now, and not on a sheet without it (J10, course-layer.md §8.3)", () => {
    const area = (dx: number, attach?: StoredCourseObject["attach"]): StoredCourseObject => ({
      id: "uuid-obj", seq: 7, scope: { all: true }, z: 0, version: 0n, kind: "oob_area", props: {},
      geometry: [{ x: 5 + dx, y: -15 }, { x: 15 + dx, y: -15 }, { x: 10 + dx, y: -5 }], ...(attach ? { attach } : {}),
    });
    // B stands at (10, −10); attached when it stood 20 mm west: printed 20 mm east of its stored place.
    const layerOf = (r: PrintMapRow, objects: StoredCourseObject[]) => {
      const sheet = sheetForMapRow(r, { ...ctx, courseObjects: objects });
      return courseLayer({ ...sheet.course, objects: sheet.course.objects ?? [], document: isomContext() });
    };
    const attached = layerOf(row(), [area(-20, { controlId: "B", at: { x: -10, y: -10 } })]);
    const placed = layerOf(row(), [area(0)]);
    expect(attached.objects).toEqual(placed.objects);
    // A setter sheet of A and C only does not draw B: the object is left out.
    const setter = row({ kind: "setter", props: { setter: 1, controlIds: ["A", "C"] }, course: null });
    expect(layerOf(setter, [area(-20, { controlId: "B", at: { x: -10, y: -10 } })]).objects).toEqual(layerOf(setter, []).objects);
  });

  it("refuses a row without a template", () => {
    expect(() => sheetInputForMapRow(row({ template: null }), ctx)).toThrow(/no template/);
  });
});

describe("the read rule: a flat row is read from its own layout (K4a, course-print.md §5)", () => {
  const text: CourseMapObject = { id: "t", anchor: "page", kind: "text", x: 20, y: 5, text: "{course}", fontSizeMm: 5, color: "#000000" } as CourseMapObject;
  const own: CourseMapObject = { id: "r", anchor: "page", kind: "rectangle", x: 30, y: 200, width: 40, height: 20, fillMode: "whiteout" } as CourseMapObject;
  /** A legacy row with everything a merge has: template objects, an override of each kind, own objects, sizes of its own. */
  const legacy = (over: Partial<PrintMapRow> = {}): PrintMapRow => row({
    template: { ...template(10000), objects: [text], settings: { ...template(10000).settings, appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } } },
    overrides: { printScale: 7500, mapFrame: { x: 10, y: 30, width: 190, height: 250 }, description: { x: 20, cellSizeMm: 5 } },
    objects: [own],
    windowCenter: { x: 3, y: -4 },
    ...over,
  });
  /** The same row made flat: its resolved document stored, the legacy columns left as they were. */
  const docOf = (r: PrintMapRow) => resolveSheet(sheetInputForMapRow(r, ctx)).layout.document;
  const flatOf = (r: PrintMapRow, props?: unknown): PrintMapRow => ({ ...r, layout: storedLayoutOf(docOf(r)), ...(props !== undefined ? { props } : {}) });

  it("layout: null and no layout are legacy; an object is flat", () => {
    expect(isFlatRow(row())).toBe(false);
    expect(isFlatRow(row({ layout: null }))).toBe(false);
    expect(isFlatRow(flatOf(row()))).toBe(true);
    expect(sheetForMapRow(row({ layout: null }), ctx)).toEqual(sheetForMapRow(row(), ctx));
  });

  it("a row made flat resolves to the sheet it had: a course sheet, a part, the all-controls sheet, a setter map with names", () => {
    const rows: PrintMapRow[] = [
      legacy(),
      legacy({ sectionIndex: 1 }),
      legacy({ kind: "all_controls", course: null }),
    ];
    for (const r of rows) expect(sheetForMapRow(flatOf(r), ctx), `${r.kind} ${r.sectionIndex ?? ""}`).toEqual(sheetForMapRow(r, ctx));
    // A setter map: Show names moves from the legacy `overrides` to `props` on the flat row.
    const group = { setter: 1, controlIds: ["A", "C"] };
    const setter = legacy({ kind: "setter", course: null, props: group, overrides: { controlNames: true, description: { cellSizeMm: 5 } } });
    const named = sheetForMapRow(setter, ctx);
    expect(named.course.viewOptions.controlNames).toBe(true);
    expect(sheetForMapRow(flatOf(setter, { ...group, controlNames: true }), ctx)).toEqual(named);
    // Without the key on `props` a flat setter map shows no names, whatever its legacy overrides say.
    expect(sheetForMapRow(flatOf(setter), ctx).course.viewOptions.controlNames).toBeUndefined();
  });

  it("a flat row reads nothing else: not its template, not its overrides, not its objects; it resolves without a template", () => {
    const r = legacy();
    const before = sheetForMapRow(r, ctx);
    const flat = flatOf(r);
    const other: PrintMapRow = { ...flat, template: { ...template(4000), paper: "A3", orientation: "landscape", objects: [] }, overrides: { printScale: 15000 }, objects: [] };
    expect(sheetForMapRow(other, ctx)).toEqual(before);
    expect(sheetForMapRow({ ...flat, template: null }, ctx)).toEqual(before);
    // A legacy row without a template still throws.
    expect(() => sheetInputForMapRow(legacy({ template: null }), ctx)).toThrow(/no template/);
  });

  it("a stored layout that does not parse throws, as stored overrides do", () => {
    expect(() => sheetForMapRow(row({ layout: { paper: "A4" } }), ctx)).toThrow();
  });

  it("storedLayoutOf keeps a document whole and its sizes only when they are not the defaults; layoutTemplateSource gives them back", () => {
    const doc = docOf(legacy());
    const stored = storedLayoutOf(doc);
    expect(stored).toEqual(doc);
    expect(stored.objects.map((o) => o.id)).toEqual(["t", "r"]);
    const plain = docOf(row());
    expect(storedLayoutOf(plain)).not.toHaveProperty("appearance");
    expect(layoutTemplateSource(storedLayoutOf(plain))).toMatchObject({ paper: "A4", paperWidthMm: null, paperHeightMm: null, printScale: 10000, objects: [] });
    expect((layoutTemplateSource(storedLayoutOf(plain)).settings as { appearance: unknown }).appearance).toEqual(defaultMapAppearance);
    expect(layoutSourceOfRow(flatOf(legacy()))).toMatchObject({ overrides: {}, objects: stored.objects });
    // A purple of its own alone is kept too (K16 drops it at the flatten); its spelling's case alone is not a difference.
    expect(storedLayoutOf({ ...plain, appearance: { ...defaultMapAppearance, purple: "#aa00ff" } }).appearance).toEqual({ ...defaultMapAppearance, purple: "#aa00ff" });
    expect(storedLayoutOf({ ...plain, appearance: { ...defaultMapAppearance, purple: defaultMapAppearance.purple.toUpperCase() } })).not.toHaveProperty("appearance");
  });

  it("ownLayoutOfRow: a flat row's layout as stored; a legacy row's resolved document, which printed as a flat row is the same sheet (K8b)", () => {
    const flat = flatOf(legacy());
    expect(ownLayoutOfRow(flat)).toEqual(flat.layout);
    for (const r of [legacy(), legacy({ sectionIndex: 1 }), legacy({ kind: "all_controls", course: null }), legacy({ kind: "setter", course: null, props: { setter: 1, controlIds: ["A", "C"] } }), row()]) {
      const made: PrintMapRow = { ...r, layout: ownLayoutOfRow(r) };
      expect(made.layout, r.kind).toEqual(storedLayoutOf(docOf(r)));
      expect(sheetForMapRow(made, ctx), r.kind).toEqual(sheetForMapRow(r, ctx));
    }
    // The template's objects come first, then the row's own; a legacy row without a template has no layout to give.
    expect(ownLayoutOfRow(legacy()).objects.map((o) => o.id)).toEqual(["t", "r"]);
    expect(() => ownLayoutOfRow(legacy({ template: null }))).toThrow(/no template/);
  });

  it("rowForClass leaves a flat row's layout alone: the header names the class, no template or scale is swapped (course-layout.md §6)", () => {
    const flat = flatOf(legacy());
    const cls = { name: "D21", printScale: 4000, sheetTemplate: { ...template(4000), paper: "A3" } };
    const printed = rowForClass(flat, cls, false);
    expect(printed.course?.classes).toEqual([{ name: "D21" }]);
    expect(printed.template).toBe(flat.template);
    expect(printed.overrides).toBe(flat.overrides);
    expect(printed.layout).toBe(flat.layout);
    expect(docOf(printed).printScale).toBe(7500);
    expect(docOf(printed).paper).toBe("A4");
  });

  it("old class rows (K14): a row of a class is frozen; printed for its class it keeps its own template and scale, legacy or flat", () => {
    const ids = (over: { kind?: string; courseId?: string | null; classId?: string | null } = {}) => ({ kind: "course", courseId: "c", classId: null, ...over });
    expect(isFrozenMapRow(ids({ classId: "c1" }))).toBe(true);
    expect(isFrozenMapRow(ids())).toBe(false);
    expect(isFrozenMapRow(ids({ kind: "all_controls", courseId: null }))).toBe(false);
    expect(isFrozenMapRow(ids({ kind: "setter", courseId: null }))).toBe(false);
    // The class's stored override is not read for its own old row: the row is printed as it is.
    const cls = { name: "D21", printScale: 4000, sheetTemplate: { ...template(4000), paper: "A3" } };
    const old = legacy({ classId: "c1" });
    const printed = rowForClass(old, cls, true);
    expect(printed.template).toBe(old.template);
    expect(printed.overrides).toBe(old.overrides);
    expect(printed.course?.classes).toEqual([{ name: "D21" }]);
    expect(docOf(printed).printScale).toBe(7500);
    const flat = flatOf(old);
    const flatPrinted = rowForClass(flat, cls, true);
    expect(flatPrinted.layout).toBe(flat.layout);
    expect(flatPrinted.course?.classes).toEqual([{ name: "D21" }]);
    expect(docOf(flatPrinted).printScale).toBe(7500);
    expect(docOf(flatPrinted).paper).toBe("A4");
  });

  it("old setter maps of one course (K11): a setter row with a course is frozen, the event's is not, and a course's own map never is", () => {
    expect(isFrozenMapRow({ kind: "setter", courseId: "c", classId: null })).toBe(true);
    expect(isFrozenMapRow({ kind: "setter", courseId: 7, classId: null })).toBe(true);
    expect(isFrozenMapRow({ kind: "setter", courseId: null, classId: null })).toBe(false);
    expect(isFrozenMapRow({ kind: "course", courseId: "c", classId: null })).toBe(false);
    expect(isFrozenMapRow({ kind: "all_controls", courseId: null, classId: null })).toBe(false);
    // A class row stays frozen whatever its kind.
    expect(isFrozenMapRow({ kind: "setter", courseId: null, classId: "k" })).toBe(true);
    expect(frozenKindOf({ kind: "setter", courseId: "c", classId: null })).toBe("setter");
    expect(frozenKindOf({ kind: "course", courseId: "c", classId: "k" })).toBe("class");
    expect(frozenKindOf({ kind: "setter", courseId: "c", classId: "k" })).toBe("class");
    expect(frozenKindOf({ kind: "course", courseId: "c", classId: null })).toBeNull();
  });
});

describe("the event's overprint sizes on a sheet (K13, course-layout.md §10)", () => {
  const over: MapRowContext = { ...ctx, overprint: { circle: 1.2, number: 0.9 } };
  const sizes = (r: PrintMapRow, c: MapRowContext) => sheetForMapRow(r, c).course.appearance;
  const docOf = (r: PrintMapRow) => resolveSheet(sheetInputForMapRow(r, ctx)).layout.document;
  const flatOf = (r: PrintMapRow): PrintMapRow => ({ ...r, layout: storedLayoutOf(docOf(r)) });
  const ownSizes = (): PrintMapRow => row({ template: { ...template(10000), settings: { ...template(10000).settings, appearance: { ...defaultMapAppearance, circleRadiusMm: 3 } } } });

  it("a course sheet, the all-controls sheet and a setter sheet draw the event's sizes; without a value 1, 1, 1", () => {
    for (const r of [row(), row({ kind: "all_controls", course: null }), row({ kind: "setter", course: null })]) {
      expect(sizes(r, ctx), r.kind).toEqual({ circle: 1, line: 1, number: 1 });
      expect(sizes(r, { ...ctx, overprint: {} }), r.kind).toEqual({ circle: 1, line: 1, number: 1 });
      expect(sizes(r, over), r.kind).toEqual({ circle: 1.2, line: 1, number: 0.9 });
    }
  });

  it("a legacy row and the same row made flat give the same sheet under the event's value, with and without sizes of their own", () => {
    expect(sheetForMapRow(flatOf(row()), over)).toEqual(sheetForMapRow(row(), over));
    expect(isFlatRow(flatOf(ownSizes()))).toBe(true);
    expect(sheetForMapRow(flatOf(ownSizes()), over)).toEqual(sheetForMapRow(ownSizes(), over));
  });

  it("a map with sizes of its own keeps them whole, in both forms", () => {
    for (const r of [ownSizes(), flatOf(ownSizes())]) {
      const a = sizes(r, over);
      expect(a.circle).toBeCloseTo(1.2, 9);
      expect(a.line).toBe(1);
      expect(a.number).toBe(1);
      expect(sizes(r, over)).toEqual(sizes(r, ctx));
    }
  });
});

describe("shared page objects: scope, paper, order (K5a; course-layout.md §3, course-print.md §5)", () => {
  const COURSE = "course-1";
  const text = (id: string, value = "{course}"): CourseMapObject => ({ id, anchor: "page", kind: "text", x: 20, y: 5, text: value, fontSizeMm: 5, color: "#000000" }) as CourseMapObject;
  const shared = (id: string, over: Partial<StoredPageObject> = {}): StoredPageObject => ({
    id: `uuid-${id}`, seq: 1, object: text(id), scope: { courses: "all" }, paper: "A4-portrait", z: 0, version: 0n, ...over,
  });
  /** The rows as the database gives them: with their own `course_id` / `class_id`. */
  const courseRow = (over: Partial<PrintMapRow> = {}) => row({ courseId: COURSE, classId: null, ...over });
  const allRow = (over: Partial<PrintMapRow> = {}) => row({ kind: "all_controls", course: null, courseId: null, classId: null, ...over });
  const setterRow = (over: Partial<PrintMapRow> = {}) => row({ kind: "setter", course: null, props: { setter: 1, controlIds: ["A", "C"] }, courseId: null, classId: null, ...over });
  const drawn = (r: PrintMapRow, pageObjects: StoredPageObject[]) => sheetForMapRow(r, { ...ctx, pageObjects }).objects.map((o) => o.id);

  it("scope: a course by all or by its id, All controls and the setter maps each by their flag", () => {
    const table: Array<[string, StoredPageObject["scope"], PrintMapRow, boolean]> = [
      ["all courses, a course map", { courses: "all" }, courseRow(), true],
      ["its course listed", { courses: [COURSE] }, courseRow(), true],
      ["another course listed", { courses: ["course-2"] }, courseRow(), false],
      ["no course", { courses: [] }, courseRow(), false],
      ["only flags, a course map", { courses: [], allControls: true, setter: true }, courseRow(), false],
      ["all courses, the all-controls map", { courses: "all" }, allRow(), false],
      ["the flag, the all-controls map", { courses: [], allControls: true }, allRow(), true],
      ["the setter flag, the all-controls map", { courses: "all", setter: true }, allRow(), false],
      ["all courses, a setter map", { courses: "all", allControls: true }, setterRow(), false],
      ["the flag, a setter map", { courses: [], setter: true }, setterRow(), true],
    ];
    for (const [name, scope, r, expected] of table) expect(pageObjectInScope(scope, r), name).toBe(expected);
  });

  it("never on a class's map, a setter map of one course, or a row without its ids", () => {
    const everywhere: StoredPageObject["scope"] = { courses: "all", allControls: true, setter: true };
    expect(pageObjectInScope(everywhere, courseRow({ classId: "class-1" }))).toBe(false);
    expect(pageObjectInScope(everywhere, setterRow({ courseId: COURSE }))).toBe(false);
    // A hand-built row (a template preview, a test) names no course: it draws none.
    expect(pageObjectInScope(everywhere, row())).toBe(false);
    expect(pageObjectInScope(everywhere, row({ kind: "course", courseId: null }))).toBe(false);
    expect(drawn(courseRow({ classId: "class-1" }), [shared("s", { scope: everywhere })])).toEqual([]);
  });

  it("the rule reads public ids as it reads uuids (the editor's \"Drawn on\", K6a)", () => {
    const flags = { allControls: true, setter: true } as const;
    expect(pageObjectInScope<number>({ courses: [3] }, { kind: "course", courseId: 3, classId: null })).toBe(true);
    expect(pageObjectInScope<number>({ courses: [3] }, { kind: "course", courseId: 4, classId: null })).toBe(false);
    expect(pageObjectInScope<number>({ courses: "all", ...flags }, { kind: "course", courseId: 3, classId: 7 })).toBe(false);
    expect(pageObjectInScope<number>({ courses: "all", ...flags }, { kind: "setter", courseId: 3, classId: null })).toBe(false);
    expect(pageObjectInScope<number>({ courses: [], ...flags }, { kind: "setter", courseId: null, classId: null })).toBe(true);
    expect(pageObjectInScope<number>({ courses: [], ...flags }, { kind: "all_controls", courseId: null, classId: null })).toBe(true);
    expect(pageObjectInScope<number>({ courses: "all" }, { kind: "course" })).toBe(false);
  });

  it("same paper only: the map's own key, a legacy row's from its template, a flat row's from its layout", () => {
    const s = [shared("a4p"), shared("a4l", { paper: "A4-landscape" }), shared("a3p", { paper: "A3-portrait" }), shared("custom", { paper: "custom210x297-portrait" })];
    expect(drawn(courseRow(), s)).toEqual(["a4p"]);
    const landscape = { ...template(10000), orientation: "landscape", settings: { ...template(10000).settings, mapFrame: { x: 8, y: 8, width: 281, height: 194 } } };
    expect(drawn(courseRow({ template: landscape }), s)).toEqual(["a4l"]);
    const custom = { ...template(10000), paper: "custom", paperWidthMm: 210, paperHeightMm: 297 };
    expect(drawn(courseRow({ template: custom }), s)).toEqual(["custom"]);
    // A flat row is read from its layout: its anchor template's paper says nothing.
    const flat = courseRow({ layout: storedLayoutOf(resolveSheet(sheetInputForMapRow(courseRow({ template: landscape }), ctx)).layout.document) });
    expect(drawn(flat, s)).toEqual(["a4l"]);
  });

  it("order: by z then id, below the map's own objects; a legacy row's template objects stay below them", () => {
    const own = text("own", "own");
    const s = [shared("late", { z: 2 }), shared("b", { z: 1, id: "uuid-2" }), shared("a", { z: 1, id: "uuid-1" }), shared("first", { z: 0 })];
    const legacy = courseRow({ template: { ...template(10000), objects: [text("template", "t")] }, objects: [own] });
    expect(drawn(legacy, s)).toEqual(["template", "first", "a", "b", "late", "own"]);
    expect(sharedObjectsOfMapRow(legacy, { pageObjects: s }).map((o) => o.object.id)).toEqual(["first", "a", "b", "late"]);
    const flat = courseRow({ layout: { ...storedLayoutOf(resolveSheet(sheetInputForMapRow(courseRow(), ctx)).layout.document), objects: [own] } });
    expect(drawn(flat, s)).toEqual(["first", "a", "b", "late", "own"]);
  });

  it("without page objects, or with none in scope, the sheet is what it was", () => {
    const r = courseRow({ objects: [text("own", "own")] });
    const before = sheetForMapRow(r, ctx);
    expect(sheetForMapRow(r, { ...ctx, pageObjects: [] })).toEqual(before);
    expect(sheetForMapRow(r, { ...ctx, pageObjects: [shared("other", { scope: { courses: ["course-2"] } }), shared("a3", { paper: "A3-portrait" })] })).toEqual(before);
    expect(sheetInputForMapRow(r, ctx).sharedObjects ?? []).toEqual([]);
  });

  it("one shared text is filled per map: {course} names each map's own course", () => {
    const s = [shared("title")];
    const blue = sheetForMapRow(courseRow(), { ...ctx, pageObjects: s });
    const red = sheetForMapRow(courseRow({ courseId: "course-2", course: { ...courseOf(), id: "course-2", name: "Red" } }), { ...ctx, pageObjects: s });
    expect(blue.objects.map((o) => o.id)).toEqual(["title"]);
    expect(red.objects.map((o) => o.id)).toEqual(["title"]);
    expect(blue.textValues.course).toBe("Blue");
    expect(red.textValues.course).toBe("Red");
  });

  it("a variant's page and a class's print of a course map keep the course map's shared objects", () => {
    const s = [shared("title", { scope: { courses: [COURSE] } })];
    const child = { ...courseOf(), name: "Blue AB", variantKey: "AB", courseControls: [{ control: B }] };
    expect(drawn(rowForVariant(courseRow({ course: courseOf(grouped) }), child), s)).toEqual(["title"]);
    expect(drawn(rowForClass(courseRow(), { name: "D21", printScale: null, sheetTemplate: null }, false), s)).toEqual(["title"]);
    // A class with a print template on another paper: the paper compared is the one the page prints on.
    const a3 = { ...template(10000), paper: "A3" };
    expect(drawn(rowForClass(courseRow(), { name: "D21", printScale: null, sheetTemplate: a3 }, false), s)).toEqual([]);
  });
});

describe("shared page objects left on another paper (K7c, Q12)", () => {
  type Obj = { id: string; scope: StoredPageObject["scope"]; paper: string };
  const A4 = "A4-portrait", A3 = "A3-portrait";
  const obj = (id: string, scope: Obj["scope"], paper = A4): Obj => ({ id, scope, paper });
  const course = (courseId: string, paper: string | null, over: Partial<MapOnPaper> = {}): MapOnPaper => ({ kind: "course", courseId, classId: null, paper, ...over });
  const ids = (found: Obj[]) => found.map((o) => o.id);

  it("an object that names the map, lies on another paper and is drawn by no map is left behind", () => {
    const blue = course("blue", A3);
    const o = obj("logo", { courses: ["blue"] });
    expect(ids(leftOnAnotherPaper([o], blue, [blue]))).toEqual(["logo"]);
    // Also for all courses, when no course's map is on the old paper any more.
    expect(ids(leftOnAnotherPaper([obj("all", { courses: "all" })], blue, [blue, course("red", A3)]))).toEqual(["all"]);
  });

  it("not when another map in its scope still prints on the old paper: moving it would take it off that map", () => {
    const blue = course("blue", A3), red = course("red", A4);
    expect(leftOnAnotherPaper([obj("both", { courses: ["blue", "red"] }), obj("all", { courses: "all" })], blue, [blue, red])).toEqual([]);
    // A map on the old paper that the scope does not name holds nothing.
    expect(ids(leftOnAnotherPaper([obj("mine", { courses: ["blue"] })], blue, [blue, red]))).toEqual(["mine"]);
  });

  it("not an object on the map's own paper, and not one whose scope does not name the map", () => {
    const blue = course("blue", A3);
    expect(leftOnAnotherPaper([obj("here", { courses: ["blue"] }, A3), obj("other", { courses: ["red"] })], blue, [blue])).toEqual([]);
  });

  it("a class's map and a setter map of one course hold no object; All controls and the event's setter maps do, by their flags", () => {
    const blue = course("blue", A3);
    const o = obj("logo", { courses: ["blue"], allControls: true, setter: true });
    const classMap = course("blue", A4, { classId: "class-1" });
    const courseSetter: MapOnPaper = { kind: "setter", courseId: "blue", classId: null, paper: A4 };
    expect(ids(leftOnAnotherPaper([o], blue, [blue, classMap, courseSetter]))).toEqual(["logo"]);
    const all: MapOnPaper = { kind: "all_controls", courseId: null, classId: null, paper: A4 };
    const setter: MapOnPaper = { kind: "setter", courseId: null, classId: null, paper: A4 };
    expect(leftOnAnotherPaper([o], blue, [blue, all])).toEqual([]);
    expect(leftOnAnotherPaper([o], blue, [blue, setter])).toEqual([]);
    // The flags name those maps, so the offer is theirs too: All controls turned, the object's course gone.
    const turned = { ...all, paper: A3 };
    expect(ids(leftOnAnotherPaper([obj("flag", { courses: [], allControls: true })], turned, [turned, course("blue", A4)]))).toEqual(["flag"]);
    expect(leftOnAnotherPaper([obj("flag", { courses: [], allControls: true })], blue, [blue])).toEqual([]);
  });

  it("a map without a paper (it cannot be read) holds nothing and is offered nothing", () => {
    const blue = course("blue", A3);
    const o = obj("logo", { courses: ["blue", "red"] });
    expect(ids(leftOnAnotherPaper([o], blue, [blue, course("red", null)]))).toEqual(["logo"]);
    expect(leftOnAnotherPaper([o], course("blue", null), [])).toEqual([]);
  });

  it("reads public ids as it reads uuids, a custom paper by its key, and keeps the order given", () => {
    const custom = "custom200x300-portrait";
    const one: MapOnPaper<number> = { kind: "course", courseId: 1, classId: null, paper: custom };
    const two: MapOnPaper<number> = { kind: "course", courseId: 2, classId: null, paper: "custom200x301-portrait" };
    const objects = [
      { id: 3, scope: { courses: [1] }, paper: "custom200x301-portrait" },
      { id: 1, scope: { courses: [1, 2] }, paper: "custom200x301-portrait" },
      { id: 2, scope: { courses: "all" as const }, paper: A4 },
    ];
    expect(leftOnAnotherPaper(objects, one, [one, two]).map((o) => o.id)).toEqual([3, 2]);
  });
});

describe("moved numbers of an all-controls or setter map (K12, course-layout.md §8)", () => {
  const moved = { A: { dx: -4, dy: 1.5 }, C: { dx: 0, dy: 6 } };
  const allRow = (props: unknown) => row({ kind: "all_controls", course: null, props });
  const setterRow = (props: Record<string, unknown>) => row({ kind: "setter", course: null, props: { setter: 1, controlIds: ["A", "B"], ...props } });
  const offsetsOf = (r: PrintMapRow) => sheetForMapRow(r, ctx).course.viewOptions.labelOffsets;

  it("the props schemas carry the record, so a mover that rewrites a setter map's props keeps it", () => {
    expect(setterSheetPropsSchema.parse({ setter: 2, controlIds: ["A"], controlNames: true, labelOffsets: moved })).toEqual({ setter: 2, controlIds: ["A"], controlNames: true, labelOffsets: moved });
    expect(allControlsSheetPropsSchema.parse({ labelOffsets: moved, other: 1 })).toEqual({ labelOffsets: moved });
    expect(allControlsSheetPropsSchema.parse({})).toEqual({});
    expect(labelOffsetsSchema.safeParse({ A: { dx: Number.NaN, dy: 0 } }).success).toBe(false);
    expect(labelOffsetsSchema.safeParse({ A: { dx: 10_001, dy: 0 } }).success).toBe(false);
    expect(labelOffsetsSchema.safeParse({ A: { dx: -10_000, dy: 10_000 } }).success).toBe(true);
  });

  it("a record that does not parse is no record, and a setter map still has its group", () => {
    const bad = { setter: 1, controlIds: ["A", "B"], labelOffsets: { A: { dx: "left" } } };
    expect(setterSheetPropsSchema.parse(bad)).toEqual({ setter: 1, controlIds: ["A", "B"] });
    expect(setterControlIds(bad)).toEqual(new Set(["A", "B"]));
    expect(labelOffsetsOfRow({ kind: "setter", props: bad })).toEqual({});
    expect(labelOffsetsOfRow({ kind: "all_controls", props: { labelOffsets: "nonsense" } })).toEqual({});
    expect(labelOffsetsOfRow({ kind: "all_controls", props: null })).toEqual({});
  });

  it("labelOffsetsOfRow reads the two kinds only", () => {
    expect(labelOffsetsOfRow({ kind: "all_controls", props: { labelOffsets: moved } })).toEqual(moved);
    expect(labelOffsetsOfRow({ kind: "setter", props: { setter: 1, controlIds: [], labelOffsets: moved } })).toEqual(moved);
    expect(labelOffsetsOfRow({ kind: "course", props: { labelOffsets: moved } })).toEqual({});
    expect(labelOffsetsOfRow({ kind: "all_controls", props: {} })).toEqual({});
    expect(labelOffsetsOfRow({ kind: "all_controls" })).toEqual({});
  });

  it("the sheet's view options carry the entries of the sites it draws, and no key when none is left", () => {
    // All controls draws every placed control; an entry of a control that is gone is left out.
    expect(offsetsOf(allRow({ labelOffsets: { ...moved, gone: { dx: 1, dy: 1 } } }))).toEqual(moved);
    // A setter map draws its group: C's entry stays in props and is not on the sheet.
    expect(offsetsOf(setterRow({ labelOffsets: moved }))).toEqual({ A: moved.A });
    expect("labelOffsets" in sheetForMapRow(setterRow({ labelOffsets: { C: moved.C } }), ctx).course.viewOptions).toBe(false);
    expect("labelOffsets" in sheetForMapRow(allRow({}), ctx).course.viewOptions).toBe(false);
    expect("labelOffsets" in sheetForMapRow(allRow({ labelOffsets: {} }), ctx).course.viewOptions).toBe(false);
    // A course's map never reads the key: its numbers are the course's.
    expect("labelOffsets" in sheetForMapRow(row({ props: { labelOffsets: moved } }), ctx).course.viewOptions).toBe(false);
  });

  it("a legacy row and the same row with its own layout draw the same moved numbers", () => {
    const legacy = allRow({ labelOffsets: moved });
    const flat: PrintMapRow = { ...legacy, layout: storedLayoutOf(resolveSheet(sheetInputForMapRow(legacy, ctx)).layout.document) };
    expect(sheetForMapRow(flat, ctx)).toEqual(sheetForMapRow(legacy, ctx));
    expect(offsetsOf(flat)).toEqual(moved);
  });
});

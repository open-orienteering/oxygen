import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATE_IDS, builtinTemplateItems, pageTemplatePaperKey, type ClubTemplateItem, type CourseMapLayoutInput, type CourseMapObject, type PageTemplate, type SharedPageObject } from "@oxygen/shared";
import { builtinNameKey, galleryGroupsOf, loadSummaryOf, paperOfKey, previewOf, refKey, sameRef, type LoadMapRow } from "../layout/templates";
import type { LayoutSnapshot } from "../layout/model";
import en from "../../../i18n/locales/en/editor.json";
import sv from "../../../i18n/locales/sv/editor.json";

const rect = (id: string, x = 10): CourseMapObject => ({ id, anchor: "page", kind: "rectangle", x, y: 20, width: 30, height: 10, fillMode: "none" }) as CourseMapObject;
const image = (id: string, graphicId: number): CourseMapObject => ({ id, anchor: "page", kind: "image", x: 5, y: 5, width: 20, height: 10, graphicId }) as CourseMapObject;
const template = (over: Partial<PageTemplate> = {}): PageTemplate => ({ paper: "A4", orientation: "portrait", objects: [rect("t1"), rect("t2")], ...over });
const club = (id: string, name: string, t: PageTemplate = template()): ClubTemplateItem => ({ ref: { source: "club", id }, name, paper: pageTemplatePaperKey(t), template: t, updatedAt: "2026-12-01T10:00:00.000Z" });
const U1 = "018f0000-0000-7000-8000-000000000001", U2 = "018f0000-0000-7000-8000-000000000002", U3 = "018f0000-0000-7000-8000-000000000003";

const layout = (over: Partial<CourseMapLayoutInput> = {}): CourseMapLayoutInput => ({
  paper: "A4",
  orientation: "portrait",
  printScale: 10_000,
  printMarginMm: 5,
  mapFrame: { x: 5, y: 5, width: 200, height: 287 },
  description: { visible: true, x: 150, y: 10, cellSizeMm: 6 },
  objects: [rect("own")],
  ...over,
}) as CourseMapLayoutInput;
const snap = (over: Partial<CourseMapLayoutInput> = {}, older: number | null = null): LayoutSnapshot => ({ centre: { x: 100, y: 100 }, layout: layout(over), controlNames: false, older });

describe("the template gallery's list (docs/course-layout.md §9 \"In Layout mode\", K9a)", () => {
  it("names a template by where it is from and its id", () => {
    expect(refKey({ source: "club", id: U1 })).toBe(`club:${U1}`);
    expect(refKey({ source: "builtin", id: "a4-portrait" })).toBe("builtin:a4-portrait");
    // An old row's number and a built-in's id never collide with a uuid.
    expect(refKey({ source: "legacy", id: "12" })).toBe("legacy:12");
    expect(sameRef({ source: "legacy", id: "12" }, { source: "legacy", id: "12" })).toBe(true);
    expect(sameRef({ source: "legacy", id: "12" }, { source: "club", id: U1 })).toBe(false);
    expect(sameRef(null, { source: "club", id: U1 })).toBe(false);
  });

  it("reads a paper key as a size and an orientation", () => {
    expect(paperOfKey("A4-portrait")).toEqual({ size: "A4", orientation: "portrait" });
    expect(paperOfKey("A3-landscape")).toEqual({ size: "A3", orientation: "landscape" });
    expect(paperOfKey("custom210x500-landscape")).toEqual({ size: "210×500 mm", orientation: "landscape" });
  });

  it("puts the templates on the page's paper first, the club's and then the built-ins, each in the list's order (Q2, Q7)", () => {
    const landscape = template({ orientation: "landscape" });
    const items = [club(U1, "Sprint"), club(U2, "Relay", landscape), { ...club(U3, "Old"), ref: { source: "legacy" as const, id: "7" } }, ...builtinTemplateItems()];
    const g = galleryGroupsOf(items, "A4-portrait");
    expect(g.here.club.map((i) => i.name)).toEqual(["Sprint", "Old"]);
    expect(g.here.builtin.map((i) => i.ref.id)).toEqual(["a4-portrait"]);
    expect(g.other.club.map((i) => i.name)).toEqual(["Relay"]);
    expect(g.other.builtin.map((i) => i.ref.id)).toEqual(["a4-landscape", "a3-portrait", "a3-landscape"]);
    expect(g.otherCount).toBe(4);
  });

  it("a page on a paper no template has lists them all behind the other papers", () => {
    const g = galleryGroupsOf([club(U1, "Sprint"), ...builtinTemplateItems()], "custom200x300-portrait");
    expect(g.here).toEqual({ club: [], builtin: [] });
    expect(g.otherCount).toBe(5);
  });

  it("a built-in's name is a translation by its id, held by both languages (Q7)", () => {
    for (const id of BUILTIN_TEMPLATE_IDS) {
      const key = builtinNameKey(id);
      expect(key).toBe(`layoutTemplateBuiltin_${id}`);
      expect(en[key]).toBeTruthy();
      expect(sv[key]).toBeTruthy();
    }
  });
});

const map = (seq: number, name: string, over: Partial<LoadMapRow> = {}): LoadMapRow => ({
  seq,
  name,
  kind: "course",
  courseId: 1,
  class: null,
  sortOrder: 0,
  sectionIndex: 0,
  resolved: { document: { paper: "A4", orientation: "portrait", objects: [] } },
  ...over,
});
const shared = (id: number, over: Partial<SharedPageObject> = {}): SharedPageObject => ({ id, object: rect(`s${id}`), scope: { courses: "all" }, paper: "A4-portrait", z: id, version: "1", ...over });

describe("what a load onto a map will do, said before it is sent (K9a)", () => {
  it("one map on the template's paper: that map alone, nothing to ask when it holds no object of its own (Q5)", () => {
    const s = loadSummaryOf({ item: club(U1, "Sprint"), named: { seq: 3, paper: "A4-portrait", objects: 0 }, maps: [map(3, "A")], shared: [], graphics: null });
    expect(s.writes).toEqual([{ seq: 3, name: "A", paper: "A4-portrait", leavesPaper: false, objects: 0 }]);
    expect(s.left).toEqual([]);
    expect(s.changesPaper).toBe(false);
    expect(s.replaces).toBe(false);
    expect(s.sharedKept).toBe(0);
    expect(s.skippedImages).toBe(0);
  });

  it("the named map is read from the page (its snapshot), not from the list, which may be behind", () => {
    const s = loadSummaryOf({ item: club(U1, "Sprint"), named: { seq: 3, paper: "A4-landscape", objects: 2 }, maps: [map(3, "A")], shared: [], graphics: null });
    expect(s.writes).toEqual([{ seq: 3, name: "A", paper: "A4-landscape", leavesPaper: true, objects: 2 }]);
    expect(s.changesPaper).toBe(true);
    expect(s.replaces).toBe(true);
  });

  it("a course with parts: the same layout of each other part is written too, a part without it is left alone (Q10)", () => {
    const maps = [
      map(3, "A part 1"),
      map(4, "A part 1 (2)", { sortOrder: 1 }),
      map(5, "A part 2", { sectionIndex: 1, resolved: { document: { paper: "A3", orientation: "portrait", objects: [rect("x")] } } }),
      map(6, "A part 2 (2)", { sectionIndex: 1, sortOrder: 1 }),
      map(7, "A part 3", { sectionIndex: 2 }),
      // Another course's map, a class's old row and All controls are never a part of this course.
      map(8, "B", { courseId: 2 }),
      map(9, "A, class", { class: { seq: 1 } }),
      map(10, "All controls", { kind: "all_controls", courseId: null }),
    ];
    const second = loadSummaryOf({ item: club(U1, "Sprint"), named: { seq: 4, paper: "A4-portrait", objects: 0 }, maps, shared: [], graphics: null });
    expect(second.writes.map((w) => w.seq)).toEqual([4, 6]);
    expect(second.left).toEqual([{ part: 2, seq: null, name: null }]);
    const first = loadSummaryOf({ item: club(U1, "Sprint"), named: { seq: 3, paper: "A4-portrait", objects: 0 }, maps, shared: [], graphics: null });
    expect(first.writes).toEqual([
      { seq: 3, name: "A part 1", paper: "A4-portrait", leavesPaper: false, objects: 0 },
      { seq: 5, name: "A part 2", paper: "A3-portrait", leavesPaper: true, objects: 1 },
      { seq: 7, name: "A part 3", paper: "A4-portrait", leavesPaper: false, objects: 0 },
    ]);
    expect(first.changesPaper).toBe(true);
    // A part's own object is asked about as the named map's is.
    expect(first.replaces).toBe(true);
  });

  it("a part's map with nothing to print on is left alone, by name", () => {
    const maps = [map(3, "A part 1"), map(5, "A part 2", { sectionIndex: 1, resolved: null })];
    const s = loadSummaryOf({ item: club(U1, "Sprint"), named: { seq: 3, paper: "A4-portrait", objects: 0 }, maps, shared: [], graphics: null });
    expect(s.writes.map((w) => w.seq)).toEqual([3]);
    expect(s.left).toEqual([{ part: 1, seq: 5, name: "A part 2" }]);
  });

  it("All controls and a setter map have no parts", () => {
    const maps = [map(10, "All controls", { kind: "all_controls", courseId: null }), map(3, "A")];
    const s = loadSummaryOf({ item: club(U1, "Sprint"), named: { seq: 10, paper: "A4-portrait", objects: 0 }, maps, shared: [], graphics: null });
    expect(s.writes.map((w) => w.seq)).toEqual([10]);
  });

  it("counts the shared objects the written maps keep drawing: on the template's paper, in a written map's scope", () => {
    const maps = [map(3, "A"), map(8, "B", { courseId: 2 })];
    const rows = [
      shared(1),
      shared(2, { scope: { courses: [1] } }),
      // Another course's, another paper's, All controls' alone: not drawn on the written map after the load.
      shared(3, { scope: { courses: [2] } }),
      shared(4, { paper: "A4-landscape" }),
      shared(5, { scope: { courses: [], allControls: true } }),
    ];
    const s = loadSummaryOf({ item: club(U1, "Sprint"), named: { seq: 3, paper: "A4-portrait", objects: 0 }, maps, shared: rows, graphics: null });
    expect(s.sharedKept).toBe(2);
    // Onto another paper the map draws that paper's shared objects.
    const turned = loadSummaryOf({ item: club(U2, "Relay", template({ orientation: "landscape" })), named: { seq: 3, paper: "A4-portrait", objects: 0 }, maps, shared: rows, graphics: null });
    expect(turned.sharedKept).toBe(1);
  });

  it("counts the pictures the event cannot draw, once the graphics are known", () => {
    const item = club(U1, "Logos", template({ objects: [rect("t1"), image("i1", 4), image("i2", 9)] }));
    const at = { item, named: { seq: 3, paper: "A4-portrait", objects: 0 }, maps: [map(3, "A")], shared: [] };
    expect(loadSummaryOf({ ...at, graphics: new Set([4]) }).skippedImages).toBe(1);
    expect(loadSummaryOf({ ...at, graphics: null }).skippedImages).toBe(0);
  });
});

describe("the page a load would leave, drawn before anything is written (K9a)", () => {
  it("Add puts the template's objects under the map's own; Replace leaves them alone", () => {
    const add = previewOf(snap(), club(U1, "Sprint"), "add", null);
    expect(add.layout.objects.map((o) => o.id)).toEqual(["preview-0", "preview-1", "own"]);
    expect(add.layout.objects[0]).toMatchObject({ kind: "rectangle", x: 10 });
    const replace = previewOf(snap(), club(U1, "Sprint"), "replace", null);
    expect(replace.layout.objects.map((o) => o.id)).toEqual(["preview-0", "preview-1"]);
  });

  it("keeps the map's scale, its centre, Show names and whether the block is shown; takes the template's frame, margin and block spot (Q1, Q20)", () => {
    const item = club(U1, "Framed", template({ mapFrame: { x: 10, y: 30, width: 190, height: 250 }, printMarginMm: 8, description: { x: 20, y: 40, cellSizeMm: 7 } }));
    const stored = { ...snap({ description: { visible: false, x: 150, y: 10, cellSizeMm: 6 } }), controlNames: true };
    const p = previewOf(stored, item, "add", null);
    expect(p.centre).toEqual(stored.centre);
    expect(p.controlNames).toBe(true);
    expect(p.layout.printScale).toBe(10_000);
    expect(p.layout.mapFrame).toEqual({ x: 10, y: 30, width: 190, height: 250 });
    expect(p.layout.printMarginMm).toBe(8);
    expect(p.layout.description).toEqual({ visible: false, x: 20, y: 40, cellSizeMm: 7 });
  });

  it("a template of another paper turns the page", () => {
    const p = previewOf(snap(), club(U2, "Relay", template({ orientation: "landscape" })), "add", null);
    expect(p.layout.orientation).toBe("landscape");
    // No frame in the template: the standard one inside the map's margin, for the new page.
    expect(p.layout.mapFrame).toEqual({ x: 5, y: 5, width: 287, height: 200 });
  });

  it("leaves out a picture the event cannot draw, as the load does", () => {
    const item = club(U1, "Logos", template({ objects: [image("i1", 4), image("i2", 9)] }));
    expect(previewOf(snap(), item, "replace", new Set([9])).layout.objects.map((o) => (o as { graphicId?: number }).graphicId)).toEqual([9]);
    // The graphics not read yet: nothing is guessed away.
    expect(previewOf(snap(), item, "replace", null).layout.objects).toHaveLength(2);
  });

  it("an older map is shown as the load leaves it: a map with its own layout", () => {
    const stored = snap({ objects: [rect("fromTemplate"), rect("own")] }, 1);
    const p = previewOf(stored, club(U1, "Sprint"), "add", null);
    expect(p.older).toBeNull();
    expect(p.layout.objects.map((o) => o.id)).toEqual(["preview-0", "preview-1", "fromTemplate", "own"]);
  });

  it("is the same page for the same input: a redraw does not make new objects", () => {
    expect(previewOf(snap(), club(U1, "Sprint"), "add", null)).toEqual(previewOf(snap(), club(U1, "Sprint"), "add", null));
  });
});

import { describe, expect, it } from "vitest";
import { builtinTemplateItems, pageTemplatePaperKey, type ClubTemplateItem, type CourseMapObject, type PageTemplate } from "@oxygen/shared";
import { CLOSED_LOAD, coursePapersOf, coursesSummaryOf, loadGroupsOf, loadStepOf, type LoadMapRow, type LoadStep } from "../template-load";
import { refKey } from "../template-library";

const rect = (id: string): CourseMapObject => ({ id, anchor: "page", kind: "rectangle", x: 10, y: 20, width: 30, height: 10, fillMode: "none" }) as CourseMapObject;
const template = (over: Partial<PageTemplate> = {}): PageTemplate => ({ paper: "A4", orientation: "portrait", objects: [rect("t1"), rect("t2")], ...over });
const club = (id: string, name: string, t: PageTemplate = template()): ClubTemplateItem => ({ ref: { source: "club", id }, name, paper: pageTemplatePaperKey(t), template: t, updatedAt: "2026-12-01T10:00:00.000Z" });
const U1 = "018f0000-0000-7000-8000-000000000001", U2 = "018f0000-0000-7000-8000-000000000002", U3 = "018f0000-0000-7000-8000-000000000003";
const map = (seq: number, name: string, over: Partial<LoadMapRow> = {}): LoadMapRow => ({
  seq, name, kind: "course", courseId: seq, class: null, sortOrder: 0, sectionIndex: 0,
  resolved: { document: { paper: "A4", orientation: "portrait", objects: [] } },
  ...over,
});
const landscape = { document: { paper: "A4", orientation: "landscape", objects: [] } };
const a3 = { document: { paper: "A3", orientation: "portrait", objects: [] } };

describe("a load from the Courses page, said before it is sent (docs/course-layout.md §9 \"On the Courses page\", K15a)", () => {
  it("with no shown map every course map is read from the list: its paper and its own objects", () => {
    const s = coursesSummaryOf({
      item: club(U1, "Sprint"), shown: null, courses: null, shared: [], graphics: null,
      maps: [map(5, "B", { resolved: { document: { paper: "A4", orientation: "portrait", objects: [rect("x"), rect("y")] } } }), map(3, "A"), map(7, "C", { resolved: landscape }), map(9, "D", { resolved: null })],
    });
    expect(s.writes).toEqual([{ seq: 3, name: "A", objects: 0 }, { seq: 5, name: "B", objects: 2 }]);
    expect(s.left).toEqual([{ seq: 7, name: "C", paper: "A4-landscape" }, { seq: 9, name: "D", paper: null }]);
    expect(s.ownObjects).toBe(2);
    expect(s.replaces).toBe(true);
    expect(s.makes).toBe(2);
  });

  it("the papers the courses' maps are on: only a course's own map with a layout counts", () => {
    const maps = [
      map(1, "A"), map(2, "B", { resolved: landscape }), map(3, "C", { resolved: null }),
      map(4, "All controls", { kind: "all_controls", courseId: null, resolved: a3 }),
      map(5, "Setter 1", { kind: "setter", courseId: null, resolved: a3 }),
      map(6, "A, H21", { class: { seq: 1 }, resolved: a3 }),
      map(7, "Gone", { courseId: 99, resolved: a3 }),
    ];
    expect([...coursePapersOf(maps, new Set([1, 2, 3, 4, 5, 6]))].sort()).toEqual(["A4-landscape", "A4-portrait"]);
    // Until the courses are read every course map counts.
    expect(coursePapersOf(maps, null).has("A3-portrait")).toBe(true);
    expect(coursePapersOf([], null).size).toBe(0);
  });

  it("lists the templates of a paper a course map is on first, the club's then the built-ins; the rest wait behind the disclosure", () => {
    const wide = club(U2, "Wide", template({ orientation: "landscape" }));
    const big = club(U3, "Big", template({ paper: "A3" }));
    const sprint = club(U1, "Sprint");
    const builtins = builtinTemplateItems();
    const g = loadGroupsOf([big, sprint, wide, ...builtins], new Set(["A4-portrait", "A4-landscape"]));
    expect(g.here.club.map((i) => i.name)).toEqual(["Sprint", "Wide"]);
    expect(g.here.builtin.every((i) => i.paper === "A4-portrait" || i.paper === "A4-landscape")).toBe(true);
    expect(g.other.club.map((i) => i.name)).toEqual(["Big"]);
    expect(g.otherCount).toBe(1 + builtins.length - g.here.builtin.length);
    // No course map yet: nothing is "here".
    const none = loadGroupsOf([sprint, wide], new Set());
    expect(none.here.club).toEqual([]);
    expect(none.otherCount).toBe(2);
  });
});

describe("the block's steps (§9 \"On the Courses page\": pick, arm, confirm, Escape)", () => {
  const A = refKey({ source: "club", id: U1 }), B = refKey({ source: "club", id: U2 });
  const step = (s: LoadStep, e: Parameters<typeof loadStepOf>[1]) => loadStepOf(s, e);

  it("a click picks a card, a click on the picked card unpicks it, another card takes its place and the confirm back", () => {
    const picked = step(CLOSED_LOAD, { kind: "pick", ref: A });
    expect(picked).toEqual({ step: { picked: A, armed: null, names: false } });
    expect(step(picked.step, { kind: "pick", ref: A }).step.picked).toBeNull();
    const armed = step(picked.step, { kind: "use", button: "use", again: false }).step;
    expect(step(armed, { kind: "pick", ref: B }).step).toEqual({ picked: B, armed: null, names: false });
  });

  it("the first click arms the button, the second sends; Add is sent as add, Replace as replace, the one button as add", () => {
    const picked: LoadStep = { picked: A, armed: null, names: false };
    for (const [button, mode] of [["use", "add"], ["add", "add"], ["replace", "replace"]] as const) {
      const armed = step(picked, { kind: "use", button, again: false });
      expect(armed).toEqual({ step: { ...picked, armed: button } });
      expect(step(armed.step, { kind: "use", button, again: false })).toEqual({ step: { ...picked, armed: button }, send: mode });
    }
  });

  it("the second click of a double-click is never the confirm, and never arms; the other button takes the arm over", () => {
    const picked: LoadStep = { picked: A, armed: null, names: false };
    expect(step(picked, { kind: "use", button: "add", again: true })).toEqual({ step: picked });
    const armed = step(picked, { kind: "use", button: "add", again: false }).step;
    expect(step(armed, { kind: "use", button: "add", again: true })).toEqual({ step: armed });
    expect(step(armed, { kind: "use", button: "replace", again: false })).toEqual({ step: { ...armed, armed: "replace" } });
    // Nothing is picked: nothing arms.
    expect(step(CLOSED_LOAD, { kind: "use", button: "use", again: false })).toEqual({ step: CLOSED_LOAD });
  });

  it("Escape takes the confirm back, then unpicks the card, then closes the block", () => {
    const armed: LoadStep = { picked: A, armed: "replace", names: true };
    const one = step(armed, { kind: "escape" });
    expect(one).toEqual({ step: { picked: A, armed: null, names: true } });
    const two = step(one.step, { kind: "escape" });
    expect(two).toEqual({ step: CLOSED_LOAD });
    expect(step(two.step, { kind: "escape" })).toEqual({ step: CLOSED_LOAD, close: true });
  });

  it("the names disclosure toggles; a refusal or lists read again start the confirm over and keep the card", () => {
    const picked: LoadStep = { picked: A, armed: "use", names: false };
    expect(step(picked, { kind: "names" }).step).toEqual({ ...picked, names: true });
    expect(step(picked, { kind: "again" }).step).toEqual({ picked: A, armed: null, names: false });
  });
});

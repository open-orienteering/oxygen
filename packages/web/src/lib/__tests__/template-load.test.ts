import { describe, expect, it } from "vitest";
import { builtinTemplateItems, pageTemplatePaperKey, type ClubTemplateItem, type CourseMapObject, type PageTemplate, type SharedPageObject } from "@oxygen/shared";
import { CLOSED_LOAD, coursePapersOf, coursesSummaryOf, loadGroupsOf, loadStepOf, summaryKey, type LoadMapRow, type LoadStep } from "../template-load";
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
    expect(g.here.builtin.map((i) => i.paper).sort()).toEqual(["A4-landscape", "A4-portrait"]);
    expect(g.other.builtin.length).toBeGreaterThan(0);
    expect(g.other.builtin.some((i) => i.paper === "A4-portrait" || i.paper === "A4-landscape")).toBe(false);
    expect(g.other.club.map((i) => i.name)).toEqual(["Big"]);
    expect(g.otherCount).toBe(1 + builtins.length - 2);
    // No course map yet: nothing is "here".
    const none = loadGroupsOf([sprint, wide], new Set());
    expect(none.here.club).toEqual([]);
    expect(none.otherCount).toBe(2);
  });
});

describe("a confirm is for the words it was armed on (§9 \"On the Courses page\": `summaryKey`)", () => {
  const maps = [map(3, "A"), map(5, "B", { resolved: { document: { paper: "A4", orientation: "portrait", objects: [rect("x")] } } }), map(7, "C", { resolved: landscape })];
  const of = (rows: LoadMapRow[]) => coursesSummaryOf({ item: club(U1, "Sprint"), shown: null, courses: null, shared: [], graphics: null, maps: rows });
  it("the same lists read again say the same; no summary is the empty key", () => {
    expect(summaryKey(of(maps))).toBe(summaryKey(of(maps.map((m) => ({ ...m })))));
    expect(summaryKey(null)).toBe("");
    expect(summaryKey(of(maps))).not.toBe("");
  });
  it("a map more or fewer, a map turned to another paper, an object more on a written map: each says something else", () => {
    const base = summaryKey(of(maps));
    expect(summaryKey(of([...maps, map(9, "D")]))).not.toBe(base);
    expect(summaryKey(of(maps.slice(1)))).not.toBe(base);
    expect(summaryKey(of([maps[0], maps[1], map(7, "C")]))).not.toBe(base);
    expect(summaryKey(of([map(3, "A", { resolved: { document: { paper: "A4", orientation: "portrait", objects: [rect("n")] } } }), maps[1], maps[2]]))).not.toBe(base);
    // A map left out that goes to a third paper is still named with another paper.
    expect(summaryKey(of([maps[0], maps[1], map(7, "C", { resolved: a3 })]))).not.toBe(base);
  });
  it("a shared object another setter made or scoped meanwhile, a picture the event cannot draw, a template with a frame: each says something else", () => {
    const pictures = club(U1, "Sprint", template({ objects: [rect("t1"), { id: "p", anchor: "page", kind: "image", x: 5, y: 5, width: 20, height: 10, graphicId: 7 } as CourseMapObject] }));
    const at = (over: Partial<Parameters<typeof coursesSummaryOf>[0]> = {}) => summaryKey(coursesSummaryOf({ item: pictures, shown: null, courses: null, shared: [], graphics: new Set([7]), maps, ...over }));
    const row = (id: number, scope: SharedPageObject["scope"]): SharedPageObject => ({ id, object: rect(`s${id}`), scope, paper: "A4-portrait", z: id, version: "1" });
    const base = at();
    // Replace would delete it,
    expect(at({ shared: [row(1, { courses: "all" })] })).not.toBe(base);
    // or take it off the courses and keep it for All controls.
    expect(at({ shared: [row(1, { courses: "all", allControls: true })] })).not.toBe(at({ shared: [row(1, { courses: "all" })] }));
    // One on another paper is not the load's.
    expect(at({ shared: [{ ...row(1, { courses: "all" }), paper: "A4-landscape" }] })).toBe(base);
    // The picture is gone from the event: one object fewer is made, one is left out.
    expect(at({ graphics: new Set() })).not.toBe(base);
    expect(at({ item: club(U1, "Sprint", template({ mapFrame: { x: 10, y: 40, width: 190, height: 247 } })) })).not.toBe(at({ item: club(U1, "Sprint") }));
    // A map renamed meanwhile changes the words shown, not what the load does.
    expect(at({ maps: maps.map((m) => ({ ...m, name: `${m.name} renamed` })) })).toBe(base);
  });
});

describe("a load onto the ticked courses, said before it is sent (§9 \"On the Courses page\", K15b)", () => {
  const own = { document: { paper: "A4", orientation: "portrait", objects: [rect("x"), rect("y")] } };
  // Courses 3, 5, 7, 9 have a map each (B has a second layout); course 11 has none.
  const maps = [map(3, "A"), map(5, "B", { resolved: own }), map(6, "B, large", { courseId: 5, sortOrder: 1 }), map(7, "C", { resolved: landscape }), map(9, "D", { resolved: null })];
  const roots = [{ id: 3, name: "A" }, { id: 5, name: "B" }, { id: 7, name: "C" }, { id: 9, name: "D" }, { id: 11, name: "E" }];
  const row = (id: number, scope: SharedPageObject["scope"], paper = "A4-portrait"): SharedPageObject => ({ id, object: rect(`s${id}`), scope, paper, z: id, version: "1" });
  const of = (target: "all" | number[] | undefined, shared: SharedPageObject[] = [], rows: LoadMapRow[] = maps) =>
    coursesSummaryOf({ item: club(U1, "Sprint"), shown: null, courses: new Set(roots.map((r) => r.id)), shared, graphics: null, maps: rows, roots, ...(target === undefined ? {} : { target }) });

  it("writes the ticked courses' maps on the template's paper, every layout; names those left out and each ticked course without a map", () => {
    const s = of([5, 7, 9, 11]);
    expect(s.target).toEqual([5, 7, 9, 11]);
    expect(s.writes).toEqual([{ seq: 5, name: "B", objects: 2 }, { seq: 6, name: "B, large", objects: 0 }]);
    expect(s.left).toEqual([{ seq: 7, name: "C", paper: "A4-landscape" }, { seq: 9, name: "D", paper: null }]);
    expect(s.noMap).toEqual([{ id: 11, name: "E" }]);
    expect(s.ownObjects).toBe(2);
    expect(s.makes).toBe(2);
    // A course that is not ticked is neither written nor named.
    expect([...s.writes, ...s.left].some((m) => m.seq === 3)).toBe(false);
  });

  it("with no target it is the load onto all courses, as it was", () => {
    const s = of(undefined, [row(1, { courses: "all" }), row(2, { courses: [5], setter: true })]);
    expect(s.target).toBe("all");
    expect(s.noMap).toEqual([]);
    expect(s.sharedNarrowed).toEqual({ rows: 0, fromAll: 0 });
    expect(s.sharedLeaving).toEqual({ deleted: 1, kept: 1 });
    expect(s).toEqual(of("all", [row(1, { courses: "all" }), row(2, { courses: [5], setter: true })]));
  });

  it("Replace: each shared object on that paper leaves the ticked courses, by the server's rule", () => {
    const s = of([5], [
      row(1, { courses: "all" }), // narrowed, and was for all courses
      row(2, { courses: "all", allControls: true }), // narrowed too
      row(3, { courses: [5, 3] }), // narrowed
      row(4, { courses: [5] }), // deleted
      row(5, { courses: [5], setter: true }), // kept for the setter maps
      row(6, { courses: [3] }), // not touched
      row(7, { courses: [], allControls: true }), // not touched
      row(8, { courses: "all" }, "A3-portrait"), // another paper
    ]);
    expect(s.sharedNarrowed).toEqual({ rows: 3, fromAll: 2 });
    expect(s.sharedLeaving).toEqual({ deleted: 1, kept: 1 });
    expect(s.replaces).toBe(true);
  });

  it("Replace is a question when a shared object would only be narrowed", () => {
    const s = of([3], [row(1, { courses: "all" })]);
    expect(s.ownObjects).toBe(0);
    expect(s.sharedLeaving).toEqual({ deleted: 0, kept: 0 });
    expect(s.replaces).toBe(true);
    expect(of([3]).replaces).toBe(false);
  });

  it("every course ticked: an object for all courses leaves them, as under a load onto all courses", () => {
    const s = of([3, 5, 7, 9, 11], [row(1, { courses: "all" }), row(2, { courses: "all", setter: true })]);
    expect(s.sharedNarrowed).toEqual({ rows: 0, fromAll: 0 });
    expect(s.sharedLeaving).toEqual({ deleted: 1, kept: 1 });
  });

  it("no ticked course has a map on the template's paper: nothing is written, narrowed or removed", () => {
    const s = of([7, 11], [row(1, { courses: "all" }), row(2, { courses: [7] })]);
    expect(s.writes).toEqual([]);
    expect(s.sharedNarrowed).toEqual({ rows: 0, fromAll: 0 });
    expect(s.sharedLeaving).toEqual({ deleted: 0, kept: 0 });
    expect(s.replaces).toBe(false);
    // No course ticked.
    expect(of([])).toMatchObject({ target: [], writes: [], left: [], noMap: [] });
  });

  it("a class's map, All controls, a setter map and a removed course's map are never the load's", () => {
    const s = of([5], [], [
      ...maps,
      map(20, "B, H21", { courseId: 5, class: { seq: 1 } }),
      map(21, "All controls", { kind: "all_controls", courseId: null }),
      map(22, "Setter 1", { kind: "setter", courseId: null }),
      map(23, "Gone", { courseId: 99 }),
    ]);
    expect(s.writes.map((w) => w.seq)).toEqual([5, 6]);
    expect(s.left).toEqual([]);
  });

  it("the key says the target: all courses and every course ticked are two loads, and so are two ticked sets that write the same maps", () => {
    const every = [3, 5, 7, 9, 11];
    expect(of("all").writes).toEqual(of(every).writes);
    expect(summaryKey(of("all"))).not.toBe(summaryKey(of(every)));
    expect(of([5]).writes).toEqual(of([5, 11]).writes);
    expect(summaryKey(of([5]))).not.toBe(summaryKey(of([5, 11])));
    expect(summaryKey(of([5, 11]))).toBe(summaryKey(of([5, 11])));
    // What Replace narrows is part of what the load does.
    expect(summaryKey(of([5], [row(1, { courses: "all" })]))).not.toBe(summaryKey(of([5], [row(1, { courses: [5, 3] })])));
  });
});

describe("the block's steps (§9 \"On the Courses page\": pick, arm, confirm, Escape)", () => {
  const A = refKey({ source: "club", id: U1 }), B = refKey({ source: "club", id: U2 });
  const step = (s: LoadStep, e: Parameters<typeof loadStepOf>[1]) => loadStepOf(s, e);
  const use = (button: "use" | "add" | "replace", again = false, says = "s1") => ({ kind: "use", button, again, says }) as const;
  const picked: LoadStep = { picked: A, armed: null, names: false, says: "" };

  it("a click picks a card, a click on the picked card unpicks it, another card takes its place and the confirm back", () => {
    const first = step(CLOSED_LOAD, { kind: "pick", ref: A });
    expect(first).toEqual({ step: picked });
    expect(step(first.step, { kind: "pick", ref: A })).toEqual({ step: CLOSED_LOAD });
    const armed = step(first.step, use("use")).step;
    expect(step(armed, { kind: "pick", ref: B }).step).toEqual({ picked: B, armed: null, names: false, says: "" });
  });

  it("the first click arms the button, the second sends; Add is sent as add, Replace as replace, the one button as add", () => {
    for (const [button, mode] of [["use", "add"], ["add", "add"], ["replace", "replace"]] as const) {
      const armed = step(picked, use(button));
      expect(armed).toEqual({ step: { ...picked, armed: button, says: "s1" } });
      expect(step(armed.step, use(button))).toEqual({ step: armed.step, send: mode });
    }
  });

  it("the second click of a double-click is never the confirm, and never arms; the other button takes the arm over", () => {
    expect(step(picked, use("add", true))).toEqual({ step: picked });
    const armed = step(picked, use("add")).step;
    expect(step(armed, use("add", true))).toEqual({ step: armed });
    expect(step(armed, use("replace"))).toEqual({ step: { ...armed, armed: "replace" } });
    // Nothing is picked: nothing arms.
    expect(step(CLOSED_LOAD, use("use"))).toEqual({ step: CLOSED_LOAD });
  });

  it("a confirm is for the words the button was armed on: when the summary says something else by then, the click takes the confirm back and sends nothing", () => {
    const armed = step(picked, use("replace", false, "s1")).step;
    expect(step(armed, use("replace", false, "s2"))).toEqual({ step: picked });
    // Armed anew on the words now shown, the next click sends.
    const again = step(picked, use("replace", false, "s2")).step;
    expect(again.says).toBe("s2");
    expect(step(again, use("replace", false, "s2"))).toEqual({ step: again, send: "replace" });
    // The other button armed after a change is armed on the new words.
    expect(step(armed, use("add", false, "s2")).step).toEqual({ ...picked, armed: "add", says: "s2" });
  });

  it("Escape takes the confirm back, then unpicks the card, then closes the block", () => {
    const armed: LoadStep = { picked: A, armed: "replace", names: true, says: "s1" };
    const one = step(armed, { kind: "escape" });
    expect(one).toEqual({ step: { picked: A, armed: null, names: true, says: "" } });
    const two = step(one.step, { kind: "escape" });
    expect(two).toEqual({ step: CLOSED_LOAD });
    expect(step(two.step, { kind: "escape" })).toEqual({ step: CLOSED_LOAD, close: true });
  });

  it("a change of target, or of the ticked courses, takes the confirm back and keeps the card (K15b)", () => {
    const armed: LoadStep = { picked: A, armed: "replace", names: true, says: "s1" };
    expect(step(armed, { kind: "target" })).toEqual({ step: { picked: A, armed: null, names: true, says: "" } });
    expect(step(picked, { kind: "target" })).toEqual({ step: picked });
    expect(step(CLOSED_LOAD, { kind: "target" })).toEqual({ step: CLOSED_LOAD });
  });

  it("the names disclosure toggles and keeps the arm; a refusal starts the confirm over and keeps the card", () => {
    const armed: LoadStep = { picked: A, armed: "use", names: false, says: "s1" };
    expect(step(armed, { kind: "names" }).step).toEqual({ ...armed, names: true });
    expect(step(armed, { kind: "again" }).step).toEqual(picked);
  });
});

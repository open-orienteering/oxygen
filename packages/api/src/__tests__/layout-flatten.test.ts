/**
 * The flatten of existing maps (slice K, K16a; docs/course-layout.md §6 "Carrying existing rows over";
 * research 11-layout-model §5 "The flatten job"): the pure parts. What a row's own layout is and how many of its
 * objects are its template's, which templates' objects become shared page objects and which are copied into
 * each map, the event's overprint sizes, and what the dry run says.
 */
import { describe, expect, it } from "vitest";
import { type CourseMapObject, type PageObjectScope, type StoredPageObject, defaultMapAppearance, ownLayoutOfRow } from "@oxygen/shared";
import { type FlattenEventInput, type FlattenRow, flattenDraws, liftedLayout, planEventFlatten, readRowLayout, readRowLayoutOrWhy } from "../course-maps/flatten.js";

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

  it("a template that reads today but gives a layout no row may store is unreadable too, and the reason is told", () => {
    // Each of these prints today (the template's columns are read as they are); `course_maps.layout` could not hold them.
    expect(readRowLayout(legacy({ overrides: {}, template: template({ printScale: 150_000 }) }))).toBe("unreadable");
    expect(readRowLayout(legacy({ template: template({ paper: "custom" }) }))).toBe("unreadable");
    expect(readRowLayout(legacy({ template: template({ paper: "custom", paperWidthMm: 250, paperHeightMm: 300 }) }))).toMatchObject({ under: 2 });
    expect(readRowLayoutOrWhy(legacy({ overrides: {}, template: template({ printScale: 150_000 }) }))).toEqual({ unreadable: expect.stringMatching(/^printScale: /) });
    expect(readRowLayoutOrWhy(legacy({ overrides: { printScale: "big" } }))).toEqual({ unreadable: expect.stringMatching(/^printScale: /) });
    expect(readRowLayoutOrWhy(legacy({ template: null }))).toBe("noLayout");
  });
});

// ── The plan ────────────────────────────────────────────────────────────────────────────────────────────────

const X = template();
const Y = template({ objects: [text("other")] });
const A3 = template({ paper: "A3", orientation: "landscape" });
const NONE = template({ objects: [] });
let seq = 0;
const map = (over: Partial<FlattenRow> & { template?: unknown } = {}): FlattenRow =>
  ({ id: `m${++seq}`, seq, name: `Map ${seq}`, kind: "course", courseId: null, classId: null, props: {}, overrides: {}, objects: [], layout: null, template: X, ...over }) as FlattenRow;
const course = (courseId: string, over: Partial<FlattenRow> & { template?: unknown } = {}) => map({ courseId, ...over });
const flatOf = (row: FlattenRow): FlattenRow => ({ ...row, layout: ownLayoutOfRow(row) });
const shared = (id: string, scope: PageObjectScope<string>, z = 0, paper = "A4-portrait"): StoredPageObject => ({ id, seq: 900 + z, object: text(id), scope, paper, z, version: 1n });
const event = (rows: FlattenRow[], over: Partial<FlattenEventInput> = {}): FlattenEventInput => ({ rows, pageObjects: [], overprint: {}, courses: ["c1", "c2", "c3"], ...over });
const ids = (objects: CourseMapObject[]) => objects.map((o) => o.id);
/** Every map draws the same objects in the same order after the plan as before it. */
function drawsTheSame(input: FlattenEventInput) {
  const plan = planEventFlatten(input);
  for (const d of flattenDraws(input, plan)) expect(ids(d.after), `map ${d.seq}`).toEqual(ids(d.before));
  return plan;
}
const of = (plan: ReturnType<typeof planEventFlatten>, row: FlattenRow) => plan.rows.find((p) => p.id === row.id)!;

describe("planEventFlatten: what becomes shared and what is copied (11 §5 \"The lift\")", () => {
  it("every course and All controls on one template: one shared set for every course, ids and order kept, the maps keep their own", () => {
    const rows = [course("c1", { objects: [text("own")] }), course("c2"), course("c3"), map({ kind: "all_controls" })];
    const plan = drawsTheSame(event(rows));
    expect(plan.shared).toEqual([{ paper: "A4-portrait", scope: { courses: "all", allControls: true }, objects: [{ object: text("title"), z: 0 }, { object: text("logo"), z: 1 }], rows: rows.map((r) => r.seq) }]);
    expect(plan.rows.map((p) => [p.form, p.set, p.copy, p.templateObjects])).toEqual(rows.map(() => ["flatten", 0, undefined, 2]));
    expect(ids(of(plan, rows[0]!).layout!.objects)).toEqual(["own"]);
    expect(of(plan, rows[1]!).layout).toEqual({ ...ownLayoutOfRow(rows[1]!), objects: [] });
  });

  it("the set goes under every shared object the event has, so a map that draws some keeps its order", () => {
    const rows = [course("c1", { objects: [text("own")] }), course("c2")];
    const input = event(rows, { courses: ["c1", "c2"], pageObjects: [shared("k6", { courses: "all" }, 5), shared("low", { courses: ["c1"] }, -2)] });
    const plan = drawsTheSame(input);
    expect(plan.shared[0]!.objects.map((o) => o.z)).toEqual([-4, -3]);
    expect(ids(flattenDraws(input, plan)[0]!.after)).toEqual(["title", "logo", "low", "k6", "own"]);
  });

  it("a one-course event is lifted for every course; one map among other courses is copied", () => {
    const only = course("c1");
    expect(drawsTheSame(event([only], { courses: ["c1"] })).shared[0]!.scope).toEqual({ courses: "all" });
    // The other courses have maps on another paper: neither group holds every course.
    const rows = [course("c1"), course("c2", { template: A3 })];
    const plan = drawsTheSame(event(rows));
    expect(plan.shared).toEqual([]);
    expect(plan.rows.map((p) => p.copy)).toEqual(["single", "single"]);
    expect(ids(of(plan, rows[0]!).layout!.objects)).toEqual(["title", "logo"]);
    // All controls alone is never "every course".
    expect(planEventFlatten(event([map({ kind: "all_controls" })], { courses: [] })).rows[0]).toMatchObject({ copy: "single" });
  });

  it("two templates on one paper: each group lists its courses; a course on both gets copies, the rest is still lifted", () => {
    const rows = [course("c1"), course("c2"), course("c3", { template: Y })];
    const plan = drawsTheSame(event(rows));
    expect(plan.shared.map((s) => [s.scope, s.rows])).toEqual([[{ courses: ["c1", "c2"] }, [rows[0]!.seq, rows[1]!.seq]]]);
    expect(of(plan, rows[2]!)).toMatchObject({ copy: "single" });

    const both = [course("c1"), course("c1", { template: Y }), course("c2"), course("c3")];
    const second = drawsTheSame(event(both));
    expect(second.shared.map((s) => s.scope)).toEqual([{ courses: ["c2", "c3"] }]);
    expect(second.rows.map((p) => p.copy)).toEqual(["otherTemplate", "otherTemplate", undefined, undefined]);
    // A second layout on another paper is no conflict: the paper keeps the set off it.
    const other = [course("c1"), course("c1", { template: A3 }), course("c2"), course("c3")];
    expect(drawsTheSame(event(other)).shared.map((s) => [s.paper, s.scope])).toEqual([["A4-portrait", { courses: "all" }]]);
  });

  it("the parts of a course on one template are one group; a template without objects needs neither set nor copy", () => {
    const parts = [course("c1"), course("c1"), course("c2", { template: NONE }), course("c3", { template: A3 })];
    const plan = drawsTheSame(event(parts));
    expect(plan.shared.map((s) => [s.scope, s.rows.length])).toEqual([[{ courses: ["c1"] }, 2]]);
    expect(of(plan, parts[2]!)).toMatchObject({ form: "flatten", templateObjects: 0 });
    expect(of(plan, parts[2]!).copy).toBeUndefined();
  });

  it("a map that already has its own layout is never written, and no set reaches it", () => {
    const flat = flatOf(course("c1", { objects: [text("mine")] }));
    const rows = [flat, course("c2"), course("c3")];
    const plan = drawsTheSame(event(rows));
    expect(of(plan, flat)).toEqual({ id: flat.id, seq: flat.seq, name: flat.name, kind: "course", form: "flat" });
    expect(plan.shared.map((s) => s.scope)).toEqual([{ courses: ["c2", "c3"] }]);
    // A course with a flat map and a legacy one on the same paper: the legacy one gets copies.
    const two = [flatOf(course("c2")), course("c2"), course("c3")];
    const second = drawsTheSame(event(two, { courses: ["c2", "c3"] }));
    expect(second.shared).toEqual([]);
    expect(second.rows.map((p) => p.copy)).toEqual([undefined, "flatMap", "single"]);
  });

  it("setter maps: shared when all of the event's are in the group; a class's map and a setter map of one course always get copies", () => {
    const S = template({ objects: [text("setter title")] });
    const setters = [map({ kind: "setter", template: S, props: { setter: 1, controlIds: [] } }), map({ kind: "setter", template: S, props: { setter: 2, controlIds: [] }, overrides: { controlNames: true } })];
    const plan = drawsTheSame(event(setters, { courses: [] }));
    expect(plan.shared.map((s) => s.scope)).toEqual([{ courses: [], setter: true }]);
    expect(of(plan, setters[1]!)).toMatchObject({ showNames: true });
    expect(of(plan, setters[0]!).showNames).toBeUndefined();

    const spread = [...setters, map({ kind: "setter", template: Y, props: { setter: 3, controlIds: [] } })];
    const second = drawsTheSame(event(spread, { courses: [] }));
    expect(second.shared).toEqual([]);
    expect(second.rows.map((p) => p.copy)).toEqual(["setterMapsDiffer", "setterMapsDiffer", "setterMapsDiffer"]);

    const frozen = [course("c1"), course("c2"), course("c1", { classId: "class-1" }), map({ kind: "setter", courseId: "c1", props: { setter: 1, controlIds: [] } })];
    const third = drawsTheSame(event(frozen, { courses: ["c1", "c2"] }));
    expect(third.shared.map((s) => [s.scope, s.rows.length])).toEqual([[{ courses: "all" }, 2]]);
    expect(third.rows.map((p) => p.copy)).toEqual([undefined, undefined, "class", "setterOfCourse"]);
    expect(ids(of(third, frozen[2]!).layout!.objects)).toEqual(["title", "logo"]);
  });

  it("a removed course's map or a variant's own is lifted with every course, copied when the set lists courses", () => {
    const rows = [course("c1"), course("c2"), course("gone")];
    expect(drawsTheSame(event(rows, { courses: ["c1", "c2"] })).rows.map((p) => p.set)).toEqual([0, 0, 0]);
    const listed = [...rows, course("c3", { template: Y })];
    const plan = drawsTheSame(event(listed));
    expect(plan.shared.map((s) => s.scope)).toEqual([{ courses: ["c1", "c2"] }]);
    expect(of(plan, rows[2]!)).toMatchObject({ copy: "courseNotNamed" });
  });

  it("rows that cannot be read are left and named; no set reaches one whose template says it is on that paper", () => {
    const bare = course("c1", { template: null, objects: [text("x")] });
    const empty = course("c1", { template: null });
    const broken = course("c3", { overrides: { printScale: "big" } });
    const rows = [bare, empty, broken, course("c2"), course("c2")];
    const plan = drawsTheSame(event(rows));
    expect(plan.rows.slice(0, 3).map((p) => [p.form, p.holdsData, p.layout])).toEqual([["noTemplate", true, undefined], ["noTemplate", undefined, undefined], ["unreadable", undefined, undefined]]);
    expect(plan.shared.map((s) => s.scope)).toEqual([{ courses: ["c2"] }]);
    // With every readable course in the group the scope would be every course, which the broken map is in.
    const all = [broken, course("c1"), course("c2")];
    expect(drawsTheSame(event(all)).shared.map((s) => s.scope)).toEqual([{ courses: ["c1", "c2"] }]);
    expect(of(plan, broken).why).toMatch(/^printScale: /);
    // A template whose scale no row may store: its maps are left, not planned and then refused by the write.
    const far = template({ printScale: 150_000 });
    const unwritable = planEventFlatten(event([course("c1", { template: far }), course("c2", { template: far })]));
    expect(unwritable.rows.map((p) => p.form)).toEqual(["unreadable", "unreadable"]);
    expect(unwritable.shared).toEqual([]);
  });

  it("a map without a template that a class prints through the class's own template: no set on that paper names its course", () => {
    // c1 has a map on X and one without a template. A class that runs c1 has a stored template on A4 portrait,
    // so it prints the second map on that paper, and a set that names c1 there would be drawn on it too.
    const rows = [course("c1"), course("c1", { template: null }), course("c2"), course("c3")];
    const plan = drawsTheSame(event(rows, { classPapers: [{ courseId: "c1", paper: "A4-portrait" }] }));
    expect(plan.shared.map((s) => [s.scope, s.rows])).toEqual([[{ courses: ["c2", "c3"] }, [rows[2]!.seq, rows[3]!.seq]]]);
    expect(of(plan, rows[0]!)).toMatchObject({ form: "flatten", copy: "noTemplateMap" });
    // The class's template on another paper, or no such class: the map without a template is in nobody's way.
    for (const classPapers of [[{ courseId: "c1", paper: "A3-landscape" }], [{ courseId: "c2", paper: "A4-portrait" }], undefined]) {
      const free = drawsTheSame(event([course("c1"), course("c1", { template: null }), course("c2"), course("c3")], { classPapers }));
      expect(free.shared.map((s) => s.scope)).toEqual([{ courses: "all" }]);
    }
  });

  it("a map that cannot be read through its own template but prints for a class through the class's: no set on the class's paper names its course", () => {
    // c1's first map fails on its template's scale; a class that runs c1 has a stored template on A3, and prints that map through it.
    const far = template({ printScale: 150_000 });
    const rows = [course("c1", { template: far }), course("c1", { template: A3 }), course("c2", { template: A3 }), course("c3", { template: A3 })];
    const plan = planEventFlatten(event(rows, { classPapers: [{ courseId: "c1", paper: "A3-landscape" }] }));
    expect(plan.shared.map((s) => [s.paper, s.scope])).toEqual([["A3-landscape", { courses: ["c2", "c3"] }]]);
    expect(plan.rows.map((p) => [p.form, p.copy])).toEqual([["unreadable", undefined], ["flatten", "unreadableMap"], ["flatten", undefined], ["flatten", undefined]]);
    // Without such a class the unreadable map is on A4 by its template, and A3's furniture is on every course.
    expect(planEventFlatten(event([course("c1", { template: far }), course("c1", { template: A3 }), course("c2", { template: A3 }), course("c3", { template: A3 })])).shared.map((s) => s.scope)).toEqual([{ courses: "all" }]);
  });

  it("a map no scope can name (a course map without a course) gets copies; the others are still shared", () => {
    const rows = [map(), course("c1"), course("c2"), course("c3")];
    const plan = drawsTheSame(event(rows));
    expect(of(plan, rows[0]!)).toMatchObject({ form: "flatten", copy: "notShareable" });
    expect(plan.shared.map((s) => [s.scope, s.rows])).toEqual([[{ courses: "all" }, rows.slice(1).map((r) => r.seq)]]);
  });

  it("no room under the event's shared objects (z at the stored limit): copies, and the maps still draw the same but for the order", () => {
    const rows = [course("c1"), course("c2"), course("c3")];
    const plan = planEventFlatten(event(rows, { pageObjects: [shared("deep", { courses: [] }, -999_999, "A3-landscape")] }));
    expect(plan.shared).toEqual([]);
    expect(plan.rows.map((p) => p.copy)).toEqual(["zRange", "zRange", "zRange"]);
    // One step higher there is room for the two objects.
    const fits = drawsTheSame(event([course("c1"), course("c2"), course("c3")], { pageObjects: [shared("deep", { courses: [] }, -999_998, "A3-landscape")] }));
    expect(fits.shared.map((s) => s.objects.map((o) => o.z))).toEqual([[-1_000_000, -999_999]]);
  });

  it("a copied map that draws shared objects already: its template's objects end up above them, and the plan says so", () => {
    const rows = [course("c1"), course("c2", { template: A3 })];
    const input = event(rows, { pageObjects: [shared("k6", { courses: ["c1"] }, 0), shared("a3", { courses: "all" }, 1, "A3-portrait")] });
    const plan = planEventFlatten(input);
    expect(plan.rows.map((p) => [p.copy, p.reordered])).toEqual([["single", 1], ["single", undefined]]);
    const [first, second] = flattenDraws(input, plan);
    expect(ids(first!.before)).toEqual(["title", "logo", "k6"]);
    expect(ids(first!.after)).toEqual(["k6", "title", "logo"]);
    expect(first).toMatchObject({ reordered: true });
    expect(ids(second!.after)).toEqual(ids(second!.before));
  });

  it("planning twice is planning once: after the run every row is flat and nothing is left to do", () => {
    const rows = [course("c1", { objects: [text("own")] }), course("c2"), map({ kind: "all_controls" })];
    const input = event(rows, { courses: ["c1", "c2"] });
    const plan = planEventFlatten(input);
    const after = event(rows.map((r) => ({ ...r, layout: of(plan, r).layout })), {
      courses: ["c1", "c2"],
      pageObjects: plan.shared.flatMap((s, n) => s.objects.map((o, i): StoredPageObject => ({ id: `p${n}${i}`, seq: i + 1, object: o.object, scope: s.scope, paper: s.paper, z: o.z, version: 1n }))),
    });
    const again = planEventFlatten(after);
    expect(again.shared).toEqual([]);
    expect(again.rows.map((p) => p.form)).toEqual(["flat", "flat", "flat"]);
    expect(again.overprint).toEqual({ outcome: "default", set: null });
    // And what the flat rows draw is what the legacy rows drew.
    expect(flattenDraws(after, again).map((d) => ids(d.after))).toEqual(flattenDraws(input, plan).map((d) => ids(d.before)));
  });
});

describe("planEventFlatten: overprint sizes (11 §5 \"Legacy constructs\"; course-layout.md §10)", () => {
  const big = { ...defaultMapAppearance, circleRadiusMm: 3, lineWidthMm: 0.35, numberHeightMm: 6 };
  const sized = (appearance: unknown, over: Record<string, unknown> = {}) => template({ settings: { ...settings, appearance }, ...over });

  it("every map at the default: nothing is set and no layout carries sizes", () => {
    const plan = planEventFlatten(event([course("c1"), course("c2")]));
    expect(plan.overprint).toEqual({ outcome: "default", set: null });
    expect(plan.rows.every((p) => p.layout && !("appearance" in p.layout))).toBe(true);
  });

  it("one value on every map becomes the event's, as multipliers, and leaves the layouts", () => {
    const plan = planEventFlatten(event([course("c1", { template: sized(big) }), course("c2", { template: sized(big, { paper: "A3" }) })]));
    expect(plan.overprint).toEqual({ outcome: "moved", set: { circle: 1.2, number: 1.5 } });
    expect(plan.rows.map((p) => [p.ownSizes, "appearance" in p.layout!])).toEqual([[undefined, false], [undefined, false]]);
    // A map that had its own layout with the same sizes counts for "the same on every map" and is not written:
    // it keeps those sizes as its own, and does not follow a later change of the event's.
    const flat = flatOf(course("c3", { template: sized(big) }));
    const beside = planEventFlatten(event([course("c1", { template: sized(big) }), flat]));
    expect(beside.overprint).toEqual({ outcome: "moved", set: { circle: 1.2, number: 1.5 } });
    expect(beside.rows.map((p) => [p.form, p.layout === undefined ? null : "appearance" in p.layout])).toEqual([["flatten", false], ["flat", null]]);
    expect(flat.layout).toHaveProperty("appearance");
  });

  it("a map the run leaves that still prints counts: its sizes must be the same too, or the value stays on the maps", () => {
    // A template whose scale no row may store: its map is left, and prints as before. At the default sizes it
    // follows the event, so the others' value is not made the event's.
    const left = planEventFlatten(event([course("c1", { template: sized(big) }), course("c2", { template: template({ printScale: 150_000 }) })]));
    expect(left.rows.map((p) => p.form)).toEqual(["flatten", "unreadable"]);
    expect(left.overprint).toEqual({ outcome: "leftMap", set: null });
    expect(left.rows[0]).toMatchObject({ ownSizes: true });
    expect(left.rows[0]!.layout!.appearance).toEqual(big);
    // With the same sizes of its own it draws them whatever the event has: the value moves.
    const same = planEventFlatten(event([course("c1", { template: sized(big) }), course("c2", { template: sized(big, { printScale: 150_000 }) })]));
    expect(same.overprint).toEqual({ outcome: "moved", set: { circle: 1.2, number: 1.5 } });
    // A row whose own scale does not parse does not print as a map of its own, and is in nobody's way.
    const broken = () => [course("c1", { template: sized(big) }), course("c2", { overrides: { printScale: "big" } })];
    expect(planEventFlatten(event(broken())).overprint.outcome).toBe("moved");
    // But a class with a stored scale of its own prints it at that scale, through the map's template: not moved.
    expect(planEventFlatten(event(broken(), { classScales: ["c2"] })).overprint).toEqual({ outcome: "leftMap", set: null });
    expect(planEventFlatten(event(broken(), { classScales: ["c1"] })).overprint.outcome).toBe("moved");
    // A left map that a class prints through the class's own template, at sizes the plan does not read: not moved.
    const bare = () => [course("c1", { template: sized(big) }), course("c2", { template: null })];
    expect(planEventFlatten(event(bare(), { classPapers: [{ courseId: "c2", paper: "A3-landscape" }] })).overprint).toEqual({ outcome: "leftMap", set: null });
    // A map without a template is not printed by a class that has a scale only, nor without any class.
    expect(planEventFlatten(event(bare(), { classScales: ["c2"] })).overprint.outcome).toBe("moved");
    expect(planEventFlatten(event(bare())).overprint.outcome).toBe("moved");
  });

  it("mixed values stay on the maps that have them; a map at the default follows the event", () => {
    const plan = planEventFlatten(event([course("c1", { template: sized(big) }), course("c2")]));
    expect(plan.overprint).toEqual({ outcome: "mixed", set: null });
    expect(plan.rows.map((p) => [p.ownSizes, p.layout!.appearance])).toEqual([[true, big], [undefined, undefined]]);
    // A flat map counts: one that follows the event makes the others' value not the only one.
    const withFlat = planEventFlatten(event([flatOf(course("c1")), course("c2", { template: sized(big) })]));
    expect(withFlat.overprint.outcome).toBe("mixed");
    expect(withFlat.rows[1]!.layout!.appearance).toEqual(big);
  });

  it("an event that has sizes keeps them: a map with its own keeps those, whatever the event's value is", () => {
    for (const overprint of [{ circle: 2 }, null]) {
      const plan = planEventFlatten(event([course("c1", { template: sized(big) }), course("c2", { template: sized(big) })], { overprint }));
      expect(plan.overprint).toEqual({ outcome: "eventHasSizes", set: null });
      expect(plan.rows.map((p) => p.layout!.appearance)).toEqual([big, big]);
    }
  });

  it("a template's purple is never kept: alone it leaves no sizes, with sizes the default purple is stored", () => {
    const purple = planEventFlatten(event([course("c1", { template: sized({ ...defaultMapAppearance, purple: "#ff00ff" }) }), course("c2")]));
    expect(purple.overprint.outcome).toBe("default");
    expect(purple.rows.map((p) => [p.purpleDropped, "appearance" in p.layout!])).toEqual([[true, false], [undefined, false]]);
    const both = planEventFlatten(event([course("c1", { template: sized({ ...big, purple: "#ff00ff" }) }), course("c2")]));
    expect(both.rows[0]).toMatchObject({ purpleDropped: true, ownSizes: true });
    expect(both.rows[0]!.layout!.appearance).toEqual(big);
  });
});

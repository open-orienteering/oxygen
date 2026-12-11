/**
 * The flatten's plan against the print's own rules (slice K, K16a; docs/course-layout.md §6 "Carrying existing
 * rows over"; research 11-layout-model §5 "What proves identical print"). `planEventFlatten` checks its plan
 * with `flattenDraws`, which shares the planner's reading of a row; this file does not use it. Random events
 * are planned, the plan is carried out on the rows as data, and each map is resolved before and after with the
 * helpers the print job is built from (`layoutSourceOfRow`, `resolveMapLayout`, `sharedObjectsOfMapRow`,
 * `sheetObjects`, `sheetOverprintSizes`). The page, the objects in draw order, the sizes and Show names must be
 * the same, but for the one order change the plan names (`reordered`). That holds for a map the run leaves
 * too (one whose layout no row may store still prints), and for a left map as a class with a stored template
 * or scale of its own prints it (`rowForClass`); a matrix of every kind of left map against every class
 * override is the second test.
 *
 * The generator is seeded, so a failure names an event that can be made again.
 */
import { describe, expect, it } from "vitest";
import {
  type CourseMapObject,
  type EventOverprint,
  type PrintMapRow,
  type StoredPageObject,
  courseMapLayoutSchema,
  defaultMapAppearance,
  layoutSourceOfRow,
  ownLayoutOfRow,
  paperKeyOf,
  resolveMapLayout,
  rowForClass,
  sharedObjectsOfMapRow,
  sheetObjects,
  sheetOverprintSizes,
} from "@oxygen/shared";
import { type CopyReason, type FlattenEventInput, type FlattenRow, planEventFlatten } from "../course-maps/flatten.js";

const text = (id: string): CourseMapObject => ({ id, anchor: "page", kind: "text", x: 10, y: 10, text: id, fontSizeMm: 4, color: "#000000" }) as CourseMapObject;
const settings = (appearance: unknown = defaultMapAppearance) => ({ printMarginMm: 3, mapFrame: { x: 8, y: 8, width: 194, height: 281 }, description: { visible: true, x: 150, y: 12, cellSizeMm: 6 }, appearance });
const template = (over: Record<string, unknown> = {}) => ({ paper: "A4", orientation: "portrait", paperWidthMm: null, paperHeightMm: null, printScale: 10000, settings: settings(), objects: [text("t1"), text("t2")], ...over });
const TEMPLATES = [
  template(),
  template({ printScale: 7500 }),
  template({ objects: [text("y1")] }),
  template({ objects: [] }),
  template({ paper: "A3", orientation: "landscape" }),
  template({ settings: settings({ ...defaultMapAppearance, circleRadiusMm: 3 }) }),
  template({ settings: settings({ ...defaultMapAppearance, lineWidthMm: 0.5 }), objects: [text("y1")] }),
  template({ settings: settings({ ...defaultMapAppearance, purple: "#ff00ff" }) }),
  template({ objects: [text("t2"), text("t1")] }),
  template({ objects: [text("t1"), text("t1")] }),
  // Reads today, but no row may store it: its maps must be left, never planned.
  template({ printScale: 150_000 }),
];

/** A small seeded generator (a linear congruential one): the same events on every run. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  return { next, pick: <T,>(from: readonly T[]): T => from[Math.floor(next() * from.length)]! };
}

type Row = FlattenRow & PrintMapRow;

/** What the print draws of one map: the page, its objects in draw order, the overprint sizes, Show names. */
function printed(row: Row, pageObjects: readonly StoredPageObject[], overprint: EventOverprint | null) {
  const source = layoutSourceOfRow(row);
  const resolved = resolveMapLayout({ kind: row.kind, ...source });
  const shared = sharedObjectsOfMapRow(row, { pageObjects: [...pageObjects] }).map((o) => o.object);
  const { objects, appearance, ...page } = resolved.document;
  return {
    objects: sheetObjects(objects, source.objects.length, shared).map((o) => JSON.stringify(o)),
    sizes: JSON.stringify(sheetOverprintSizes(appearance, overprint ?? undefined)),
    page: JSON.stringify(page),
    names: resolved.controlNames,
  };
}

type ClassTemplate = NonNullable<Parameters<typeof rowForClass>[1]["sheetTemplate"]>;

function randomEvent(seed: number): FlattenEventInput & { rows: Row[]; classes: { courseId: string; printScale: number | null; template: ClassTemplate | null }[] } {
  const { next, pick } = random(seed);
  // One event in four has every map on templates with one set of sizes, so that the value can move to the event.
  const sized = [TEMPLATES[5]!, { ...TEMPLATES[5]!, objects: [text("y1")] }, { ...TEMPLATES[5]!, printScale: 150_000 }];
  const oneSize = next() < 0.25;
  const use = oneSize ? sized.slice(0, 1 + Math.floor(next() * 3)) : Array.from({ length: 1 + Math.floor(next() * 4) }, () => pick(TEMPLATES));
  const courses = ["c1", "c2", "c3"].slice(0, Math.floor(next() * 4));
  const anyCourse = [...courses, "gone", "variant"];
  const rows: Row[] = [];
  const count = 1 + Math.floor(next() * 7);
  for (let i = 0; i < count; i++) {
    const kind = pick(["course", "course", "course", "all_controls", "setter", "setter"]);
    const row = { id: `m${i}`, seq: i + 1, name: `M${i}`, kind, courseId: null as string | null, classId: null as string | null, props: {} as unknown, overrides: {} as unknown, objects: next() < 0.4 ? [text(`own${i}`)] : [], layout: null as unknown, template: pick(use) as unknown, windowCenter: null, course: null };
    if (kind === "course") {
      row.courseId = courses.length && next() < 0.85 ? pick(courses) : pick(anyCourse);
      if (next() < 0.1) row.classId = "class1";
      if (next() < 0.03) row.courseId = null;
    }
    if (kind === "setter") {
      row.props = { setter: 1, controlIds: [] };
      if (next() < 0.3) row.courseId = pick(anyCourse);
      if (next() < 0.5) row.overrides = { controlNames: true };
    }
    if (next() < 0.2) row.overrides = { ...(row.overrides as object), printScale: 5000 };
    const form = next();
    if (form < 0.12) {
      try {
        row.layout = ownLayoutOfRow(row as unknown as Row);
      } catch {
        // Not a row that can have a layout of its own; it stays legacy.
      }
      if (row.layout && !courseMapLayoutSchema.safeParse(row.layout).success) row.layout = null;
    } else if (form < 0.18) row.template = null;
    else if (form < 0.25) {
      row.overrides = { printScale: "x" };
      // In such an event, sometimes on a template at the default sizes: unreadable, so it does not count for
      // "one value", but a class with a scale of its own prints it, at the event's sizes.
      if (oneSize && next() < 0.5) row.template = TEMPLATES[0]!;
    }
    rows.push(row as unknown as Row);
  }
  const pageObjects: StoredPageObject[] = [];
  const made = next() < 0.5 ? 0 : 1 + Math.floor(next() * 3);
  for (let i = 0; i < made; i++) {
    const scope = { courses: next() < 0.4 ? ("all" as const) : courses.filter(() => next() < 0.5), ...(next() < 0.4 ? { allControls: true as const } : {}), ...(next() < 0.4 ? { setter: true as const } : {}) };
    pageObjects.push({ id: `0000-${i}`, seq: 100 + i, object: text(`p${i}`), scope, paper: pick(["A4-portrait", "A4-portrait", "A3-landscape"]), z: pick([0, 0, 1, -5, 999_999, -999_999, -999_998, 3]), version: 1n });
  }
  const overprint = pick([{}, {}, {}, { circle: 2 }, null, { circle: 1 }]);
  // Sometimes a class has a stored override: a template of its own, a scale, or both. It prints its course's
  // maps that have no layout of their own through them.
  const classes: { courseId: string; printScale: number | null; template: ClassTemplate | null }[] = [];
  if (courses.length > 0 && next() < 0.4) {
    const kind = next();
    classes.push({ courseId: pick(courses), printScale: kind < 0.6 ? 5000 : null, template: kind > 0.3 ? (pick(TEMPLATES) as unknown as ClassTemplate) : null });
  }
  return {
    rows,
    pageObjects,
    overprint,
    courses,
    classes,
    classPapers: classes.flatMap((c) => (c.template ? [{ courseId: c.courseId, paper: paperKeyOf(c.template) }] : [])),
    classScales: classes.flatMap((c) => (c.printScale !== null ? [c.courseId] : [])),
  };
}

describe("the flatten's plan, carried out, prints what was printed (the print's own helpers; K16a)", () => {
  it("a map the run leaves, in an event whose other maps have one set of sizes: it prints the same, as itself and for a class with a stored scale, template or both", () => {
    const big = TEMPLATES[5]!;
    const plain = TEMPLATES[0]!;
    const lefts: Record<string, Partial<Row>> = {
      "no template": { template: null },
      "a scale that does not parse, on a template at the default sizes": { template: plain as never, overrides: { printScale: "x" } },
      "a scale that does not parse, on a template with the others' sizes": { template: big as never, overrides: { printScale: "x" } },
      "a template whose scale no row may store, at the default sizes": { template: { ...plain, printScale: 150_000 } as never },
      "objects that do not parse": { template: plain as never, objects: "none" },
    };
    const classes: Record<string, { printScale: number | null; template: ClassTemplate | null }> = {
      "no class": { printScale: null, template: null },
      "a class with a scale": { printScale: 5000, template: null },
      "a class with a template at the default sizes": { printScale: null, template: plain as unknown as ClassTemplate },
      "a class with a template on A3 and a scale": { printScale: 5000, template: TEMPLATES[4]! as unknown as ClassTemplate },
    };
    let compared = 0;
    const outcomes = new Set<string>();
    for (const [leftName, over] of Object.entries(lefts)) {
      for (const [className, cls] of Object.entries(classes)) {
        const at = `${leftName}; ${className}`;
        const row = (id: string, courseId: string, more: Partial<Row> = {}) =>
          ({ id, seq: Number(id.slice(1)), name: id, kind: "course", courseId, classId: null, props: {}, overrides: {}, objects: [], layout: null, template: big, windowCenter: null, course: null, ...more }) as unknown as Row;
        const rows = [row("m1", "c1"), row("m2", "c2"), row("m3", "c2", over), row("m4", "c3", { template: TEMPLATES[4]! as never, overrides: {} }), row("m5", "c1", { template: { ...TEMPLATES[4]!, settings: big.settings } as never })];
        // m4 is on A3 at the default sizes in half of the cases, so that "one value" both holds and does not.
        for (const withDefault of [false, true]) {
          const used = withDefault ? rows : rows.filter((r) => r.id !== "m4");
          const has = className !== "no class";
          const input: FlattenEventInput = {
            rows: used,
            pageObjects: [],
            overprint: {},
            courses: ["c1", "c2", "c3"],
            classPapers: has && cls.template ? [{ courseId: "c2", paper: paperKeyOf(cls.template) }] : [],
            classScales: has && cls.printScale !== null ? ["c2"] : [],
          };
          const plan = planEventFlatten(input);
          outcomes.add(plan.overprint.outcome);
          const made: StoredPageObject[] = plan.shared.flatMap((set, s2) => set.objects.map((o, i) => ({ id: `zzzz-${s2}-${i}`, seq: 500 + s2 * 10 + i, object: o.object, scope: set.scope, paper: set.paper, z: o.z, version: 1n })));
          const after = plan.overprint.set ?? input.overprint;
          const left = used.find((r) => r.id === "m3")!;
          expect(["unreadable", "noTemplate"], at).toContain(plan.rows.find((p) => p.id === "m3")!.form);
          const views = [left, ...(has ? [rowForClass(left, { name: "H21", ...cls, sheetTemplate: cls.template }, false)] : [])];
          for (const view of views) {
            if (view.template === null) continue;
            let before: ReturnType<typeof printed>;
            try {
              before = printed(view, input.pageObjects, input.overprint);
            } catch {
              continue;
            }
            expect(printed(view, made, after), `${at}${withDefault ? ", with a map at the default" : ""}${view === left ? "" : ", for the class"}`).toEqual(before);
            compared++;
          }
        }
      }
    }
    // The matrix reaches a value that moves and one that is held for the left map, and compares prints in both.
    expect([...outcomes].sort()).toEqual(["leftMap", "mixed", "moved"]);
    expect(compared).toBe(30);
  });

  it("2 000 random events: every map's page, objects in order, sizes and Show names are the same, a left map's and a class's print of a left map included; only a map the plan names has another order", () => {
    const reasons = new Set<CopyReason>();
    let lifted = 0;
    let unwritable = 0;
    let classPrints = 0;
    const outcomes = new Map<string, number>();
    for (let seed = 1; seed <= 2000; seed++) {
      const input = randomEvent(seed);
      const plan = planEventFlatten(input);
      const made: StoredPageObject[] = plan.shared.flatMap((set, s) => set.objects.map((o, i) => ({ id: `zzzz-${s}-${i}`, seq: 500 + s * 10 + i, object: o.object, scope: set.scope, paper: set.paper, z: o.z, version: 1n })));
      if (plan.shared.length > 0) lifted++;
      const overprintAfter = plan.overprint.set ?? input.overprint;
      outcomes.set(plan.overprint.outcome, (outcomes.get(plan.overprint.outcome) ?? 0) + 1);
      for (const set of plan.shared) {
        // Under every shared object the event had, and inside the stored range.
        for (const o of set.objects) {
          expect(input.pageObjects.every((p) => p.z > o.z), `seed ${seed}: z under the event's`).toBe(true);
          expect(o.z, `seed ${seed}: z in range`).toBeGreaterThanOrEqual(-1_000_000);
        }
      }
      for (const row of input.rows) {
        const p = plan.rows.find((x) => x.id === row.id)!;
        const at = `seed ${seed}, map ${row.seq}`;
        if (p.copy) reasons.add(p.copy);
        let before: ReturnType<typeof printed> | null = null;
        try {
          before = printed(row, input.pageObjects, input.overprint);
        } catch {
          // The print cannot read it: the plan must leave it.
        }
        // A map the run leaves, as a class with a stored override prints it: through the class's template, or its own with the class's scale.
        if (p.form === "unreadable" || p.form === "noTemplate") {
          for (const cls of input.classes) {
            if (row.kind !== "course" || row.classId || row.courseId !== cls.courseId) continue;
            const forClass = rowForClass(row, { name: "H21", printScale: cls.printScale, sheetTemplate: cls.template }, false);
            // Without a template of the map's or the class's there is nothing to print through.
            if (forClass.template === null) continue;
            let classBefore: ReturnType<typeof printed>;
            try {
              classBefore = printed(forClass, input.pageObjects, input.overprint);
            } catch {
              continue;
            }
            expect(printed(forClass, [...input.pageObjects, ...made], overprintAfter), `${at}, for the class`).toEqual(classBefore);
            classPrints++;
          }
        }
        if (before === null || row.template === null) {
          expect(["unreadable", "noTemplate"], at).toContain(p.form);
          continue;
        }
        if (p.form === "unreadable") {
          // Prints today, but its layout is one no row may store (the template's scale): left and named, and
          // it prints after the run what it printed before.
          expect(p.why, at).toMatch(/printScale/);
          expect(printed(row, [...input.pageObjects, ...made], overprintAfter), `${at}, left as it is`).toEqual(before);
          unwritable++;
          continue;
        }
        expect(["flatten", "flat"], at).toContain(p.form);
        // What the run stores: the planned layout through the schema, and Show names in `props`.
        const after = printed(
          p.form === "flatten" ? { ...row, layout: courseMapLayoutSchema.parse(p.layout), ...(p.showNames ? { props: { ...(row.props as object), controlNames: true } } : {}) } : row,
          [...input.pageObjects, ...made],
          overprintAfter,
        );
        if (p.reordered) expect([...after.objects].sort(), at).toEqual([...before.objects].sort());
        else expect(after.objects, at).toEqual(before.objects);
        expect(after.sizes, at).toBe(before.sizes);
        expect(after.page, at).toBe(before.page);
        expect(after.names, at).toBe(before.names);
      }
    }
    // The generator reaches what it is for: sets are made, rows are left for their scale, and every copy rule but the two that never fire.
    expect(lifted).toBeGreaterThan(200);
    expect(unwritable).toBeGreaterThan(20);
    expect(classPrints).toBeGreaterThan(20);
    // Every sizes outcome occurs, the value held for a left map included.
    for (const outcome of ["default", "moved", "mixed", "leftMap", "eventHasSizes"]) expect(outcomes.get(outcome) ?? 0, outcome).toBeGreaterThan(10);
    expect([...reasons].sort()).toEqual(["class", "courseNotNamed", "flatMap", "noTemplateMap", "notShareable", "otherTemplate", "setterMapsDiffer", "setterOfCourse", "single", "unreadableMap", "zRange"]);
  });
});

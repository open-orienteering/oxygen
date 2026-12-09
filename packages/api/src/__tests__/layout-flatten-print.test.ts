/**
 * The flatten's plan against the print's own rules (slice K, K16a; docs/course-layout.md §6 "Carrying existing
 * rows over"; research 11-layout-model §5 "What proves identical print"). `planEventFlatten` checks its plan
 * with `flattenDraws`, which shares the planner's reading of a row; this file does not use it. Random events
 * are planned, the plan is carried out on the rows as data, and each map is resolved before and after with the
 * helpers the print job is built from (`layoutSourceOfRow`, `resolveMapLayout`, `sharedObjectsOfMapRow`,
 * `sheetObjects`, `sheetOverprintSizes`). The page, the objects in draw order, the sizes and Show names must be
 * the same, but for the one order change the plan names (`reordered`).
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
  resolveMapLayout,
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

function randomEvent(seed: number): FlattenEventInput & { rows: Row[] } {
  const { next, pick } = random(seed);
  const use = Array.from({ length: 1 + Math.floor(next() * 4) }, () => pick(TEMPLATES));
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
    else if (form < 0.25) row.overrides = { printScale: "x" };
    rows.push(row as unknown as Row);
  }
  const pageObjects: StoredPageObject[] = [];
  const made = next() < 0.5 ? 0 : 1 + Math.floor(next() * 3);
  for (let i = 0; i < made; i++) {
    const scope = { courses: next() < 0.4 ? ("all" as const) : courses.filter(() => next() < 0.5), ...(next() < 0.4 ? { allControls: true as const } : {}), ...(next() < 0.4 ? { setter: true as const } : {}) };
    pageObjects.push({ id: `0000-${i}`, seq: 100 + i, object: text(`p${i}`), scope, paper: pick(["A4-portrait", "A4-portrait", "A3-landscape"]), z: pick([0, 0, 1, -5, 999_999, -999_999, -999_998, 3]), version: 1n });
  }
  return { rows, pageObjects, overprint: pick([{}, {}, {}, { circle: 2 }, null, { circle: 1 }]), courses };
}

describe("the flatten's plan, carried out, prints what was printed (the print's own helpers; K16a)", () => {
  it("2 000 random events: every map's page, objects in order, sizes and Show names are the same; only a map the plan names has another order", () => {
    const reasons = new Set<CopyReason>();
    let lifted = 0;
    let unwritable = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      const input = randomEvent(seed);
      const plan = planEventFlatten(input);
      const made: StoredPageObject[] = plan.shared.flatMap((set, s) => set.objects.map((o, i) => ({ id: `zzzz-${s}-${i}`, seq: 500 + s * 10 + i, object: o.object, scope: set.scope, paper: set.paper, z: o.z, version: 1n })));
      if (plan.shared.length > 0) lifted++;
      const overprintAfter = plan.overprint.set ?? input.overprint;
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
        if (before === null || row.template === null) {
          expect(["unreadable", "noTemplate"], at).toContain(p.form);
          continue;
        }
        if (p.form === "unreadable") {
          // Prints today, but its layout is one no row may store (the template's scale): left and named.
          expect(p.why, at).toMatch(/printScale/);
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
    expect([...reasons].sort()).toEqual(["class", "courseNotNamed", "flatMap", "notShareable", "otherTemplate", "setterMapsDiffer", "setterOfCourse", "single", "unreadableMap", "zRange"]);
  });
});

/**
 * Making a map's row flat (slice K; docs/course-layout.md §6 "Carrying existing rows over", §9 "Loading a
 * template"; research 11-layout-model §5 "The flatten job"). A legacy `course_maps` row reads its layout through
 * its template, its overrides and its objects; a flat row has a layout of its own (`course_maps.layout`, K4a).
 * One way to turn the first into the second, used by a template load (K8b) and by the flatten of existing
 * events (K16a, `layout-flatten`).
 *
 * The legacy columns are never written: they are the anchor the previous image reads until the drop (11 §4).
 */
import {
  type CourseMapLayout,
  type CourseMapObject,
  type EventOverprint,
  type PageObjectScope,
  type PrintMapRow,
  type StoredPageObject,
  courseMapLayoutSchema,
  courseMapOverridesSchema,
  defaultMapAppearance,
  eventOverprintSchema,
  isFlatRow,
  layoutSourceOfRow,
  legacySizesOf,
  normaliseEventOverprint,
  ownLayoutOfRow,
  pageObjectInScope,
  paperKeyOf,
  setterSheetPropsSchema,
} from "@oxygen/shared";
import { ZodError } from "zod";
import type { Prisma } from "../generated/prisma/client.js";
import { nextObjectVersion } from "../course-objects.js";

/** What of a row its layout is read from (`ownLayoutOfRow`). */
export type RowLayoutSource = Pick<PrintMapRow, "name" | "kind" | "props" | "overrides" | "objects" | "layout" | "template">;

/** A row's layout as its own, and how many of its leading objects are its template's (0 on a flat row). */
export interface RowLayout {
  layout: CourseMapLayout;
  under: number;
}

/** What a stored value fails on, short enough for a report line: the first few issues with their paths. */
function whyUnreadable(error: unknown): string {
  if (error instanceof ZodError) {
    const issues = error.issues.slice(0, 3).map((i) => `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`);
    return `${issues.join("; ")}${error.issues.length > 3 ? `; and ${error.issues.length - 3} more` : ""}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * A row's layout as its own (`ownLayoutOfRow`), or why there is none to read: a legacy row without a template
 * (`noLayout`), or stored values that do not make a layout a row may store (`unreadable`, with what they fail
 * on; 11 §5 risk 1: such a row is reported, never guessed at). That is JSON that does not parse, and also a
 * template whose columns give a layout outside `courseMapLayoutSchema` (a scale out of range, a custom paper
 * without sizes): it reads today, but the row could not be written. On a legacy row the template's objects
 * come first (`under` of them), then the row's own.
 */
export function readRowLayoutOrWhy(row: RowLayoutSource): RowLayout | "noLayout" | { unreadable: string } {
  if (!isFlatRow(row) && !row.template) return "noLayout";
  try {
    const layout = ownLayoutOfRow(row);
    const stored = courseMapLayoutSchema.safeParse(layout);
    if (!stored.success) return { unreadable: whyUnreadable(stored.error) };
    return { layout, under: isFlatRow(row) ? 0 : layout.objects.length - layoutSourceOfRow(row).objects.length };
  } catch (error) {
    return { unreadable: whyUnreadable(error) };
  }
}

/** `readRowLayoutOrWhy` without the reason. */
export function readRowLayout(row: RowLayoutSource): RowLayout | "noLayout" | "unreadable" {
  const read = readRowLayoutOrWhy(row);
  return typeof read === "object" && "unreadable" in read ? "unreadable" : read;
}

/** The layout without its template's objects: what a row stores when those are drawn as shared page objects (the lift). */
export function liftedLayout(read: RowLayout): CourseMapLayout {
  return { ...read.layout, objects: read.layout.objects.slice(read.under) };
}

/** Show names of a legacy setter map is in `overrides`; a flat row keeps it in `props` (K4a). */
export function carriesShowNames(row: Pick<PrintMapRow, "kind" | "props" | "overrides" | "layout">): boolean {
  if (isFlatRow(row) || row.kind !== "setter" || !setterSheetPropsSchema.safeParse(row.props).success) return false;
  return courseMapOverridesSchema.safeParse(row.overrides).data?.controlNames === true;
}

const json = (v: unknown) => v as Prisma.InputJsonValue;

/**
 * Stores a map's layout on the row, which makes a legacy row flat (K4a's read rule then reads nothing else of
 * it), with a new token. Show names of a legacy setter map moves from `overrides` to `props`. Nothing else of
 * the row is written.
 */
export async function writeFlatLayout(
  tx: Prisma.TransactionClient,
  row: { id: string } & Pick<PrintMapRow, "kind" | "props" | "overrides" | "layout">,
  layout: CourseMapLayout,
): Promise<bigint> {
  const version = nextObjectVersion();
  await tx.courseMap.update({
    where: { id: row.id },
    data: { layout: json(courseMapLayoutSchema.parse(layout)), ...(carriesShowNames(row) ? { props: json({ ...(row.props as object), controlNames: true }) } : {}), version },
  });
  return version;
}

// ── The plan for one event (K16a) ───────────────────────────────────────────────────────────────────────────

/** A `course_maps` row as the planner reads it: plain data, so a restore's staging rows can be planned too (K18). */
export interface FlattenRow extends RowLayoutSource {
  id: string;
  seq: number;
  courseId: string | null;
  classId: string | null;
}

export interface FlattenEventInput {
  /** Every `course_maps` row of the event. */
  rows: readonly FlattenRow[];
  /** The event's shared page objects as they are (`loadPageObjects`). */
  pageObjects: readonly StoredPageObject[];
  /** `events.overprint` as read (`eventOverprintOf`): null when the stored value does not parse. */
  overprint: EventOverprint | null;
  /** The courses a scope can name: the event's root courses that are not removed (`loadPageScopeIds`). */
  courses: readonly string[];
  /**
   * For each class that has a stored template of its own (`classes.sheet_template_id`): the course it runs and
   * that template's paper (`paperKeyOf`). Such a class prints its course's maps that have no layout of their
   * own on that template, a map without a template included, so a shared set on that paper must not name it.
   */
  classPapers?: readonly { courseId: string; paper: string }[];
  /**
   * The courses run by a class that has a stored print scale of its own (`classes.print_scale`). Such a class
   * prints its course's legacy maps at that scale in place of the map's own, so a map that cannot be read
   * for its scale alone still prints for the class.
   */
  classScales?: readonly string[];
}

/**
 * Why a row's template objects are copied into the map and not drawn as shared page objects (11 §5 "The lift"):
 * - `class`, `setterOfCourse`: a class's map and a setter map of one course never draw shared objects;
 * - `notShareable`: a row no scope names (a course map without a course);
 * - `single`: the only map with these objects on this paper, in an event with other courses;
 * - `otherTemplate`: its course (or All controls) has another map on the same paper with other objects;
 * - `flatMap`: a map that already has its own layout, on the same paper, would draw them too;
 * - `setterMapsDiffer`: the event's setter maps are not all on these objects;
 * - `unreadableMap`: a map that cannot be read is on the same paper and would draw them too: by its own
 *   template's columns, or because a class that runs its course prints it through the class's stored template,
 *   which is on this paper (a row that fails on its own template reads through the class's);
 * - `noTemplateMap`: a map of its course has no template, and a class that runs the course prints that map
 *   through the class's stored template, which is on this paper: it would draw them too;
 * - `courseNotNamed`: its course is removed or a variant's own, and the objects are not on every course;
 * - `zRange`, `check`: the shared set could not be placed under the event's shared objects, or would not draw
 *   the same on every map (never expected; the copy is always exact).
 */
export type CopyReason = "class" | "setterOfCourse" | "notShareable" | "single" | "otherTemplate" | "flatMap" | "setterMapsDiffer" | "unreadableMap" | "noTemplateMap" | "courseNotNamed" | "zRange" | "check";

export interface FlattenRowPlan {
  id: string;
  seq: number;
  name: string;
  kind: string;
  /**
   * `flatten`: written by the run. `flat`: has its own layout already, never written. `noTemplate`: a legacy row
   * without a template, left as it is ("no layout yet"). `unreadable`: stored JSON does not parse, left as it is.
   */
  form: "flatten" | "flat" | "noTemplate" | "unreadable";
  /** `flatten`: the layout the run stores. */
  layout?: CourseMapLayout;
  /** `flatten`: how many objects its template gives it. */
  templateObjects?: number;
  /** `flatten`: the shared set (index into `shared`) that draws its template's objects. */
  set?: number;
  /** `flatten`, with template objects and no `set`: why they are copied. */
  copy?: CopyReason;
  /**
   * `flatten`, copied: how many shared objects the map already draws. Its template's objects were under them and
   * are above them once they are the map's own (docs/course-layout.md §9: a map made flat).
   */
  reordered?: number;
  /** `flatten`: Show names moves from `overrides` to `props`. */
  showNames?: boolean;
  /** `flatten`: the layout keeps overprint sizes of its own (`layout.appearance`). */
  ownSizes?: boolean;
  /** `flatten`: the template's purple was not the default; it is not kept (it never printed). */
  purpleDropped?: boolean;
  /** `noTemplate`: the row holds own objects or overrides, which K18's guard refuses. */
  holdsData?: boolean;
  /** `unreadable`: what the stored values fail on. */
  why?: string;
}

/** One set of shared page objects the run makes: a template's objects, drawn on the maps that were laid out with it. */
export interface FlattenSharedSet {
  paper: string;
  scope: PageObjectScope<string>;
  objects: { object: CourseMapObject; z: number }[];
  /** The maps (seq) whose template objects these are. */
  rows: number[];
}

export interface FlattenPlan {
  rows: FlattenRowPlan[];
  shared: FlattenSharedSet[];
  overprint: {
    /**
     * `default`: every map draws the IOF sizes. `moved`: every map had the same sizes of its own, which become
     * the event's (`set`). `mixed`: the maps differ, each keeps its own. `leftMap`: the converted maps have one
     * value, but a map the run leaves still prints (or may, for a class) and would follow the event's value, so
     * each map keeps its own. `eventHasSizes`: the event has sizes
     * already (or a value that does not parse), which are left alone; a map with its own keeps them.
     */
    outcome: "default" | "moved" | "mixed" | "leftMap" | "eventHasSizes";
    /** `moved`: the value `events.overprint` gets. */
    set: EventOverprint | null;
  };
}

const canonical = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));

type Readable = { row: FlattenRow; read: RowLayout; paper: string; flat: boolean };
/**
 * A row a scope can reach: a readable one, one that cannot be read but whose template names its paper, or a
 * course's map the run leaves (without a template, or unreadable), on the paper of the stored template of a
 * class that runs the course.
 */
type Reachable = { row: FlattenRow; paper: string; why: CopyReason };

/** Whether a scope can name the row at all (`pageObjectInScope`): not a class's map, not a setter map of one course. */
function shareable(row: FlattenRow): boolean {
  if (row.classId) return false;
  if (row.kind === "course") return row.courseId !== null;
  if (row.kind === "all_controls") return true;
  return row.kind === "setter" && row.courseId === null;
}

const scopeRow = (row: FlattenRow) => ({ kind: row.kind, courseId: row.courseId, classId: row.classId });

/** A map's overprint sizes of its own as the event would store them, or null when it follows the event. */
function ownSizesOf(layout: CourseMapLayout): EventOverprint | null {
  const sizes = legacySizesOf(layout.appearance ?? defaultMapAppearance);
  return sizes ? normaliseEventOverprint(sizes) : null;
}

/**
 * What the flatten does to one event (11 §5 "The flatten job", "The lift", "Legacy constructs"). Pure: the rows
 * and shared objects in, what to write out.
 *
 * - Every legacy row with a template that parses becomes flat: its layout is the resolved one (`ownLayoutOfRow`).
 * - Its template's objects become shared page objects where that draws the same on every map, else they stay
 *   in the map's layout as copies. Legacy rows are grouped by paper and the template's object list; a group is
 *   lifted when it has two or more maps, or holds every course that has a map (so the next course gets the
 *   furniture). The scope is exactly the group: every course when the group holds every course with a map, else
 *   the group's courses; All controls when its map is in the group; the setter maps when all of the event's are.
 *   A member the scope cannot hold without reaching a map outside the group gets copies and the rest is still
 *   lifted.
 * - Lifted objects keep their ids and order, with `z` below every shared object the event has, so a map that
 *   draws shared objects already keeps its order.
 * - Overprint sizes: one value on every map becomes the event's; otherwise each map keeps its own. A template's
 *   purple is never kept.
 * - A flat row is never written. A row without a template or with JSON that does not parse is left and named.
 */
export function planEventFlatten(input: FlattenEventInput): FlattenPlan {
  const plans = new Map<string, FlattenRowPlan>();
  const readable: Readable[] = [];
  for (const row of input.rows) {
    const base = { id: row.id, seq: row.seq, name: row.name, kind: row.kind };
    const read = readRowLayoutOrWhy(row);
    if (read !== "noLayout" && "unreadable" in read) plans.set(row.id, { ...base, form: "unreadable", why: read.unreadable });
    else if (read === "noLayout") {
      const own = Array.isArray(row.objects) ? row.objects.length > 0 : row.objects !== null && row.objects !== undefined;
      const overrides = row.overrides && typeof row.overrides === "object" ? Object.keys(row.overrides).length > 0 : row.overrides !== null && row.overrides !== undefined;
      plans.set(row.id, { ...base, form: "noTemplate", ...(own || overrides ? { holdsData: true } : {}) });
    } else {
      const flat = isFlatRow(row);
      readable.push({ row, read, paper: paperKeyOf(read.layout), flat });
      plans.set(row.id, flat ? { ...base, form: "flat" } : { ...base, form: "flatten", templateObjects: read.under, ...(carriesShowNames(row) ? { showNames: true } : {}) });
    }
  }
  const legacy = readable.filter((r) => !r.flat);
  // A course's map the run leaves is still printed for a class that has a stored template of its own, through
  // that template (`findClassRows`, `rowForClass`): on its paper, with its sizes.
  const classPapers = input.classPapers ?? [];
  const classCourses = new Set(classPapers.map((c) => c.courseId));
  const printedByAClass = (row: FlattenRow, form: FlattenRowPlan["form"]) =>
    (form === "noTemplate" || form === "unreadable") && row.kind === "course" && !row.classId && row.courseId !== null && classCourses.has(row.courseId);
  // A row that does not parse stays as it is; its template's columns still say which paper it is on, and a
  // shared set must not reach it (once repaired it would draw its template's objects and the set).
  const reachable: Reachable[] = [
    ...readable.map((r) => ({ row: r.row, paper: r.paper, why: (r.flat ? "flatMap" : "otherTemplate") as CopyReason })),
    ...input.rows.flatMap((row) => (plans.get(row.id)!.form === "unreadable" && row.template ? [{ row, paper: paperKeyOf(row.template), why: "unreadableMap" as CopyReason }] : [])),
    ...input.rows.flatMap((row) => {
      const form = plans.get(row.id)!.form;
      if (!printedByAClass(row, form)) return [];
      const why: CopyReason = form === "noTemplate" ? "noTemplateMap" : "unreadableMap";
      return classPapers.filter((c) => c.courseId === row.courseId).map((c) => ({ row, paper: c.paper, why }));
    }),
  ];

  // The courses "every course" is: those a scope can name that have a map of their own, in any form.
  const nameable = new Set(input.courses);
  const withMap = new Set(input.rows.filter((r) => r.kind === "course" && !r.classId && r.courseId !== null && nameable.has(r.courseId)).map((r) => r.courseId!));
  const setterRows = input.rows.filter((r) => r.kind === "setter" && r.courseId === null && !r.classId);

  // Groups: paper, then the template's objects as they are stored.
  const groups = new Map<string, Readable[]>();
  for (const r of legacy) {
    if (r.read.under === 0) continue;
    const key = `${r.paper} ${canonical(r.read.layout.objects.slice(0, r.read.under))}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const floor = input.pageObjects.length > 0 ? Math.min(...input.pageObjects.map((o) => o.z)) : null;
  const shared: FlattenSharedSet[] = [];
  const copy = (r: Readable, reason: CopyReason) => {
    const plan = plans.get(r.row.id)!;
    if (plan.copy === undefined) plan.copy = reason;
  };

  for (const members of groups.values()) {
    const paper = members[0]!.paper;
    let inside = members.filter((r) => {
      if (shareable(r.row)) return true;
      copy(r, r.row.classId ? "class" : r.row.kind === "setter" ? "setterOfCourse" : "notShareable");
      return false;
    });
    const drop = (gone: (r: Readable) => boolean, reason: CopyReason) => {
      inside = inside.filter((r) => {
        if (!gone(r)) return true;
        copy(r, reason);
        return false;
      });
    };
    let list = false;
    let scope: PageObjectScope<string> = { courses: [] };
    // Shrink until the scope draws on the group's maps and no other: each pass drops members or narrows the scope.
    for (;;) {
      const ids = new Set(inside.map((r) => r.row.id));
      if (setterRows.some((s) => !ids.has(s.id))) drop((r) => r.row.kind === "setter", "setterMapsDiffer");
      const courses = new Set(inside.filter((r) => r.row.kind === "course").map((r) => r.row.courseId!));
      const every = !list && withMap.size > 0 && [...withMap].every((id) => courses.has(id));
      if (!every) drop((r) => r.row.kind === "course" && !nameable.has(r.row.courseId!), "courseNotNamed");
      scope = {
        courses: every ? "all" : [...new Set(inside.filter((r) => r.row.kind === "course").map((r) => r.row.courseId!))],
        ...(inside.some((r) => r.row.kind === "all_controls") ? { allControls: true as const } : {}),
        ...(inside.some((r) => r.row.kind === "setter") ? { setter: true as const } : {}),
      };
      const kept = new Set(inside.map((r) => r.row.id));
      const reached = reachable.filter((r) => !kept.has(r.row.id) && r.paper === paper && pageObjectInScope(scope, scopeRow(r.row)));
      if (reached.length === 0) break;
      for (const out of reached) {
        if (out.row.kind === "course") {
          if (scope.courses === "all") list = true;
          else drop((r) => r.row.kind === "course" && r.row.courseId === out.row.courseId, out.why);
        } else drop((r) => r.row.kind === out.row.kind, out.why);
      }
    }
    if (inside.length === 0) continue;
    if (inside.length < 2 && scope.courses !== "all") {
      drop(() => true, "single");
      continue;
    }
    const objects = inside[0]!.read.layout.objects.slice(0, inside[0]!.read.under);
    const base = floor === null ? 0 : floor - objects.length;
    if (base < -Z_LIMIT) {
      drop(() => true, "zRange");
      continue;
    }
    for (const r of inside) plans.get(r.row.id)!.set = shared.length;
    shared.push({ paper, scope, objects: objects.map((object, i) => ({ object, z: base + i })), rows: inside.map((r) => r.row.seq).sort((a, b) => a - b) });
  }

  // The layouts, and the proof that every map draws what it drew. A set that fails it is given up for copies.
  const layouts = () => {
    for (const r of legacy) {
      const plan = plans.get(r.row.id)!;
      plan.layout = plan.set !== undefined ? liftedLayout(r.read) : r.read.layout;
    }
  };
  layouts();
  for (;;) {
    const wrong = flattenDraws(input, { rows: [...plans.values()], shared }).filter((d) => !sameList(d.before, d.after) && !(d.reordered && sameList(d.after, d.expected)));
    if (wrong.length === 0) break;
    const sets = new Set(wrong.flatMap((d) => d.sets));
    if (sets.size === 0) throw new Error(`layout-flatten: map ${wrong[0]!.seq} would not draw what it draws now`);
    for (const r of legacy) {
      const plan = plans.get(r.row.id)!;
      if (plan.set !== undefined && sets.has(plan.set)) {
        delete plan.set;
        plan.copy = "check";
      }
    }
    for (const i of sets) shared[i] = { ...shared[i]!, objects: [], rows: [] };
    layouts();
  }
  const made = shared.filter((s) => s.rows.length > 0);
  for (const plan of plans.values()) if (plan.set !== undefined) plan.set = made.indexOf(shared[plan.set]!);
  // A copied row that draws shared objects already: its template's objects end up above them.
  for (const r of legacy) {
    const plan = plans.get(r.row.id)!;
    if (plan.set !== undefined || r.read.under === 0) continue;
    const drawn = input.pageObjects.filter((o) => o.paper === r.paper && pageObjectInScope(o.scope, scopeRow(r.row))).length;
    if (drawn > 0) plan.reordered = drawn;
  }

  // Overprint sizes (11 §5 "Legacy constructs"; docs/course-layout.md §10).
  // A map the run leaves can still print, and one that follows the event would change with the event's value.
  // - A row that resolves today but whose layout no row may store prints through its template: its sizes
  //   count as any map's.
  // - A left map of a course that a class with a stored template runs may print for that class through the
  //   class's template, at sizes that are not read here: the value is then not moved.
  // - An unreadable map of a course that a class with a stored scale runs prints for that class through its
  //   own template when it reads with the scale replaced (`rowForClass`): its sizes count then.
  const sizes = readable.map((r) => ownSizesOf(r.read.layout));
  const scaleCourses = new Set(input.classScales ?? []);
  const left: (EventOverprint | null)[] = [];
  let mayPrintForAClass = false;
  for (const row of input.rows) {
    const form = plans.get(row.id)!.form;
    if (printedByAClass(row, form)) mayPrintForAClass = true;
    if (form !== "unreadable" || isFlatRow(row)) continue;
    try {
      left.push(ownSizesOf(ownLayoutOfRow(row)));
    } catch {
      // It does not resolve as it is stored, so it does not print as a map of its own.
    }
    if (row.kind !== "course" || row.classId || row.courseId === null || !scaleCourses.has(row.courseId)) continue;
    try {
      // The sizes do not depend on which scale the class has; any that a map may have stands in for it.
      left.push(ownSizesOf(ownLayoutOfRow({ ...row, overrides: { ...((row.overrides ?? {}) as Record<string, unknown>), printScale: 10_000 } })));
    } catch {
      // Not for its scale alone: the class cannot print it either.
    }
  }
  const current = input.overprint === null ? null : normaliseEventOverprint(input.overprint);
  const first = sizes[0] ?? null;
  const same = (s: EventOverprint | null) => s !== null && canonical(s) === canonical(first);
  const one = legacy.length > 0 && first !== null && sizes.every(same) && eventOverprintSchema.safeParse(first).success;
  const outcome: FlattenPlan["overprint"]["outcome"] =
    current === null || Object.keys(current).length > 0
      ? "eventHasSizes"
      : one
        ? mayPrintForAClass || !left.every(same)
          ? "leftMap"
          : "moved"
        : [...sizes, ...left].every((s) => s === null)
          ? "default"
          : "mixed";
  for (const r of legacy) {
    const plan = plans.get(r.row.id)!;
    const { appearance, ...rest } = plan.layout!;
    if (!appearance) continue;
    if (appearance.purple.toLowerCase() !== defaultMapAppearance.purple.toLowerCase()) plan.purpleDropped = true;
    const keep = outcome !== "moved" && ownSizesOf(plan.layout!) !== null;
    plan.layout = keep ? { ...rest, appearance: { ...appearance, purple: defaultMapAppearance.purple } } : rest;
    if (keep) plan.ownSizes = true;
  }

  return { rows: input.rows.map((row) => plans.get(row.id)!), shared: made, overprint: { outcome, set: outcome === "moved" ? first : null } };
}

const Z_LIMIT = 1_000_000;
const sameList = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => canonical(x) === canonical(b[i]));

/** What one map draws of page objects, before and after a plan is carried out. */
export interface FlattenDraw {
  seq: number;
  /** The page objects in draw order as the row reads today. */
  before: CourseMapObject[];
  /** The same after the run. */
  after: CourseMapObject[];
  /** For a copied row that draws shared objects: the order it is expected to have after (shared, template's, own). */
  expected: CourseMapObject[];
  reordered: boolean;
  /** The planned sets that draw on it. */
  sets: number[];
}

/**
 * The page objects every readable map draws before and after a plan (the draw rule of docs/course-print.md §5
 * "Shared page objects": a legacy row its template's, the shared ones, its own; a flat row the shared ones, its
 * own). What the plan is checked with, and what a test asserts.
 */
export function flattenDraws(input: FlattenEventInput, plan: Pick<FlattenPlan, "rows" | "shared">): FlattenDraw[] {
  const byId = new Map(plan.rows.map((p) => [p.id, p]));
  const added = plan.shared.flatMap((s, set) => s.objects.map((o, i) => ({ set, paper: s.paper, scope: s.scope, z: o.z, object: o.object, order: i })));
  const out: FlattenDraw[] = [];
  for (const row of input.rows) {
    const p = byId.get(row.id);
    const read = readRowLayout(row);
    if (!p || typeof read === "string") continue;
    const paper = paperKeyOf(read.layout);
    const existing = input.pageObjects.filter((o) => o.paper === paper && pageObjectInScope(o.scope, scopeRow(row))).sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const mine = added.filter((o) => o.paper === paper && pageObjectInScope(o.scope, scopeRow(row))).sort((a, b) => a.z - b.z || a.set - b.set || a.order - b.order);
    const template = read.layout.objects.slice(0, read.under);
    const own = read.layout.objects.slice(read.under);
    const before = [...template, ...existing.map((o) => o.object), ...own];
    // By `z`; a new object before an existing one at the same `z` (the run places new ones under every existing one).
    const sharedAfter = [...mine.map((o) => ({ z: o.z, object: o.object })), ...existing.map((o) => ({ z: o.z, object: o.object }))].sort((a, b) => a.z - b.z).map((o) => o.object);
    const after = [...sharedAfter, ...(p.form === "flatten" ? p.layout!.objects : read.layout.objects)];
    out.push({ seq: row.seq, before, after, expected: [...existing.map((o) => o.object), ...template, ...own], reordered: p.form === "flatten" && p.set === undefined && read.under > 0 && existing.length > 0, sets: [...new Set(mine.map((o) => o.set))] });
  }
  return out;
}

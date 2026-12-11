/**
 * A club template onto the maps of all courses, or of the ticked ones (docs/course-layout.md §9 "In Layout mode"
 * *Use on all courses*, "On the Courses page"; slice K rows K9b, K15a, K15b), pure: what the load will write, said
 * before it is sent, how the Courses page lists the templates, and the steps of its block.
 *
 * Nothing here decides what a load does: the rules are `layout.loadTemplate`'s with `courses: "all"` or a list.
 */

import { paperKeyOf, sharedAfterReplace, type ClubTemplateItem, type SharedPageObject } from "@oxygen/shared";

/** A map of `courseMap.list` as the summary reads it. */
export interface LoadMapRow {
  seq: number;
  name: string;
  kind: string;
  /** The course's public id (seq). */
  courseId: number | null;
  class: { seq: number } | null;
  sortOrder: number;
  sectionIndex: number;
  /** Null for a map with nothing to print on. */
  resolved: { document: { paper: string; orientation: string; paperWidthMm?: number | null; paperHeightMm?: number | null; objects: readonly unknown[] } } | null;
}

/** A template's pictures the event may draw are the event's and the club's (`graphics.list`); null while that is not read. */
export const usableObjects = (item: ClubTemplateItem, graphics: ReadonlySet<number> | null) =>
  graphics === null ? item.template.objects : item.template.objects.filter((o) => o.kind !== "image" || graphics.has(o.graphicId));

/** A course's own map of a course that still exists: what a load onto all courses may write. `courses`: null while not read. */
const isCourseMap = (m: LoadMapRow, courses: ReadonlySet<number> | null) =>
  m.kind === "course" && !m.class && m.courseId !== null && (courses === null || courses.has(m.courseId));

export interface CoursesSummary {
  /** What the load is sent onto: every course, or the ticked ones by public id, ascending (K15b). */
  target: "all" | number[];
  /** The course maps the load writes: every one on the template's paper that has a layout, in the server's order (by seq). `objects`: its own. */
  writes: { seq: number; name: string; objects: number }[];
  /** The course maps it leaves out: on another paper (`paper`), or with nothing to load into (`paper: null`). */
  left: { seq: number; name: string; paper: string | null }[];
  /** Ticked courses without a map: in the new set's scope all the same, and given no map. Empty for all courses. */
  noMap: { id: number; name: string }[];
  /** How many shared objects the load makes: the template's, less the pictures the event cannot draw. */
  makes: number;
  skippedImages: number;
  /** Replace: the objects of their own the written maps lose. */
  ownObjects: number;
  /**
   * Replace: the shared objects on the template's paper that are left without a course (onto all courses: every
   * one that names a course, the user's pick of 2026-12-09): `deleted` are gone, `kept` stay for All controls or
   * the setter maps, which still draw them.
   */
  sharedLeaving: { deleted: number; kept: number };
  /**
   * Replace onto ticked courses: the shared objects that lose the ticked courses and stay on others (`rows`); of
   * them `fromAll` were for all courses and are for a list after, so a course added later does not draw them.
   */
  sharedNarrowed: { rows: number; fromAll: number };
  /** There is something to replace: Add or Replace is a question (Q5 as K9a read it). */
  replaces: boolean;
  /** The template carries a frame, a margin or a block spot: each written map's changes with it. */
  movesFrame: boolean;
}

/**
 * What *Use on all courses* will do, by the server's own rules (`layout.loadTemplate` with `courses: "all"`):
 * every map of a course that is not removed, not a class's, on the template's paper and with a layout is written;
 * the template's objects become one shared set; under Replace each written map's own objects go and the shared
 * objects on that paper that name any course leave the courses. The shown map is read from the page (`shown`),
 * the others from `maps` (`courseMap.list`); with no shown map (the Courses page, K15a) every map is read from the list. `courses`: the ids of the event's courses (`course.list`, which has
 * no removed one), null while not read. `shared`: the event's shared objects as this client last wrote them.
 *
 * With `target` a list (the Courses page's *Selected courses*, K15b) it is the load with `courses: [ids]`: the maps
 * of those courses alone are written or named, and under Replace each shared object on the paper leaves the ticked
 * courses by the server's own rule (`sharedAfterReplace`). `roots`: the event's live root courses in seq order,
 * what an all-courses object is narrowed to and what a ticked course without a map is named from.
 */
export function coursesSummaryOf(input: {
  item: ClubTemplateItem;
  shown: { seq: number; paper: string; objects: number } | null;
  maps: readonly LoadMapRow[];
  courses: ReadonlySet<number> | null;
  shared: readonly SharedPageObject[];
  graphics: ReadonlySet<number> | null;
  target?: "all" | readonly number[];
  roots?: readonly { id: number; name: string }[];
}): CoursesSummary {
  const { item, shown, courses } = input;
  const roots = input.roots ?? [];
  const target: "all" | number[] = input.target === undefined || input.target === "all" ? "all" : [...input.target].sort((a, b) => a - b);
  const ticked = target === "all" ? null : new Set(target);
  const ofTarget = input.maps.filter((m) => isCourseMap(m, courses) && (ticked === null || ticked.has(m.courseId!)));
  const ofCourses = [...ofTarget].sort((a, b) => a.seq - b.seq);
  const writes: CoursesSummary["writes"] = [];
  const left: CoursesSummary["left"] = [];
  for (const m of ofCourses) {
    const here = shown !== null && m.seq === shown.seq;
    if (!here && !m.resolved) { left.push({ seq: m.seq, name: m.name, paper: null }); continue; }
    const paper = here ? shown.paper : paperKeyOf(m.resolved!.document);
    if (paper !== item.paper) left.push({ seq: m.seq, name: m.name, paper });
    else writes.push({ seq: m.seq, name: m.name, objects: here ? shown.objects : m.resolved!.document.objects.length });
  }
  const usable = usableObjects(item, input.graphics).length;
  // The server's rule under Replace, row by row: onto all courses a row whose scope names any course (not only a
  // written map's) leaves them; onto ticked courses it leaves those. Nothing is touched when no map is written.
  const live = roots.map((r) => r.id);
  const sharedLeaving = { deleted: 0, kept: 0 };
  const sharedNarrowed = { rows: 0, fromAll: 0 };
  for (const o of writes.length > 0 ? input.shared : []) {
    if (o.paper !== item.paper) continue;
    const after = sharedAfterReplace(o.scope, target, live);
    if (after.is === "deleted") sharedLeaving.deleted += 1;
    else if (after.is === "offCourses") sharedLeaving.kept += 1;
    else if (after.is === "narrowed") {
      sharedNarrowed.rows += 1;
      if (o.scope.courses === "all") sharedNarrowed.fromAll += 1;
    }
  }
  const mapped = new Set(ofTarget.map((m) => m.courseId));
  const ownObjects = writes.reduce((n, w) => n + w.objects, 0);
  const t = item.template;
  return {
    target,
    writes,
    left,
    noMap: ticked === null ? [] : roots.filter((r) => ticked.has(r.id) && !mapped.has(r.id)),
    makes: usable,
    skippedImages: item.template.objects.length - usable,
    ownObjects,
    sharedLeaving,
    sharedNarrowed,
    replaces: ownObjects > 0 || sharedLeaving.deleted + sharedLeaving.kept + sharedNarrowed.rows > 0,
    movesFrame: t.mapFrame !== undefined || t.printMarginMm !== undefined || t.description !== undefined,
  };
}

/**
 * The papers (`paperKeyOf`) the courses' maps are on: of every map a load onto all courses could write, that is a
 * course's own map with a layout. `courses`: the ids of the event's courses, null while not read.
 */
export function coursePapersOf(maps: readonly LoadMapRow[], courses: ReadonlySet<number> | null): Set<string> {
  return new Set(maps.filter((m) => isCourseMap(m, courses) && m.resolved).map((m) => paperKeyOf(m.resolved!.document)));
}

/** The club's templates and the built-ins ("Oxygen"), each in the list's order. */
export interface LoadGroup {
  club: ClubTemplateItem[];
  builtin: ClubTemplateItem[];
}

export interface LoadGroups {
  /** The templates of a paper at least one course's map is on: a load of one writes a map. */
  here: LoadGroup;
  /** Every other template: a load of one would write no map, so they wait behind one disclosure. */
  other: LoadGroup;
  otherCount: number;
}

/** `clubTemplate.list` as the Courses page shows it, given the papers the courses' maps are on (`coursePapersOf`). */
export function loadGroupsOf(items: readonly ClubTemplateItem[], papers: ReadonlySet<string>): LoadGroups {
  const group = (of: readonly ClubTemplateItem[]): LoadGroup => ({
    club: of.filter((i) => i.ref.source !== "builtin"),
    builtin: of.filter((i) => i.ref.source === "builtin"),
  });
  const other = items.filter((i) => !papers.has(i.paper));
  return { here: group(items.filter((i) => papers.has(i.paper))), other: group(other), otherCount: other.length };
}

/** The button of the block a click arms: the one button when there is nothing to replace, else Add or Replace. */
export type LoadButton = "use" | "add" | "replace";

/**
 * Where the Courses page's block stands: the picked card (`refKey`), the armed button, the names disclosure, and
 * what the summary said when the button was armed (`summaryKey`; empty while none is).
 */
export interface LoadStep {
  picked: string | null;
  armed: LoadButton | null;
  names: boolean;
  says: string;
}

/**
 * What a summary says, as one value: a confirm counts only for the summary its button was armed on. A list read
 * again in between (another setter's map, a window that got the focus back) can change what the load would do,
 * and a click aimed at the old words must not send the new load.
 */
export function summaryKey(c: CoursesSummary | null): string {
  if (!c) return "";
  return JSON.stringify([
    c.writes.map((w) => [w.seq, w.objects]), c.left.map((l) => [l.seq, l.paper]), c.makes, c.skippedImages, c.ownObjects, c.sharedLeaving.deleted, c.sharedLeaving.kept, c.replaces, c.movesFrame,
    // What the load is sent onto (K15b): all courses and every course ticked write the same maps and are two loads.
    c.target, c.noMap.map((n) => n.id), c.sharedNarrowed.rows, c.sharedNarrowed.fromAll,
  ]);
}

export const CLOSED_LOAD: LoadStep = { picked: null, armed: null, names: false, says: "" };

export type LoadEvent =
  /** A click on a card: picks it, or unpicks the picked one. */
  | { kind: "pick"; ref: string }
  /**
   * A click on a load button; `again`: the second (or later) click of a multi-click, which never arms or confirms;
   * `says`: what the summary says now (`summaryKey`).
   */
  | { kind: "use"; button: LoadButton; again: boolean; says: string }
  | { kind: "names" }
  | { kind: "escape" }
  /** A refusal: the confirm starts over, the card stays. */
  | { kind: "again" }
  /** The target was changed, or the ticked courses were (K15b): the confirm is taken back at once, the card stays. */
  | { kind: "target" };

/**
 * One step of the block. `send`: the load goes now, in that mode (the step stays armed until the reply; the caller
 * holds the buttons). `close`: Escape with nothing left to take back closes the block.
 */
export function loadStepOf(step: LoadStep, e: LoadEvent): { step: LoadStep; send?: "add" | "replace"; close?: true } {
  switch (e.kind) {
    case "pick":
      return { step: step.picked === e.ref ? CLOSED_LOAD : { picked: e.ref, armed: null, names: false, says: "" } };
    case "use":
      if (step.picked === null || e.again) return { step };
      if (step.armed === e.button) {
        // The lists were read again since the button was armed and the load would no longer do what it said then:
        // the click takes the confirm back, and the next two are for the words now shown.
        if (step.says !== e.says) return { step: { ...step, armed: null, says: "" } };
        return { step, send: e.button === "replace" ? "replace" : "add" };
      }
      return { step: { ...step, armed: e.button, says: e.says } };
    case "names":
      return { step: { ...step, names: !step.names } };
    case "again":
    case "target":
      return { step: step.armed === null ? step : { ...step, armed: null, says: "" } };
    case "escape":
      if (step.armed !== null) return { step: { ...step, armed: null, says: "" } };
      if (step.picked !== null) return { step: CLOSED_LOAD };
      return { step, close: true };
  }
}

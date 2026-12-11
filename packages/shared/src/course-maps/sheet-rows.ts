/**
 * Course-map rows → sheets (docs/course-print.md §4.6, §5; course-layout.md
 * §6–§8): a `course_maps` row with its template and course, as one class,
 * one variant or the all-variations page prints it, turned into the
 * `resolveSheet` input — the course's start and finish by the one sequence
 * rule, its controls, crossings, course objects in scope, the shared
 * window of a root's pages, a setter sheet's group. What `maps.pdf` and the
 * editor's `courseMap.resolveSheet` read; pure and isomorphic
 * (docs/course-print.md §1, G13), so the browser builds the same sheets.
 */

import { z } from "zod";
import * as course from "../course/index.js";
import { type StoredCourseObject, objectsInScope } from "../course/objects.js";
import { rowKind } from "../course/sequence.js";
import {
  type LayoutControlSource,
  type LayoutTemplateSource,
  centerOfControls,
  layoutControlsFromCourseControls,
  layoutCourseEnds,
  layoutCrossings,
  layoutTemplateSource,
  resolveMapLayout,
  storedLayoutOf,
} from "./resolve-layout.js";
import { type ResolveSheetInput, type SheetInput, allVariationNumbers, resolveSheet } from "./resolve-sheet.js";
import {
  type CourseMapLayout,
  type CourseMapObject,
  type CourseMapOverrides,
  type EventOverprint,
  type PageObjectScope,
  courseMapLayoutSchema,
  courseMapObjectSchema,
  courseMapOverridesSchema,
  paperKeyOf,
  type LabelOffsets,
  allControlsSheetPropsSchema,
  setterSheetPropsSchema,
} from "./schema.js";

const mapObjectsSchema = z.array(courseMapObjectSchema);

/** The fields of a `course_maps` row (with template and course) a sheet reads — what `maps.pdf` loads today. */
export interface PrintMapRow {
  name: string;
  kind: string;
  /** `course_maps.section_index`: the part of a course split by map exchanges (course-layer.md §11); absent = 0. */
  sectionIndex?: number;
  /** `course_maps.props`: a setter sheet's group (`setterSheetPropsSchema`, docs/course-layout.md §8); absent = `{}`. */
  props?: unknown;
  overrides: unknown;
  objects: unknown;
  /**
   * `course_maps.layout` (K4a): the map's own layout. Present = a flat row, read from it alone; NULL or absent = a
   * legacy row, read as template + `overrides` + `objects` (`layoutSourceOfRow`).
   */
  layout?: unknown;
  windowCenter: unknown;
  /**
   * `course_maps.course_id` and `class_id` (uuids), as the row has them: what the scope of a shared page object
   * is read against (`pageObjectInScope`, K5a). Absent (a hand-built row, a template's preview) = the row draws
   * no shared object.
   */
  courseId?: string | null;
  classId?: string | null;
  /** F8: the variant this page prints (`rowForVariant`; `{variant}`, course-print.md §4.6). */
  variantKey?: string;
  /** F8: a variant page's root structure (`rowForVariant`): the shared window centres on every alternative. */
  rootStructure?: unknown;
  /** F8: the all-variations page of a root (`allVariationsRow`): its variants' keys. */
  allVariations?: { keys: string[] };
  template: LayoutTemplateSource | null;
  course: {
    id?: string | number | bigint;
    name: string;
    lengthM: number;
    climbM: number;
    orderMode: "ordered" | "free_order";
    /** `courses.structure` JSONB: the sequence's ends and the authored leg gaps (NULL = the columns below). */
    structure?: unknown;
    startName: string;
    finishControlId: string | null;
    firstAsStart: boolean;
    lastAsFinish: boolean;
    descriptionInstructions: unknown;
    classes: Array<{ name: string }>;
    courseControls: Array<{ control: LayoutControlSource; labelDx?: number | null; labelDy?: number | null }>;
  } | null;
}

/** A flat row has a layout of its own (`course_maps.layout` is not NULL, K4a); a legacy row has none. */
export function isFlatRow(row: { layout?: unknown }): boolean {
  return row.layout !== null && row.layout !== undefined;
}

/** The ids that say whether a row is frozen: every reader of `course_maps` has them. */
export interface FrozenRowIds {
  kind: string;
  courseId: string | number | null;
  classId: string | number | null;
}

/**
 * Which frozen kind a row is, or null (docs/course-layout.md §6 "Old class rows", §8 "Old setter maps of one
 * course"):
 *
 * - `"class"`: an old class row (`class_id` set; slice K, K14). Class layouts are retired.
 * - `"setter"`: an old setter map of one course (kind `setter` with a `course_id`; K11). Setter maps are the
 *   event's only.
 *
 * Nothing makes either any more. The ones that exist are listed, printed as they are and may be deleted; no
 * write changes one. A class row is named first when a row is both.
 */
export function frozenKindOf(row: FrozenRowIds): "class" | "setter" | null {
  if (row.classId !== null && row.classId !== undefined) return "class";
  if (row.kind === "setter" && row.courseId !== null && row.courseId !== undefined) return "setter";
  return null;
}

/** A frozen row (`frozenKindOf`): an old class row or an old setter map of one course. */
export function isFrozenMapRow(row: FrozenRowIds): boolean {
  return frozenKindOf(row) !== null;
}

/**
 * The read rule (docs/course-print.md §5; slice K, K4a): what one resolver
 * (`resolveMapLayout`) reads of a row. A flat row gives its own layout as
 * the whole template, with no overrides and the layout's objects; its
 * `template`, `overrides` and `objects` are not read, and it needs no
 * template. Show names of a flat setter map is `props.controlNames`. A
 * legacy row gives its template, overrides and objects as before, and
 * throws without a template. Stored JSON that does not parse throws.
 */
export function layoutSourceOfRow(row: Pick<PrintMapRow, "name" | "kind" | "props" | "overrides" | "objects" | "layout" | "template">): {
  template: LayoutTemplateSource;
  overrides: CourseMapOverrides;
  objects: CourseMapObject[];
} {
  if (isFlatRow(row)) {
    const layout = courseMapLayoutSchema.parse(row.layout);
    const props = row.kind === "setter" ? setterSheetPropsSchema.safeParse(row.props) : null;
    return {
      template: layoutTemplateSource(layout),
      overrides: props?.success && props.data.controlNames === true ? { controlNames: true } : {},
      objects: layout.objects,
    };
  }
  if (!row.template) throw new Error(`Map "${row.name}" has no template`);
  return { template: row.template, overrides: courseMapOverridesSchema.parse(row.overrides), objects: mapObjectsSchema.parse(row.objects) };
}

/**
 * A row's layout as a map's own (slice K, K8b; docs/course-layout.md §9 "Loading a template"): a flat row's
 * stored layout; a legacy row's resolved document (its template with the row's overrides, the template's
 * objects and then the row's own) as `storedLayoutOf` keeps it. Stored on the row it makes the row flat, and the
 * row prints the sheet it printed before, except that a template's objects are then the map's own and so are
 * drawn above the shared page objects, not below them. A legacy row without a template throws. A setter map's
 * Show names is not in a layout: the caller carries `overrides.controlNames` to `props` (as `saveLayout` does).
 */
export function ownLayoutOfRow(row: Pick<PrintMapRow, "name" | "kind" | "props" | "overrides" | "objects" | "layout" | "template">): CourseMapLayout {
  if (isFlatRow(row)) return courseMapLayoutSchema.parse(row.layout);
  return storedLayoutOf(resolveMapLayout({ kind: row.kind, ...layoutSourceOfRow(row) }).document);
}

/** A `page_objects` row as the sheets read it (K5a; docs/course-maps.md "Shared page objects"): the scope's courses are uuids. */
export interface StoredPageObject {
  id: string;
  seq: number;
  object: CourseMapObject;
  scope: PageObjectScope<string>;
  /** `paperKeyOf` of the paper it is on: the one it was placed on, until `pageObject.moveToPaper` moves it (K7c). */
  paper: string;
  z: number;
  version: bigint;
}

/**
 * Whether a shared page object's scope names this map (docs/course-layout.md §3; research 11 §4). A course map
 * (`kind = 'course'` with its course) by `courses`, the all-controls map by `allControls`, a setter map of the
 * event by `setter`. Never a class's map (`class_id`), a setter map of one course (`course_id`), or a row whose
 * ids are not given: those keep what they have.
 */
export function pageObjectInScope<Id extends string | number = string>(
  scope: PageObjectScope<Id>,
  // The ids as the caller names courses and classes: uuids in the print path, public ids in the editor (K6a).
  row: { kind: string; courseId?: Id | null; classId?: string | number | null },
): boolean {
  if (row.classId) return false;
  if (row.kind === "course") return row.courseId !== undefined && row.courseId !== null && (scope.courses === "all" || scope.courses.includes(row.courseId));
  if (row.kind === "all_controls") return scope.allControls === true;
  if (row.kind === "setter") return scope.setter === true && row.courseId === null;
  return false;
}

/** A map as the left-behind rule reads it: what a scope names it by, and the paper it prints on (`paperKeyOf`); null for a map that cannot be read. */
export interface MapOnPaper<Id extends string | number = string> {
  kind: string;
  courseId?: Id | null;
  classId?: string | number | null;
  paper: string | null;
}

/**
 * The shared page objects left behind for `map` (slice K, K7c; research 11 §7 Q12; docs/course-layout.md §3
 * "Shared page objects"): their scope names the map, they lie on another paper than the map prints on, and
 * **no map of the event draws them**, that is, none of `maps` is in their scope on their paper. Such an object
 * prints nowhere, so it can be moved to the map's paper without taking it off any page. One that another map
 * still draws on the old paper is not left behind: moving it would take it off that map. `maps` are the event's
 * maps (`map` may be among them, as it prints now); a class's map, a setter map of one course and a map without
 * a paper never hold an object (`pageObjectInScope`). Kept in the order given.
 */
export function leftOnAnotherPaper<Id extends string | number, O extends { scope: PageObjectScope<Id>; paper: string }>(
  objects: readonly O[],
  map: MapOnPaper<Id>,
  maps: readonly MapOnPaper<Id>[],
): O[] {
  if (map.paper === null) return [];
  return objects.filter(
    (o) => o.paper !== map.paper && pageObjectInScope(o.scope, map) && !maps.some((m) => m.paper === o.paper && pageObjectInScope(o.scope, m)),
  );
}

/** The shared page objects a map with this paper draws: in scope, on the same paper, by `z` then `id`. */
function sharedObjectsFor(row: Pick<PrintMapRow, "kind" | "courseId" | "classId">, paper: string, pageObjects: readonly StoredPageObject[] | undefined): StoredPageObject[] {
  if (!pageObjects?.length) return [];
  return pageObjects
    .filter((o) => o.paper === paper && pageObjectInScope(o.scope, row))
    .sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The shared page objects a map draws (docs/course-print.md §5 "Shared page objects"), in draw order. The
 * paper compared is the one the row prints on by the read rule: a flat row's own, a legacy row's template's
 * (after `rowForClass`, the class's stored template where one is still honoured: a legacy course row, K14).
 */
export function sharedObjectsOfMapRow(
  row: Pick<PrintMapRow, "name" | "kind" | "props" | "overrides" | "objects" | "layout" | "template" | "courseId" | "classId">,
  ctx: Pick<MapRowContext, "pageObjects">,
): StoredPageObject[] {
  if (!ctx.pageObjects?.length) return [];
  return sharedObjectsFor(row, paperKeyOf(layoutSourceOfRow(row).template), ctx.pageObjects);
}

/**
 * A class's stored print override (docs/course-layout.md §6; 08 §4.4). Retired in K14: nothing sets one any more.
 * A stored one is still honoured where `rowForClass` says, until the row it would apply to is flat.
 */
export interface ClassPrint {
  name: string;
  printScale: number | null;
  /** The class's `sheet_template_id` row. */
  sheetTemplate: LayoutTemplateSource | null;
}

/**
 * A sheet as one class prints it (docs/course-layout.md §6): the
 * description header names that class only. Class overrides are retired
 * (K14); what is stored is read like this. An old class row
 * (`course_maps.class_id`, `classSheet`) is printed as it is. A legacy
 * course row printed for a class with a stored override still takes it
 * here — the template `sheet_template_id ?? the sheet's`, the scale
 * `print_scale ??` the template's. A flat row (K4a) ignores the override
 * and keeps its own layout: only the header is narrowed. Both pipelines
 * print the result.
 */
export function rowForClass<R extends PrintMapRow>(row: R, cls: ClassPrint, classSheet: boolean): R {
  const course = row.course ? { ...row.course, classes: [{ name: cls.name }] } : null;
  if (classSheet || isFlatRow(row)) return { ...row, course };
  const overrides = { ...((row.overrides ?? {}) as Record<string, unknown>) };
  if (cls.printScale !== null) overrides.printScale = cls.printScale;
  else if (cls.sheetTemplate) delete overrides.printScale;
  return { ...row, course, template: cls.sheetTemplate ?? row.template, overrides };
}

/** The fields of a materialised variant (a child `courses` row, course-layer.md §12) a variant page reads. */
export type VariantCourse = Pick<
  NonNullable<PrintMapRow["course"]>,
  "name" | "lengthM" | "climbM" | "orderMode" | "structure" | "startName" | "finishControlId" | "firstAsStart" | "lastAsFinish" | "descriptionInstructions" | "courseControls"
> & { variantKey: string | null };

/**
 * A root's sheet as one variant prints it (course-print.md §4.6, F8; 08
 * §4.6 "the sheet shared by variants"): the row's layout, template and
 * window, the course drawn and described from the materialised child —
 * its name `<root> <key>` (page label, outline, block header, `{course}`),
 * its linear structure, controls, label offsets, length — and `{variant}`
 * the key. The course's id and classes stay the root's: course objects
 * are scoped to the root, and a class prints its root (`rowForClass` first).
 */
export function rowForVariant<R extends PrintMapRow>(row: R, child: VariantCourse): R {
  if (!row.course) return row;
  // Field by field: a child row carries its own id and (no) classes, which stay the root's.
  const fields: Omit<VariantCourse, "variantKey"> = {
    name: child.name,
    lengthM: child.lengthM,
    climbM: child.climbM,
    orderMode: child.orderMode,
    structure: child.structure,
    startName: child.startName,
    finishControlId: child.finishControlId,
    firstAsStart: child.firstAsStart,
    lastAsFinish: child.lastAsFinish,
    descriptionInstructions: child.descriptionInstructions,
    courseControls: child.courseControls,
  };
  return { ...row, variantKey: child.variantKey ?? "", rootStructure: row.course.structure, course: { ...row.course, ...fields } };
}

/** The keys as the all-variations page names them: `AB/BA`, a long list cut after five (`AA/AB/AC/BA/BB/…`). */
export function allVariationsSuffix(keys: readonly string[]): string {
  return keys.length <= 5 ? keys.join("/") : `${keys.slice(0, 5).join("/")}/…`;
}

/**
 * A root's sheet as the all-variations page (course-print.md §4.6, F8;
 * answer 4): every alternative drawn in the one purple for officials, the
 * name `<root> <keys>`, `{variant}` the keys.
 */
export function allVariationsRow<R extends PrintMapRow>(row: R, keys: readonly string[]): R {
  if (!row.course) return row;
  return { ...row, allVariations: { keys: [...keys] }, course: { ...row.course, name: `${row.course.name} ${allVariationsSuffix(keys)}` } };
}

/**
 * The all-variations page's controls: every control any alternative
 * visits, once, in first-seen order — the root's own rows (label offsets)
 * where it has them, else the event's control — without the course's
 * start and finish. When the variants number alike (F15; the page's
 * `viewOptions.labels`, `allVariationNumbers`) each row carries its number
 * and the rows are listed by it — two rows may share one, first-seen order
 * within a number; unnumbered rows (unplaced) come last.
 */
function allVariationControls(
  c: NonNullable<PrintMapRow["course"]>,
  allControls: MapRowContext["allControls"],
  ends: { start: LayoutControlSource | null; finish: LayoutControlSource | null } | null,
): LayoutControlSource[] {
  const parsed = c.structure ? course.courseStructureSchema.safeParse(c.structure) : null;
  const own = layoutControlsFromCourseControls(c.courseControls);
  if (!parsed?.success) return own;
  const byOwn = new Map(own.map((row) => [row.id, row]));
  const byId = new Map(allControls.map((row) => [row.id, row]));
  const skip = new Set([ends?.start?.id, ends?.finish?.id].filter((id): id is string => !!id));
  const out: LayoutControlSource[] = [];
  const seen = new Set<string>();
  const visit = (siteId: string) => {
    if (seen.has(siteId) || skip.has(siteId)) return;
    seen.add(siteId);
    const row = byOwn.get(siteId) ?? byId.get(siteId);
    if (row) out.push(row);
  };
  for (const item of parsed.data.items) {
    if (item.kind === "variation") for (const alt of item.alternatives) for (const x of alt.items) visit(x.siteId);
    else visit(item.siteId);
  }
  const labels = course.hasVariations(parsed.data)
    ? allVariationNumbers(parsed.data, (id) => {
        const row = byId.get(id);
        return row && { kind: rowKind({ kind: row.kind ?? "control", status: row.status ?? "" }), positioned: row.xpos !== 0 || row.ypos !== 0 };
      })
    : null;
  if (!labels) return out;
  const numbered = out.map((row) => ({ ...row, ...(labels[row.id] !== undefined ? { sequence: Number(labels[row.id]) } : {}) }));
  // Array#sort is stable: first-seen order holds within a number.
  const key = (row: { sequence?: number }) => row.sequence ?? Infinity;
  return numbered.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/**
 * The window centre a root's pages share (course-print.md §4.6): the
 * middle of every site any alternative visits and the course's ends —
 * what a NULL centre of the all-variations page is, so every variant page
 * shows the same window. Null (the page centres as any course) without
 * groups, or for a course split by map exchanges (its parts centre on
 * their own controls, course-layer.md §11).
 */
export function sharedWindowCentre(
  structure: unknown,
  ends: { start: LayoutControlSource | null; finish: LayoutControlSource | null } | null,
  allControls: MapRowContext["allControls"],
): { x: number; y: number } | null {
  const parsed = structure ? course.courseStructureSchema.safeParse(structure) : null;
  if (!parsed?.success || !course.hasVariations(parsed.data)) return null;
  const ids = new Set([...course.structureSiteIds(parsed.data), ends?.start?.id, ends?.finish?.id]);
  const sites = allControls.filter((c) => ids.has(c.id) && (c.xpos !== 0 || c.ypos !== 0) && c.kind !== "crossing_point" && c.kind !== "map_issue");
  if (sites.some((c) => c.kind === "map_exchange")) return null;
  return centerOfControls(sites.map((c) => ({ x: c.xpos, y: c.ypos })));
}

/** What `sheetForMapRow` and the editor's `courseMap.resolveSheet` read besides the row. */
export interface MapRowContext {
  event: { name: string; date: Date };
  /** The event's live controls; `name` and `kind` resolve a course's start and finish (`layoutCourseEnds`). */
  allControls: Array<LayoutControlSource & { name: string; kind: string }>;
  /** Null fields without a base map (the editor's read; `maps.pdf` always has one). */
  mapInfo: { scale: number | null; meridianTiltDeg: number | null };
  courseObjects?: readonly StoredCourseObject[];
  classesByCourse?: ReadonlyMap<string, string[]>;
  /** `Event.autoOverprintCuts`; `false` = no automatic cuts on the sheet (course-layer.md §3.4). Absent = on. */
  autoCuts?: boolean;
  /** The event's shared page objects (`loadPageObjects`, K5a); the sheet takes those in scope and on its paper. Absent = none. */
  pageObjects?: readonly StoredPageObject[];
  /** `events.overprint` (K13, course-layout.md §10): the event's overprint sizes. Absent or `{}` = the IOF sizes. */
  overprint?: EventOverprint;
}

/** `sharedObjects` of the `resolveSheet` input: the bodies, or no key when the map draws none. */
function sharedInput(row: PrintMapRow, ctx: MapRowContext, source: ReturnType<typeof layoutSourceOfRow>): { sharedObjects?: CourseMapObject[] } {
  const shared = sharedObjectsFor(row, paperKeyOf(source.template), ctx.pageObjects);
  return shared.length ? { sharedObjects: shared.map((o) => o.object) } : {};
}

/**
 * One map row → the `resolveSheet` input: the course's start and finish
 * by the one sequence rule over `ctx.allControls` (`layoutCourseEnds`;
 * docs/course-print.md §5.2), never the stored GeoJSON. `courseObjects` are the
 * event's (`loadCourseObjects`); the sheet takes those in scope of its
 * course, or the `all`-scoped ones for an all-controls sheet
 * (course-layer.md §8.3).
 */
export function sheetInputForMapRow(row: PrintMapRow, ctx: MapRowContext): ResolveSheetInput {
  const source = layoutSourceOfRow(row);
  if (row.kind === "setter") return setterSheetInput(row, ctx, source);
  const courseUuid = row.kind === "course" && row.course?.id !== undefined ? String(row.course.id) : null;
  const inScope = ctx.courseObjects ? objectsInScope(ctx.courseObjects, courseUuid, ctx.classesByCourse ?? new Map()) : [];
  const ends = row.course
    ? layoutCourseEnds(
        { ...row.course, structure: row.course.structure ?? null },
        row.course.courseControls.map((cc) => cc.control.id),
        ctx.allControls,
      )
    : null;
  const all = row.kind === "course" && !!row.allVariations && !!row.course;
  const stored = row.windowCenter && typeof row.windowCenter === "object" ? z.object({ x: z.number(), y: z.number() }).parse(row.windowCenter) : null;
  // A root's pages share one window (F8): a NULL centre centres on every alternative — its own read too.
  const shared = !stored && row.course && row.kind === "course" ? sharedWindowCentre(row.rootStructure ?? row.course.structure, ends, ctx.allControls) : null;
  return {
    kind: row.kind,
    ...source,
    ...sharedInput(row, ctx, source),
    ...movedInput(row),
    course: row.course
      ? {
          name: row.course.name,
          lengthM: row.course.lengthM,
          climbM: row.course.climbM,
          // The all-variations block lists each control once, by code — or by the number the variants share (F15, `allVariationControls`).
          orderMode: all ? "free_order" : row.course.orderMode,
          start: ends?.start ?? null,
          finish: ends?.finish ?? null,
          classes: row.course.classes,
          controls: all ? allVariationControls(row.course, ctx.allControls, ends) : layoutControlsFromCourseControls(row.course.courseControls),
          descriptionInstructions: row.course.descriptionInstructions,
          crossings: layoutCrossings(row.course.structure ?? null, ctx.allControls),
        }
      : null,
    allControls: ctx.allControls,
    windowCenter: stored ?? shared,
    mapScale: ctx.mapInfo.scale,
    meridianTiltDeg: ctx.mapInfo.meridianTiltDeg,
    event: ctx.event,
    mapName: row.name,
    ...(row.kind === "course" ? { section: row.sectionIndex ?? 0 } : {}),
    ...(row.variantKey !== undefined ? { variantKey: row.variantKey } : {}),
    ...(all ? { allVariations: true, variantKey: allVariationsSuffix(row.allVariations!.keys) } : {}),
    structure: row.course?.structure ?? null,
    ...(row.course?.id !== undefined ? { courseId: String(row.course.id) } : {}),
    courseObjects: inScope.map(({ id: _uuid, scope: _scope, z: _z, version: _v, seq, ...body }) => ({ ...body, id: seq }) as course.CourseLayerObject),
    ...(ctx.autoCuts === false ? { autoCuts: false } : {}),
    ...(ctx.overprint ? { overprint: ctx.overprint } : {}),
  };
}

/**
 * The moved numbers of a row (K12, docs/course-layout.md §8 "Moved numbers"): `props.labelOffsets` of an
 * all-controls or setter row by control uuid, `{}` for every other kind and for props that do not parse. A
 * course's map has none: its numbers are the course's (course-layer.md §3.5).
 */
export function labelOffsetsOfRow(row: Pick<PrintMapRow, "kind" | "props">): LabelOffsets {
  const schema = row.kind === "setter" ? setterSheetPropsSchema : row.kind === "all_controls" ? allControlsSheetPropsSchema : null;
  const parsed = schema?.safeParse(row.props ?? {});
  return (parsed?.success ? parsed.data.labelOffsets : undefined) ?? {};
}

/** `labelOffsets` of the `resolveSheet` input: the row's moved numbers, or no key when it has none. */
function movedInput(row: PrintMapRow): { labelOffsets?: LabelOffsets } {
  const labelOffsets = labelOffsetsOfRow(row);
  return Object.keys(labelOffsets).length ? { labelOffsets } : {};
}

/** A setter sheet's group: the uuids of `props.controlIds`, empty when the props are not a setter's. */
export function setterControlIds(props: unknown): Set<string> {
  const parsed = setterSheetPropsSchema.safeParse(props);
  return new Set(parsed.success ? parsed.data.controlIds : []);
}

/**
 * A setter sheet (docs/course-layout.md §8; 08 §4.6): the sites of its
 * group only (`props.controlIds` among `ctx.allControls`) as the
 * all-controls sheet lists sites — codes, 702 / 710 by kind, the block in
 * code order — with no course (a course-scoped setter map draws no legs),
 * the `all`-scoped course objects, titled by the row's name.
 */
function setterSheetInput(row: PrintMapRow, ctx: MapRowContext, source: ReturnType<typeof layoutSourceOfRow>): ResolveSheetInput {
  const group = setterControlIds(row.props);
  const inScope = ctx.courseObjects ? objectsInScope(ctx.courseObjects, null, ctx.classesByCourse ?? new Map()) : [];
  return {
    kind: "setter",
    ...source,
    ...sharedInput(row, ctx, source),
    ...movedInput(row),
    course: null,
    allControls: ctx.allControls.filter((c) => group.has(c.id)),
    windowCenter: row.windowCenter && typeof row.windowCenter === "object" ? z.object({ x: z.number(), y: z.number() }).parse(row.windowCenter) : null,
    mapScale: ctx.mapInfo.scale,
    meridianTiltDeg: ctx.mapInfo.meridianTiltDeg,
    event: ctx.event,
    mapName: row.name,
    structure: null,
    courseObjects: inScope.map(({ id: _uuid, scope: _scope, z: _z, version: _v, seq, ...body }) => ({ ...body, id: seq }) as course.CourseLayerObject),
    ...(ctx.autoCuts === false ? { autoCuts: false } : {}),
    ...(ctx.overprint ? { overprint: ctx.overprint } : {}),
  };
}

/** One map row → its sheet (`sheetInputForMapRow` through `resolveSheet`). */
export function sheetForMapRow(row: PrintMapRow, ctx: MapRowContext): SheetInput {
  return resolveSheet(sheetInputForMapRow(row, ctx)).sheet;
}

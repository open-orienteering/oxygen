/**
 * The club's page templates (slice K, K8a; docs/course-layout.md §9; research 11-layout-model §4): page
 * furniture that is copied into a map, never linked to it. A template is a paper with objects on it and,
 * optionally, where the control description, the map frame and the margin go. It has no print scale and no
 * overprint sizes: the scale is the map's and the sizes are the event's (§10).
 *
 * Three sources answer as one list (`clubTemplate.list`): the rows of `club_page_templates`, the old
 * `club_map_templates` rows read through `pageTemplateOfLegacy`, and the built-ins below.
 */
import { z } from "zod";
import { standardDescriptionSpot } from "./auto-template.js";
import { defaultMapFrame, getPaperDimensions, type PaperDimensions } from "./geometry.js";
import {
  courseMapObjectSchema,
  customPaperNeedsSize,
  paperKeyOf,
  paperOrientationSchema,
  paperSizeSchema,
  rectSchema,
  type CourseMapLayout,
  type CourseMapObject,
  type MapRect,
  type PageObjectScope,
  type PaperOrientation,
  type PaperSize,
} from "./schema.js";

/**
 * A page template's payload (`club_page_templates.payload`). Keys are camelCase, unknown keys are stripped
 * on parse (a scale, sizes or a `visible` sent by an old client are dropped, not refused), there is no
 * version tag.
 *
 * - `objects` are page-anchored, in page mm, as a map's own objects are. An image names a club graphic.
 * - `description` is the block's spot and, optionally, its cell size. Whether a map shows the block is the
 *   map's and is never a template's (Q20).
 * - `mapFrame` and `printMarginMm` are optional (Q1): a template without them leaves a map's frame alone
 *   when the paper is the same.
 */
export const pageTemplateSchema = z
  .object({
    paper: paperSizeSchema.describe("Its paper; custom needs both sizes below"),
    paperWidthMm: z.number().finite().positive().max(2_000).describe("Of custom paper, held upright").optional(),
    paperHeightMm: z.number().finite().positive().max(2_000).describe("Of custom paper, held upright").optional(),
    orientation: paperOrientationSchema.describe("How the paper is held"),
    objects: z.array(courseMapObjectSchema).describe("What lies on the page beside the map"),
    description: z
      .object({
        x: z.number().finite().describe("Its left edge, mm from the paper's left"),
        y: z.number().finite().describe("Its top edge, mm from the paper's top"),
        cellSizeMm: z.number().finite().min(3).max(15).describe("Side of a cell, mm").optional(),
      })
      .describe("Where the control descriptions stand")
      .optional(),
    mapFrame: rectSchema.describe("The rectangle that the map fills, mm from the paper's top left corner").optional(),
    printMarginMm: z.number().finite().min(0).max(50).describe("The edge the printer leaves empty, mm").optional(),
  })
  .superRefine(customPaperNeedsSize);
export type PageTemplate = z.infer<typeof pageTemplateSchema>;

/** A template's paper as the shared page objects' key (`A4-portrait`, `custom210x297-portrait`): what a gallery filters by. */
export const pageTemplatePaperKey = (t: Pick<PageTemplate, "paper" | "orientation" | "paperWidthMm" | "paperHeightMm">): string => paperKeyOf(t);

export const BUILTIN_TEMPLATE_IDS = ["a4-portrait", "a4-landscape", "a3-portrait", "a3-landscape"] as const;
export type BuiltinTemplateId = (typeof BUILTIN_TEMPLATE_IDS)[number];

/**
 * Which template: a row of `club_page_templates` (uuid), an old `club_map_templates` row not yet converted
 * (its number as a decimal string: a bigint does not cross JSON), or a built-in.
 */
export const templateRefSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("club"), id: z.string().uuid().describe("The template's id") }),
  z.object({ source: z.literal("legacy"), id: z.string().regex(/^[1-9][0-9]{0,17}$/).describe("The template's id") }),
  z.object({ source: z.literal("builtin"), id: z.enum(BUILTIN_TEMPLATE_IDS).describe("The template's id") }),
]);
export type TemplateRef = z.infer<typeof templateRefSchema>;

/** One template of the list: where it is from, its name, its paper key and the payload whole (a gallery previews it on the page). */
export interface ClubTemplateItem {
  ref: TemplateRef;
  name: string;
  /** `pageTemplatePaperKey(template)`. */
  paper: string;
  template: PageTemplate;
  /** ISO time of the last write; null for a built-in. */
  updatedAt: string | null;
}

/** The old `club_map_templates` payload, as the old library's save wrote it (the procedure went with K17a). Only what a page template keeps is read strictly. */
const legacyClubPayloadSchema = z.object({
  paper: paperSizeSchema,
  paperWidthMm: z.number().finite().positive().max(2_000).nullish(),
  paperHeightMm: z.number().finite().positive().max(2_000).nullish(),
  orientation: paperOrientationSchema,
  settings: z.object({
    printMarginMm: z.number().finite().min(0).max(50).default(3),
    mapFrame: rectSchema,
    description: z.object({ x: z.number().finite(), y: z.number().finite(), cellSizeMm: z.number().finite().min(3).max(15) }),
  }),
  objects: z.array(courseMapObjectSchema),
});

/**
 * An old club template as a page template, or null when its payload does not parse (such a row is not
 * listed: nothing is guessed). Carried: the paper, the objects, the frame, the margin, the block's spot and
 * cell size. Dropped: the print scale (the map's), the sizes and the purple (the event's, §10; Q9) and
 * whether the block is shown (Q20).
 */
export function pageTemplateOfLegacy(payload: unknown): PageTemplate | null {
  const read = readLegacyPageTemplate(payload);
  return read.success ? read.data : null;
}

/** `pageTemplateOfLegacy` with what the payload fails on: the conversion of the old rows reports it (K16b). */
export function readLegacyPageTemplate(payload: unknown): { success: true; data: PageTemplate } | { success: false; error: z.ZodError } {
  const old = legacyClubPayloadSchema.safeParse(payload);
  if (!old.success) return { success: false, error: old.error };
  const { paper, paperWidthMm, paperHeightMm, orientation, settings, objects } = old.data;
  const out = pageTemplateSchema.safeParse({
    paper,
    ...(paper === "custom" && paperWidthMm != null ? { paperWidthMm } : {}),
    ...(paper === "custom" && paperHeightMm != null ? { paperHeightMm } : {}),
    orientation,
    objects,
    description: { x: settings.description.x, y: settings.description.y, cellSizeMm: settings.description.cellSizeMm },
    mapFrame: settings.mapFrame,
    printMarginMm: settings.printMarginMm,
  });
  return out.success ? { success: true, data: out.data } : { success: false, error: out.error };
}

const BUILTIN_MARGIN_MM = 5;
/** The strip above the map frame that holds a built-in's title line. */
const BUILTIN_STRIP_MM = 12;
/** The block's standard width at 6 mm cells (8 columns): the room a built-in leaves for it at the frame's right edge. */
const BUILTIN_BLOCK_WIDTH_MM = 48;

function builtinTemplate(paper: Exclude<PaperSize, "custom">, orientation: PaperOrientation): PageTemplate {
  const size = getPaperDimensions(paper, orientation);
  const m = BUILTIN_MARGIN_MM;
  const inner = defaultMapFrame(size, m);
  const mapFrame = { x: inner.x, y: inner.y + BUILTIN_STRIP_MM, width: inner.width, height: inner.height - BUILTIN_STRIP_MM };
  const baseline = m + 8;
  const line = (id: string, x: number, text: string, fontSizeMm: number, align?: "center" | "right"): CourseMapObject =>
    ({ id, kind: "text", anchor: "page", x, y: baseline, text, fontSizeMm, color: "#000000", ...(align ? { align } : {}) });
  return {
    paper,
    orientation,
    objects: [
      line("builtin-event", m, "{event}", 6),
      line("builtin-course", size.width / 2, "{course}", 6, "center"),
      line("builtin-scale", size.width - m, "{scale}", 5, "right"),
    ],
    description: { x: mapFrame.x + mapFrame.width - BUILTIN_BLOCK_WIDTH_MM - 2, y: mapFrame.y + 2, cellSizeMm: 6 },
    mapFrame,
    printMarginMm: m,
  };
}

/**
 * The starter templates (Q7): code constants, shown under "Oxygen" in a gallery; listed, loadable and
 * duplicable, never stored and never edited. A title line above the map frame (the event, the course, the
 * scale, as placeholders) and the control description top right inside the frame.
 */
export const BUILTIN_PAGE_TEMPLATES: readonly { id: BuiltinTemplateId; name: string; template: PageTemplate }[] = [
  { id: "a4-portrait", name: "A4 portrait", template: builtinTemplate("A4", "portrait") },
  { id: "a4-landscape", name: "A4 landscape", template: builtinTemplate("A4", "landscape") },
  { id: "a3-portrait", name: "A3 portrait", template: builtinTemplate("A3", "portrait") },
  { id: "a3-landscape", name: "A3 landscape", template: builtinTemplate("A3", "landscape") },
];

/** The built-ins as list items. */
export function builtinTemplateItems(): ClubTemplateItem[] {
  return BUILTIN_PAGE_TEMPLATES.map((b) => ({
    ref: { source: "builtin", id: b.id },
    name: b.name,
    paper: pageTemplatePaperKey(b.template),
    template: b.template,
    updatedAt: null,
  }));
}

/** How a template is copied into a layout (`applyPageTemplate`). */
export interface ApplyPageTemplateOptions {
  /** Add to what the map has, or replace it (Q5). */
  mode: "add" | "replace";
  /**
   * Where the template's objects go: among the map's own (one map), or back to the caller, who places them once
   * as shared page objects (all courses: decision 6, "one shared set, not a copy per course").
   */
  place: "own" | "shared";
  /** A fresh object id for each copy: nothing remembers which template an object came from. */
  newId: () => string;
}

/** The page of a template or a layout in mm. */
function pageOf(p: { paper: PaperSize; orientation: PaperOrientation; paperWidthMm?: number; paperHeightMm?: number }): PaperDimensions {
  const custom = p.paper === "custom" ? { width: p.paperWidthMm ?? 0, height: p.paperHeightMm ?? 0 } : undefined;
  return getPaperDimensions(p.paper, p.orientation, custom);
}

/** The standard frame inside the margin; the whole page when the margin leaves none. */
function standardFrame(page: PaperDimensions, marginMm: number): MapRect {
  return page.width - marginMm * 2 > 0 && page.height - marginMm * 2 > 0 ? defaultMapFrame(page, marginMm) : { x: 0, y: 0, width: page.width, height: page.height };
}

/**
 * A template copied into a map's layout (slice K, K8b; docs/course-layout.md §9 "Loading a template"). Pure:
 * the caller stores the result and, for `place: "shared"`, makes the shared page objects from `placed`.
 *
 * - **Paper**: the template's (Q2; whether a map may change paper is the caller's rule).
 * - **Margin, frame, block spot** (Q1): the template's where it has them. Where it has none they stay on the
 *   same paper; on another paper the frame is the standard one inside the margin and the block goes to the
 *   page's standard spot (as *Recalculate*, `recalculatedLayout`), since the old ones were for another page.
 * - **The block**: its cell size is the template's when given; whether it is shown is the map's, never a
 *   template's (Q20).
 * - **Never touched**: the print scale and the map's own overprint sizes (`appearance`).
 * - **Objects**: copies with new ids. As the map's own they go *under* the map's own objects (page furniture
 *   is the background of what a setter added by hand), or alone with `replace`. As a shared set the layout
 *   gets none of them: `add` keeps the map's own objects and `replace` empties them.
 */
export function applyPageTemplate(layout: CourseMapLayout, t: PageTemplate, opts: ApplyPageTemplateOptions): { layout: CourseMapLayout; placed: CourseMapObject[] } {
  const samePaper = paperKeyOf(layout) === pageTemplatePaperKey(t);
  const page = pageOf(t);
  const printMarginMm = t.printMarginMm ?? layout.printMarginMm;
  const mapFrame = t.mapFrame ?? (samePaper ? layout.mapFrame : standardFrame(page, printMarginMm));
  const spot = t.description ?? (samePaper ? layout.description : standardDescriptionSpot(page, printMarginMm));
  const placed = t.objects.map((o) => ({ ...o, id: opts.newId() }));
  const kept = opts.mode === "add" ? layout.objects : [];
  const { paperWidthMm: _w, paperHeightMm: _h, ...rest } = layout;
  return {
    layout: {
      ...rest,
      paper: t.paper,
      orientation: t.orientation,
      ...(t.paper === "custom" ? { paperWidthMm: t.paperWidthMm, paperHeightMm: t.paperHeightMm } : {}),
      printMarginMm,
      mapFrame,
      description: { visible: layout.description.visible, x: spot.x, y: spot.y, cellSizeMm: t.description?.cellSizeMm ?? layout.description.cellSizeMm },
      objects: opts.place === "own" ? [...placed, ...kept] : kept,
    },
    placed,
  };
}

/**
 * A map's layout on another paper or orientation (slice K, K7a; docs/course-layout.md §2 "Paper"): the frame is
 * the standard one inside the map's margin and the block goes to the page's standard spot, as a template loaded
 * from another paper leaves them (`applyPageTemplate`), since the old ones were for another page. Everything
 * else stays: the scale, the margin, the block's size and whether it is shown, and the objects where they are
 * (one off the new page is the map's validation issue). The same page gives the layout itself.
 */
export function layoutOnPaper<L extends Pick<CourseMapLayout, "paper" | "orientation" | "paperWidthMm" | "paperHeightMm" | "printMarginMm" | "mapFrame" | "description">>(
  layout: L,
  to: Pick<CourseMapLayout, "paper" | "orientation" | "paperWidthMm" | "paperHeightMm">,
): L {
  if (paperKeyOf(layout) === paperKeyOf(to)) return layout;
  const page = pageOf(to);
  const { paperWidthMm: _w, paperHeightMm: _h, ...rest } = layout;
  return {
    ...rest,
    paper: to.paper,
    orientation: to.orientation,
    ...(to.paper === "custom" ? { paperWidthMm: to.paperWidthMm, paperHeightMm: to.paperHeightMm } : {}),
    mapFrame: standardFrame(page, layout.printMarginMm),
    description: { ...layout.description, ...standardDescriptionSpot(page, layout.printMarginMm) },
  } as L;
}

/**
 * The same layout of a course's other parts (Q10; docs/course-layout.md §9 "Loading a template"): the maps a
 * load onto `named` writes beside it. `course`: the course's own maps (kind `course`, no class), every part's.
 * Of each other part, the map at the named map's place among its own part's maps, by sort order and then seq: a
 * second layout of a part is another map of that part, and nothing else links the parts' layouts. A part with
 * fewer layouts than that place is left out; a map that is not one of the rows has no parts. One rule for
 * `layout.loadTemplate` and for the editor, which says which maps a load will write before it is sent (K9a).
 */
export function sameLayoutOfParts<R extends { seq: number; sectionIndex: number; sortOrder: number }>(course: readonly R[], named: { seq: number; sectionIndex: number }): R[] {
  const ordered = [...course].sort((a, b) => a.sortOrder - b.sortOrder || a.seq - b.seq);
  const ofPart = (index: number) => ordered.filter((r) => r.sectionIndex === index);
  const place = ofPart(named.sectionIndex).findIndex((r) => r.seq === named.seq);
  if (place < 0) return [];
  return [...new Set(ordered.map((r) => r.sectionIndex))].filter((index) => index !== named.sectionIndex).flatMap((index) => ofPart(index)[place] ?? []);
}

/** What a *Replace* load does to one shared page object on the template's paper (`sharedAfterReplace`). */
export type SharedAfterReplace<Id extends string | number> =
  /** The row is not written and its token does not move. */
  | { is: "untouched" }
  /** The row loses the courses loaded onto and still names a live course. */
  | { is: "narrowed"; scope: PageObjectScope<Id> }
  /** No course is left; the row stays for All controls or the setter maps. */
  | { is: "offCourses"; scope: PageObjectScope<Id> }
  /** No course is left and no other map draws it: the row is deleted. */
  | { is: "deleted" };

/**
 * A shared page object on the template's paper under a *Replace* load onto courses (docs/course-layout.md §9
 * "Loading a template"): it leaves the courses loaded onto. `target`: every course (`"all"`, K8b) or the named
 * ones (K15b); `live`: the event's live root courses in the order a narrowed all-courses scope lists them.
 *
 * - Onto all courses: an object on any course leaves them all.
 * - Onto named courses: an object for all courses becomes one for the live courses not named; a list loses the
 *   named courses and keeps its other ids in their order (a removed course's too); a list that names none of
 *   them is untouched.
 * - When no live course is left, the object is deleted, or kept with no course when All controls or the setter
 *   maps draw it. Those two flags are never changed.
 *
 * One rule for the server, which reads uuids, and for the Courses page, which says what a load will remove
 * before it is sent and reads public ids.
 */
export function sharedAfterReplace<Id extends string | number>(scope: PageObjectScope<Id>, target: "all" | readonly Id[], live: readonly Id[]): SharedAfterReplace<Id> {
  const { courses, ...flags } = scope;
  const off = (): SharedAfterReplace<Id> => (flags.allControls || flags.setter ? { is: "offCourses", scope: { ...flags, courses: [] } } : { is: "deleted" });
  if (target === "all") return courses !== "all" && courses.length === 0 ? { is: "untouched" } : off();
  const named = new Set<Id>(target);
  if (courses !== "all" && !courses.some((id) => named.has(id))) return { is: "untouched" };
  const rest = (courses === "all" ? live : courses).filter((id) => !named.has(id));
  const alive = new Set<Id>(live);
  return rest.some((id) => alive.has(id)) ? { is: "narrowed", scope: { ...flags, courses: rest } } : off();
}

/**
 * A map's page as a template (K8b; docs/course-layout.md §9 "Saving a map as a template"): the paper, the
 * frame, the margin, the block's spot and cell size, and the objects the map draws, in the order it draws them:
 * the shared page objects, then its own (Q11). On a legacy row the template's objects are drawn *under* the
 * shared ones (11 §5 "Draw order on a legacy row"): `under` is how many of the layout's first objects those are
 * (0 for a map with its own layout). Left out: the print scale, the overprint sizes and whether the block is
 * shown. An object id that occurs twice (a shared object and an own one may share one) is made unique; the
 * graphics of images are the caller's to check.
 */
export function pageTemplateOfSheet(layout: CourseMapLayout, shared: readonly CourseMapObject[], under = 0): PageTemplate {
  const seen = new Set<string>();
  const objects = [...layout.objects.slice(0, under), ...shared, ...layout.objects.slice(under)].map((o) => {
    let id = o.id;
    for (let n = 2; seen.has(id); n += 1) id = `${o.id}-${n}`;
    seen.add(id);
    return id === o.id ? o : { ...o, id };
  });
  return {
    paper: layout.paper,
    ...(layout.paper === "custom" ? { paperWidthMm: layout.paperWidthMm, paperHeightMm: layout.paperHeightMm } : {}),
    orientation: layout.orientation,
    objects,
    description: { x: layout.description.x, y: layout.description.y, cellSizeMm: layout.description.cellSizeMm },
    mapFrame: layout.mapFrame,
    printMarginMm: layout.printMarginMm,
  };
}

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
import { defaultMapFrame, getPaperDimensions } from "./geometry.js";
import {
  courseMapObjectSchema,
  customPaperNeedsSize,
  paperKeyOf,
  paperOrientationSchema,
  paperSizeSchema,
  rectSchema,
  type CourseMapObject,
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
    paper: paperSizeSchema,
    paperWidthMm: z.number().finite().positive().max(2_000).optional(),
    paperHeightMm: z.number().finite().positive().max(2_000).optional(),
    orientation: paperOrientationSchema,
    objects: z.array(courseMapObjectSchema),
    description: z
      .object({ x: z.number().finite(), y: z.number().finite(), cellSizeMm: z.number().finite().min(3).max(15).optional() })
      .optional(),
    mapFrame: rectSchema.optional(),
    printMarginMm: z.number().finite().min(0).max(50).optional(),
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
  z.object({ source: z.literal("club"), id: z.string().uuid() }),
  z.object({ source: z.literal("legacy"), id: z.string().regex(/^[1-9][0-9]{0,17}$/) }),
  z.object({ source: z.literal("builtin"), id: z.enum(BUILTIN_TEMPLATE_IDS) }),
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

/** The old `club_map_templates` payload, as `mapTemplate.saveToClub` wrote it. Only what a page template keeps is read strictly. */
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
  const old = legacyClubPayloadSchema.safeParse(payload);
  if (!old.success) return null;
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
  return out.success ? out.data : null;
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

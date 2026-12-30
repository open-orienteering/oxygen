import { z } from "zod";

export const pointSchema = z.object({
  x: z.number().finite().describe("Millimetres"),
  y: z.number().finite().describe("Millimetres"),
});
export type MapPoint = z.infer<typeof pointSchema>;

const handleSchema = z.object({
  x: z.number().finite().describe("Millimetres"),
  y: z.number().finite().describe("Millimetres"),
});

export const pathVertexSchema = z.object({
  x: z.number().finite().describe("Millimetres"),
  y: z.number().finite().describe("Millimetres"),
  hIn: handleSchema.describe("The curve's handle before the point, as an offset from it").optional(),
  hOut: handleSchema.describe("The curve's handle after the point, as an offset from it").optional(),
});
export type PathVertex = z.infer<typeof pathVertexSchema>;

/** On the page: from the paper's top left corner. */
export const rectSchema = z.object({
  x: z.number().finite().describe("Its left edge, in millimetres from the paper's left edge"),
  y: z.number().finite().describe("Its top edge, in millimetres down from the paper's top edge"),
  width: z.number().finite().positive().describe("Millimetres"),
  height: z.number().finite().positive().describe("Millimetres"),
});
export type MapRect = z.infer<typeof rectSchema>;

export const mapWindowSchema = z.object({
  minX: z.number().finite(),
  minY: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  /**
   * Clockwise page-space rotation (degrees) applied to the map content
   * about the window centre when drawing it into the frame. Set to the
   * negated in-paper meridian tilt of the base map drawing so the drawn
   * north lines stand vertical on the page. Absent / 0 = paper-up.
   */
  rotationDeg: z.number().finite().optional(),
});
export type MapWindow = z.infer<typeof mapWindowSchema>;

/**
 * Every layout object is anchored to the page. Map-anchored objects
 * (`"map"`) were moved into `course_objects` by F12 (docs/course-layer.md
 * §3.6); a write naming that anchor is refused.
 */
export const objectAnchorSchema = z.literal("page");
export type MapObjectAnchor = z.infer<typeof objectAnchorSchema>;
export const mapFontFamilySchema = z.enum([
  "sans",
  "serif",
  "mono",
  "condensed",
]).describe("Default sans");
/** For an object's text (`text.ts` fills the names in). */
export const MAP_TEXT_HINT =
  "May hold {event}, {course}, {map}, {variant}, {classes}, {scale}, {length}, {climb}, {date} and {controls}, which are filled in per map";
const colourSchema = z.string().regex(/^#[0-9a-f]{6}$/i).describe("#rrggbb");
export const textAlignSchema = z.enum(["left", "center", "right"]).describe("Default left");
export type MapFontFamily = z.infer<typeof mapFontFamilySchema>;

/** An object's opacity (J4, map-rendering.md §3.9): 0–1, 0 allowed; absent = 1. */
export const objectOpacitySchema = z.number().finite().min(0).max(1).describe("0 is invisible, 1 solid (the default)");
/** An object's blend (J4, §3.9): only Multiply; absent = normal. */
export const objectBlendSchema = z.literal("multiply").describe("multiply: what lies below shows through; leave out for none");
/** An object's rotation (J4): degrees clockwise as seen, finite within ±360, not normalised. */
export const objectRotationSchema = z.number().finite().min(-360).max(360).describe("Degrees clockwise");

const objectBase = {
  id: z.string().min(1).describe("The object's own id: keep it when you change the object, and give a new object a new UUID"),
  anchor: objectAnchorSchema.describe("Always page"),
  opacity: objectOpacitySchema.optional(),
  blend: objectBlendSchema.optional(),
};

export const mapTextObjectSchema = z.object({
  ...objectBase,
  kind: z.literal("text"),
  x: z.number().finite().describe("Where the text starts, or its middle or end by `align`, in millimetres from the paper's left edge"),
  y: z.number().finite().describe("The first line's baseline, in millimetres down from the paper's top edge"),
  text: z.string().describe(MAP_TEXT_HINT),
  fontSizeMm: z.number().finite().positive().max(100).describe("Millimetres"),
  color: colourSchema,
  fontFamily: mapFontFamilySchema.optional(),
  maxWidthMm: z.number().finite().positive().describe("How wide the text is taken to be when Oxygen checks that it stays on the page, in millimetres; it breaks no lines").optional(),
  align: textAlignSchema.optional(),
  /** Clockwise as seen, about the anchor point (user 2026-11-18, question 6). */
  rotationDeg: objectRotationSchema.optional(),
});

/** Stroke pattern for lines, paths and rectangle borders. Absent = solid. */
export const mapStrokeDashSchema = z.enum(["solid", "dashed"]).describe("Default solid");
export type MapStrokeDash = z.infer<typeof mapStrokeDashSchema>;
const strokeWidthSchema = z.number().finite().positive().max(20).describe("Millimetres; a line is drawn only when it has a colour and a width");

export const mapLineObjectSchema = z.object({
  ...objectBase,
  kind: z.literal("line"),
  x1: z.number().finite().describe("The first end, in millimetres from the paper's left edge"),
  y1: z.number().finite().describe("The first end, in millimetres down from the paper's top edge"),
  x2: z.number().finite().describe("The other end, likewise"),
  y2: z.number().finite().describe("The other end, likewise"),
  stroke: colourSchema,
  strokeWidthMm: strokeWidthSchema,
  dash: mapStrokeDashSchema.optional(),
});

/**
 * How a rectangle or closed path is filled.
 * - `none` — stroke only (or invisible if no stroke)
 * - `solid` — solid colour from `fill`
 * - `whiteout` — opaque white, drawn under the course overlay
 * - `whiteoutInverted` — opaque white outside the shape (even-odd ring
 *   against the map frame), for ink-saving print areas
 * - `outOfBounds` — ISOM 709 purple cross-hatch
 */
export const mapFillModeSchema = z.enum([
  "none",
  "solid",
  "whiteout",
  "whiteoutInverted",
  "outOfBounds",
]).describe("solid takes its colour from `fill`; whiteout covers the map inside the shape, whiteoutInverted outside it; outOfBounds is the purple hatch");
export type MapFillMode = z.infer<typeof mapFillModeSchema>;

export const mapPathObjectSchema = z.object({
  ...objectBase,
  kind: z.literal("path"),
  points: z.array(pathVertexSchema).min(2).describe("In millimetres from the paper's top left corner, y down"),
  stroke: colourSchema.optional(),
  strokeWidthMm: strokeWidthSchema.optional(),
  fill: colourSchema.optional(),
  fillMode: mapFillModeSchema.default("none"),
  closed: z.boolean().describe("Whether the last point joins the first").default(false),
  dash: mapStrokeDashSchema.optional(),
});

export const mapRectangleObjectSchema = z.object({
  ...objectBase,
  kind: z.literal("rectangle"),
  ...rectSchema.shape,
  stroke: colourSchema.optional(),
  strokeWidthMm: strokeWidthSchema.optional(),
  fill: colourSchema.optional(),
  fillMode: mapFillModeSchema.default("none"),
  dash: mapStrokeDashSchema.optional(),
  /** Clockwise as seen, about the box centre; the stored box is the unrotated one. */
  rotationDeg: objectRotationSchema.optional(),
});

/** Uploaded SVG/PNG graphic (club logo, sponsor art …) placed on the page. */
export const mapImageCropSchema = z.object({
  /** Left edge as a fraction of the source graphic [0, 1). */
  x: z.number().finite().min(0).max(1).describe("The left edge, as a fraction of the image"),
  /** Top edge as a fraction of the source graphic [0, 1). */
  y: z.number().finite().min(0).max(1).describe("The top edge, as a fraction of the image"),
  /** Visible width as a fraction of the source (must leave room for x). */
  width: z.number().finite().positive().max(1).describe("A fraction of the image, at most what is right of x"),
  /** Visible height as a fraction of the source (must leave room for y). */
  height: z.number().finite().positive().max(1).describe("A fraction of the image, at most what is below y"),
});

export const mapImageObjectSchema = z.object({
  ...objectBase,
  kind: z.literal("image"),
  graphicId: z.number().int().positive().describe("The image's id (graphics.list)"),
  ...rectSchema.shape,
  /** Optional crop window; absent = full graphic. */
  crop: mapImageCropSchema.describe("The part of the image that shows; leave out for all of it").optional(),
  /** Clockwise as seen, about the box centre, after the flips (J4). */
  rotationDeg: objectRotationSchema.optional(),
  flipH: z.boolean().describe("Mirrored left to right").optional(),
  flipV: z.boolean().describe("Mirrored top to bottom").optional(),
  /** Cut out graphics below (J15): the box masks the page images under it. */
  knockout: z.boolean().describe("Whether it cuts away the images below it").optional(),
});

const courseMapObjectUnion = z.discriminatedUnion("kind", [
  mapTextObjectSchema,
  mapLineObjectSchema,
  mapPathObjectSchema,
  mapRectangleObjectSchema,
  mapImageObjectSchema,
]);

/**
 * Normalize legacy whiteout kinds into rectangle/path with `fillMode:
 * "whiteout"` so stored JSON, club payloads and in-flight autosaves still
 * parse after the schema merge.
 */
export function normalizeCourseMapObject(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const object = raw as Record<string, unknown>;
  if (object.kind === "whiteoutRect") {
    const { kind: _kind, ...rest } = object;
    return { ...rest, kind: "rectangle", fillMode: "whiteout" };
  }
  if (object.kind === "whiteoutPolygon") {
    const { kind: _kind, ...rest } = object;
    return { ...rest, kind: "path", fillMode: "whiteout", closed: true };
  }
  return raw;
}

export const courseMapObjectSchema = z.preprocess(
  normalizeCourseMapObject,
  courseMapObjectUnion,
);
export type CourseMapObject = z.infer<typeof courseMapObjectUnion>;

/** True when the object is an opaque white-out drawn under the course overlay. */
export function isWhiteoutObject(object: CourseMapObject): boolean {
  return (
    (object.kind === "rectangle" || object.kind === "path") &&
    (object.fillMode === "whiteout" || object.fillMode === "whiteoutInverted")
  );
}

/** True when the white-out fills everything outside the shape (ink saver). */
export function isInvertedWhiteoutObject(object: CourseMapObject): boolean {
  return (
    (object.kind === "rectangle" || object.kind === "path") &&
    object.fillMode === "whiteoutInverted"
  );
}

/** True when the object uses the ISOM 709 out-of-bounds hatch fill. */
export function isOutOfBoundsObject(object: CourseMapObject): boolean {
  return (
    (object.kind === "rectangle" || object.kind === "path") &&
    object.fillMode === "outOfBounds"
  );
}

export const paperSizeSchema = z.enum(["A3", "A4", "A5", "custom"]);
export type PaperSize = z.infer<typeof paperSizeSchema>;
export const paperOrientationSchema = z.enum(["portrait", "landscape"]);
export type PaperOrientation = z.infer<typeof paperOrientationSchema>;

export const mapAppearanceSchema = z.object({
  purple: z.string().regex(/^#[0-9a-f]{6}$/i),
  circleRadiusMm: z.number().finite().positive().max(20),
  lineWidthMm: z.number().finite().positive().max(10),
  numberHeightMm: z.number().finite().positive().max(30),
});
export type MapAppearance = z.infer<typeof mapAppearanceSchema>;

export const descriptionBlockSchema = z.object({
  visible: z.boolean().describe("Whether the map shows it"),
  x: z.number().finite().describe("Its left edge, in millimetres from the paper's left edge"),
  y: z.number().finite().describe("Its top edge, in millimetres down from the paper's top edge"),
  cellSizeMm: z.number().finite().min(3).max(15).describe("The side of a square, in millimetres"),
});
export type DescriptionBlockSettings = z.infer<typeof descriptionBlockSchema>;

export const mapTemplateSettingsSchema = z.object({
  printMarginMm: z.number().finite().min(0).max(50).describe("The edge no printer reaches, in millimetres").default(3),
  mapFrame: rectSchema.describe("Where on the page the map is"),
  description: descriptionBlockSchema.describe("The control description on the page"),
  appearance: mapAppearanceSchema,
});
export type MapTemplateSettings = z.infer<typeof mapTemplateSettingsSchema>;

/** The fields of a whole map document: the resolved one (`courseMapSchema`) and a map's own stored layout share them. */
const courseMapFields = {
  paper: paperSizeSchema.describe("custom needs both paperWidthMm and paperHeightMm"),
  orientation: paperOrientationSchema.describe("Which way the paper is turned"),
  paperWidthMm: z.number().finite().positive().max(2_000).describe("For custom paper, in millimetres").optional(),
  paperHeightMm: z.number().finite().positive().max(2_000).describe("For custom paper, in millimetres").optional(),
  printScale: z.number().int().positive().max(100_000).describe("The scale it prints in: 10000 is 1:10 000"),
  ...mapTemplateSettingsSchema.shape,
  objects: z.array(courseMapObjectSchema).describe("The map's own objects on the page, the lowest first"),
};

/** A custom paper carries both of its sizes (the layout's rule, and a page template's: `template.ts`). */
export function customPaperNeedsSize(value: { paper: PaperSize; paperWidthMm?: number; paperHeightMm?: number }, ctx: z.RefinementCtx): void {
  if (value.paper === "custom" && (value.paperWidthMm === undefined || value.paperHeightMm === undefined)) {
    ctx.addIssue({ code: "custom", message: "Custom paper requires paperWidthMm and paperHeightMm" });
  }
}

export const courseMapSchema = z.object(courseMapFields).superRefine(customPaperNeedsSize);
export type CourseMapDocument = z.infer<typeof courseMapSchema>;

/**
 * A map's own layout, `course_maps.layout` (slice K, K4a; docs/course-maps.md "Data model"; research
 * 11-layout-model §4): a whole document, nothing inherited. Built from the fields, not `courseMapSchema.omit()`
 * (zod refuses `.omit()` on a refined object).
 *
 * - `appearance` is optional: a layout carries it only as a legacy value (a template's own symbol sizes, copied
 *   in when the row was made flat); without it the sizes are the defaults, and the event's from K13.
 * - `objects` are the map's own, in page mm. Shared page objects (K5a) are not stored here.
 * - Not in it: the window centre (`course_maps.window_center`), the name, the section, `props` (a setter map's
 *   group and its Show names).
 *
 * Unknown keys are stripped on parse; keys are camelCase; there is no version tag.
 */
export const courseMapLayoutSchema = z
  .object({ ...courseMapFields, appearance: mapAppearanceSchema.optional() })
  .superRefine(customPaperNeedsSize);
export type CourseMapLayout = z.infer<typeof courseMapLayoutSchema>;

const { appearance: _legacySizes, ...courseMapLayoutInputFields } = courseMapFields;
/**
 * The layout a client saves (`courseMap.saveLayout`'s whole-layout form): the stored layout without
 * `appearance`, which the server carries (sizes are not edited per map).
 */
export const courseMapLayoutInputSchema = z.object(courseMapLayoutInputFields).superRefine(customPaperNeedsSize);
export type CourseMapLayoutInput = z.infer<typeof courseMapLayoutInputSchema>;

export const courseMapOverridesSchema = z.object({
  printScale: z.number().int().positive().max(100_000).describe("The scale it prints in: 10000 is 1:10 000").optional(),
  mapFrame: rectSchema.describe("Where on the page the map is").optional(),
  description: descriptionBlockSchema.partial().describe("The control description on the page").optional(),
  /** Setter sheets: label each control "<code> - <name>" (docs/course-layout.md §8, course-layer.md §3.5). Other sheets ignore it. */
  controlNames: z.boolean().describe("On a setter map: also show the controls' names").optional(),
});
export type CourseMapOverrides = z.infer<typeof courseMapOverridesSchema>;

/**
 * The moved numbers of an all-controls or setter map (K12, docs/course-layout.md §8 "Moved numbers"): by
 * control, the number's centre relative to the control in map millimetres, y up. Keyed by `controls.id` in
 * `course_maps.props.labelOffsets` and by the public control id (as text) on the wire. The bound only keeps
 * nonsense out: nothing here holds a number inside the map frame (Layout mode's drag does, K12b).
 */
const labelOffsetMm = z.number().min(-10_000).max(10_000);
export const labelOffsetsSchema = z.record(z.string(), z.object({ dx: labelOffsetMm.describe("To the east of the control, in millimetres on the map's paper"), dy: labelOffsetMm.describe("To the north of it, likewise") }));
export type LabelOffsets = z.infer<typeof labelOffsetsSchema>;
/** The key as a props schema reads it: a record that does not parse is no record, so the rest of the props still reads. */
const storedLabelOffsets = labelOffsetsSchema.optional().catch(undefined);

/**
 * `course_maps.props` of a `kind = 'setter'` sheet (docs/course-layout.md
 * §8; 08 §4.6): its number among the scope's setter maps (1 …) and the
 * control sites of its group (`controls.id` uuids); on a flat row also
 * Show names; the map's moved numbers (K12).
 */
export const setterSheetPropsSchema = z.object({
  setter: z.number().int().positive(),
  controlIds: z.array(z.string()),
  /** Show names (docs/course-layout.md §8) on a flat row, which has no `overrides` to keep it in (K4a). A legacy row keeps it in `overrides.controlNames`. */
  controlNames: z.boolean().optional(),
  /** Moved numbers (K12): in this schema so `moveToSetter`, `assignToSetters` and `adoptToSetters`, which rewrite the props through it, keep them. */
  labelOffsets: storedLabelOffsets,
});
export type SetterSheetProps = z.infer<typeof setterSheetPropsSchema>;

/** `course_maps.props` of the `kind = 'all_controls'` sheet: its moved numbers (K12), nothing else. */
export const allControlsSheetPropsSchema = z.object({ labelOffsets: storedLabelOffsets });
export type AllControlsSheetProps = z.infer<typeof allControlsSheetPropsSchema>;

/**
 * The maps a shared page object is drawn on (`page_objects.scope`, K5a; docs/course-maps.md "Shared page
 * objects"; research 11 §4): every course (`"all"`, courses added later included) or a list of them, the
 * all-controls map by its flag, every setter map of the event by its flag. The Course-mode scope without
 * classes: a class's map never draws a shared object. Course ids are uuids in the row and seqs on the wire.
 */
export function pageObjectScopeSchemaOf<S extends z.ZodType<string | number>>(id: S) {
  return z.strictObject({
    courses: z.union([z.literal("all"), z.array(id)]).describe("The courses whose maps show it; \"all\" counts in later ones too"),
    allControls: z.literal(true).describe("Also on the All controls map").optional(),
    setter: z.literal(true).describe("Also on the setter maps").optional(),
  });
}
export type PageObjectScope<Id = number> = { courses: "all" | Id[]; allControls?: true; setter?: true };

/**
 * The paper a shared page object is on (`page_objects.paper`: the one it was placed on, or moved to, K7c): size and orientation, a custom size in
 * whole millimetres (`A4-portrait`, `custom210x297-portrait`). A map draws a shared object only when its own
 * key is the same ("same paper only", user 2026-12-07). `templateAutoKey` is this key plus the scale.
 */
export function paperKeyOf(p: { paper: string; orientation: string; paperWidthMm?: number | null; paperHeightMm?: number | null }): string {
  const paper = p.paper === "custom" ? `custom${Math.round(p.paperWidthMm ?? 0)}x${Math.round(p.paperHeightMm ?? 0)}` : p.paper;
  return `${paper}-${p.orientation}`;
}
export const paperKeySchema = z.string().regex(/^(A3|A4|A5|custom\d+x\d+)-(portrait|landscape)$/);

/** A shared page object on the wire (`pageObject.list`, `courseMap.resolveSheet`): `id` is the row's seq, `version` its token. */
export interface SharedPageObject {
  id: number;
  object: CourseMapObject;
  scope: PageObjectScope<number>;
  paper: string;
  z: number;
  version: string;
}

/** Cell size of a setter sheet's description block (08 §4.6 "5 mm description cells"), as the row's `overrides.description`. */
export const SETTER_DESCRIPTION_CELL_MM = 5;

/**
 * ISOM 2017-2 overprint defaults: purple is the sRGB equivalent of the
 * offset CMYK 35·85·0·0 ("PMS Purple", Appendix 1); circle Ø 5 mm, lines
 * 0.35 mm, control numbers 4.0 mm digit height (symbol 704) — the legacy
 * sizes a stored template appearance is divided by to get its multipliers
 * (`appearanceFromTemplate`). What is drawn is the symbol library's
 * dimension for the print scale times those (docs/course-layout.md §10).
 */
export const defaultMapAppearance: MapAppearance = {
  purple: "#a626ff",
  circleRadiusMm: 2.5,
  lineWidthMm: 0.35,
  numberHeightMm: 4,
};

/**
 * The event's overprint sizes, `events.overprint` (K13, docs/course-layout.md §10): multipliers of the IOF
 * dimensions (the library's 7xx sizes, enlarged with the map). A missing key is 1, so `{}` is "follow IOF".
 * `circle` scales the 701, 703 and 706 geometry, `line` every 7xx line width, `number` the 704 digit height
 * (`CourseAppearance`). The upper bound holds every size an old template could store (`mapAppearanceSchema`).
 */
const overprintFactor = z.number().finite().positive().max(30);
export const eventOverprintSchema = z.strictObject({
  circle: overprintFactor.describe("The circles, the start triangle and the finish").optional(),
  line: overprintFactor.describe("Every line's width").optional(),
  number: overprintFactor.describe("The height of the numbers").optional(),
});
export type EventOverprint = z.infer<typeof eventOverprintSchema>;

/** As stored: a key equal to 1 says nothing and is dropped; keys in the order circle, line, number. */
export function normaliseEventOverprint(value: EventOverprint): EventOverprint {
  const out: EventOverprint = {};
  for (const key of ["circle", "line", "number"] as const) {
    const v = value[key];
    if (v !== undefined && v !== 1) out[key] = v;
  }
  return out;
}

/** The column as read: `{}` for a missing value, null for one that does not parse (the caller logs and reads `{}`). */
export function eventOverprintOf(stored: unknown): EventOverprint | null {
  if (stored === undefined || stored === null) return {};
  const parsed = eventOverprintSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/** ISOM 709 bounding line width (Feb 2024 revision), page mm. */
export const OUT_OF_BOUNDS_BORDER_MM = 0.4;

/**
 * IOF colour-stack profile of v0.5.0's tile and print renderer (IOF
 * Printing and Colour Definitions rev. 4 ch. 7). Nothing draws with it
 * since E4a — the course layer sorts into the map document's own colour
 * stack (docs/course-layer.md §1) — but the upload and `useClubMap` still
 * write the column for the v0.5.0 rollback until E5 drops it.
 */
export const colorProfileSchema = z.enum([
  "auto",
  "isom",
  "issprom",
  "isskiom",
  "ismtbom",
]);
export type ColorProfile = z.infer<typeof colorProfileSchema>;

/** Explicit rule-set values after `auto` resolution (never `auto`). */
export const resolvedColorProfileSchema = z.enum([
  "isom",
  "issprom",
  "isskiom",
  "ismtbom",
]);
export type ResolvedColorProfile = z.infer<typeof resolvedColorProfileSchema>;

export const colorStackOverridesSchema = z.object({
  above: z.array(z.number().int()).optional(),
  below: z.array(z.number().int()).optional(),
});
export type ColorStackOverrides = z.infer<typeof colorStackOverridesSchema>;

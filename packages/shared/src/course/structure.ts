/**
 * The stored course structure (`courses.structure`, docs/course-layer.md §6;
 * research 08 §4.3).
 *
 * The stored shape is C0's v1 layer input (`CourseStructure`: `version`,
 * `id`, `orderMode`, `items`) with the whole 08 §4.3 item union — control
 * items with `LegProps`, and variation groups — so slice F never reshapes
 * the column. Groups are materialised into child courses (`variants.ts`,
 * course-layer.md §12). Not stored: `labelOffsets` (one source,
 * `course_controls`; readers fill them in), `extras` and C0's interim
 * file-authored `leg.path` / `pieces` / item `circleGaps` (the slice D split:
 * no `LegProps.path`; authored cuts become `controls.circle_gaps`, D1). Items
 * and legs are strict, so those keys are refused rather than dropped. A
 * structure without groups is a valid layer input as it stands.
 *
 * Site ids are generic: the column holds control UUIDs, the tRPC wire form
 * public control ids (`courseStructureSchemaOf(z.number().int())`).
 */

import { z } from "zod";
import { pathVertexSchema } from "../course-maps/schema.js";
import type { CourseItem, CourseStructure } from "./types.js";

const fractionGapSchema = z
  .object({
    from: z.number().min(0).max(1).describe("Where the gap begins, 0 to 1 along the leg"),
    to: z.number().min(0).max(1).describe("Where it ends, 0 to 1 along the leg"),
  })
  .refine((g) => g.from <= g.to, { message: "gap from > to" });

/**
 * 08 §4.3 `LegProps` over a site-id type (no `path`: bends are for marked
 * routes). `crossing.controlId` names a `crossing_point` site the leg runs
 * through (course-layer.md §10.3): a control UUID in the column, a public
 * id on the wire, like every site reference.
 */
export function legPropsSchemaOf<S extends z.ZodType<string | number>>(siteId: S) {
  return z.strictObject({
    style: z.enum(["line", "marked_route", "none"]).describe("How the leg is drawn; a line when left out").optional(),
    gaps: z.array(fractionGapSchema).describe("Openings in the line").optional(),
    corridor: z
      .object({
        widthM: z.number().positive().describe("Metres in the terrain"),
        edge: z.boolean().describe("Whether its sides are drawn"),
        whiteMm: z.number().min(0).describe("White along the sides, millimetres on paper"),
        whiteOpacity: z.number().min(0).max(1).describe("How much of the map the white covers, 0 to 1"),
      })
      .describe("A strip along a marked route that hides the map around it")
      .optional(),
    crossing: z
      .strictObject({
        controlId: siteId.describe("The crossing point"),
        section: z.boolean().describe("A stretch to follow instead of a point").optional(),
      })
      .describe("The leg passes a mandatory crossing point")
      .optional(),
    // Path vertices (F13, course-layer.md §10.1): handles are offsets; the sites stay corners.
    bends: z.array(pathVertexSchema).describe("Points the leg is drawn through, on the map's paper; y points north").optional(),
  });
}
/** The column's `LegProps`. */
export const legPropsSchema = legPropsSchemaOf(z.string().min(1));
export type LegProps = z.infer<typeof legPropsSchema>;
/** The tRPC wire form's `LegProps`: the crossing point by public id. */
export const wireLegPropsSchema = legPropsSchemaOf(z.number().int());
export type WireLegProps = z.infer<typeof wireLegPropsSchema>;

function controlItemSchemaOf<S extends z.ZodType<string | number>>(siteId: S) {
  return z.strictObject({
    kind: z.literal("control").describe("A control, start, finish or map exchange").optional(),
    siteId: siteId.describe("The control's id"),
    /** How the item is drawn; default the site's kind. */
    role: z.enum(["control", "start", "finish"]).describe("How it is drawn, when not by its own kind").optional(),
    /** The leg *into* this item. */
    leg: legPropsSchemaOf(siteId).describe("The leg that leads here").optional(),
    /** Hide this visit's number (08 §4.2; mirrored to `course_controls.number_hidden`). */
    numberHidden: z.boolean().describe("No number at this visit").optional(),
  });
}

function variationItemSchemaOf<S extends z.ZodType<string | number>>(siteId: S) {
  return z.strictObject({
    kind: z.literal("variation").describe("A place where the course divides"),
    id: z.string().min(1).describe("Any name, one per variation, such as v1"),
    /**
     * Alternatives hold controls only, so groups never nest. An alternative
     * may be empty — a straight leg (answer 5) — and since F7 all of them may
     * be (*Create variation here* saves A and B empty; the editor warns,
     * `VARIATION_ALL_EMPTY` in the checks).
     */
    alternatives: z
      .array(
        z.strictObject({
          label: z.string().min(1).describe("Its letter, such as A"),
          items: z.array(controlItemSchemaOf(siteId)).describe("Its controls in order; none is a straight leg"),
        }),
      )
      .min(2)
      .describe("The ways through"),
    /** Butterfly: the alternatives return to the anchor. */
    loop: z.boolean().describe("Butterfly: every way returns to the control before, and a runner takes them all").optional(),
  });
}

/**
 * The structure schema over a site-id type. Rule codes, reported as issue
 * messages: `VARIATION_OVERLAP` (two groups with no control between them),
 * `VARIATION_UNANCHORED` (a group first or last), `VARIATION_ID_DUPLICATE`,
 * `VARIATION_LABEL_DUPLICATE`.
 */
export function courseStructureSchemaOf<S extends z.ZodType<string | number>>(siteId: S) {
  const item = z.union([variationItemSchemaOf(siteId), controlItemSchemaOf(siteId)]);
  return z
    .strictObject({
      version: z.literal(1).describe("The format, always 1"),
      id: z.string().min(1).describe("As course.detail gives it; it is not used"),
      orderMode: z.enum(["ordered", "free_order"]).describe("Whether the controls are taken in order or freely"),
      items: z.array(item).describe("Controls and variations in order, from the start to the finish"),
      /** Manual number positions by site id; written to `course_controls`, never stored in the column. */
      labelOffsets: z
        .record(
          z.string(),
          z.object({
            dx: z.number().finite().describe("Millimetres to the right"),
            dy: z.number().finite().describe("Millimetres upwards"),
          }),
        )
        .describe("Where numbers were moved to, by the control's id; left out, they stay where they are")
        .optional(),
    })
    .superRefine((s, ctx) => variationRules(s.items as readonly ItemShape[], ctx));
}

/** What the group rules read of an item, whatever the site-id type. */
type ItemShape = { kind?: "control" | "variation"; id?: string; alternatives?: { label: string; items: unknown[] }[] };

function variationRules(items: readonly ItemShape[], ctx: z.RefinementCtx): void {
  const ids = new Set<string>();
  items.forEach((item, index) => {
    if (item.kind !== "variation") return;
    const path = ["items", index];
    if (index === 0 || index === items.length - 1) {
      ctx.addIssue({ code: "custom", message: "VARIATION_UNANCHORED", path });
    }
    if (items[index + 1]?.kind === "variation") {
      ctx.addIssue({ code: "custom", message: "VARIATION_OVERLAP", path });
    }
    const id = item.id ?? "";
    if (ids.has(id)) ctx.addIssue({ code: "custom", message: "VARIATION_ID_DUPLICATE", path });
    ids.add(id);
    const labels = (item.alternatives ?? []).map((a) => a.label);
    if (new Set(labels).size !== labels.length) {
      ctx.addIssue({ code: "custom", message: "VARIATION_LABEL_DUPLICATE", path });
    }
  });
}

const siteUuid = z.string().min(1);
export const controlItemSchema = controlItemSchemaOf(siteUuid);
export const variationItemSchema = variationItemSchemaOf(siteUuid);
export const courseItemSchema = z.union([variationItemSchema, controlItemSchema]);
/** The column's form: site ids are control UUIDs. */
export const courseStructureSchema = courseStructureSchemaOf(siteUuid);
/** The tRPC wire form: site ids are public control ids. */
export const courseStructureWireSchema = courseStructureSchemaOf(z.number().int());

export type StoredControlItem = z.infer<typeof controlItemSchema>;
export type StoredVariationItem = z.infer<typeof variationItemSchema>;
export type StoredCourseItem = z.infer<typeof courseItemSchema>;
export type StoredCourseStructure = z.infer<typeof courseStructureSchema>;
export type WireCourseStructure = z.infer<typeof courseStructureWireSchema>;

export function hasVariations(s: StoredCourseStructure): boolean {
  return s.items.some((item) => item.kind === "variation");
}

/**
 * A rule that needs the event's sites (08 §4.3): unknown sites, a group
 * spanning a map exchange, a crossing or map-issue point used as an item
 * (they are never items, slice F split), a leg crossing naming a site that
 * is not a crossing point (course-layer.md §6.1, §10.3).
 */
export interface StructureSiteIssue {
  code: "SITE_UNKNOWN" | "VARIATION_CROSSES_EXCHANGE" | "SITE_KIND_NOT_ITEM" | "CROSSING_KIND";
  siteId: string;
}

/** Site kinds that are never structure items: referenced by `LegProps.crossing`, or standing alone. */
export const NON_ITEM_SITE_KINDS: ReadonlySet<string> = new Set(["crossing_point", "map_issue"]);

/** Check a parsed structure against the event's site kinds (`controls.kind` by site id). */
export function structureSiteIssues(
  s: StoredCourseStructure,
  kindById: ReadonlyMap<string, string>,
): StructureSiteIssue[] {
  const issues: StructureSiteIssue[] = [];
  const crossings: string[] = [];
  const check = (item: StoredControlItem, inGroup: boolean) => {
    const kind = kindById.get(item.siteId);
    if (kind === undefined) issues.push({ code: "SITE_UNKNOWN", siteId: item.siteId });
    else if (NON_ITEM_SITE_KINDS.has(kind)) issues.push({ code: "SITE_KIND_NOT_ITEM", siteId: item.siteId });
    else if (inGroup && kind === "map_exchange") issues.push({ code: "VARIATION_CROSSES_EXCHANGE", siteId: item.siteId });
    if (item.leg?.crossing) crossings.push(item.leg.crossing.controlId);
  };
  for (const item of s.items) {
    if (item.kind === "variation") {
      for (const alt of item.alternatives) for (const c of alt.items) check(c, true);
    } else {
      check(item, false);
    }
  }
  for (const siteId of crossings) {
    const kind = kindById.get(siteId);
    if (kind === undefined) issues.push({ code: "SITE_UNKNOWN", siteId });
    else if (kind !== "crossing_point") issues.push({ code: "CROSSING_KIND", siteId });
  }
  return issues;
}

/** A linear structure (no groups) from a site sequence — `course.update { controlIds }` and the backfill. */
export function linearStructure(
  id: string,
  items: readonly CourseItem[],
  opts: { orderMode?: CourseStructure["orderMode"]; labelOffsets?: CourseStructure["labelOffsets"] } = {},
): CourseStructure {
  const out: CourseStructure = {
    version: 1,
    id,
    orderMode: opts.orderMode ?? "ordered",
    items: items.map((item) => ({ ...item })),
  };
  if (opts.labelOffsets && Object.keys(opts.labelOffsets).length > 0) out.labelOffsets = opts.labelOffsets;
  return out;
}

/** The control items in order: a group by its first alternative (08 §4.3: the root course's path). */
export function structureControlItems(s: StoredCourseStructure | CourseStructure): StoredControlItem[] {
  const out: StoredControlItem[] = [];
  for (const item of s.items as readonly StoredCourseItem[]) {
    if (item.kind === "variation") out.push(...item.alternatives[0].items);
    else out.push(item);
  }
  return out;
}

/**
 * One part of a course split by its map exchanges (course-layer.md §11;
 * 08 §4.3 "sections"): the inclusive index range `from … to` into the
 * sequence. The exchange ends part n and opens part n + 1, so it lies in both.
 */
export interface CourseSection {
  index: number;
  from: number;
  to: number;
}

/**
 * The parts of a sequence (items, sites, derived entries) split at the
 * entries `isExchange` names. No exchange → one part covering everything.
 */
export function sectionsOf<T>(items: readonly T[], isExchange: (item: T, i: number) => boolean): CourseSection[] {
  const out: CourseSection[] = [];
  let from = 0;
  items.forEach((item, i) => {
    if (!isExchange(item, i)) return;
    out.push({ index: out.length, from, to: i });
    from = i;
  });
  out.push({ index: out.length, from, to: items.length - 1 });
  return out;
}

/** The flat site sequence of `structureControlItems`. */
export function structureControlIds(s: StoredCourseStructure | CourseStructure): string[] {
  return structureControlItems(s).map((item) => item.siteId);
}

/** The id an item is named by in `differing`: the site for a control, the group id for a variation. */
function itemId(item: StoredCourseItem): string {
  return item.kind === "variation" ? item.id : item.siteId;
}

/**
 * The item ids that differ between two structures (the `CONFLICT` payload's
 * `differing`, course-layer.md §7): items outside the longest common
 * subsequence of the two item lists (compared whole, legs and gaps included),
 * plus the sites whose label offset changed. Sorted, unique.
 */
export function structureDiff(
  a: StoredCourseStructure | CourseStructure | null,
  b: StoredCourseStructure | CourseStructure | null,
): string[] {
  const ai = (a?.items ?? []) as readonly StoredCourseItem[];
  const bi = (b?.items ?? []) as readonly StoredCourseItem[];
  const ak = ai.map((item) => JSON.stringify(item));
  const bk = bi.map((item) => JSON.stringify(item));
  // LCS table over item keys.
  const n = ak.length;
  const m = bk.length;
  const t: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      t[i][j] = ak[i] === bk[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    }
  }
  const out = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && ak[i] === bk[j]) {
      i += 1;
      j += 1;
    } else if (j >= m || (i < n && t[i + 1][j] >= t[i][j + 1])) {
      out.add(itemId(ai[i]));
      i += 1;
    } else {
      out.add(itemId(bi[j]));
      j += 1;
    }
  }
  const ao = a?.labelOffsets ?? {};
  const bo = b?.labelOffsets ?? {};
  for (const key of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
    if (JSON.stringify(ao[key]) !== JSON.stringify(bo[key])) out.add(key);
  }
  return [...out].sort();
}

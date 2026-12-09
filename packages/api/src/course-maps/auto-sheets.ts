/**
 * Templates by key and auto sheets (docs/course-layout.md §5–§6; research
 * 08 §4.4, §4.6, 09 §5).
 *
 * - Every template carries `auto_key` (`templateAutoKey`); of the templates
 *   sharing a key one is the auto template (`is_extra = false`, at most one
 *   per key — the partial unique index `map_templates_one_auto_per_key`),
 *   the others are extra. `syncTemplateKey` keeps both after any write that
 *   may change a key; a key left without its auto template promotes one of
 *   its extras by decision (3) (`pickAutoTemplate`).
 * - `ensureAutoTemplate` returns the auto template of a key, creating it
 *   named after the key the first time a course or class needs it.
 * - `autoSheets` gives a course its first sheet and one own sheet per part
 *   of a course split by map exchanges (`section_index`, F5). It made class
 *   sheets (`course_maps.class_id`) until slice K's K14; it neither makes,
 *   changes nor deletes one now. `ensureAllControlsSheet` gives the event
 *   its all-controls sheet the same way.
 * - Since slice K's K7b every row made here has its own layout (`layout`,
 *   chosen by `newMapLayout` / `newSetterLayout` from the event's most
 *   common course layout), and a template only as its anchor: the auto
 *   template of the layout's key (`anchorFor`), which nothing of this
 *   image reads (research 11-layout-model §4 "the anchor rule").
 */

import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  course as courseLib,
  courseMapLayoutSchema,
  defaultTemplateSettings,
  getPaperDimensions,
  groupSites,
  isFlatRow,
  layoutTemplateSource,
  mapTemplateSettingsSchema,
  mostCommonLayout,
  nearestGroupIndex,
  newMapLayout,
  newSetterLayout,
  ownLayoutOfRow,
  paperOrientationSchema,
  paperSizeSchema,
  pickAutoTemplate,
  recalculatedLayout,
  setterSheetPropsSchema,
  templateAutoKey,
  templateKeyName,
  type CourseMapLayout,
  type CourseMapObject,
  type CourseMapOverrides,
  type MapTemplateSettings,
  type NewLayoutFit,
  type NewMapLayout,
  type PaperOrientation,
  type PaperSize,
  type SetterSheetProps,
  type TemplateKeyFields,
  layoutCourseEnds,
} from "@oxygen/shared";
import { Prisma as PrismaNS, type MapTemplate, type Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { nextObjectVersion } from "../course-objects.js";
import { publicControlId } from "../control-id.js";
import { carriesShowNames, readRowLayout, readRowLayoutOrWhy, writeFlatLayout } from "./flatten.js";
import { getBaseMapInfoOrNull } from "./map-source.js";

type Db = PrismaClient | Prisma.TransactionClient;

function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

/** Promote the auto template of a key that has none, by decision (3). */
async function promoteAuto(db: Db, eventId: bigint, autoKey: string): Promise<void> {
  const rows = await db.mapTemplate.findMany({
    where: { eventId, autoKey },
    select: { id: true, seq: true, isExtra: true, createdAt: true, _count: { select: { maps: true } } },
  });
  if (rows.length === 0 || rows.some((r) => !r.isExtra)) return;
  const id = pickAutoTemplate(rows.map((r) => ({ id: r.id, seq: r.seq, createdAt: r.createdAt, sheetCount: r._count.maps })));
  if (id) await db.mapTemplate.update({ where: { id }, data: { isExtra: false } });
}

/**
 * After a template write: its `auto_key` from its fields; when the key
 * changed (or the row is new) it is the auto template of the new key unless
 * that key already has one (then extra), and the key it left promotes one
 * of its extras. An unchanged key keeps `is_extra` as it is.
 */
export async function syncTemplateKey(db: Db, templateId: string): Promise<MapTemplate> {
  const row = await db.mapTemplate.findUniqueOrThrow({ where: { id: templateId } });
  const key = templateAutoKey(row);
  if (row.autoKey === key) return row;
  const other = await db.mapTemplate.findFirst({
    where: { eventId: row.eventId, autoKey: key, isExtra: false, id: { not: row.id } },
    select: { id: true },
  });
  const updated = await db.mapTemplate.update({ where: { id: row.id }, data: { autoKey: key, isExtra: other !== null } });
  if (row.autoKey && !row.isExtra) await promoteAuto(db, row.eventId, row.autoKey);
  return updated;
}

/** After a template is deleted: its key promotes one of its extras. */
export async function afterTemplateDeleted(db: Db, eventId: bigint, autoKey: string | null, wasExtra: boolean): Promise<void> {
  if (autoKey && !wasExtra) await promoteAuto(db, eventId, autoKey);
}

/** A free template name: `base`, `base (2)`, … (names are unique per event). */
export async function freeTemplateName(db: Db, eventId: bigint, base: string): Promise<string> {
  const taken = new Set(
    (await db.mapTemplate.findMany({ where: { eventId, name: { startsWith: base } }, select: { name: true } })).map((r) => r.name),
  );
  if (!taken.has(base)) return base;
  for (let i = 2; ; i += 1) if (!taken.has(`${base} (${i})`)) return `${base} (${i})`;
}

export interface KeySpec {
  paper: PaperSize;
  orientation: PaperOrientation;
  printScale: number;
  paperWidthMm?: number | null;
  paperHeightMm?: number | null;
}

function paperOf(spec: TemplateKeyFields) {
  return getPaperDimensions(
    paperSizeSchema.parse(spec.paper),
    paperOrientationSchema.parse(spec.orientation),
    spec.paper === "custom" ? { width: spec.paperWidthMm ?? 0, height: spec.paperHeightMm ?? 0 } : undefined,
  );
}

/**
 * The auto template of `spec`'s key, created when the key has none. A new
 * one is named after the key; it takes `seed`'s margin and appearance, and
 * — when `seed` has the same paper and orientation — its frame, block and
 * objects too (the same page at another scale).
 */
export async function ensureAutoTemplate(db: Db, eventId: bigint, spec: KeySpec, seed?: MapTemplate | null): Promise<{ template: MapTemplate; created: boolean }> {
  const key = templateAutoKey(spec);
  const existing = await db.mapTemplate.findFirst({ where: { eventId, autoKey: key, isExtra: false } });
  if (existing) return { template: existing, created: false };
  const seedSettings = seed ? mapTemplateSettingsSchema.safeParse(seed.settings) : null;
  const samePage = !!seed && seed.paper === spec.paper && seed.orientation === spec.orientation &&
    (spec.paper !== "custom" || (seed.paperWidthMm === spec.paperWidthMm && seed.paperHeightMm === spec.paperHeightMm));
  const settings: MapTemplateSettings =
    seedSettings?.success && samePage
      ? seedSettings.data
      : defaultTemplateSettings(paperOf(spec), seedSettings?.success ? seedSettings.data.printMarginMm : 3, seedSettings?.success ? seedSettings.data.appearance : undefined);
  const name = await freeTemplateName(db, eventId, templateKeyName(spec));
  // ON CONFLICT DO NOTHING (`skipDuplicates`): a concurrent writer that created the key's auto template
  // first leaves this insert a no-op instead of aborting the caller's transaction (a P2002 would).
  const inserted = await db.mapTemplate.createMany({
    data: {
      eventId,
      name,
      paper: spec.paper,
      paperWidthMm: spec.paper === "custom" ? spec.paperWidthMm ?? null : null,
      paperHeightMm: spec.paper === "custom" ? spec.paperHeightMm ?? null : null,
      orientation: spec.orientation,
      printScale: spec.printScale,
      settings: json(settings),
      objects: json(samePage && seed ? seed.objects : []),
      autoKey: key,
      isExtra: false,
      version: nextObjectVersion(),
    },
    skipDuplicates: true,
  });
  const template = await db.mapTemplate.findFirst({ where: { eventId, autoKey: key, isExtra: false } });
  if (!template) throw new TRPCError({ code: "CONFLICT", message: `Template "${name}" could not be created; try again` });
  return { template, created: inserted.count === 1 };
}

/**
 * The template most sheets use (the event's default look), or null. Setter
 * sheets (F10) do not count, and a template only setter sheets use is not
 * a candidate: their fitted A4 keys are not the event's look.
 */
async function busiestTemplate(db: Db, eventId: bigint): Promise<MapTemplate | null> {
  const [rows, setterOnly] = await Promise.all([
    db.mapTemplate.findMany({ where: { eventId }, include: { _count: { select: { maps: { where: { kind: { not: "setter" } } } } } } }),
    db.courseMap.findMany({ where: { eventId, kind: "setter", templateId: { not: null } }, select: { templateId: true }, distinct: ["templateId"] }),
  ]);
  const setterTemplates = new Set(setterOnly.map((r) => r.templateId));
  const candidates = rows.filter((r) => r._count.maps > 0 || !setterTemplates.has(r.id));
  const id = pickAutoTemplate(candidates.map((r) => ({ id: r.id, seq: r.seq, createdAt: r.createdAt, sheetCount: r._count.maps })));
  return candidates.find((r) => r.id === id) ?? null;
}

/**
 * The event's most common course layout (research 11-layout-model §7 Q8; `mostCommonLayout`), or null without a
 * course map: every own map of a live root course counts once, parts and second layouts included, whichever
 * form its row has (an older map as the layout it is read as). Old class rows and maps that cannot be read do not count.
 */
export async function commonCourseLayout(db: Db, eventId: bigint): Promise<NewMapLayout | null> {
  const rows = await db.courseMap.findMany({
    where: { eventId, kind: "course", classId: null, course: { removed: false, parentCourseId: null } },
    include: { template: true },
    orderBy: { seq: "asc" },
  });
  return mostCommonLayout(
    rows.flatMap((row) => {
      const read = readRowLayout(row);
      return typeof read === "string" ? [] : [{ seq: row.seq, layout: read.layout }];
    }),
  );
}

/** What a new layout must hold: the extent of `points` (map mm; (0, 0) is unplaced and left out) and the map's scale. */
async function fitOf(db: Db, eventId: bigint, points: ReadonlyArray<{ xpos: number; ypos: number }>): Promise<NewLayoutFit> {
  const mapInfo = await getBaseMapInfoOrNull(db, eventId);
  return { mapScale: mapInfo?.scale ?? null, extentMm: extentOf(points.filter(placed)) };
}

/**
 * The anchor of a row with its own layout (11 §4 "the anchor rule"): every row keeps a valid `template_id`
 * until the legacy columns go, which only an older image reads. It is the auto template of the layout's key,
 * made on first use with the busiest template's look (`ensureAutoTemplate`).
 */
export async function anchorFor(
  db: Db,
  eventId: bigint,
  layout: Pick<CourseMapLayout, "paper" | "orientation" | "printScale" | "paperWidthMm" | "paperHeightMm">,
): Promise<{ template: MapTemplate; created: boolean }> {
  const spec: KeySpec = { paper: layout.paper, orientation: layout.orientation, printScale: layout.printScale, paperWidthMm: layout.paperWidthMm ?? null, paperHeightMm: layout.paperHeightMm ?? null };
  return ensureAutoTemplate(db, eventId, spec, await busiestTemplate(db, eventId));
}

/**
 * The page a new map of the event gets (docs/course-layout.md §6 "A new map's layout"): the most common course
 * layout fitted to `points` (`newMapLayout`).
 */
export async function newMapPage(db: Db, eventId: bigint, points: ReadonlyArray<{ xpos: number; ypos: number }>): Promise<NewMapLayout> {
  return newMapLayout(await commonCourseLayout(db, eventId), await fitOf(db, eventId, points));
}

/** The page for a new map of `courseUuid`, or of every placed control (All controls) when null. */
export async function newMapPageFor(db: Db, eventId: bigint, courseUuid: string | null): Promise<NewMapLayout> {
  if (courseUuid === null) return newMapPage(db, eventId, await db.control.findMany({ where: { eventId, removed: false }, select: { xpos: true, ypos: true } }));
  const course = await db.course.findFirst({
    where: { id: courseUuid, eventId },
    include: { courseControls: { include: { control: { select: { xpos: true, ypos: true } } }, orderBy: { position: "asc" } } },
  });
  return newMapPage(db, eventId, course ? await fitSitesOf(db, course) : []);
}

/**
 * A page with `overrides` and `objects` on it, as a map's own layout: what a legacy row on that page would
 * resolve to (`ownLayoutOfRow`: one resolver), so a row made on a page prints what the legacy row printed.
 * `page` is a layout chosen for a new map or one of the event's templates, whose page and own symbol sizes are
 * taken and whose objects are not (a new map draws no template's furniture, 11 §7 Q6). Throws on input that
 * does not resolve to a layout a row may store.
 */
export function layoutOnPage(
  page: NewMapLayout | MapTemplate,
  kind: string,
  overrides: CourseMapOverrides | unknown = {},
  objects: readonly CourseMapObject[] | unknown = [],
): CourseMapLayout {
  const template = "settings" in page ? { ...page, objects: [] } : layoutTemplateSource(page);
  return courseMapLayoutSchema.parse(ownLayoutOfRow({ name: "", kind, props: {}, overrides, objects, layout: null, template }));
}

/**
 * What a course's first window fits: its controls — for a root with
 * variation groups every site any alternative visits, so the sheet its
 * variants share holds them all (08 §4.6; course-print.md §4.6).
 */
async function fitSitesOf(
  db: Db,
  c: { structure: unknown; courseControls: Array<{ control: { xpos: number; ypos: number } }> },
): Promise<Array<{ xpos: number; ypos: number }>> {
  const own = c.courseControls.map((cc) => cc.control);
  const parsed = c.structure ? courseLib.courseStructureSchema.safeParse(c.structure) : null;
  if (!parsed?.success || !courseLib.hasVariations(parsed.data)) return own;
  const ids = courseLib.structureSiteIds(parsed.data);
  return [...own, ...(await db.control.findMany({ where: { id: { in: ids } }, select: { xpos: true, ypos: true } }))];
}

/**
 * The parts of a course split by map exchanges (course-layer.md §11): its
 * placed exchange visits plus one. Unplaced sites (0, 0) are not drawn, so
 * they split nothing — as `deriveCourse`.
 */
export function partCountOf(controls: ReadonlyArray<{ xpos: number; ypos: number; kind: string }>): number {
  return 1 + controls.filter((c) => c.kind === "map_exchange" && (c.xpos !== 0 || c.ypos !== 0)).length;
}

export interface AutoSheetsResult {
  /** Public ids of the sheets created. */
  createdSheets: number[];
  /** Public ids of the templates created. */
  createdTemplates: number[];
  /** The course's own sheets (`class_id` null), in print order. */
  courseSheets: number[];
  /** The event's all-controls sheet when it was asked for (`allControls`), else null. */
  allControlsSheet: number | null;
}

/**
 * `layout.autoSheets { courseId }` (docs/course-layout.md §6; 08 §4.6, §6):
 *
 * 1. The course's maps. Without one, a first map is made with its own
 *    layout (`newMapLayout`: the event's most common course layout, its
 *    paper, orientation, scale, margin, frame and block — A4 portrait at
 *    the map's scale without one — turned when the course only fits the
 *    other way; no objects, no own sizes), its window centred on the
 *    course, the auto template of that layout's key as its anchor. When no
 *    map of the course has a template, each gets one: a map with its own
 *    layout the anchor of its key (its layout unwritten), an older map the
 *    new-map page with its own overrides and objects, stored as its layout
 *    in the same write. A course split by map exchanges
 *    (course-layer.md §11) has one own map per part: a part without a map
 *    of its `section_index` gets a copy of part 1's layout (11 §7 Q10; an
 *    older part 1 is stored as its own layout first), its objects under new
 *    ids, named `<course> · part n` (part 1 the course's name), its window
 *    centre NULL (centred on the part's controls), after the course's
 *    other maps. A map of a part that no longer exists is kept (it prints
 *    the whole course); a deleted part map comes back on the next call.
 *
 * There is no step 2 any more (slice K, K14): a class with a stored
 * `print_scale` or `sheet_template_id` gets no class sheet, and an old class
 * row is neither re-pointed, given a part row nor deleted here, whatever its
 * class does. Old class rows go when the user deletes them.
 *
 * Idempotent: a second call creates nothing.
 */
export async function autoSheets(db: Db, eventId: bigint, courseUuid: string): Promise<AutoSheetsResult> {
  const course = await db.course.findFirst({
    where: { id: courseUuid, eventId, removed: false },
    include: {
      courseControls: { include: { control: { select: { xpos: true, ypos: true, kind: true } } }, orderBy: { position: "asc" } },
    },
  });
  if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
  // A variant prints on its root's sheets (course-print.md §4.6, F8): it gets none of its own.
  if (course.parentCourseId) return autoSheets(db, eventId, course.parentCourseId);
  const createdSheets: number[] = [];
  const createdTemplates: number[] = [];
  const stamp = () => nextObjectVersion();

  // ─── 1. The course's own sheets ─────────────────────────
  const own = () =>
    db.courseMap.findMany({
      where: { eventId, courseId: courseUuid, classId: null, kind: "course" },
      include: { template: true },
      orderBy: [{ sortOrder: "asc" }, { seq: "asc" }],
    });
  const anchor = async (layout: CourseMapLayout): Promise<string> => {
    const ensured = await anchorFor(db, eventId, layout);
    if (ensured.created) createdTemplates.push(ensured.template.seq);
    return ensured.template.id;
  };
  let page: NewMapLayout | null = null;
  const newPage = async () => (page ??= newMapLayout(await commonCourseLayout(db, eventId), await fitOf(db, eventId, await fitSitesOf(db, course))));
  let sheets = await own();
  if (sheets.length === 0) {
    const layout = await newPage();
    const sheet = await db.courseMap.create({
      data: { eventId, courseId: courseUuid, templateId: await anchor(layout), layout: json(layout), name: course.name, kind: "course", version: stamp() },
    });
    createdSheets.push(sheet.seq);
    sheets = await own();
  } else if (!sheets.some((s) => s.template)) {
    // No sheet of the course has a template. One with its own layout lost its anchor (the template was deleted):
    // it gets the template of its key back, its layout unwritten. An older one has nothing to be read from: it
    // gets the new-map page with its own overrides and objects, stored as its layout in the same write, so no
    // write leaves a row that is read from a template. A row that does not parse is left as it is.
    for (const s of sheets) {
      if (isFlatRow(s)) {
        const stored = courseMapLayoutSchema.safeParse(s.layout);
        if (stored.success) await db.courseMap.update({ where: { id: s.id }, data: { templateId: await anchor(stored.data), version: stamp() } });
        continue;
      }
      let layout: CourseMapLayout;
      try {
        layout = layoutOnPage(await newPage(), s.kind, s.overrides, s.objects);
      } catch {
        continue;
      }
      await db.courseMap.update({ where: { id: s.id }, data: { templateId: await anchor(layout), layout: json(layout), version: stamp() } });
    }
    sheets = await own();
  }
  // Parts (course-layer.md §11): one per placed map exchange of the course, plus one — as the layer splits it.
  const parts = partCountOf(course.courseControls.map((cc) => cc.control));
  if (parts >= 2) {
    const has = new Set(sheets.map((s) => s.sectionIndex));
    const missing = Array.from({ length: parts }, (_, part) => part).filter((part) => !has.has(part));
    if (missing.length > 0) {
      // A new part copies part 1 (11 §7 Q10): the course's first map of part 1 that can be read, else its first
      // that can. An older one is stored as its own layout first, as *Add a second layout* does, so the copy
      // is whole and both print alike (this row's choice; the other reading, the page alone, is on a card to
      // the user). Without any: the new-map page.
      const readable = sheets.flatMap((s) => {
        const read = readRowLayout(s);
        return typeof read === "string" ? [] : [{ row: s, layout: read.layout }];
      });
      const source = readable.find((r) => r.row.sectionIndex === 0) ?? readable[0];
      let layout: CourseMapLayout;
      let templateId: string;
      if (source) {
        layout = source.layout;
        if (!isFlatRow(source.row)) {
          // Under the row's lock and read again: a save may have landed since the list was read.
          await db.$queryRaw`SELECT "id" FROM "oxygen"."course_maps" WHERE "id" = ${source.row.id}::uuid FOR UPDATE`;
          const now = await db.courseMap.findUniqueOrThrow({ where: { id: source.row.id }, include: { template: true } });
          const read = readRowLayout(now);
          if (typeof read === "string") throw new TRPCError({ code: "CONFLICT", message: `Map "${now.name}" changed while its parts were made; try again` });
          layout = read.layout;
          if (!isFlatRow(now)) await writeFlatLayout(db, now, layout);
        }
        templateId = source.row.templateId ?? (await anchor(layout));
      } else {
        layout = await newPage();
        templateId = await anchor(layout);
      }
      let sortOrder = Math.max(-1, ...sheets.map((s) => s.sortOrder));
      for (const part of missing) {
        sortOrder += 1;
        const sheet = await db.courseMap.create({
          data: {
            eventId,
            courseId: courseUuid,
            templateId,
            layout: json({ ...layout, objects: layout.objects.map((o) => ({ ...o, id: randomUUID() })) }),
            name: part === 0 ? course.name : `${course.name} · part ${part + 1}`,
            kind: "course",
            sectionIndex: part,
            sortOrder,
            version: stamp(),
          },
        });
        createdSheets.push(sheet.seq);
      }
      sheets = await own();
    }
  }

  return { createdSheets, createdTemplates, courseSheets: sheets.map((s) => s.seq), allControlsSheet: null };
}

/**
 * `layout.autoSheets { allControls: true }` (docs/course-layout.md §6): the
 * event's one all-controls map (`kind = 'all_controls'`, named "All
 * controls", window centre null = centred on the controls), made with its
 * own layout: the most common course layout fitted to every placed control
 * (`newMapPageFor`), the auto template of its key as its anchor. One without
 * a template gets one as a course's map does (`autoSheets` step 1).
 * Idempotent.
 */
export async function ensureAllControlsSheet(
  db: Db,
  eventId: bigint,
): Promise<{ sheet: number; createdSheet: boolean; createdTemplate: number | null }> {
  const existing = await db.courseMap.findFirst({ where: { eventId, kind: "all_controls" }, include: { template: true } });
  if (existing?.templateId) return { sheet: existing.seq, createdSheet: false, createdTemplate: null };
  const untouched = { sheet: existing?.seq ?? 0, createdSheet: false, createdTemplate: null };
  // A row with its own layout that lost its anchor gets the template of its key back; its layout is not written.
  if (existing && isFlatRow(existing)) {
    const stored = courseMapLayoutSchema.safeParse(existing.layout);
    if (!stored.success) return untouched;
    const ensured = await anchorFor(db, eventId, stored.data);
    await db.courseMap.update({ where: { id: existing.id }, data: { templateId: ensured.template.id, version: nextObjectVersion() } });
    return { ...untouched, createdTemplate: ensured.created ? ensured.template.seq : null };
  }
  const page = await newMapPageFor(db, eventId, null);
  if (existing) {
    // An older row without a template: the new-map page with its own overrides and objects, stored in the same write.
    let layout: CourseMapLayout;
    try {
      layout = layoutOnPage(page, existing.kind, existing.overrides, existing.objects);
    } catch {
      return untouched;
    }
    const ensured = await anchorFor(db, eventId, layout);
    await db.courseMap.update({ where: { id: existing.id }, data: { templateId: ensured.template.id, layout: json(layout), version: nextObjectVersion() } });
    return { ...untouched, createdTemplate: ensured.created ? ensured.template.seq : null };
  }
  const ensured = await anchorFor(db, eventId, page);
  const last = await db.courseMap.findFirst({ where: { eventId, courseId: null }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
  const row = await db.courseMap.create({
    data: {
      eventId,
      kind: "all_controls",
      name: "All controls",
      templateId: ensured.template.id,
      layout: json(page),
      sortOrder: (last?.sortOrder ?? -1) + 1,
      version: nextObjectVersion(),
    },
  });
  return { sheet: row.seq, createdSheet: true, createdTemplate: ensured.created ? ensured.template.seq : null };
}

// ─── Setter maps and the recalculation (docs/course-layout.md §6, §8; F10) ──

/** `groups` of `layout.setterMaps`: at most this many setter maps per scope. */
export const MAX_SETTER_GROUPS = 20;

type SiteRow = { id: string; seq: number; codes: string; xpos: number; ypos: number };

const placed = (c: { xpos: number; ypos: number }) => c.xpos !== 0 || c.ypos !== 0;

function extentOf(points: ReadonlyArray<{ xpos: number; ypos: number }>): { width: number; height: number } {
  if (points.length === 0) return { width: 0, height: 0 };
  const xs = points.map((p) => p.xpos), ys = points.map((p) => p.ypos);
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/**
 * The sites a setter visits in a scope (§8): event-wide every placed site;
 * for a course its placed start, controls and finish (the one sequence
 * rule, `layoutCourseEnds`) and the crossing points its legs run through —
 * and, in both scopes, the event's map-issue points (702 belongs to no
 * course and is what a setter fixes on the way).
 */
async function setterScopeSites(db: Db, eventId: bigint, courseUuid: string | null): Promise<SiteRow[]> {
  const controls = await db.control.findMany({ where: { eventId, removed: false } });
  if (courseUuid === null) return controls.filter(placed);
  const c = await db.course.findFirst({
    where: { id: courseUuid, eventId, removed: false },
    include: { courseControls: { orderBy: { position: "asc" }, select: { controlId: true } } },
  });
  if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
  const ids = new Set(c.courseControls.map((cc) => cc.controlId));
  const all = controls.map((r) => ({ ...r, name: r.name ?? "" }));
  const ends = layoutCourseEnds(c, c.courseControls.map((cc) => cc.controlId), all);
  if (ends.start) ids.add(ends.start.id);
  if (ends.finish) ids.add(ends.finish.id);
  const parsed = c.structure ? courseLib.courseStructureSchema.safeParse(c.structure) : null;
  if (parsed?.success) {
    for (const item of courseLib.structureControlItems(parsed.data)) {
      const crossing = item.leg?.crossing?.controlId;
      if (crossing) ids.add(crossing);
    }
  }
  return controls.filter((r) => placed(r) && (ids.has(r.id) || r.kind === "map_issue"));
}

export interface SetterMapsResult {
  /** The setter sheets written, by setter number: seq, number, the group's public control ids (control-id.ts). */
  sheets: Array<{ seq: number; setter: number; controls: number[] }>;
  createdTemplates: number[];
}

/**
 * `layout.setterMaps { courseId?, groups }` (docs/course-layout.md §8; 08
 * §4.6, §6): the scope's setter sheets replaced by `groups` new ones — the
 * scope's sites (`setterScopeSites`) in deterministic k-means groups
 * (`groupSites`, west → east), one `kind = 'setter'` row per group with its
 * own layout (`newSetterLayout`: A4 at the largest standard scale that holds
 * the group, the most common course layout's orientation tried first and its
 * margin kept, 5 mm description cells, no objects), the auto template of
 * that layout's key as its anchor (`anchorFor`), window centre NULL (centred
 * on the group), `props { setter, controlIds }`, named `Setter n` (event) /
 * `<course> · Setter n` (English, as *All controls*), after the scope's
 * other sheets. `props.controlNames` is set when any replaced sheet had Show
 * names (a legacy row's `overrides.controlNames`, a flat row's
 * `props.controlNames`, K4a).
 */
export async function setterMaps(db: Db, eventId: bigint, opts: { courseUuid: string | null; groups: number }): Promise<SetterMapsResult> {
  const course = opts.courseUuid === null ? null : await db.course.findFirst({ where: { id: opts.courseUuid, eventId, removed: false }, select: { id: true, name: true } });
  if (opts.courseUuid !== null && !course) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
  const sites = await setterScopeSites(db, eventId, opts.courseUuid);
  if (sites.length === 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No placed controls to group into setter maps" });
  const most = Math.min(MAX_SETTER_GROUPS, sites.length);
  if (opts.groups < 1 || opts.groups > most) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `Choose 1–${most} setter maps for ${sites.length} controls` });
  }
  // "Show names" survives a regeneration (docs/course-layout.md §8): on when any replaced sheet had it.
  const replaced = await db.courseMap.findMany({ where: { eventId, kind: "setter", courseId: opts.courseUuid }, select: { kind: true, overrides: true, props: true, layout: true } });
  // Read by the row's form (K4a): a flat row keeps it in `props`, a legacy row in `overrides`.
  const controlNames = replaced.some((r) => (isFlatRow(r) ? setterSheetPropsSchema.safeParse(r.props).data?.controlNames === true : carriesShowNames(r)));
  await db.courseMap.deleteMany({ where: { eventId, kind: "setter", courseId: opts.courseUuid } });
  const groups = groupSites(sites.map((s) => ({ ...s, x: s.xpos, y: s.ypos })), opts.groups);
  const common = await commonCourseLayout(db, eventId);
  const last = await db.courseMap.findFirst({ where: { eventId, courseId: opts.courseUuid }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
  const out: SetterMapsResult = { sheets: [], createdTemplates: [] };
  for (const [i, group] of groups.entries()) {
    const layout = newSetterLayout(common, await fitOf(db, eventId, group));
    const anchor = await anchorFor(db, eventId, layout);
    if (anchor.created) out.createdTemplates.push(anchor.template.seq);
    const setter = i + 1;
    const props: SetterSheetProps = { setter, controlIds: group.map((s) => s.id), ...(controlNames ? { controlNames: true } : {}) };
    const row = await db.courseMap.create({
      data: {
        eventId,
        courseId: opts.courseUuid,
        kind: "setter",
        name: course ? `${course.name} · Setter ${setter}` : `Setter ${setter}`,
        templateId: anchor.template.id,
        layout: json(layout),
        props: json(props),
        sortOrder: (last?.sortOrder ?? -1) + setter,
        version: nextObjectVersion(),
      },
    });
    out.sheets.push({ seq: row.seq, setter, controls: group.map((s) => publicControlId(s)) });
  }
  return out;
}

export interface RecalculatedSheet {
  seq: number;
  version: string;
  /**
   * The map's template (its seq): the anchor it had, null when that template is gone. A recalculation refits
   * the map's own layout and neither re-points nor makes a template (`createdTemplate` is always null; the
   * field stays for callers of the earlier shape).
   */
  templateSeq: number | null;
  createdTemplate: number | null;
}

/**
 * `layout.recalculateSheet { sheet }` (docs/course-layout.md §6, §8; 08
 * §4.6 "can be recalculated; moved items stay fixed until recalculated"):
 * an all-controls or setter map refitted in its own layout
 * (`recalculatedLayout`) to its sites — every placed control of the event,
 * or the setter's group: scale and orientation on its own paper and margin,
 * the block on the page's standard spot (`visible` and the cell size stay),
 * the window centred. Its `template_id` and legacy columns are not written
 * and no template is made. Other kinds: BAD_REQUEST.
 *
 * An older map (a legacy row) is read as its own layout first and stored
 * refitted in the same write (slice K, K7b): it is the map's own layout
 * after, its template's objects and sizes with it, as any first write of an
 * older map; Show names of a setter map moves to `props`. One that has no
 * template, or whose stored values do not read, is refused
 * (PRECONDITION_FAILED) and not written.
 */
export async function recalculateSheet(db: Db, eventId: bigint, seq: number): Promise<RecalculatedSheet> {
  // The row's form (flat or legacy) decides what is read: read it under the row lock.
  await db.$queryRaw`SELECT "id" FROM "oxygen"."course_maps" WHERE "event_id" = ${eventId} AND "seq" = ${seq} FOR UPDATE`;
  const row = await db.courseMap.findFirst({ where: { eventId, seq }, include: { template: true } });
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Course map not found" });
  if (row.kind !== "all_controls" && row.kind !== "setter") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Only the all-controls sheet and setter maps are recalculated" });
  }
  const read = readRowLayoutOrWhy(row);
  if (read === "noLayout") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Map "${row.name}" has no layout to recalculate; open it in Layout mode first` });
  }
  if ("unreadable" in read) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Map "${row.name}" cannot be read (${read.unreadable}), so it is not recalculated` });
  }
  const controls = await db.control.findMany({ where: { eventId, removed: false }, select: { id: true, xpos: true, ypos: true } });
  const group = row.kind === "setter" ? new Set(setterSheetPropsSchema.safeParse(row.props).data?.controlIds ?? []) : null;
  const sites = controls.filter((c) => placed(c) && (!group || group.has(c.id)));
  const mapInfo = await getBaseMapInfoOrNull(db, eventId);
  const layout = courseMapLayoutSchema.parse(recalculatedLayout(read.layout, extentOf(sites), mapInfo?.scale ?? 10000));
  const version = nextObjectVersion();
  await db.courseMap.update({
    where: { id: row.id },
    data: {
      layout: json(layout),
      windowCenter: PrismaNS.DbNull,
      // Show names of an older setter map lives in `overrides`; a map with its own layout keeps it in `props` (K4a).
      ...(carriesShowNames(row) ? { props: json({ ...(row.props as object), controlNames: true }) } : {}),
      version,
    },
  });
  return { seq: row.seq, version: version.toString(), templateSeq: row.template?.seq ?? null, createdTemplate: null };
}

/**
 * `layout.moveToSetter { controlId, sheet }` (docs/course-layout.md §8; 08
 * §4.6 "a manual 'move to next setter' click"): the control leaves the
 * setter sheet of `sheet`'s scope that holds it and joins `sheet`. Both
 * rows get a new version; windows are untouched (moved items stay fixed
 * until *Recalculate*). The same sheet is a no-op; a control in none of the
 * scope's setter maps is BAD_REQUEST.
 */
export async function moveToSetter(
  db: Db,
  eventId: bigint,
  opts: { controlId: number; sheetSeq: number },
): Promise<{ from: number; to: number; sheets: Array<{ seq: number; version: string }> }> {
  const target = await db.courseMap.findFirst({ where: { eventId, seq: opts.sheetSeq, kind: "setter" } });
  if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Setter map not found" });
  // The public id (first code, else seq; control-id.ts), as every control-facing endpoint.
  const control = (await db.control.findMany({ where: { eventId, removed: false }, select: { id: true, codes: true, seq: true } }))
    .find((c) => publicControlId(c) === opts.controlId);
  if (!control) throw new TRPCError({ code: "NOT_FOUND", message: "Control not found" });
  // One mover at a time over the event's setter rows: two `props` read, changed and written.
  await db.$queryRaw`SELECT "id" FROM "oxygen"."course_maps" WHERE "event_id" = ${eventId} AND "kind" = 'setter' FOR UPDATE`;
  const scope = await db.courseMap.findMany({ where: { eventId, kind: "setter", courseId: target.courseId } });
  const propsOf = (r: { props: unknown }): SetterSheetProps => setterSheetPropsSchema.safeParse(r.props).data ?? { setter: 1, controlIds: [] };
  const from = scope.find((r) => propsOf(r).controlIds.includes(control.id));
  if (!from) throw new TRPCError({ code: "BAD_REQUEST", message: "The control is in none of these setter maps" });
  const to = scope.find((r) => r.id === target.id) ?? target;
  if (from.id === to.id) return { from: from.seq, to: to.seq, sheets: [{ seq: to.seq, version: to.version.toString() }] };
  const fromProps = propsOf(from), toProps = propsOf(to);
  const v1 = nextObjectVersion(), v2 = nextObjectVersion();
  await db.courseMap.update({ where: { id: from.id }, data: { props: json({ ...fromProps, controlIds: fromProps.controlIds.filter((id) => id !== control.id) }), version: v1 } });
  await db.courseMap.update({ where: { id: to.id }, data: { props: json({ ...toProps, controlIds: [...toProps.controlIds, control.id] }), version: v2 } });
  return { from: from.seq, to: to.seq, sheets: [{ seq: from.seq, version: v1.toString() }, { seq: to.seq, version: v2.toString() }] };
}

/** A scope with setter maps and the sites of it that are in none of its groups (CRS-002). */
export interface SetterUnassigned {
  /** The course's uuid; null = the event scope. */
  courseUuid: string | null;
  sites: SiteRow[];
}

/**
 * The scopes with setter maps whose sites (`setterScopeSites`) are not all in a group (docs/course-layout.md §8
 * "Controls added after generation"): `setterMaps` writes the groups once, so a control created or added to a
 * course afterwards is in none and no setter map would print it. Scopes with nothing missing, and scopes without
 * setter maps, are absent. `opts.courseUuid` (null = the event scope) limits the check to one scope.
 */
export async function setterUnassigned(db: Db, eventId: bigint, opts: { courseUuid?: string | null } = {}): Promise<SetterUnassigned[]> {
  const rows = await db.courseMap.findMany({ where: {
      eventId,
      kind: "setter",
      ...(opts.courseUuid !== undefined ? { courseId: opts.courseUuid } : {}),
      // A removed course's setter maps report nothing (course.delete only soft-deletes; `setterScopeSites` would throw).
      OR: [{ courseId: null }, { course: { removed: false } }],
    },
    select: { courseId: true, props: true },
  });
  const grouped = new Map<string | null, Set<string>>();
  for (const r of rows) {
    const set = grouped.get(r.courseId) ?? new Set<string>();
    for (const id of setterSheetPropsSchema.safeParse(r.props).data?.controlIds ?? []) set.add(id);
    grouped.set(r.courseId, set);
  }
  const out: SetterUnassigned[] = [];
  for (const [courseUuid, members] of grouped) {
    const sites = (await setterScopeSites(db, eventId, courseUuid)).filter((s) => !members.has(s.id));
    if (sites.length > 0) out.push({ courseUuid, sites: sites.sort((a, b) => publicControlId(a) - publicControlId(b)) });
  }
  return out;
}

export interface AdoptedSetters {
  sheets: Array<{ seq: number; version: string; added: number[] }>;
}

/**
 * `layout.adoptToSetters { courseId? }` (CRS-002, docs/course-layout.md §8): each of the scope's sites that is in no
 * setter map joins the setter map whose group centroid is nearest (`nearestGroupIndex`; a tie goes to the lower
 * setter number). Same lock as `moveToSetter`; changed rows get a new version, windows stay until *Recalculate*.
 */
export async function adoptToSetters(db: Db, eventId: bigint, opts: { courseUuid: string | null }): Promise<AdoptedSetters> {
  await db.$queryRaw`SELECT "id" FROM "oxygen"."course_maps" WHERE "event_id" = ${eventId} AND "kind" = 'setter' FOR UPDATE`;
  const [missing] = await setterUnassigned(db, eventId, { courseUuid: opts.courseUuid });
  if (!missing) return { sheets: [] };
  const scope = (await db.courseMap.findMany({ where: { eventId, kind: "setter", courseId: opts.courseUuid } }))
    .flatMap((r) => {
      // A row whose props do not parse is left alone, not rewritten.
      const props = setterSheetPropsSchema.safeParse(r.props).data;
      return props ? [{ row: r, props }] : [];
    })
    .sort((a, b) => a.props.setter - b.props.setter || a.row.seq - b.row.seq);
  // No setter map of the scope parses: there is nothing to add the controls to.
  if (scope.length === 0) return { sheets: [] };
  const controls = new Map((await db.control.findMany({ where: { eventId, removed: false } })).map((c) => [c.id, c]));
  const groups = scope.map((g) => g.props.controlIds.flatMap((id) => (controls.has(id) && placed(controls.get(id)!) ? [{ x: controls.get(id)!.xpos, y: controls.get(id)!.ypos }] : [])));
  const added = scope.map(() => [] as SiteRow[]);
  for (const site of missing.sites) {
    const i = nearestGroupIndex({ x: site.xpos, y: site.ypos }, groups);
    added[i].push(site);
    groups[i].push({ x: site.xpos, y: site.ypos });
  }
  const out: AdoptedSetters = { sheets: [] };
  for (const [i, g] of scope.entries()) {
    if (added[i].length === 0) continue;
    const version = nextObjectVersion();
    await db.courseMap.update({ where: { id: g.row.id }, data: { props: json({ ...g.props, controlIds: [...g.props.controlIds, ...added[i].map((s) => s.id)] }), version } });
    out.sheets.push({ seq: g.row.seq, version: version.toString(), added: added[i].map((s) => publicControlId(s)) });
  }
  return out;
}

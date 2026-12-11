/**
 * Templates by key and auto sheets (docs/course-layout.md §5–§6; research
 * 08 §4.4, §4.6, 09 §5).
 *
 * - Every template carries `auto_key` (`templateAutoKey`); of the templates
 *   sharing a key one is the auto template (`is_extra = false`, at most one
 *   per key — the partial unique index `map_templates_one_auto_per_key`),
 *   the others are extra. No procedure writes a template's fields any more
 *   (the event's template procedures went with slice K's K17a; a box's
 *   mirror, a lease import and a restore copy rows whole), so a key
 *   never changes; `ensureAutoTemplate` and `busiestTemplate` read it.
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
  assignControls,
  course as courseLib,
  courseMapLayoutSchema,
  defaultTemplateSettings,
  getPaperDimensions,
  groupSites,
  isFlatRow,
  isFrozenMapRow,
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
} from "@oxygen/shared";
import { Prisma as PrismaNS, type MapTemplate, type Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { nextObjectVersion } from "../course-objects.js";
import { publicControlId } from "../control-id.js";
import { carriesShowNames, readRowLayout, readRowLayoutOrWhy, writeFlatLayout } from "./flatten.js";
import { frozenRow } from "./frozen-row.js";
import { byPublicId } from "./label-offsets.js";
import { getBaseMapInfoOrNull } from "./map-source.js";

type Db = PrismaClient | Prisma.TransactionClient;

function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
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
      // is whole and both print alike (the user's pick, 2026-12-09, against copying the page alone). Without
      // any: the new-map page.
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
          const now = await db.courseMap.findUnique({ where: { id: source.row.id }, include: { template: true } });
          const read = now ? readRowLayout(now) : "noLayout";
          if (!now || typeof read === "string") throw new TRPCError({ code: "CONFLICT", message: `Map "${source.row.name}" changed while its parts were made; try again` });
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

/** `groups` of `layout.setterMaps`: at most this many setter maps of an event. */
export const MAX_SETTER_GROUPS = 20;
/** The most controls one move of `layout.assignToSetters` names: far above any event's controls, and a bound on the input. */
export const MAX_ASSIGNED_CONTROLS = 2000;

type SiteRow = { id: string; seq: number; codes: string; xpos: number; ypos: number };

const placed = (c: { xpos: number; ypos: number }) => c.xpos !== 0 || c.ypos !== 0;

function extentOf(points: ReadonlyArray<{ xpos: number; ypos: number }>): { width: number; height: number } {
  if (points.length === 0) return { width: 0, height: 0 };
  const xs = points.map((p) => p.xpos), ys = points.map((p) => p.ypos);
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/**
 * The sites the event's setters visit (§8): every placed site of the event, its map-issue points included (702
 * belongs to no course and is what a setter fixes on the way). Setter maps are the event's only (slice K, K11):
 * until then a course scope took that course's sites alone.
 */
async function setterEventSites(db: Db, eventId: bigint): Promise<SiteRow[]> {
  return (await db.control.findMany({ where: { eventId, removed: false } })).filter(placed);
}

/**
 * One generator or mover at a time over the event's setter maps. First the event's own lock (a transaction's
 * advisory lock, released at commit or rollback): it holds while the event has no setter row, so two first
 * Generates run one after the other, and whoever waited reads the rows the other wrote. Then the event's setter
 * rows (`course_id` NULL) in seq order, which the writers of one row wait for (`saveLayout`, `update`). An old
 * setter map of one course is not one of them.
 */
async function lockEventSetterRows(db: Db, eventId: bigint): Promise<void> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`setter-maps:${eventId}`}))`;
  await db.$queryRaw`SELECT "id" FROM "oxygen"."course_maps" WHERE "event_id" = ${eventId} AND "kind" = 'setter' AND "course_id" IS NULL ORDER BY "seq" FOR UPDATE`;
}

export interface SetterMapsResult {
  /** The setter sheets written, by setter number: seq, number, the group's public control ids (control-id.ts). */
  sheets: Array<{ seq: number; setter: number; controls: number[] }>;
  createdTemplates: number[];
}

/**
 * `layout.setterMaps { groups }` (docs/course-layout.md §8; 08 §4.6, §6): the event's setter sheets replaced by
 * `groups` new ones — the event's sites (`setterEventSites`) in deterministic k-means groups (`groupSites`,
 * west → east), one `kind = 'setter'` row per group with its own layout (`newSetterLayout`: A4 at the largest
 * standard scale that holds the group, the most common course layout's orientation tried first and its margin
 * kept, 5 mm description cells in a block that is shown whatever the courses' maps do with theirs, no objects),
 * the auto template of that layout's key as its anchor (`anchorFor`), window centre NULL (centred on the
 * group), `props { setter, controlIds }`, named `Setter n` (English, as *All controls*), after the event's
 * other sheets without a course. `props.controlNames` is set when any replaced sheet had Show names (a legacy
 * row's `overrides.controlNames`, a flat row's `props.controlNames`, K4a).
 *
 * It takes no course (slice K, K11): an old setter map of one course (`course_id` set) is neither read nor
 * replaced.
 */
export async function setterMaps(db: Db, eventId: bigint, opts: { groups: number }): Promise<SetterMapsResult> {
  const sites = await setterEventSites(db, eventId);
  if (sites.length === 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No placed controls to group into setter maps" });
  const most = Math.min(MAX_SETTER_GROUPS, sites.length);
  if (opts.groups < 1 || opts.groups > most) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `Choose 1–${most} setter maps for ${sites.length} controls` });
  }
  await lockEventSetterRows(db, eventId);
  // "Show names" survives a regeneration (docs/course-layout.md §8): on when any replaced sheet had it.
  const replaced = await db.courseMap.findMany({ where: { eventId, kind: "setter", courseId: null }, select: { kind: true, overrides: true, props: true, layout: true } });
  // Read by the row's form (K4a): a flat row keeps it in `props`, a legacy row in `overrides`.
  const controlNames = replaced.some((r) => (isFlatRow(r) ? setterSheetPropsSchema.safeParse(r.props).data?.controlNames === true : carriesShowNames(r)));
  await db.courseMap.deleteMany({ where: { eventId, kind: "setter", courseId: null } });
  const groups = groupSites(sites.map((s) => ({ ...s, x: s.xpos, y: s.ypos })), opts.groups);
  const common = await commonCourseLayout(db, eventId);
  const last = await db.courseMap.findFirst({ where: { eventId, courseId: null }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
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
        courseId: null,
        kind: "setter",
        name: `Setter ${setter}`,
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
   * the map's own layout and neither re-points nor makes a template.
   */
  templateSeq: number | null;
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
 * (PRECONDITION_FAILED) and not written. So is an old setter map of one
 * course (K11, §8): it is printed or deleted, not changed.
 */
export async function recalculateSheet(db: Db, eventId: bigint, seq: number): Promise<RecalculatedSheet> {
  // The row's form (flat or legacy) decides what is read: read it under the row lock.
  await db.$queryRaw`SELECT "id" FROM "oxygen"."course_maps" WHERE "event_id" = ${eventId} AND "seq" = ${seq} FOR UPDATE`;
  const row = await db.courseMap.findFirst({ where: { eventId, seq }, include: { template: true } });
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Course map not found" });
  if (row.kind !== "all_controls" && row.kind !== "setter") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Only the all-controls sheet and setter maps are recalculated" });
  }
  if (isFrozenMapRow(row)) throw frozenRow(row);
  const read = readRowLayoutOrWhy(row);
  if (read === "noLayout") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Map "${row.name}" has no template and so no layout to recalculate; ${row.kind === "all_controls" ? "export All controls to give it one" : "delete it and make it again"}` });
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
  return { seq: row.seq, version: version.toString(), templateSeq: row.template?.seq ?? null };
}

/** One move of `layout.assignToSetters`: the controls (public ids) that join `sheet` (a setter map's seq), or no setter map (`null`). */
export interface SetterMove {
  sheet: number | null;
  controls: readonly number[];
}

export interface AssignedToSetters {
  /** The rows written, by seq, each with its new version. A row whose group did not change is not written and not here. */
  sheets: Array<{ seq: number; version: string }>;
  /** Each control that changed map, in the order named: where it was (the first map by seq, other than the one it joins, that held it; `null` = none) and where it is. */
  moved: Array<{ controlId: number; from: number | null; to: number | null }>;
  /** The ids named that are no control of the event (unknown, or removed), in the order named. */
  skipped: number[];
}

/** What a mover reads under the event's setter lock: the event's controls by public id and its setter rows by seq. */
interface SetterState {
  control: (publicId: number) => { id: string; seq: number; codes: string } | undefined;
  /** The event's setter rows by seq with their group as read; `props` null = the stored value does not read. `stored`: the value as it is in the row. */
  rows: Array<{ id: string; seq: number; name: string; version: bigint; props: SetterSheetProps | null; stored: object }>;
}

/**
 * The movers' common start (§8 "Assign to setter maps", "The locks"): the sheets named are checked before any
 * lock (nothing writes the ids that make a row frozen, and an old setter map of one course is then never
 * locked here), the event's setter lock is taken, and the controls and the event's setter rows are read under
 * it. A sheet named must be one of the event's setter maps, still there under the lock (a Regenerate this call
 * waited for has replaced the rows it named: NOT_FOUND), and its stored group must read (PRECONDITION_FAILED:
 * a fallback group written over it would lose its Show names and moved numbers).
 */
async function lockedSetterState(db: Db, eventId: bigint, sheetSeqs: readonly number[]): Promise<SetterState> {
  const named = await db.courseMap.findMany({ where: { eventId, seq: { in: [...sheetSeqs] }, kind: "setter" }, select: { id: true, seq: true, kind: true, courseId: true, classId: true } });
  for (const seq of sheetSeqs) {
    const target = named.find((r) => r.seq === seq);
    if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Setter map not found" });
    if (isFrozenMapRow(target)) throw frozenRow(target);
  }
  // One mover at a time over the event's setter rows: each `props` is read, changed and written.
  await lockEventSetterRows(db, eventId);
  // The public id (first code, else seq; control-id.ts), as every control-facing endpoint.
  const byId = byPublicId(await db.control.findMany({ where: { eventId, removed: false }, select: { id: true, codes: true, seq: true } }));
  const rows = (await db.courseMap.findMany({ where: { eventId, kind: "setter", courseId: null }, orderBy: { seq: "asc" } })).map((r) => ({
    id: r.id,
    seq: r.seq,
    name: r.name,
    version: r.version,
    props: setterSheetPropsSchema.safeParse(r.props).data ?? null,
    stored: typeof r.props === "object" && r.props !== null && !Array.isArray(r.props) ? r.props : {},
  }));
  for (const seq of sheetSeqs) {
    const target = rows.find((r) => r.seq === seq);
    if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Setter map not found" });
    if (!target.props) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Setter map "${target.name}" cannot be read, so no control is moved to it; delete it, or generate the setter maps again` });
  }
  return { control: (publicId) => byId.get(String(publicId)), rows };
}

/**
 * The write of the movers, under the lock `lockedSetterState` took: `assignControls` over the groups that
 * read (a row whose stored group does not read holds nothing and is never written), then one update per row
 * whose group changed, in seq order, each with a new version. Only `props.controlIds` and `version` are
 * written: the window, the layout, Show names and the map's moved numbers stay, and so does every other key of
 * the stored `props` (the group is put into the value as stored, not into what the schema read of it).
 */
async function writeAssignments(db: Db, state: SetterState, moves: readonly SetterMove[]): Promise<AssignedToSetters> {
  const skipped: number[] = [];
  const publicOf = new Map<string, number>();
  const asked = moves.map((move) => ({
    sheet: move.sheet,
    controls: move.controls.flatMap((publicId) => {
      const control = state.control(publicId);
      if (!control) {
        skipped.push(publicId);
        return [];
      }
      publicOf.set(control.id, publicId);
      return [control.id];
    }),
  }));
  const readable = state.rows.flatMap((r) => (r.props ? [{ ...r, props: r.props }] : []));
  const result = assignControls(readable.map((r) => ({ sheet: r.seq, controls: r.props.controlIds })), asked);
  const sheets: AssignedToSetters["sheets"] = [];
  for (const [i, group] of result.groups.entries()) {
    if (!group.changed) continue;
    const version = nextObjectVersion();
    await db.courseMap.update({ where: { id: readable[i].id }, data: { props: json({ ...readable[i].stored, controlIds: group.controls }), version } });
    sheets.push({ seq: group.sheet, version: version.toString() });
  }
  return { sheets, moved: result.moved.map((m) => ({ controlId: publicOf.get(m.control)!, from: m.from, to: m.to })), skipped };
}

/**
 * `layout.assignToSetters { moves: [{ sheet, controls }] }` (docs/course-layout.md §8 "Assign to setter maps";
 * slice K, K19a): each control named (public id) leaves every setter map of the event that holds it and joins
 * the map of its move, last in its group; `sheet: null` is no setter map. One transaction under the event's
 * setter lock; only the rows whose group changed are written. A control the event does not have is left out
 * and answered in `skipped`. Windows stay (moved items stay fixed until *Recalculate*). Refused with nothing
 * written: a sheet that is not one of the event's setter maps (NOT_FOUND), an old setter map of one course
 * (K11: PRECONDITION_FAILED), a setter map whose stored group cannot be read (PRECONDITION_FAILED).
 */
export async function assignToSetters(db: Db, eventId: bigint, moves: readonly SetterMove[]): Promise<AssignedToSetters> {
  const state = await lockedSetterState(db, eventId, moves.flatMap((m) => (m.sheet === null ? [] : [m.sheet])));
  return writeAssignments(db, state, moves);
}

/**
 * `layout.moveToSetter { controlId, sheet }` (docs/course-layout.md §8; 08
 * §4.6 "a manual 'move to next setter' click"): the control leaves the
 * event's setter sheet that holds it and joins `sheet`, by the rule and
 * the write of `assignToSetters` (K19a). The rows written get a new
 * version; windows are untouched (moved items stay fixed until
 * *Recalculate*). The same sheet is a no-op; a control in none of the
 * event's setter maps is BAD_REQUEST; an old setter map of one course is
 * refused (K11: PRECONDITION_FAILED), and is never the sheet a control
 * leaves; a sheet whose stored group cannot be read is refused
 * (PRECONDITION_FAILED) where it was rewritten until K19a.
 */
export async function moveToSetter(
  db: Db,
  eventId: bigint,
  opts: { controlId: number; sheetSeq: number },
): Promise<{ from: number; to: number; sheets: Array<{ seq: number; version: string }> }> {
  const state = await lockedSetterState(db, eventId, [opts.sheetSeq]);
  const control = state.control(opts.controlId);
  if (!control) throw new TRPCError({ code: "NOT_FOUND", message: "Control not found" });
  const from = state.rows.find((r) => r.props?.controlIds.includes(control.id));
  if (!from) throw new TRPCError({ code: "BAD_REQUEST", message: "The control is in none of these setter maps" });
  const to = state.rows.find((r) => r.seq === opts.sheetSeq)!;
  const written = await writeAssignments(db, state, [{ sheet: to.seq, controls: [opts.controlId] }]);
  // Nothing moved: the sheet it is in. Else the sheets it left, then the one it joined; `from` is the sheet it
  // left (the first, when two others held it), as `assignToSetters` answers it.
  if (written.sheets.length === 0) return { from: from.seq, to: to.seq, sheets: [{ seq: to.seq, version: to.version.toString() }] };
  return { from: written.moved[0]?.from ?? from.seq, to: to.seq, sheets: [...written.sheets.filter((s) => s.seq !== to.seq), ...written.sheets.filter((s) => s.seq === to.seq)] };
}

/**
 * The placed sites of the event that none of its setter maps holds (docs/course-layout.md §8 "Controls added
 * after generation"; CRS-002), by public id: `setterMaps` writes the groups once, so a control created
 * afterwards is in none and no setter map would print it. Empty when nothing is missing and when the event has
 * no setter map. An old setter map of one course is not looked at (K11): it reports nothing and holds nothing
 * for the event.
 */
export async function setterUnassigned(db: Db, eventId: bigint): Promise<SiteRow[]> {
  const rows = await db.courseMap.findMany({ where: { eventId, kind: "setter", courseId: null }, select: { props: true } });
  if (rows.length === 0) return [];
  const members = new Set(rows.flatMap((r) => setterSheetPropsSchema.safeParse(r.props).data?.controlIds ?? []));
  return (await setterEventSites(db, eventId)).filter((s) => !members.has(s.id)).sort((a, b) => publicControlId(a) - publicControlId(b));
}

export interface AdoptedSetters {
  sheets: Array<{ seq: number; version: string; added: number[] }>;
}

/**
 * `layout.adoptToSetters {}` (CRS-002, docs/course-layout.md §8): each of the event's sites that is in no
 * setter map joins the event's setter map whose group centroid is nearest (`nearestGroupIndex`; a tie goes to
 * the lower setter number). Same lock as `moveToSetter`; changed rows get a new version, windows stay until
 * *Recalculate*. No course (K11): an old setter map of one course is not written.
 */
export async function adoptToSetters(db: Db, eventId: bigint): Promise<AdoptedSetters> {
  await lockEventSetterRows(db, eventId);
  const missing = await setterUnassigned(db, eventId);
  if (missing.length === 0) return { sheets: [] };
  const scope = (await db.courseMap.findMany({ where: { eventId, kind: "setter", courseId: null } }))
    .flatMap((r) => {
      // A row whose props do not parse is left alone, not rewritten.
      const props = setterSheetPropsSchema.safeParse(r.props).data;
      return props ? [{ row: r, props }] : [];
    })
    .sort((a, b) => a.props.setter - b.props.setter || a.row.seq - b.row.seq);
  // No setter map of the event parses: there is nothing to add the controls to.
  if (scope.length === 0) return { sheets: [] };
  const controls = new Map((await db.control.findMany({ where: { eventId, removed: false } })).map((c) => [c.id, c]));
  const groups = scope.map((g) => g.props.controlIds.flatMap((id) => (controls.has(id) && placed(controls.get(id)!) ? [{ x: controls.get(id)!.xpos, y: controls.get(id)!.ypos }] : [])));
  const added = scope.map(() => [] as SiteRow[]);
  for (const site of missing) {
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

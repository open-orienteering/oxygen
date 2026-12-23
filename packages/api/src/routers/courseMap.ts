import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  course,
  courseMapLayoutInputSchema,
  courseMapLayoutSchema,
  courseMapObjectSchema,
  courseMapOverridesSchema,
  isFlatRow,
  isFrozenMapRow,
  layoutSourceOfRow,
  legacyAppearanceOf,
  legacySizesOf,
  mapTemplateSettingsSchema,
  setterSheetPropsSchema,
  validateCourseMap,
  type CourseMapDocument,
  type CourseMapLayout,
  type CourseMapObject,
  type CourseMapOverrides,
  type MapPoint,
  type MapTemplateSettings,
  type MapWindow,
  type SharedPageObject,
  labelOffsetsOfRow,
  labelOffsetsSchema,
  type LabelOffsets,
  layoutControlsFromCourseControls,
  layoutCourseEnds,
  resolveMapLayout,
  resolveSheet,
  type MapRowContext,
  setterControlIds,
  sharedObjectsOfMapRow,
  sharedWindowCentre,
  sheetInputForMapRow,
  sheetObjects,
  rowForVariant,
} from "@oxygen/shared";
import { z } from "zod";
import { Prisma } from "../generated/prisma/client.js";
import { getBaseMapInfoOrNull } from "../course-maps/map-source.js";
import { anchorFor, layoutOnPage, newMapPageFor, setterUnassigned } from "../course-maps/auto-sheets.js";
import { frozenRow } from "../course-maps/frozen-row.js";
import { labelOffsetsToStored, labelOffsetsToWire } from "../course-maps/label-offsets.js";
import { carriesShowNames, readRowLayoutOrWhy, writeFlatLayout } from "../course-maps/flatten.js";
import { readEventOverprint } from "../course-maps/overprint.js";
import { displayCode, publicControlId } from "../control-id.js";
import { classesByCourse, loadScopeIds, nextObjectVersion, readCourseObjects, traceOutlines, withOutlines } from "../course-objects.js";
import { inOneSnapshot, loadPageObjects, loadPageScopeIds, pageObjectToWire } from "../page-objects.js";
import { whyUnreadable } from "../unreadable.js";
import { baseVersionSchema, versionConflict } from "../version-conflict.js";
import {
  coursesEditProcedure,
  coursesViewProcedure,
  router,
} from "../trpc.js";

const kindSchema = z.enum(["course", "all_controls"]);
const objectsSchema = z.array(courseMapObjectSchema);
const windowCenterSchema = z.object({
  x: z.number().finite().describe("To the east, in millimetres on the map's paper, as a control's xpos"),
  y: z.number().finite().describe("To the north, likewise"),
});
const windowCenterText = "The place on the map that is in the middle of the frame; null centres it on the controls";
const sheetVersionText = "The map's version as you read it";

export interface CourseMapListItem {
  id: string;
  seq: number;
  name: string;
  kind: string;
  courseId: number | null;
  templateId: number | null;
  windowCenter: MapPoint | null;
  overrides: CourseMapOverrides;
  objects: CourseMapObject[];
  /** The map's own layout (`course_maps.layout`, K4a): present on a flat row, which is read from it alone; null on a legacy row. */
  layout: CourseMapLayout | null;
  sortOrder: number;
  /** The part of a course split by map exchanges the sheet prints (`section_index`, course-layer.md §11). */
  sectionIndex: number;
  /** Concurrency token (docs/course-layout.md §2), a decimal HLC. */
  version: string;
  /** The class whose override the sheet prints (docs/course-layout.md §6); null for a course's own sheet. */
  class: { seq: number; name: string } | null;
  /** A setter sheet's number and its group's placed controls (public ids) in code order (docs/course-layout.md §8); null for other kinds. */
  setter: SetterOfSheet | null;
  course: {
    seq: number;
    name: string;
    lengthM: number;
    climbM: number;
    classes: Array<{ name: string }>;
  } | null;
  template: {
    seq: number;
    name: string;
    autoKey: string | null;
    isExtra: boolean;
  } | null;
  resolved: { document: CourseMapDocument; window: MapWindow } | null;
  validation: {
    valid: boolean;
    issues: Array<{
      code: string;
      message: string;
      controlId?: string;
      objectId?: string;
      variantKey?: string;
    }>;
  };
}

/** A setter sheet's number and its group's drawn controls (public control ids, in the block's code order). */
export interface SetterOfSheet {
  index: number;
  controls: number[];
  /**
   * The scope's controls that are in no setter map (public ids, ascending; the same on every sheet of the scope):
   * ones created or added to a course after the groups were made (CRS-002, docs/course-layout.md §8).
   */
  unassigned: number[];
}

/** The setter part of a row (`props`, `layout.controls` in code order); null unless `kind = 'setter'`. */
function setterOf(row: { kind: string; props: unknown }, drawn: ReadonlyArray<{ id: string }>, seqById: ReadonlyMap<string, number>, unassigned: readonly number[]): SetterOfSheet | null {
  if (row.kind !== "setter") return null;
  const props = setterSheetPropsSchema.safeParse(row.props);
  return {
    index: props.success ? props.data.setter : 0,
    controls: drawn.flatMap((c) => (seqById.has(c.id) ? [seqById.get(c.id)!] : [])),
    unassigned: [...unassigned],
  };
}

/**
 * One sheet or template as the editor's Layout mode reads it
 * (docs/course-layout.md §1 "What the editor reads"): the resolved
 * document and window, the page the composer would draw (`page`, as
 * `resolveSheet` builds it), and the raw template / sheet parts the
 * editor writes back through `saveLayout` (the map's whole layout, K7a).
 */
export interface EditorSheet {
  scope: "sheet" | "template";
  /** The sheet row; null in template scope. */
  sheet: {
    seq: number;
    name: string;
    kind: string;
    courseSeq: number | null;
    /** The class of an old class row (docs/course-layout.md §6 "Old class rows", K14): set, the sheet is read-only. */
    classSeq: number | null;
    /** The part of the course it prints (`section_index`, course-layer.md §11). */
    sectionIndex: number;
    /** A setter sheet's number and group (§8); null for other kinds. */
    setter: SetterOfSheet | null;
    version: string;
    windowCenter: MapPoint | null;
    overrides: CourseMapOverrides;
    objects: CourseMapObject[];
    /** The map's own layout (K4a): on a flat row the document is this alone, and `overrides` / `objects` are not read. */
    layout: CourseMapLayout | null;
    /** Show names as the map prints it (§8), whichever form the row has: a flat row's `props.controlNames`, a legacy row's override. False on any map but a setter's. */
    controlNames: boolean;
    /**
     * The map's moved numbers (K12, §8 "Moved numbers"): by public control id (as text), the number's centre
     * relative to the control in map mm. Every stored entry whose control is still in the event, so sending it
     * back with `saveLayout` changes nothing; `{}` on any map but All controls and a setter map.
     */
    labelOffsets: LabelOffsets;
    /**
     * On a legacy row, how many of `document.objects`, from the bottom, are its template's (they are drawn under
     * the shared page objects, the row's own above them); 0 on a flat row. Layout mode edits the document as the
     * map's own layout (K7a) and draws it in this order until its first write.
     */
    under: number;
  } | null;
  template: {
    seq: number;
    name: string;
    paper: string;
    orientation: string;
    paperWidthMm: number | null;
    paperHeightMm: number | null;
    printScale: number;
    settings: MapTemplateSettings;
    objects: CourseMapObject[];
    autoKey: string | null;
    isExtra: boolean;
    version: string;
  };
  /**
   * The variant drawn (F8; course-print.md §4.6): a root's sheet read with
   * `variantKey` is that variant's page — its course, numbering, block and
   * `{variant}`; null for any other read.
   */
  variantKey: string | null;
  /** The previewed course in template scope, the sheet's course in sheet scope. */
  courseSeq: number | null;
  document: CourseMapDocument;
  window: MapWindow;
  /**
   * The shared page objects this map draws (`page_objects` in scope and on its paper, K5a; docs/course-layout.md
   * §3 "Shared page objects"), in draw order. They are in `page.objects` (between the template's objects and the
   * map's own) and not in `document`, `sheet.objects` or `sheet.layout`. Empty in template scope.
   */
  sharedObjects: SharedPageObject[];
  /** The page part of the composer's input: paper, frame, window, the (page-anchored) layout objects, shared ones included, text values, the description block. */
  page: Omit<course.PageLayerInput, "context" | "paper"> & { paper: { widthMm: number; heightMm: number } };
  /** The description block's content whether shown or not (the editor toggles it): rows, header, title. */
  block: Pick<NonNullable<course.PageLayerInput["description"]>, "rows" | "header" | "title">;
  appearance: course.CourseAppearance;
  labelMode: "sequence" | "code";
  /** Windows of every sheet of the same course (validation: a control must lie in one of them). */
  windows: MapWindow[];
  /** Control positions on the sheet (validation). */
  controls: Array<MapPoint & { id: string; code: string }>;
  descriptionRowCount: number;
  descriptionHeaderRows: number;
  mapScale: number | null;
}

/**
 * A root's variants as the map validation reads them (F8; `validateCourseMap`
 * names an outside control by its key): each variant's placed sites; null
 * for a course without groups (its own controls are the one variant).
 */
function variantControlsOf(
  structure: unknown,
  controls: ReadonlyArray<{ id: string; seq: number; codes: string; name: string; status: string; xpos: number; ypos: number; kind: string }>,
): { key: string; controls: Array<MapPoint & { id: string; code: string }> }[] | null {
  const parsed = structure ? course.courseStructureSchema.safeParse(structure) : null;
  if (!parsed?.success || !course.hasVariations(parsed.data)) return null;
  const byId = new Map(controls.map((c) => [c.id, c]));
  return course.materialiseVariants(parsed.data).map((v) => ({
    key: v.key,
    controls: [...new Set(v.items.map((i) => i.siteId))].flatMap((id) => {
      const c = byId.get(id);
      return c && (c.xpos !== 0 || c.ypos !== 0) ? [{ id, code: displayCode(c), x: c.xpos, y: c.ypos }] : [];
    }),
  }));
}

function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

export type ParsedMap<T> = Omit<T, "version" | "windowCenter" | "overrides" | "objects" | "layout"> & {
  version: string;
  windowCenter: MapPoint | null;
  overrides: CourseMapOverrides;
  objects: CourseMapObject[];
  layout: CourseMapLayout | null;
};

/** A sheet row on the wire; also the `current` of a sheet `CONFLICT` (`pageObject.share` / `unshare` raise one too). */
export function parseMap<T extends {
  windowCenter: unknown;
  overrides: unknown;
  objects: unknown;
  layout: unknown;
  version: bigint;
}>(row: T): ParsedMap<T> {
  return {
    ...row,
    version: row.version.toString(),
    windowCenter:
      row.windowCenter === null
        ? null
        : windowCenterSchema.parse(row.windowCenter),
    overrides: courseMapOverridesSchema.parse(row.overrides),
    objects: objectsSchema.parse(row.objects),
    layout: isFlatRow(row) ? courseMapLayoutSchema.parse(row.layout) : null,
  };
}

function editorSheet(
  scope: EditorSheet["scope"],
  { layout, sheet }: ReturnType<typeof resolveSheet>,
  rest: {
    sheet: EditorSheet["sheet"];
    template: { seq: number; name: string; paper: string; orientation: string; paperWidthMm: number | null; paperHeightMm: number | null; printScale: number; settings: unknown; objects: unknown; autoKey: string | null; isExtra: boolean; version: bigint };
    courseSeq: number | null;
    variantKey?: string | null;
    sharedObjects?: SharedPageObject[];
    windows: MapWindow[];
    mapScale: number | null;
  },
): EditorSheet {
  const t = rest.template;
  return {
    scope,
    sheet: rest.sheet,
    template: {
      seq: t.seq,
      name: t.name,
      paper: t.paper,
      orientation: t.orientation,
      paperWidthMm: t.paperWidthMm,
      paperHeightMm: t.paperHeightMm,
      printScale: t.printScale,
      settings: mapTemplateSettingsSchema.parse(t.settings),
      objects: objectsSchema.parse(t.objects),
      autoKey: t.autoKey,
      isExtra: t.isExtra,
      version: t.version.toString(),
    },
    variantKey: rest.variantKey ?? null,
    courseSeq: rest.courseSeq,
    document: layout.document,
    window: layout.window,
    sharedObjects: rest.sharedObjects ?? [],
    page: { paper: sheet.paper, frame: sheet.frame, window: sheet.window, objects: sheet.objects, textValues: sheet.textValues, description: sheet.description },
    block: { rows: layout.descriptionRows, header: layout.descriptionHeader, title: sheet.label },
    appearance: sheet.course.appearance,
    labelMode: layout.labelMode,
    windows: rest.windows,
    controls: layout.controls.map((c) => ({ id: c.id, code: c.code, x: c.x, y: c.y })),
    descriptionRowCount: layout.descriptionRows.length,
    descriptionHeaderRows: layout.descriptionHeader ? 3 : 1,
    mapScale: rest.mapScale,
  };
}

function notFound(): never {
  throw new TRPCError({ code: "NOT_FOUND", message: "Course map not found" });
}

export const courseMapRouter = router({
  // The sheets and the shared page objects in one snapshot (`inOneSnapshot`): a share or an unshare committing
  // meanwhile is not read half done.
  list: coursesViewProcedure
    .meta({
      mcp: {
        summary: "Lists the printed maps (sheets) with their course, paper, scale and layout",
        description: "`seq` is the map's number, which other operations take. A course can have several, one per side or part.",
        risk: "read",
      },
    })
    .query(({ ctx: request }) => inOneSnapshot(request.db, async (db): Promise<CourseMapListItem[]> => {
    const ctx = { db, event: request.event };
    // One after another: a transaction has one connection.
    const rows = await ctx.db.courseMap.findMany({
      where: { eventId: ctx.event.id },
      include: {
        template: true,
        class: { select: { seq: true, name: true } },
        course: {
          include: {
            classes: { select: { name: true } },
            courseControls: {
              orderBy: { position: "asc" },
              include: { control: true },
            },
          },
        },
      },
      orderBy: [
        { course: { seq: "asc" } },
        { sortOrder: "asc" },
        { seq: "asc" },
      ],
    });
    const mapInfo = await getBaseMapInfoOrNull(ctx.db, ctx.event.id);
    const eventRow = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { name: true, date: true },
    });
    const pageObjects = await loadPageObjects(ctx.db, ctx.event.id);

    const controlsForAll = await ctx.db.control.findMany({
      where: { eventId: ctx.event.id, removed: false },
      select: {
        id: true,
        seq: true,
        codes: true,
        name: true,
        status: true,
        kind: true,
        xpos: true,
        ypos: true,
        description: true,
      },
    });

    const parsed = rows.map(parseMap);
    // CRS-002: the controls none of the event's setter maps holds. An old setter map of one course reports nothing (K11).
    const unassigned = (await setterUnassigned(ctx.db, ctx.event.id)).map((s) => publicControlId(s));
    const windowsByCourse = new Map<string, MapWindow[]>();
    const seqById = new Map(controlsForAll.map((c) => [c.id, publicControlId(c)]));
    const windowsKey = (row: { kind: string; seq: number; courseId: string | null; classId: string | null }) =>
      row.kind === "setter" ? `setter:${row.seq}` : `${row.courseId ?? "all_controls"}:${row.classId ?? ""}`;

    const data = parsed.map((row) => {
      // A flat row needs no template (the read rule, course-print.md §5).
      if (!row.layout && !row.template) {
        return {
          ...row,
          validation: {
            valid: false,
            issues: [
              {
                code: "template_missing" as const,
                message: "No map template is assigned",
              },
            ],
          },
        };
      }
      // A setter sheet (§8) lists its group's sites only and draws no course.
      const group = row.kind === "setter" ? setterControlIds(row.props) : null;
      // A root's sheet is shared by its variants (F8): a NULL centre centres on every alternative, as it prints.
      const ends = row.course && !group ? layoutCourseEnds(row.course, row.course.courseControls.map((cc) => cc.control.id), controlsForAll) : null;
      const shared = !row.windowCenter && row.kind === "course" && row.course ? sharedWindowCentre(row.course.structure, ends, controlsForAll) : null;
      const source = layoutSourceOfRow(row);
      const layout = resolveMapLayout({
        kind: row.kind,
        ...source,
        course: row.course && !group
          ? {
              name: row.course.name,
              lengthM: row.course.lengthM,
              climbM: row.course.climbM,
              orderMode: row.course.orderMode,
              ...ends,
              classes: row.course.classes,
              controls: layoutControlsFromCourseControls(
                row.course.courseControls,
              ),
              descriptionInstructions: row.course.descriptionInstructions,
            }
          : null,
        allControls: group ? controlsForAll.filter((c) => group.has(c.id)) : controlsForAll,
        ...(eventRow ? { event: eventRow } : {}),
        windowCenter: row.windowCenter ?? shared,
        mapScale: mapInfo?.scale ?? null,
        meridianTiltDeg: mapInfo?.meridianTiltDeg ?? null,
        mapName: row.name,
        ...(row.kind === "course" ? { section: row.sectionIndex } : {}),
      });
      // A class's sheets are validated among themselves (another scale); a setter sheet alone (its controls are its group's).
      const key = windowsKey(row);
      const windows = windowsByCourse.get(key);
      if (windows) windows.push(layout.window);
      else windowsByCourse.set(key, [layout.window]);
      return {
        ...row,
        resolved: { document: layout.document, window: layout.window },
        // What the map draws: its document's objects with the shared page objects in scope (K5a), for validation.
        drawnObjects: sheetObjects(layout.document.objects, source.objects.length, sharedObjectsOfMapRow(row, { pageObjects }).map((o) => o.object)),
        controls: layout.controls,
        descriptionRowCount: layout.descriptionRows.length,
        descriptionHeaderRows: layout.descriptionHeader ? 3 : 1,
        variants: row.kind === "course" && row.course ? variantControlsOf(row.course.structure, controlsForAll) : null,
        validation: { valid: true, issues: [] },
      };
    });

    return data.map((row): CourseMapListItem => {
      const checked =
        "resolved" in row && "controls" in row
          ? validateCourseMap({
              // The map's own document stays as it is (`resolved`); a shared object off the page is this map's issue too.
              document: { ...row.resolved.document, objects: row.drawnObjects },
              mapScale: mapInfo?.scale ?? null,
              window: row.resolved.window,
              windows: windowsByCourse.get(windowsKey(row)),
              // A root's sheet: every variant's controls, named by key (F8).
              variants: row.variants ?? [{ key: "", controls: row.controls }],
              descriptionRowCount: row.descriptionRowCount,
              descriptionHeaderRows: row.descriptionHeaderRows,
            })
          : row.validation;
      const resolved = "resolved" in row ? row.resolved : null;
      const missing = row.kind === "setter" && row.courseId === null ? unassigned : [];
      const validation =
        missing.length > 0
          ? {
              ...checked,
              valid: false,
              issues: [...checked.issues, { code: "setter_unassigned", message: `${missing.length} control${missing.length === 1 ? " is" : "s are"} in no setter map: ${missing.join(", ")}` }],
            }
          : checked;
      return {
        id: row.id,
        seq: row.seq,
        name: row.name,
        kind: row.kind,
        courseId: row.course?.seq ?? null,
        templateId: row.template?.seq ?? null,
        windowCenter: row.windowCenter,
        overrides: row.overrides,
        objects: row.objects,
        layout: row.layout,
        sortOrder: row.sortOrder,
        sectionIndex: row.sectionIndex,
        version: row.version,
        class: row.class ? { seq: row.class.seq, name: row.class.name } : null,
        setter: setterOf(row, "controls" in row ? row.controls : [], seqById, missing),
        course: row.course
          ? {
              seq: row.course.seq,
              name: row.course.name,
              lengthM: row.course.lengthM,
              climbM: row.course.climbM,
              classes: row.course.classes.map(({ name }) => ({ name })),
            }
          : null,
        template: row.template
          ? { seq: row.template.seq, name: row.template.name, autoKey: row.template.autoKey, isExtra: row.template.isExtra }
          : null,
        resolved,
        validation,
      };
    });
  })),

  /**
   * Layout mode's read (docs/course-layout.md §1; research 08 §4.6
   * `resolveSheet`): `{ seq }`, a map. `{ classSeq }` (Class view's page, §6)
   * went with class layouts in K14, and `{ templateSeq, courseSeq? }` (a
   * template previewed with a course) in K17a, the template view it
   * served having left the editor in K7a: a
   * club template is previewed on a map by the editor itself (§9). The
   * input is strict, so a caller of a retired form is refused and not read
   * as something else. The answer's shape is unchanged.
   */
  resolveSheet: coursesViewProcedure
    .meta({
      mcp: {
        summary: "One printed map as it prints: the layout with sizes, texts and shared objects filled in",
        description: "Positions and sizes on the page are millimetres.",
        risk: "read",
      },
    })
    .input(z.strictObject({
      seq: z.number().int().positive().describe("The map's number"),
      variantKey: z.string().min(1).max(64).describe("Show this variant of the course (course.variantList)").optional(),
    }))
    // One snapshot for the sheet, its siblings and the shared page objects, as `list`. A knockout image's outline
    // is traced and stored before it opens (a write, and maybe a wait for the print worker); the snapshot takes
    // the stored outlines only.
    .query(async ({ ctx: request, input }) => {
      await traceOutlines(request.db, request.event.id);
      return inOneSnapshot(request.db, async (db): Promise<EditorSheet> => {
        const ctx = { db, event: request.event };
        const courseInclude = {
          classes: { select: { name: true } },
          courseControls: { orderBy: { position: "asc" as const }, include: { control: true } },
        };
        // One after another: a transaction has one connection.
        const mapInfo = await getBaseMapInfoOrNull(ctx.db, ctx.event.id);
        const eventRow = await ctx.db.event.findUnique({ where: { id: ctx.event.id }, select: { name: true, date: true, autoOverprintCuts: true, overprint: true } });
        const allControls = await ctx.db.control.findMany({
          where: { eventId: ctx.event.id, removed: false },
          select: { id: true, seq: true, codes: true, name: true, status: true, kind: true, xpos: true, ypos: true, description: true },
        });
        const courseObjects = await withOutlines(ctx.db, ctx.event.id, await readCourseObjects(ctx.db, ctx.event.id), { trace: false });
        const byCourse = await classesByCourse(ctx.db, ctx.event.id);
        const pageObjects = await loadPageObjects(ctx.db, ctx.event.id);
        const event = { name: eventRow?.name ?? "", date: eventRow?.date ?? new Date(0) };
        const rowCtx: MapRowContext = {
          event,
          allControls,
          mapInfo: { scale: mapInfo?.scale ?? null, meridianTiltDeg: mapInfo?.meridianTiltDeg ?? null },
          courseObjects,
          classesByCourse: byCourse,
          autoCuts: eventRow?.autoOverprintCuts ?? true,
          // K13 (course-layout.md §10): what the editor draws is what prints.
          overprint: readEventOverprint(eventRow?.overprint, ctx.event.id),
          pageObjects,
        };
        const sheetInclude = { template: true, class: { select: { seq: true } }, course: { include: courseInclude } } as const;

        const row = await ctx.db.courseMap.findUnique({ where: { eventId_seq: { eventId: ctx.event.id, seq: input.seq } }, include: sheetInclude });
        if (!row) notFound();
        if (!row.template) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
        // A root's sheet as one variant prints it (course-print.md §4.6, F8). A key the sheet's course has no live
        // variant of (any other sheet, or one the editor's structure has before the write lands) reads the sheet as is.
        const child =
          input.variantKey && row.kind === "course" && row.course
            ? await ctx.db.course.findFirst({ where: { parentCourseId: row.course.id, variantKey: input.variantKey, removed: false }, include: courseInclude })
            : null;
        const variantKey = child ? input.variantKey! : null;
        const sheetRow = child ? rowForVariant(row, child) : row;
        // The course's other sheets as this variant prints them (the shared window, `rowForVariant`).
        const variantOf = child && row.course ? { variantKey: child.variantKey ?? "", rootStructure: row.course.structure } : {};
        const resolved = resolveSheet(sheetInputForMapRow(sheetRow, rowCtx));
        // The shared page objects on this page (K5a), as rows the editor can name; the ids only when there are any.
        const shared = sharedObjectsOfMapRow(sheetRow, rowCtx);
        const scopeIds = shared.length > 0 ? await loadPageScopeIds(ctx.db, ctx.event.id) : null;
        // Windows of the same set's other sheets (the course's, or the class's), for the "outside every sheet" check.
        // A setter sheet stands alone: its controls are its group's (§8).
        // A sibling counts when it resolves: a flat row, or a legacy row with a template.
        const siblings = row.kind === "setter" ? [] : (await ctx.db.courseMap.findMany({
          where: { eventId: ctx.event.id, kind: row.kind, courseId: row.courseId, classId: row.classId, seq: { not: row.seq } },
          include: { template: true },
        })).filter((s) => isFlatRow(s) || s.template);
        const windows = [
          resolved.layout.window,
          ...siblings.map((s) => resolveMapLayout(sheetInputForMapRow({ ...s, ...variantOf, course: sheetRow.course }, rowCtx)).window),
        ];
        const parsed = parseMap(row);
        const source = layoutSourceOfRow(row);
        return editorSheet("sheet", resolved, {
          sheet: {
            seq: row.seq,
            name: row.name,
            kind: row.kind,
            courseSeq: row.course?.seq ?? null,
            classSeq: row.class?.seq ?? null,
            sectionIndex: row.sectionIndex,
            setter: setterOf(row, resolved.layout.controls, new Map(allControls.map((c) => [c.id, publicControlId(c)])), row.kind === "setter" && row.courseId === null ? (await setterUnassigned(ctx.db, ctx.event.id)).map((s) => publicControlId(s)) : []),
            version: parsed.version,
            windowCenter: parsed.windowCenter,
            overrides: parsed.overrides,
            objects: parsed.objects,
            layout: parsed.layout,
            controlNames: row.kind === "setter" && source.overrides.controlNames === true,
            labelOffsets: labelOffsetsToWire(labelOffsetsOfRow(row), allControls),
            under: isFlatRow(row) ? 0 : resolved.layout.document.objects.length - source.objects.length,
          },
          template: row.template,
          courseSeq: row.course?.seq ?? null,
          variantKey,
          sharedObjects: scopeIds ? shared.map((o) => pageObjectToWire(o, scopeIds)) : [],
          windows,
          mapScale: mapInfo?.scale ?? null,
        });
      });
    }),

  get: coursesViewProcedure
    .meta({
      mcp: {
        summary: "One printed map as it is stored: paper, scale, map frame and objects",
        description: "What it inherits from the event is not filled in; courseMap.resolveSheet does that.",
        risk: "read",
      },
    })
    .input(z.object({ seq: z.number().int().positive().describe("The map's number") }))
    .query(async ({ ctx, input }) => {
      const row = await ctx.db.courseMap.findUnique({
        where: { eventId_seq: { eventId: ctx.event.id, seq: input.seq } },
        include: { template: true, course: true },
      });
      if (!row) notFound();
      return parseMap(row);
    }),

  create: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Makes a printed map: of a course, or of all controls",
        description:
          "It starts from the page that most of the event's course maps have, with your overrides and objects on it. For the maps every course needs, one for each part between map exchanges, use layout.autoSheets.",
        risk: "write",
      },
    })
    .input(
      z.object({
        name: z.string().trim().min(1).max(120).describe("Default: the course's name").optional(),
        kind: kindSchema.describe("all_controls: the event's one map of all its controls").default("course"),
        courseId: z.number().int().positive().nullable().describe("The course's number; none for all_controls").optional(),
        templateId: z.number().int().positive().nullable().describe("Not needed: an old template of the event's own").optional(),
        windowCenter: windowCenterSchema.nullable().describe(windowCenterText).optional(),
        overrides: courseMapOverridesSchema.describe("What differs from the page a new map gets").default({}),
        objects: objectsSchema.describe("Its own objects on the page, the lowest first").default([]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (
        (input.kind === "course" && !input.courseId) ||
        (input.kind === "all_controls" && input.courseId)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Course maps require a course; all-controls maps cannot have one",
        });
      }
      const [course, template, last] = await Promise.all([
        input.courseId
          ? ctx.db.course.findFirst({
              where: {
                seq: input.courseId,
                eventId: ctx.event.id,
                removed: false,
              },
              select: { id: true, name: true },
            })
          : null,
        input.templateId
          ? ctx.db.mapTemplate.findFirst({
              where: { seq: input.templateId, eventId: ctx.event.id },
            })
          : null,
        ctx.db.courseMap.findFirst({
          where: {
            eventId: ctx.event.id,
            course: input.courseId ? { seq: input.courseId } : null,
          },
          orderBy: { sortOrder: "desc" },
          select: { sortOrder: true },
        }),
      ]);
      if (input.courseId && !course) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
      }
      if (input.templateId && !template) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Map template not found" });
      }
      try {
        // A map is made with its own layout (slice K, K7b; docs/course-layout.md §6 "A new map's layout"): the
        // named template's page and sizes without its objects, or the page a new map of the event gets, with the
        // input's overrides and objects on it. The template (else the auto template of the layout's key) is only
        // the row's anchor; `overrides` and `objects` of the row stay empty.
        return await ctx.db.$transaction(async (tx) => {
          let layout: CourseMapLayout;
          try {
            layout = layoutOnPage(template ?? (await newMapPageFor(tx, ctx.event.id, course?.id ?? null)), input.kind, input.overrides, input.objects);
          } catch (error) {
            throw new TRPCError({ code: "BAD_REQUEST", message: `These values do not make a layout: ${whyUnreadable(error)}` });
          }
          const anchor = template ?? (await anchorFor(tx, ctx.event.id, layout)).template;
          return parseMap(
            await tx.courseMap.create({
              data: {
                eventId: ctx.event.id,
                name: input.name ?? (input.kind === "all_controls" ? "All controls" : course?.name ?? "Map"),
                kind: input.kind,
                courseId: course?.id,
                templateId: anchor.id,
                layout: json(layout),
                windowCenter: input.windowCenter === undefined || input.windowCenter === null ? undefined : json(input.windowCenter),
                sortOrder: (last?.sortOrder ?? -1) + 1,
                version: nextObjectVersion(),
              },
            }),
          );
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002" &&
          input.kind === "all_controls"
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This event already has an all-controls map",
          });
        }
        throw error;
      }
    }),

  /**
   * A map's name, window centre and place in the list (docs/course-maps.md "API"). Its layout is
   * `saveLayout`'s. `templateId`, `overrides` and `objects` left the input with K17a: nothing writes the
   * columns an older map is read from. The input is strict, so an old key is refused (`BAD_REQUEST`) and not
   * dropped: dropped, the write would answer OK and change only the version.
   */
  update: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Renames a printed map, moves its window or its place in the list",
        description:
          "Its layout (paper, scale, frame, objects) is courseMap.saveLayout's.",
        risk: "write",
      },
    })
    .input(
      z
        .strictObject({
          id: z.number().int().positive().describe("The map's number (seq)"),
          name: z.string().trim().min(1).max(120).describe("Its new name"),
          windowCenter: windowCenterSchema.nullable().describe(windowCenterText),
          sortOrder: z.number().int().min(0).describe("Its place among the course's maps, from 0"),
          /** The sheet's `version` the client edits from (docs/course-layout.md §2); omitted: last writer wins. */
          baseVersion: baseVersionSchema.describe(sheetVersionText),
        })
        .partial()
        .required({ id: true }),
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.db.courseMap.findFirst({
        where: { seq: input.id, eventId: ctx.event.id },
      });
      if (!existing) notFound();
      const {
        id: _publicId,
        baseVersion,
        windowCenter,
        ...fields
      } = input;
      void _publicId;
      return ctx.db.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ version: bigint }[]>`
          SELECT "version" FROM "oxygen"."course_maps" WHERE "id" = ${existing.id}::uuid FOR UPDATE`;
        const now = rows[0]?.version;
        const current = await tx.courseMap.findUniqueOrThrow({ where: { id: existing.id } });
        if (isFrozenMapRow(current)) throw frozenRow(current);
        if (baseVersion !== undefined && now !== undefined && now !== BigInt(baseVersion)) {
          throw versionConflict({ kind: "sheet", id: existing.seq, version: now.toString(), current: parseMap(current), differing: null });
        }
        return parseMap(
        await tx.courseMap.update({
          where: { id: existing.id },
          data: {
            ...fields,
            ...(windowCenter === undefined
              ? {}
              : {
                  windowCenter:
                    windowCenter === null ? Prisma.JsonNull : json(windowCenter),
                }),
            version: nextObjectVersion(),
          },
        }),
        );
      });
    }),

  /**
   * Layout mode's sheet save (docs/course-layout.md §2; docs/course-maps.md "API"): the map's own layout,
   * whole (K4a), written to `course_maps.layout` as given, which makes an older row flat. `template_id`,
   * `overrides` and `objects` are never written. The symbol sizes are not the client's: a flat row keeps its
   * own, an older row takes its template's when they are not the defaults. A row without a template is refused
   * (it keeps its template as an anchor until the legacy columns go).
   *
   * The fields form (scale, block and objects into `overrides` / `objects` of an older row) went with K17a: no
   * screen sent it since K7a. An input without `layout` is `BAD_REQUEST`.
   */
  saveLayout: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Saves a printed map's whole layout: paper, scale, frame, description and objects",
        description:
          "It replaces what is there. Take `document`, `sheet.windowCenter` and `sheet.version` from courseMap.resolveSheet, change the document, leave out its `appearance`, and send all of it back. The objects that several maps share are not in it: pageObject changes those.",
        risk: "write",
      },
    })
    .input(
      z.object({
        id: z.number().int().positive().describe("The map's number (seq)"),
        layout: courseMapLayoutInputSchema.describe("The whole layout"),
        /** Null = centred on the map's controls. */
        windowCenter: windowCenterSchema.nullable().describe(windowCenterText),
        /** Show names of a setter map (`props.controlNames`, docs/course-layout.md §8): kept when omitted; other maps ignore it. */
        controlNames: z.boolean().describe("On a setter map: also show the controls' names; unchanged when left out").optional(),
        /**
         * The moved numbers of an all-controls or setter map (`props.labelOffsets`, K12; docs/course-layout.md §8
         * "Moved numbers") by public control id: kept when omitted, the whole record replaced when given (`{}`
         * drops it), ids that name no control of the event left out; other maps ignore it.
         */
        labelOffsets: labelOffsetsSchema.describe("On All controls and setter maps: where moved numbers are, by control id. It replaces them all; unchanged when left out").optional(),
        /** The sheet's `version` the client edits from (docs/course-layout.md §2); omitted: last writer wins. */
        baseVersion: baseVersionSchema.describe(sheetVersionText).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const map = await ctx.db.courseMap.findFirst({
        where: { eventId: ctx.event.id, seq: input.id },
        select: { id: true, seq: true },
      });
      if (!map) notFound();
      const version = nextObjectVersion();
      await ctx.db.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ version: bigint }[]>`
          SELECT "version" FROM "oxygen"."course_maps" WHERE "id" = ${map.id}::uuid FOR UPDATE`;
        const now = rows[0]?.version;
        // The row as it is under the lock: its form (flat or legacy) decides what this write may do.
        const current = await tx.courseMap.findUniqueOrThrow({ where: { id: map.id }, include: { template: { select: { settings: true } } } });
        const { template, ...row } = current;
        if (isFrozenMapRow(row)) throw frozenRow(row);
        const conflict = () => versionConflict({ kind: "sheet", id: map.seq, version: (now ?? row.version).toString(), current: parseMap(row), differing: null });
        if (input.baseVersion !== undefined && now !== undefined && now !== BigInt(input.baseVersion)) throw conflict();
        // A row whose `overrides` do not read is refused as it always was (the retired fields form merged into
        // them): K17a changes no edge of this write.
        courseMapOverridesSchema.parse(row.overrides);
        if (!template) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
        const appearance = isFlatRow(row)
          ? courseMapLayoutSchema.parse(row.layout).appearance
          : legacyAppearanceOf(mapTemplateSettingsSchema.parse(template.settings).appearance);
        // Show names of a setter map lives in `props` on a flat row; the first whole-layout save carries it over from `overrides`.
        const props = row.kind === "setter" ? setterSheetPropsSchema.safeParse(row.props) : null;
        const names = input.controlNames ?? (isFlatRow(row) ? props?.data?.controlNames === true : carriesShowNames(row));
        // Moved numbers (K12): on All controls and a setter map whose props read; a frozen row was refused above.
        const takesNumbers = input.labelOffsets !== undefined && (row.kind === "all_controls" || props?.success === true);
        const moved = takesNumbers
          ? { labelOffsets: labelOffsetsToStored(input.labelOffsets!, await tx.control.findMany({ where: { eventId: ctx.event.id, removed: false }, select: { id: true, seq: true, codes: true } })) }
          : null;
        const held = typeof row.props === "object" && row.props !== null && !Array.isArray(row.props) ? row.props : {};
        await tx.courseMap.update({
          where: { id: map.id },
          data: {
            layout: json({ ...input.layout, ...(appearance ? { appearance } : {}) }),
            windowCenter: input.windowCenter === null ? Prisma.DbNull : json(input.windowCenter),
            // A key that is `undefined` is not stored: Show names off and an empty record leave none.
            ...(props?.success || moved ? { props: json({ ...held, ...(props?.success ? { controlNames: names || undefined } : {}), ...moved }) } : {}),
            version,
          },
        });
      });
      return { ok: true as const, version: version.toString() };
    }),

  /**
   * *Add a second layout* (K7a; docs/course-layout.md §6 "A second layout of a course"): a new map of the same
   * course and part with a copy of the map's layout, each object under a new id, and the same window centre.
   * The new row is flat, keeps the source's template as its anchor and sorts after the course's maps. A legacy
   * source is made flat in the same transaction (its layout is what the copy is of), with a new token; its
   * `template_id`, `overrides` and `objects` are not written. A course's own maps only: not *All controls*, a
   * setter map or an old class row. Not an undo entry (as a map's create and delete).
   */
  addLayout: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Gives a course one more printed map, as a copy of one it has",
        description:
          "For the same course in another scale or on another paper: change the copy afterwards. Answers with its number.",
        risk: "write",
      },
    })
    .input(z.object({
      id: z.number().int().positive().describe("The number of the map to copy"),
      /** The new map's name; without one, the course's name and the first free number. */
      name: z.string().trim().min(1).max(120).describe("Default: the course's name and a number").optional(),
      /** The source's `version` the client copies from; omitted: the row as it is. */
      baseVersion: baseVersionSchema.describe(sheetVersionText).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const map = await ctx.db.courseMap.findFirst({ where: { eventId: ctx.event.id, seq: input.id }, select: { id: true, seq: true } });
      if (!map) notFound();
      return ctx.db.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ version: bigint }[]>`
          SELECT "version" FROM "oxygen"."course_maps" WHERE "id" = ${map.id}::uuid FOR UPDATE`;
        const row = await tx.courseMap.findUniqueOrThrow({ where: { id: map.id }, include: { template: true, course: { select: { name: true } } } });
        if (isFrozenMapRow(row)) throw frozenRow(row);
        if (row.kind !== "course" || !row.courseId) throw new TRPCError({ code: "BAD_REQUEST", message: "Only a course's map takes a second layout" });
        const now = rows[0]?.version ?? row.version;
        if (input.baseVersion !== undefined && now !== BigInt(input.baseVersion)) {
          const { template: _t, course: _c, ...plain } = row;
          throw versionConflict({ kind: "sheet", id: map.seq, version: now.toString(), current: parseMap(plain), differing: null });
        }
        // The anchor rule (K4a): a row keeps a template until the legacy columns go.
        if (!row.template) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
        const read = readRowLayoutOrWhy(row);
        if (typeof read !== "object") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
        if ("unreadable" in read) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `The map's layout cannot be read: ${read.unreadable}` });
        const sourceVersion = isFlatRow(row) ? now : await writeFlatLayout(tx, row, read.layout);
        const siblings = await tx.courseMap.findMany({ where: { eventId: ctx.event.id, courseId: row.courseId }, select: { name: true, sortOrder: true } });
        const taken = new Set(siblings.map((s) => s.name));
        const base = row.course?.name ?? row.name;
        let name = input.name;
        for (let i = Math.max(2, siblings.length + 1); name === undefined; i += 1) if (!taken.has(`${base} ${i}`)) name = `${base} ${i}`;
        const made = await tx.courseMap.create({
          data: {
            eventId: ctx.event.id,
            name,
            kind: "course",
            courseId: row.courseId,
            sectionIndex: row.sectionIndex,
            templateId: row.templateId,
            windowCenter: row.windowCenter === null ? undefined : json(row.windowCenter),
            layout: json(courseMapLayoutSchema.parse({ ...read.layout, objects: read.layout.objects.map((o) => ({ ...o, id: randomUUID() })) })),
            sortOrder: Math.max(...siblings.map((s) => s.sortOrder)) + 1,
            version: nextObjectVersion(),
          },
        });
        return { seq: made.seq, version: made.version.toString(), source: { id: map.seq, version: sourceVersion.toString() } };
      });
    }),

  /**
   * *Use the event's sizes* (K7c; docs/course-layout.md §10 "Which sizes a map draws"): a map that keeps
   * overprint sizes of its own (a flat row's `layout.appearance`, an older map's template sizes) stores its
   * layout without them, and draws the event's from then on. The whole `appearance` goes, its purple too (it
   * never prints). An older map becomes the map's own layout by this write (`writeFlatLayout`): its
   * `template_id`, `overrides` and `objects` are not written, and its window centre stays as it is. A map
   * without sizes of its own is refused and not written. Not an undo entry: nothing writes a map's own sizes.
   */
  useEventSizes: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Lets a printed map follow the event's sizes of circles, lines and numbers",
        description:
          "For an old map with sizes of its own, which it then loses. Refused when it has none.",
        risk: "write",
      },
    })
    .input(z.object({
      id: z.number().int().positive().describe("The map's number (seq)"),
      /** The map's `version` the client acts on; omitted: the row as it is. */
      baseVersion: baseVersionSchema.describe(sheetVersionText).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const map = await ctx.db.courseMap.findFirst({ where: { eventId: ctx.event.id, seq: input.id }, select: { id: true, seq: true } });
      if (!map) notFound();
      return ctx.db.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ version: bigint }[]>`
          SELECT "version" FROM "oxygen"."course_maps" WHERE "id" = ${map.id}::uuid FOR UPDATE`;
        const row = await tx.courseMap.findUniqueOrThrow({ where: { id: map.id }, include: { template: true } });
        if (isFrozenMapRow(row)) throw frozenRow(row);
        const now = rows[0]?.version ?? row.version;
        if (input.baseVersion !== undefined && now !== BigInt(input.baseVersion)) {
          const { template: _t, ...plain } = row;
          throw versionConflict({ kind: "sheet", id: map.seq, version: now.toString(), current: parseMap(plain), differing: null });
        }
        // The anchor rule (K4a): a row keeps a template until the legacy columns go.
        if (!row.template) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
        const read = readRowLayoutOrWhy(row);
        if (typeof read !== "object") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
        if ("unreadable" in read) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `The map's layout cannot be read: ${read.unreadable}` });
        const { appearance, ...layout } = read.layout;
        // Another purple alone is not a size of its own (`legacySizesOf`): the map draws the event's sizes already.
        if (!appearance || !legacySizesOf(appearance)) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Map "${row.name}" has no overprint sizes of its own: it draws the event's` });
        }
        const version = await writeFlatLayout(tx, row, layout);
        return { ok: true as const, version: version.toString() };
      });
    }),

  delete: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Deletes a printed map with its layout",
        description:
          "It cannot be brought back. The course and the objects shared with other maps stay.",
        risk: "write",
      },
    })
    .input(z.object({ id: z.number().int().positive().describe("The map's number (seq)") }))
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.db.courseMap.deleteMany({
        where: { seq: input.id, eventId: ctx.event.id },
      });
      if (result.count === 0) notFound();
      return { ok: true as const };
    }),

  reorder: coursesEditProcedure
    .meta({ mcp: { summary: "Sets the order of a course's printed maps", risk: "write" } })
    .input(
      z.object({
        courseId: z.number().int().positive().nullable().describe("The course's number; null for the maps that belong to no course"),
        mapIds: z.array(z.number().int().positive()).describe("The numbers of all its maps, the first first"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const maps = await ctx.db.courseMap.findMany({
        where: {
          eventId: ctx.event.id,
          course: input.courseId === null ? null : { seq: input.courseId },
          seq: { in: input.mapIds },
        },
        select: { id: true, seq: true, kind: true, courseId: true, classId: true },
      });
      if (maps.length !== new Set(input.mapIds).size) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Map order contains an unknown map",
        });
      }
      // A frozen row keeps its place too (K14, course-layout.md §6 "Old class rows"; K11, §8).
      const frozen = maps.find(isFrozenMapRow);
      if (frozen) throw frozenRow(frozen);
      await ctx.db.$transaction(
        input.mapIds.map((seq, sortOrder) =>
          ctx.db.courseMap.update({
            where: { id: maps.find((map) => map.seq === seq)!.id },
            data: { sortOrder, version: nextObjectVersion() },
          }),
        ),
      );
      return { ok: true as const };
    }),
});
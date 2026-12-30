import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { assertMayConsumeSource } from "../map-store/source-possession.js";
import { assertMayChangeShared, router, viewProcedure, coursesViewProcedure, kioskOrCoursesViewProcedure, coursesEditProcedure, coursesEditRaceProcedure, manageProcedure } from "../trpc.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { Prisma as PrismaNs } from "../generated/prisma/client.js";
import {
  controlStatusToValue,
  valueToControlStatus,
} from "../statusConvert.js";
import {
  type CourseSummary,
  type CourseDetail,
  type ControlDescription,
  type CourseDescriptionInstructions,
  type CourseOrderMode,
  type CourseVariantSummary,
  type ExpectedPosition,
  COURSE_ORDER_MODES,
  ControlStatus,
  pruneDescriptionInstructions,
  course as courseShared,
  encodeHlc,
  eventOverprintSchema,
  mapDocument,
  mapGeo,
  normaliseEventOverprint,
} from "@oxygen/shared";
import { copyCourseMaps, shareCourseObjects, sharePageObjects } from "../course-maps/copy-to-course.js";
import { readEventOverprint } from "../course-maps/overprint.js";
import { nodeRole } from "../sync/nodeIdentity.js";
import { DEFAULT_PRINT_QUALITY, PRINT_QUALITIES, parsePrintQuality, type PrintQuality } from "@oxygen/shared/print";

const orderModeSchema = z.enum(
  COURSE_ORDER_MODES as unknown as [CourseOrderMode, ...CourseOrderMode[]],
);
import {
  parseIOFCourseDataWithGeometry,
  type ParsedCourse,
  type ParsedCourseData,
  type ClassAssignment,
  type GeoJSONFeatureCollection,
} from "../iof-course-parser.js";
import { parseOCDCourseData } from "../ocd-course-parser.js";
import { isPpenContent, parsePpenCourseData } from "../ppen-course-parser.js";
import { resolveImportAlignment } from "../course-import-align.js";
import { enqueueAutoRoutes } from "../leg-routes-auto.js";
import { MARK_SEQ_BASE, allocateStartFinishCode, codeHolder, publicControlId } from "./control.js";
import { displayCode, isStartOrFinish } from "../control-id.js";
import { courseChecksFor } from "../course-checks.js";
import { lastWriter, othersPresent, PRESENCE_TTL_MS, touchPresence } from "../course-presence.js";
import {
  ocadBoundsToWgs84,
  computeMapNorthOffset,
  frameFromOcadCrs,
  mapMmToWgs84,
  type OcadCrs,
  type WGS84Bounds,
} from "../map-projection.js";
import {
  applyEventMap,
  applyMapRotationCorrection,
  type MapCalibrationPoint,
} from "../event-map.js";
import { copyClubColourSettings } from "../map-store/colour-settings.js";
import { canRemoveClubMap, latestVersionOrRefuse } from "../club-map-library.js";
import { cutRotationDeg, meridianStalenessFromDetection } from "../map-north.js";
import { documentNorth, eventPin } from "../map-store/event-document.js";
import { eventPatchVersion } from "../map-store/patches.js";
import { terrainDescriptor } from "../map-store/heightfield.js";
import { eventContourInterval, validContourInterval } from "../map-store/contour-interval.js";
import { enqueueContourInterval, eventsOnClubMap, requireMayChangeClubMapInterval } from "../map-store/contour-interval-apply.js";
import { canDownloadEventMap } from "../ocad-export.js";
import { loadEventCrs } from "../event-crs.js";
import { clearComputedClimbs, rebuildCourseLengths } from "../course-geometry.js";
import { isTypedClimb, refreshComputedClimbs, statedClimb } from "../course-climb.js";
import { markClimbPending } from "../course-climb-pending.js";
import { appendJournal } from "../journalEmit.js";
import {
  emitClassUpserted,
  emitCourseUpserted,
  courseUpsertPayload,
  controlUpsertPayload,
  classUpsertPayload,
} from "../referenceJournal.js";
import {
  assertCourseVersion,
  loadExplicitStructure,
  layerPropsOfStored,
  loadWireStructure,
  persistStructure,
  rewriteStructureFromColumns,
  rowKind,
  carryLegs,
  structureFromWire,
  uuidsOfPublicIds,
  courseLabelOffsets as labelOffsetsWithVariants,
} from "../course-structure.js";
import {
  assertMaterialisable,
  assertNotVariant,
  emitVariantSync,
  mergeSyncs,
  rootStructureOf,
  syncVariants,
  clearRemovedVariants,
  syncClassPool,
  type VariantSync,
} from "../course-variants.js";
import { baseVersionSchema } from "../version-conflict.js";
import { collectImportedObjects, importedLegProps, legBendsOfFeatures, legGapsOfFeatures } from "../course-import-structure.js";
import { nextServerHlc } from "../serverClock.js";
import { writeImportedObjects } from "../course-import-objects.js";
import {
  classMappingConflict,
  classPreselection,
  fileBlockers,
  heldCodeBlockers,
  loadImportState,
  planCourseImport,
  statedLength,
  type ImportBlocker,
} from "../course-import-plan.js";
import { inImportTransaction } from "../course-import-tx.js";

/** Course-level description-sheet instructions (specials + finish). */
const descriptionInstructionsSchema = z
  .object({
    specials: z
      .array(
        z.object({
          afterControlId: z.number().int().nullable().describe("The row comes after this control, by its id; null puts it after the start"),
          kind: z.string().min(1).max(20).describe("The IOF special instruction, such as 13.1"),
          lengthM: z.number().finite().nonnegative().describe("Metres, shown on the row").optional(),
        }),
      )
      .describe("Rows between the controls")
      .optional(),
    finish: z
      .object({
        kind: z.string().min(1).max(20).describe("The IOF finish instruction: 14.1, 14.2 or 14.3"),
        lengthM: z.number().finite().nonnegative().describe("Metres from the last control to the finish").optional(),
      })
      .describe("The last row")
      .optional(),
  })
  .nullable();

function instructionsDto(raw: unknown): CourseDescriptionInstructions | null {
  if (!raw || typeof raw !== "object") return null;
  return raw as CourseDescriptionInstructions;
}

function controlToken(codes: string, seq: number): string {
  const first = (codes ?? "").split(";")[0];
  const code = first ? parseInt(first, 10) : NaN;
  return String(Number.isFinite(code) ? code : seq);
}

function courseLabelOffsets(
  rows: Array<{
    labelDx: number | null;
    labelDy: number | null;
    control: { codes: string; seq: number };
  }>,
): Record<string, { dx: number; dy: number }> {
  const out: Record<string, { dx: number; dy: number }> = {};
  for (const row of rows) {
    if (row.labelDx == null || row.labelDy == null) continue;
    out[controlToken(row.control.codes, row.control.seq)] = {
      dx: row.labelDx,
      dy: row.labelDy,
    };
  }
  return out;
}

// ─── Class-name matching for the import preview ─────────────

export type ClassMatchType = "exact" | "normalized" | "substring" | "none";

export function normalizeClassName(name: string): string {
  return name.toLowerCase().replace(/[\s.,;:_\-/\\]+/g, "");
}

export function findBestClassMatch<T extends { id: string; name: string; seq: number }>(
  xmlClassName: string,
  dbClasses: T[],
): { id: string; seq: number; name: string; matchType: Exclude<ClassMatchType, "none"> } | null {
  const lower = xmlClassName.toLowerCase();
  const exact = dbClasses.find((c) => c.name.toLowerCase() === lower);
  if (exact) return { id: exact.id, seq: exact.seq, name: exact.name, matchType: "exact" };

  const xmlNorm = normalizeClassName(xmlClassName);
  if (xmlNorm.length === 0) return null;

  const normExact = dbClasses.find((c) => normalizeClassName(c.name) === xmlNorm);
  if (normExact) {
    return { id: normExact.id, seq: normExact.seq, name: normExact.name, matchType: "normalized" };
  }

  let best: { class: T; normLen: number } | null = null;
  for (const c of dbClasses) {
    const dbNorm = normalizeClassName(c.name);
    if (dbNorm.length === 0) continue;
    if (!dbNorm.includes(xmlNorm) && !xmlNorm.includes(dbNorm)) continue;
    if (!best || dbNorm.length > best.normLen) best = { class: c, normLen: dbNorm.length };
  }
  return best
    ? { id: best.class.id, seq: best.class.seq, name: best.class.name, matchType: "substring" }
    : null;
}

/**
 * Class assignments used by the import preview. When the file contains
 * none — e.g. an OCAD export whose Course Setting project had no
 * classes defined — fall back to treating each course name as its own
 * class name. Course setters commonly name courses directly after
 * classes ("D10", "H14", "U1"), so running the course names through
 * the auto-matcher recovers the mapping; anything that doesn't match
 * still gets a preview row with a manual class dropdown.
 */
export function deriveClassAssignments(parsed: {
  courses: Array<{ name: string }>;
  classAssignments: ClassAssignment[];
}): { assignments: ClassAssignment[]; fromCourseNames: boolean } {
  if (parsed.classAssignments.length > 0 || parsed.courses.length === 0) {
    return { assignments: parsed.classAssignments, fromCourseNames: false };
  }
  return {
    assignments: parsed.courses.map((c) => ({
      className: c.name,
      courseName: c.name,
    })),
    fromCourseNames: true,
  };
}

/** A course file as an MCP call gives it (docs/system/mcp.md §6.7). */
const COURSE_FILES = { xmlContent: { takes: ["xml"], as: "text" }, ocdBase64: { takes: ["ocd"], as: "base64" } } as const;
const importXmlField = z.string().optional().describe("The file when it is IOF XML 3.0 or Purple Pen (.ppen), as text");
const importOcdField = z.string().optional().describe("The file when it is OCAD (.ocd), in base64");

/**
 * Parse IOF XML, Purple Pen `.ppen`, or OCAD OCD into the unified
 * ParsedCourseData. XML payloads are sniffed by root element so the
 * client can send both IOF and ppen as `xmlContent`.
 */
function parseCourseFile(input: {
  xmlContent?: string;
  ocdBase64?: string;
}): ParsedCourseData {
  // A file the parsers refuse is the operator's to fix, not a server fault.
  try {
    if (input.ocdBase64) {
      return parseOCDCourseData(Buffer.from(input.ocdBase64, "base64"));
    }
    if (input.xmlContent) {
      if (isPpenContent(input.xmlContent)) {
        return parsePpenCourseData(input.xmlContent);
      }
      return parseIOFCourseDataWithGeometry(input.xmlContent);
    }
  } catch (error) {
    throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : String(error), cause: error });
  }
  throw new TRPCError({ code: "BAD_REQUEST", message: "No course data: supply xmlContent or ocdBase64" });
}

/** The consequence list's blockers, worded for the error a refused import throws. */
function blockerMessage(b: ImportBlocker): string {
  switch (b.code) {
    case "no_courses":
      return "The file holds no courses (is it the map file rather than the course file?)";
    case "duplicate_control":
      return `The file lists control ${b.ids[0]} more than once`;
    case "duplicate_start_finish":
      return `The file's ${b.ids.join(" and ")} would both become the same start or finish`;
    case "duplicate_crossing":
      return `The file lists crossing point ${b.ids[0]} more than once`;
    case "duplicate_course":
      return `The file lists course ${b.ids[0]} more than once`;
    case "held_code":
      return `Control code ${b.ids[0]} is held by ${b.holders?.[0] ?? "a start or finish"}`;
  }
}

async function getCourseBySeq(
  db: PrismaClient,
  eventId: bigint,
  seq: number,
) {
  const c = await db.course.findFirst({
    where: { eventId, seq, removed: false },
  });
  if (!c) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Course ${seq} not found`,
    });
  }
  return c;
}

async function getClassBySeq(
  db: PrismaClient | PrismaNs.TransactionClient,
  eventId: bigint,
  seq: number,
) {
  const row = await db.class.findFirst({
    where: { eventId, seq, removed: false },
  });
  if (!row) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Class ${seq} not found`,
    });
  }
  return row;
}

/**
 * Resolve a public control id (the primary punch code, e.g. 31) to the
 * internal control UUID. Falls back to matching by `seq` for backwards
 * compatibility with legacy clients that still reference controls by
 * their per-event sequence number.
 */
async function controlSeqToId(
  db: PrismaClient,
  eventId: bigint,
  publicId: number,
): Promise<string> {
  const target = String(publicId);
  // Primary match: any control whose first code equals publicId.
  const candidates = await db.control.findMany({
    where: { eventId, removed: false },
    select: { id: true, codes: true, seq: true },
  });
  const byCode = candidates.find((c) => {
    const first = c.codes.split(";")[0];
    return first && first.trim() === target;
  });
  if (byCode) return byCode.id;
  const bySeq = candidates.find((c) => c.seq === publicId);
  if (bySeq) return bySeq.id;
  throw new TRPCError({
    code: "NOT_FOUND",
    message: `Control ${publicId} not found`,
  });
}

/**
 * Resolve a public control id to a control row that must have the given
 * start/finish role. Used by course.update's start/finish assignment.
 */
async function resolveRoleControl(
  db: PrismaClient,
  eventId: bigint,
  publicId: number,
  role: "start" | "finish",
): Promise<{ id: string; name: string }> {
  const uuid = await controlSeqToId(db, eventId, publicId);
  const row = await db.control.findUnique({
    where: { id: uuid },
    select: { id: true, name: true, status: true },
  });
  if (!row || row.status !== role) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Control ${publicId} is not a ${role} control`,
    });
  }
  return row;
}

/**
 * Resolve a course's status-aware ExpectedPosition[] used by the offline
 * matcher and start-list / dashboard pre-computations. Accepts a
 * `$transaction` client so transactional callers (storeReadoutImpl) work.
 */
export async function resolveCourseExpectedPositions(
  db: PrismaClient | import("../generated/prisma/client.js").Prisma.TransactionClient,
  courseId: string,
): Promise<ExpectedPosition[]> {
  const rows = await db.courseControl.findMany({
    where: { courseId },
    include: { control: true },
    orderBy: { position: "asc" },
  });

  const positions: ExpectedPosition[] = [];
  let prevWasBadNoTiming = false;
  for (const row of rows) {
    const ctrl = row.control;
    const codes = (ctrl.codes ?? "")
      .split(";")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n) && n > 0);
    const statusVal = controlStatusToValue(ctrl.status);
    let skip = false;
    let noTiming = false;
    switch (statusVal) {
      case ControlStatus.Bad:
      case ControlStatus.Optional:
      case ControlStatus.BadNoTiming:
        skip = true;
        break;
      case ControlStatus.NoTiming:
        noTiming = true;
        break;
    }
    if (prevWasBadNoTiming && !skip) noTiming = true;
    prevWasBadNoTiming = statusVal === ControlStatus.BadNoTiming;
    positions.push({ codes, skipMatching: skip, noTimingLeg: noTiming });
  }
  return positions;
}

async function loadCourseDetail(
  db: PrismaClient,
  eventId: bigint,
  seq: number,
): Promise<CourseDetail> {
  const c = await getCourseBySeq(db, eventId, seq);
  const ccs = await db.courseControl.findMany({
    where: { courseId: c.id },
    include: { control: { select: { seq: true, codes: true } } },
    orderBy: { position: "asc" },
  });
  const classes = await db.class.findMany({
    where: { eventId, courseId: c.id, removed: false },
    select: { id: true, seq: true, name: true },
    orderBy: { seq: "asc" },
  });
  const runnerCounts = classes.length
    ? await db.runner.groupBy({
        by: ["classId"],
        _count: { classId: true },
        where: {
          eventId,
          classId: { in: classes.map((cl) => cl.id) },
          removed: false,
        },
      })
    : [];
  const runnerCountMap = new Map<string, number>(
    runnerCounts.map((rc) => [rc.classId ?? "", rc._count.classId]),
  );
  // Resolve the explicit start/finish assignment to public ids (same
  // mapping course.list uses).
  const sfControls = await db.control.findMany({
    where: { eventId, removed: false, status: { in: ["start", "finish"] } },
    select: { id: true, seq: true, codes: true, name: true, status: true },
  });
  const startRow = c.startName
    ? sfControls.find((x) => x.status === "start" && x.name === c.startName)
    : undefined;
  const finishRow = c.finishControlId
    ? sfControls.find((x) => x.status === "finish" && x.id === c.finishControlId)
    : undefined;
  return {
    id: c.seq,
    name: c.name,
    startControlId: startRow ? publicControlId(startRow) : null,
    finishControlId: finishRow ? publicControlId(finishRow) : null,
    controls: ccs
      .map((cc) => {
        const first = (cc.control.codes ?? "").split(";")[0];
        const code = first ? parseInt(first, 10) : NaN;
        return String(Number.isFinite(code) ? code : cc.control.seq);
      })
      .join(";"),
    controlCount: ccs.length,
    length: c.lengthM,
    climb: c.climbM,
    climbSource: climbSourceOf(c),
    winnerPaceSPerKm: c.winnerPaceSPerKm,
    numberOfMaps: c.numberOfMaps,
    orderMode: c.orderMode as CourseOrderMode,
    firstAsStart: c.firstAsStart,
    lastAsFinish: c.lastAsFinish,
    controlCodes: ccs.map((cc) => {
      const first = (cc.control.codes ?? "").split(";")[0] ?? "";
      const code = first ? parseInt(first, 10) : NaN;
      return {
        id: Number.isFinite(code) ? code : cc.control.seq,
        code: first,
      };
    }),
    classes: classes.map((cl) => ({
      classId: cl.seq,
      className: cl.name,
      runnerCount: runnerCountMap.get(cl.id) ?? 0,
    })),
    descriptionInstructions: instructionsDto(c.descriptionInstructions),
    labelOffsets: courseLabelOffsets(ccs),
    version: c.version.toString(),
    parentCourseId: c.parentCourseId
      ? (await db.course.findUnique({ where: { id: c.parentCourseId }, select: { seq: true } }))?.seq ?? null
      : null,
    variantKey: c.variantKey,
    ...(await loadWireStructure(db, eventId, c.id).then(({ structure, stored }) => ({
      structure,
      structureStored: stored,
    }))),
  };
}

/** A stored climb's source as the clients read it (docs/course-elevation.md §6 "Read rule"): a climb without a source is a typed one. */
const climbSourceOf = (c: { climbM: number; climbSource: string | null }): "manual" | "file" | "computed" | null =>
  c.climbM === 0 ? null : c.climbSource === "computed" ? "computed" : c.climbSource === "file" ? "file" : "manual";

/** What `importCourses` parses and checks before its transaction opens (course-layer.md §6.4). */
interface PreparedCourseImport {
  alignment: Awaited<ReturnType<typeof resolveImportAlignment>>;
  ocdCrs: mapGeo.PaperFrame | null;
}

/**
 * The import's work outside the transaction: parsing, alignment, the OCAD
 * CRS and the refusals the file earns on its own, so a refused or slow file
 * never holds a connection or the event's import lock.
 */
async function prepareCourseImport<I extends { xmlContent?: string; ocdBase64?: string; replaceAll: boolean; classMapping?: Record<string, number[]> }>(
  ctx: { db: PrismaClient; event: { id: bigint } },
  input: I,
): Promise<PreparedCourseImport> {
  const eventId = ctx.event.id;
  const alignment = await resolveImportAlignment(ctx.db, eventId, parseCourseFile(input));
  const parsed = alignment.parsed;
  const blockers = fileBlockers(parsed, { replaceAll: input.replaceAll });
  if (blockers.length > 0) {
    throw new TRPCError({ code: "BAD_REQUEST", message: blockerMessage(blockers[0]) });
  }
  const mappingConflict = classMappingConflict(input.classMapping);
  if (mappingConflict) {
    const cls = await ctx.db.class.findFirst({ where: { eventId, seq: mappingConflict.classSeq }, select: { name: true } });
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Class ${cls?.name ?? mappingConflict.classSeq} is mapped to several courses: ${mappingConflict.courseNames.join(", ")}`,
    });
  }
      // ── 0a. Resolve WGS84 lat/lng for OCD imports ───────────
  //
  // The OCD parser only knows map-mm coordinates and emits
  // `lat: 0, lng: 0` for every control. If we write those zeros
  // through, two things break:
  //   1. Subsequent reads see (0, 0) and plot controls at the
  //      equator, so they disappear off the map.
  //   2. Re-importing an OCD bundle silently clobbers any
  //      previously-resolved lat/lng (e.g. imported earlier via
  //      IOF XML or computed on the fly by `controlCoordinates`).
  //
  // Fix: after import alignment, use the event map's corrected CRS
  // to convert each control's (mapX, mapY) → WGS84 up-front.
  // Controls whose CRS we don't
  // support fall back to lat/lng = null below, and
  // `controlCoordinates` keeps its on-the-fly conversion as a
  // belt-and-braces fallback. IOF XML imports already carry good
  // lat/lng from the parser and are not affected.
  let ocdCrs: mapGeo.PaperFrame | null = null;
  if (input.ocdBase64) {
    // Alignment has already put parsed map-mm coordinates into the
    // event map's paper space, so convert them with that map's
    // corrected CRS rather than the raw CRS embedded in the import.
    ocdCrs = await loadEventCrs(ctx.db, eventId);
    // A standalone OCD course bundle can be imported before the event
    // has a base map. In that case its own CRS remains the only valid
    // conversion source.
    if (!ocdCrs) {
      try {
        const ocadMod = await import("ocad2geojson");
        const readOcad = (ocadMod as Record<string, unknown>).readOcad as (
          buf: Buffer,
          opts?: Record<string, unknown>,
        ) => Promise<{ getCrs(): OcadCrs }>;
        const imported = await readOcad(
          Buffer.from(input.ocdBase64, "base64"),
          { quietWarnings: true },
        );
        ocdCrs = frameFromOcadCrs(imported.getCrs());
      } catch (error) {
        console.warn("[importCourses] OCAD CRS load failed:", error);
      }
    }
  }
  return { alignment, ocdCrs };
}

export const courseRouter = router({
  /**
   * The course list without layout: name, length, climb and control count.
   * `event.view` is enough, so classes can be given courses and the course
   * names shown while the layout is embargoed (permissions.ts `coursesReleased`).
   */
  summaries: viewProcedure
    .meta({
      mcp: {
        summary: "Lists the courses with length, climb and number of controls, without their layout",
        description: "Also answers while the courses are not released. Lengths and climbs are metres.",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const courses = await ctx.db.course.findMany({
      where: { eventId: ctx.event.id, removed: false },
      orderBy: { name: "asc" },
      select: { id: true, seq: true, name: true, lengthM: true, climbM: true, numberOfMaps: true, _count: { select: { courseControls: true } } },
    });
    return courses.map((c) => ({
      id: c.seq,
      name: c.name,
      length: c.lengthM,
      climb: c.climbM,
      numberOfMaps: c.numberOfMaps,
      controlCount: c._count.courseControls,
    }));
  }),

  list: kioskOrCoursesViewProcedure
    .meta({
      mcp: {
        summary: "Lists the courses with their controls in order, start, finish and map settings",
        description: "`id` is the course's number, which other operations take. `controls` is the punch codes in order. Lengths and climbs are metres. A climb whose climbSource is computed follows the best routes between the controls, which are looked for in the background: for some minutes after a control or course changed it can still move, so read it again before printing. `version` is the row's token for a later edit.",
        risk: "read",
      },
    })
    .query(async ({ ctx }): Promise<CourseSummary[]> => {
    const eventId = ctx.event.id;
    const courses = await ctx.db.course.findMany({
      where: { eventId, removed: false },
      orderBy: { name: "asc" },
    });
    const courseIds = courses.map((c) => c.id);
    const ccs = courseIds.length
      ? await ctx.db.courseControl.findMany({
          where: { courseId: { in: courseIds } },
          include: { control: { select: { seq: true, codes: true } } },
          orderBy: [{ courseId: "asc" }, { position: "asc" }],
        })
      : [];
    // Build a per-course ordered controls string. The web `MapPanel`
    // fallback leg renderer relies on this when a course isn't the
    // currently-highlighted one (which uses the richer `controlCodes`
    // from `course.detail`). Without it, non-highlighted courses render
    // controls but no leg lines.
    const controlsByCourse = new Map<string, string[]>();
    const offsetsByCourse = new Map<string, Record<string, { dx: number; dy: number }>>();
    for (const cc of ccs) {
      const token = controlToken(cc.control.codes, cc.control.seq);
      const arr = controlsByCourse.get(cc.courseId) ?? [];
      arr.push(token);
      controlsByCourse.set(cc.courseId, arr);
      if (cc.labelDx != null && cc.labelDy != null) {
        const rec = offsetsByCourse.get(cc.courseId) ?? {};
        rec[token] = { dx: cc.labelDx, dy: cc.labelDy };
        offsetsByCourse.set(cc.courseId, rec);
      }
    }
    // Resolve start/finish assignments to public ids so the course
    // editor can show and change which start/finish each course uses.
    const sfControls = await ctx.db.control.findMany({
      where: {
        eventId,
        removed: false,
        status: { in: ["start", "finish"] },
      },
      select: { id: true, seq: true, codes: true, name: true, status: true },
    });
    const startIdByName = new Map(
      sfControls
        .filter((c) => c.status === "start")
        .map((c) => [c.name, publicControlId(c)] as const),
    );
    const finishIdByUuid = new Map(
      sfControls
        .filter((c) => c.status === "finish")
        .map((c) => [c.id, publicControlId(c)] as const),
    );
    const allControls = await ctx.db.control.findMany({ where: { eventId }, select: { id: true, seq: true, codes: true } });
    // A variant names its root by seq (docs/course-layer.md §12); a live child has a live root.
    const seqOfCourse = new Map(courses.map((c) => [c.id, c.seq]));
    const publicIdOf = new Map(allControls.map((c) => [c.id, publicControlId({ codes: c.codes ?? "", seq: c.seq })]));
    return courses.map(
      (c): CourseSummary => {
        const tokens = controlsByCourse.get(c.id) ?? [];
        const layerProps = layerPropsOfStored(c.structure, (uuid) => publicIdOf.get(uuid));
        return {
          id: c.seq,
          name: c.name,
          controls: tokens.join(";"),
          controlCount: tokens.length,
          length: c.lengthM,
          climb: c.climbM,
          climbSource: climbSourceOf(c),
          winnerPaceSPerKm: c.winnerPaceSPerKm,
          numberOfMaps: c.numberOfMaps,
          orderMode: c.orderMode as CourseOrderMode,
          firstAsStart: c.firstAsStart,
          lastAsFinish: c.lastAsFinish,
          startControlId: c.startName
            ? startIdByName.get(c.startName) ?? null
            : null,
          finishControlId: c.finishControlId
            ? finishIdByUuid.get(c.finishControlId) ?? null
            : null,
          descriptionInstructions: instructionsDto(c.descriptionInstructions),
          labelOffsets: offsetsByCourse.get(c.id) ?? {},
          ...layerProps,
          version: c.version.toString(),
          parentCourseId: c.parentCourseId ? seqOfCourse.get(c.parentCourseId) ?? null : null,
          variantKey: c.variantKey,
        };
      },
    );
  }),

  detail: coursesViewProcedure
    .meta({
      mcp: {
        summary: "One course in full: its controls with codes, legs, descriptions and classes",
        risk: "read",
      },
    })
    .input(z.object({ id: z.number().int().describe("The course's number") }))
    .query(async ({ ctx, input }) =>
      loadCourseDetail(ctx.db, ctx.event.id, input.id),
    ),

  getById: coursesViewProcedure
    .meta({ mcp: { hidden: "Same answer as course.detail, kept for older web bundles." } })
    .input(z.object({ id: z.number().int() }))
    .query(async ({ ctx, input }) =>
      loadCourseDetail(ctx.db, ctx.event.id, input.id),
    ),

  /**
   * The live variants of a root course in key order (docs/course-layer.md
   * §12): `[]` for a course without groups, and for a variant itself.
   */
  variantList: kioskOrCoursesViewProcedure
    .meta({
      mcp: {
        summary: "Lists the variants of a course with forks or loops, with length and runners each",
        description: "Empty for a course without variants.",
        risk: "read",
      },
    })
    .input(z.object({ courseId: z.number().int().describe("The root course's number") }))
    .query(async ({ ctx, input }): Promise<CourseVariantSummary[]> => {
      const c = await getCourseBySeq(ctx.db, ctx.event.id, input.courseId);
      const rows = await ctx.db.course.findMany({
        where: { parentCourseId: c.id, removed: false },
        orderBy: { variantKey: "asc" },
        select: { id: true, seq: true, variantKey: true, lengthM: true },
      });
      // Runners per variant, every class on the root (F6b; F8's copies read it).
      const counts = rows.length
        ? await ctx.db.runner.groupBy({
            by: ["courseId"],
            where: { courseId: { in: rows.map((r) => r.id) }, removed: false },
            _count: { _all: true },
          })
        : [];
      const byCourse = new Map(counts.map((g) => [g.courseId, g._count._all]));
      return rows.map((r) => ({
        variantKey: r.variantKey ?? "",
        courseId: r.seq,
        lengthM: r.lengthM,
        runnerCount: byCourse.get(r.id) ?? 0,
      }));
    }),

  create: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Creates a course from controls in order",
        description:
          "The controls must exist: control.create makes them. The event's start and finish with the lowest numbers are used until course.update names others. The length is measured along the legs.",
        risk: "write",
        example: { name: "H21", controlIds: [31, 32, 33], linkClassId: 4 },
      },
    })
    .input(
      z.object({
        name: z.string().min(1).describe("The course's name"),
        length: z.number().int().optional().default(0).describe("Metres; 0 measures it on the map"),
        climb: z.number().int().nullable().optional().default(0).describe("Metres; 0 or null computes it where there is height data"),
        numberOfMaps: z.number().int().optional().default(0).describe("How many maps there are. Registration counts down from it and stops offering the class when none is left; 0 for no limit"),
        orderMode: orderModeSchema.optional().default("ordered").describe("Whether the controls are taken in order or freely"),
        firstAsStart: z.boolean().optional().default(false).describe("The first control is the start"),
        lastAsFinish: z.boolean().optional().default(false).describe("The last control is the finish"),
        controlIds: z.array(z.number().int()).optional().default([]).describe("The controls in order, by id: the punch code. The same control may come twice"),
        linkClassId: z.number().int().describe("Give the course to this class, by its number; refused when the class has a course").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const controlUuids =
        input.controlIds.length > 0
          ? await Promise.all(
              input.controlIds.map((seq) =>
                controlSeqToId(ctx.db, ctx.event.id, seq),
              ),
            )
          : [];
      // Table writes + course.upserted journal entry commit together.
      const created = await ctx.db.$transaction(async (tx) => {
        const c = await tx.course.create({
          data: {
            eventId: ctx.event.id,
            name: input.name,
            lengthM: input.length,
            ...statedClimb(input.climb, "manual"),
            numberOfMaps: input.numberOfMaps,
            orderMode: input.orderMode,
            firstAsStart: input.firstAsStart,
            lastAsFinish: input.lastAsFinish,
          },
          select: { id: true, seq: true },
        });
        if (controlUuids.length > 0) {
          await tx.courseControl.createMany({
            data: controlUuids.map((uuid, idx) => ({
              courseId: c.id,
              position: idx + 1,
              controlId: uuid,
            })),
          });
          // Derive legs and length from the control positions. An
          // explicit length wins over the computed one.
          await rebuildCourseLengths(tx, ctx.event.id, [c.id], {
            updateLength: input.length === undefined || input.length === 0,
          });
        }
        if (input.linkClassId !== undefined) {
          const classRow = await getClassBySeq(
            tx,
            ctx.event.id,
            input.linkClassId,
          );
          if (classRow.courseId) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Class ${input.linkClassId} already has a course`,
            });
          }
          await tx.class.update({
            where: { id: classRow.id },
            data: { courseId: c.id },
          });
          await emitClassUpserted(tx, ctx.event.id, classRow.id);
        }
        await rewriteStructureFromColumns(tx, ctx.event.id, c.id);
        const version = await emitCourseUpserted(tx, ctx.event.id, c.id);
        return { ...c, version };
      });
      return { id: created.seq, version: created.version.toString() };
    }),

  clone: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Copies a course under a new name, with its controls and its variations",
        description:
          "The copy has no class and no extra rows in its control description. With `maps` it gets copies of the course's printed maps, and with `objects` what is drawn on the course's map; without them it has neither.",
        risk: "write",
      },
    })
    .input(
      z.object({
        id: z.number().int().describe("The number of the course to copy"),
        name: z.string().trim().min(1).describe("The copy's name; no other course may have it"),
        maps: z.boolean().default(false).describe("Copy the course's printed maps too. Objects on the page that several maps share are then on the copies as well"),
        objects: z.boolean().default(false).describe("Put the objects on the terrain that name this course (lines, areas, texts, images, filters) on the copy as well. They stay one object: a later change shows on both"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // The box's maps and objects are the cloud's (shared/cloud-ownership.ts); the course itself is written here.
      if ((input.maps || input.objects) && nodeRole() === "venue") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "On a venue computer a course is copied without its maps and objects" });
      }
      const source = await getCourseBySeq(ctx.db, ctx.event.id, input.id);
      const conflict = await ctx.db.course.findFirst({
        where: {
          eventId: ctx.event.id,
          removed: false,
          name: input.name,
        },
        select: { id: true },
      });
      if (conflict) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Course "${input.name}" already exists`,
        });
      }

      const cloned = await ctx.db.$transaction(async (tx) => {
        const created = await tx.course.create({
          data: {
            eventId: ctx.event.id,
            name: input.name,
            // A typed climb is copied; a computed one is the copy's own to compute.
            ...(isTypedClimb(source) ? { climbM: source.climbM, climbSource: source.climbSource ?? "manual" } : {}),
            numberOfMaps: source.numberOfMaps,
            orderMode: source.orderMode,
            startName: source.startName,
            legs: source.legs,
            firstAsStart: source.firstAsStart,
            lastAsFinish: source.lastAsFinish,
            finishControlId: source.finishControlId,
            shorten: source.shorten,
          },
          select: { id: true, seq: true },
        });
        const controls = await tx.courseControl.findMany({
          where: { courseId: source.id },
          select: { position: true, controlId: true, labelDx: true, labelDy: true },
          orderBy: { position: "asc" },
        });
        if (controls.length > 0) {
          await tx.courseControl.createMany({
            data: controls.map((control) => ({
              courseId: created.id,
              position: control.position,
              controlId: control.controlId,
              labelDx: control.labelDx,
              labelDy: control.labelDy,
            })),
          });
        }
        // The clone copies the columns, so the source's structure (legs
        // included) describes it too.
        const { structure } = await loadExplicitStructure(tx, ctx.event.id, source.id);
        await tx.course.update({
          where: { id: created.id },
          data: { structure: { ...structure, id: created.id } as unknown as PrismaNs.InputJsonValue },
        });
        await rebuildCourseLengths(tx, ctx.event.id, [created.id], {
          updateLength: true,
        });
        // A root's clone is a root: its variants are materialised under it,
        // with the source's label offsets (its variants' included, §12). A
        // variant's clone is a plain course (no parent).
        const variants = rootStructureOf(structure)
          ? await syncVariants(tx, ctx.event.id, created.id, {
              labelOffsets: await labelOffsetsWithVariants(tx, source.id),
            })
          : null;
        const version = await emitCourseUpserted(tx, ctx.event.id, created.id);
        if (variants) await emitVariantSync(tx, ctx.event.id, variants);
        // A variant prints its root's maps, and scopes name the root.
        const printed = source.parentCourseId
          ? await tx.course.findUniqueOrThrow({ where: { id: source.parentCourseId }, select: { id: true, name: true } })
          : source;
        const maps = input.maps ? await copyCourseMaps(tx, ctx.event.id, printed, { id: created.id, name: input.name }, printed.id !== source.id) : [];
        const pageObjects = input.maps ? await sharePageObjects(tx, ctx.event.id, printed.id, created.id) : [];
        const objects = input.objects ? await shareCourseObjects(tx, ctx.event.id, printed.id, created.id) : [];
        return { ...created, version, maps, pageObjects, objects };
      }, { timeout: 30_000, maxWait: 10_000 });

      return {
        id: cloned.seq,
        name: input.name,
        version: cloned.version.toString(),
        /** The copies of the printed maps, and the shared objects that are on them now. */
        maps: cloned.maps,
        pageObjects: cloned.pageObjects,
        objects: cloned.objects,
      };
    }),

  update: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Changes a course: its name, controls, start, finish, length, climb or description",
        description:
          "Only the fields given are changed. controlIds replaces the whole sequence. " +
          "A course with variations takes its sequence from course.setStructure, and a variant is changed through its root course.",
        risk: "write",
      },
    })
    .input(
      z.object({
        id: z.number().int().describe("The course's number"),
        name: z.string().min(1).describe("A new name").optional(),
        length: z.number().int().describe("Metres, instead of the measured length").optional(),
        climb: z.number().int().nullable().describe("Metres; 0 or null goes back to the computed climb").optional(),
        /** The expected winner pace, seconds per km (docs/course-elevation.md §7.8); null clears it. */
        winnerPaceSPerKm: z.number().int().min(courseShared.WINNER_PACE_MIN_S).max(courseShared.WINNER_PACE_MAX_S).nullable().describe("The pace expected of the winner, seconds per kilometre; null clears it").optional(),
        numberOfMaps: z.number().int().describe("How many maps there are. Registration counts down from it and stops offering the class when none is left; 0 for no limit").optional(),
        orderMode: orderModeSchema.describe("Whether the controls are taken in order or freely").optional(),
        firstAsStart: z.boolean().describe("The first control is the start").optional(),
        lastAsFinish: z.boolean().describe("The last control is the finish").optional(),
        controlIds: z.array(z.number().int()).describe("The controls in order, by id: the punch code. The same control may come twice").optional(),
        /**
         * Assign a specific event start/finish control to this course
         * (public control id: its code, or the seq of a legacy code-less row).
         * `null` clears the assignment back to the lowest-seq default;
         * `undefined` leaves it unchanged.
         */
        startControlId: z.number().int().nullable().describe("The start, by its control id; null goes back to the event's first start").optional(),
        finishControlId: z.number().int().nullable().describe("The finish, by its control id; null goes back to the event's first finish").optional(),
        descriptionInstructions: descriptionInstructionsSchema.describe("The extra rows of the control description; null clears them").optional(),
        /** The course's `version` the client edited from; stale → CONFLICT (docs/course-layer.md §7). */
        baseVersion: baseVersionSchema.describe("The course's version as you read it").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const c = await getCourseBySeq(ctx.db, ctx.event.id, input.id);
      // A variant is written through its root; a root's sequence through
      // its structure — every field below that rewrites the structure from
      // the columns would flatten its groups (docs/course-layer.md §12).
      assertNotVariant(c);
      const isRoot = rootStructureOf(c.structure) !== null;
      if (
        isRoot &&
        (input.controlIds !== undefined ||
          input.startControlId !== undefined ||
          input.finishControlId !== undefined ||
          input.orderMode !== undefined ||
          input.firstAsStart !== undefined ||
          input.lastAsFinish !== undefined)
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "ROOT_HAS_VARIATIONS: a course with variations changes its sequence through course.setStructure",
        });
      }
      const data: Record<string, unknown> = {};
      if (input.name !== undefined) data.name = input.name;
      if (input.length !== undefined) data.lengthM = input.length;
      // A typed climb is the course's; none (0 or null) hands it back to the computed one (course-elevation.md §6).
      if (input.climb !== undefined) {
        Object.assign(data, statedClimb(input.climb, "manual"));
        markClimbPending(ctx.event.id, [c.id]);
      }
      if (input.winnerPaceSPerKm !== undefined) data.winnerPaceSPerKm = input.winnerPaceSPerKm;
      if (input.numberOfMaps !== undefined)
        data.numberOfMaps = input.numberOfMaps;
      if (input.orderMode !== undefined) data.orderMode = input.orderMode;
      if (input.firstAsStart !== undefined)
        data.firstAsStart = input.firstAsStart;
      if (input.lastAsFinish !== undefined)
        data.lastAsFinish = input.lastAsFinish;
      // Start/finish assignment. Courses reference starts by name
      // (startName) and finishes by row id (finishControlId) — resolve
      // the public id and validate the role.
      if (input.startControlId !== undefined) {
        if (input.startControlId === null) {
          data.startName = "";
        } else {
          const start = await resolveRoleControl(
            ctx.db,
            ctx.event.id,
            input.startControlId,
            "start",
          );
          data.startName = start.name;
        }
      }
      if (input.finishControlId !== undefined) {
        if (input.finishControlId === null) {
          data.finishControlId = null;
        } else {
          const finish = await resolveRoleControl(
            ctx.db,
            ctx.event.id,
            input.finishControlId,
            "finish",
          );
          data.finishControlId = finish.id;
        }
      }
      const startFinishChanged =
        input.startControlId !== undefined ||
        input.finishControlId !== undefined;
      const controlUuids =
        input.controlIds !== undefined && input.controlIds.length > 0
          ? await Promise.all(
              input.controlIds.map((seq) =>
                controlSeqToId(ctx.db, ctx.event.id, seq),
              ),
            )
          : [];
      if (input.descriptionInstructions !== undefined) {
        // When the sequence is also changing, prune specials that would
        // otherwise dangle off a control that's leaving the course.
        const nextIds =
          input.controlIds !== undefined
            ? new Set(input.controlIds)
            : undefined;
        const pruned =
          nextIds && input.descriptionInstructions
            ? pruneDescriptionInstructions(
                input.descriptionInstructions,
                nextIds,
              )
            : input.descriptionInstructions;
        data.descriptionInstructions =
          pruned === null ? PrismaNs.DbNull : pruned;
      } else if (input.controlIds !== undefined) {
        // Sequence-only update: keep instructions but drop orphans.
        const pruned = pruneDescriptionInstructions(
          instructionsDto(c.descriptionInstructions),
          new Set(input.controlIds),
        );
        if (
          JSON.stringify(pruned) !==
          JSON.stringify(c.descriptionInstructions)
        ) {
          data.descriptionInstructions =
            pruned === null ? PrismaNs.DbNull : pruned;
        }
      }
      // Table writes + course.upserted journal entry commit together.
      const version = await ctx.db.$transaction(async (tx) => {
        await assertCourseVersion(tx, ctx.event.id, c, input.baseVersion);
        await tx.course.update({ where: { id: c.id }, data });
        if (input.controlIds !== undefined) {
          const existing = await tx.courseControl.findMany({
            where: { courseId: c.id },
            select: { controlId: true, labelDx: true, labelDy: true },
          });
          const offsetByControl = new Map<string, { dx: number; dy: number }>();
          for (const row of existing) {
            if (
              row.labelDx != null &&
              row.labelDy != null &&
              !offsetByControl.has(row.controlId)
            ) {
              offsetByControl.set(row.controlId, {
                dx: row.labelDx,
                dy: row.labelDy,
              });
            }
          }
          await tx.courseControl.deleteMany({ where: { courseId: c.id } });
          if (controlUuids.length > 0) {
            await tx.courseControl.createMany({
              data: controlUuids.map((uuid, idx) => {
                const off = offsetByControl.get(uuid);
                return {
                  courseId: c.id,
                  position: idx + 1,
                  controlId: uuid,
                  ...(off ? { labelDx: off.dx, labelDy: off.dy } : {}),
                };
              }),
            });
          }
        }
        if (
          input.controlIds !== undefined ||
          startFinishChanged ||
          input.orderMode !== undefined ||
          input.firstAsStart !== undefined ||
          input.lastAsFinish !== undefined
        ) {
          // The linear shortcut: the structure becomes the one the
          // columns now describe (legs kept where the leg is unchanged).
          await rewriteStructureFromColumns(tx, ctx.event.id, c.id);
        }
        if (
          input.controlIds !== undefined ||
          startFinishChanged ||
          input.orderMode !== undefined
        ) {
          // The derived legs list the old sequence (or the old
          // start/finish legs) — derive them again (and the length,
          // unless the caller supplied one).
          await rebuildCourseLengths(tx, ctx.event.id, [c.id], {
            updateLength: input.length === undefined,
          });
        } else if (input.firstAsStart !== undefined || input.lastAsFinish !== undefined) {
          // The ends move the legs the computed climb rests on (§6 "When"), as in `bulkUpdate`.
          await clearComputedClimbs(tx, ctx.event.id, [c.id]);
        }
        // A root's name, climb, maps and instructions reach its variants.
        const mirrored =
          input.name !== undefined ||
          input.climb !== undefined ||
          input.numberOfMaps !== undefined ||
          input.descriptionInstructions !== undefined;
        const variants = isRoot && mirrored ? await syncVariants(tx, ctx.event.id, c.id) : null;
        const v = await emitCourseUpserted(tx, ctx.event.id, c.id);
        if (variants) await emitVariantSync(tx, ctx.event.id, variants);
        return v;
      });
      return { ok: true, version: version.toString() };
    }),

  /**
   * Write a course's structure (docs/course-layer.md §6; 08 §6): the column,
   * its mirror (`course_controls`, start / finish, order mode, label offsets
   * when given), the rebuilt geometry and the `course.upserted` entry, in one
   * transaction. Site ids are public control ids. A structure with
   * variation groups makes the course a root: its variants are
   * materialised into child courses, pools and journal rows in the same
   * transaction (§12, `syncVariants`).
   */
  setStructure: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Replaces a course's whole sequence, with variations, marked routes and leg cuts",
        description:
          "Read the structure with course.detail, change it and send all of it back. For a plain change of controls course.update is simpler. " +
          "A variation has two or more alternatives and stands between two controls; Oxygen makes one variant course for each way through. " +
          "A runner whose variant is gone gets another. Answers with the course's checks.",
        risk: "write",
        example: {
          courseId: 3,
          structure: { version: 1, id: "3", orderMode: "ordered", items: [{ siteId: 1 }, { siteId: 31 }, { siteId: 32 }, { siteId: 2 }] },
          baseVersion: "116000000000000000",
        },
      },
    })
    .input(
      z.object({
        courseId: z.number().int().describe("The course's number"),
        structure: courseShared.courseStructureWireSchema.describe("The whole sequence, start and finish included"),
        baseVersion: baseVersionSchema.describe("The course's version as you read it").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const c = await getCourseBySeq(ctx.db, ctx.event.id, input.courseId);
      assertNotVariant(c);
      const controlItems = input.structure.items.flatMap((i) => (i.kind === "variation" ? i.alternatives.flatMap((a) => a.items) : [i]));
      const itemIds = new Set<number>(controlItems.map((x) => x.siteId));
      const publicIds = new Set<number>([
        ...itemIds,
        // The crossing points the legs run through (course-layer.md §10.3) resolve like sites.
        ...controlItems.flatMap((x) => (x.leg?.crossing ? [x.leg.crossing.controlId] : [])),
        ...Object.keys(input.structure.labelOffsets ?? {}).map(Number),
      ]);
      const uuidByPublic = await uuidsOfPublicIds(ctx.db, ctx.event.id, publicIds);
      const unknown = [...publicIds].find((id) => !uuidByPublic.has(id));
      if (unknown !== undefined) {
        throw new TRPCError({ code: "NOT_FOUND", message: `Control ${unknown} not found` });
      }
      const stored = {
        ...structureFromWire(input.structure, (id) => uuidByPublic.get(id)!),
        id: c.id,
      };
      const rows = await ctx.db.control.findMany({
        where: { id: { in: [...uuidByPublic.values()] } },
        select: { id: true, kind: true, status: true },
      });
      // The rules that need the sites (§6.1): crossing / map-issue points are never items, a leg's
      // crossing names a crossing point, a group never spans a map exchange.
      const issues = courseShared.structureSiteIssues(stored, new Map(rows.map((r) => [r.id, rowKind(r)])));
      if (issues.length > 0) {
        const publicOf = new Map([...uuidByPublic].map(([pid, uuid]) => [uuid, pid]));
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `${issues[0].code}: control ${publicOf.get(issues[0].siteId) ?? issues[0].siteId}`,
        });
      }
      assertMaterialisable(stored);
      const version = await ctx.db.$transaction(async (tx) => {
        await assertCourseVersion(tx, ctx.event.id, c, input.baseVersion);
        await persistStructure(tx, ctx.event.id, stored);
        // Drop description-sheet specials anchored on a control that left.
        const pruned = pruneDescriptionInstructions(
          instructionsDto(c.descriptionInstructions),
          itemIds,
        );
        if (JSON.stringify(pruned) !== JSON.stringify(c.descriptionInstructions)) {
          await tx.course.update({
            where: { id: c.id },
            data: { descriptionInstructions: pruned === null ? PrismaNs.DbNull : (pruned as unknown as PrismaNs.InputJsonValue) },
          });
        }
        // After the prune: the variants copy the root's instructions.
        const variants = await syncVariants(tx, ctx.event.id, c.id, { labelOffsets: stored.labelOffsets });
        await rebuildCourseLengths(tx, ctx.event.id, [c.id]);
        const v = await emitCourseUpserted(tx, ctx.event.id, c.id);
        await emitVariantSync(tx, ctx.event.id, variants);
        return v;
        // Up to MAX_VARIANTS children, each a handful of writes and an entry.
      }, { timeout: 30_000 });
      // The written course's advisory checks (08 §6; docs/course-layer.md §9): nothing blocks the save.
      return { version: version.toString(), checks: await courseChecksFor(ctx.db, ctx.event.id, c.id) };
    }),

  /**
   * The advisory checks of a course (docs/course-layer.md §9.4): every
   * phase-1 code but the editor's layout ones, plus `DESCRIPTION_STALE`.
   */
  checks: coursesViewProcedure
    .meta({
      mcp: {
        summary: "Checks a course for mistakes, such as controls too close or a stale description",
        description: "The checks are advice; none of them stops an export.",
        risk: "read",
      },
    })
    .input(z.object({ courseId: z.number().int().describe("The course's number") }))
    .query(async ({ ctx, input }) => {
      const c = await getCourseBySeq(ctx.db, ctx.event.id, input.courseId);
      return courseChecksFor(ctx.db, ctx.event.id, c.id);
    }),

  /**
   * Heartbeat of an open editor (docs/course-layer.md §7; D11): records that
   * `clientId` has the course open in `mode` and answers who else is present
   * in the event (live rows only, 30 s TTL). The web calls it on the 5 s
   * poll's cadence while the editor is open.
   */
  presence: coursesViewProcedure
    .meta({ mcp: { hidden: "Tells other people which course an open editor shows; an MCP client has none open." } })
    .input(
      z.object({
        courseId: z.number().int(),
        mode: z.enum(["course", "layout", "field", "map"]),
        clientId: z.string().min(1).max(64),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const c = await getCourseBySeq(ctx.db, ctx.event.id, input.courseId);
      await touchPresence(ctx.db, {
        eventId: ctx.event.id,
        courseUuid: c.id,
        clientId: input.clientId,
        mode: input.mode,
        userId: ctx.user?.id ?? null,
        name: ctx.user?.displayName || ctx.user?.email || "",
      });
      return { ttlMs: PRESENCE_TTL_MS, others: await othersPresent(ctx.db, ctx.event.id, input.clientId) };
    }),

  /** Who last wrote the course itself and when (D11: the notice for a structure changed elsewhere). */
  lastChange: coursesViewProcedure
    .meta({ mcp: { summary: "Who last changed a course, and when", risk: "read", data: "personal" } })
    .input(z.object({ courseId: z.number().int().describe("The course's number") }))
    .query(async ({ ctx, input }) => {
      const c = await getCourseBySeq(ctx.db, ctx.event.id, input.courseId);
      return lastWriter(ctx.db, ctx.event.id, "course.upserted", c.id);
    }),

  /**
   * Store or clear a per-course control-number offset (map mm from the
   * control centre). Null restores auto-placement. Applies to every
   * visit of the control on the course (butterfly loops share one
   * offset).
   */
  setControlLabelOffset: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Moves the number of a control on a course's map, or lets Oxygen place it again",
        description: "It moves on every map of the course. Look at the map with oxygen_render before and after.",
        risk: "write",
      },
    })
    .input(
      z.object({
        id: z.number().int().describe("The course's number"),
        controlId: z.number().int().describe("The control's id: its punch code"),
        offset: z
          .object({
            dx: z.number().finite().describe("To the right"),
            dy: z.number().finite().describe("Upwards"),
          })
          .nullable()
          .describe("From the control's centre to the number's, in millimetres on the map's paper; null lets Oxygen place it"),
        baseVersion: baseVersionSchema.describe("The course's version as you read it").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const course = await getCourseBySeq(ctx.db, ctx.event.id, input.id);
      assertNotVariant(course);
      const controlUuid = await controlSeqToId(
        ctx.db,
        ctx.event.id,
        input.controlId,
      );
      // A root's variants hold the controls of its other alternatives (§12).
      const variantRows = await ctx.db.course.findMany({
        where: { parentCourseId: course.id, removed: false },
        orderBy: { variantKey: "asc" },
        select: { id: true },
      });
      const onCourse = await ctx.db.courseControl.count({
        where: { courseId: { in: [course.id, ...variantRows.map((r) => r.id)] }, controlId: controlUuid },
      });
      if (onCourse === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Control ${input.controlId} is not on course ${input.id}`,
        });
      }
      const data =
        input.offset === null
          ? { labelDx: null, labelDy: null }
          : { labelDx: input.offset.dx, labelDy: input.offset.dy };
      const version = await ctx.db.$transaction(async (tx) => {
        await assertCourseVersion(tx, ctx.event.id, course, input.baseVersion);
        await tx.courseControl.updateMany({
          where: { courseId: course.id, controlId: controlUuid },
          data,
        });
        const v = await emitCourseUpserted(tx, ctx.event.id, course.id);
        for (const row of variantRows) {
          const n = await tx.courseControl.updateMany({ where: { courseId: row.id, controlId: controlUuid }, data });
          if (n.count > 0) await emitCourseUpserted(tx, ctx.event.id, row.id);
        }
        return v;
      });
      return { ok: true as const, version: version.toString() };
    }),

  bulkUpdate: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Changes the climb, number of maps or order mode of several courses at once",
        description: "Every course gets the same values, whatever it had. It does not check versions: read the courses first.",
        risk: "write",
      },
    })
    .input(
      z.object({
        ids: z.array(z.number().int()).describe("The courses' numbers"),
        numberOfMaps: z.number().int().describe("How many maps there are. Registration counts down from it and stops offering the class when none is left; 0 for no limit").optional(),
        climb: z.number().int().nullable().describe("Metres; 0 or null goes back to the computed climb").optional(),
        orderMode: orderModeSchema.describe("Whether the controls are taken in order or freely").optional(),
        firstAsStart: z.boolean().describe("The first control is the start").optional(),
        lastAsFinish: z.boolean().describe("The last control is the finish").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const rows = await ctx.db.course.findMany({
        where: { eventId: ctx.event.id, seq: { in: input.ids } },
        select: { id: true, parentCourseId: true, structure: true },
      });
      // As `update` (docs/course-layer.md §12): no variant; no root's
      // structure rewritten from the columns. The whole call is refused.
      for (const r of rows) assertNotVariant(r);
      const roots = rows.filter((r) => rootStructureOf(r.structure) !== null).map((r) => r.id);
      if (
        roots.length > 0 &&
        (input.orderMode !== undefined || input.firstAsStart !== undefined || input.lastAsFinish !== undefined)
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "ROOT_HAS_VARIATIONS: a course with variations changes its sequence through course.setStructure",
        });
      }
      const data: Record<string, unknown> = {};
      if (input.numberOfMaps !== undefined)
        data.numberOfMaps = input.numberOfMaps;
      if (input.climb !== undefined) {
        Object.assign(data, statedClimb(input.climb, "manual"));
        markClimbPending(ctx.event.id, rows.map((r) => r.id));
      }
      if (input.orderMode !== undefined) data.orderMode = input.orderMode;
      if (input.firstAsStart !== undefined)
        data.firstAsStart = input.firstAsStart;
      if (input.lastAsFinish !== undefined)
        data.lastAsFinish = input.lastAsFinish;
      await ctx.db.$transaction(async (tx) => {
        await tx.course.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data,
        });
        if (
          input.orderMode !== undefined ||
          input.firstAsStart !== undefined ||
          input.lastAsFinish !== undefined
        ) {
          // Keep the structure the mirror of the columns just written.
          for (const r of rows) {
            await rewriteStructureFromColumns(tx, ctx.event.id, r.id);
          }
        }
        if (input.firstAsStart !== undefined || input.lastAsFinish !== undefined) {
          // The course's ends moved: a computed climb no longer holds.
          await clearComputedClimbs(tx, ctx.event.id, rows.map((r) => r.id));
        }
        if (input.orderMode !== undefined) {
          await rebuildCourseLengths(
            tx,
            ctx.event.id,
            rows.map((r) => r.id),
            { updateLength: false },
          );
        }
        const syncs: VariantSync[] = [];
        for (const id of roots) syncs.push(await syncVariants(tx, ctx.event.id, id));
        for (const r of rows) {
          await emitCourseUpserted(tx, ctx.event.id, r.id);
        }
        await emitVariantSync(tx, ctx.event.id, mergeSyncs(syncs));
      });
      return { ok: true as const, count: rows.length };
    }),

  /**
   * Computes and stores the climb of the event's ordered courses that have none (docs/course-elevation.md §6):
   * the catch-up for heights that arrived after a course's last edit. Returns how many were written.
   */
  refreshClimbs: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Computes the climb of the courses that have none, from the height data",
        description: "Answers with how many courses got one. A climb somebody typed is left alone.",
        risk: "write",
      },
    })
    .mutation(async ({ ctx }) => {
    const written = await refreshComputedClimbs(ctx.db, ctx.event.id);
    // The catch-up of §7.5 too: routes searched on a map or a patch that has changed since.
    enqueueAutoRoutes(ctx.db, ctx.event.id);
    return { written };
  }),

  delete: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Deletes a course, with its variants; its classes are left without one",
        description:
          "The runners of a course with variations lose their variant. course.restore undoes it: its classes, printed maps and course objects are kept for it.",
        risk: "destructive",
        preview: { op: "course.detail", fields: ["name", "version", "length", "controlCodes.code", "classes", "variantKey"] },
      },
    })
    .input(z.object({ id: z.number().int().describe("The course's number") }))
    .mutation(async ({ ctx, input }) => {
      const c = await getCourseBySeq(ctx.db, ctx.event.id, input.id);
      assertNotVariant(c);
      await ctx.db.$transaction(async (tx) => {
        await tx.course.update({
          where: { id: c.id },
          data: { removed: true },
        });
        // A removed root takes its variants (§12).
        const variants = await syncVariants(tx, ctx.event.id, c.id);
        // Deletes are upserts with removed: true on the wire.
        await emitCourseUpserted(tx, ctx.event.id, c.id);
        await emitVariantSync(tx, ctx.event.id, variants);
      });
      return { ok: true };
    }),

  /**
   * Undo a delete: the course as it was, less the controls deleted since
   * (docs/course-layer.md §12.5). Its classes kept their link. A course with
   * variations gets its variants back, and their runners are dealt anew.
   */
  restore: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Brings back a deleted course, with its classes and its variations",
        description:
          "Controls that have been deleted in the meantime are left out, also when they were brought back since: check the sequence and correct it with course.update. The runners of a course with variations are given variants anew.",
        risk: "write",
      },
    })
    .input(z.object({ id: z.number().int().describe("The deleted course's number") }))
    .mutation(async ({ ctx, input }) => {
      const c = await ctx.db.course.findFirst({ where: { eventId: ctx.event.id, seq: input.id, removed: true } });
      if (!c) throw new TRPCError({ code: "NOT_FOUND", message: `Deleted course ${input.id} not found` });
      if (c.parentCourseId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "A variant comes back with the course it belongs to" });
      }
      const twin = await ctx.db.course.findFirst({
        where: { eventId: ctx.event.id, removed: false, name: c.name },
        select: { id: true },
      });
      if (twin) throw new TRPCError({ code: "CONFLICT", message: `Course "${c.name}" already exists` });
      const version = await ctx.db.$transaction(async (tx) => {
        await tx.course.update({ where: { id: c.id }, data: { removed: false } });
        // The variants went with the course, and only their rows hold the offsets of the other alternatives.
        const labelOffsets = await labelOffsetsWithVariants(tx, c.id, { removedVariants: true });
        // Deleting a control prunes the live courses only.
        const { structure } = await loadExplicitStructure(tx, ctx.event.id, c.id);
        const gone = await tx.control.findMany({
          where: { eventId: ctx.event.id, removed: true, id: { in: courseShared.structureSiteIds(structure) } },
          select: { id: true },
        });
        if (gone.length > 0) {
          await persistStructure(tx, ctx.event.id, gone.reduce<typeof structure>((left, site) => courseShared.pruneSiteFromStructure(left, site.id), structure));
        }
        const variants = await syncVariants(tx, ctx.event.id, c.id, { labelOffsets });
        await rebuildCourseLengths(tx, ctx.event.id, [c.id], { updateLength: false });
        const { legs } = await tx.course.findUniqueOrThrow({ where: { id: c.id }, select: { legs: true } });
        // A control moved or went meanwhile: the length follows. Otherwise it stays, typed or measured.
        if (legs !== c.legs) await rebuildCourseLengths(tx, ctx.event.id, [c.id]);
        const v = await emitCourseUpserted(tx, ctx.event.id, c.id);
        await emitVariantSync(tx, ctx.event.id, variants);
        return v;
      }, { timeout: 30_000 });
      return { ok: true as const, version: version.toString() };
    }),

  /**
   * Lightweight map metadata (bounds, scale, north offset, calibration)
   * for the viewer: the latest `map_files` row's columns as stored (the
   * pin writes them from the document, docs/map-storage.md §6.4), the
   * pinned `documentHash`, and north from the document's import report
   * (`report.north`). Never null while a map row exists — a null
   * `documentHash` means the import has not pinned a document yet
   * (docs/map-storage.md §4.6). Nothing here parses the OCAD file.
   */
  mapMetadata: kioskOrCoursesViewProcedure
    .meta({
      mcp: {
        summary: "The event's map: scale, bounds, north, contour interval and heights",
        description: "Null when the event has no map. This is about the map, not the map itself.",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const row = await eventPin(ctx.db, ctx.event.id);
    if (!row) return null;

    const { scale, northOffset, rotationCorrection } = row;
    const bounds = row.bounds as unknown as WGS84Bounds | null;
    const calibration = row.calibration as unknown as
      | MapCalibrationPoint[]
      | null;
    const north = row.documentHash
      ? await documentNorth(ctx.db, row.documentHash)
      : null;
    const interval = await eventContourInterval(ctx.db, row);
    // A club map's value is its uploader's or an admin's to change; an event's own is any course editor's (§0.43).
    const clubSeries = interval.clubMapId ? await ctx.db.clubMap.findUnique({ where: { id: interval.clubMapId }, select: { createdBy: true } }) : null;
    const mayChangeInterval = interval.from === "event" || canRemoveClubMap({ authEnabled: ctx.authEnabled, user: ctx.user, createdBy: clubSeries?.createdBy ?? null });
    const terrain = row.documentHash ? await terrainDescriptor(ctx.db, row.documentHash, undefined, { rotationCorrection, confirmedIntervalM: interval.confirmedM }) : null;

    return {
      scale,
      bounds,
      northOffset,
      calibration,
      rotationCorrection,
      meridianStalenessDeg: meridianStalenessFromDetection(north),
      uploadedAt: row.uploadedAt.getTime(),
      /** Content hash of the pinned map document (`/api/map-documents/:hash`); null until the import pins one. */
      documentHash: row.documentHash,
      /** The pinned club map version, null for an event's own upload; the viewer's GPU budget follows it (docs/map-rendering.md §5.4). */
      clubMapVersionId: row.clubMapVersionId,
      /** The delivered patch's token (docs/map-patches.md §3.3); `"0"` when nothing is delivered. Refetch `/api/maps/:nameId/patch` when it changes. */
      patchVersion: await eventPatchVersion(ctx.db, ctx.event.id, row.documentHash),
      /** The pinned document's height field (docs/map-storage.md §4.7): state, `url` to fetch (fetching a `pending` one derives it), `decided` for the 3D gate, and `dem` (the DEM's fields, none for a rotation-corrected pin); null until the pin. */
      terrain,
      /** The map's contour interval (docs/course-elevation.md §0.43): the assumed one, the confirmed one, whose it is, and whether the DEM anchor suspects the contours are drawn at half. */
      contourInterval: terrain ? { assumedM: terrain.interval.assumedM, confirmedM: interval.confirmedM, from: interval.from, mayChange: mayChangeInterval, suspect: terrain.dem.anchored?.intervalSuspect === true } : null,
      cutRotationDeg: cutRotationDeg(
        northOffset,
        north?.meridian?.medianTiltDeg ?? null,
      ),
    };
  }),

  /**
   * Confirm (or clear, with null) the contour interval of the event's map (docs/course-elevation.md §0.43). A map
   * from the club library keeps it on the club map, so it follows every event using it; any other map keeps it on
   * its own row. The computed climbs of every event on the map are cleared and computed again.
   */
  setContourInterval: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Confirms the contour interval of the event's map, or clears it again",
        description: "Climbs are counted from it, so those of every course on the map are worked out again. A map from the club's library keeps it there, and then it holds for every event that uses the map. course.mapMetadata says what is assumed and whose the confirmed one is.",
        risk: "destructive",
        preview: { op: "course.mapMetadata", fields: ["contourInterval"] },
      },
    })
    .input(z.object({ intervalM: z.number().nullable().describe("In metres, above 0 and at most 100; null to go back to the assumed one") }))
    .mutation(async ({ ctx, input }) => {
      if (input.intervalM !== null && !validContourInterval(input.intervalM)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "The contour interval is above 0 and at most 100 m, with at most two decimals" });
      }
      const pin = await eventPin(ctx.db, ctx.event.id);
      if (!pin) throw new TRPCError({ code: "NOT_FOUND", message: "No map file uploaded" });
      const current = await eventContourInterval(ctx.db, pin);
      let events: bigint[] = [ctx.event.id];
      if (current.clubMapId) {
        assertMayChangeShared(ctx);
        // The club map's value follows every event using it: as for deleting the map, its uploader or an admin.
        const series = await ctx.db.clubMap.findUnique({ where: { id: current.clubMapId }, select: { createdBy: true } });
        requireMayChangeClubMapInterval(ctx, series?.createdBy ?? null);
        await ctx.db.clubMap.update({ where: { id: current.clubMapId }, data: { contourIntervalM: input.intervalM } });
        events = [...new Set([ctx.event.id, ...(await eventsOnClubMap(ctx.db, current.clubMapId))])];
      } else {
        await ctx.db.mapFile.update({ where: { id: pin.id }, data: { contourIntervalM: input.intervalM } });
      }
      enqueueContourInterval(ctx.db, events);
      return { success: true as const, contourIntervalM: input.intervalM, from: current.from };
    }),

  /** Info about the uploaded map file (if any). */
  mapFileInfo: kioskOrCoursesViewProcedure
    .meta({ mcp: { summary: "The uploaded map file's name, size and date", risk: "read" } })
    .query(async ({ ctx }) => {
    // Size is the source row's `size_bytes` (docs/map-storage.md §3.1):
    // this query runs on every map view and the file is routinely
    // 5–40 MB, so it never reads the bytes. 0 for a row without a source.
    const f = await ctx.db.mapFile.findFirst({
      where: { eventId: ctx.event.id },
      orderBy: { uploadedAt: "desc" },
      select: { id: true, fileName: true, uploadedAt: true, source: { select: { sizeBytes: true } } },
    });
    if (!f) return null;
    return {
      id: Number(f.id),
      fileName: f.fileName,
      uploadedAt: f.uploadedAt.toISOString(),
      size: f.source?.sizeBytes ?? 0,
    };
  }),

  /**
   * Download the event's original map file (base64-encoded) from
   * `map_sources`, under the event's file name. Event managers may take
   * a map the event uploaded itself. A copy adopted from the club library
   * stays club property — only an instance admin may export it.
   */
  downloadMap: manageProcedure.meta({ mcp: { hidden: "Returns a map file; vector map data never leaves through MCP." } }).query(async ({ ctx }) => {
    // The OCAD source can carry the course setting: embargoed like the courses
    // until the day after the race (permissions.ts `coursesReleased`).
    if (!ctx.capabilities?.has("courses.view")) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Missing capability courses.view" });
    }
    const f = await ctx.db.mapFile.findFirst({
      where: { eventId: ctx.event.id },
      orderBy: { uploadedAt: "desc" },
      select: { fileName: true, fromClubLibrary: true, source: { select: { bytes: true } } },
    });
    if (!f?.source) return null;
    if (
      !canDownloadEventMap({
        authEnabled: ctx.authEnabled,
        isAdmin: Boolean(ctx.user?.isAdmin),
        fromClubLibrary: f.fromClubLibrary,
      })
    ) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Club library maps can only be downloaded by an instance admin",
      });
    }
    return {
      fileName: f.fileName,
      fileDataBase64: Buffer.from(f.source.bytes).toString("base64"),
    };
  }),

  /** Controls with their coordinates (for map overlay). */
  controlCoordinates: kioskOrCoursesViewProcedure
    .meta({
      mcp: {
        summary: "Lists every control with its position on the map and in the world",
        description: "mapX and mapY are millimetres on the map's paper (what other operations take as xpos and ypos), lat and lng degrees. A control at exactly 0, 0 on the paper counts as not placed yet, and is left out.",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const controls = await ctx.db.control.findMany({
      where: { eventId: ctx.event.id, removed: false },
      select: {
        seq: true,
        name: true,
        codes: true,
        status: true,
        lat: true,
        lng: true,
        xpos: true,
        ypos: true,
        description: true,
        circleGaps: true,
        kind: true,
      },
    });

    // Positioned controls use map-mm as their authoritative location.
    // Always derive WGS84 through the current corrected event CRS so
    // legacy stored lat/lng cannot drift from map calibration.
    //
    // We treat both `null` *and* `0` as "no lat/lng" because the OCD
    // parser used to emit `(0, 0)` for every control, leaving legacy
    // rows with explicit zeros that would otherwise plot at the
    // equator and be invisible. Real coordinates near the equator
    // are not a concern for orienteering data.
    let crs: mapGeo.PaperFrame | null = null;
    const isMissingLatLng = (c: { lat: number | null; lng: number | null }) =>
      c.lat == null || c.lng == null || (c.lat === 0 && c.lng === 0);
    const hasPositionedControls = controls.some(
      (c) => c.xpos !== 0 || c.ypos !== 0,
    );
    if (hasPositionedControls) {
      // The pinned document's frame, cached per document hash — the
      // course editor refetches this query after every placement.
      crs = await loadEventCrs(ctx.db, ctx.event.id);
    }

    return controls
      .filter(
        (c) => !isMissingLatLng(c) || c.xpos !== 0 || c.ypos !== 0,
      )
      .map((c) => {
        let lat = c.lat ?? 0;
        let lng = c.lng ?? 0;
        if (crs && (c.xpos !== 0 || c.ypos !== 0)) {
          const wgs84 = mapMmToWgs84(c.xpos, c.ypos, crs);
          if (wgs84) {
            lat = wgs84.lat;
            lng = wgs84.lng;
          }
        }
        return {
          // Public control id (first punch code, seq fallback) — the
          // same ID space as control.list rows and the course.list
          // `controls` tokens, so MapPanel's selection filters and the
          // map→Controls-page click navigation resolve correctly.
          id: publicControlId({ codes: c.codes ?? "", seq: c.seq }),
          name: c.name,
          // A start / finish by its name (F32, course-layer.md §6.3).
          code: displayCode(c),
          status: controlStatusToValue(c.status),
          lat,
          lng,
          mapX: c.xpos,
          mapY: c.ypos,
          description: (c.description as ControlDescription | null) ?? null,
          circleGaps: (c.circleGaps as courseShared.AngularGap[] | null) ?? [],
          // The site's kind (docs/course-layer.md §6.3): crossing / map-issue points and exchanges are drawn by it.
          kind: rowKind(c),
        };
      });
  }),

  /**
   * Completion status per control across all runners on the given course
   * (or all courses when none supplied). For each course control we
   * report `total` (runners expected to pass) and `passed` (runners with
   * at least one matching punch code on their card).
   *
   * Uses card.punches_raw as the source of punches; this is fast (one
   * cache row per card) and matches what the matcher consumes.
   */
  controlCompletionStatus: kioskOrCoursesViewProcedure
    .meta({
      mcp: {
        summary: "How many runners have passed each control so far",
        description: "total is how many are expected there, passed how many have punched. For one course, or all of them.",
        risk: "read",
      },
    })
    .input(z.object({ courseId: z.number().int().describe("Only this course, by its number").optional() }).optional())
    .query(async ({ ctx, input }) => {
      const eventId = ctx.event.id;
      const courseFilter = input?.courseId
        ? await ctx.db.course.findFirst({
            where: { eventId, seq: input.courseId },
            select: { id: true },
          })
        : null;
      // Collect (course → control) bindings to consider. Always scope
      // to the current event — without this, the no-courseId path
      // (dashboard progress bar) aggregated bindings from every event
      // in the database.
      const courseControls = await ctx.db.courseControl.findMany({
        where: courseFilter
          ? { courseId: courseFilter.id }
          : { course: { eventId } },
        include: {
          control: { select: { id: true, seq: true, codes: true } },
          course: { select: { id: true } },
        },
      });
      if (courseControls.length === 0) return [];

      // Runners on classes whose course matches.
      const classes = await ctx.db.class.findMany({
        where: { eventId, removed: false, courseId: { not: null } },
        select: { id: true, courseId: true },
      });
      const classCourse = new Map<string, string>();
      for (const c of classes) if (c.courseId) classCourse.set(c.id, c.courseId);

      // Polled every 15 s by the dashboard and the map panel. When a
      // course is given, only its runners matter — either assigned to it
      // directly or via their class — so ask the database for just those
      // rather than every entry in the event.
      const courseClassIds = courseFilter
        ? classes.filter((c) => c.courseId === courseFilter.id).map((c) => c.id)
        : [];
      const runners = await ctx.db.runner.findMany({
        where: courseFilter
          ? {
              eventId,
              removed: false,
              classId: { not: null },
              OR: [
                { courseId: courseFilter.id },
                { courseId: null, classId: { in: courseClassIds } },
              ],
            }
          : { eventId, removed: false, classId: { not: null } },
        select: { id: true, cardNo: true, classId: true, courseId: true },
      });
      if (runners.length === 0) return [];

      // Only the cards those runners carry; `punches_raw` is the whole
      // punch list per card, so this is the bulk of the payload.
      const cardNos = [
        ...new Set(
          runners
            .map((r) => r.cardNo)
            .filter((n): n is number => typeof n === "number" && n > 0),
        ),
      ];
      const cards = cardNos.length
        ? await ctx.db.card.findMany({
            where: { eventId, removed: false, cardNo: { in: cardNos } },
            select: { cardNo: true, punchesRaw: true },
          })
        : [];
      const cardByNo = new Map<number, string>(
        cards.map((c) => [c.cardNo, c.punchesRaw]),
      );

      // For each control on the course, count runners-on-that-course and
      // how many of them have at least one matching punch code.
      const out: Array<{
        controlId: number;
        code: number;
        total: number;
        passed: number;
      }> = [];
      const ccsByControl = new Map<string, typeof courseControls>();
      for (const cc of courseControls) {
        const list = ccsByControl.get(cc.control.id) ?? [];
        list.push(cc);
        ccsByControl.set(cc.control.id, list);
      }

      for (const [controlId, ccs] of ccsByControl) {
        const courseIds = new Set(ccs.map((cc) => cc.course.id));
        const expectedRunners = runners.filter((r) => {
          const cid = r.courseId ?? classCourse.get(r.classId ?? "") ?? null;
          return cid ? courseIds.has(cid) : false;
        });
        const codes = (ccs[0].control.codes ?? "")
          .split(";")
          .map((s) => parseInt(s.trim(), 10))
          .filter((n) => !isNaN(n) && n > 0);
        // Quick scan of the packed punch string for any matching code.
        // Format is `code-time;code-time;...` so one regex per control
        // catches it without parsing every punch into objects.
        const anyCode = codes.length
          ? new RegExp(`(?:^|;)(?:${codes.join("|")})-`)
          : null;
        let passed = 0;
        if (anyCode) {
          for (const r of expectedRunners) {
            const raw = cardByNo.get(r.cardNo ?? -1);
            if (raw && anyCode.test(raw)) passed++;
          }
        }
        out.push({
          // Same public ID space as controlCoordinates so MapPanel can
          // join completion rows onto its control overlays.
          controlId: publicControlId({
            codes: ccs[0].control.codes ?? "",
            seq: ccs[0].control.seq,
          }),
          code: codes[0] ?? 0,
          total: expectedRunners.length,
          passed,
        });
      }
      return out;
    }),

  /**
   * Second half of the chunked upload (docs/map-storage.md §5), the only
   * way to set an event's map: the file (OCAD or Mapper) already sits in
   * `map_sources` under `fileHash`; make it the event map.
   */
  applyUploadedMap: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Makes an uploaded map file the event's map, in place of the one it has",
        description:
          "Send the file with oxygen_file (purpose map) and name it as {\"$file\": id}. Controls and courses keep their place in the terrain and move on the paper when the new map is cut otherwise. No restore point brings the old map back. The import goes on after the answer: mapImport.latestForEvent says how far it is.",
        risk: "destructive",
        files: { fileHash: { takes: ["ocd", "omap"], as: "mapSource" } },
        preview: { op: "course.mapFileInfo" },
      },
    })
    .input(z.object({
      fileHash: z.string().regex(/^[0-9a-f]{64}$/).describe("The uploaded file"),
      /** The name the user uploaded under; the source row keeps the first-ever name for these bytes. */
      fileName: z.string().min(1).max(512).describe("The name to show, such as forest.ocd. Without it, the name this same file first came under").optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const source = await ctx.db.mapSource.findUnique({
        where: { fileHash: input.fileHash },
        select: { fileName: true },
      });
      if (!source) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Uploaded file not found; upload it again" });
      }
      await assertMayConsumeSource(ctx, input.fileHash, ctx.db);
      const result = await applyEventMap(
        ctx.db,
        ctx.event.id,
        input.fileName?.trim() || source.fileName,
        null,
        { uploadedBy: ctx.user?.id ?? null, startedBy: ctx.user?.id ?? null, fileHash: input.fileHash },
      );
      return { success: true as const, ...result };
    }),

  /**
   * Ops-only escape hatch: override the event map's georeference by a
   * manual grivation correction (degrees, clockwise positive). Not
   * exposed in the UI — the OCAD file's ScalePar is authoritative and a
   * genuinely mis-registered file should be fixed in OCAD and re-uploaded.
   * Re-derives bounds / northOffset / calibration, re-syncs control
   * coordinates and clears tile caches.
   */
  setMapRotation: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Turns the event's map against north, for a file whose own georeference is wrong",
        description: "Rarely right: a wrong file is put right in OCAD and sent again. The controls' coordinates are worked out anew.",
        risk: "write",
      },
    })
    .input(
      z.object({
        degrees: z.number().min(-180).max(180).describe("Clockwise; 0 for none"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const result = await applyMapRotationCorrection(
          ctx.db,
          ctx.event.id,
          input.degrees,
        );
        return { success: true as const, ...result };
      } catch (err) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: err instanceof Error ? err.message : "No map file uploaded",
        });
      }
    }),

  /** What `useClubMap` is about to do, in names: the map it takes and the one it replaces. */
  useClubMapPreview: coursesEditProcedure
    .meta({ mcp: { summary: "Which map course.useClubMap would take, and which one it would replace", risk: "read" } })
    .input(z.object({ clubMapId: z.string().uuid().describe("The club map, by id in clubMap.usage") }))
    .query(async ({ ctx, input }) => {
      const [series, now] = await Promise.all([
        ctx.db.clubMap.findUnique({ where: { id: input.clubMapId }, select: { name: true, versions: { orderBy: { seq: "desc" }, take: 1, select: { label: true, uploadedAt: true } } } }),
        ctx.db.mapFile.findFirst({ where: { eventId: ctx.event.id }, orderBy: { uploadedAt: "desc" }, select: { fileName: true, uploadedAt: true } }),
      ]);
      if (!series) throw new TRPCError({ code: "NOT_FOUND", message: `Club map ${input.clubMapId} not found` });
      return { newMap: { name: series.name, version: series.versions[0]?.label ?? null, uploadedAt: series.versions[0]?.uploadedAt.toISOString() ?? null }, replaces: now && { fileName: now.fileName, uploadedAt: now.uploadedAt.toISOString() } };
    }),

  /**
   * Copy a club-library map into this event: the latest version of the
   * `club_maps` series (its original file in `map_sources`) with the
   * series' rotation correction, then pin that version
   * (docs/map-storage.md §6.5). Later library edits do not affect the event.
   */
  useClubMap: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Makes a map from the club's library the event's map, in place of the one it has",
        description: "The event gets the map's latest version as it is now; later changes in the library do not reach it. No restore point brings the old map back. mapImport.latestForEvent says how far the import is.",
        risk: "destructive",
        preview: { op: "course.useClubMapPreview" },
      },
    })
    .input(z.object({ clubMapId: z.string().uuid().describe("The club map, by id in clubMap.usage") }))
    .mutation(async ({ ctx, input }) => {
      const series = await ctx.db.clubMap.findUnique({
        where: { id: input.clubMapId },
        select: {
          name: true,
          rotationCorrection: true,
          versions: {
            orderBy: { seq: "desc" },
            take: 1,
            select: { id: true, label: true, sourceHash: true, uploadedBy: true, patch: true },
          },
        },
      });
      if (!series) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Club map ${input.clubMapId} not found`,
        });
      }
      const version = latestVersionOrRefuse(series.name, series.versions[0]);
      const source = await ctx.db.mapSource.findUniqueOrThrow({
        where: { fileHash: version.sourceHash },
        select: { fileName: true },
      });
      const layers = mapDocument.parseVersionPatch(version.patch);
      // The series' colour setting comes along (docs/map-storage.md §6.5): the import below reads the event's.
      await copyClubColourSettings(ctx.db, input.clubMapId, ctx.event.id, version.sourceHash);
      const result = await applyEventMap(
        ctx.db,
        ctx.event.id,
        // A promoted version's label is the promote's free text: the event's file is named by its source (G12b, as
        // `clubMap.download`, map-storage §6.5).
        (layers.length > 0 ? "" : version.label) || source.fileName,
        null,
        {
          fromClubLibrary: true,
          uploadedBy: version.uploadedBy ?? ctx.user?.id ?? null,
          startedBy: ctx.user?.id ?? null,
          rotationCorrection: series.rotationCorrection,
          fileHash: version.sourceHash,
          // A promoted version's corrections (docs/map-patches.md §5): the import bakes them, dedup finds its document.
          patch: layers,
        },
      );
      await ctx.db.mapFile.updateMany({
        where: { eventId: ctx.event.id, sourceHash: version.sourceHash },
        data: { clubMapVersionId: version.id },
      });
      return { success: true as const, ...result };
    }),

  // Kiosk-readable: every MapPanel's GL course layer follows it (course-layer.md §3.4).
  getOverprintCuts: kioskOrCoursesViewProcedure
    .meta({
      mcp: {
        summary: "Whether the purple overprint is cut open automatically where it hides map detail",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const row = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { autoOverprintCuts: true },
    });
    return { enabled: row?.autoOverprintCuts !== false };
  }),

  // The flag only: every reader computes the cuts from it and the pinned
  // document (course-layer.md §4.3); nothing stored depends on it since E5.
  setOverprintCuts: coursesEditProcedure
    .meta({ mcp: { summary: "Turns on or off the event's cuts in circles and lines over important map details", risk: "write" } })
    .input(z.object({ enabled: z.boolean().describe("Whether Oxygen cuts them") }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.event.update({
        where: { id: ctx.event.id },
        data: { autoOverprintCuts: input.enabled },
      });
      return { success: true as const, enabled: input.enabled };
    }),

  // The event's overprint sizes (K13, docs/course-layout.md §10): multipliers of the IOF dimensions, `{}` =
  // follow IOF. Kiosk-readable, as the cuts toggle: every MapPanel's course layer draws them.
  getOverprint: kioskOrCoursesViewProcedure
    .meta({
      mcp: {
        summary: "The event's overprint sizes, as multiples of the IOF's",
        description: "An empty answer means the IOF's own sizes.",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const row = await ctx.db.event.findUnique({ where: { id: ctx.event.id }, select: { overprint: true } });
    return { overprint: readEventOverprint(row?.overprint, ctx.event.id) };
  }),

  // The value only: every reader resolves the sizes from it at draw time (a map with sizes of its own keeps
  // those), so no sheet row and no version token is touched. Cloud-owned (`cloud-ownership.ts`).
  setOverprint: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Sets how large the event's circles, lines and numbers print",
        description: "As multiples of the IOF's sizes; it replaces all three. A sheet with sizes of its own keeps them.",
        risk: "write",
        example: { overprint: { number: 1.2 } },
      },
    })
    .input(z.object({ overprint: eventOverprintSchema.describe("What is left out prints in the IOF's own size") }))
    .mutation(async ({ ctx, input }) => {
      const overprint = normaliseEventOverprint(input.overprint);
      await ctx.db.event.update({ where: { id: ctx.event.id }, data: { overprint } });
      return { success: true as const, overprint };
    }),

  // The event's export quality (M2b, docs/course-print.md §6.3 "Export quality"; the user's answer 8): every
  // export point prints at it. Courses view, as the exports themselves (the kiosk renders no export).
  getPrintQuality: coursesViewProcedure
    .meta({ mcp: { summary: "The quality the event's maps are exported at: draft, high or original", risk: "read" } })
    .query(async ({ ctx }) => {
    const row = await ctx.db.event.findUnique({ where: { id: ctx.event.id }, select: { printQuality: true } });
    return { quality: parsePrintQuality(row?.printQuality) ?? DEFAULT_PRINT_QUALITY };
  }),

  // The value only: `maps.pdf` and `print-job` read it when no `quality=` is given. Cloud-owned (forwarded on
  // a venue box, `eventOwnership.ts`).
  setPrintQuality: coursesEditProcedure
    .meta({ mcp: { summary: "Sets the quality the event's maps are exported at", risk: "write" } })
    .input(
      z.object({
        quality: z
          .enum(PRINT_QUALITIES as unknown as [PrintQuality, ...PrintQuality[]])
          .describe("draft makes small files for a look, high is for print, original does not reduce pictures at all"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.db.event.update({ where: { id: ctx.event.id }, data: { printQuality: input.quality } });
      return { success: true as const, quality: input.quality };
    }),

  /**
   * Preview an IOF XML or OCD course-bundle import. Parses the file,
   * auto-matches XML class names to DB classes, and returns the per-
   * course preview without writing anything.
   */
  previewImport: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Shows what importing a course file would do, without importing it",
        description:
          "Takes the same file as course.importCourses. Per course its length, number of controls and the event's classes that seem to run it (preselect: a sure match); " +
          "consequences and blockers for a merge and for replaceAll, where a blocker stops the import; coordinateAlignment, how the file's positions fit the event's map; dbClasses, the event's classes with their ids.",
        risk: "read",
        readsOnly: "A course file is too long for a query's address.",
        files: COURSE_FILES,
      },
    })
    .input(
      z.object({
        xmlContent: importXmlField,
        ocdBase64: importOcdField,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const alignment = await resolveImportAlignment(
        ctx.db,
        ctx.event.id,
        parseCourseFile(input),
      );
      const parsed = alignment.parsed;

      const state = await loadImportState(ctx.db, ctx.event.id);
      const dbClasses = state.classes;

      // What the file would do in each mode (course-layer.md §6.4 "Import
      // semantics"): the dialog switches modes without a second upload.
      const comparePositions = alignment.status !== "mismatch";
      const merge = planCourseImport(parsed, state, { replaceAll: false, comparePositions });
      const replace = planCourseImport(parsed, state, { replaceAll: true, comparePositions });
      const blockers = {
        merge: [...fileBlockers(parsed, { replaceAll: false }), ...heldCodeBlockers(parsed, state)],
        replaceAll: [...fileBlockers(parsed, { replaceAll: true }), ...heldCodeBlockers(parsed, state, new Set(replace.removeControlIds))],
      };

      const { assignments: classAssignments, fromCourseNames } =
        deriveClassAssignments(parsed);

      const matchRows = classAssignments.map((a) => {
        const best = findBestClassMatch(a.className, dbClasses);
        return {
          courseName: a.courseName,
          className: a.className,
          dbClassSeq: best?.seq ?? 0,
          dbClassName: best?.name ?? "",
          matchType: (best?.matchType ?? "none") as ClassMatchType,
        };
      });
      const familyOf = new Map(parsed.courses.map((c) => [c.name, c.family ?? c.name]));
      const { preselect, warnings } = classPreselection(matchRows, (name) => familyOf.get(name));
      const classMap: Record<
        string,
        Array<{
          dbClassId: number;
          dbClassName: string;
          matched: boolean;
          matchType: ClassMatchType;
          /** The dialog seeds its mapping from this: never a substring guess, never a class on two courses. */
          preselect: boolean;
        }>
      > = {};
      matchRows.forEach((r, i) => {
        if (!classMap[r.courseName]) classMap[r.courseName] = [];
        classMap[r.courseName].push({
          dbClassId: r.dbClassSeq,
          dbClassName: r.dbClassName,
          matched: r.dbClassSeq > 0,
          matchType: r.matchType,
          preselect: preselect[i],
        });
      });

      const coursePreview = parsed.courses.map((c: ParsedCourse) => {
        const controlCount = c.controls.filter((cc) => cc.type === "Control").length;
        const assignments = classAssignments
          .filter((a) => a.courseName === c.name)
          .map((a) => a.className);
        return {
          name: c.name,
          // IOF `CourseFamily` (row F9): a variant of another tool's forked
          // course; it imports as a separate linear course, no group inferred.
          family: c.family ?? null,
          length: c.length,
          climb: c.climb,
          controlCount,
          xmlClassNames: assignments,
          classMatches: classMap[c.name] ?? [],
        };
      });

      const fileControls = parsed.controls.filter((c) => c.type === "Control");
      const existingControls = fileControls.filter((c) => merge.controlMatch.get(c.id)).length;

      return {
        courses: coursePreview,
        totalControls: fileControls.length,
        newControls: fileControls.length - existingControls,
        existingControls,
        startControls: parsed.controls.filter((c) => c.type === "Start").length,
        finishControls: parsed.controls.filter((c) => c.type === "Finish").length,
        mapScale: parsed.mapScale,
        dbClasses: dbClasses.map((c) => ({ id: c.seq, name: c.name })),
        classNamesFromCourseNames: fromCourseNames,
        blockers,
        warnings,
        consequences: { merge: merge.consequences, replaceAll: replace.consequences },
        // Coordinate provenance: lets the dialog warn when the file's
        // control positions belong to a different map than the event's.
        coordinateAlignment: alignment.status,
        sourceMapName: alignment.sourceMapName,
        sourceMapKind: alignment.sourceMapKind,
        alignedFromMapName: alignment.alignedFromMapName,
        eventMapName: alignment.eventMapName,
      };
    }),

  /**
   * Commit a preview: create/update controls, courses (+ course_controls
   * join rows), optionally assign courses to classes, and save per-course
   * GeoJSON geometry. When `replaceAll: true`, the courses and controls
   * the file does not carry are soft-deleted and the classes on a removed
   * course lose it. One transaction (course-layer.md §6.4 "Import semantics").
   */
  importCourses: coursesEditRaceProcedure
    .meta({
      mcp: {
        summary: "Imports courses and controls from IOF XML, Purple Pen or OCAD",
        description:
          "Send the file with oxygen_file (purpose courses) and give it as xmlContent (IOF XML or Purple Pen) or ocdBase64 (OCAD). Read course.previewImport first. " +
          "A course with the same name and a control with the same code are overwritten; the others stay, unless replaceAll.",
        risk: "destructive",
        preview: { op: "course.previewImport" },
        files: COURSE_FILES,
      },
    })
    .input(
      z.object({
        xmlContent: importXmlField,
        ocdBase64: importOcdField,
        classMapping: z
          .record(z.string().describe("The course's name in the file"), z.array(z.number().int().describe("Class id, from dbClasses of the preview")))
          .describe("Which classes run each course. A class can be on one course; courses left out keep their classes")
          .optional(),
        replaceAll: z.boolean().optional().default(false).describe("Also remove every course and control of the event that the file does not have"),
        /**
         * Import courses and controls without their coordinates. The
         * escape hatch for a Purple Pen file whose map Oxygen does not
         * have: codes, sequences and leg lengths are still correct, and
         * the controls can be placed in the course editor afterwards.
         */
        skipPositions: z.boolean().optional().default(false).describe("Leave out the positions, for a file made on another map than the event's: codes, order and lengths are still right"),
      }),
    )
    .mutation(inImportTransaction(prepareCourseImport, async ({ ctx, input, prepared }) => {
      // `ctx.db` is the import's transaction (course-import-tx.ts); the file
      // was parsed and checked before it opened (`prepareCourseImport`).
      const eventId = ctx.event.id;
      const { alignment, ocdCrs } = prepared;
      const parsed = alignment.parsed;
      const skipPositions = input.skipPositions;
      const { courseGeometry, geometrySource } = parsed;

      let controlsCreated = 0;
      let controlsUpdated = 0;
      let coursesCreated = 0;
      let coursesUpdated = 0;
      let classesAssigned = 0;

      // Refusals before anything is written (course-layer.md §6.4): an empty
      // or wrong file, duplicate ids, a class mapped to two courses, and a
      // file control whose code a live start / finish holds (F32).
      // The file's own refusals ran in `prepareCourseImport`; the plan and
      // the F32 guard read the event inside the transaction.
      const state = await loadImportState(ctx.db, eventId);
      const plan = planCourseImport(parsed, state, {
        replaceAll: input.replaceAll,
        comparePositions: !skipPositions && alignment.status !== "mismatch",
      });
      const held = heldCodeBlockers(parsed, state, input.replaceAll ? new Set(plan.removeControlIds) : undefined);
      if (held.length > 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: blockerMessage(held[0]) });
      }

      // ── 0. Replace all: what the file does not carry goes ────
      // Matched rows are never flipped, so they keep what is theirs and are
      // counted as updated; the classes on a removed course lose it.
      if (input.replaceAll) {
        await ctx.db.course.updateMany({
          where: { eventId, removed: false, id: { in: plan.removeCourseIds } },
          data: { removed: true },
        });
        await ctx.db.control.updateMany({
          where: { eventId, removed: false, id: { in: plan.removeControlIds } },
          data: { removed: true },
        });
        await ctx.db.class.updateMany({
          where: { eventId, id: { in: plan.unassignClassIds } },
          data: { courseId: null },
        });
      }

      // ── 1. Controls ─────────────────────────────────────────
      // Matching is the plan's: by code, a start / finish by its name, a
      // crossing point by name among crossing points; a live row before a
      // removed one (course-layer.md §6.4).
      /** Rows a file id already wrote ("31" and "131" on one "31;131" site). */
      const writtenSites = new Set<string>();
      /** Codes live rows hold: a restored row drops the extra ones another took. */
      const liveCodes = new Map<string, string>();
      const removing = new Set(input.replaceAll ? plan.removeControlIds : []);
      for (const c of state.controls) {
        // A row Replace all removes frees its codes; a live start / finish's
        // unit code (F32) is held like a control's.
        if (c.removed || removing.has(c.id)) continue;
        for (const code of c.codes.split(";").map((x) => x.trim()).filter(Boolean)) liveCodes.set(code.toLowerCase(), c.id);
      }
      // A removed row the file restores by its code claims that code, so an
      // older removed row restored for another code drops it as an extra.
      for (const pc of parsed.controls) {
        const row = pc.type === "Control" ? plan.controlMatch.get(pc.id) : undefined;
        const key = pc.id.trim().toLowerCase();
        if (row?.removed && !liveCodes.has(key)) liveCodes.set(key, row.id);
      }

      /** Map: parsed control id (e.g. "31", "STA1") → PG control UUID. */
      const controlIdMap = new Map<string, string>();
      /** The parsed ids that are crossing points (row F9): a leg's `crossing` may name only these. */
      const crossingIds = new Set<string>();

      for (const pc of parsed.controls) {
        // An IOF crossing point is a code-less `crossing_point` site named by
        // its id ("Passeringspunkt 1" from an Oxygen export), matched on
        // re-import by name among the crossing points only, and created with a
        // seq above MARK_SEQ_BASE as `control.create` allocates it
        // (course-layer.md §6.3, §10.3; row F9).
        if (pc.type === "CrossingPoint") {
          const existing = plan.controlMatch.get(pc.id);
          // WGS84 as for a control: a real pair overwrites, none keeps the stored one (null on create).
          const hasWgs = !skipPositions && (pc.lat !== 0 || pc.lng !== 0);
          const data = {
            name: pc.id,
            codes: "",
            status: valueToControlStatus(0),
            ...(skipPositions ? {} : { xpos: pc.mapX, ypos: pc.mapY }),
            ...(hasWgs ? { lat: pc.lat, lng: pc.lng } : {}),
            removed: false,
          };
          if (existing) {
            await ctx.db.control.update({ where: { id: existing.id }, data });
            controlIdMap.set(pc.id, existing.id);
            if (!writtenSites.has(existing.id)) {
              if (existing.removed) controlsCreated++;
              else controlsUpdated++;
            }
            writtenSites.add(existing.id);
          } else {
            const top = await ctx.db.control.aggregate({ where: { eventId, seq: { gt: MARK_SEQ_BASE } }, _max: { seq: true } });
            const created = await ctx.db.control.create({
              data: { eventId, seq: Math.max(MARK_SEQ_BASE, top._max.seq ?? 0) + 1, kind: "crossing_point", ...data },
              select: { id: true },
            });
            controlIdMap.set(pc.id, created.id);
            controlsCreated++;
          }
          crossingIds.add(pc.id);
          continue;
        }

        const status =
          pc.type === "Start"
            ? valueToControlStatus(4)
            : pc.type === "Finish"
              ? valueToControlStatus(5)
              : valueToControlStatus(0);

        // MeOS-style names for start/finish controls; regular controls
        // store the code in `codes` and have an empty name.
        let name: string;
        let codes: string; // a control's; a start / finish's is allocated or kept (F32)
        const suffix = pc.id.match(/(\d+)\s*$/)?.[1] ?? "1";
        if (pc.type === "Start") {
          name = parseInt(suffix, 10) > 1 ? `Start ${suffix}` : "Start 1";
          codes = "";
        } else if (pc.type === "Finish") {
          name = parseInt(suffix, 10) > 1 ? `Mål ${suffix}` : "Mål 1";
          codes = "";
        } else {
          name = "";
          codes = pc.id;
        }

        // Decide what to write for lat/lng. Priority:
        //   1. Parser-provided non-zero lat/lng (IOF XML path).
        //   2. CRS-converted (pc.mapX, pc.mapY) for OCD bundles
        //      whose grid we recognise.
        //   3. Leave existing values intact on update; on insert
        //      store null so `controlCoordinates` can convert later.
        let nextLat: number | null = skipPositions ? null : pc.lat || 0;
        let nextLng: number | null = skipPositions ? null : pc.lng || 0;
        if (skipPositions) {
          nextLat = null;
          nextLng = null;
        } else if ((nextLat === 0 && nextLng === 0) && ocdCrs && (pc.mapX !== 0 || pc.mapY !== 0)) {
          const wgs = mapMmToWgs84(pc.mapX, pc.mapY, ocdCrs);
          if (wgs) {
            nextLat = wgs.lat;
            nextLng = wgs.lng;
          } else {
            nextLat = null;
            nextLng = null;
          }
        } else if (nextLat === 0 && nextLng === 0) {
          nextLat = null;
          nextLng = null;
        }

        const matched = plan.controlMatch.get(pc.id);
        const isEnd = pc.type === "Start" || pc.type === "Finish";
        const baseData = {
          name,
          // A start / finish keeps the code it has; a new one takes one below (F32).
          ...(isEnd ? {} : { codes }),
          status,
          // A position-less import leaves existing coordinates alone and
          // creates new controls unplaced (0, 0) for the course editor.
          ...(skipPositions ? {} : { xpos: pc.mapX, ypos: pc.mapY }),
          // The file's authored circle cuts are the effective set (an OCD
          // bundle with none clears them); IOF / PPen files carry none
          // and leave the column alone (course-layer.md §6.4).
          ...(geometrySource === "ocd" && !skipPositions
            ? { circleGaps: (pc.cuts ?? []).map((g) => ({ start: g.start, end: g.end })) as never }
            : {}),
          removed: false,
          // Descriptions belong to the control row. Only OCD bundles carry
          // them; XML re-imports leave any existing description untouched.
          ...(pc.description
            ? { description: pc.description as Record<string, string> }
            : {}),
        };

        if (matched) {
          // Only overwrite lat/lng when we have a real, non-zero pair.
          // Otherwise preserve whatever the DB already has so a re-
          // import of an OCD whose CRS we don't recognise doesn't blow
          // away previously-resolved coordinates.
          const data: Record<string, unknown> = { ...baseData };
          if (!isEnd) {
            // A matched control keeps what the organiser set on it: status
            // (Bad, Optional), extra codes and name (D3, CRS-001). A removed
            // row the import restores drops an extra code a live row took.
            delete data.status;
            delete data.name;
            delete data.codes;
            // Once per site: a second file id on the same restored site ("131"
            // after "31") must not see the codes the first pass restored.
            if (matched.removed && !writtenSites.has(matched.id)) {
              const kept = matched.codes
                .split(";")
                .map((x) => x.trim())
                .filter((code) => {
                  const holder = liveCodes.get(code.toLowerCase());
                  return code && (code.toLowerCase() === pc.id.trim().toLowerCase() || holder === undefined || holder === matched.id);
                });
              data.codes = kept.join(";") || codes;
            }
          }
          if (nextLat !== null && nextLng !== null) {
            data.lat = nextLat;
            data.lng = nextLng;
          }
          // A removed start / finish the import restores keeps its code
          // unless a live row has since taken its public id: then it takes
          // a new one, as on create (F32, course-layer.md §6.4).
          // The code allocation's lock is held until the import commits.
          if (isEnd && matched.removed && (await codeHolder(ctx.db, eventId, publicControlId(matched), matched.id))) {
            await ctx.db.control.update({
              where: { id: matched.id },
              data: { ...data, codes: String(await allocateStartFinishCode(ctx.db, eventId)) },
            });
          } else {
            await ctx.db.control.update({
              where: { id: matched.id },
              data,
            });
          }
          controlIdMap.set(pc.id, matched.id);
          if (!writtenSites.has(matched.id)) {
            if (matched.removed) controlsCreated++;
            else controlsUpdated++;
          }
          writtenSites.add(matched.id);
          if (matched.removed && !isEnd) {
            for (const code of String(data.codes ?? "").split(";").filter(Boolean)) liveCodes.set(code.toLowerCase(), matched.id);
          }
        } else {
          const data = {
            eventId,
            ...baseData,
            // The exchange marker of an Oxygen IOF export (row F9) makes a
            // new site a map exchange; an existing site keeps its kind.
            ...(pc.mapExchange && pc.type === "Control" ? { kind: "map_exchange" as const } : {}),
            lat: nextLat,
            lng: nextLng,
          };
          // A new start / finish takes the lowest free code in 3–30, as
          // `control.create` (F32, course-layer.md §6.3 / §6.4).
          const created = isEnd
            ? await ctx.db.control.create({
                data: { ...data, codes: String(await allocateStartFinishCode(ctx.db, eventId)) },
                select: { id: true },
              })
            : await ctx.db.control.create({ data: { ...data, codes }, select: { id: true } });
          controlIdMap.set(pc.id, created.id);
          controlsCreated++;
        }
      }

      // ── 2. Courses ──────────────────────────────────────────
      // A materialised variant is never an import target: its root is (§12).
      // Matching by name is the plan's, a live root before a removed one.
      /** Map: parsed course name → PG course UUID. */
      const courseIdMap = new Map<string, string>();
      /** Map: parsed course name → the course its mapped classes follow (incl. a skipped fork). */
      const linkCourseIdMap = new Map<string, string>();
      /** New courses with no stated length: derived from their controls below. */
      const deriveLengthIds: string[] = [];
      /** Existing courses whose file has no leg lengths: legs re-derived, length kept. */
      const deriveLegsIds: string[] = [];
      /** The variants the import's linear courses dropped (journaled with the entry). */
      const variantSyncs: VariantSync[] = [];
      /** Parsed control id → position (map mm, as the geometry's), for the leg gaps. */
      const positionOfCode = new Map(parsed.controls.map((c) => [c.id, { x: c.mapX, y: c.mapY }]));

      for (const pc of parsed.courses) {
        // Merge leaves a local forked course alone: the file formats cannot
        // carry Oxygen's forks. Its controls were updated above (shared
        // sites); a class mapped to it follows the existing root (D3).
        if (plan.skippedCourseNames.has(pc.name)) {
          const rootId = plan.skippedLinkTo.get(pc.name);
          if (rootId) linkCourseIdMap.set(pc.name, rootId);
          continue;
        }
        const lengthStated = statedLength(pc);
        // Encoded legs string (used by the matcher for leg-length stats).
        const legsArr = pc.controls
          .filter((cc) => cc.type === "Control")
          .map((cc) => Math.round(cc.legLength));
        const finishLeg = pc.controls.find((cc) => cc.type === "Finish");
        if (finishLeg) legsArr.push(Math.round(finishLeg.legLength));
        const legsStr = legsArr.length ? legsArr.join(";") + ";" : "";

        // The file's per-course features (import-time only: leg gaps and,
        // for OCD, course objects). Free-order courses have no legs.
        let geom = skipPositions ? null : courseGeometry[pc.name] ?? null;
        if (geom && (pc.orderMode ?? "ordered") === "free_order") {
          geom = {
            ...geom,
            features: geom.features.filter(
              (f) =>
                (f.properties as { symbolType?: string } | null)?.symbolType !==
                "leg",
            ),
          };
        }
        const startCtrl = pc.controls.find((cc) => cc.type === "Start");
        const startName = startCtrl
          ? (() => {
              const m = startCtrl.controlId.match(/(\d+)\s*$/)?.[1] ?? "1";
              return parseInt(m, 10) > 1 ? `Start ${m}` : "Start 1";
            })()
          : "";

        const existing = plan.courseMatch.get(pc.name);
        let courseUuid: string;
        // An IOF / PPen re-import (a format without leg gaps) carries the
        // stored legs — gaps an OCD import or the editor wrote — where the
        // leg still runs between the same sites (course-layer.md §6.4
        // "Importers").
        let carryGaps = false;
        let prevStructure: courseShared.StoredCourseStructure | null = null;
        if (existing) {
          carryGaps = geometrySource === "xml" && !!geom;
          if (carryGaps) {
            const prev = await ctx.db.course.findUnique({
              where: { id: existing.id },
              select: { structure: true },
            });
            const parsedPrev = prev?.structure ? courseShared.courseStructureSchema.safeParse(prev.structure) : null;
            prevStructure = parsedPrev?.success ? parsedPrev.data : null;
          }
          // The file wins on length only when it states one (CRS-032).
          const hasLegLengths = legsArr.some((n) => n > 0);
          await ctx.db.course.update({
            where: { id: existing.id },
            data: {
              name: pc.name,
              ...(lengthStated ? { lengthM: Math.round(pc.length) } : {}),
              // The file's climb when it states one; a file without one leaves a typed climb alone (course-elevation.md §6).
              ...(Math.round(pc.climb) > 0 ? statedClimb(pc.climb, "file") : {}),
              orderMode: pc.orderMode ?? "ordered",
              ...(hasLegLengths ? { legs: legsStr } : {}),
              startName,
              firstAsStart: false,
              lastAsFinish: false,
              removed: false,
              // The file's length; a position-less or length-less import leaves the provenance alone.
              lengthSource: geom && lengthStated ? "file" : undefined,
            },
          });
          courseUuid = existing.id;
          if (existing.removed) coursesCreated++;
          else coursesUpdated++;
          // Stale legs with no file leg lengths: re-derived from the new positions.
          if (!hasLegLengths && !skipPositions) deriveLegsIds.push(existing.id);
        } else {
          const created = await ctx.db.course.create({
            data: {
              eventId,
              name: pc.name,
              lengthM: Math.round(pc.length),
              ...statedClimb(pc.climb, "file"),
              orderMode: pc.orderMode ?? "ordered",
              legs: legsStr,
              startName,
              firstAsStart: false,
              lastAsFinish: false,
              lengthSource: geom && lengthStated ? "file" : null,
            },
            select: { id: true },
          });
          courseUuid = created.id;
          coursesCreated++;
          if (!lengthStated) deriveLengthIds.push(created.id);
        }
        courseIdMap.set(pc.name, courseUuid);
        linkCourseIdMap.set(pc.name, courseUuid);

        // The structure, and through it the column mirror: start / finish
        // sites explicit as the file names them, `course_controls`, the
        // leg gaps the file's 705 pieces leave, the bends of a Purple Pen
        // `<leg>`, an IOF taped route and crossing point (course-layer.md
        // §6.4; row F9). A free-order course has no legs.
        const gapsByLeg = skipPositions || carryGaps || !geom ? new Map<string, courseShared.FractionGap[]>() : legGapsOfFeatures(geom, (code) => positionOfCode.get(code));
        const bendsByLeg = skipPositions || !geom ? new Map<string, { x: number; y: number }[]>() : legBendsOfFeatures(geom);
        const ordered = (pc.orderMode ?? "ordered") === "ordered";
        const items: courseShared.StoredControlItem[] = [];
        let prevCode: string | null = null;
        for (const cc of pc.controls) {
          const siteId = controlIdMap.get(cc.controlId);
          // A crossing point is never an item (course-layer.md §10.3).
          if (!siteId || crossingIds.has(cc.controlId)) continue;
          const key = `${prevCode}>${cc.controlId}`;
          const crossingSite = cc.crossing && crossingIds.has(cc.crossing.controlId) ? controlIdMap.get(cc.crossing.controlId) : undefined;
          const leg = prevCode === null || !ordered
            ? undefined
            : importedLegProps({
                gaps: gapsByLeg.get(key),
                bends: bendsByLeg.get(key),
                style: cc.style,
                crossing: crossingSite ? { controlId: crossingSite, section: cc.crossing?.section } : undefined,
              });
          items.push({ siteId, ...(leg ? { leg } : {}) });
          prevCode = cc.controlId;
        }
        const linear = courseShared.linearStructure(courseUuid, items, { orderMode: pc.orderMode ?? "ordered" }) as courseShared.StoredCourseStructure;
        // A gap-less re-import: the stored legs where the leg still runs between the same sites.
        await persistStructure(ctx.db, eventId, carryGaps ? carryLegs(prevStructure, linear) : linear);
        // An imported course is linear: a root's variants go (§12).
        variantSyncs.push(await syncVariants(ctx.db, eventId, courseUuid));
      }

      // The file's course-level lines and areas (707 / 708 / 709 / 711) are
      // course objects, so nothing of an imported course lives only in the
      // GeoJSON. An OCD import replaces the ones an earlier import wrote.
      if (geometrySource === "ocd" && !skipPositions) {
        await writeImportedObjects(
          ctx.db,
          eventId,
          collectImportedObjects(new Map(Object.entries(courseGeometry))),
          (name) => courseIdMap.get(name),
          { replace: true, rewrittenCourseNames: [...courseIdMap.keys()] },
        );
      }

      // A position-less import must not leave legs derived from the
      // file's unusable coordinates (or from a previous import of the
      // same course names). Derive them from whatever positions the
      // controls actually have — none, for freshly created ones.
      // Lengths stay as the file stated them: those are real metres.
      if (skipPositions) {
        await rebuildCourseLengths(ctx.db, eventId, [...courseIdMap.values()], {
          updateLength: false,
          keepSource: true,
        });
      } else if (deriveLegsIds.length > 0) {
        await rebuildCourseLengths(ctx.db, eventId, deriveLegsIds, { updateLength: false, keepSource: true });
      }
      // A file that states no length: a new course's is derived from its
      // controls, an existing course keeps its stored one (D3, CRS-032).
      if (deriveLengthIds.length > 0) {
        await rebuildCourseLengths(ctx.db, eventId, deriveLengthIds, { updateLength: true });
      }
      // The import moved controls and rewrote courses: every computed climb of the event is computed again,
      // and the imported courses whose file states none get theirs (course-elevation.md §6 "When").
      await clearComputedClimbs(ctx.db, eventId, "all");

      // ── 3. Class → Course assignments ───────────────────────
      if (input.classMapping) {
        for (const [courseName, classSeqs] of Object.entries(input.classMapping)) {
          const courseUuid = linkCourseIdMap.get(courseName);
          if (!courseUuid) continue;
          for (const classSeq of classSeqs) {
            if (classSeq <= 0) continue;
            const cls = await ctx.db.class.findFirst({
              where: { eventId, seq: classSeq, removed: false },
              select: { id: true },
            });
            if (!cls) continue;
            await ctx.db.class.update({
              where: { id: cls.id },
              data: { courseId: courseUuid },
            });
            // The class's variant pool follows its course (§12.4), and its
            // runners the pool (F6b).
            variantSyncs.push(await syncClassPool(ctx.db, cls.id));
            classesAssigned++;
          }
        }
      }

      // ── 4. Journal the import as ONE reference.imported entry ──
      //
      // The full post-import reference state (active controls + courses +
      // the classes the import touched), serialized from the DB so the
      // entry reflects what actually landed. Appended inside the import's
      // transaction: a failure anywhere leaves neither rows nor entry.
      // The rows the import wrote take the entry's own HLC as their token
      // (course-layer.md §7), stamped before the payloads are serialised so
      // a peer applying the entry holds the same one: an editor open on
      // any of them is told on its next write.
      const importHlc = nextServerHlc();
      const importToken = encodeHlc(importHlc);
      await ctx.db.course.updateMany({ where: { id: { in: [...courseIdMap.values()] } }, data: { version: importToken } });
      await ctx.db.control.updateMany({ where: { id: { in: [...controlIdMap.values()] } }, data: { version: importToken } });
      if (input.replaceAll) {
        // The rows Replace all soft-deleted were written by the import too.
        await ctx.db.course.updateMany({ where: { id: { in: plan.removeCourseIds } }, data: { version: importToken } });
        await ctx.db.control.updateMany({ where: { id: { in: plan.removeControlIds } }, data: { version: importToken } });
      }
      const activeControls = await ctx.db.control.findMany({
        where: { eventId, removed: false },
        select: { id: true },
      });
      // The wipe soft-deleted variants behind `syncVariants`' back: their
      // runners and pool rows are cleared here (§12.5).
      variantSyncs.push(await clearRemovedVariants(ctx.db, eventId));
      const variantSync = mergeSyncs(variantSyncs);
      const activeCourses = await ctx.db.course.findMany({
        where: { eventId, removed: false },
        // Roots before their variants: a peer applies the parent row first.
        orderBy: [{ parentCourseId: { sort: "asc", nulls: "first" } }, { seq: "asc" }],
        select: { id: true },
      });
      const activeIds = new Set(activeCourses.map((c) => c.id));
      const droppedVariants = variantSync.childIds.filter((id) => !activeIds.has(id));
      const touchedClassIds = new Set<string>(variantSync.classIds);
      // Under Replace all a peer clears every class the entry does not list
      // (events.ts), so every class still on a course travels with it.
      if (input.classMapping || input.replaceAll) {
        const assigned = await ctx.db.class.findMany({
          where: { eventId, removed: false, courseId: { not: null } },
          select: { id: true },
        });
        for (const c of assigned) touchedClassIds.add(c.id);
      }
      await appendJournal(ctx.db, {
        eventId,
        hlc: importHlc,
        type: "reference.imported",
        payload: {
          replaceAll: input.replaceAll,
          controls: await Promise.all(
            activeControls.map((c) => controlUpsertPayload(ctx.db, c.id)),
          ),
          courses: await Promise.all(
            [...activeCourses.map((c) => c.id), ...droppedVariants].map((id) => courseUpsertPayload(ctx.db, id)),
          ),
          classes: await Promise.all(
            [...touchedClassIds].map((id) => classUpsertPayload(ctx.db, id)),
          ),
        },
      });
      // The runners whose variant the import dropped or dealt (the courses
      // and pools travel in the entry above).
      await emitVariantSync(ctx.db, eventId, { childIds: [], classIds: [], runners: variantSync.runners });

      return {
        controlsCreated,
        controlsUpdated,
        coursesCreated,
        coursesUpdated,
        classesAssigned,
        coursesSkippedForked: plan.consequences.coursesSkippedForked,
        coursesRemoved: plan.consequences.coursesRemoved,
        controlsRemoved: plan.consequences.controlsRemoved.length,
        // The classes Replace all took a course from and the mapping did not give one back.
        classesUnassigned: plan.unassignClassIds.length
          ? await ctx.db.class.count({ where: { id: { in: plan.unassignClassIds }, courseId: null } })
          : 0,
        runnersLosingVariant: plan.consequences.runnersLosingVariant,
        coordinateAlignment: skipPositions
          ? ("skipped" as const)
          : alignment.status,
        alignedFromMapName: alignment.alignedFromMapName,
      };
    })),
});

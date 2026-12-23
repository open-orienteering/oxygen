/**
 * What a printed map is read against, for `resolveSheet`, and the window of one map: the part of the terrain its
 * frame shows (docs/course-layout.md §1). `courseMap.resolveSheet` and `courseObject.fitToFrame` read through here.
 */

import { TRPCError } from "@trpc/server";
import { type MapRowContext, type MapWindow, course, resolveSheet, sheetInputForMapRow } from "@oxygen/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { classesByCourse, readCourseObjects, withOutlines } from "../course-objects.js";
import { loadPageObjects } from "../page-objects.js";
import { getBaseMapInfoOrNull } from "./map-source.js";
import { readEventOverprint } from "./overprint.js";

type Tx = Prisma.TransactionClient;

/** A map's course with what `resolveSheet` draws of it. */
export const SHEET_COURSE_INCLUDE = {
  classes: { select: { name: true } },
  courseControls: { orderBy: { position: "asc" as const }, include: { control: true } },
} satisfies Prisma.CourseInclude;

/** A map's row with what `sheetInputForMapRow` reads of it. */
export const SHEET_INCLUDE = { template: true, class: { select: { seq: true } }, course: { include: SHEET_COURSE_INCLUDE } } satisfies Prisma.CourseMapInclude;

/** The event as its maps are resolved against it. One read after another: a transaction has one connection. */
export async function loadMapRowContext(tx: Tx, eventId: bigint) {
  const mapInfo = await getBaseMapInfoOrNull(tx, eventId);
  const eventRow = await tx.event.findUnique({ where: { id: eventId }, select: { name: true, date: true, autoOverprintCuts: true, overprint: true } });
  const allControls = await tx.control.findMany({
    where: { eventId, removed: false },
    select: { id: true, seq: true, codes: true, name: true, status: true, kind: true, xpos: true, ypos: true, description: true },
  });
  const courseObjects = await withOutlines(tx, eventId, await readCourseObjects(tx, eventId), { trace: false });
  return {
    allControls,
    courseObjects,
    classesByCourse: await classesByCourse(tx, eventId),
    pageObjects: await loadPageObjects(tx, eventId),
    event: { name: eventRow?.name ?? "", date: eventRow?.date ?? new Date(0) },
    mapInfo: { scale: mapInfo?.scale ?? null, meridianTiltDeg: mapInfo?.meridianTiltDeg ?? null },
    autoCuts: eventRow?.autoOverprintCuts ?? true,
    // K13 (course-layout.md §10): what the editor draws is what prints.
    overprint: readEventOverprint(eventRow?.overprint, eventId),
  } satisfies MapRowContext;
}

/**
 * One map's window as `resolveSheet` answers it, and the course objects the map shows (their ids): those in its
 * scope, an attached one only where its control is on the map, in any alternative of a course with variations.
 */
export async function mapWindowOf(tx: Tx, eventId: bigint, seq: number): Promise<{ window: MapWindow; objectIds: ReadonlySet<number> }> {
  const row = await tx.courseMap.findUnique({ where: { eventId_seq: { eventId, seq } }, include: SHEET_INCLUDE });
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Course map not found" });
  if (!row.template) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
  const input = sheetInputForMapRow(row, await loadMapRowContext(tx, eventId));
  const { layout, sheet } = resolveSheet(input);
  const structure = course.courseStructureSchema.safeParse(row.course?.structure);
  const drawn = new Set([...sheet.course.sites.map((s) => s.id), ...(structure.success ? course.structureSiteIds(structure.data) : [])]);
  const shown = (input.courseObjects ?? []).filter((o) => !o.attach || drawn.has(String(o.attach.controlId)));
  return { window: layout.window, objectIds: new Set(shown.map((o) => Number(o.id))) };
}

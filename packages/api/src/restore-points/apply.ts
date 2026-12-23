/**
 * Puts the event's course setting and layout back as a point has them
 * (docs/system/restore-points.md §4). Rows keep their ids and numbers, so
 * links and other rows' references hold; every row written gets a new version,
 * so an editor that has the old one open is refused instead of writing over
 * the restore. Nothing about runners, cards or results is read or written, but
 * for the variant a runner of a forked course is dealt.
 */
import { TRPCError } from "@trpc/server";
import { encodeHlc } from "@oxygen/shared";
import { clearComputedClimbs } from "../course-geometry.js";
import { loadEventCrs } from "../event-crs.js";
import { mapMmToWgs84 } from "../map-projection.js";
import { graphicPixelSize } from "../course-maps/graphics.js";
import { clearRemovedVariants, emitVariantSync, mergeSyncs, syncClassPool, type VariantSync } from "../course-variants.js";
import { lockEventLeaseAndSync } from "../event-locks.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { appendJournal } from "../journalEmit.js";
import { eventDocumentHash } from "../map-store/event-document.js";
import { classUpsertPayload, controlUpsertPayload, courseUpsertPayload } from "../referenceJournal.js";
import { nextServerHlc } from "../serverClock.js";
import { knownFields } from "../sync/knownFields.js";
import { mayWriteEventData, writeRefusalError } from "../sync/lease.js";
import { withDbNulls } from "../sync/snapshotMaps.js";
import { diffOf, type PartDiff, type PointDiff } from "./diff.js";
import { digestOf, unpack, type PointContent, type PointRow } from "./format.js";
import { isWriteConflict, lockPoints, readContent, storePoint, type PointRef } from "./take.js";

type Tx = Prisma.TransactionClient;

/** What happened since a point that a restore must not meet. */
export interface Blocker {
  reason: "race" | "checkedOut" | "map";
  message: string;
}

/** Journal entries about the race itself: once there is one, the courses are what was run. */
const RACE_ENTRIES = [
  { type: "card.read" },
  { type: { startsWith: "punch." } },
  { type: "start.recorded" },
  { type: { startsWith: "finish." } },
  { type: "result.applied" },
];

export async function blockersOf(db: PrismaClient | Tx, eventId: bigint, point: { journalSeq: bigint; documentHash: string | null }): Promise<Blocker[]> {
  const blockers: Blocker[] = [];
  const verdict = await mayWriteEventData(db, eventId);
  if (!verdict.ok) blockers.push({ reason: "checkedOut", message: writeRefusalError(verdict).message });
  if (await db.journalEntry.findFirst({ where: { eventId, ingestSeq: { gt: point.journalSeq }, OR: RACE_ENTRIES }, select: { id: true } })) {
    blockers.push({ reason: "race", message: "Cards have been read, or starts, finishes or punches recorded, since this point: the courses are what was run." });
  }
  if ((await eventDocumentHash(db, eventId)) !== point.documentHash) {
    blockers.push({ reason: "map", message: "The event's map has been replaced since this point, or its corrections built into it, so the positions might not fit." });
  }
  return blockers;
}

/** A stored point with its content, or `NOT_FOUND`. */
export async function loadPoint(db: PrismaClient | Tx, eventId: bigint, id: string) {
  const point = await db.restorePoint.findFirst({ where: { id, eventId } });
  if (!point) throw new TRPCError({ code: "NOT_FOUND", message: "There is no such restore point in this event" });
  return { ...point, content: unpack(point.data) };
}

export interface Restored {
  /** The state before the restore, as a point. */
  savedAs: PointRef;
  diff: PointDiff;
}

const BUSY = "The restore was undone and nothing was changed: somebody was changing the event at the same time. Try again.";

export async function restorePoint(db: PrismaClient, eventId: bigint, id: string, by: { userId: string | null; via: "web" | "mcp"; expect?: string }): Promise<Restored> {
  try {
    return await db.$transaction(
      async (tx) => {
        await lockEventLeaseAndSync(tx, eventId);
        // The course import's own lock: an import and a restore are never half in each other.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`course-import:${eventId}`}))`;
        await lockPoints(tx, "restore");
        await lockRows(tx, eventId);
        const point = await loadPoint(tx, eventId, id);
        const [blocker] = await blockersOf(tx, eventId, point);
        if (blocker) throw new TRPCError({ code: "PRECONDITION_FAILED", message: blocker.message });
        const now = await readContent(tx, eventId);
        if (by.expect && by.expect !== digestOf(now)) {
          throw new TRPCError({ code: "CONFLICT", message: "The event has changed since you looked at what the restore does. Look again before you restore." });
        }
        const diff = diffOf(point.content, now);
        const savedAs = await storePoint(tx, eventId, now, { kind: "restore", createdBy: by.userId, via: by.via, keep: [id] });
        if (!diff.empty) {
          await write(tx, eventId, point.content, diff);
          await tx.restorePoint.update({ where: { id }, data: { restoredAt: new Date() }, select: { id: true } });
        }
        return { savedAs, diff };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (err) {
    // P2028 ran out of time; P2002 met a row that somebody made after the locks were taken.
    const met = err instanceof Prisma.PrismaClientKnownRequestError && ["P2028", "P2002"].includes(err.code);
    if (met || isWriteConflict(err)) throw new TRPCError({ code: "TIMEOUT", message: BUSY, cause: err });
    throw err;
  }
}

/** Holds back every edit of a row the restore compares, so that none lands between the reading and the writing. */
async function lockRows(tx: Tx, eventId: bigint): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."events" WHERE "id" = ${eventId} FOR NO KEY UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."controls" WHERE "event_id" = ${eventId} ORDER BY "id" FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."courses" WHERE "event_id" = ${eventId} ORDER BY "id" FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."classes" WHERE "event_id" = ${eventId} ORDER BY "id" FOR NO KEY UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."map_templates" WHERE "event_id" = ${eventId} ORDER BY "id" FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."course_maps" WHERE "event_id" = ${eventId} ORDER BY "id" FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."page_objects" WHERE "event_id" = ${eventId} ORDER BY "id" FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."course_objects" WHERE "event_id" = ${eventId} ORDER BY "id" FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."graphics" WHERE "event_id" = ${eventId} ORDER BY "id" FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "oxygen"."leg_routes" WHERE "event_id" = ${eventId} ORDER BY "id" FOR UPDATE`;
}

/** The nullable JSON columns, where Prisma wants a null spelled out. */
const NULLABLE_JSON: Record<string, readonly string[]> = {
  control: ["description", "circleGaps"],
  course: ["descriptionInstructions", "structure"],
  courseMap: ["windowCenter", "layout"],
  courseObject: ["attach"],
};

const written = ({ gone, changed }: PartDiff) => [...gone, ...changed];
const idsOf = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);

async function write(tx: Tx, eventId: bigint, point: PointContent, { parts, event }: PointDiff): Promise<void> {
  // One reading of the clock for all: the journal entry's own, as an import does (course-layer.md §7).
  const hlc = nextServerHlc();
  const version = encodeHlc(hlc);
  const upsert = async (model: "control" | "course" | "mapTemplate" | "courseMap" | "pageObject" | "courseObject", row: PointRow) => {
    const { id, ...stored } = knownFields(model, row);
    const data = { ...withDbNulls(stored, NULLABLE_JSON[model] ?? []), version };
    await (tx[model] as unknown as { upsert(args: unknown): Promise<unknown> }).upsert({ where: { id }, create: { ...data, id, eventId }, update: data });
  };

  const crs = parts.controls.gone.length + parts.controls.changed.length > 0 ? await loadEventCrs(tx, eventId) : null;
  for (const row of written(parts.controls)) {
    const place = "lat" in row ? {} : { lat: null, lng: null, ...(crs ? mapMmToWgs84(Number(row.xpos), Number(row.ypos), crs) : {}) };
    await upsert("control", { ...row, ...place });
  }
  await tx.control.updateMany({ where: { id: { in: idsOf(parts.controls.made) } }, data: { removed: true, version } });

  // The point has roots before their variants.
  for (const { courseControls, ...row } of point.parts.courses.filter((course) => written(parts.courses).some(({ id }) => id === course.id))) {
    await upsert("course", row as PointRow);
    await tx.courseControl.deleteMany({ where: { courseId: row.id } });
    await tx.courseControl.createMany({ data: (courseControls as Record<string, unknown>[]).map((control) => ({ ...knownFields("courseControl", control), courseId: row.id })) as never });
  }
  await tx.course.updateMany({ where: { id: { in: idsOf(parts.courses.made) } }, data: { removed: true, version } });

  await writeGraphics(tx, eventId, parts.graphics);

  await tx.mapTemplate.deleteMany({ where: { id: { in: idsOf(parts.templates.made) } } });
  // Names are unique in the event, and two may have changed places.
  for (const { id } of parts.templates.changed) await tx.mapTemplate.update({ where: { id }, data: { name: `restoring ${id}` } });
  for (const row of written(parts.templates)) await upsert("mapTemplate", row);
  await tx.courseMap.deleteMany({ where: { id: { in: idsOf(parts.maps.made) } } });
  for (const row of written(parts.maps)) await upsert("courseMap", row);
  await tx.pageObject.deleteMany({ where: { id: { in: idsOf(parts.pageObjects.made) } } });
  for (const row of written(parts.pageObjects)) await upsert("pageObject", row);
  await tx.courseObject.deleteMany({ where: { id: { in: idsOf(parts.mapObjects.made) } } });
  for (const row of written(parts.mapObjects)) await upsert("courseObject", row);

  await writeRoutes(tx, eventId, parts.routes);
  const classIds = await writeClassLinks(tx, eventId, parts);
  if (event) await tx.event.update({ where: { id: eventId }, data: knownFields("event", point.event) as never });

  // What follows from the courses, as after an import.
  const syncs: VariantSync[] = [];
  for (const id of classIds) syncs.push(await syncClassPool(tx, id));
  syncs.push(await clearRemovedVariants(tx, eventId));
  const sync = mergeSyncs(syncs);
  await clearComputedClimbs(tx, eventId, "all");

  const all = (part: PartDiff) => idsOf([...written(part), ...part.made]);
  const [controls, courses, classes] = [all(parts.controls), [...new Set([...all(parts.courses), ...sync.childIds])], [...new Set([...classIds, ...sync.classIds])]];
  if (controls.length + courses.length + classes.length === 0) return;
  // Roots first: a peer applies them in this order.
  const ordered = await tx.course.findMany({ where: { id: { in: courses } }, orderBy: [{ parentCourseId: { sort: "asc", nulls: "first" } }, { seq: "asc" }], select: { id: true } });
  await appendJournal(tx, {
    eventId,
    hlc,
    type: "reference.imported",
    payload: {
      replaceAll: false,
      controls: await Promise.all(controls.map((id) => controlUpsertPayload(tx, id))),
      courses: await Promise.all(ordered.map(({ id }) => courseUpsertPayload(tx, id))),
      classes: await Promise.all(classes.map((id) => classUpsertPayload(tx, id))),
    },
  });
  await emitVariantSync(tx, eventId, { childIds: [], classIds: [], runners: sync.runners });
}

/** Layouts name an image by its id, so a deleted one comes back with it. */
async function writeGraphics(tx: Tx, eventId: bigint, { made, changed, gone }: PartDiff): Promise<void> {
  await tx.graphic.deleteMany({ where: { eventId, id: { in: made.map(({ id }) => BigInt(id)) } } });
  for (const row of [...gone, ...changed]) {
    const blob = await tx.restorePointBlob.findUnique({ where: { eventId_sha256: { eventId, sha256: String(row.sha256) } } });
    if (!blob) throw new Error(`Restore point image ${String(row.sha256)} is missing`);
    const mime = String(row.mime);
    const size = graphicPixelSize(blob.data, mime) ?? { widthPx: 0, heightPx: 0 };
    const data = { name: String(row.name), mime, data: blob.data, sizeBytes: blob.sizeBytes, ...size, outline: Prisma.DbNull };
    await tx.graphic.upsert({ where: { id: BigInt(row.id) }, create: { ...data, id: BigInt(row.id), eventId, createdAt: String(row.createdAt) }, update: data });
  }
}

/** A pair of controls has one chosen route at most, so the routes of a pair go back together; the automatic one is found again. */
async function writeRoutes(tx: Tx, eventId: bigint, { made, changed, gone }: PartDiff): Promise<void> {
  const pairs = new Map([...made, ...changed, ...gone].map(({ fromControlId, toControlId }) => [`${String(fromControlId)} ${String(toControlId)}`, { fromControlId: String(fromControlId), toControlId: String(toControlId) }]));
  if (pairs.size === 0) return;
  const differs = new Set(idsOf([...made, ...changed]));
  const kept = await tx.legRoute.findMany({ where: { eventId, autoBasis: null, OR: [...pairs.values()] } });
  await tx.legRoute.deleteMany({ where: { eventId, OR: [...pairs.values()] } });
  const rows = [...kept.filter(({ id }) => !differs.has(id)), ...[...gone, ...changed].map((row) => ({ ...knownFields("legRoute", row), eventId }))];
  await tx.legRoute.createMany({ data: rows.map((row) => ({ ...row, updatedAt: new Date() })) as never });
}

/** Which course a class runs, and what its maps are printed from. Answers with the classes whose pool of variants may differ. */
async function writeClassLinks(tx: Tx, eventId: bigint, { classes, courses }: PointDiff["parts"]): Promise<string[]> {
  const touched = new Set<string>();
  for (const { id, ...links } of classes.changed) {
    await tx.class.update({ where: { id }, data: knownFields("class", links) as never });
    touched.add(id);
  }
  // A class made since loses a course that is gone now, and nothing else. One that had a deleted course at the point has it again: the course can come back with its classes.
  const orphans = await tx.class.findMany({ where: { id: { in: idsOf(classes.made) }, course: { removed: true } }, select: { id: true } });
  for (const { id } of orphans) touched.add(id);
  await tx.class.updateMany({ where: { id: { in: idsOf(orphans) } }, data: { courseId: null } });
  const rewritten = idsOf([...written(courses), ...courses.made]);
  for (const { id } of await tx.class.findMany({ where: { eventId, removed: false, courseId: { in: rewritten } }, select: { id: true } })) touched.add(id);
  return [...touched];
}

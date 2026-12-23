/** Reads what a restore point holds and stores it (docs/system/restore-points.md §2). */
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { eventDocumentHash } from "../map-store/event-document.js";
import { digestOf, FORMAT, pack, PARTS, pointRow, toJson, type PointContent, type PointRow } from "./format.js";
import { expired } from "./retention.js";

type Db = PrismaClient | Prisma.TransactionClient;

export type PointKind = "manual" | "auto" | "restore";

/** Packed. An event with 80 printed maps is a few hundred kB; what is over this is a mistake somewhere. */
const MAX_BYTES = 8 * 1024 * 1024;

export class PointTooLargeError extends Error {
  constructor(bytes: number) {
    super(`The courses and maps of this event take ${Math.ceil(bytes / 1024 / 1024)} MB, more than a restore point holds (${MAX_BYTES / 1024 / 1024} MB).`);
  }
}

/** The event's course setting and layout, as they are in `tx`. */
export async function readContent(tx: Db, eventId: bigint): Promise<PointContent> {
  const live = { eventId, removed: false };
  const bySeq = { orderBy: { seq: "asc" } } as const;
  const event = await tx.event.findUniqueOrThrow({ where: { id: eventId }, select: { overprint: true, autoOverprintCuts: true, printQuality: true } });
  const controls = await tx.control.findMany({ where: live, ...bySeq });
  const courses = await tx.course.findMany({
    where: live,
    orderBy: [{ parentCourseId: { sort: "asc", nulls: "first" } }, { seq: "asc" }],
    include: { courseControls: { orderBy: { position: "asc" }, omit: { courseId: true } } },
  });
  const classes = await tx.class.findMany({ where: live, ...bySeq, select: { id: true, courseId: true, printScale: true, sheetTemplateId: true } });
  const graphics = await tx.$queryRaw<{ id: bigint; name: string; mime: string; createdAt: Date; sha256: string }[]>`
    SELECT "id", "name", "mime", "created_at" AS "createdAt", encode(sha256("data"), 'hex') AS "sha256"
    FROM "oxygen"."graphics" WHERE "event_id" = ${eventId} ORDER BY "id"`;
  const rows = (list: readonly Record<string, unknown>[]): PointRow[] => list.map(pointRow);
  return {
    parts: {
      controls: rows(controls),
      // A computed climb is worked out again after a restore, so it is no part of the state.
      courses: rows(courses.map((c) => (c.climbSource === "computed" ? { ...c, climbM: 0, climbSource: null } : c))),
      graphics: rows(graphics),
      templates: rows(await tx.mapTemplate.findMany({ where: { eventId }, ...bySeq })),
      maps: rows(await tx.courseMap.findMany({ where: { eventId }, ...bySeq })),
      pageObjects: rows(await tx.pageObject.findMany({ where: { eventId }, ...bySeq })),
      mapObjects: rows(await tx.courseObject.findMany({ where: { eventId }, ...bySeq })),
      classes: rows(classes),
      // The automatic routes are searched for again (docs/course-elevation.md §7.5).
      routes: rows(await tx.legRoute.findMany({ where: { eventId, autoBasis: null }, orderBy: { id: "asc" } })),
    },
    event: toJson(event) as Record<string, unknown>,
    map: { documentHash: await eventDocumentHash(tx, eventId) },
  };
}

export interface PointRef {
  id: string;
  createdAt: Date;
}

export interface TakeOptions {
  kind: PointKind;
  label?: string;
  createdBy: string | null;
  via: "web" | "mcp";
  /** Points that must not make room for this one. */
  keep?: readonly string[];
}

/**
 * Stores `content` as a point, unless the newest one holds the same: then
 * that one is the answer. Call it with the transaction the content was read in.
 */
export async function storePoint(tx: Prisma.TransactionClient, eventId: bigint, content: PointContent, options: TakeOptions, now = new Date()): Promise<PointRef & { existing: boolean }> {
  const digest = digestOf(content);
  const newest = await tx.restorePoint.findFirst({ where: { eventId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, createdAt: true, digest: true, label: true } });
  if (newest?.digest === digest) {
    // A name given by hand is worth having on it.
    if (options.label && !newest.label) await tx.restorePoint.update({ where: { id: newest.id }, data: { label: options.label } });
    return { id: newest.id, createdAt: newest.createdAt, existing: true };
  }
  const data = pack(content);
  if (data.byteLength > MAX_BYTES) throw new PointTooLargeError(data.byteLength);
  const hashes = [...new Set(content.parts.graphics.map((row) => String(row.sha256)))];
  if (hashes.length > 0) {
    await tx.$executeRaw`
      INSERT INTO "oxygen"."restore_point_blobs" ("event_id", "sha256", "size_bytes", "data")
      SELECT DISTINCT ON (g."sha256") ${eventId}, g."sha256", octet_length(g."data"), g."data"
      FROM (SELECT encode(sha256("data"), 'hex') AS "sha256", "data" FROM "oxygen"."graphics" WHERE "event_id" = ${eventId}) g
      WHERE g."sha256" = ANY(${hashes}) AND NOT EXISTS (SELECT 1 FROM "oxygen"."restore_point_blobs" b WHERE b."event_id" = ${eventId} AND b."sha256" = g."sha256")
      ON CONFLICT DO NOTHING`;
  }
  const { _max: head } = await tx.journalEntry.aggregate({ where: { eventId }, _max: { ingestSeq: true } });
  const point = await tx.restorePoint.create({
    data: {
      eventId,
      createdAt: now,
      kind: options.kind,
      label: options.label ?? "",
      createdBy: options.createdBy,
      via: options.via,
      journalSeq: head.ingestSeq ?? 0n,
      format: FORMAT,
      digest,
      documentHash: content.map.documentHash,
      counts: Object.fromEntries(PARTS.map((part) => [part, content.parts[part].length])),
      graphicHashes: hashes,
      sizeBytes: data.byteLength,
      data: Uint8Array.from(data),
    },
    select: { id: true, createdAt: true },
  });
  await prune(tx, eventId, now, [point.id, ...(options.keep ?? [])]);
  return { ...point, existing: false };
}

/** Points over the limits go, and the images that only they held. */
async function prune(tx: Prisma.TransactionClient, eventId: bigint, now: Date, keep: readonly string[]): Promise<void> {
  const points = await tx.restorePoint.findMany({ where: { eventId }, select: { id: true, kind: true, createdAt: true } });
  const gone = expired(points, now, keep);
  if (gone.length === 0) return;
  await tx.restorePoint.deleteMany({ where: { id: { in: gone } } });
  await tx.$executeRaw`
    DELETE FROM "oxygen"."restore_point_blobs" b WHERE b."event_id" = ${eventId}
      AND NOT EXISTS (SELECT 1 FROM "oxygen"."restore_points" p WHERE p."event_id" = ${eventId} AND b."sha256" = ANY(p."graphic_hashes"))`;
}

/** One at a time per event: two would race for the limits, and a restore must not meet either. */
export async function lockPoints(tx: Prisma.TransactionClient, eventId: bigint): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`restore-points:${eventId}`}))`;
}

/** Another transaction was in the way (SQLSTATE 40001, 40P01): Prisma says so in one way for its own statements, in another for raw ones. */
export function isWriteConflict(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const adapter = err.meta?.driverAdapterError as { cause?: { kind?: unknown } } | undefined;
  return err.code === "P2034" || adapter?.cause?.kind === "TransactionWriteConflict";
}

/** Everything is read at one moment, however long it takes. */
export async function takePoint(db: PrismaClient, eventId: bigint, options: TakeOptions, tries = 3): Promise<PointRef & { existing: boolean }> {
  try {
    return await db.$transaction(
      async (tx) => {
        await lockPoints(tx, eventId);
        return storePoint(tx, eventId, await readContent(tx, eventId), options);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000, maxWait: 10_000 },
    );
  } catch (err) {
    // Another point was made, or pruned, while this one waited: its moment is over, take a new one.
    if (tries > 1 && isWriteConflict(err)) return takePoint(db, eventId, options, tries - 1);
    throw err;
  }
}

/**
 * What `course.clone { maps, objects }` brings along (docs/course-layout.md §6 "A copy of a course with its maps";
 * docs/course-layer.md §8.2). A course's printed maps are its own, so they are copied; page objects several maps
 * share and objects on the terrain are the event's, so the new course is added to the courses they name.
 */

import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { type MapWindow, courseMapLayoutSchema } from "@oxygen/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { nextObjectVersion, storedObjectOf } from "../course-objects.js";
import { storedPageObjectOf } from "../page-objects.js";
import { readRowLayoutOrWhy } from "./flatten.js";
import { mapWindowOf } from "./sheet-window.js";

type Tx = Prisma.TransactionClient;
type CourseRef = { id: string; name: string };
const json = (v: unknown) => v as Prisma.InputJsonValue;
const centreOf = (w: MapWindow) => ({ x: w.minX + w.width / 2, y: w.minY + w.height / 2 });

/** A map named after its course is named after the copy: "Blue" and "Blue part 2" of "Blue", not "Blueberry". */
const renamed = (map: string, from: string, to: string) => (map === from || map.startsWith(`${from} `) ? `${to}${map.slice(from.length)}` : map);

/**
 * Copies every map of `from`, one for each part and layout, as `courseMap.addLayout` copies one: a map with its own
 * layout, its objects under new ids, the same window centre, part, order and anchor. An older map that still reads
 * its template is copied as it prints and is not written itself. Old maps of one class are left out: they print for
 * that class. A map that cannot be read, or has no template, refuses the whole copy.
 *
 * `centred`: `from` is the root of the variant that is copied. A map without a centre of its own is centred on all
 * alternatives there, which the copy does not have, so it gets that centre as its own.
 */
export async function copyCourseMaps(tx: Tx, eventId: bigint, from: CourseRef, to: CourseRef, centred: boolean): Promise<{ seq: number; version: string }[]> {
  const rows = await tx.courseMap.findMany({
    where: { eventId, courseId: from.id, kind: "course", classId: null },
    include: { template: true },
    orderBy: [{ sortOrder: "asc" }, { seq: "asc" }],
  });
  const made: { seq: number; version: string }[] = [];
  for (const row of rows) {
    // The anchor rule (K4a), as `courseMap.addLayout`: a map without a template prints nowhere.
    const read = row.template ? readRowLayoutOrWhy(row) : "noLayout";
    if (read === "noLayout" || "unreadable" in read) {
      const why = read === "noLayout" ? "it has no map template" : `its layout cannot be read: ${read.unreadable}`;
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `The map "${row.name}" cannot be copied, ${why}. Copy the course without its maps, or delete that map first` });
    }
    const windowCenter = row.windowCenter ?? (centred ? centreOf((await mapWindowOf(tx, eventId, row.seq)).window) : null);
    const { seq, version } = await tx.courseMap.create({
      data: {
        eventId,
        name: renamed(row.name, from.name, to.name),
        kind: "course",
        courseId: to.id,
        sectionIndex: row.sectionIndex,
        templateId: row.templateId,
        windowCenter: windowCenter === null ? undefined : json(windowCenter),
        layout: json(courseMapLayoutSchema.parse({ ...read.layout, objects: read.layout.objects.map((o) => ({ ...o, id: randomUUID() })) })),
        sortOrder: row.sortOrder,
        version: nextObjectVersion(),
      },
      select: { seq: true, version: true },
    });
    made.push({ seq, version: version.toString() });
  }
  return made;
}

/**
 * The event's rows whose stored scope names `course`, locked and read under the lock, so that a scope another writer
 * is changing is not written over. Ordered, so that two copies at once cannot each hold what the other waits for.
 */
async function lockNaming(tx: Tx, table: "page_objects" | "course_objects", eventId: bigint, course: string): Promise<string[]> {
  const naming = JSON.stringify({ courses: [course] });
  const rows = table === "page_objects"
    ? await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "oxygen"."page_objects" WHERE "event_id" = ${eventId} AND "scope" @> ${naming}::jsonb ORDER BY "id" FOR UPDATE`
    : await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "oxygen"."course_objects" WHERE "event_id" = ${eventId} AND "scope" @> ${naming}::jsonb ORDER BY "id" FOR UPDATE`;
  return rows.map((r) => r.id);
}

/** Adds `to` to the shared page objects that name `from`, so its copied maps print them too. One on every course already does. */
export async function sharePageObjects(tx: Tx, eventId: bigint, from: string, to: string): Promise<number[]> {
  const out: number[] = [];
  for (const id of await lockNaming(tx, "page_objects", eventId, from)) {
    const o = storedPageObjectOf(await tx.pageObject.findUniqueOrThrow({ where: { id } }));
    if (!o || o.scope.courses === "all") continue;
    await tx.pageObject.update({ where: { id }, data: { scope: json({ ...o.scope, courses: [...o.scope.courses, to] }), version: nextObjectVersion() } });
    out.push(o.seq);
  }
  return out;
}

/** Adds `to` to the objects on the terrain that name `from`. One that is on it through a class is not followed: the copy has no class. */
export async function shareCourseObjects(tx: Tx, eventId: bigint, from: string, to: string): Promise<number[]> {
  const out: number[] = [];
  for (const id of await lockNaming(tx, "course_objects", eventId, from)) {
    const o = storedObjectOf(await tx.courseObject.findUniqueOrThrow({ where: { id } }));
    if (!o || "all" in o.scope) continue;
    await tx.courseObject.update({ where: { id }, data: { scope: json({ ...o.scope, courses: [...o.scope.courses, to] }), version: nextObjectVersion() } });
    out.push(o.seq);
  }
  return out;
}

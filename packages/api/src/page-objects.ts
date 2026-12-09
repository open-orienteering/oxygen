/**
 * Shared page objects (slice K, row K5a; docs/course-maps.md "Shared page objects"; research 11 §4): the
 * `page_objects` rows, their wire form and their scope.
 *
 * The row stores the layout object as the wire carries it and the scope with course UUIDs; the wire names the
 * row and the courses by public id (seq). Cloud-owned non-critical data like course objects
 * (`course-objects.ts`): not journaled, so the token is an HLC minted on every write.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { type PageObjectScope, type SharedPageObject, type StoredPageObject, courseMapObjectSchema, pageObjectScopeSchemaOf, paperKeySchema } from "@oxygen/shared";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";
import type { ScopeIds } from "./course-objects.js";

type Db = PrismaClient | Prisma.TransactionClient;
type Row = { id: string; seq: number; object: unknown; scope: unknown; paper: string; z: number; version: bigint };

const storedScopeSchema = pageObjectScopeSchemaOf(z.string().uuid());

/** The row, validated on read: one whose object, scope or paper does not parse (written by a newer image) is skipped. */
export function storedPageObjectOf(row: Row): StoredPageObject | null {
  const object = courseMapObjectSchema.safeParse(row.object);
  const scope = storedScopeSchema.safeParse(row.scope);
  if (!object.success || !scope.success || !paperKeySchema.safeParse(row.paper).success) return null;
  return { id: row.id, seq: row.seq, object: object.data, scope: scope.data as PageObjectScope<string>, paper: row.paper, z: row.z, version: row.version };
}

/** The event's shared page objects in draw order (`z`, then `id`). The one read path: print, the print job and the editor's read. */
export async function loadPageObjects(db: Db, eventId: bigint): Promise<StoredPageObject[]> {
  const rows = await db.pageObject.findMany({ where: { eventId }, orderBy: [{ z: "asc" }, { id: "asc" }] });
  return rows.flatMap((r) => storedPageObjectOf(r) ?? []);
}

/** Stored → wire scope; a course removed since is dropped. */
export function wirePageScope(scope: PageObjectScope<string>, ids: Pick<ScopeIds, "courseSeq">): PageObjectScope<number> {
  const { courses, ...flags } = scope;
  return { courses: courses === "all" ? "all" : courses.flatMap((id) => (ids.courseSeq.has(id) ? [ids.courseSeq.get(id)!] : [])), ...flags };
}

/** Wire → stored scope; an unknown course is `BAD_REQUEST` naming it. */
export function storedPageScope(scope: PageObjectScope<number>, ids: Pick<ScopeIds, "courseUuid">): PageObjectScope<string> {
  const { courses, ...flags } = scope;
  if (courses === "all") return { courses: "all", ...flags };
  const unknown = courses.filter((seq) => !ids.courseUuid.has(seq));
  if (unknown.length > 0) throw new TRPCError({ code: "BAD_REQUEST", message: `Unknown in scope: ${unknown.map((seq) => `course ${seq}`).join(", ")}` });
  return { courses: courses.map((seq) => ids.courseUuid.get(seq)!), ...flags };
}

/** The wire form: the row by its seq, the scope's courses by theirs, the token as a string. */
export function pageObjectToWire(o: StoredPageObject, ids: Pick<ScopeIds, "courseSeq">): SharedPageObject {
  return { id: o.seq, object: o.object, scope: wirePageScope(o.scope, ids), paper: o.paper, z: o.z, version: o.version.toString() };
}

/**
 * `pageObject.*` (slice K, row K5a; docs/course-maps.md "Shared page objects", API; docs/course-layout.md §3;
 * research 11 §4): the page objects several maps draw. Reads need `courses.view` (the kiosk draws no pages);
 * writes need `courses.edit` and are not lease-guarded: cloud-owned non-critical data, like course objects
 * and the sheets. Per-row last-write-wins with a token: `update` / `remove` with a stale `baseVersion` are a
 * `CONFLICT` carrying the row now (`differing` is always null: nothing is journaled).
 *
 * Until the prefix is forwarded and the table travels to a box (K5b), every write is refused on a venue box:
 * it would run locally and be lost at check-in.
 */

import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  type CourseMapObject,
  type SharedPageObject,
  type StoredPageObject,
  courseMapLayoutSchema,
  courseMapObjectSchema,
  isFlatRow,
  layoutSourceOfRow,
  pageObjectInScope,
  pageObjectScopeSchemaOf,
  paperKeyOf,
} from "@oxygen/shared";
import { Prisma } from "../generated/prisma/client.js";
import { loadScopeIds, nextObjectVersion, type ScopeIds } from "../course-objects.js";
import { loadPageObjects, pageObjectToWire, storedPageObjectOf, storedPageScope } from "../page-objects.js";
import { nodeRole } from "../sync/nodeIdentity.js";
import { coursesEditProcedure, coursesViewProcedure, router } from "../trpc.js";
import { baseVersionSchema, lockPageObjectVersion, versionConflict } from "../version-conflict.js";
import { parseMap } from "./courseMap.js";

const seqSchema = z.number().int().positive();
const scopeWireSchema = pageObjectScopeSchemaOf(seqSchema);
const zSchema = z.number().int().min(-1_000_000).max(1_000_000);
const objectsSchema = z.array(courseMapObjectSchema);
const json = (v: unknown) => v as Prisma.InputJsonValue;

type Db = Parameters<typeof loadPageObjects>[0];

/** K5a: no write on a venue box until K5b forwards the prefix to the cloud. */
function assertNotVenue(): void {
  if (nodeRole() === "venue") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Shared page objects cannot be changed on a venue box" });
  }
}

async function findObject(db: Db, eventId: bigint, seq: number): Promise<StoredPageObject> {
  const row = await db.pageObject.findFirst({ where: { eventId, seq } });
  const o = row && storedPageObjectOf(row);
  if (!o) throw new TRPCError({ code: "NOT_FOUND", message: `Page object ${seq} not found` });
  return o;
}

/** Lock the row; a stale `baseVersion` is a version `CONFLICT` with the row now. */
async function assertObjectVersion(db: Db, eventId: bigint, o: StoredPageObject, ids: ScopeIds, baseVersion: string | undefined): Promise<void> {
  if (baseVersion === undefined) return;
  const version = await lockPageObjectVersion(db, o.id);
  if (version === null || version === BigInt(baseVersion)) return;
  const now = await findObject(db, eventId, o.seq);
  throw versionConflict({ kind: "pageObject", id: o.seq, version: version.toString(), current: pageObjectToWire(now, ids), differing: null });
}

/** A map as the rule reads it: its kind, ids and the parts the read rule takes its paper from. */
async function findMap(db: Db, eventId: bigint, seq: number) {
  const row = await db.courseMap.findUnique({ where: { eventId_seq: { eventId, seq } }, include: { template: true } });
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Course map not found" });
  return row;
}

/**
 * The paper key of a map that can draw shared page objects. A class's map and a setter map of one course never
 * do (docs/course-layout.md §3), and a legacy row without a template has no paper: `PRECONDITION_FAILED`.
 */
function paperOfSharingMap(row: Awaited<ReturnType<typeof findMap>>): string {
  // Any map kind is named by a scope with everything in it; the row's own ids then decide.
  if (!pageObjectInScope({ courses: "all", allControls: true, setter: true }, row)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A class's map and a setter map of one course do not draw shared page objects" });
  }
  if (row.layout === null && !row.template) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
  return paperKeyOf(layoutSourceOfRow(row).template);
}

/**
 * The map for a write that moves an object: locked for the rest of the transaction and read under the lock. A
 * stale `mapBaseVersion` is the sheet's version `CONFLICT` (`kind: "sheet"`, the row now), as `saveLayout`'s.
 */
async function lockMap(db: Db, eventId: bigint, seq: number, mapBaseVersion: string | undefined) {
  const { id } = await findMap(db, eventId, seq);
  const rows = await db.$queryRaw<{ version: bigint }[]>`
    SELECT "version" FROM "oxygen"."course_maps" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const row = await db.courseMap.findUnique({ where: { id }, include: { template: true } });
  if (!row || !rows[0]) throw new TRPCError({ code: "NOT_FOUND", message: "Course map not found" });
  if (mapBaseVersion !== undefined && rows[0].version !== BigInt(mapBaseVersion)) {
    const { template: _template, ...current } = row;
    throw versionConflict({ kind: "sheet", id: seq, version: rows[0].version.toString(), current: parseMap(current), differing: null });
  }
  return row;
}

type MapRow = Awaited<ReturnType<typeof lockMap>>;

/** The objects that are the map's own: `layout.objects` of a map with its own layout, the `objects` column of a legacy row. */
function ownObjectsOf(row: MapRow): CourseMapObject[] {
  return isFlatRow(row) ? courseMapLayoutSchema.parse(row.layout).objects : objectsSchema.parse(row.objects);
}

/** Write the map's own objects where its form keeps them, with a new token; the row stays in its form. */
async function writeOwnObjects(db: Db, row: MapRow, objects: CourseMapObject[]): Promise<string> {
  const version = nextObjectVersion();
  await db.courseMap.update({
    where: { id: row.id },
    data: isFlatRow(row) ? { layout: json({ ...(row.layout as object), objects }), version } : { objects: json(objects), version },
  });
  return version.toString();
}

/** One more than the highest `z` among the event's shared objects: on top of them. */
async function topZ(db: Db, eventId: bigint): Promise<number> {
  const { _max } = await db.pageObject.aggregate({ where: { eventId }, _max: { z: true } });
  return (_max.z ?? 0) + 1;
}

export const pageObjectRouter = router({
  /** The event's shared page objects in draw order (`z`, then the row id). */
  list: coursesViewProcedure.query(async ({ ctx }): Promise<SharedPageObject[]> => {
    const [objects, ids] = await Promise.all([loadPageObjects(ctx.db, ctx.event.id), loadScopeIds(ctx.db, ctx.event.id)]);
    return objects.map((o) => pageObjectToWire(o, ids));
  }),

  /**
   * A new shared object on the paper of `map` (a client never writes a paper key), drawn on the maps `scope`
   * names. Without `z` it goes on top of the event's shared objects.
   */
  create: coursesEditProcedure
    .input(z.object({ map: seqSchema, object: courseMapObjectSchema, scope: scopeWireSchema, z: zSchema.optional() }))
    .mutation(async ({ ctx, input }): Promise<SharedPageObject> => {
      assertNotVenue();
      const ids = await loadScopeIds(ctx.db, ctx.event.id);
      const scope = storedPageScope(input.scope, ids);
      return ctx.db.$transaction(async (tx) => {
        const paper = paperOfSharingMap(await findMap(tx, ctx.event.id, input.map));
        const row = await tx.pageObject.create({
          data: { eventId: ctx.event.id, object: json(input.object), scope: json(scope), paper, z: input.z ?? (await topZ(tx, ctx.event.id)), version: nextObjectVersion() },
        });
        return pageObjectToWire(storedPageObjectOf(row)!, ids);
      });
    }),

  /** Replace the object, the scope or `z`; the paper is fixed. */
  update: coursesEditProcedure
    .input(z.object({ id: seqSchema, baseVersion: baseVersionSchema.optional(), object: courseMapObjectSchema.optional(), scope: scopeWireSchema.optional(), z: zSchema.optional() }))
    .mutation(async ({ ctx, input }): Promise<SharedPageObject> => {
      assertNotVenue();
      const ids = await loadScopeIds(ctx.db, ctx.event.id);
      const scope = input.scope ? storedPageScope(input.scope, ids) : undefined;
      return ctx.db.$transaction(async (tx) => {
        const o = await findObject(tx, ctx.event.id, input.id);
        await assertObjectVersion(tx, ctx.event.id, o, ids, input.baseVersion);
        const row = await tx.pageObject.update({
          where: { id: o.id },
          data: {
            ...(input.object ? { object: json(input.object) } : {}),
            ...(scope ? { scope: json(scope) } : {}),
            ...(input.z !== undefined ? { z: input.z } : {}),
            version: nextObjectVersion(),
          },
        });
        return pageObjectToWire(storedPageObjectOf(row)!, ids);
      });
    }),

  remove: coursesEditProcedure
    .input(z.object({ id: seqSchema, baseVersion: baseVersionSchema.optional() }))
    .mutation(async ({ ctx, input }): Promise<{ id: number }> => {
      assertNotVenue();
      const ids = await loadScopeIds(ctx.db, ctx.event.id);
      await ctx.db.$transaction(async (tx) => {
        const o = await findObject(tx, ctx.event.id, input.id);
        await assertObjectVersion(tx, ctx.event.id, o, ids, input.baseVersion);
        await tx.pageObject.delete({ where: { id: o.id } });
      });
      return { id: input.id };
    }),

  /**
   * Share one of a map's own objects (docs/course-layout.md §3 "Share and unshare"): it leaves the map's own
   * objects and becomes a row on the map's paper, on top of the event's shared objects, in one transaction that
   * gives both rows a new token. The body keeps its id. A legacy row's template objects are the template's,
   * not the map's: refused.
   */
  share: coursesEditProcedure
    .input(z.object({ map: seqSchema, objectId: z.string().min(1), scope: scopeWireSchema, mapBaseVersion: baseVersionSchema.optional() }))
    .mutation(async ({ ctx, input }): Promise<{ object: SharedPageObject; map: { id: number; version: string } }> => {
      assertNotVenue();
      const ids = await loadScopeIds(ctx.db, ctx.event.id);
      const scope = storedPageScope(input.scope, ids);
      return ctx.db.$transaction(async (tx) => {
        const map = await lockMap(tx, ctx.event.id, input.map, input.mapBaseVersion);
        const paper = paperOfSharingMap(map);
        const own = ownObjectsOf(map);
        const object = own.find((o) => o.id === input.objectId);
        if (!object) {
          const templates = !isFlatRow(map) && map.template && objectsSchema.safeParse(map.template.objects).data?.some((o) => o.id === input.objectId);
          if (templates) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "An object of the map's template cannot be shared" });
          throw new TRPCError({ code: "NOT_FOUND", message: `Object ${input.objectId} not found on the map` });
        }
        const version = await writeOwnObjects(tx, map, own.filter((o) => o !== object));
        const row = await tx.pageObject.create({
          data: { eventId: ctx.event.id, object: json(object), scope: json(scope), paper, z: await topZ(tx, ctx.event.id), version: nextObjectVersion() },
        });
        return { object: pageObjectToWire(storedPageObjectOf(row)!, ids), map: { id: input.map, version } };
      });
    }),

  /**
   * Take a shared object back onto one map that draws it: the row is deleted and its body becomes the first of
   * the map's own objects (shared objects are drawn below a map's own, so it keeps its place), in one
   * transaction. The other maps no longer draw it. An id the map's own objects (or a legacy row's template
   * objects) already use is replaced with a new one, returned as `objectId`.
   */
  unshare: coursesEditProcedure
    .input(z.object({ id: seqSchema, baseVersion: baseVersionSchema.optional(), map: seqSchema, mapBaseVersion: baseVersionSchema.optional() }))
    .mutation(async ({ ctx, input }): Promise<{ id: number; objectId: string; map: { id: number; version: string } }> => {
      assertNotVenue();
      const ids = await loadScopeIds(ctx.db, ctx.event.id);
      return ctx.db.$transaction(async (tx) => {
        // Lock order: the sheet row, then the page object row (as `share` writes them).
        const map = await lockMap(tx, ctx.event.id, input.map, input.mapBaseVersion);
        const o = await findObject(tx, ctx.event.id, input.id);
        await assertObjectVersion(tx, ctx.event.id, o, ids, input.baseVersion);
        if (!pageObjectInScope(o.scope, map) || paperOfSharingMap(map) !== o.paper) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The map does not draw this shared page object" });
        }
        const own = ownObjectsOf(map);
        const taken = new Set([...own, ...(isFlatRow(map) ? [] : (objectsSchema.safeParse(map.template?.objects).data ?? []))].map((x) => x.id));
        const object = taken.has(o.object.id) ? { ...o.object, id: randomUUID() } : o.object;
        const version = await writeOwnObjects(tx, map, [object, ...own]);
        await tx.pageObject.delete({ where: { id: o.id } });
        return { id: input.id, objectId: object.id, map: { id: input.map, version } };
      });
    }),
});

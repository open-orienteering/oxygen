/**
 * `pageObject.*` (slice K, row K5a; docs/course-maps.md "Shared page objects", API; docs/course-layout.md §3;
 * research 11 §4): the page objects several maps draw. Reads need `courses.view` (the kiosk draws no pages);
 * writes need `courses.edit` and are not lease-guarded: cloud-owned non-critical data, like course objects
 * and the sheets. Per-row last-write-wins with a token: `update` / `remove` with a stale `baseVersion` are a
 * `CONFLICT` carrying the row now (`differing` is always null: nothing is journaled).
 *
 * On a venue box these writes do not run: `pageObject.` is cloud-owned (shared/cloud-ownership.ts), so the
 * forwarder sends them to the cloud and the box mirrors both tables before the reply (row K5b,
 * docs/map-storage.md §7.2 "Writes during a lease"). With the cloud unreachable they are the typed 412.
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
  leftOnAnotherPaper,
  pageObjectInScope,
  pageObjectScopeSchemaOf,
  paperKeyOf,
  paperKeySchema,
} from "@oxygen/shared";
import { Prisma } from "../generated/prisma/client.js";
import { nextObjectVersion } from "../course-objects.js";
import { type PageScopeIds, loadPageObjects, loadPageScopeIds, pageObjectToWire, storedPageObjectOf, storedPageScope } from "../page-objects.js";
import { coursesEditProcedure, coursesViewProcedure, router } from "../trpc.js";
import { baseVersionSchema, lockPageObjectVersion, versionConflict } from "../version-conflict.js";
import { parseMap } from "./courseMap.js";

const seqSchema = z.number().int().positive();
const scopeWireSchema = pageObjectScopeSchemaOf(seqSchema);
export const Z_MAX = 1_000_000;
const zSchema = z.number().int().min(-Z_MAX).max(Z_MAX).describe("Its place in the drawing order: higher is on top. A new object without it goes on top");
const mapSchema = seqSchema.describe("The printed map's number (seq)");
const idSchema = seqSchema.describe("The shared object's number");
const objectVersionSchema = baseVersionSchema.describe("The shared object's version as you read it");
const mapVersionSchema = baseVersionSchema.describe("The map's version as you read it");
const scopeText = "Which maps show it, among those on the same paper";
const movedText = "The objects to move, all or none";
const objectsSchema = z.array(courseMapObjectSchema);
/** The most objects one move names: the bound of a club template's objects. */
export const MOVE_MAX = 500;
/** The longest paper key `moveBack` takes: the longest a layout can give (`custom` with two sizes in whole mm, the longer orientation) with room to spare. */
const PAPER_KEY_MAX = 40;
const distinct = (rows: readonly { id: number }[]) => new Set(rows.map((r) => r.id)).size === rows.length;
const json = (v: unknown) => v as Prisma.InputJsonValue;

type Db = Parameters<typeof loadPageObjects>[0];

const notFound = (seq: number) => new TRPCError({ code: "NOT_FOUND", message: `Page object ${seq} not found` });

/**
 * The row for a write: locked for the rest of the transaction (two writers on one row serialise) and read under
 * the lock, so a write never acts on a body another writer has since replaced. A row deleted meanwhile is
 * `NOT_FOUND`; a stale `baseVersion` is a version `CONFLICT` with the row now. The row may be one that does not
 * parse (written by a newer image): `remove` deletes it all the same.
 */
async function lockRow(db: Db, eventId: bigint, seq: number, ids: PageScopeIds, baseVersion: string | undefined) {
  const found = await db.pageObject.findFirst({ where: { eventId, seq }, select: { id: true } });
  if (!found || (await lockPageObjectVersion(db, found.id)) === null) throw notFound(seq);
  const row = await db.pageObject.findUnique({ where: { id: found.id } });
  if (!row) throw notFound(seq);
  if (baseVersion !== undefined && row.version !== BigInt(baseVersion)) {
    const now = storedPageObjectOf(row);
    throw versionConflict({ kind: "pageObject", id: seq, version: row.version.toString(), current: now && pageObjectToWire(now, ids), differing: null });
  }
  return row;
}

/** `lockRow` for a write that reads the object: a row that does not parse is `NOT_FOUND`, as the reads skip it. */
async function lockObject(db: Db, eventId: bigint, seq: number, ids: PageScopeIds, baseVersion: string | undefined): Promise<StoredPageObject> {
  const o = storedPageObjectOf(await lockRow(db, eventId, seq, ids, baseVersion));
  if (!o) throw notFound(seq);
  return o;
}

/** A map as the rule reads it: its kind, ids and the parts the read rule takes its paper from. */
export async function findMap(db: Db, eventId: bigint, seq: number) {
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
  try {
    return paperKeyOf(layoutSourceOfRow(row).template);
  } catch (cause) {
    // Stored values that do not read (written by a newer image, or by hand): the map has no paper to name.
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `The layout of "${row.name}" cannot be read, so it has no paper`, cause });
  }
}

/**
 * The map for a write that moves an object: locked for the rest of the transaction and read under the lock. A
 * stale `mapBaseVersion` is the sheet's version `CONFLICT` (`kind: "sheet"`, the row now), as `saveLayout`'s.
 */
export async function lockMap(db: Db, eventId: bigint, seq: number, mapBaseVersion: string | undefined) {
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

/** The paper a map prints on by the read rule, or null for a row that has none to read (no template, values that do not parse). */
function paperOrNull(row: Awaited<ReturnType<typeof findMap>>): string | null {
  try {
    return paperKeyOf(layoutSourceOfRow(row).template);
  } catch {
    return null;
  }
}

/** A move of many rows is more statements than Prisma's 5 s default is sure to hold (one update a row, the event's maps read). */
const MOVE_TX = { timeout: 60_000, maxWait: 10_000 };

/** P2028 (the transaction ran past its time, or waited too long to start) as `TIMEOUT`, as `layout.loadTemplate` answers it. Nothing is kept. */
function moveTimedOut(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2028") {
    throw new TRPCError({ code: "TIMEOUT", message: "Moving the objects timed out and was undone; nothing was changed. Try again in a minute.", cause: error });
  }
  throw error;
}

/**
 * The named rows in ascending seq, locked in that order by one statement and read under their locks (the lock
 * order of every multi-row page object write: this, the flatten's, `layout.loadTemplate`'s). Checked in the same
 * order as `lockObject` checks one: a row that is gone or does not parse is `NOT_FOUND`, a stale `baseVersion`
 * the version `CONFLICT` with the row now.
 */
async function lockObjects(db: Db, eventId: bigint, named: ReadonlyArray<{ id: number; baseVersion?: string }>, ids: PageScopeIds): Promise<StoredPageObject[]> {
  const seqs = named.map((n) => n.id);
  const locked = await db.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "oxygen"."page_objects" WHERE "event_id" = ${eventId} AND "seq" = ANY(${seqs}::int[]) ORDER BY "seq" FOR UPDATE`;
  const bySeq = new Map((await db.pageObject.findMany({ where: { id: { in: locked.map((r) => r.id) } } })).map((r) => [r.seq, r]));
  const rows: StoredPageObject[] = [];
  for (const n of [...named].sort((a, b) => a.id - b.id)) {
    const row = bySeq.get(n.id);
    if (!row) throw notFound(n.id);
    const o = storedPageObjectOf(row);
    if (n.baseVersion !== undefined && row.version !== BigInt(n.baseVersion)) {
      throw versionConflict({ kind: "pageObject", id: n.id, version: row.version.toString(), current: o && pageObjectToWire(o, ids), differing: null });
    }
    if (!o) throw notFound(n.id);
    rows.push(o);
  }
  return rows;
}

/** Sets each row's paper, each with a token of its own; answers them in draw order with the paper they came from. */
async function setPaper(db: Db, rows: readonly StoredPageObject[], paperOf: (o: StoredPageObject) => string, ids: PageScopeIds) {
  const moved: { object: SharedPageObject; from: string }[] = [];
  for (const o of [...rows].sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const row = await db.pageObject.update({ where: { id: o.id }, data: { paper: paperOf(o), version: nextObjectVersion() } });
    moved.push({ object: pageObjectToWire(storedPageObjectOf(row)!, ids), from: o.paper });
  }
  return { moved };
}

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

/** One more than the highest `z` among the event's shared objects: on top of them (at the bound, beside the top one). */
export async function topZ(db: Db, eventId: bigint): Promise<number> {
  const { _max } = await db.pageObject.aggregate({ where: { eventId }, _max: { z: true } });
  return Math.min((_max.z ?? 0) + 1, Z_MAX);
}

export const pageObjectRouter = router({
  /** The event's shared page objects in draw order (`z`, then the row id). */
  list: coursesViewProcedure
    .meta({
      mcp: {
        summary: "Lists the page objects that several printed maps share, such as logos and texts",
        description: "In draw order. `scope` says which maps they are on.",
        risk: "read",
      },
    })
    .query(async ({ ctx }): Promise<SharedPageObject[]> => {
    const [objects, ids] = await Promise.all([loadPageObjects(ctx.db, ctx.event.id), loadPageScopeIds(ctx.db, ctx.event.id)]);
    return objects.map((o) => pageObjectToWire(o, ids));
  }),

  /**
   * A new shared object on the paper of `map` (a client never writes a paper key), drawn on the maps `scope`
   * names. Without `z` it goes on top of the event's shared objects.
   */
  create: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Puts an object on the page of several printed maps, such as a logo or a text",
        description:
          "It is one object on all of them, at the same place on the page, and only on maps with the same paper. An object of one map only goes in courseMap.saveLayout.",
        risk: "write",
      },
    })
    .input(z.object({
      map: mapSchema.describe("The number of a printed map (seq) on the paper it is for"),
      object: courseMapObjectSchema.describe("The object"),
      scope: scopeWireSchema.describe(scopeText),
      z: zSchema.optional(),
    }))
    .mutation(async ({ ctx, input }): Promise<SharedPageObject> => {
      const ids = await loadPageScopeIds(ctx.db, ctx.event.id);
      const scope = storedPageScope(input.scope, ids);
      return ctx.db.$transaction(async (tx) => {
        const paper = paperOfSharingMap(await findMap(tx, ctx.event.id, input.map));
        const row = await tx.pageObject.create({
          data: { eventId: ctx.event.id, object: json(input.object), scope: json(scope), paper, z: input.z ?? (await topZ(tx, ctx.event.id)), version: nextObjectVersion() },
        });
        return pageObjectToWire(storedPageObjectOf(row)!, ids);
      });
    }),

  /** Replace the object, the scope or `z`; the paper is not changed here (`moveToPaper` moves an object no map draws, K7c). */
  update: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Changes a shared page object, which maps show it, or its place in the order",
        description:
          "`object` replaces the whole object; what you leave out stays.",
        risk: "write",
      },
    })
    .input(z.object({
      id: idSchema,
      baseVersion: objectVersionSchema.optional(),
      object: courseMapObjectSchema.describe("The whole object").optional(),
      scope: scopeWireSchema.describe(scopeText).optional(),
      z: zSchema.optional(),
    }))
    .mutation(async ({ ctx, input }): Promise<SharedPageObject> => {
      const ids = await loadPageScopeIds(ctx.db, ctx.event.id);
      const scope = input.scope ? storedPageScope(input.scope, ids) : undefined;
      return ctx.db.$transaction(async (tx) => {
        const o = await lockObject(tx, ctx.event.id, input.id, ids, input.baseVersion);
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
    .meta({
      mcp: {
        summary: "Deletes a shared page object from every map that shows it",
        description:
          "It cannot be brought back. To take it off some maps only, change its scope.",
        risk: "write",
      },
    })
    .input(z.object({ id: idSchema, baseVersion: objectVersionSchema.optional() }))
    .mutation(async ({ ctx, input }): Promise<{ id: number }> => {
      const ids = await loadPageScopeIds(ctx.db, ctx.event.id);
      await ctx.db.$transaction(async (tx) => {
        const row = await lockRow(tx, ctx.event.id, input.id, ids, input.baseVersion);
        await tx.pageObject.delete({ where: { id: row.id } });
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
    .meta({ mcp: { summary: "Makes an object of one printed map a shared one, shown on several", risk: "write" } })
    .input(z.object({
      map: mapSchema,
      objectId: z.string().min(1).describe("The object's id in the map's layout"),
      scope: scopeWireSchema.describe(scopeText),
      mapBaseVersion: mapVersionSchema.optional(),
    }))
    .mutation(async ({ ctx, input }): Promise<{ object: SharedPageObject; map: { id: number; version: string } }> => {
      const ids = await loadPageScopeIds(ctx.db, ctx.event.id);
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
    .meta({ mcp: { summary: "Makes a shared page object one printed map's own; the others lose it", risk: "write" } })
    .input(z.object({ id: idSchema, baseVersion: objectVersionSchema.optional(), map: mapSchema, mapBaseVersion: mapVersionSchema.optional() }))
    .mutation(async ({ ctx, input }): Promise<{ id: number; objectId: string; map: { id: number; version: string } }> => {
      const ids = await loadPageScopeIds(ctx.db, ctx.event.id);
      return ctx.db.$transaction(async (tx) => {
        // Lock order: the sheet row, then the page object row (as `share` writes them). Both are read under their locks.
        const map = await lockMap(tx, ctx.event.id, input.map, input.mapBaseVersion);
        const o = await lockObject(tx, ctx.event.id, input.id, ids, input.baseVersion);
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

  /**
   * Q12's move (K7c; docs/course-layout.md §3 "Left on another paper"; research 11 §7 Q12): shared objects that
   * name `map`, lie on another paper and are drawn by no map of the event are put on the map's paper, so the
   * map (and every other map on that paper in their scope) draws them again. Only `paper` and the token of
   * each row change: body, scope, `z` and ids are kept, so an object is where it was on the page. The map row
   * is read under its lock for its paper and is not written. All or nothing: one named object that is not left
   * behind for this map (a map still draws it, its scope does not name the map, it is on the map's paper
   * already) refuses the call, as a stale token does.
   */
  moveToPaper: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Moves shared page objects to a map's paper when no map shows them any more",
        description:
          "For after a change of paper, which leaves the objects of the old one behind.",
        risk: "write",
      },
    })
    .input(z.object({
      map: mapSchema,
      objects: z.array(z.object({ id: idSchema, baseVersion: objectVersionSchema.optional() })).min(1).max(MOVE_MAX).describe(movedText),
    }))
    .mutation(async ({ ctx, input }): Promise<{ moved: { object: SharedPageObject; from: string }[] }> => {
      if (!distinct(input.objects)) throw new TRPCError({ code: "BAD_REQUEST", message: "A page object is named twice" });
      const ids = await loadPageScopeIds(ctx.db, ctx.event.id);
      return ctx.db.$transaction(async (tx) => {
        // Lock order: the sheet row, then the page object rows by seq.
        const map = await lockMap(tx, ctx.event.id, input.map, undefined);
        const paper = paperOfSharingMap(map);
        const rows = await lockObjects(tx, ctx.event.id, input.objects, ids);
        const maps = (await tx.courseMap.findMany({ where: { eventId: ctx.event.id }, include: { template: true }, orderBy: { seq: "asc" } })).map((m) => ({
          name: m.name, kind: m.kind, courseId: m.courseId, classId: m.classId, paper: m.id === map.id ? paper : paperOrNull(m),
        }));
        const self = { kind: map.kind, courseId: map.courseId, classId: map.classId, paper };
        const left = new Set(leftOnAnotherPaper(rows, self, maps));
        for (const o of rows) {
          if (left.has(o)) continue;
          const holder = maps.find((m) => m.paper === o.paper && pageObjectInScope(o.scope, m));
          const why = o.paper === paper ? `is on the paper of "${map.name}" already`
            : !pageObjectInScope(o.scope, map) ? `is not drawn with "${map.name}"`
            : `is still drawn on "${holder?.name ?? "another map"}"`;
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Page object ${o.seq} ${why}, so it is not moved` });
        }
        return setPaper(tx, rows, () => paper, ids);
      }, MOVE_TX).catch(moveTimedOut);
    }),

  /**
   * The undo of `moveToPaper`: each row back on the paper it came from (the key `moveToPaper` answered as
   * `from`), in one transaction, on the rows' tokens. The one write that takes a paper key from a client: no
   * map need be left on the old paper to name it by. Only `paper` and the token change. Nothing else is checked:
   * the rule of `moveToPaper` does not apply on the way back (the old paper is where the objects were, drawn or
   * not), so a caller can put an object on any paper key, as it can delete it.
   */
  moveBack: coursesEditProcedure
    .meta({ mcp: { summary: "Puts shared page objects back on the paper that pageObject.moveToPaper took them from", risk: "write" } })
    .input(z.object({
      objects: z
        .array(z.object({ id: idSchema, baseVersion: objectVersionSchema.optional(), paper: paperKeySchema.max(PAPER_KEY_MAX).describe("The paper, as `from` in the answer of that move: A4-portrait") }))
        .min(1)
        .max(MOVE_MAX)
        .describe(movedText),
    }))
    .mutation(async ({ ctx, input }): Promise<{ moved: { object: SharedPageObject; from: string }[] }> => {
      if (!distinct(input.objects)) throw new TRPCError({ code: "BAD_REQUEST", message: "A page object is named twice" });
      const ids = await loadPageScopeIds(ctx.db, ctx.event.id);
      const paperOf = new Map(input.objects.map((o) => [o.id, o.paper]));
      return ctx.db.$transaction(async (tx) => setPaper(tx, await lockObjects(tx, ctx.event.id, input.objects, ids), (o) => paperOf.get(o.seq)!, ids), MOVE_TX).catch(moveTimedOut);
    }),
});

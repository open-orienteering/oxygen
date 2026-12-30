/**
 * `courseObject.*` (docs/course-layer.md §8.4; research 08 §4.5, §6):
 * scoped purple / white objects of the event. Reads are kiosk-readable
 * (the venue map draws them); writes need `courses.edit` and are not
 * lease-guarded — objects are cloud-owned non-critical data (08 §4.8), like
 * the sheets, and reach a venue at checkout. Per-object last-write-wins
 * with the §7 token: `update` / `delete` with a stale `baseVersion` are a
 * `CONFLICT` carrying the object now (`differing` is always null — there is
 * no journal entry to read the client's base from).
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { course } from "@oxygen/shared";
import { Prisma } from "../generated/prisma/client.js";
import { mapWindowOf } from "../course-maps/sheet-window.js";
import { inOneSnapshot } from "../page-objects.js";
import { coursesEditProcedure, kioskOrCoursesViewProcedure, router } from "../trpc.js";
import { baseVersionSchema, lockCourseObjectVersion, versionConflict } from "../version-conflict.js";
import {
  assertWritableKind,
  loadCourseObjects,
  loadWireContext,
  nextObjectVersion,
  storedObjectOf,
  storedAttach,
  storedScope,
  toWire,
  writeCourseObject,
  type StoredCourseObject,
  type WireContext,
} from "../course-objects.js";

const scopeWireSchema = course.courseObjectScopeSchemaOf(z.number().int());
const zSchema = z.number().int().min(-1_000_000).max(1_000_000).describe("Its place in the drawing order: higher is on top. A new object without it gets 0");
const attachWireSchema = course.courseObjectAttachSchemaOf(z.number().int());
const scopeText = "Which maps it is on. Look before you give it to all: a white area hides what is below it on every one";
const attachText = "The control it follows when that is moved, and is only shown with";
const objectVersionText = "The object's version as you read it";
const json = (v: unknown) => v as Prisma.InputJsonValue;

type Db = Parameters<typeof loadCourseObjects>[0];

async function findObject(db: Db, eventId: bigint, seq: number): Promise<StoredCourseObject> {
  const row = await db.courseObject.findFirst({ where: { eventId, seq } });
  const o = row && storedObjectOf(row);
  if (!o) throw new TRPCError({ code: "NOT_FOUND", message: `Course object ${seq} not found` });
  return o;
}

/** Lock the row; a stale `baseVersion` is a version `CONFLICT` with the object now. */
async function assertObjectVersion(db: Db, eventId: bigint, o: StoredCourseObject, w: WireContext, baseVersion: string | undefined): Promise<void> {
  if (baseVersion === undefined) return;
  const version = await lockCourseObjectVersion(db, o.id);
  if (version === null || version === BigInt(baseVersion)) return;
  const now = await findObject(db, eventId, o.seq);
  throw versionConflict({ kind: "object", id: o.seq, version: version.toString(), current: toWire(now, w), differing: null });
}

export const courseObjectRouter = router({
  /** The event's objects in draw order (`z`, then `seq`). */
  list: kioskOrCoursesViewProcedure
    .meta({
      mcp: {
        summary: "Lists the objects on the event's maps: lines, areas, symbols, texts, images and filters",
        description: "In draw order. `scope` says which courses or maps an object is on; `version` is its token for a later edit. One with `attach` is drawn moved by as much as its control has moved since `attach.at`; its geometry is where it was then.",
        risk: "read",
      },
    })
    .query(async ({ ctx }): Promise<course.CourseObject[]> => {
    const [objects, w] = await Promise.all([loadCourseObjects(ctx.db, ctx.event.id), loadWireContext(ctx.db, ctx.event.id)]);
    return objects.map((o) => toWire(o, w));
  }),

  create: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Puts an object on the map: a line, area, text, image, white-out or filter",
        description:
          "It lies on the terrain and moves with it, on every map in its scope. Something that belongs to the page, such as a title or a logo in a corner, goes in courseMap.saveLayout or pageObject.",
        risk: "write",
        example: {
          kind: "oob_area",
          geometry: [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 20, y: 25 }],
          props: { border: "solid" },
          scope: { all: true },
        },
      },
    })
    .input(course.courseObjectBodySchema.and(z.object({
      scope: scopeWireSchema.describe(scopeText),
      z: zSchema.optional(),
      attach: attachWireSchema.nullable().describe(attachText).optional(),
    })))
    .mutation(async ({ ctx, input }): Promise<course.CourseObject> => {
      const { scope, z: zIndex, attach, ...body } = input;
      const w = await loadWireContext(ctx.db, ctx.event.id);
      const kind = (body as course.CourseObjectBody).kind;
      const o = await writeCourseObject(ctx.db, ctx.event.id, {
        body: body as course.CourseObjectBody, scope: storedScope(scope, w.ids), z: zIndex,
        ...(attach ? { attach: storedAttach(kind, attach, w) } : {}),
      });
      return toWire(o, w);
    }),

  /** Replace geometry, props, scope or `z`; the kind is fixed. */
  update: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Changes an object on the map: its shape, look, maps or place in the order",
        description:
          "What you leave out stays. Its kind cannot change. When you change the geometry of an attached object, send `attach` too, with the control's position now: the geometry then means what it says.",
        risk: "write",
        looseInput: "geometry and props have the form that courseObject.create gives them for the object's kind, each of them whole.",
      },
    })
    .input(
      z.object({
        id: z.number().int().describe("The object's id"),
        baseVersion: baseVersionSchema.describe(objectVersionText).optional(),
        geometry: z.unknown().describe("All its points, as courseObject.create takes them").optional(),
        props: z.unknown().describe("All its props, as courseObject.create takes them").optional(),
        scope: scopeWireSchema.describe(scopeText).optional(),
        z: zSchema.optional(),
        /** J10: the control it follows and where it was (absent keeps, `null` detaches). */
        attach: attachWireSchema.nullable().describe(`${attachText}; null lets go of it`).optional(),
      }),
    )
    .mutation(async ({ ctx, input }): Promise<course.CourseObject> => {
      const w = await loadWireContext(ctx.db, ctx.event.id);
      return ctx.db.$transaction(async (tx) => {
        const o = await findObject(tx, ctx.event.id, input.id);
        await assertObjectVersion(tx, ctx.event.id, o, w, input.baseVersion);
        // An absent field keeps the stored one; anything sent (null included) is validated.
        const parsed = course.courseObjectBodySchema.safeParse({
          kind: o.kind,
          geometry: input.geometry !== undefined ? input.geometry : o.geometry,
          props: input.props !== undefined ? input.props : o.props,
        });
        if (!parsed.success) {
          throw new TRPCError({ code: "BAD_REQUEST", message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
        }
        assertWritableKind(parsed.data.kind);
        // J10: absent keeps the stored attachment; `null` detaches. Geometry sent for an object whose control is
        // deleted (drawn detached, so the client sends the drawn place) sets `at` to that control's position, so
        // restoring the control does not move it twice.
        let attach: Prisma.InputJsonValue | typeof Prisma.DbNull | undefined;
        if (input.attach === null) attach = Prisma.DbNull;
        else if (input.attach) attach = storedAttach(parsed.data.kind, input.attach, w) as unknown as Prisma.InputJsonValue;
        else if (input.geometry !== undefined && o.attach) {
          const c = w.controls.get(o.attach.controlId);
          if (!c) attach = Prisma.DbNull;
          else if (c.removed) attach = { controlId: c.id, at: { x: c.x, y: c.y } };
        }
        const row = await tx.courseObject.update({
          where: { id: o.id },
          data: {
            geometry: json(parsed.data.geometry),
            props: json(parsed.data.props),
            ...(input.scope ? { scope: json(storedScope(input.scope, w.ids)) } : {}),
            ...(input.z !== undefined ? { z: input.z } : {}),
            ...(attach !== undefined ? { attach } : {}),
            version: nextObjectVersion(),
          },
        });
        return toWire(storedObjectOf(row)!, w);
      });
    }),

  /**
   * J23 without the editor (docs/course-editor.md §7 "Fit to the map frame"): the image's box and turn that fill a
   * printed map's frame, by the same rule (`course.fitPatch`). One that fills it already is not written.
   */
  fitToFrame: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Makes an image on the map fill the map frame of one printed map exactly",
        description:
          "For a background or a picture over the whole map. It is stretched to the frame's shape and stands upright on the page. A picture that is not see-through hides the map below it: look at the result with oxygen_render. When that map's scale, frame or place changes, fit it again.",
        risk: "write",
      },
    })
    .input(
      z.object({
        id: z.number().int().describe("The image's id"),
        baseVersion: baseVersionSchema.describe(objectVersionText).optional(),
        map: z.number().int().positive().describe("The number of the printed map whose frame it fills; the image must be on it"),
      }),
    )
    .mutation(async ({ ctx, input }): Promise<course.CourseObject> => {
      // Before the write's transaction: it reads the whole event.
      const { window, objectIds } = await inOneSnapshot(ctx.db, (tx) => mapWindowOf(tx, ctx.event.id, input.map));
      const w = await loadWireContext(ctx.db, ctx.event.id);
      return ctx.db.$transaction(async (tx) => {
        const o = await findObject(tx, ctx.event.id, input.id);
        await assertObjectVersion(tx, ctx.event.id, o, w, input.baseVersion);
        if (o.kind !== "image") throw new TRPCError({ code: "BAD_REQUEST", message: "Only an image can be fitted to the map frame" });
        if (!objectIds.has(o.seq)) throw new TRPCError({ code: "BAD_REQUEST", message: `Map ${input.map} does not show object ${o.seq}` });
        // An attached image is drawn moved by as much as its control has moved since `at`: fit what is drawn, and say
        // from now on that it was placed with the control where it is.
        const c = o.attach ? w.controls.get(o.attach.controlId) : undefined;
        const at = c && { x: c.x, y: c.y };
        const drawn = o.attach && at ? course.translateGeometry(o.geometry, at.x - o.attach.at.x, at.y - o.attach.at.y) : o.geometry;
        const fitted = course.fitPatch({ geometry: drawn, props: o.props }, window);
        if (!fitted) return toWire(o, w);
        const row = await tx.courseObject.update({
          where: { id: o.id },
          data: {
            geometry: json(fitted.geometry),
            props: json(fitted.props),
            ...(o.attach && at ? { attach: { controlId: o.attach.controlId, at } } : {}),
            version: nextObjectVersion(),
          },
        });
        return toWire(storedObjectOf(row)!, w);
      });
    }),

  delete: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Deletes an object from the map, on every map that shows it",
        description:
          "Only a restore point (restorePoint.list) brings it back, with all else the courses had then. To take it off one course only, change its scope.",
        risk: "write",
      },
    })
    .input(z.object({ id: z.number().int().describe("The object's id"), baseVersion: baseVersionSchema.describe(objectVersionText).optional() }))
    .mutation(async ({ ctx, input }): Promise<{ id: number }> => {
      const w = await loadWireContext(ctx.db, ctx.event.id);
      await ctx.db.$transaction(async (tx) => {
        const o = await findObject(tx, ctx.event.id, input.id);
        await assertObjectVersion(tx, ctx.event.id, o, w, input.baseVersion);
        await tx.courseObject.delete({ where: { id: o.id } });
      });
      return { id: input.id };
    }),

  /**
   * Draw order: `z` = the position in `ids` for the listed objects. Takes
   * and advances no token — the order is not an edit two users race on.
   */
  reorder: coursesEditProcedure
    .meta({ mcp: { summary: "Sets the drawing order of objects on the map", risk: "write" } })
    .input(z.object({ ids: z.array(z.number().int()).min(1).describe("All the objects' ids, the lowest first") }))
    .mutation(async ({ ctx, input }): Promise<course.CourseObject[]> => {
      if (new Set(input.ids).size !== input.ids.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Duplicate ids" });
      await ctx.db.$transaction(async (tx) => {
        const rows = await tx.courseObject.findMany({ where: { eventId: ctx.event.id, seq: { in: input.ids } }, select: { id: true, seq: true } });
        if (rows.length !== input.ids.length) {
          const known = new Set(rows.map((r) => r.seq));
          throw new TRPCError({ code: "NOT_FOUND", message: `Course objects not found: ${input.ids.filter((i) => !known.has(i)).join(", ")}` });
        }
        const uuid = new Map(rows.map((r) => [r.seq, r.id]));
        for (const [z, seq] of input.ids.entries()) await tx.courseObject.update({ where: { id: uuid.get(seq)! }, data: { z } });
      });
      const [objects, w] = await Promise.all([loadCourseObjects(ctx.db, ctx.event.id), loadWireContext(ctx.db, ctx.event.id)]);
      return objects.map((o) => toWire(o, w));
    }),
});

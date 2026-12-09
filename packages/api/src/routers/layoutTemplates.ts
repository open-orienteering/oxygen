/**
 * `layout.saveAsTemplate` and `layout.loadTemplate` (slice K, K8b; docs/course-layout.md §9 "Saving a map as a
 * template", "Loading a template"; research 11-layout-model §2 decisions 4 to 6, §4, §7 Q1, Q2, Q5, Q10, Q20):
 * a map's page saved into the club's template library, and a template of that library copied into one map or
 * onto every course. A template is copied, never linked: nothing remembers which template a map was laid out
 * with.
 *
 * Both are an event's writes (`courses.edit`) and cloud-owned as every `layout.` write: a venue box forwards
 * them and mirrors its map rows after, and without its cloud answers the typed 412.
 */
import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  type ClubTemplateItem,
  type CourseMapLayout,
  type CourseMapObject,
  type PageTemplate,
  type SharedPageObject,
  applyPageTemplate,
  courseMapLayoutSchema,
  courseMapOverridesSchema,
  isFlatRow,
  isFrozenMapRow,
  layoutSourceOfRow,
  ownLayoutOfRow,
  pageObjectInScope,
  pageTemplateOfSheet,
  pageTemplatePaperKey,
  paperKeyOf,
  setterSheetPropsSchema,
  sharedObjectsOfMapRow,
  templateRefSchema,
} from "@oxygen/shared";
import { Prisma } from "../generated/prisma/client.js";
import { clubTemplateItem, findClubTemplate, graphicsOfEvent, promoteGraphics, templateGraphicIds } from "../club-templates.js";
import { nextObjectVersion } from "../course-objects.js";
import { inOneSnapshot, loadPageObjects, loadPageScopeIds, pageObjectToWire, storedPageObjectOf } from "../page-objects.js";
import { coursesEditProcedure } from "../trpc.js";
import { baseVersionSchema, lockPageObjectVersion } from "../version-conflict.js";
import { nameConflict, storedTemplateSchema, templateNameSchema } from "./clubTemplate.js";
import { frozenRow } from "./courseMap.js";
import { Z_MAX, findMap, lockMap, topZ } from "./pageObject.js";

/**
 * A load onto every course writes many sheets in one transaction, and a save may copy several graphics of up to
 * 16 MiB: both more than Prisma's 5 s default.
 */
const LONG_TX = { timeout: 60_000, maxWait: 10_000 };
const seqSchema = z.number().int().positive();
const json = (v: unknown) => v as Prisma.InputJsonValue;

/**
 * P2028 (the transaction ran past its time, or waited too long to start) as `TIMEOUT`, as the course import
 * answers it; anything else is thrown on. Nothing of the transaction is kept.
 */
function timedOut(error: unknown, what: string): void {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2028") {
    throw new TRPCError({ code: "TIMEOUT", message: `${what} timed out and was undone; nothing was changed. Try again in a minute.`, cause: error });
  }
}

type MapRow = Awaited<ReturnType<typeof lockMap>>;
type Tx = Prisma.TransactionClient;

const noTemplateAssigned = () => new TRPCError({ code: "PRECONDITION_FAILED", message: "No map template is assigned" });
const unreadable = (name: string) => new TRPCError({ code: "PRECONDITION_FAILED", message: `The stored layout of "${name}" does not parse` });

/**
 * A row's layout as its own (`ownLayoutOfRow`), or why there is none to read: a legacy row without a template,
 * or stored JSON that does not parse (11 §5 risk 1: such a row is reported, never guessed at).
 */
function layoutOf(row: MapRow): CourseMapLayout | "noLayout" | "unreadable" {
  if (!isFlatRow(row) && !row.template) return "noLayout";
  try {
    return ownLayoutOfRow(row);
  } catch {
    return "unreadable";
  }
}

/** `lockMap` for a row the caller did not name: one deleted since it was listed is no longer a target. */
async function lockListed(tx: Tx, eventId: bigint, seq: number): Promise<MapRow | null> {
  try {
    return await lockMap(tx, eventId, seq, undefined);
  } catch (error) {
    if (error instanceof TRPCError && error.code === "NOT_FOUND") return null;
    throw error;
  }
}

/**
 * Stores a map's layout on the row, which makes a legacy row flat (K4a's read rule then reads nothing else of
 * it). Show names of a legacy setter map moves from `overrides` to `props`, where a flat row keeps it.
 */
async function writeLayout(tx: Tx, row: MapRow, layout: CourseMapLayout): Promise<string> {
  const version = nextObjectVersion();
  const props = !isFlatRow(row) && row.kind === "setter" ? setterSheetPropsSchema.safeParse(row.props) : null;
  const names = props?.success === true && courseMapOverridesSchema.safeParse(row.overrides).data?.controlNames === true;
  await tx.courseMap.update({
    where: { id: row.id },
    data: { layout: json(courseMapLayoutSchema.parse(layout)), ...(names ? { props: json({ ...(row.props as object), controlNames: true }) } : {}), version },
  });
  return version.toString();
}

export interface SaveAsTemplateResult {
  template: ClubTemplateItem;
  /** Graphics of the event copied into the club's for this template. */
  promoted: number;
  /** Images left out: their graphic is gone, or another event's. */
  skippedImages: number;
}

export interface LoadTemplateResult {
  /** The maps written, each with its new token. */
  maps: { id: number; version: string }[];
  /** The shared page objects made (a load onto all courses); empty for one map. */
  shared: SharedPageObject[];
  /** Shared page objects a *replace* onto all courses took off the courses (deleted, or kept for other maps). */
  removedShared: number[];
  /** Shared page objects not made by this load that the written maps draw after it, on the paper they then have. */
  sharedKept: number;
  /** Maps the load left alone: on another paper (all courses), without a layout to load into, or with one that does not parse. */
  skipped: { id: number; name: string; paper: string | null; reason: "paper" | "noLayout" | "unreadable" }[];
  /** Images left out: their graphic is another event's or gone. */
  skippedImages: number;
}

export const layoutTemplateProcedures = {
  /**
   * The map's page as a new club template: its paper, frame, margin, the block's spot and the page objects it
   * draws (its own and the shared ones). The event's graphics its images name are copied into the club's.
   * `replace` stores it over an existing club template instead; a venue box's forward may not (the library's
   * existing templates are changed on the cloud, as `clubTemplate`'s writes).
   */
  saveAsTemplate: coursesEditProcedure
    .input(z.object({ map: seqSchema, name: templateNameSchema, replace: z.string().uuid().optional() }))
    .mutation(async ({ ctx, input }): Promise<SaveAsTemplateResult> => {
      if (input.replace !== undefined && !ctx.user && ctx.nodeForward) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Do this on the cloud: a venue box may not change the club's templates" });
      }
      // The sheet and the shared objects in one snapshot: a share committing meanwhile is not read half done.
      const { row, pageObjects } = await inOneSnapshot(ctx.db, async (db) => ({
        row: await findMap(db, ctx.event.id, input.map),
        pageObjects: await loadPageObjects(db, ctx.event.id),
      }));
      const layout = layoutOf(row);
      if (layout === "noLayout") throw noTemplateAssigned();
      if (layout === "unreadable") throw unreadable(row.name);
      // A legacy row draws its template's objects under the shared ones; a map with its own layout has none.
      const under = isFlatRow(row) ? 0 : layout.objects.length - layoutSourceOfRow(row).objects.length;
      const drawn = pageTemplateOfSheet(layout, sharedObjectsOfMapRow(row, { pageObjects }).map((o) => o.object), under);
      try {
        return await ctx.db.$transaction(async (tx) => {
          const { ids, promoted } = await promoteGraphics(tx, templateGraphicIds(drawn), ctx.event.id);
          const objects = drawn.objects.flatMap((o): CourseMapObject[] => (o.kind !== "image" ? [o] : ids.has(o.graphicId) ? [{ ...o, graphicId: ids.get(o.graphicId)! }] : []));
          const parsed = storedTemplateSchema.safeParse({ ...drawn, objects });
          if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: parsed.error.issues[0]?.message ?? "The map cannot be saved as a template" });
          const data = { name: input.name, payload: json(parsed.data) };
          const stored =
            input.replace === undefined
              ? await tx.clubPageTemplate.create({ data: { ...data, createdBy: ctx.user?.id ?? null } })
              : await tx.clubPageTemplate.update({ where: { id: input.replace }, data });
          const template = clubTemplateItem(stored);
          if (!template) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The stored template does not parse" });
          return { template, promoted, skippedImages: drawn.objects.length - objects.length };
        }, LONG_TX);
      } catch (error) {
        timedOut(error, "Saving the template");
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") throw new TRPCError({ code: "NOT_FOUND", message: "Template not found" });
        nameConflict(error, input.name);
      }
    }),

  /**
   * A template of the club's library copied in (docs/course-layout.md §9 "Loading a template"; the decision log
   * says which of these rules are the user's answers, which are this row's own and which are still asked).
   *
   * - `target: { map }`: into that map and the other parts of its course (Q10); of each part the row at the
   *   named row's place, which is this row's rule (the parts' layouts are not linked). The template's objects
   *   become each map's own. When the named map is on another paper than the template's the load is refused
   *   unless `changePaper` is set (Q2: the screen confirms first); the same for a part, this row's rule.
   * - `target: { courses: "all" }`: onto every course map on the template's paper; the template's objects
   *   become one set of shared page objects drawn on every course (decision 6). Maps on another paper are left
   *   alone and named in `skipped`. All controls and setter maps are not courses.
   * - `mode`: `add` keeps what the maps have; `replace` removes it first. For one map that is the map's own
   *   objects. For all courses it is also the shared page objects on that paper, which leave the courses (and
   *   are deleted when no other map draws them).
   *
   * Every map written has its own layout afterwards (a legacy row is made flat). The print scale, the overprint
   * sizes and whether the control description is shown are never changed (Q20).
   */
  loadTemplate: coursesEditProcedure
    .input(
      z.object({
        template: templateRefSchema,
        target: z.union([z.object({ map: seqSchema, mapBaseVersion: baseVersionSchema.optional() }), z.object({ courses: z.literal("all") })]),
        mode: z.enum(["add", "replace"]),
        changePaper: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }): Promise<LoadTemplateResult> => {
      const eventId = ctx.event.id;
      const source = await findClubTemplate(ctx.db, input.template);
      if (!source) throw new TRPCError({ code: "NOT_FOUND", message: "Template not found" });
      // An image the event cannot draw (another event's graphic in an old template, a club graphic deleted since) is left out.
      const usable = await graphicsOfEvent(ctx.db, templateGraphicIds(source.template), eventId);
      const kept = source.template.objects.filter((o) => o.kind !== "image" || usable.has(o.graphicId));
      const template: PageTemplate = { ...source.template, objects: kept };
      const skippedImages = source.template.objects.length - kept.length;
      const paper = pageTemplatePaperKey(template);
      const ids = await loadPageScopeIds(ctx.db, eventId);
      const { target, mode } = input;

      const run = ctx.db.$transaction(async (tx) => {
        const out: LoadTemplateResult = { maps: [], shared: [], removedShared: [], sharedKept: 0, skipped: [], skippedImages };
        const written: MapRow[] = [];
        const skip = (row: MapRow, reason: "paper" | "noLayout" | "unreadable", key: string | null = null) => out.skipped.push({ id: row.seq, name: row.name, paper: key, reason });
        const load = async (row: MapRow, layout: CourseMapLayout, place: "own" | "shared") => {
          const applied = applyPageTemplate(layout, place === "own" ? template : { ...template, objects: [] }, { mode, place, newId: randomUUID });
          out.maps.push({ id: row.seq, version: await writeLayout(tx, row, applied.layout) });
          written.push(row);
        };

        if ("map" in target) {
          const named = await findMap(tx, eventId, target.map);
          // The same layout of the course's other parts (Q10): of each other section, the row at the named row's
          // place among its own section's rows. A second layout of a part is another row of that section.
          const course =
            named.kind === "course" && named.courseId && !isFrozenMapRow(named)
              ? await tx.courseMap.findMany({
                  where: { eventId, kind: "course", courseId: named.courseId, classId: null },
                  select: { seq: true, sectionIndex: true },
                  orderBy: [{ sortOrder: "asc" }, { seq: "asc" }],
                })
              : [];
          const ofSection = (index: number) => course.filter((r) => r.sectionIndex === index);
          const place = ofSection(named.sectionIndex).findIndex((r) => r.seq === named.seq);
          const parts = [...new Set(course.map((r) => r.sectionIndex))].filter((index) => index !== named.sectionIndex).flatMap((index) => ofSection(index)[place] ?? []);
          // Locked in seq order, so two loads onto the parts of one course cannot lock them crosswise.
          const rows: MapRow[] = [];
          for (const seq of [named.seq, ...parts.map((r) => r.seq)].sort((a, b) => a - b)) {
            const row = seq === named.seq ? await lockMap(tx, eventId, seq, target.mapBaseVersion) : await lockListed(tx, eventId, seq);
            if (row) rows.push(row);
          }
          const first = rows.find((r) => r.seq === named.seq)!;
          if (isFrozenMapRow(first)) throw frozenRow();
          const targets: { row: MapRow; layout: CourseMapLayout }[] = [];
          for (const row of rows) {
            const layout = layoutOf(row);
            if (layout === "noLayout" || layout === "unreadable") {
              if (row === first) throw layout === "noLayout" ? noTemplateAssigned() : unreadable(row.name);
              skip(row, layout);
            } else targets.push({ row, layout });
          }
          const elsewhere = targets.filter((t) => paperKeyOf(t.layout) !== paper);
          if (elsewhere.length > 0 && input.changePaper !== true) {
            const on = elsewhere.map((t) => `"${t.row.name}" is on ${paperKeyOf(t.layout)}`).join(", ");
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: `The template is for ${paper} and ${on}: loading it changes the paper` });
          }
          for (const t of targets) await load(t.row, t.layout, "own");
        } else {
          // Every map of a course that is not removed: what a shared object with `courses: "all"` is drawn on.
          const found = await tx.courseMap.findMany({ where: { eventId, kind: "course", classId: null, course: { removed: false } }, select: { seq: true }, orderBy: { seq: "asc" } });
          for (const { seq } of found) {
            const row = await lockListed(tx, eventId, seq);
            if (!row) continue;
            const layout = layoutOf(row);
            if (layout === "noLayout" || layout === "unreadable") skip(row, layout);
            else if (paperKeyOf(layout) !== paper) skip(row, "paper", paperKeyOf(layout));
            else await load(row, layout, "shared");
          }
          if (written.length > 0) {
            if (mode === "replace") {
              // The shared page objects on this paper leave the courses; one that All controls or the setter maps draw stays for them.
              const before = await tx.pageObject.findMany({ where: { eventId, paper }, orderBy: [{ z: "asc" }, { id: "asc" }] });
              for (const found of before) {
                if ((await lockPageObjectVersion(tx, found.id)) === null) continue;
                const now = await tx.pageObject.findUnique({ where: { id: found.id } });
                const o = now && storedPageObjectOf(now);
                if (!o || (o.scope.courses !== "all" && o.scope.courses.length === 0)) continue;
                if (o.scope.allControls || o.scope.setter) {
                  await tx.pageObject.update({ where: { id: o.id }, data: { scope: json({ ...o.scope, courses: [] }), version: nextObjectVersion() } });
                } else {
                  await tx.pageObject.delete({ where: { id: o.id } });
                }
                out.removedShared.push(o.seq);
              }
            }
            let z = await topZ(tx, eventId);
            for (const object of template.objects) {
              const made = await tx.pageObject.create({
                data: { eventId, object: json({ ...object, id: randomUUID() }), scope: json({ courses: "all" }), paper, z: Math.min(z, Z_MAX), version: nextObjectVersion() },
              });
              z += 1;
              out.shared.push(pageObjectToWire(storedPageObjectOf(made)!, ids));
            }
          }
        }

        // The shared objects this load did not make that the written maps draw after it, on the paper they now have.
        const made = new Set(out.shared.map((o) => o.id));
        const after = await loadPageObjects(tx, eventId);
        out.sharedKept = after.filter((o) => !made.has(o.seq) && o.paper === paper && written.some((row) => pageObjectInScope(o.scope, row))).length;
        return out;
      }, LONG_TX);
      return run.catch((error: unknown) => {
        timedOut(error, "Loading the template");
        throw error;
      });
    }),
};

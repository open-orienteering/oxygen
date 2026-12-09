/**
 * The flatten of existing events (slice K, K16a; docs/course-layout.md §6 "Carrying existing rows over";
 * docs/migrations/2026-layout-model.md; research 11-layout-model §5 "The flatten job"): reads an event, plans
 * it (`planEventFlatten`) and writes the plan in one transaction. What `layout-flatten` runs.
 *
 * It writes `course_maps.layout` (and `props.controlNames` of a setter map, and the row's token), new
 * `page_objects` rows and `events.overprint`; nothing else. The legacy columns, the templates and the classes
 * are never written: the previous image reads them until the drop (11 §4, §5 risk 2).
 */
import { type CourseMapObject, eventOverprintOf, isFlatRow, paperKeyOf } from "@oxygen/shared";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { nextObjectVersion } from "../course-objects.js";
import { loadPageObjects, loadPageScopeIds } from "../page-objects.js";
import { type FlattenPlan, planEventFlatten, writeFlatLayout } from "./flatten.js";

type Tx = Prisma.TransactionClient;
const json = (v: unknown) => v as Prisma.InputJsonValue;

/** An event with many maps is still one transaction; well above what any event needs. */
const WRITE_TX = { timeout: 120_000, maxWait: 30_000 };
const READ_TX = { isolationLevel: "RepeatableRead" as const, timeout: 120_000, maxWait: 30_000 };

/** Where the graphic of an image on the event's pages lives. */
export type GraphicHome = "event" | "club" | "otherEvent" | "missing";

export interface FlattenEventReport {
  event: { nameId: string; name: string; removed: boolean };
  dryRun: boolean;
  /** Present unless the event failed. */
  plan?: FlattenPlan;
  /** The names of the event's courses by id, for reading a shared set's scope. */
  courseNames: Record<string, string>;
  /**
   * Classes with a stored print override that print their course's maps (no map of their own for the course
   * they run that can print), where a map of that course is made flat: the override stops applying.
   */
  classOverrides: { name: string; printScale: number | null; ownTemplate: boolean }[];
  /** The graphics the event's page objects draw after the run, by where they live, and on how many objects. */
  images: { graphicId: number; home: GraphicHome; objects: number }[];
  /** Templates of the event no map is laid out with that hold objects: they go with the table. */
  unusedTemplates: { name: string; objects: number }[];
  /** What the guard of the release that stops reading the legacy columns (K18) would still refuse after the run. */
  blocked: { maps: number[]; classOverrides: number; classMaps: number };
  /** What the run wrote; all zero on a dry run. */
  written: { maps: number; pageObjects: number; overprint: boolean };
  /** The event's transaction failed and was rolled back whole. */
  error?: string;
}

const imageIds = (objects: readonly CourseMapObject[]) => objects.flatMap((o) => (o.kind === "image" ? [o.graphicId] : []));

async function planAndApply(tx: Tx, event: { id: bigint; nameId: string; name: string; removed: boolean }, dryRun: boolean): Promise<FlattenEventReport> {
  if (!dryRun) {
    // The order every writer of these rows locks in: the maps by seq, then the shared page objects.
    await tx.$queryRaw`SELECT "id" FROM "oxygen"."course_maps" WHERE "event_id" = ${event.id} ORDER BY "seq" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "oxygen"."page_objects" WHERE "event_id" = ${event.id} ORDER BY "seq" FOR UPDATE`;
    // Then the event's row, for its overprint sizes: `course.setOverprint` waits, and what is read below is
    // what the run writes over. Not a key lock, so rows that name the event can still be made meanwhile.
    await tx.$queryRaw`SELECT "id" FROM "oxygen"."events" WHERE "id" = ${event.id} FOR NO KEY UPDATE`;
  }
  const rows = await tx.courseMap.findMany({ where: { eventId: event.id }, orderBy: { seq: "asc" }, include: { template: true } });
  const pageObjects = await loadPageObjects(tx, event.id);
  const scopeIds = await loadPageScopeIds(tx, event.id);
  // Read under the lock on the event's row: `course.setOverprint` may have run since the event was listed.
  const stored = await tx.event.findUniqueOrThrow({ where: { id: event.id }, select: { overprint: true } });
  const classes = await tx.class.findMany({
    where: { eventId: event.id, removed: false, OR: [{ printScale: { not: null } }, { sheetTemplateId: { not: null } }] },
    select: { id: true, name: true, courseId: true, printScale: true, sheetTemplateId: true, sheetTemplate: { select: { paper: true, orientation: true, paperWidthMm: true, paperHeightMm: true } } },
    orderBy: { seq: "asc" },
  });
  const classPapers = classes.flatMap((c) => (c.courseId !== null && c.sheetTemplate ? [{ courseId: c.courseId, paper: paperKeyOf(c.sheetTemplate) }] : []));
  const classScales = classes.flatMap((c) => (c.courseId !== null && c.printScale !== null ? [c.courseId] : []));
  const plan = planEventFlatten({ rows, pageObjects, overprint: eventOverprintOf(stored.overprint), courses: [...scopeIds.courseSeq.keys()], classPapers, classScales });
  const byId = new Map(plan.rows.map((p) => [p.id, p]));
  const courseNames = Object.fromEntries((await tx.course.findMany({ where: { eventId: event.id }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));

  // The print's rule (`findClassRows`): a class prints its own map only when that map is for the course the
  // class runs and can print (its own layout, or a template).
  const withOwnMap = new Set(rows.flatMap((r) => (r.classId && (isFlatRow(r) || r.template !== null) ? [`${r.classId} ${r.courseId}`] : [])));
  const flattenedCourses = new Set(rows.filter((r) => r.kind === "course" && !r.classId && byId.get(r.id)?.form === "flatten").map((r) => r.courseId));
  const classOverrides = classes
    .filter((c) => c.courseId !== null && !withOwnMap.has(`${c.id} ${c.courseId}`) && flattenedCourses.has(c.courseId))
    .map((c) => ({ name: c.name, printScale: c.printScale, ownTemplate: c.sheetTemplateId !== null }));

  const drawn = [
    ...rows.flatMap((r) => {
      const p = byId.get(r.id)!;
      if (p.form === "flatten") return p.layout!.objects;
      return p.form === "flat" && isFlatRow(r) ? ((r.layout as { objects?: CourseMapObject[] }).objects ?? []) : [];
    }),
    ...pageObjects.map((o) => o.object),
    ...plan.shared.flatMap((s) => s.objects.map((o) => o.object)),
  ];
  const counts = new Map<number, number>();
  for (const id of imageIds(drawn)) counts.set(id, (counts.get(id) ?? 0) + 1);
  // A graphic id is a 64-bit key; one outside it names nothing.
  const known = [...counts.keys()].filter((id) => Number.isSafeInteger(id) && id > 0);
  const graphics = known.length > 0 ? await tx.graphic.findMany({ where: { id: { in: known.map((id) => BigInt(id)) } }, select: { id: true, eventId: true } }) : [];
  const home = new Map(graphics.map((g) => [Number(g.id), g.eventId === null ? "club" : g.eventId === event.id ? "event" : "otherEvent"] as const));
  const images = [...counts].sort(([a], [b]) => a - b).map(([graphicId, objects]) => ({ graphicId, home: (home.get(graphicId) ?? "missing") as GraphicHome, objects }));

  const templates = await tx.mapTemplate.findMany({ where: { eventId: event.id }, select: { id: true, name: true, objects: true }, orderBy: { seq: "asc" } });
  const used = new Set([...rows.map((r) => r.templateId), ...(await tx.class.findMany({ where: { eventId: event.id, sheetTemplateId: { not: null } }, select: { sheetTemplateId: true } })).map((c) => c.sheetTemplateId)]);
  const unusedTemplates = templates.filter((t) => !used.has(t.id) && Array.isArray(t.objects) && t.objects.length > 0).map((t) => ({ name: t.name, objects: (t.objects as unknown[]).length }));

  const blocked = {
    maps: plan.rows.filter((p) => p.form === "unreadable" || (p.form === "noTemplate" && p.holdsData)).map((p) => p.seq),
    classOverrides: classes.length,
    classMaps: rows.filter((r) => r.classId !== null).length,
  };

  const written = { maps: 0, pageObjects: 0, overprint: false };
  if (!dryRun) {
    for (const row of rows) {
      const p = byId.get(row.id)!;
      if (p.form !== "flatten") continue;
      await writeFlatLayout(tx, row, p.layout!);
      written.maps++;
    }
    for (const set of plan.shared) {
      for (const o of set.objects) {
        await tx.pageObject.create({ data: { eventId: event.id, object: json(o.object), scope: json(set.scope), paper: set.paper, z: o.z, version: nextObjectVersion() } });
        written.pageObjects++;
      }
    }
    if (plan.overprint.set) {
      await tx.event.update({ where: { id: event.id }, data: { overprint: json(plan.overprint.set) } });
      written.overprint = true;
    }
  }
  return { event: { nameId: event.nameId, name: event.name, removed: event.removed }, dryRun, plan, courseNames, classOverrides, images, unusedTemplates, blocked, written };
}

/**
 * The events a run handles, in id order: the ones named (a removed event is flattened only when it is named),
 * or every live event that has a map row (11 §5 risk 7: "every live event").
 */
export function flattenTargets(db: PrismaClient, eventIds: readonly bigint[] | null) {
  return db.event.findMany({
    where: eventIds ? { id: { in: [...eventIds] } } : { removed: false, courseMaps: { some: {} } },
    select: { id: true, nameId: true, name: true, removed: true },
    orderBy: { id: "asc" },
  });
}

export interface FlattenRunOptions {
  /** These events (a removed one may be named); absent or null = every live event that has maps. */
  eventIds?: readonly bigint[] | null;
  dryRun: boolean;
  /** Called after each event, in the order they are handled. */
  onEvent?: (report: FlattenEventReport) => void;
}

export interface FlattenRun {
  events: FlattenEventReport[];
  /** Events whose transaction failed. */
  failed: number;
  /** Maps left as they are because their stored values cannot be read (JSON that does not parse, a layout no row may store). */
  unreadable: number;
}

/**
 * Flatten every live event, or one. Each event is one transaction: its maps and shared page objects are locked,
 * read, planned and written, or nothing of it is. An event that fails is rolled back and reported, and the run
 * goes on. A dry run reads each event in one snapshot and writes nothing. Running it again changes nothing: a
 * map with its own layout is never written.
 */
export async function runLayoutFlatten(db: PrismaClient, opts: FlattenRunOptions): Promise<FlattenRun> {
  const events = await flattenTargets(db, opts.eventIds ?? null);
  const out: FlattenRun = { events: [], failed: 0, unreadable: 0 };
  for (const event of events) {
    let report: FlattenEventReport;
    try {
      report = await db.$transaction((tx) => planAndApply(tx, event, opts.dryRun), opts.dryRun ? READ_TX : WRITE_TX);
    } catch (error) {
      out.failed++;
      report = {
        event: { nameId: event.nameId, name: event.name, removed: event.removed },
        dryRun: opts.dryRun,
        courseNames: {},
        classOverrides: [],
        images: [],
        unusedTemplates: [],
        blocked: { maps: [], classOverrides: 0, classMaps: 0 },
        written: { maps: 0, pageObjects: 0, overprint: false },
        error: error instanceof Error ? error.message : String(error),
      };
    }
    out.unreadable += report.plan?.rows.filter((p) => p.form === "unreadable").length ?? 0;
    out.events.push(report);
    opts.onEvent?.(report);
  }
  return out;
}

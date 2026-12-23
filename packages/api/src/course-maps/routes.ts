import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { allVariationsRow, allVariationsSuffix, isFlatRow, rowForClass, rowForVariant, sheetForMapRow } from "@oxygen/shared";
import { prisma } from "../db.js";
import type { Prisma } from "../generated/prisma/client.js";
import { assertClubRestAccess, assertRestAccess } from "../restGuard.js";
import { renderGate } from "../map-render-limits.js";
import { type PinnedPrintSource, pinnedPrintSource } from "./pdf-page.js";
import { DEFAULT_PRINT_QUALITY, PRINT_JOB_VERSION, type PrintGraphic, type PrintJob, type PrintJobGraphicMime, type PrintQuality, type PrintSheet, parsePrintQuality, printGraphicBoxes } from "@oxygen/shared/print";
import { printGate, rasteriseSvgInWorker, renderCoursePagesInWorker, resetPrintWorkers } from "./print-worker-host.js";
import { GRAPHIC_MAX_INPUT_PIXELS, GRAPHIC_THUMB_PX, graphicPixelSize, parsePngBox, parseRasterBox, parseRasterWindow, printAlpha, printImage, printPng, sheetGraphicIds, thumbBox, untrustedImageHeaders } from "./graphics.js";
import { classesByCourse, readCourseObjects, withOutlines } from "../course-objects.js";
import { inOneSnapshot, loadPageObjects } from "../page-objects.js";
import { publicControlId } from "../control-id.js";
import { setterUnassigned } from "./auto-sheets.js";
import { readEventOverprint } from "./overprint.js";

type Db = ReturnType<typeof prisma> | Prisma.TransactionClient;

type MapRow = Prisma.CourseMapGetPayload<{ include: typeof mapRowInclude }>;

function parseSeqs(raw: string | undefined): number[] | null {
  if (!raw) return null;
  const seqs = raw.split(",").map((value) => Number(value.trim()));
  if (seqs.some((value) => !Number.isInteger(value) || value <= 0)) {
    throw new Error("Map and course ids must be positive integers");
  }
  return [...new Set(seqs)];
}

/** A page's name for the file and the title: the sheet's, a variant's key or the all-variations keys after it (F8). */
function pageName(row: { name: string; variantKey?: string; allVariations?: { keys: string[] } }): string {
  if (row.allVariations) return `${row.name} ${allVariationsSuffix(row.allVariations.keys)}`;
  return row.variantKey ? `${row.name} ${row.variantKey}` : row.name;
}

function safeFilename(value: string): string {
  const cleaned = value
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "maps";
}

const mapRowInclude = {
  template: true,
  course: {
    include: {
      classes: { select: { name: true } },
      courseControls: {
        orderBy: { position: "asc" },
        include: { control: true },
      },
    },
  },
} as const;

/** `maps.pdf`'s selection query (docs/course-layout.md §7; course-print.md §4.6, §8.2). */
export interface PrintQuery {
  maps?: string;
  courses?: string;
  classes?: string;
  allControls?: string;
  setter?: string;
  /** `<root seq>:<key,…>`: those variants of one root (F8). */
  variants?: string;
  /** `<root seq>`: the root's all-variations page (F8; answer 4). */
  allVariations?: string;
  /** `runners`: each page once per runner it is for (F8; course-print.md §4.6). */
  copies?: string;
  /** With `copies=runners`: this many more of each page. */
  spare?: string;
  /** Export quality (M2, course-print.md §6.3): `draft`, `high` or `original`; absent = High. */
  quality?: string;
  /** Flatten transparency (M4, course-print.md §6.3): `1` on, `0` or absent off. Per export, never stored (answer 5). */
  flatten?: string;
}

/** The 400 for a `quality` that is not one of the three (M2). */
export const PRINT_QUALITY_ERROR = "quality must be draft, high or original";
/** The 400 for a bad `flatten` (M4), word for word on `maps.pdf` and `print-job`. */
export const PRINT_FLATTEN_ERROR = "flatten must be 0 or 1";

/** A selected row and, for a class's print, the class it prints for (`copies=runners` counts that class only). */
type SelectedRow = MapRow & { printClassId?: string };

/** One page to compose: the row as it prints, the course its runners run (`copies`), its class, how many. */
export interface PrintPage {
  row: SelectedRow;
  /** The course a runner on this page runs: the variant's child, else the row's course. */
  runnerCourseId: string | null;
  copies: number;
}

/** Pages a single export composes at most (before copies). */
export const MAX_COMPOSED_PAGES = 200;
/** Pages a single export writes at most, copies included (F8). */
export const MAX_PRINTED_PAGES = 5000;
/** `spare=` at most. */
export const MAX_SPARE = 500;

function parseVariants(raw: string): { rootSeq: number; keys: string[] } {
  const m = /^(\d+):(.+)$/.exec(raw.trim());
  const keys = m ? [...new Set(m[2].split(",").map((k) => k.trim()).filter(Boolean))] : [];
  if (!m || Number(m[1]) <= 0 || keys.length === 0) throw new Error("variants must be <course>:<key,…>");
  return { rootSeq: Number(m[1]), keys };
}

function parseSpare(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > MAX_SPARE) throw new Error(`spare must be an integer 0–${MAX_SPARE}`);
  return n;
}

/** A root with live variants, by seq; throws for a course that is none. */
async function rootBySeq(db: Db, eventId: bigint, seq: number) {
  const root = await db.course.findFirst({
    where: { eventId, seq, removed: false },
    select: { id: true, parentCourseId: true, variants: { where: { removed: false }, select: { variantKey: true } } },
  });
  if (!root) throw new Error("Course not found");
  if (root.parentCourseId || root.variants.length === 0) throw new Error("The course has no variations");
  return root;
}

/**
 * The rows `maps.pdf` prints, then each root's sheet as its variants
 * (course-print.md §4.6, F8): a `kind = 'course'` row of a root with live
 * children prints once per variant — in key order, `rowForVariant` — or,
 * for `allVariations`, once as the all-variations page; `?courses=` of a
 * variant prints that key on its root's sheets. `copies=runners` sizes
 * each page by the runners it is for (+ `spare`). A root has no page of its
 * own: print is always one variant (08 §5.3).
 */
export async function selectPrintPages(db: Db, eventId: bigint, query: PrintQuery): Promise<PrintPage[]> {
  const mapSeqs = parseSeqs(query.maps);
  let courseSeqs = parseSeqs(query.courses);
  const classSeqs = parseSeqs(query.classes);
  const variants = query.variants ? parseVariants(query.variants) : null;
  const allVariationsSeqs = parseSeqs(query.allVariations);
  const setter = query.setter === "1";
  if ([mapSeqs, courseSeqs, classSeqs, setter || null, variants, allVariationsSeqs].filter(Boolean).length > 1) {
    throw new Error("Use one of maps, courses, classes, setter, variants or allVariations");
  }
  if (allVariationsSeqs && allVariationsSeqs.length > 1) throw new Error("allVariations takes one course");
  if (query.copies !== undefined && query.copies !== "runners") throw new Error("copies must be runners");
  const copies = query.copies === "runners";
  if (query.spare !== undefined && !copies) throw new Error("spare needs copies=runners");
  if (copies && !courseSeqs && !classSeqs && !variants) throw new Error("copies=runners needs courses, classes or variants");
  const spare = parseSpare(query.spare);

  // The variants each root prints (absent = every one); a variant asked for by its seq prints on its root's sheets.
  const keysOf = new Map<string, Set<string>>();
  let allVariationsRoot: string | null = null;
  if (courseSeqs) {
    const picked = await db.course.findMany({
      where: { eventId, seq: { in: courseSeqs }, removed: false },
      select: { id: true, seq: true, parentCourseId: true, variantKey: true, parent: { select: { seq: true } } },
    });
    const whole = new Set(picked.filter((c) => !c.parentCourseId).map((c) => c.id));
    for (const c of picked) {
      if (!c.parentCourseId || whole.has(c.parentCourseId)) continue;
      const keys = keysOf.get(c.parentCourseId) ?? new Set<string>();
      keys.add(c.variantKey ?? "");
      keysOf.set(c.parentCourseId, keys);
    }
    // None found keeps the seqs asked: the request's "not found" below.
    if (picked.length > 0) courseSeqs = [...new Set(picked.map((c) => c.parent?.seq ?? c.seq))];
  }
  if (variants) {
    const root = await rootBySeq(db, eventId, variants.rootSeq);
    const live = new Set(root.variants.map((c) => c.variantKey ?? ""));
    const unknown = variants.keys.filter((k) => !live.has(k));
    if (unknown.length > 0) throw new Error(`Unknown variant: ${unknown.join(", ")}`);
    keysOf.set(root.id, new Set(variants.keys));
    courseSeqs = [variants.rootSeq];
  }
  if (allVariationsSeqs) {
    allVariationsRoot = (await rootBySeq(db, eventId, allVariationsSeqs[0])).id;
    courseSeqs = allVariationsSeqs;
  }

  const rows: SelectedRow[] = classSeqs
    ? await findClassRows(db, eventId, classSeqs)
    : await findMapRows(db, eventId, { mapSeqs, courseSeqs, setter, allControls: query.allControls === "1" });

  // Each root's live variants, in key order (`course.variantList`'s order), with what a page reads.
  const rootIds = [...new Set(rows.filter((r) => r.kind === "course" && r.course).map((r) => r.course!.id))];
  const children = rootIds.length
    ? await db.course.findMany({
        where: { parentCourseId: { in: rootIds }, removed: false },
        include: mapRowInclude.course.include,
        orderBy: { variantKey: "asc" },
      })
    : [];
  const childrenOf = new Map<string, typeof children>();
  for (const c of children) childrenOf.set(c.parentCourseId!, [...(childrenOf.get(c.parentCourseId!) ?? []), c]);

  const pages: PrintPage[] = [];
  for (const row of rows) {
    const kids = row.kind === "course" && row.course ? childrenOf.get(row.course.id) ?? [] : [];
    if (kids.length === 0) {
      pages.push({ row, runnerCourseId: row.course?.id ?? null, copies: 1 });
      continue;
    }
    if (allVariationsRoot === row.course!.id) {
      pages.push({ row: allVariationsRow(row, kids.map((k) => k.variantKey ?? "")), runnerCourseId: null, copies: 1 });
      continue;
    }
    const keys = keysOf.get(row.course!.id);
    for (const kid of kids) {
      if (keys && !keys.has(kid.variantKey ?? "")) continue;
      pages.push({ row: rowForVariant(row, kid), runnerCourseId: kid.id, copies: 1 });
    }
  }
  if (pages.length > MAX_COMPOSED_PAGES) throw new Error(`A single export is limited to ${MAX_COMPOSED_PAGES} map pages`);
  if (pages.length === 0) throw new Error("No requested maps found");
  if (!copies) return pages;

  // copies=runners: a runner runs her own variant (`runner.course_id`, F6b), else her class's course.
  // One after another: inside a print job's snapshot the client is a transaction, which has one connection.
  const groups = await db.runner.groupBy({ by: ["courseId", "classId"], where: { eventId, removed: false }, _count: { _all: true } });
  const classes = await db.class.findMany({ where: { eventId, removed: false }, select: { id: true, courseId: true } });
  const classCourse = new Map(classes.map((c) => [c.id, c.courseId]));
  const runnersOf = (courseId: string | null, classId: string | undefined) =>
    groups
      .filter((g) => (g.courseId ?? (g.classId ? classCourse.get(g.classId) : null)) === courseId && (!classId || g.classId === classId))
      .reduce((n, g) => n + g._count._all, 0);
  const sized = pages.map((p) => ({ ...p, copies: p.runnerCourseId ? runnersOf(p.runnerCourseId, p.row.printClassId) + spare : spare }));
  const total = sized.reduce((n, p) => n + p.copies, 0);
  if (total === 0) throw new Error("No runners to print maps for (add spare=n for blank stacks)");
  if (total > MAX_PRINTED_PAGES) throw new Error(`A single export is limited to ${MAX_PRINTED_PAGES} pages, copies included`);
  return sized;
}

async function findMapRows(
  db: Db,
  eventId: bigint,
  q: { mapSeqs: number[] | null; courseSeqs: number[] | null; setter: boolean; allControls: boolean },
) {
  const { mapSeqs, courseSeqs, setter } = q;
  const includeAllControls = q.allControls;
  const rows = await db.courseMap.findMany({
    where: {
      eventId,
      ...(mapSeqs ? { seq: { in: mapSeqs } } : {}),
      // A course's own sheets; class sheets print through `classes` or `maps`,
      // setter sheets through `setter` or `maps` (docs/course-layout.md §7).
      ...(courseSeqs ? { course: { seq: { in: courseSeqs } }, classId: null, kind: "course" } : {}),
      ...(setter
        ? { kind: "setter" }
        : !mapSeqs && !courseSeqs && !includeAllControls
          ? {
              classId: null,
              kind: { in: ["course", "all_controls"] },
              // A variant prints on its root's sheets (F8): a sheet a variant got of its own before F8 is not printed twice.
              NOT: { course: { is: { parentCourseId: { not: null } } } },
            }
          : includeAllControls && !mapSeqs && !courseSeqs
            ? { kind: "all_controls" }
            : {}),
    },
    include: mapRowInclude,
    orderBy: [
      { course: { seq: "asc" } },
      { sortOrder: "asc" },
      { seq: "asc" },
    ],
    take: MAX_COMPOSED_PAGES + 1,
  });
  if (rows.length > MAX_COMPOSED_PAGES) {
    throw new Error(`A single export is limited to ${MAX_COMPOSED_PAGES} map pages`);
  }
  if (
    mapSeqs &&
    new Set(rows.map((row) => row.seq)).size !== mapSeqs.length
  ) {
    throw new Error("One or more requested maps were not found");
  }
  const requested = mapSeqs?.length ?? courseSeqs?.length;
  if (requested && rows.length === 0) throw new Error("No requested maps found");
  if (setter && rows.length === 0) throw new Error("No setter maps found: generate them in Layout mode (Setter maps)");
  if (setter) {
    // A control added after the groups were made is in none of them and would print on no setter map (CRS-002).
    const missing = (await setterUnassigned(db, eventId)).map((s) => publicControlId(s));
    if (missing.length > 0) {
      throw new Error(`${missing.length} control${missing.length === 1 ? " is" : "s are"} in no setter map: ${missing.join(", ")}. Add them in Layout mode (Setter maps).`);
    }
  }
  return rows;
}

/**
 * `?classes=` (docs/course-layout.md §7): per class, in the order asked,
 * its old class rows of the course it runs, as they are (K14: class
 * layouts are retired and nothing makes one any more), else its course's
 * own sheets as the class prints them (`rowForClass`: the header naming
 * the class; a stored override applied to a legacy row only). A row a
 * class kept from a course it no longer runs is not the class's print: it
 * is listed under that course and printed by `maps=`. Nor is an old row
 * that cannot print (a legacy row whose template was deleted): the class
 * prints its course's sheets. A class on a root then prints per variant
 * (`selectPrintPages`).
 */
async function findClassRows(db: Db, eventId: bigint, classSeqs: number[]): Promise<SelectedRow[]> {
  const classes = await db.class.findMany({
    where: { eventId, seq: { in: classSeqs }, removed: false },
    include: { sheetTemplate: true },
  });
  if (classes.length !== classSeqs.length) throw new Error("One or more requested classes were not found");
  const bySeq = new Map(classes.map((c) => [c.seq, c]));
  const out: SelectedRow[] = [];
  for (const seq of classSeqs) {
    const cls = bySeq.get(seq)!;
    if (!cls.courseId) continue;
    const own = await db.courseMap.findMany({
      where: { eventId, classId: cls.id, courseId: cls.courseId },
      include: mapRowInclude,
      orderBy: [{ sortOrder: "asc" }, { seq: "asc" }],
    });
    const printable = own.filter((row) => isFlatRow(row) || row.template !== null);
    const rows = printable.length
      ? printable
      : await db.courseMap.findMany({
          where: { eventId, courseId: cls.courseId, classId: null, kind: "course" },
          include: mapRowInclude,
          orderBy: [{ sortOrder: "asc" }, { seq: "asc" }],
        });
    const print = { name: cls.name, printScale: cls.printScale, sheetTemplate: cls.sheetTemplate };
    out.push(...rows.map((row) => ({ ...rowForClass(row, print, printable.length > 0), printClassId: cls.id })));
  }
  if (out.length > MAX_COMPOSED_PAGES) throw new Error(`A single export is limited to ${MAX_COMPOSED_PAGES} map pages`);
  if (out.length === 0) throw new Error("No requested maps found");
  return out;
}

/**
 * The graphics by id that exist for the event (event or club scope);
 * unknown ids are simply absent. Without `withData` the bytes are not read
 * (`print-job` answers id and mime only) and `data` is empty.
 */
async function loadGraphics(db: Db, eventId: bigint, ids: number[], withData: boolean): Promise<Map<number, PrintGraphic & { size?: [number, number] }>> {
  if (ids.length === 0) return new Map();
  const graphics = await db.graphic.findMany({
    where: {
      id: { in: ids.map((id) => BigInt(id)) },
      OR: [{ eventId }, { eventId: null }],
    },
    select: { id: true, mime: true, widthPx: true, heightPx: true, ...(withData ? { data: true } : {}) },
    orderBy: { id: "asc" },
  });
  return new Map(
    graphics.map((graphic) => [
      Number(graphic.id),
      {
        mime: graphic.mime,
        data: "data" in graphic && graphic.data ? new Uint8Array(graphic.data) : new Uint8Array(0),
        ...(graphic.widthPx && graphic.heightPx ? { size: [graphic.widthPx, graphic.heightPx] as [number, number] } : {}),
      },
    ]),
  );
}

/** What `maps.pdf` composes and `print-job` answers (docs/course-print.md §8.5): the job, the graphics' bytes and the pinned source. */
export interface BuiltPrintJob {
  job: PrintJob;
  /** The job's graphics with their bytes (empty with `graphicBytes: false`). */
  graphics: Map<number, PrintGraphic>;
  source: PinnedPrintSource;
}

/**
 * The print job for `maps.pdf`'s query (docs/course-print.md §8.2 steps
 * 1–2, §8.5): the selected pages as sheets in print order with their
 * copies, the pinned document by hash with the event's patch on it (G14),
 * the graphics the sheets reference, `info` and the download name. Both routes build through this, so one
 * selection, order and set of caps holds for both. Throws (a 400) for a
 * bad selection, a cap, or no pin.
 */
export async function buildPrintJob(
  db: Db,
  event: { id: bigint; nameId: string; name: string; date: Date; organizerName: string | null; autoOverprintCuts: boolean; /** `events.overprint` as stored (K13); absent = the IOF sizes. */ overprint?: unknown; /** `events.print_quality` (M2b); absent = High. */ printQuality?: string },
  query: PrintQuery,
  options: { graphicBytes?: boolean; /** Which of the selected pages go in the job (`render.png` draws one). */ pick?: (pages: PrintPage[]) => PrintPage[] } = {},
): Promise<BuiltPrintJob> {
  const asked = parsePrintQuality(query.quality);
  if (asked === null) throw new Error(PRINT_QUALITY_ERROR);
  if (query.flatten !== undefined && query.flatten !== "0" && query.flatten !== "1") throw new Error(PRINT_FLATTEN_ERROR);
  // M2b: the query overrides the event's stored quality (the user's answer 8: every export point uses it).
  const quality: PrintQuality = asked ?? parsePrintQuality(event.printQuality) ?? DEFAULT_PRINT_QUALITY;
  const overprint = readEventOverprint(event.overprint, event.id);
  // The sheets and what they draw in one snapshot: a share or an unshare that commits while the job is built
  // leaves its object on the page once (course-print.md §5 "Shared page objects").
  const { pages, allControls, storedObjects, byCourse, pageObjects } = await inOneSnapshot(db, async (tx) => {
    const selected = await selectPrintPages(tx, event.id, query);
    const pages = options.pick ? options.pick(selected) : selected;
    const allControls = await tx.control.findMany({
      where: { eventId: event.id, removed: false },
      select: {
        id: true,
        seq: true,
        codes: true,
        name: true,
        status: true,
        kind: true,
        xpos: true,
        ypos: true,
        description: true,
      },
    });
    return { pages, allControls, storedObjects: await readCourseObjects(tx, event.id), byCourse: await classesByCourse(tx, event.id), pageObjects: await loadPageObjects(tx, event.id) };
  });
  // Outside the snapshot: it may trace a graphic and store the outline (a write, and a wait for the print worker).
  const courseObjects = await withOutlines(db, event.id, storedObjects);
  const rows = pages.map((p) => p.row);
  // Every event prints through the composer (docs/course-print.md §8.1).
  // No pin is a 400 "No base map uploaded"; a document whose colour stack
  // is not aligned (`CourseStackError`) surfaces when the job is composed.
  const source = await pinnedPrintSource(db, event.id);
  const sheets: PrintSheet[] = pages.map(({ row, copies }) => ({
    ...sheetForMapRow(row, {
      event: { name: event.name, date: event.date },
      allControls,
      mapInfo: source.info,
      courseObjects,
      classesByCourse: byCourse,
      autoCuts: event.autoOverprintCuts,
      // The event's overprint sizes (K13, course-layout.md §10); a map with sizes of its own keeps those.
      overprint,
      // The shared page objects in scope of each map and on its paper (K5a, course-print.md §5).
      pageObjects,
    }),
    ...(copies !== 1 ? { copies } : {}),
  }));
  const graphics = await loadGraphics(db, event.id, sheetGraphicIds(sheets), options.graphicBytes ?? true);
  // docs/course-print.md §7.1: one page is "<event> · <map>".
  const info = {
    title: rows.length === 1 ? `${event.name} · ${pageName(rows[0])}` : `${event.name} maps`,
    ...(event.organizerName ? { author: event.organizerName } : {}),
  };
  const filename =
    rows.length === 1
      ? `${safeFilename(event.nameId)}_${safeFilename(pageName(rows[0]))}.pdf`
      : `${safeFilename(event.nameId)}_maps.pdf`;
  // M2 (course-print.md §6.3): one pixel box per PNG for the whole export, from its largest placement.
  const sizes = new Map<number, [number, number]>();
  for (const [id, g] of graphics) if (g.mime === "image/png" && g.size) sizes.set(id, g.size);
  const boxes = printGraphicBoxes(sheets, sizes, quality);
  const job: PrintJob = {
    version: PRINT_JOB_VERSION,
    document: { hash: source.hash, rotationCorrectionDeg: source.rotationCorrectionDeg, patch: source.patch },
    sheets,
    graphics: [...graphics].map(([id, g]) => ({ id, mime: g.mime as PrintJobGraphicMime, ...(boxes.has(id) ? { box: boxes.get(id)! } : {}) })),
    mode: "cmyk",
    quality,
    // M4: only when asked, so an unflagged job is the job it was.
    ...(query.flatten === "1" ? { flatten: true as const } : {}),
    info,
    filename,
  };
  return { job, graphics, source };
}

/**
 * The graphics `maps.pdf` embeds (M2, M3, course-print.md §8.2): each PNG
 * through `printImage` at its box and the job's quality, the bytes
 * `print.png?w=&h=&quality=` (and `&alpha=1` after a JPEG) answers, so a
 * composing device embeds the same; one that cannot be prepared is left out (the writer's `IMAGE_MISSING`, or CRS-010
 * for a hiding graphic). Callers hold `printGate`.
 */
export async function printJobGraphics(job: PrintJob, graphics: ReadonlyMap<number, PrintGraphic>, warn: (message: string) => void = () => {}): Promise<Map<number, PrintGraphic>> {
  const out = new Map<number, PrintGraphic>();
  for (const [id, g] of graphics) out.set(id, { mime: g.mime, data: g.data });
  const quality = job.quality === "draft" || job.quality === "high" ? job.quality : undefined;
  for (const { id, box } of job.graphics) {
    const g = out.get(id);
    if (!g || g.mime !== "image/png" || (!box && !quality)) continue;
    try {
      // M3: at Draft and High the prepared image (JPEG with its alpha, or the PNG), as `print.png?quality=` serves it.
      const prepared = await printImage(g.data, box, quality);
      out.set(id, { mime: g.mime, data: prepared.data, ...(prepared.alpha ? { alpha: prepared.alpha } : {}) });
    } catch (error) {
      out.delete(id);
      warn(`graphic ${id} could not be prepared: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return out;
}

export function registerCourseMapRoutes(
  server: FastifyInstance,
  options: {
    /** The composer's page writer (tests inject a failing one). */
    renderCoursePages?: typeof renderCoursePagesInWorker;
  } = {},
): void {
  const renderVectorPages = options.renderCoursePages ?? renderCoursePagesInWorker;
  // The print workers go with the server (docs/course-print.md §8.2). The
  // pool is process-global: one server registers in production; a test's
  // throw-away server resets it and the next print starts a fresh worker.
  server.addHook("onClose", async () => {
    await resetPrintWorkers();
  });
  server.get<{
    Params: { nameId: string };
    Querystring: PrintQuery;
  }>("/api/maps/:nameId/maps.pdf", async (req, reply) => {
    const { nameId } = req.params;
    if (!(await assertRestAccess(req, reply, { nameId, cap: "courses.view" }))) {
      return;
    }
    try {
      const db = prisma();
      const event = await db.event.findUnique({ where: { nameId } });
      if (!event || event.removed) {
        return reply.code(404).send({ error: "Event not found" });
      }
      const { job, graphics, source } = await buildPrintJob(db, event, req.query);
      // A worker slot, then a permit of the render gate, with no queue
      // cap: a 503 would arrive as a broken download (course-print.md
      // §8.2). Composing runs in the print worker, off the event loop.
      const out = await printGate(async () => {
        // M2: the job's boxed PNGs resampled as `print.png` serves them; one that fails is left out (IMAGE_MISSING).
        const prepared = await printJobGraphics(job, graphics, (warning) => req.log.warn({ nameId }, `maps.pdf: ${warning}`));
        return renderGate().run(() =>
        renderVectorPages({
          document: { hash: job.document.hash, bytes: source.bytes, patch: job.document.patch },
          rotationCorrectionDeg: job.document.rotationCorrectionDeg,
          sheets: job.sheets,
          graphics: prepared,
          mode: job.mode,
          quality: job.quality,
          ...(job.flatten ? { flatten: true } : {}),
          info: job.info,
          onPage: (page) => {
            for (const warning of page.warnings) req.log.warn({ nameId }, `maps.pdf: ${warning}`);
          },
        }),
        );
      });
      // Patch ops that were skipped (docs/map-patches.md §2.3) belong to no page.
      for (const warning of out.warnings) if (warning.startsWith("PATCH_ISSUE:")) req.log.warn({ nameId }, `maps.pdf: ${warning}`);
      const body = Buffer.from(out.bytes);
      const filename = job.filename;
      return reply
        .header("Content-Type", "application/pdf")
        .header("Content-Disposition", `attachment; filename="${filename}"`)
        .header("Cache-Control", "no-store")
        .send(body);
    } catch (error) {
      req.log.error(error);
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "Could not render maps",
      });
    }
  });

  // The print job (docs/course-print.md §8.5, G15): what maps.pdf composes,
  // as JSON, for a host that composes it itself (the browser, slice G
  // answer 3). Same query, selection, order, caps and 400s as maps.pdf.
  server.get<{
    Params: { nameId: string };
    Querystring: PrintQuery;
  }>("/api/maps/:nameId/print-job", async (req, reply) => {
    const { nameId } = req.params;
    if (!(await assertRestAccess(req, reply, { nameId, cap: "courses.view" }))) {
      return;
    }
    try {
      const db = prisma();
      const event = await db.event.findUnique({ where: { nameId } });
      if (!event || event.removed) {
        return reply.code(404).send({ error: "Event not found" });
      }
      const { job } = await buildPrintJob(db, event, req.query, { graphicBytes: false });
      return reply.header("Cache-Control", "no-store").send(job);
    } catch (error) {
      req.log.error(error);
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "Could not build the print job",
      });
    }
  });

  server.get<{
    Params: { nameId: string; id: string };
  }>("/api/maps/:nameId/graphics/:id", async (req, reply) => {
    const { nameId } = req.params;
    // The kiosk key too (J2, user 2026-11-18 Q2: kiosk and viewer draw images).
    const event = await assertRestAccess(req, reply, { nameId, cap: "courses.view", allowKiosk: true });
    if (!event) return;
    const id = graphicIdOf(req.params.id);
    if (id === null) {
      return reply.code(400).send({ error: "Invalid graphic id" });
    }
    const db = prisma();
    const graphic = await db.graphic.findFirst({
      where: {
        id: BigInt(id),
        OR: [{ eventId: event.id }, { eventId: null }],
      },
      select: { mime: true, data: true, updatedAt: true },
    });
    if (!graphic) {
      return reply.code(404).send({ error: "Graphic not found" });
    }
    untrustedImageHeaders(reply);
    // An SVG opened as a document is an active page; offer it as a download.
    if (graphic.mime === "image/svg+xml") reply.header("Content-Disposition", `attachment; filename="graphic-${id}.svg"`);
    return reply
      .header("Content-Type", graphic.mime)
      .header("Cache-Control", "private, max-age=3600")
      .send(Buffer.from(graphic.data));
  });

  // A graphic as the PNG a print embeds (docs/course-print.md §8.5): an
  // SVG rasterised by resvg at w × h in a print worker (over the `crop`
  // window of it when given, §6.3), a PNG as stored or, with w × h smaller
  // than stored, resampled to it (M2; `crop` ignored).
  // The browser never rasterises SVG (slice G).
  server.get<{
    Params: { nameId: string; id: string };
    Querystring: { w?: string; h?: string; crop?: string; quality?: string; alpha?: string };
  }>("/api/maps/:nameId/graphics/:id/print.png", async (req, reply) => {
    const { nameId } = req.params;
    const event = await assertRestAccess(req, reply, { nameId, cap: "courses.view", allowKiosk: true });
    if (!event) return;
    const id = graphicIdOf(req.params.id);
    if (id === null) {
      return reply.code(400).send({ error: "Invalid graphic id" });
    }
    const graphic = await prisma().graphic.findFirst({
      where: { id: BigInt(id), OR: [{ eventId: event.id }, { eventId: null }] },
      select: { mime: true, data: true },
    });
    if (!graphic) {
      return reply.code(404).send({ error: "Graphic not found" });
    }
    // M3: `quality=draft|high` answers a PNG as its prepared image (JPEG or PNG, §6.3 "Encoding by content"),
    // `alpha=1` as the alpha of that JPEG (a grey PNG, 204 when opaque). An SVG takes neither.
    const quality = parsePrintQuality(req.query.quality);
    if (quality === null) return reply.code(400).send({ error: PRINT_QUALITY_ERROR });
    if (req.query.alpha !== undefined && req.query.alpha !== "1") return reply.code(400).send({ error: "alpha must be 1" });
    const wantAlpha = req.query.alpha === "1";
    let png: Uint8Array;
    let contentType: "image/png" | "image/jpeg" = "image/png";
    if (graphic.mime === "image/svg+xml") {
      if (wantAlpha) return reply.code(400).send({ error: "alpha is for a PNG graphic" });
      const box = parseRasterBox(req.query.w, req.query.h);
      if (typeof box === "string") return reply.code(400).send({ error: box });
      const window = parseRasterWindow(req.query.crop);
      if (typeof window === "string") return reply.code(400).send({ error: window });
      try {
        png = await printGate(() => rasteriseSvgInWorker(new Uint8Array(graphic.data), box[0], box[1], window));
      } catch (error) {
        req.log.error(error);
        return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not rasterise the graphic" });
      }
    } else {
      // M2: a PNG at a box smaller than stored is resampled (as `maps.pdf` embeds it); no box, or one at least
      // the stored size, is the stored bytes (the canvas, course-layout.md §1).
      const box = parsePngBox(req.query.w, req.query.h);
      if (typeof box === "string") return reply.code(400).send({ error: box });
      try {
        const data = new Uint8Array(graphic.data);
        if (wantAlpha) {
          const alpha = await printGate(() => printAlpha(data, box));
          if (!alpha) return reply.code(204).header("Cache-Control", "private, max-age=3600").send();
          png = alpha;
        } else if (quality === "draft" || quality === "high") {
          const prepared = await printGate(() => printImage(data, box, quality));
          png = prepared.data;
          contentType = prepared.mime;
        } else {
          png = box ? await printGate(() => printPng(data, box)) : data;
        }
      } catch (error) {
        req.log.error(error);
        return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not resample the graphic" });
      }
    }
    untrustedImageHeaders(reply);
    return reply
      .header("Content-Type", contentType)
      .header("Cache-Control", "private, max-age=3600")
      .send(Buffer.from(png));
  });

  // A graphic's thumbnail (J2, docs/course-maps.md "API"): a PNG at most
  // `GRAPHIC_THUMB_PX` on its longer side, aspect kept, never enlarged. A
  // PNG is resampled by sharp, an SVG rasterised by resvg in a print worker,
  // both under the print gate. The picker asks it as `thumb.png?v=<version>`
  // (`graphics.list`), so a URL names one content and the answer is immutable.
  server.get<{
    Params: { nameId: string; id: string };
  }>("/api/maps/:nameId/graphics/:id/thumb.png", async (req, reply) => {
    const { nameId } = req.params;
    const event = await assertRestAccess(req, reply, { nameId, cap: "courses.view", allowKiosk: true });
    if (!event) return;
    const id = graphicIdOf(req.params.id);
    if (id === null) {
      return reply.code(400).send({ error: "Invalid graphic id" });
    }
    return sendGraphicThumb(req, reply, { id: BigInt(id), OR: [{ eventId: event.id }, { eventId: null }] });
  });

  // A club graphic's thumbnail with no event named (K10a, docs/course-layout.md §9 "The club's page"): the
  // club's Map templates page draws its cards with it. Any signed-in user, as the club's other assets; never
  // an event's graphic, and only this small copy: the bytes stay behind an event's `courses.view`.
  server.get<{
    Params: { id: string };
  }>("/api/club/graphics/:id/thumb.png", async (req, reply) => {
    if (!(await assertClubRestAccess(req, reply))) return reply;
    const id = graphicIdOf(req.params.id);
    if (id === null) {
      return reply.code(400).send({ error: "Invalid graphic id" });
    }
    return sendGraphicThumb(req, reply, { id: BigInt(id), eventId: null });
  });
}

/**
 * A graphic's id from a URL: decimal digits naming a positive number the database can hold, or null. `Number()`
 * alone reads `1e30`, `0x10` and ` 12`, and an id past the column's range is the database's error, not a 404.
 */
function graphicIdOf(raw: string): number | null {
  if (!/^\d{1,15}$/.test(raw)) return null;
  const id = Number(raw);
  return id > 0 ? id : null;
}

/** The thumbnail of the one graphic `where` names: at most `GRAPHIC_THUMB_PX`, immutable, or 404. */
async function sendGraphicThumb(req: FastifyRequest, reply: FastifyReply, where: Prisma.GraphicWhereInput) {
  const graphic = await prisma().graphic.findFirst({
    where,
    select: { mime: true, data: true, widthPx: true, heightPx: true },
  });
  if (!graphic) {
    return reply.code(404).send({ error: "Graphic not found" });
  }
  const size =
    graphic.widthPx && graphic.heightPx
      ? { widthPx: graphic.widthPx, heightPx: graphic.heightPx }
      : graphicPixelSize(graphic.data, graphic.mime);
  if (!size) return reply.code(400).send({ error: "The graphic could not be read" });
  const [w, h] = thumbBox(size.widthPx, size.heightPx, GRAPHIC_THUMB_PX);
  let png: Uint8Array;
  try {
    if (graphic.mime === "image/svg+xml") {
      png = await printGate(() => rasteriseSvgInWorker(new Uint8Array(graphic.data), w, h));
    } else {
      const sharp = (await import("sharp")).default;
      png = await printGate(() =>
        sharp(Buffer.from(graphic.data), { limitInputPixels: GRAPHIC_MAX_INPUT_PIXELS }).resize({ width: w, height: h, fit: "fill" }).png().toBuffer(),
      );
    }
  } catch (error) {
    req.log.error(error);
    return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not make the thumbnail" });
  }
  untrustedImageHeaders(reply);
  return reply
    .header("Content-Type", "image/png")
    .header("Cache-Control", "private, max-age=31536000, immutable")
    .send(Buffer.from(png));
}

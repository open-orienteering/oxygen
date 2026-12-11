/**
 * The conversion of the club's old templates (slice K, K16b; docs/course-layout.md §9 "The library";
 * docs/migrations/2026-layout-model.md; research 11-layout-model §4, §5): each `club_map_templates` row that
 * has no converted twin becomes a `club_page_templates` row with `legacy_id` set. What `layout-flatten --club`
 * runs.
 *
 * The page is the one the old row reads as today (`pageTemplateOfLegacy`: paper, objects, frame, margin, the
 * block's spot; no scale, no sizes). A stored template names club graphics only, so an image of an event's
 * graphic gets a club copy (or the club graphic with the same bytes), and one whose graphic is gone is left
 * out. The old table is never written (and by nothing else since K17a: the old library's procedures are gone).
 */
import { createHash } from "node:crypto";
import { type CourseMapObject, type PageTemplate, pageTemplateSchema, readLegacyPageTemplate } from "@oxygen/shared";
import { Prisma, type PrismaClient } from "./generated/prisma/client.js";
import { MAX_TEMPLATE_NAME, templateGraphicIds } from "./club-templates.js";
import { whyUnreadable } from "./unreadable.js";

/** A graphic as the plan reads it: whose it is, and what tells two of the same picture apart from two pictures. */
export interface ConversionGraphic {
  id: number;
  /** Null for a club graphic. */
  eventId: bigint | null;
  mime: string;
  sizeBytes: number;
  /** A digest of the bytes. */
  hash: string;
}

export interface ClubConversionInput {
  /** The old rows that have no converted twin, in id order. */
  old: readonly { id: bigint; name: string; payload: unknown; uploadedBy: string | null }[];
  /** How many old rows have a twin already. */
  converted: number;
  /** Every name `club_page_templates` holds. */
  clubNames: readonly string[];
  /** The graphics the old rows' images name, and the club graphics one of them could stand for. */
  graphics: readonly ConversionGraphic[];
}

/**
 * What happens to the images of one graphic in a template:
 * - `club`: it is a club graphic already, kept;
 * - `twin`: an event's graphic the club has with the same bytes, type and size (`clubId`, the oldest such);
 * - `copy`: an event's graphic copied into the club's; `of` is the graphic the copy is made from (the first
 *   with those bytes in this run, so the same picture is copied once);
 * - `leftOut`: the graphic is gone: its images are not in the converted template.
 */
export type ImagePlan = { graphicId: number; objects: number } & ({ to: "club"; clubId: number } | { to: "twin"; clubId: number } | { to: "copy"; of: number } | { to: "leftOut" });

export interface ClubRowPlan {
  id: bigint;
  name: string;
  /** `convert`: becomes a club template. `unreadable`: left as it is, with `why`. */
  form: "convert" | "unreadable";
  /** `convert`: the name of the club template: the old name, or "<name> (old)" when the library has it. */
  newName?: string;
  /** `convert`: set when the library has the row's own name, so `newName` carries "(old)". */
  nameTaken?: true;
  /** `convert`: the user who saved the old row. */
  uploadedBy?: string | null;
  /** `convert`: the page, its images still naming the graphics the old row names. */
  template?: PageTemplate;
  /** `convert`: one entry per graphic its images name, in the order they are first drawn. */
  images?: ImagePlan[];
  why?: string;
}

export interface ClubConversionPlan {
  rows: ClubRowPlan[];
  converted: number;
  /** The event graphics a club copy is made of, each once, in the order the run makes them. */
  copies: number[];
}

/**
 * The old name as the library holds one: no spaces at the ends, at most `MAX_TEMPLATE_NAME` characters (as the
 * library counts them: UTF-16 units), never cut inside a character.
 */
const fit = (name: string, room = MAX_TEMPLATE_NAME) =>
  name
    .trim()
    .slice(0, room)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();

/**
 * The name a converted row gets: its own when free, else "<name> (old)", "(old 2)", … cut to fit. An old name
 * that is blank (the old library never wrote one; a row edited by hand) is "Template": the library holds no
 * blank name.
 */
function freeName(name: string, taken: Set<string>): { newName: string; nameTaken?: true } {
  const own = fit(name) || "Template";
  if (!taken.has(own)) return { newName: own };
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " (old)" : ` (old ${n})`;
    const candidate = `${fit(own, MAX_TEMPLATE_NAME - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return { newName: candidate, nameTaken: true };
  }
}

/**
 * What the conversion does (pure): rows in, what to write out.
 *
 * - An old row that reads as a page template becomes a club template: every row the library lists today
 *   (`pageTemplateOfLegacy`), also one larger than `create` and `update` would take (their bounds are for what
 *   a caller sends; this is the club's own stored template, listed and loaded whole already). Nothing is
 *   skipped for looking like a template the library has, and nothing in the library is adopted: a copy made by
 *   hand (`clubTemplate.duplicate`) is left alone and the old row is converted beside it.
 * - Its name is the old name; when the library has that name, "<name> (old)", then "(old 2)", and so on.
 *   Names are compared as written (the table's unique index).
 * - Each image: see `ImagePlan`.
 * - A row that does not read (it is not listed today either) is left and named.
 */
export function planClubConversion(input: ClubConversionInput): ClubConversionPlan {
  const taken = new Set(input.clubNames);
  const byId = new Map(input.graphics.map((g) => [g.id, g]));
  const same = (g: ConversionGraphic) => `${g.mime} ${g.sizeBytes} ${g.hash}`;
  // The club graphic a picture is already, the oldest first.
  const club = new Map<string, number>();
  for (const g of [...input.graphics].sort((a, b) => a.id - b.id)) if (g.eventId === null && !club.has(same(g))) club.set(same(g), g.id);
  // The event graphic a picture is copied from in this run.
  const copied = new Map<string, number>();
  const copies: number[] = [];
  const rows: ClubRowPlan[] = [];

  for (const old of input.old) {
    const base = { id: old.id, name: old.name };
    const read = readLegacyPageTemplate(old.payload);
    if (!read.success) {
      rows.push({ ...base, form: "unreadable", why: whyUnreadable(read.error) });
      continue;
    }
    const template = read.data;
    const counts = new Map<number, number>();
    for (const o of template.objects) if (o.kind === "image") counts.set(o.graphicId, (counts.get(o.graphicId) ?? 0) + 1);
    const images = templateGraphicIds(template).map((graphicId): ImagePlan => {
      const objects = counts.get(graphicId)!;
      const g = byId.get(graphicId);
      if (!g) return { graphicId, objects, to: "leftOut" };
      if (g.eventId === null) return { graphicId, objects, to: "club", clubId: g.id };
      const twin = club.get(same(g));
      if (twin !== undefined) return { graphicId, objects, to: "twin", clubId: twin };
      if (!copied.has(same(g))) {
        copied.set(same(g), g.id);
        copies.push(g.id);
      }
      return { graphicId, objects, to: "copy", of: copied.get(same(g))! };
    });
    const named = freeName(old.name, taken);
    taken.add(named.newName);
    rows.push({ ...base, form: "convert", ...named, uploadedBy: old.uploadedBy, template, images });
  }
  return { rows, converted: input.converted, copies };
}

/** The converted template's objects: each image names its club graphic; an image whose graphic is gone is not in it. */
export function convertedObjects(template: PageTemplate, images: readonly ImagePlan[], copyOf: ReadonlyMap<number, number>): CourseMapObject[] {
  const to = new Map<number, number | null>();
  for (const i of images) to.set(i.graphicId, i.to === "leftOut" ? null : i.to === "copy" ? (copyOf.get(i.of) ?? null) : i.clubId);
  return template.objects.flatMap((o): CourseMapObject[] => {
    if (o.kind !== "image") return [o];
    const id = to.get(o.graphicId);
    return id == null ? [] : [{ ...o, graphicId: id }];
  });
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface ClubConversionOptions {
  dryRun: boolean;
  /** These old rows only (a test's own); absent or null = every old row. */
  ids?: readonly bigint[] | null;
}

export interface ClubConversionRun {
  dryRun: boolean;
  plan: ClubConversionPlan;
  /** Old rows whose transaction failed, with the error; nothing of such a row is kept. */
  failed: { id: bigint; name: string; error: string }[];
  /** Old rows left because they cannot be read. */
  unreadable: number;
  /** What the run wrote; zero on a dry run. */
  written: { templates: number; graphics: number };
}

const json = (v: unknown) => v as Prisma.InputJsonValue;
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Everything the plan reads: the old rows without a twin, the library's names, the graphics. */
export async function readClubConversion(db: PrismaClient | Prisma.TransactionClient, ids: readonly bigint[] | null): Promise<ClubConversionInput> {
  const twins = new Set((await db.clubPageTemplate.findMany({ where: { legacyId: { not: null } }, select: { legacyId: true } })).map((r) => r.legacyId!));
  const all = await db.clubMapTemplate.findMany({ where: ids ? { id: { in: [...ids] } } : {}, orderBy: { id: "asc" }, select: { id: true, name: true, payload: true, uploadedBy: true } });
  const old = all.filter((r) => !twins.has(r.id));
  const clubNames = (await db.clubPageTemplate.findMany({ select: { name: true } })).map((r) => r.name);
  const named = new Set<number>();
  for (const row of old) {
    const read = readLegacyPageTemplate(row.payload);
    if (read.success) for (const id of templateGraphicIds(read.data)) named.add(id);
  }
  const graphics: ConversionGraphic[] = [];
  const seen = new Set<number>();
  const add = (g: { id: bigint; eventId: bigint | null; mime: string; sizeBytes: number; data: Uint8Array }) => {
    if (seen.has(Number(g.id))) return;
    seen.add(Number(g.id));
    graphics.push({ id: Number(g.id), eventId: g.eventId, mime: g.mime, sizeBytes: g.sizeBytes, hash: digest(g.data) });
  };
  const select = { id: true, eventId: true, mime: true, sizeBytes: true, data: true } as const;
  const drawn = named.size > 0 ? await db.graphic.findMany({ where: { id: { in: [...named].map((id) => BigInt(id)) } }, select, orderBy: { id: "asc" } }) : [];
  drawn.forEach(add);
  // The club graphics an event's graphic could stand for: the same type and size; the digest settles it.
  const shapes = new Map(drawn.filter((g) => g.eventId !== null).map((g) => [`${g.mime} ${g.sizeBytes}`, { mime: g.mime, sizeBytes: g.sizeBytes }]));
  for (const shape of shapes.values()) (await db.graphic.findMany({ where: { eventId: null, ...shape }, select, orderBy: { id: "asc" } })).forEach(add);
  return { old, converted: all.length - old.length, clubNames, graphics };
}

/** A row's transaction may copy several pictures of up to 16 MB each; Prisma's default of 5 s is for a request. */
const ROW_TX = { timeout: 120_000, maxWait: 30_000 };

/** Why a row's transaction failed, in a line: the report is read in a job's log. */
function failure(error: unknown): string {
  // The checks in the transaction saw neither: a twin or the name was committed while it ran (another run, or a save in the library).
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "the old template was converted, or its name taken, at the same time";
  const text = error instanceof Error ? error.message : String(error);
  // A Prisma error's message is a source excerpt and then the reason: the last line that says something.
  return text.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? "unknown error";
}

/**
 * Carries a plan out. Each old row is one transaction: the club copies of its images that are not made yet,
 * then the club template with `legacy_id`. A row that fails is rolled back whole (a copy made for it too: the
 * next row that draws the picture makes it) and reported, and the run goes on. A row that was converted or
 * removed since the plan was made, whose name was taken or one of whose graphics was deleted, fails by that;
 * the next run reads the rows afresh.
 */
export async function applyClubConversion(db: PrismaClient, plan: ClubConversionPlan): Promise<Pick<ClubConversionRun, "failed" | "written">> {
  const out: Pick<ClubConversionRun, "failed" | "written"> = { failed: [], written: { templates: 0, graphics: 0 } };
  // The club copy made of each event graphic, once its transaction is in.
  const copyOf = new Map<number, number>();
  for (const row of plan.rows) {
    if (row.form !== "convert") continue;
    try {
      const made = await db.$transaction(async (tx) => {
        // The old row is held against a removal until the twin is in: a delete of it waits, one under way is waited for.
        const held = await tx.$queryRaw<{ id: bigint }[]>`SELECT "id" FROM "oxygen"."club_map_templates" WHERE "id" = ${row.id} FOR KEY SHARE`;
        if (held.length === 0) throw new Error("the old template was removed since the run began");
        if (await tx.clubPageTemplate.findUnique({ where: { legacyId: row.id }, select: { id: true } })) throw new Error("the old template was converted since the run began");
        if (await tx.clubPageTemplate.findUnique({ where: { name: row.newName! }, select: { id: true } })) throw new Error(`the name "${row.newName}" was taken since the run began`);
        const fresh = new Map<number, number>();
        for (const image of row.images!) {
          if (image.to !== "copy" || copyOf.has(image.of) || fresh.has(image.of)) continue;
          const source = await tx.graphic.findUnique({ where: { id: BigInt(image.of) }, select: { name: true, mime: true, data: true, sizeBytes: true, widthPx: true, heightPx: true } });
          if (!source) throw new Error(`graphic ${image.of} was deleted since the run began`);
          const copy = await tx.graphic.create({ data: { eventId: null, ...source }, select: { id: true } });
          fresh.set(image.of, Number(copy.id));
        }
        const copies = new Map([...copyOf, ...fresh]);
        const objects = convertedObjects(row.template!, row.images!, copies);
        // Every club graphic the template names is still there: one the plan counted on, or a copy an earlier row made.
        const club = templateGraphicIds({ objects });
        const there = new Set((await tx.graphic.findMany({ where: { id: { in: club.map((id) => BigInt(id)) }, eventId: null }, select: { id: true } })).map((g) => Number(g.id)));
        const lost = club.find((id) => !there.has(id));
        if (lost !== undefined) throw new Error(`club graphic ${lost} was deleted since the run began`);
        const payload = pageTemplateSchema.parse({ ...row.template!, objects });
        await tx.clubPageTemplate.create({ data: { name: row.newName!, payload: json(payload), legacyId: row.id, createdBy: row.uploadedBy ?? null } });
        return fresh;
      }, ROW_TX);
      for (const [from, to] of made) copyOf.set(from, to);
      out.written.templates++;
      out.written.graphics += made.size;
    } catch (error) {
      out.failed.push({ id: row.id, name: row.name, error: failure(error) });
    }
  }
  return out;
}

/**
 * Converts the club's old templates, or says what it would do (the dry run is the plan, not carried out).
 * Running it again converts nothing twice: a row that has a twin is not read.
 */
export async function convertLegacyClubTemplates(db: PrismaClient, opts: ClubConversionOptions): Promise<ClubConversionRun> {
  const plan = planClubConversion(await readClubConversion(db, opts.ids ?? null));
  const unreadable = plan.rows.filter((p) => p.form === "unreadable").length;
  if (opts.dryRun) return { dryRun: true, plan, unreadable, failed: [], written: { templates: 0, graphics: 0 } };
  return { dryRun: false, plan, unreadable, ...(await applyClubConversion(db, plan)) };
}

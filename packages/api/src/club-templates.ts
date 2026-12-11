/**
 * The club's page template library (slice K, K8a; docs/course-layout.md §9): the rows of
 * `club_page_templates`, the old `club_map_templates` rows read as page templates, and the built-ins, as one
 * list; and the rule that a stored template's images are club graphics.
 *
 * The tables are the club's, not an event's, so every read and write here takes the unscoped client.
 */
import {
  builtinTemplateItems,
  BUILTIN_PAGE_TEMPLATES,
  pageTemplateOfLegacy,
  pageTemplatePaperKey,
  pageTemplateSchema,
  type ClubTemplateItem,
  type PageTemplate,
  type TemplateRef,
} from "@oxygen/shared";
import { z } from "zod";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";

type Db = PrismaClient | Prisma.TransactionClient;

/** Postgres stores no NUL in text or JSONB: refused as bad input, not answered as a server error. */
const NUL = "\u0000";
const hasNul = (v: unknown): boolean =>
  typeof v === "string" ? v.includes(NUL) : Array.isArray(v) ? v.some(hasNul) : v !== null && typeof v === "object" ? Object.values(v).some(hasNul) : false;
/** The longest name a template of the library has. */
export const MAX_TEMPLATE_NAME = 120;
export const templateNameSchema = z.string().trim().min(1).max(MAX_TEMPLATE_NAME).refine((n) => !n.includes(NUL), { message: "A name holds no NUL character" });
/** More objects than any page holds. */
const MAX_TEMPLATE_OBJECTS = 500;
/** The stored payload's size as JSON text: the list answers every payload whole to every caller. */
const MAX_TEMPLATE_CHARS = 1_000_000;
/** A template as the library stores one: the payload with the bounds above. */
export const storedTemplateSchema = pageTemplateSchema
  .refine((t) => t.objects.length <= MAX_TEMPLATE_OBJECTS, { message: `A template holds at most ${MAX_TEMPLATE_OBJECTS} objects` })
  .superRefine((t, ctx) => {
    const text = JSON.stringify(t);
    if (text.length > MAX_TEMPLATE_CHARS) ctx.addIssue({ code: "custom", message: "The template is too large" });
    if (hasNul(t)) ctx.addIssue({ code: "custom", message: "A template holds no NUL character" });
  });

const warned = new Set<string>();
/** Once per row and process: a stored payload that does not parse is left out of the list, not guessed at. */
function warnUnreadable(table: string, id: string): void {
  const key = `${table}:${id}`;
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[club templates] ${table} ${id}: the payload does not parse; the row is not listed`);
}

/** A row of `club_page_templates` as a list item, or null when its payload does not parse. */
export function clubTemplateItem(row: { id: string; name: string; payload: unknown; updatedAt: Date }): ClubTemplateItem | null {
  const template = pageTemplateSchema.safeParse(row.payload);
  if (!template.success) {
    warnUnreadable("club_page_templates", row.id);
    return null;
  }
  return { ref: { source: "club", id: row.id }, name: row.name, paper: pageTemplatePaperKey(template.data), template: template.data, updatedAt: row.updatedAt.toISOString() };
}

/** An old `club_map_templates` row as a list item, or null when it does not read as a page template. */
function legacyTemplateItem(row: { id: bigint; name: string; payload: unknown; updatedAt: Date }): ClubTemplateItem | null {
  const template = pageTemplateOfLegacy(row.payload);
  if (!template) {
    warnUnreadable("club_map_templates", String(row.id));
    return null;
  }
  return { ref: { source: "legacy", id: String(row.id) }, name: row.name, paper: pageTemplatePaperKey(template), template, updatedAt: row.updatedAt.toISOString() };
}

/** The old rows a converted row stands for (`legacy_id`): they are shown once, as the converted row. */
async function convertedLegacyIds(db: Db): Promise<bigint[]> {
  const rows = await db.clubPageTemplate.findMany({ where: { legacyId: { not: null } }, select: { legacyId: true } });
  return rows.map((r) => r.legacyId!);
}

/**
 * The library: the club's rows by name, then the old rows that read as a template and have no converted
 * twin, by name, then the built-ins. Payloads whole: a gallery previews a template on the page.
 */
export async function listClubTemplates(db: Db): Promise<ClubTemplateItem[]> {
  const [rows, converted] = await Promise.all([
    db.clubPageTemplate.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }] }),
    convertedLegacyIds(db),
  ]);
  const old = await db.clubMapTemplate.findMany({ where: { id: { notIn: converted } }, orderBy: [{ name: "asc" }, { id: "asc" }] });
  const present = <T>(v: T | null): v is T => v !== null;
  return [...rows.map(clubTemplateItem).filter(present), ...old.map(legacyTemplateItem).filter(present), ...builtinTemplateItems()];
}

/**
 * The template a reference names, or null: a club row that parses, an old row that reads as a template and
 * has no converted twin (the twin is the template then), or a built-in.
 */
export async function findClubTemplate(db: Db, ref: TemplateRef): Promise<ClubTemplateItem | null> {
  if (ref.source === "builtin") return builtinTemplateItems()[BUILTIN_PAGE_TEMPLATES.findIndex((b) => b.id === ref.id)] ?? null;
  if (ref.source === "club") {
    const row = await db.clubPageTemplate.findUnique({ where: { id: ref.id } });
    return row ? clubTemplateItem(row) : null;
  }
  const id = BigInt(ref.id);
  const [row, twin] = await Promise.all([
    db.clubMapTemplate.findUnique({ where: { id } }),
    db.clubPageTemplate.findUnique({ where: { legacyId: id }, select: { id: true } }),
  ]);
  return row && !twin ? legacyTemplateItem(row) : null;
}

/** The graphic ids a template's images name, each once. */
export function templateGraphicIds(template: Pick<PageTemplate, "objects">): number[] {
  return [...new Set(template.objects.flatMap((o) => (o.kind === "image" ? [o.graphicId] : [])))];
}

/**
 * Of the given graphic ids, those that are not club graphics: an event's, or none at all. A stored template
 * names club graphics only (`graphics.event_id IS NULL`): it is loaded into other events, which cannot read
 * another event's graphic.
 */
export async function notClubGraphics(db: Db, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const club = await db.graphic.findMany({ where: { id: { in: ids.map((id) => BigInt(id)) }, eventId: null }, select: { id: true } });
  const ok = new Set(club.map((g) => Number(g.id)));
  return ids.filter((id) => !ok.has(id));
}

/**
 * Of the given graphic ids, those an event's map may draw: the club's and the event's own. What a template
 * loaded into that event keeps (K8b): an image of another event's graphic, or of one that is gone, is left out.
 */
export async function graphicsOfEvent(db: Db, ids: number[], eventId: bigint): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const rows = await db.graphic.findMany({ where: { id: { in: ids.map((id) => BigInt(id)) }, OR: [{ eventId }, { eventId: null }] }, select: { id: true } });
  return new Set(rows.map((g) => Number(g.id)));
}

/**
 * The club graphic for each of an event's page images (K8b, "Saving a map as a template"): a club graphic
 * is itself; one of `eventId`'s graphics is copied into the club's, or stands for a club graphic with the same
 * bytes when there is one (saving twice makes one copy). An id that is neither (another event's, or gone) is
 * not in the answer. `promoted` counts the copies made. Only the named event's graphics are ever copied: the
 * caller holds `courses.edit` on it.
 */
export async function promoteGraphics(db: Db, ids: number[], eventId: bigint): Promise<{ ids: Map<number, number>; promoted: number }> {
  const out = new Map<number, number>();
  let promoted = 0;
  if (ids.length === 0) return { ids: out, promoted };
  const rows = await db.graphic.findMany({
    where: { id: { in: ids.map((id) => BigInt(id)) }, OR: [{ eventId }, { eventId: null }] },
    select: { id: true, eventId: true, name: true, mime: true, sizeBytes: true, widthPx: true, heightPx: true },
    orderBy: { id: "asc" },
  });
  for (const row of rows) {
    if (row.eventId === null) {
      out.set(Number(row.id), Number(row.id));
      continue;
    }
    const source = await db.graphic.findUnique({ where: { id: row.id }, select: { data: true } });
    if (!source) continue;
    const bytes = Buffer.from(source.data);
    const sameSize = await db.graphic.findMany({ where: { eventId: null, mime: row.mime, sizeBytes: row.sizeBytes }, select: { id: true, data: true }, orderBy: { id: "asc" } });
    const twin = sameSize.find((g) => Buffer.from(g.data).equals(bytes));
    if (twin) {
      out.set(Number(row.id), Number(twin.id));
      continue;
    }
    const made = await db.graphic.create({
      data: { eventId: null, name: row.name, mime: row.mime, data: source.data, sizeBytes: row.sizeBytes, widthPx: row.widthPx, heightPx: row.heightPx },
      select: { id: true },
    });
    out.set(Number(row.id), Number(made.id));
    promoted += 1;
  }
  return { ids: out, promoted };
}

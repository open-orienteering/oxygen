/**
 * The club's Map templates page, pure (docs/course-layout.md §9 "The club's page"; slice K row K10a): how
 * `clubTemplate.list` is grouped by paper, what the page offers on a card, what a template holds, a copy's
 * first name and a club graphic's thumbnail. With them the names Layout mode's gallery shares with the page
 * (a template's key, a built-in's name, a paper's label, a taken name), which the gallery re-exports.
 */

import type { BuiltinTemplateId, ClubTemplateItem, PageTemplate, PaperOrientation, PaperSize, TemplateRef } from "@oxygen/shared";
import { versionConflictOfError } from "./version-book";

/** A template's key in a list: where it is from and its id (a built-in's id, an old row's number and a uuid never collide). */
export const refKey = (ref: TemplateRef): string => `${ref.source}:${ref.id}`;

export const sameRef = (a: TemplateRef | null, b: TemplateRef | null): boolean => a !== null && b !== null && refKey(a) === refKey(b);

/** A built-in's name: a translation by its id (Q7), in the `editor` namespace. The server's English name is for the API's readers. */
export const builtinNameKey = (id: BuiltinTemplateId) => `layoutTemplateBuiltin_${id}` as const;

/** A paper key (`paperKeyOf`: `A4-portrait`, `custom210x297-portrait`) as a panel names a paper: its size (`A4`, `210×297 mm`) and its orientation. */
export function paperOfKey(key: string): { size: string; orientation: "portrait" | "landscape" } {
  const at = key.lastIndexOf("-");
  const paper = at < 0 ? key : key.slice(0, at);
  const custom = /^custom(\d+)x(\d+)$/.exec(paper);
  return { size: custom ? `${custom[1]}×${custom[2]} mm` : paper, orientation: key.endsWith("-landscape") ? "landscape" : "portrait" };
}

/**
 * A write refused because the club has a template of that name (`CONFLICT` from `layout.saveAsTemplate` and
 * from the library's own writes, course-layout.md §9). A stale token is a `CONFLICT` too, with a version payload: not this.
 */
export function isNameTaken(error: unknown): boolean {
  const code = (error as { data?: { code?: unknown } | null } | null)?.data?.code;
  return code === "CONFLICT" && versionConflictOfError(error) === null;
}

/** A name's bound in the library (`templateNameSchema`). */
export const TEMPLATE_NAME_MAX = 120;

/** The templates on one paper: the club's (its rows and the old ones not converted) and the built-ins ("Oxygen"). */
export interface LibraryGroup {
  /** The paper's key (`A4-portrait`). */
  paper: string;
  club: ClubTemplateItem[];
  builtin: ClubTemplateItem[];
}

const SIZE_ORDER = ["A4", "A3", "A5"];

/** Where a paper sorts: the common sizes first, then custom sizes by width and height; portrait before landscape. */
function paperRank(key: string): [number, number, number, number] {
  const at = key.lastIndexOf("-");
  const size = at < 0 ? key : key.slice(0, at);
  const landscape = key.endsWith("-landscape") ? 1 : 0;
  const standard = SIZE_ORDER.indexOf(size);
  if (standard >= 0) return [standard, 0, 0, landscape];
  const custom = /^custom(\d+)x(\d+)$/.exec(size);
  return [SIZE_ORDER.length, custom ? Number(custom[1]) : Infinity, custom ? Number(custom[2]) : Infinity, landscape];
}

function byPaper(a: string, b: string): number {
  const ra = paperRank(a), rb = paperRank(b);
  for (let i = 0; i < ra.length; i += 1) if (ra[i] !== rb[i]) return ra[i] - rb[i];
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * `clubTemplate.list` as the page shows it: one group per paper that has a template. In a group the club's
 * rows keep the list's order (by name), an old template of the same name stands beside its club row, the other
 * old templates follow, and the built-ins are apart.
 */
export function libraryGroupsOf(items: readonly ClubTemplateItem[]): LibraryGroup[] {
  const papers = [...new Set(items.map((i) => i.paper))].sort(byPaper);
  return papers.map((paper) => {
    const of = items.filter((i) => i.paper === paper);
    const old = of.filter((i) => i.ref.source === "legacy");
    const beside = new Set<ClubTemplateItem>();
    const club: ClubTemplateItem[] = [];
    for (const row of of.filter((i) => i.ref.source === "club")) {
      club.push(row);
      for (const twin of old.filter((o) => o.name === row.name)) {
        club.push(twin);
        beside.add(twin);
      }
    }
    return { paper, club: [...club, ...old.filter((o) => !beside.has(o))], builtin: of.filter((i) => i.ref.source === "builtin") };
  });
}

/**
 * What the page offers on a card, by where the template is from: the library renames a club row only
 * (`clubTemplate.update`), removes a club row or an old template, and copies anything.
 */
export function libraryOffers(ref: TemplateRef): { rename: boolean; duplicate: boolean; remove: boolean; edit: boolean } {
  return { rename: ref.source === "club", duplicate: true, remove: ref.source !== "builtin", edit: ref.source === "club" };
}

/** The papers *New* offers (K10b): the sizes a club prints on. A custom size comes from a map, with *Save as template*. */
export const NEW_TEMPLATE_PAPERS = ["A4", "A3", "A5"] as const satisfies readonly PaperSize[];
export type NewTemplatePaper = (typeof NEW_TEMPLATE_PAPERS)[number];

/** A new template as the page makes it (K10b): the paper, no object, nothing placed. It is filled on a map (*Edit on a map*). */
export function blankTemplateOf(paper: NewTemplatePaper, orientation: PaperOrientation): PageTemplate {
  return { paper, orientation, objects: [] };
}

/** An event as *New* and *Edit on a map* offer it. */
export interface EventChoice {
  nameId: string;
  name: string;
  /** `competition.list`'s date: a day, or a day with a time. */
  date: string;
}

/**
 * The events a template can be edited on (K10b), newest first (events of one day in the list's order), and the
 * one the form starts on: the next to come (`today` as `YYYY-MM-DD`; today counts), else the latest. Null
 * without events. Every event of `competition.list` is offered: the list does not say whose courses a member
 * may edit, and Layout mode says so where they may not.
 */
export function eventChoicesOf<E extends EventChoice>(events: readonly E[], today: string): { events: E[]; initial: string | null } {
  const day = (e: EventChoice) => e.date.slice(0, 10);
  const sorted = events.map((e, i) => ({ e, i })).sort((a, b) => (day(a.e) < day(b.e) ? 1 : day(a.e) > day(b.e) ? -1 : a.i - b.i)).map((x) => x.e);
  const coming = sorted.filter((e) => day(e) >= today);
  const initial = coming.length > 0 ? coming[coming.length - 1] : sorted[0];
  // Of several events on the day that comes next, the first in the list.
  const first = initial ? sorted.find((e) => day(e) === day(initial)) : undefined;
  return { events: sorted, initial: first?.nameId ?? null };
}

export interface TemplateHolds {
  objects: number;
  pictures: number;
  /** Pictures whose club graphic is gone: drawn as a crossed box, left out by a load. Null until the club's graphics are read. */
  missing: number | null;
  /** The template places the control description. */
  block: boolean;
  /** The template places the map frame. */
  frame: boolean;
  /** The template's margin, mm, or null when it sets none. */
  marginMm: number | null;
}

/** What the panel says a template holds. `graphics`: the club's graphics by id (`clubTemplate.graphics`), null while not read. */
export function templateHolds(template: PageTemplate, graphics: ReadonlyMap<number, string> | null): TemplateHolds {
  const pictures = template.objects.filter((o) => o.kind === "image");
  return {
    objects: template.objects.length,
    pictures: pictures.length,
    missing: graphics === null ? null : pictures.filter((o) => !graphics.has(o.graphicId)).length,
    block: template.description !== undefined,
    frame: template.mapFrame !== undefined,
    marginMm: template.printMarginMm ?? null,
  };
}

/**
 * The name a copy starts with: the template's name and the word for a copy, numbered from 2 when the club has
 * that name (`taken`: the names of `clubTemplate.list`'s club rows). Within the library's bound by shortening the name.
 */
export function copyNameOf(name: string, copyWord: string, taken: readonly string[]): string {
  const held = new Set(taken);
  for (let n = 1; ; n += 1) {
    const tail = n === 1 ? ` ${copyWord}` : ` ${copyWord} ${n}`;
    const candidate = `${name.slice(0, Math.max(1, TEMPLATE_NAME_MAX - tail.length)).trimEnd()}${tail}`;
    if (!held.has(candidate)) return candidate;
  }
}

/** A club graphic's thumbnail with no event named, keyed by the bytes' version: the answer is cached as immutable. */
export function clubGraphicThumbUrl(id: number, version: string): string {
  return `/api/club/graphics/${id}/thumb.png?v=${encodeURIComponent(version)}`;
}

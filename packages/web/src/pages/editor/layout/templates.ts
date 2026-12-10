/**
 * Layout mode's template gallery (docs/course-layout.md §9 "In Layout mode"; slice K row K9a), pure: how the
 * club's templates are listed for a page, what a load onto the shown map will write (said before it is sent),
 * and the page it would leave, drawn before anything is written.
 *
 * Nothing here decides what a load does: `applyPageTemplate` and `sameLayoutOfParts` are the functions
 * `layout.loadTemplate` runs, so the preview and the summary cannot drift from the write.
 */

import {
  applyPageTemplate,
  pageObjectInScope,
  paperKeyOf,
  sameLayoutOfParts,
  type BuiltinTemplateId,
  type ClubTemplateItem,
  type CourseMapLayoutInput,
  type SharedPageObject,
  type TemplateRef,
} from "@oxygen/shared";
import { versionConflictOfError } from "../../../lib/version-book";
import type { LayoutSnapshot } from "./model";

/** A template's key in a list: where it is from and its id (a built-in's id, an old row's number and a uuid never collide). */
export const refKey = (ref: TemplateRef): string => `${ref.source}:${ref.id}`;

export const sameRef = (a: TemplateRef | null, b: TemplateRef | null): boolean => a !== null && b !== null && refKey(a) === refKey(b);

/** A built-in's name: a translation by its id (Q7). The server's English name is for the API's readers. */
export const builtinNameKey = (id: BuiltinTemplateId) => `layoutTemplateBuiltin_${id}` as const;

/** A paper key (`paperKeyOf`: `A4-portrait`, `custom210x297-portrait`) as a panel names a paper: its size (`A4`, `210×297 mm`) and its orientation. */
export function paperOfKey(key: string): { size: string; orientation: "portrait" | "landscape" } {
  const at = key.lastIndexOf("-");
  const paper = at < 0 ? key : key.slice(0, at);
  const custom = /^custom(\d+)x(\d+)$/.exec(paper);
  return { size: custom ? `${custom[1]}×${custom[2]} mm` : paper, orientation: key.endsWith("-landscape") ? "landscape" : "portrait" };
}

/** The club's templates (its library's rows and the old ones not converted yet) and the built-ins ("Oxygen"), each in the list's order. */
export interface GalleryGroup {
  club: ClubTemplateItem[];
  builtin: ClubTemplateItem[];
}

export interface GalleryGroups {
  /** The templates on the page's paper: loading one keeps the paper. */
  here: GalleryGroup;
  /** Every other template: loading one changes the paper (Q2), so they wait behind one disclosure. */
  other: GalleryGroup;
  otherCount: number;
}

/** `clubTemplate.list` as the gallery shows it on a page of paper `pagePaper` (`paperKeyOf`). */
export function galleryGroupsOf(items: readonly ClubTemplateItem[], pagePaper: string): GalleryGroups {
  const group = (of: readonly ClubTemplateItem[]): GalleryGroup => ({
    club: of.filter((i) => i.ref.source !== "builtin"),
    builtin: of.filter((i) => i.ref.source === "builtin"),
  });
  const other = items.filter((i) => i.paper !== pagePaper);
  return { here: group(items.filter((i) => i.paper === pagePaper)), other: group(other), otherCount: other.length };
}

/** A map of `courseMap.list` as the summary reads it. */
export interface LoadMapRow {
  seq: number;
  name: string;
  kind: string;
  /** The course's public id (seq). */
  courseId: number | null;
  class: { seq: number } | null;
  sortOrder: number;
  sectionIndex: number;
  /** Null for a map with nothing to print on. */
  resolved: { document: { paper: string; orientation: string; paperWidthMm?: number | null; paperHeightMm?: number | null; objects: readonly unknown[] } } | null;
}

export interface LoadSummary {
  /**
   * The maps the load writes: the shown map, then the same layout of each of its course's other parts, by part
   * (Q10). `paper`: the paper the map is on now; `objects`: how many objects of its own it holds.
   */
  writes: { seq: number; name: string; paper: string; leavesPaper: boolean; objects: number }[];
  /**
   * The course's parts the load leaves alone: a part that has no such layout (no map), or whose map has nothing
   * to print on. `part`: the part's index, from 0.
   */
  left: { part: number; seq: number | null; name: string | null }[];
  /** A written map is on another paper than the template's: the load must be confirmed (Q2). */
  changesPaper: boolean;
  /** A written map holds objects of its own: Add or Replace is a question (Q5). */
  replaces: boolean;
  /** The shared page objects the written maps draw after the load: on the template's paper, in a written map's scope. */
  sharedKept: number;
  /** The template's pictures the event cannot draw (another event's, or deleted since): left out. */
  skippedImages: number;
}

/** A template's pictures the event may draw are the event's and the club's (`graphics.list`); null while that is not read. */
const usableObjects = (item: ClubTemplateItem, graphics: ReadonlySet<number> | null) =>
  graphics === null ? item.template.objects : item.template.objects.filter((o) => o.kind !== "image" || graphics.has(o.graphicId));

/**
 * What *Use on this map* will do, by the server's own rules. The shown map is read from the page (`named`: its
 * snapshot's paper and objects, which may be ahead of the list); its parts from `maps` (`courseMap.list`).
 * `shared`: the event's shared page objects as this client last wrote them (`sharedListed`).
 */
export function loadSummaryOf(input: {
  item: ClubTemplateItem;
  named: { seq: number; paper: string; objects: number };
  maps: readonly LoadMapRow[];
  shared: readonly SharedPageObject[];
  graphics: ReadonlySet<number> | null;
}): LoadSummary {
  const { item, named, maps } = input;
  const row = maps.find((m) => m.seq === named.seq) ?? null;
  const ofCourse = row && row.kind === "course" && row.courseId !== null && !row.class ? maps.filter((m) => m.kind === "course" && m.courseId === row.courseId && !m.class) : [];
  const parts = row ? sameLayoutOfParts(ofCourse, row) : [];
  const writes: LoadSummary["writes"] = [{ seq: named.seq, name: row?.name ?? "", paper: named.paper, leavesPaper: named.paper !== item.paper, objects: named.objects }];
  const left: LoadSummary["left"] = [];
  const otherParts = [...new Set(ofCourse.map((m) => m.sectionIndex))].filter((index) => index !== row?.sectionIndex).sort((a, b) => a - b);
  for (const part of otherParts) {
    const m = parts.find((p) => p.sectionIndex === part) ?? null;
    if (!m) left.push({ part, seq: null, name: null });
    else if (!m.resolved) left.push({ part, seq: m.seq, name: m.name });
    else {
      const paper = paperKeyOf(m.resolved.document);
      writes.push({ seq: m.seq, name: m.name, paper, leavesPaper: paper !== item.paper, objects: m.resolved.document.objects.length });
    }
  }
  const written = new Set(writes.map((w) => w.seq));
  const scopes = maps.filter((m) => written.has(m.seq)).map((m) => ({ kind: m.kind, courseId: m.courseId, classId: m.class?.seq ?? null }));
  return {
    writes,
    left,
    changesPaper: writes.some((w) => w.leavesPaper),
    replaces: writes.some((w) => w.objects > 0),
    sharedKept: input.shared.filter((o) => o.paper === item.paper && scopes.some((s) => pageObjectInScope(o.scope, s))).length,
    skippedImages: item.template.objects.length - usableObjects(item, input.graphics).length,
  };
}

/**
 * The page as a load of `item` onto the shown map would leave it: `applyPageTemplate`, the server's function, on
 * the snapshot, with the template's objects among the map's own. Nothing is written; the ids are placeholders
 * (the load makes its own), stable so that a redraw is the same page, unless `newId` gives each object one of
 * its own (the page shown between a load's reply and the read that has the stored ids). An older map is shown as
 * a map with its own layout, which is what the load makes it.
 */
export function previewOf(stored: LayoutSnapshot, item: ClubTemplateItem, mode: "add" | "replace", graphics: ReadonlySet<number> | null, newId?: () => string): LayoutSnapshot {
  let n = 0;
  const applied = applyPageTemplate(stored.layout, { ...item.template, objects: usableObjects(item, graphics) }, { mode, place: "own", newId: newId ?? (() => `preview-${n++}`) });
  const { appearance: _sizes, ...layout } = applied.layout;
  return { ...stored, layout: layout as CourseMapLayoutInput, older: null };
}

/**
 * A save refused because the club has a template of that name (`CONFLICT` from `layout.saveAsTemplate`,
 * course-layout.md §9 "Saving a map as a template"). A stale token is a `CONFLICT` too, with a version payload: not this.
 */
export function isNameTaken(error: unknown): boolean {
  const code = (error as { data?: { code?: unknown } | null } | null)?.data?.code;
  return code === "CONFLICT" && versionConflictOfError(error) === null;
}

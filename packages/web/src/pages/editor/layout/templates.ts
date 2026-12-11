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
  type ClubTemplateItem,
  type CourseMapLayoutInput,
  type SharedPageObject,
} from "@oxygen/shared";
import type { LayoutSnapshot } from "./model";

import { usableObjects, type LoadMapRow } from "../../../lib/template-load";

// Shared with the club's Map templates page (K10a), which lives outside the editor.
export { builtinNameKey, isNameTaken, paperOfKey, refKey, sameRef } from "../../../lib/template-library";
// Shared with the Courses page's *Load template…* (K15a), which has no shown map.
export { coursesSummaryOf, type CoursesSummary, type LoadMapRow } from "../../../lib/template-load";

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
 * The page as a load of `item` onto all courses would leave the shown map: `applyPageTemplate`, the server's
 * function, with the template's objects placed as a shared set, so the map's layout gets none of them (Add keeps
 * its own objects, Replace empties them), and the shared rows the page would then draw: under Add the ones it
 * draws now (`drawn`) and the template's on top, under Replace the template's alone (every shared object a course's
 * map draws names a course, so all of them leave). The new rows are placeholders (negative ids, `preview-<n>`
 * object ids), stable so that a redraw is the same page; the load makes its own.
 */
export function previewOnCoursesOf(stored: LayoutSnapshot, item: ClubTemplateItem, mode: "add" | "replace", graphics: ReadonlySet<number> | null, drawn: readonly SharedPageObject[]): { snap: LayoutSnapshot; shared: SharedPageObject[] } {
  const usable = usableObjects(item, graphics);
  let n = 0;
  const applied = applyPageTemplate(stored.layout, { ...item.template, objects: usable }, { mode, place: "shared", newId: () => `preview-${n++}` });
  const { appearance: _sizes, ...layout } = applied.layout;
  const kept = mode === "add" ? drawn : [];
  const top = kept.reduce((z, r) => Math.max(z, r.z), -1) + 1;
  const made = applied.placed.map((object, i): SharedPageObject => ({ id: -(i + 1), object, scope: { courses: "all" }, paper: item.paper, z: top + i, version: "0" }));
  return { snap: { ...stored, layout: layout as CourseMapLayoutInput, older: null }, shared: [...kept, ...made] };
}

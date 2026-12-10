/**
 * Layout mode's Maps list (docs/course-layout.md §2 "The Maps list", "What
 * is shown"; K1; research 11-layout-model §1 issues 1, 2 and 4): the one
 * list of everything Layout can show, built from `courseMap.list` and the
 * course list, and the one rule for which of its entries is shown. Pure.
 */

import { frozenKindOf } from "@oxygen/shared";
import { defaultSheetFor } from "./frame-fit";

/** A `courseMap.list` row as the list reads it. */
export interface MapsRow {
  seq: number;
  name: string;
  kind: string;
  /** The sheet's course (seq); null for the event's maps. */
  courseId: number | null;
  class: { seq: number } | null;
  templateId: number | null;
  sortOrder: number;
  setter: { index: number } | null;
}

/** A `course.list` row as the list reads it. */
export interface MapsCourse {
  id: number;
  name: string;
  /** A materialised (pre-F8) variant's root; null or absent for a root or plain course. */
  parentCourseId?: number | null;
}

export type MapsEntryKind = "course" | "sheet" | "class" | "variant" | "all-controls" | "setter" | "other";
export type MapsGroupId = "courses" | "event" | "setter" | "other";

export interface MapsEntry {
  /** `course:<course seq>` and `all-controls` stay while their sheet is created or deleted; every other row is `sheet:<seq>`. */
  key: string;
  kind: MapsEntryKind;
  /** The sheet (seq); null while the entry has none (a course without a sheet, All controls before it is created). */
  sheet: number | null;
  /** The entry's course (a variant course's sheet: its root's seq); null for the event's maps. */
  course: number | null;
  /** The course's name (a course's entry) or the row's stored name; null where the list has its own words (All controls, the event's Setter n). */
  label: string | null;
  /** The event's setter maps: the n of "Setter n". */
  setterIndex: number | null;
  /** The sheet has no template: nothing to show until *Create sheet* gives it one. */
  noLayout: boolean;
  /**
   * A frozen row (`isFrozenMapRow`): an old class row (K14, docs/course-layout.md §6 "Old class rows") or an old
   * setter map of one course (K11, §8). Shown and printed, never changed.
   */
  frozen: boolean;
  /** The frozen row is an old setter map of one course (K11). */
  oldSetter: boolean;
  children: MapsEntry[];
}

export interface MapsGroup {
  id: MapsGroupId;
  entries: MapsEntry[];
}

/** What was picked: the entry and the course it was picked under (its own, or for a map without one the course selected then). */
export interface MapsPick {
  key: string;
  course: number | null;
}

/** The preference that shows the list (`localStorage`, JSON boolean, open by default; never in the URL). */
export const MAPS_LIST_KEY = "oxygen.editor.mapsList";
/** The list's DOM id (`aria-controls` of the top bar's Maps toggle). */
export const MAPS_LIST_ID = "editor-maps-list";

export const ALL_CONTROLS_KEY = "all-controls";
export const courseKey = (courseId: number) => `course:${courseId}`;
const sheetKey = (seq: number) => `sheet:${seq}`;

const byOrder = (a: MapsRow, b: MapsRow) => a.sortOrder - b.sortOrder || a.seq - b.seq;

function rowEntry(row: MapsRow, kind: MapsEntryKind, course: number | null, over: Partial<MapsEntry> = {}): MapsEntry {
  const frozen = frozenKindOf({ kind: row.kind, courseId: row.courseId, classId: row.class?.seq ?? null });
  return {
    key: sheetKey(row.seq), kind, sheet: row.seq, course, label: row.name, setterIndex: null, noLayout: row.templateId === null,
    frozen: frozen !== null, oldSetter: frozen === "setter", children: [], ...over,
  };
}

/**
 * The tag beside an entry's name (the list's `maps*` strings): no map yet, an old class row (K14) or an old
 * setter map of one course (K11), each named as one even when its template is gone, since *Delete* is all that
 * is left for it, a sheet without a layout.
 */
export function mapsEntryTag(e: Pick<MapsEntry, "sheet" | "noLayout" | "frozen" | "oldSetter">): "noMap" | "oldClass" | "oldSetter" | "noLayout" | null {
  if (e.sheet === null) return "noMap";
  if (e.frozen) return e.oldSetter ? "oldSetter" : "oldClass";
  return e.noLayout ? "noLayout" : null;
}

/**
 * The list's groups: Courses (every root or plain course in the given order, its other sheets nested), Whole event
 * (All controls, always), Setter maps (always, also without setter sheets: it is where they are made, K11; the
 * event's, then the old ones of a course), Other maps (rows nothing else took; none when empty). Every row is in
 * exactly one entry.
 */
export function mapsListOf(rows: readonly MapsRow[], courses: readonly MapsCourse[]): MapsGroup[] {
  const taken = new Set<number>();
  const take = (r: MapsRow) => { taken.add(r.seq); return r; };
  const roots = courses.filter((c) => c.parentCourseId == null);
  const rootIds = new Set(roots.map((c) => c.id));
  /** A course's root (itself for a root); undefined for a course the list does not have. */
  const rootOf = new Map<number, number>();
  for (const c of courses) {
    const root = c.parentCourseId == null ? c.id : c.parentCourseId;
    if (rootIds.has(root)) rootOf.set(c.id, root);
  }

  const courseEntries = roots.map((c): MapsEntry => {
    const mine = rows.filter((r) => r.kind === "course" && r.courseId !== null && rootOf.get(r.courseId) === c.id);
    const own = mine.filter((r) => r.courseId === c.id && r.class === null).sort(byOrder);
    const first = defaultSheetFor(rows, { view: "course", courseId: c.id });
    const primary = own.find((r) => r.seq === first) ?? own[0] ?? null;
    if (primary) take(primary);
    const children = [
      ...own.filter((r) => r !== primary).map((r) => rowEntry(take(r), "sheet", c.id)),
      ...mine.filter((r) => r.courseId === c.id && r.class !== null).sort(byOrder).map((r) => rowEntry(take(r), "class", c.id)),
      ...mine.filter((r) => r.courseId !== c.id).sort(byOrder).map((r) => rowEntry(take(r), "variant", c.id)),
    ];
    return {
      key: courseKey(c.id), kind: "course", sheet: primary?.seq ?? null, course: c.id, label: c.name, setterIndex: null,
      noLayout: !!primary && primary.templateId === null, frozen: false, oldSetter: false, children,
    };
  });

  const allControls = rows.filter((r) => r.kind === "all_controls").sort(byOrder);
  const firstAll = allControls.find((r) => r.templateId !== null) ?? allControls[0] ?? null;
  if (firstAll) take(firstAll);
  const event: MapsEntry = {
    key: ALL_CONTROLS_KEY, kind: "all-controls", sheet: firstAll?.seq ?? null, course: null, label: null, setterIndex: null,
    noLayout: !!firstAll && firstAll.templateId === null, frozen: false, oldSetter: false, children: [],
  };

  // The event's first, then the old setter maps of one course (K11), by course and setter number.
  const setters = rows
    .filter((r) => r.kind === "setter" && (r.courseId === null || rootOf.has(r.courseId)))
    .sort((a, b) => (a.courseId ?? 0) - (b.courseId ?? 0) || (a.setter?.index ?? 0) - (b.setter?.index ?? 0) || a.seq - b.seq)
    .map((r) => (r.courseId === null
      ? rowEntry(take(r), "setter", null, r.setter ? { label: null, setterIndex: r.setter.index } : {})
      : rowEntry(take(r), "setter", rootOf.get(r.courseId)!)));

  const other = rows.filter((r) => !taken.has(r.seq)).sort(byOrder)
    .map((r) => rowEntry(r, "other", r.courseId !== null ? rootOf.get(r.courseId) ?? null : null));

  return [
    { id: "courses", entries: courseEntries },
    { id: "event", entries: [event] },
    { id: "setter" as const, entries: setters },
    ...(other.length > 0 ? [{ id: "other" as const, entries: other }] : []),
  ];
}

/** Every entry in list order, a course's children after it. */
export function flatEntries(groups: readonly MapsGroup[]): MapsEntry[] {
  return groups.flatMap((g) => g.entries.flatMap((e) => [e, ...e.children]));
}

export function entryOf(groups: readonly MapsGroup[], key: string): MapsEntry | null {
  return flatEntries(groups).find((e) => e.key === key) ?? null;
}

/** The entry that holds a sheet (its seq), null when no entry does. */
export function entryOfSheet(groups: readonly MapsGroup[], seq: number): MapsEntry | null {
  return flatEntries(groups).find((e) => e.sheet === seq) ?? null;
}

/** A pick of `entry` made while `selectedCourseId` is the editor's course. */
export function pickOf(entry: MapsEntry, selectedCourseId: number | null): MapsPick {
  return { key: entry.key, course: entry.course ?? selectedCourseId };
}

/**
 * A pick lapses once the editor's course is no longer the one it was made under: picking another course (Course mode's
 * picker, a list entry) is a pick too, so coming back to the first course shows that course's map, not the older pick.
 */
export function keptPick(pick: MapsPick | null, selectedCourseId: number | null): MapsPick | null {
  return pick && pick.course === selectedCourseId ? pick : null;
}

/**
 * The one rule for what Layout shows (docs/course-layout.md §2 "What is shown"): the picked entry while it is in the
 * list and the editor's course is the one it was picked under; otherwise the selected course's entry; null with no
 * course (or a course the list does not have).
 */
export function shownEntryOf(groups: readonly MapsGroup[], pick: MapsPick | null, selectedCourseId: number | null): MapsEntry | null {
  if (pick && pick.course === selectedCourseId) {
    const picked = entryOf(groups, pick.key);
    if (picked) return picked;
  }
  return selectedCourseId === null ? null : entryOf(groups, courseKey(selectedCourseId));
}

/** The entry the arrow keys, Home and End move the list's focus to from `key` (no wrap); null in an empty list. */
export function stepEntry(groups: readonly MapsGroup[], key: string | null, to: "up" | "down" | "home" | "end"): string | null {
  const keys = flatEntries(groups).map((e) => e.key);
  if (keys.length === 0) return null;
  if (to === "home") return keys[0];
  if (to === "end") return keys[keys.length - 1];
  const at = key === null ? -1 : keys.indexOf(key);
  if (at < 0) return keys[0];
  return keys[Math.max(0, Math.min(keys.length - 1, at + (to === "down" ? 1 : -1)))];
}

/**
 * An entry's name, as the list and the top bar read it: the course's or the stored one; the editor's own words for the
 * event's maps (`t`: the `editor` namespace's).
 */
export function mapsEntryLabel(entry: MapsEntry, t: (key: "mapsSetter" | "viewAll", options?: { n: number }) => string): string {
  if (entry.label !== null) return entry.label;
  if (entry.kind === "setter" && entry.setterIndex !== null) return t("mapsSetter", { n: entry.setterIndex });
  return t("viewAll");
}

/**
 * Whether the shown map prints a course (K2): a setter map — an old one of a course too — and a map without a course print none,
 * so nothing of the editor's course is drawn with them (no highlighted course, checks, scoped course objects); the
 * sites are the sheet's own group (`LayoutRequest.sites`).
 */
export function canvasViewOf(entry: MapsEntry | null): "course" | "all" {
  return entry && (entry.course === null || entry.kind === "setter") ? "all" : "course";
}

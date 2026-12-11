/**
 * Layout mode's shared page objects (docs/course-layout.md §3 "In Layout mode"; slice K row K6a), pure: which
 * rows the page shows while this client's own writes are ahead of its reads, and on which maps an object is drawn.
 *
 * A shared object is a row of its own (`page_objects`, its own token), not part of the map's snapshot
 * (`LayoutSnapshot`): the read (`courseMap.resolveSheet`'s `sharedObjects`) is the base, and what this client
 * wrote since lies over it (`SharedOverlay`) until a read has caught up. The overlay is the editor's, not one
 * map's: another map's cached read from before a write must not bring the old body back.
 */

import { leftOnAnotherPaper, pageObjectInScope, paperKeyOf, type CourseMapObject, type PageObjectScope, type SharedPageObject } from "@oxygen/shared";

export interface SharedOverlay {
  /** The newest reply of this client per row (seq). */
  rows: ReadonlyMap<number, SharedPageObject>;
  /** A gesture's body while its write is in flight, and the gesture's number. */
  pending: ReadonlyMap<number, { object: CourseMapObject; gesture: number }>;
  /** Rows this client removed. */
  removed: ReadonlySet<number>;
  /**
   * Rows this client made (an undone delete) or moved to a page's paper (K7c): the page that was on and when
   * (ms). Shown there until a read taken after that has answered: that read has the row, or somebody deleted it
   * (or moved it away) since.
   */
  added: ReadonlyMap<number, { page: string; at: number }>;
  /**
   * Rows a template load onto every course took off the courses (`layout.loadTemplate`'s `removedShared`, K9b): the
   * token this client knew of each when the load answered. The reply names the rows and not what became of them:
   * one only the courses drew is deleted, one All controls or a setter map draws is kept and names no course. So
   * a row is read with no course in its scope while what the page holds of it is not newer than that token; a
   * read from after the load, or this client's own later write, is believed.
   */
  offCourses: ReadonlyMap<number, string>;
}

export const NO_OVERLAY: SharedOverlay = { rows: new Map(), pending: new Map(), removed: new Set(), added: new Map(), offCourses: new Map() };

const newer = (a: string, b: string) => BigInt(a) > BigInt(b);

/** `row` as the page reads it: with no course in its scope while a load onto all courses took it off them (`offCourses`). */
function afterLoads(row: SharedPageObject, overlay: SharedOverlay): SharedPageObject {
  const at = overlay.offCourses.get(row.id);
  return at === undefined || newer(row.version, at) ? row : { ...row, scope: { ...row.scope, courses: [] } };
}

/**
 * The shared rows page `pageKey` shows, in draw order: the read's, each replaced by this client's reply when that
 * is newer (by token), without the removed ones, with the rows made on this page that a read from before they were
 * made (`readAt`, ms) does not have (by `z`, after the rows of the same `z`: a new row's id sorts last), and a
 * gesture's body over its row. A read from after a row was made is believed: a row it lacks was deleted by
 * somebody else. A row keeps its confirmed token under a pending body: that is the token the body was built on.
 * `map`: the shown map; a row whose scope (as this client last wrote it) no longer names it is not shown.
 * `paper`: the page's paper as the snapshot has it (K7c); a row on another paper (as this client last wrote it, or
 * as the read has it while the page's own paper change is ahead of the read) is not shown: no map draws a shared
 * object of another paper (§3 "Left on another paper").
 */
export function sharedShown(read: readonly SharedPageObject[], overlay: SharedOverlay, pageKey: string, readAt = 0, map?: ScopeMap, paper?: string): SharedPageObject[] {
  const have = new Set(read.map((r) => r.id));
  const rows = read.map((r) => {
    const mine = overlay.rows.get(r.id);
    return afterLoads(mine && newer(mine.version, r.version) ? mine : r, overlay);
  });
  for (const [id, { page, at }] of overlay.added) {
    const made = overlay.rows.get(id);
    if (page !== pageKey || have.has(id) || !made || readAt > at) continue;
    const after = rows.findIndex((r) => r.z > made.z);
    rows.splice(after < 0 ? rows.length : after, 0, afterLoads(made, overlay));
  }
  return rows.flatMap((r) => {
    if (overlay.removed.has(r.id)) return [];
    // This client's own scope change took the map out (K6b): the row leaves the page before the read says so.
    if (map && !pageObjectInScope(r.scope, map)) return [];
    if (paper !== undefined && r.paper !== paper) return [];
    const p = overlay.pending.get(r.id);
    return [p ? { ...r, object: p.object } : r];
  });
}

/** A gesture's body on a row, shown at once. */
export function withPending(o: SharedOverlay, id: number, object: CourseMapObject, gesture: number): SharedOverlay {
  return { ...o, pending: new Map(o.pending).set(id, { object, gesture }) };
}

/** The gesture's write was refused: its body goes, unless a newer gesture's is shown. */
export function withoutPending(o: SharedOverlay, id: number, gesture: number): SharedOverlay {
  const p = o.pending.get(id);
  if (!p || p.gesture > gesture) return o;
  const pending = new Map(o.pending);
  pending.delete(id);
  return { ...o, pending };
}

/** A write's reply: the row as stored; the body of that gesture (or an older one) is no longer pending. */
export function withReply(o: SharedOverlay, row: SharedPageObject, gesture = Number.POSITIVE_INFINITY): SharedOverlay {
  const known = o.rows.get(row.id);
  const rows = known && newer(known.version, row.version) ? o.rows : new Map(o.rows).set(row.id, row);
  return withoutPending({ ...o, rows }, row.id, gesture);
}

export function withRemoved(o: SharedOverlay, id: number): SharedOverlay {
  return withoutPending({ ...o, removed: new Set(o.removed).add(id) }, id, Number.POSITIVE_INFINITY);
}

/**
 * A load onto every course answered: `rows` are the shared rows it took off the courses, each with the token this
 * client knew of it then (a row it never heard of is not named: the read has it). A later load's token stands.
 */
export function withOffCourses(o: SharedOverlay, rows: readonly { id: number; version: string }[]): SharedOverlay {
  if (rows.length === 0) return o;
  const offCourses = new Map(o.offCourses);
  for (const r of rows) {
    const known = offCourses.get(r.id);
    if (known === undefined || newer(r.version, known)) offCourses.set(r.id, r.version);
  }
  let next: SharedOverlay = { ...o, offCourses };
  // A gesture's body on such a row has nothing to land on.
  for (const r of rows) next = withoutPending(next, r.id, Number.POSITIVE_INFINITY);
  return next;
}

/** A row this client made on page `pageKey` (`pageObject.create`'s reply), at `at` (ms). */
export function withAdded(o: SharedOverlay, row: SharedPageObject, pageKey: string, at: number): SharedOverlay {
  return { ...withReply(o, row), added: new Map(o.added).set(row.id, { page: pageKey, at }) };
}

/** The event's shared rows (`pageObject.list`) as this client last wrote them: each replaced by its newer reply, without the removed ones. */
export function sharedListed(list: readonly SharedPageObject[], overlay: SharedOverlay): SharedPageObject[] {
  return list.flatMap((r) => {
    if (overlay.removed.has(r.id)) return [];
    const mine = overlay.rows.get(r.id);
    return [afterLoads(mine && newer(mine.version, r.version) ? mine : r, overlay)];
  });
}

/** A page's paper as a layout names it (`paperKeyOf`'s input). */
export interface PaperOfMap {
  paper: string;
  orientation: string;
  paperWidthMm: number | null;
  paperHeightMm: number | null;
}

/** A map of `courseMap.list` as "Drawn on" reads it. */
export interface DrawnOnRow {
  seq: number;
  name: string;
  kind: string;
  /** The course's public id (seq). */
  courseId: number | null;
  class: { seq: number } | null;
  /** Null for a map with nothing to print on (no layout, no template). */
  resolved: { document: { paper: string; orientation: string; paperWidthMm?: number | null; paperHeightMm?: number | null } } | null;
}

export interface DrawnOn {
  /** The maps that draw the object. */
  drawn: number;
  /** The maps its scope names. */
  total: number;
  /** The maps the scope names that are on another paper (`paper`), or have none yet (null), in list order. */
  skipped: { seq: number; name: string; paper: PaperOfMap | null }[];
}

/**
 * On which maps a shared object is drawn (research 11 §2 item 7): of the maps its scope names
 * (`pageObjectInScope`: maps, not courses, so a second layout, a part, All controls and a setter map each count),
 * the ones on the object's paper. The others are named with their paper.
 */
export function drawnOn(scope: PageObjectScope<number>, paper: string, rows: readonly DrawnOnRow[]): DrawnOn {
  const named = rows.filter((r) => pageObjectInScope(scope, { kind: r.kind, courseId: r.courseId, classId: r.class?.seq ?? null }));
  const skipped = named.flatMap((r) => {
    const d = r.resolved?.document ?? null;
    if (d && paperKeyOf(d) === paper) return [];
    return [{ seq: r.seq, name: r.name, paper: d ? { paper: d.paper, orientation: d.orientation, paperWidthMm: d.paperWidthMm ?? null, paperHeightMm: d.paperHeightMm ?? null } : null }];
  });
  return { drawn: named.length - skipped.length, total: named.length, skipped };
}

// ─── *Drawn with* (K6b): the scope the panel's boxes give a page object ──────

/** A map as the scope rules read it (public ids, as `courseMap.list` names them). */
export interface ScopeMap {
  kind: string;
  courseId: number | null;
  classId?: number | null;
}

/**
 * The shared objects *Move to this paper* offers on the shown map (docs/course-layout.md §3 "Left on another
 * paper", K7c), by the rule the server checks each of them with (`leftOnAnotherPaper`): its scope names the map,
 * it is on another paper, and no map of the event in its scope is on that paper. `listed`: the event's rows
 * (`sharedListed`). The shown map counts at the page's paper (`shown.paper`, the snapshot's: a paper change may be
 * ahead of the list), the others at the list's; a map with nothing to print on holds no object.
 */
export function movableToPaper(listed: readonly SharedPageObject[], shown: { seq: number; map: ScopeMap; paper: string }, rows: readonly DrawnOnRow[]): SharedPageObject[] {
  const here = { ...shown.map, paper: shown.paper };
  const others = rows.filter((r) => r.seq !== shown.seq).map((r) => ({ kind: r.kind, courseId: r.courseId, classId: r.class?.seq ?? null, paper: r.resolved ? paperKeyOf(r.resolved.document) : null }));
  return leftOnAnotherPaper(listed, here, [here, ...others]);
}

type Scope = PageObjectScope<number>;

/** Whether the map draws shared objects at all: a class's map and a setter map of one course never do (§3). */
export function canShare(map: ScopeMap): boolean {
  return pageObjectInScope({ courses: "all", allControls: true, setter: true }, map);
}

/**
 * The scope an object of `map` gets when *This map only* is cleared: every course, and the map's own kind when it
 * is not a course's, so the map it was made on still draws it. The boxes then narrow it.
 */
export function firstShareScope(map: ScopeMap): Scope {
  return { courses: "all", ...(map.kind === "all_controls" ? { allControls: true as const } : {}), ...(map.kind === "setter" ? { setter: true as const } : {}) };
}

/** *All courses* set or cleared. Cleared, the list starts from the map's own course: the shown map keeps the object. */
export function withAllCourses(scope: Scope, on: boolean, map: ScopeMap): Scope {
  return { ...scope, courses: on ? "all" : map.kind === "course" && map.courseId !== null ? [map.courseId] : [] };
}

/** A course's box toggled (nothing while *All courses* is on: the list is not shown then). */
export function withCourse(scope: Scope, id: number): Scope {
  if (scope.courses === "all") return scope;
  return { ...scope, courses: scope.courses.includes(id) ? scope.courses.filter((c) => c !== id) : [...scope.courses, id] };
}

/** *All controls* or *Setter maps* set or cleared (Q6: flags of their own, beside the courses). */
export function withMapKind(scope: Scope, key: "allControls" | "setter", on: boolean): Scope {
  const { [key]: _was, ...rest } = scope;
  return on ? { ...rest, [key]: true } : rest;
}

/** Whether the scope would leave the object drawn on no map: such a tick is not offered (Delete removes an object). */
export function leavesNoMap(scope: Scope, paper: string, rows: readonly DrawnOnRow[]): boolean {
  return drawnOn(scope, paper, rows).drawn === 0;
}


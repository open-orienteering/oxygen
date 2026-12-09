/**
 * Layout mode's shared page objects (docs/course-layout.md §3 "In Layout mode"; slice K row K6a), pure: which
 * rows the page shows while this client's own writes are ahead of its reads, and on which maps an object is drawn.
 *
 * A shared object is a row of its own (`page_objects`, its own token), not part of the map's snapshot
 * (`LayoutSnapshot`): the read (`courseMap.resolveSheet`'s `sharedObjects`) is the base, and what this client
 * wrote since lies over it (`SharedOverlay`) until a read has caught up. The overlay is the editor's, not one
 * map's: another map's cached read from before a write must not bring the old body back.
 */

import { pageObjectInScope, paperKeyOf, type CourseMapObject, type PageObjectScope, type SharedPageObject } from "@oxygen/shared";

export interface SharedOverlay {
  /** The newest reply of this client per row (seq). */
  rows: ReadonlyMap<number, SharedPageObject>;
  /** A gesture's body while its write is in flight, and the gesture's number. */
  pending: ReadonlyMap<number, { object: CourseMapObject; gesture: number }>;
  /** Rows this client removed. */
  removed: ReadonlySet<number>;
  /**
   * Rows this client made (an undone delete): the page they were made on and when (ms). Shown there until a read
   * taken after that has answered: that read has the row, or somebody deleted it since.
   */
  added: ReadonlyMap<number, { page: string; at: number }>;
}

export const NO_OVERLAY: SharedOverlay = { rows: new Map(), pending: new Map(), removed: new Set(), added: new Map() };

const newer = (a: string, b: string) => BigInt(a) > BigInt(b);

/**
 * The shared rows page `pageKey` shows, in draw order: the read's, each replaced by this client's reply when that
 * is newer (by token), without the removed ones, with the rows made on this page that a read from before they were
 * made (`readAt`, ms) does not have (by `z`, after the rows of the same `z`: a new row's id sorts last), and a
 * gesture's body over its row. A read from after a row was made is believed: a row it lacks was deleted by
 * somebody else. A row keeps its confirmed token under a pending body: that is the token the body was built on.
 */
export function sharedShown(read: readonly SharedPageObject[], overlay: SharedOverlay, pageKey: string, readAt = 0): SharedPageObject[] {
  const have = new Set(read.map((r) => r.id));
  const rows = read.map((r) => {
    const mine = overlay.rows.get(r.id);
    return mine && newer(mine.version, r.version) ? mine : r;
  });
  for (const [id, { page, at }] of overlay.added) {
    const made = overlay.rows.get(id);
    if (page !== pageKey || have.has(id) || !made || readAt > at) continue;
    const after = rows.findIndex((r) => r.z > made.z);
    rows.splice(after < 0 ? rows.length : after, 0, made);
  }
  return rows.flatMap((r) => {
    if (overlay.removed.has(r.id)) return [];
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

/** A row this client made on page `pageKey` (`pageObject.create`'s reply), at `at` (ms). */
export function withAdded(o: SharedOverlay, row: SharedPageObject, pageKey: string, at: number): SharedOverlay {
  return { ...withReply(o, row), added: new Map(o.added).set(row.id, { page: pageKey, at }) };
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

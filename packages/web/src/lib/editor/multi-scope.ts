/**
 * The scope of an object multi-selection (docs/course-editor.md §7 "Multi-selection"; user 2026-12-05: "if I select
 * more than one graphical object … be able to control [which courses they appear in] from there as well"). Pure:
 * what each checkbox of the shared scope editor shows, and the scopes a click gives every member.
 *
 * An object on *All courses* counts as being on every course and class. A box is on when every member is on it,
 * mixed when some are; a click on a box that is on takes it off every member, otherwise puts it on every member.
 */

import type { course } from "@oxygen/shared";

export type Scope = course.CourseObjectScope<number>;
export type TriState = "on" | "off" | "some";
export type ScopeKey = "courses" | "classes";

const isAll = (s: Scope): s is { all: true } => "all" in s;

function tri(hits: number, total: number): TriState {
  return hits === 0 ? "off" : hits === total ? "on" : "some";
}

/** *All courses* across the members. */
export function allState(scopes: readonly Scope[]): TriState {
  return tri(scopes.filter(isAll).length, scopes.length);
}

/** One course's or class's box across the members (an *All courses* member is on it). */
export function entryState(scopes: readonly Scope[], key: ScopeKey, id: number): TriState {
  return tri(scopes.filter((s) => isAll(s) || s[key].includes(id)).length, scopes.length);
}

/**
 * *All courses* clicked: every member on all courses, or (when every one already was) every member parked, as the
 * single object's box does.
 */
export function toggleAll(scopes: readonly Scope[]): Scope[] {
  const off = allState(scopes) === "on";
  return scopes.map(() => (off ? { courses: [], classes: [] } : { all: true }));
}

/**
 * A course's or class's box clicked. Taking it off a member on *All courses* names every course but that one and no
 * class (a scope is a union: a named class would bring its course back); a class taken off such a member therefore
 * leaves it on every course, that class's included. Putting a box on such a member changes nothing.
 */
export function toggleEntry(
  scopes: readonly Scope[], key: ScopeKey, id: number, every: { courses: readonly number[]; classes: readonly number[] },
): Scope[] {
  const remove = entryState(scopes, key, id) === "on";
  return scopes.map((s) => {
    if (remove) {
      const named = isAll(s) ? { courses: [...every.courses], classes: [] } : s;
      return { ...named, [key]: named[key].filter((x) => x !== id) };
    }
    if (isAll(s) || s[key].includes(id)) return s;
    return { ...s, [key]: [...s[key], id] };
  });
}

/** Whether two scopes are the same (order of the lists ignored): a member whose scope a click leaves as it was is not written. */
export function sameScope(a: Scope, b: Scope): boolean {
  if (isAll(a) || isAll(b)) return isAll(a) && isAll(b);
  const eq = (x: readonly number[], y: readonly number[]) => x.length === y.length && x.every((v) => y.includes(v));
  return eq(a.courses, b.courses) && eq(a.classes, b.classes);
}

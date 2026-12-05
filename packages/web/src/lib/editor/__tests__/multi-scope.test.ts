/**
 * The scope of an object multi-selection (docs/course-editor.md §7 "Multi-selection", scope): each box's state
 * across the members and what a click writes on each.
 */
import { describe, expect, it } from "vitest";
import { allState, entryState, sameScope, toggleAll, toggleEntry, type Scope } from "../multi-scope";

const ALL: Scope = { all: true };
const named = (courses: number[], classes: number[] = []): Scope => ({ courses, classes });
const every = { courses: [1, 2, 3], classes: [10, 11] };

describe("multi-selection scope", () => {
  it("All courses: on, off or mixed across the members", () => {
    expect(allState([ALL, ALL])).toBe("on");
    expect(allState([named([1]), named([2])])).toBe("off");
    expect(allState([ALL, named([2])])).toBe("some");
  });

  it("a course box counts an All courses member as on it", () => {
    expect(entryState([named([1]), named([1, 2])], "courses", 1)).toBe("on");
    expect(entryState([named([1]), named([2])], "courses", 1)).toBe("some");
    expect(entryState([named([2]), named([3])], "courses", 1)).toBe("off");
    expect(entryState([ALL, named([1])], "courses", 1)).toBe("on");
    expect(entryState([ALL, named([], [10])], "classes", 10)).toBe("on");
  });

  it("All courses clicked: mixed or off → every member on all; on → every member parked", () => {
    expect(toggleAll([ALL, named([1])])).toEqual([ALL, ALL]);
    expect(toggleAll([named([1]), named([2])])).toEqual([ALL, ALL]);
    expect(toggleAll([ALL, ALL])).toEqual([named([]), named([])]);
  });

  it("a mixed or off course box puts the course on every member, keeping each one's other courses and classes", () => {
    expect(toggleEntry([named([1]), named([2], [10])], "courses", 1, every)).toEqual([named([1]), named([2, 1], [10])]);
    expect(toggleEntry([named([2]), named([3])], "courses", 1, every)).toEqual([named([2, 1]), named([3, 1])]);
    expect(toggleEntry([ALL, named([2])], "courses", 1, every)).toEqual([ALL, named([2, 1])]);
  });

  it("an on course box takes it off every member; an All courses member names every course but that one and no class", () => {
    expect(toggleEntry([named([1, 2]), named([1], [10])], "courses", 1, every)).toEqual([named([2]), named([], [10])]);
    // No class named: a class's course would come back through the union (scopeCourses).
    expect(toggleEntry([ALL, named([1])], "courses", 1, every)).toEqual([named([2, 3]), named([])]);
    expect(toggleEntry([ALL, named([], [10])], "classes", 10, every)).toEqual([named([1, 2, 3]), named([])]);
  });

  it("sameScope ignores list order", () => {
    expect(sameScope(named([1, 2], [10]), named([2, 1], [10]))).toBe(true);
    expect(sameScope(named([1]), named([1, 2]))).toBe(false);
    expect(sameScope(ALL, ALL)).toBe(true);
    expect(sameScope(ALL, named([1, 2, 3], [10, 11]))).toBe(false);
  });
});

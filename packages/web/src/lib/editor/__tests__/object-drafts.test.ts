/** Drafts when the object list is read again (docs/course-editor.md §7). */
import { describe, expect, it } from "vitest";
import { draftsAfterList } from "../object-drafts";

describe("draftsAfterList", () => {
  it("drops the finished edits' drafts and keeps the one still dragged", () => {
    expect([...draftsAfterList(new Map([[1, "a"], [2, "b"]]), (id) => id === 2)]).toEqual([[2, "b"]]);
    expect(draftsAfterList(new Map([[1, "a"]]), () => false).size).toBe(0);
  });

  it("is the same map when nothing goes, so nothing is drawn again", () => {
    const none = new Map<number, string>(), all = new Map([[1, "a"]]);
    expect(draftsAfterList(none, () => false)).toBe(none);
    expect(draftsAfterList(all, () => true)).toBe(all);
  });
});

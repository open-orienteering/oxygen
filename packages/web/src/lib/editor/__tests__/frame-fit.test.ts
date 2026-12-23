import { describe, expect, it } from "vitest";
import { defaultSheetFor, type SheetRow } from "../frame-fit";

describe("defaultSheetFor (Layout mode's default sheet, shared with J23)", () => {
  const row = (over: Partial<SheetRow>): SheetRow => ({ seq: 1, kind: "course", courseId: 7, class: null, templateId: 1, sortOrder: 0, ...over });
  const rows = [
    row({ seq: 1, kind: "all_controls", courseId: null }),
    row({ seq: 2, sortOrder: 1 }),
    row({ seq: 3, sortOrder: 0 }),
    row({ seq: 4, sortOrder: -1, templateId: null }),
    row({ seq: 5, class: { seq: 9 } }),
    row({ seq: 6, courseId: 8 }),
  ];
  it("view All: the all-controls sheet", () => expect(defaultSheetFor(rows, { view: "all", courseId: 7 })).toBe(1));
  it("a course: its first own sheet with a template, by sortOrder then seq", () => expect(defaultSheetFor(rows, { view: "course", courseId: 7 })).toBe(3));
  it("an old class row is never the default (K14), even first in order or alone", () => {
    expect(defaultSheetFor([...rows, row({ seq: 7, sortOrder: -5, class: { seq: 9 } })], { view: "course", courseId: 7 })).toBe(3);
    expect(defaultSheetFor([row({ seq: 5, class: { seq: 9 } })], { view: "course", courseId: 7 })).toBeNull();
  });
  it("none: null", () => {
    expect(defaultSheetFor(rows, { view: "course", courseId: 99 })).toBeNull();
    expect(defaultSheetFor(rows, { view: "course", courseId: null })).toBeNull();
    expect(defaultSheetFor([], { view: "all", courseId: null })).toBeNull();
  });
});

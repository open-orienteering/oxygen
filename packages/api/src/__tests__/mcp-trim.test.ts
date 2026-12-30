import { describe, expect, it } from "vitest";
import { fit, page, project, shares } from "../mcp/trim.js";

describe("project", () => {
  const course = { id: 1, name: "Long", controls: [{ code: 31, at: { x: 1, y: 2 } }, { code: 32, at: { x: 3, y: 4 } }] };

  it("keeps the named fields, through lists and objects", () => {
    expect(project([course], ["id", "controls.code"])).toEqual([{ id: 1, controls: [{ code: 31 }, { code: 32 }] }]);
    expect(project(course, ["controls.at.x", "controls.at.y"])).toEqual({
      controls: [{ at: { x: 1, y: 2 } }, { at: { x: 3, y: 4 } }],
    });
  });

  it("a whole field wins over a part of it, and an unknown one is left out", () => {
    expect(project(course, ["controls.code", "controls", "nope"])).toEqual({ controls: course.controls });
    expect(project(course, ["controls", "controls.code"])).toEqual({ controls: course.controls });
    expect(project({ a: null }, ["a.b"])).toEqual({ a: null });
    expect(project({}, ["toString"])).toEqual({});
  });
});

describe("page", () => {
  it("cuts a list and says how long it was", () => {
    expect(page([1, 2, 3, 4], 2, 1)).toEqual({ value: [2, 3], total: 4, offset: 1 });
    expect(page([1, 2], undefined)).toEqual({ value: [1, 2], total: 2 });
    expect(page([1, 2], 5, 9)).toEqual({ value: [], total: 2, offset: 9 });
  });
  it("leaves anything else alone", () => {
    expect(page({ a: 1 }, 1, 1)).toEqual({ value: { a: 1 } });
  });
});

describe("fit", () => {
  it("passes what fits", () => {
    expect(fit([1, 2], 100)).toEqual({ value: [1, 2] });
  });
  it("keeps the head of a long list, within the limit", () => {
    const cut = fit(Array.from({ length: 100 }, (_, id) => ({ id })), 200);
    expect(cut).toMatchObject({ truncated: true, returned: (cut.value as unknown[]).length });
    expect(JSON.stringify(cut.value).length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(cut.value).length).toBeGreaterThan(180);
  });
  it("answers with the outline of a long object, or of a list whose first item is too long", () => {
    const long = { name: "x".repeat(500), points: [{ x: 1 }, { x: 2 }], meta: { a: { deep: { er: 1 } } }, none: null };
    expect(fit(long, 300)).toMatchObject({
      truncated: true,
      value: { name: "string", points: "list of 2, each { x }", meta: { a: "{ deep }" }, none: "null" },
    });
    expect(fit([long], 300).value).toBe("list of 1, each { name, points, meta, none }");
  });
  it("makes the outline shallower until it fits as well", () => {
    const wide = (depth: number): unknown =>
      depth === 0 ? "x" : Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`key${i}`, wide(depth - 1)]));
    for (const max of [300, 3_000, 30_000]) expect(JSON.stringify(fit(wide(3), max).value).length).toBeLessThanOrEqual(max);
  });
});

it("shares the room: short answers whole, long ones equal parts of the rest", () => {
  expect(shares([10, 1000, 20, 1000], 230)).toEqual([10, 100, 20, 100]);
  expect(shares([10, 20], 100)).toEqual([10, 20]);
});

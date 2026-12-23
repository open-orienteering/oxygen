/** References between the calls of a batch (docs/system/mcp.md §6.1). */
import { describe, expect, it } from "vitest";
import { BadReferenceError, labelsIn, resolveRefs } from "../mcp/refs.js";

const answers = new Map<string, unknown>([
  ["c1", { id: 31, version: "116", spots: [{ x: 1.5 }], none: null }],
  ["n", 7],
]);

describe("resolveRefs", () => {
  it("puts the value in place with its type, however deep", () => {
    const input = { controlIds: [{ $ref: "c1.id" }, 32], at: { x: { $ref: "c1.spots.0.x" } }, baseVersion: { $ref: "c1.version" }, whole: { $ref: "n" } };
    expect(resolveRefs(input, answers)).toEqual({ controlIds: [31, 32], at: { x: 1.5 }, baseVersion: "116", whole: 7 });
  });

  it("takes null for a value", () => {
    expect(resolveRefs({ a: { $ref: "c1.none" } }, answers)).toEqual({ a: null });
  });

  it.each(["c1.nope", "c1.id.more", "c2.id", "c1.spots.9.x", "c1.__proto__", "c1.spots.length.x", ""])("refuses %s, which leads nowhere", ($ref) => {
    expect(() => resolveRefs({ a: { $ref } }, answers)).toThrow(BadReferenceError);
  });

  it("leaves an object alone that only has a $ref among other keys", () => {
    const input = { a: { $ref: "c1.id", b: 1 }, c: { $ref: 5 } };
    expect(resolveRefs(input, answers)).toEqual(input);
    expect(labelsIn(input)).toEqual([]);
  });
});

it("labelsIn names each label once", () => {
  expect(labelsIn({ a: [{ $ref: "c1.id" }, { $ref: "c1.version" }], b: { $ref: "c2" } })).toEqual(["c1", "c2"]);
});

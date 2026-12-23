import { beforeAll, describe, expect, it } from "vitest";
import { areasOf, findOperations } from "../mcp/find.js";
import type { Registry } from "../mcp/registry.js";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";

describe("findOperations on Oxygen's own operations", () => {
  let registry: Registry;
  beforeAll(async () => {
    registry = (await import("../mcp/app.js")).appRegistry();
  });
  const names = (query?: string, area?: string, limit = 5) =>
    findOperations(registry, query, area, limit).operations.map(({ op }) => op);

  it.each([
    ["list the courses", "course.list"],
    ["controls of the event", "control.list"],
    ["printed maps", "courseMap.list"],
    ["maps", "course.mapMetadata"],
    ["position of controls", "course.controlCoordinates"],
    ["uploaded images", "graphics.list"],
    ["start times of runners", "event.startScreen"],
    ["scale of the map", "course.mapMetadata"],
  ])("%s: %s is among the first five", (query, op) => {
    expect(names(query)).toContain(op);
  });

  it("lists an area whole, by name", () => {
    expect(names(undefined, "courseMap", 100)).toEqual([...registry.operations.keys()].filter((op) => op.startsWith("courseMap.")).sort());
    expect(names(undefined, "nope")).toEqual([]);
  });

  it("says how many there are beyond the limit, and answers nothing to nonsense", () => {
    const some = findOperations(registry, "course", undefined, 2);
    expect(some.operations).toHaveLength(2);
    expect(some.total).toBeGreaterThan(2);
    for (const nonsense of ["xyzzy", "?", "x y"]) {
      expect(findOperations(registry, nonsense, undefined, 5)).toEqual({ total: 0, operations: [] });
    }
  });

  it("counts the areas", () => {
    expect(areasOf(registry).courseMap).toBe([...registry.operations.keys()].filter((op) => op.startsWith("courseMap.")).length);
  });
});

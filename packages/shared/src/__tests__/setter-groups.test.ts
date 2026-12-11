import { describe, expect, it } from "vitest";
import { assignControls, groupSites, inverseAssignments, nearestGroupIndex, type GroupSite } from "../course-maps/setter-groups.js";

const site = (seq: number, x: number, y: number): GroupSite => ({ id: `c${seq}`, seq, x, y });
const seqs = (groups: GroupSite[][]) => groups.map((g) => g.map((s) => s.seq));

/** Two clusters of three: west around (−100, 0), east around (100, 0). */
const twoClusters = [site(1, 100, 0), site(2, -100, 0), site(3, 102, 4), site(4, -98, -3), site(5, 99, -5), site(6, -103, 2)];

describe("groupSites — setter maps (course-layout.md §8; 08 §4.6 k-means)", () => {
  it("splits two clear clusters, numbered west to east, each group in seq order", () => {
    expect(seqs(groupSites(twoClusters, 2))).toEqual([[2, 4, 6], [1, 3, 5]]);
  });

  it("is deterministic: the same input gives the same groups, in any input order", () => {
    const a = groupSites(twoClusters, 2);
    expect(groupSites(twoClusters, 2)).toEqual(a);
    expect(groupSites([...twoClusters].reverse(), 2)).toEqual(a);
    const grid = Array.from({ length: 40 }, (_, i) => site(i + 1, (i * 37) % 200, (i * 53) % 150));
    const g = groupSites(grid, 4);
    expect(groupSites([...grid].reverse(), 4)).toEqual(g);
    expect(g).toHaveLength(4);
    expect(g.flat().map((s) => s.seq).sort((x, y) => x - y)).toEqual(grid.map((s) => s.seq));
  });

  it("one group holds every site; as many groups as sites gives one each", () => {
    expect(seqs(groupSites(twoClusters, 1))).toEqual([[1, 2, 3, 4, 5, 6]]);
    const each = groupSites(twoClusters, 6);
    expect(each).toHaveLength(6);
    expect(each.every((g) => g.length === 1)).toBe(true);
    // West to east: −103, −100, −98, 99, 100, 102.
    expect(seqs(each).flat()).toEqual([6, 2, 4, 5, 1, 3]);
  });

  it("never leaves a group empty, even with coincident sites", () => {
    const same = [site(1, 0, 0), site(2, 0, 0), site(3, 0, 0), site(4, 50, 0)];
    const g = groupSites(same, 3);
    expect(g).toHaveLength(3);
    expect(g.every((x) => x.length > 0)).toBe(true);
    expect(g.flat()).toHaveLength(4);
  });

  it("clamps n to 1 … the site count; no sites, no groups", () => {
    expect(groupSites(twoClusters, 0)).toHaveLength(1);
    expect(groupSites(twoClusters, 10)).toHaveLength(6);
    expect(groupSites([], 3)).toEqual([]);
  });
});

describe("nearestGroupIndex — a control added after generation (CRS-002)", () => {
  const west = [{ x: -100, y: 0 }, { x: -90, y: 10 }];
  const east = [{ x: 100, y: 0 }, { x: 110, y: 10 }];
  it("picks the group with the nearest centroid", () => {
    expect(nearestGroupIndex({ x: -60, y: 0 }, [west, east])).toBe(0);
    expect(nearestGroupIndex({ x: 60, y: 0 }, [west, east])).toBe(1);
  });
  it("a tie goes to the lower index", () => {
    expect(nearestGroupIndex({ x: 5, y: 5 }, [[{ x: -10, y: 5 }], [{ x: 20, y: 5 }]])).toBe(0);
    expect(nearestGroupIndex({ x: 5, y: 5 }, [[{ x: 0, y: 5 }], [{ x: 10, y: 5 }]])).toBe(0);
  });
  it("skips an empty group unless all are empty", () => {
    expect(nearestGroupIndex({ x: -100, y: 0 }, [[], east])).toBe(1);
    expect(nearestGroupIndex({ x: 0, y: 0 }, [[], []])).toBe(0);
    expect(nearestGroupIndex({ x: 0, y: 0 }, [])).toBe(-1);
  });
});

describe("assignControls — controls sent to setter maps (course-layout.md §8 \"Assign to setter maps\", K19a)", () => {
  const groups = () => [
    { sheet: 1, controls: ["a", "b", "c"] },
    { sheet: 2, controls: ["d", "e"] },
    { sheet: 3, controls: [] as string[] },
  ];
  const of = (r: ReturnType<typeof assignControls<number, string>>) => Object.fromEntries(r.groups.map((g) => [g.sheet, g.controls]));
  const changed = (r: ReturnType<typeof assignControls<number, string>>) => r.groups.filter((g) => g.changed).map((g) => g.sheet);

  it("moves controls from several maps to one, appended in the order named; the others keep their order", () => {
    const r = assignControls(groups(), [{ sheet: 3, controls: ["e", "a"] }]);
    expect(of(r)).toEqual({ 1: ["b", "c"], 2: ["d"], 3: ["e", "a"] });
    expect(changed(r)).toEqual([1, 2, 3]);
    expect(r.moved).toEqual([{ control: "e", from: 2, to: 3 }, { control: "a", from: 1, to: 3 }]);
  });

  it("several targets in one call", () => {
    const r = assignControls(groups(), [{ sheet: 2, controls: ["a"] }, { sheet: 1, controls: ["d"] }]);
    expect(of(r)).toEqual({ 1: ["b", "c", "d"], 2: ["e", "a"], 3: [] });
    expect(r.moved).toEqual([{ control: "a", from: 1, to: 2 }, { control: "d", from: 2, to: 1 }]);
  });

  it("a control in no map joins its target, from null", () => {
    const r = assignControls(groups(), [{ sheet: 2, controls: ["x"] }]);
    expect(of(r)[2]).toEqual(["d", "e", "x"]);
    expect(changed(r)).toEqual([2]);
    expect(r.moved).toEqual([{ control: "x", from: null, to: 2 }]);
  });

  it("a control already on its target, and only there, is not moved and its map is not changed", () => {
    const r = assignControls(groups(), [{ sheet: 1, controls: ["b"] }, { sheet: null, controls: ["x"] }]);
    expect(of(r)).toEqual({ 1: ["a", "b", "c"], 2: ["d", "e"], 3: [] });
    expect(changed(r)).toEqual([]);
    expect(r.moved).toEqual([]);
  });

  it("target null takes the control out of every map", () => {
    const r = assignControls(groups(), [{ sheet: null, controls: ["a", "e"] }]);
    expect(of(r)).toEqual({ 1: ["b", "c"], 2: ["d"], 3: [] });
    expect(r.moved).toEqual([{ control: "a", from: 1, to: null }, { control: "e", from: 2, to: null }]);
  });

  it("a control held by two maps leaves both; `from` is the first that is not the target", () => {
    const twice = [{ sheet: 1, controls: ["a", "b"] }, { sheet: 2, controls: ["a"] }, { sheet: 3, controls: [] as string[] }];
    const away = assignControls(twice, [{ sheet: 3, controls: ["a"] }]);
    expect(of(away)).toEqual({ 1: ["b"], 2: [], 3: ["a"] });
    expect(away.moved).toEqual([{ control: "a", from: 1, to: 3 }]);
    // Sent to one of its two maps, it leaves the other and is not added again.
    const home = assignControls(twice, [{ sheet: 2, controls: ["a"] }]);
    expect(of(home)).toEqual({ 1: ["b"], 2: ["a"], 3: [] });
    expect(changed(home)).toEqual([1]);
    expect(home.moved).toEqual([{ control: "a", from: 1, to: 2 }]);
  });

  it("a move to a sheet that is not among the groups is left out whole: nothing leaves its map for a map that is gone", () => {
    const r = assignControls(groups(), [{ sheet: 9, controls: ["a", "d"] }, { sheet: 3, controls: ["b"] }]);
    expect(of(r)).toEqual({ 1: ["a", "c"], 2: ["d", "e"], 3: ["b"] });
    expect(r.moved).toEqual([{ control: "b", from: 1, to: 3 }]);
    expect(changed(r)).toEqual([1, 3]);
  });

  it("a map can be emptied", () => {
    const r = assignControls(groups(), [{ sheet: 1, controls: ["d", "e"] }]);
    expect(of(r)[2]).toEqual([]);
  });

  it("the inverse of `moved` gives the groups back, as sets", () => {
    const start = groups();
    const r = assignControls(start, [{ sheet: 3, controls: ["a", "e", "x"] }, { sheet: 2, controls: ["c"] }]);
    const back = assignControls(r.groups, inverseAssignments(r.moved));
    for (const g of start) expect([...of(back)[g.sheet]].sort()).toEqual([...g.controls].sort());
    // What went back is what had moved, the other way round.
    expect(back.moved.map((m) => [m.control, m.from, m.to]).sort()).toEqual(r.moved.map((m) => [m.control, m.to, m.from]).sort());
  });

  it("inverseAssignments groups by where each control came from, null included", () => {
    expect(inverseAssignments([{ control: "a", from: 1, to: 3 }, { control: "x", from: null, to: 3 }, { control: "b", from: 1, to: 2 }]))
      .toEqual([{ sheet: 1, controls: ["a", "b"] }, { sheet: null, controls: ["x"] }]);
  });

  it("does not change its input", () => {
    const start = groups();
    assignControls(start, [{ sheet: 3, controls: ["a"] }]);
    expect(start).toEqual(groups());
  });
});

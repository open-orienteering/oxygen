import { describe, expect, it } from "vitest";
import { readShowNames, SHOW_NAMES_PREF_KEY, writeShowNames } from "../show-names";

describe("Show names preference (course-layer.md §3.5)", () => {
  it("round-trips through storage; off by default and when storage fails", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(readShowNames(storage)).toBe(false);
    writeShowNames(storage, true);
    expect(store.get(SHOW_NAMES_PREF_KEY)).toBe("on");
    expect(readShowNames(storage)).toBe(true);
    writeShowNames(storage, false);
    expect(readShowNames(storage)).toBe(false);
    expect(readShowNames(null)).toBe(false);
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(readShowNames(broken)).toBe(false);
    expect(() => writeShowNames(broken, true)).not.toThrow();
  });
});

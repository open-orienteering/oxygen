import { describe, it, expect } from "vitest";
import { loadEventList, saveEventList } from "../offline/event-list-cache";

function memory() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

describe("saved event list", () => {
  it("comes back for the identity that saved it, however old", () => {
    const s = memory();
    saveEventList([{ nameId: "itest" }], "alice@example.org", s, 1_000);
    expect(loadEventList("alice@example.org", s)).toEqual({ data: [{ nameId: "itest" }], savedAt: 1_000 });
  });

  it("is never shown to another account", () => {
    const s = memory();
    saveEventList([{ nameId: "itest" }], "alice@example.org", s);
    expect(loadEventList("bob@example.org", s)).toBeUndefined();
    expect(loadEventList(null, s)).toBeUndefined();
  });

  it("works with auth off (no identity) and ignores junk", () => {
    const s = memory();
    saveEventList([], null, s, 5);
    expect(loadEventList(null, s)).toEqual({ data: [], savedAt: 5 });
    s.setItem("oxygen.eventList", "{not json");
    expect(loadEventList(null, s)).toBeUndefined();
    expect(loadEventList(null, null)).toBeUndefined();
  });
});

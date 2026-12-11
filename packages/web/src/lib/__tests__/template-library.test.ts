import { describe, expect, it } from "vitest";
import type { ClubTemplateItem, PageTemplate, TemplateRef } from "@oxygen/shared";
import {
  NEW_TEMPLATE_PAPERS,
  blankTemplateOf,
  builtinNameKey,
  clubGraphicThumbUrl,
  copyNameOf,
  eventChoicesOf,
  isNameTaken,
  libraryGroupsOf,
  libraryOffers,
  paperOfKey,
  refKey,
  sameRef,
  templateHolds,
} from "../template-library";

const template = (over: Partial<PageTemplate> = {}): PageTemplate => ({ paper: "A4", orientation: "portrait", objects: [], ...over });
const club = (id: string, name: string, paper = "A4-portrait"): ClubTemplateItem => ({ ref: { source: "club", id }, name, paper, template: template(), updatedAt: "2026-12-01T10:00:00.000Z" });
const old = (id: string, name: string, paper = "A4-portrait"): ClubTemplateItem => ({ ref: { source: "legacy", id }, name, paper, template: template(), updatedAt: "2026-11-01T10:00:00.000Z" });
const builtin = (id: "a4-portrait" | "a4-landscape" | "a3-portrait" | "a3-landscape"): ClubTemplateItem => ({ ref: { source: "builtin", id }, name: id, paper: id.replace("a", "A"), template: template(), updatedAt: null });
const image = (id: string, graphicId: number) => ({ id, kind: "image" as const, anchor: "page" as const, graphicId, x: 10, y: 20, width: 30, height: 10 });
const text = (id: string) => ({ id, kind: "text" as const, anchor: "page" as const, x: 10, y: 10, text: "{event}", fontSizeMm: 4, color: "#000000" });
const names = (items: readonly ClubTemplateItem[]) => items.map((i) => i.name);

describe("the library's groups (K10a)", () => {
  it("makes one group per paper that has a template, A4 before A3 before A5 before a custom size, portrait before landscape", () => {
    const groups = libraryGroupsOf([
      club("1", "Custom", "custom300x200-landscape"),
      club("2", "Small", "A5-portrait"),
      club("3", "Wide", "A3-landscape"),
      club("4", "Tall", "A4-portrait"),
      club("5", "Custom small", "custom100x200-portrait"),
      builtin("a4-landscape"),
      builtin("a3-portrait"),
    ]);
    expect(groups.map((g) => g.paper)).toEqual(["A4-portrait", "A4-landscape", "A3-portrait", "A3-landscape", "A5-portrait", "custom100x200-portrait", "custom300x200-landscape"]);
  });

  it("keeps the list's order in a group, the club's rows apart from the built-ins", () => {
    const [group] = libraryGroupsOf([club("1", "Alpha"), club("2", "Beta"), old("7", "Gamma"), builtin("a4-portrait")]);
    expect(names(group.club)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(names(group.builtin)).toEqual(["a4-portrait"]);
  });

  it("puts an old template beside the club's row of the same name", () => {
    const [group] = libraryGroupsOf([club("1", "Alpha"), club("2", "Sprint"), club("3", "Zeta"), old("7", "Old only"), old("8", "Sprint")]);
    expect(group.club.map((i) => `${i.ref.source}:${i.name}`)).toEqual(["club:Alpha", "club:Sprint", "legacy:Sprint", "club:Zeta", "legacy:Old only"]);
  });

  it("has no group for a paper without a template, and none at all for an empty list", () => {
    expect(libraryGroupsOf([])).toEqual([]);
    expect(libraryGroupsOf([builtin("a3-landscape")]).map((g) => g.paper)).toEqual(["A3-landscape"]);
  });
});

describe("what the page offers on a card (K10a)", () => {
  const offers = (ref: TemplateRef) => libraryOffers(ref);
  it("renames a club row only, deletes a club row or an old template, duplicates everything", () => {
    expect(offers({ source: "club", id: "0190a000-0000-7000-8000-000000000001" })).toEqual({ rename: true, duplicate: true, remove: true, edit: true });
    expect(offers({ source: "legacy", id: "7" })).toEqual({ rename: false, duplicate: true, remove: true, edit: false });
    expect(offers({ source: "builtin", id: "a4-portrait" })).toEqual({ rename: false, duplicate: true, remove: false, edit: false });
  });
});

describe("what a template holds (K10a)", () => {
  const graphics = new Map([[5, "10-1"]]);
  it("counts the objects, the pictures and the pictures whose club graphic is gone", () => {
    const t = template({ objects: [text("a"), image("b", 5), image("c", 6), image("d", 6)] });
    expect(templateHolds(t, graphics)).toMatchObject({ objects: 4, pictures: 3, missing: 2 });
  });

  it("does not count missing pictures before the club's graphics are read", () => {
    expect(templateHolds(template({ objects: [image("b", 5)] }), null)).toMatchObject({ pictures: 1, missing: null });
  });

  it("says whether the template places the block, the frame and the margin", () => {
    expect(templateHolds(template(), graphics)).toMatchObject({ block: false, frame: false, marginMm: null });
    const whole = template({ description: { x: 1, y: 2 }, mapFrame: { x: 5, y: 20, width: 200, height: 272 }, printMarginMm: 0 });
    expect(templateHolds(whole, graphics)).toMatchObject({ block: true, frame: true, marginMm: 0 });
  });
});

describe("a copy's first name (K10a)", () => {
  it("is the name with the word for a copy", () => {
    expect(copyNameOf("Sprint", "copy", ["Sprint"])).toBe("Sprint copy");
  });

  it("takes the first number that is free", () => {
    expect(copyNameOf("Sprint", "copy", ["Sprint", "Sprint copy"])).toBe("Sprint copy 2");
    expect(copyNameOf("Sprint", "kopia", ["Sprint kopia", "Sprint kopia 2"])).toBe("Sprint kopia 3");
  });

  it("stays within a name's 120 characters by shortening the name, not the word", () => {
    const long = "x".repeat(120);
    const name = copyNameOf(long, "copy", [`${"x".repeat(115)} copy`]);
    expect(name).toHaveLength(120);
    expect(name.endsWith(" copy 2")).toBe(true);
  });
});

describe("a club graphic's thumbnail (K10a)", () => {
  it("is asked without an event, keyed by the bytes' version", () => {
    expect(clubGraphicThumbUrl(12, "340-1765000000000")).toBe("/api/club/graphics/12/thumb.png?v=340-1765000000000");
    expect(clubGraphicThumbUrl(12, "a b")).toBe("/api/club/graphics/12/thumb.png?v=a%20b");
  });
});

describe("the names shared with Layout mode's gallery", () => {
  it("keys a template by its source and id", () => {
    expect(refKey({ source: "legacy", id: "7" })).toBe("legacy:7");
    expect(sameRef({ source: "club", id: "a" }, { source: "club", id: "a" })).toBe(true);
    expect(sameRef({ source: "club", id: "7" }, { source: "legacy", id: "7" })).toBe(false);
    expect(sameRef(null, null)).toBe(false);
  });

  it("names a built-in by a translation key and a paper by its size and orientation", () => {
    expect(builtinNameKey("a3-landscape")).toBe("layoutTemplateBuiltin_a3-landscape");
    expect(paperOfKey("custom210x297-landscape")).toEqual({ size: "210×297 mm", orientation: "landscape" });
  });

  it("reads a taken name from a CONFLICT without a version payload", () => {
    expect(isNameTaken({ data: { code: "CONFLICT" } })).toBe(true);
    expect(isNameTaken({ data: { code: "NOT_FOUND" } })).toBe(false);
    expect(isNameTaken(new Error("x"))).toBe(false);
  });
});

describe("a new template and the event it is edited on (K10b)", () => {
  it("edits a club row only on a map: a built-in or an old template is duplicated first", () => {
    expect(libraryOffers({ source: "club", id: "0190a000-0000-7000-8000-000000000001" }).edit).toBe(true);
    expect(libraryOffers({ source: "legacy", id: "7" }).edit).toBe(false);
    expect(libraryOffers({ source: "builtin", id: "a3-landscape" }).edit).toBe(false);
  });

  it("starts blank: the paper and its orientation, no object, and nothing placed", () => {
    expect(NEW_TEMPLATE_PAPERS).toEqual(["A4", "A3", "A5"]);
    expect(blankTemplateOf("A3", "landscape")).toEqual({ paper: "A3", orientation: "landscape", objects: [] });
    expect(Object.keys(blankTemplateOf("A4", "portrait")).sort()).toEqual(["objects", "orientation", "paper"]);
  });

  const event = (nameId: string, date: string) => ({ nameId, name: nameId.toUpperCase(), date });
  it("lists every event newest first and starts on the next one to come", () => {
    const choices = eventChoicesOf([event("spring", "2026-04-12"), event("lusse", "2026-12-13"), event("far", "2027-05-01"), event("old", "2025-09-01")], "2026-12-10");
    expect(choices.events.map((e) => e.nameId)).toEqual(["far", "lusse", "spring", "old"]);
    expect(choices.initial).toBe("lusse");
  });

  it("counts an event of today as to come, and starts on the latest one when none is to come", () => {
    expect(eventChoicesOf([event("a", "2026-12-10"), event("b", "2026-12-24")], "2026-12-10").initial).toBe("a");
    expect(eventChoicesOf([event("a", "2026-01-10"), event("b", "2026-06-24")], "2026-12-10").initial).toBe("b");
  });

  it("reads a date with a time by its day, keeps the list's order among events of one day, and has no first pick without events", () => {
    const choices = eventChoicesOf([event("x", "2026-12-13T09:00:00.000Z"), event("y", "2026-12-13"), event("z", "2026-12-12")], "2026-12-13");
    expect(choices.events.map((e) => e.nameId)).toEqual(["x", "y", "z"]);
    expect(choices.initial).toBe("x");
    expect(eventChoicesOf([], "2026-12-10")).toEqual({ events: [], initial: null });
  });
});

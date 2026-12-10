import { describe, expect, it } from "vitest";
import { ALL_CONTROLS_KEY, canvasViewOf, courseKey, entryOf, entryOfSheet, flatEntries, keptPick, mapsEntryTag, mapsListOf, pickOf, shownEntryOf, stepEntry, type MapsCourse, type MapsRow } from "../maps-list";

const row = (seq: number, kind: string, courseId: number | null, over: Partial<MapsRow> = {}): MapsRow => ({
  seq, name: `Row ${seq}`, kind, courseId, class: null, templateId: 1, sortOrder: 0, setter: null, ...over,
});

const courses: MapsCourse[] = [
  { id: 1, name: "Long" },
  { id: 2, name: "Short" },
  { id: 3, name: "Relay", parentCourseId: null },
  { id: 4, name: "Relay AB", parentCourseId: 3 },
];

/** One of everything K1's list must hold (docs/course-layout.md §2 "The Maps list"). */
const rows: MapsRow[] = [
  row(10, "course", 1, { sortOrder: 1 }),                       // Long's second sheet
  row(11, "course", 1),                                          // Long's first sheet
  row(12, "course", 1, { sortOrder: 2, name: "Long part 2" }),   // a part
  row(13, "course", 1, { class: { seq: 7 }, name: "H21" }),      // a class sheet
  row(14, "course", 4),                                          // a pre-F8 variant course's sheet
  row(15, "all_controls", null),
  row(16, "setter", null, { setter: { index: 2 } }),
  row(17, "setter", null, { setter: { index: 1 } }),
  row(18, "setter", 2, { setter: { index: 1 }, name: "Short setter 1" }),
  row(19, "course", 2, { templateId: null }),                    // Short's only sheet, without a template
  row(20, "all_controls", null, { sortOrder: 5 }),               // a second all-controls row
  row(21, "course", 99),                                         // a course the list does not have
];

describe("Layout mode's Maps list (course-layout.md §2; K1)", () => {
  const groups = mapsListOf(rows, courses);

  it("groups: Courses, Whole event, Setter maps (always: it is where setter maps are made, K11), Other maps only when it holds something", () => {
    expect(groups.map((g) => g.id)).toEqual(["courses", "event", "setter", "other"]);
    expect(mapsListOf([], courses).map((g) => g.id)).toEqual(["courses", "event", "setter"]);
    expect(mapsListOf([], []).map((g) => [g.id, g.entries.length])).toEqual([["courses", 0], ["event", 1], ["setter", 0]]);
  });

  it("every row is in the list exactly once", () => {
    const seqs = flatEntries(groups).flatMap((e) => (e.sheet === null ? [] : [e.sheet]));
    expect([...seqs].sort((a, b) => a - b)).toEqual(rows.map((r) => r.seq).sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it("Courses: every root or plain course in the given order, with or without a sheet; a variant course is not an entry", () => {
    const entries = groups[0].entries;
    expect(entries.map((e) => [e.key, e.label, e.sheet])).toEqual([[courseKey(1), "Long", 11], [courseKey(2), "Short", 19], [courseKey(3), "Relay", null]]);
    expect(entries.every((e) => e.kind === "course")).toBe(true);
  });

  it("an old class row (K14) is marked frozen wherever it lands; no other entry is", () => {
    const rows = [row(1, "course", 1), row(2, "course", 1, { class: { seq: 7 }, name: "H21" }), row(3, "course", 99, { class: { seq: 8 }, name: "Stray" }), row(4, "all_controls", null)];
    const groups = mapsListOf(rows, [{ id: 1, name: "Blå" }]);
    expect(flatEntries(groups).map((e) => [e.key, e.kind, e.frozen])).toEqual([
      ["course:1", "course", false],
      ["sheet:2", "class", true],
      ["all-controls", "all-controls", false],
      ["sheet:3", "other", true],
    ]);
  });

  it("an old setter map of one course (K11) is frozen and named as one, in the Setter maps group after the event's; a removed course's is in Other maps; the event's setter maps are not frozen", () => {
    const rows = [
      row(1, "course", 1),
      row(2, "setter", null, { setter: { index: 1 } }),
      row(3, "setter", 1, { setter: { index: 1 }, name: "Blå · Setter 1" }),
      row(4, "setter", 99, { setter: { index: 1 }, name: "Borta · Setter 1" }),
      row(5, "setter", 1, { setter: { index: 2 }, name: "Blå · Setter 2", templateId: null }),
    ];
    const groups = mapsListOf(rows, [{ id: 1, name: "Blå" }]);
    expect(groups.map((g) => [g.id, g.entries.map((e) => [e.key, e.kind, e.course, e.frozen, e.oldSetter, mapsEntryTag(e)])])).toEqual([
      ["courses", [["course:1", "course", 1, false, false, null]]],
      ["event", [["all-controls", "all-controls", null, false, false, "noMap"]]],
      ["setter", [
        ["sheet:2", "setter", null, false, false, null],
        ["sheet:3", "setter", 1, true, true, "oldSetter"],
        // Named as an old setter map also without a template: Delete is all that is left for it.
        ["sheet:5", "setter", 1, true, true, "oldSetter"],
      ]],
      ["other", [["sheet:4", "other", null, true, true, "oldSetter"]]],
    ]);
    // The stored name, never the list's "Setter n".
    expect(entryOf(groups, "sheet:3")).toMatchObject({ label: "Blå · Setter 1", setterIndex: null });
  });

  it("the tag beside a name: no map, an old class row (also one whose template is gone), no layout, else none", () => {
    const rows = [row(1, "course", 1), row(2, "course", 1, { class: { seq: 7 } }), row(3, "course", 1, { class: { seq: 8 }, templateId: null }), row(4, "setter", null, { templateId: null })];
    const tags = Object.fromEntries(flatEntries(mapsListOf(rows, [{ id: 1, name: "Blå" }, { id: 2, name: "Gul" }])).map((e) => [e.key, mapsEntryTag(e)]));
    expect(tags).toMatchObject({ "course:1": null, "sheet:2": "oldClass", "sheet:3": "oldClass", "course:2": "noMap", "sheet:4": "noLayout" });
  });

  it("a course's entry is its first own sheet with a template; the others are nested: own sheets, class sheets, variant courses' sheets", () => {
    const [long, short, relay] = groups[0].entries;
    expect(long.children.map((e) => [e.key, e.kind, e.label, e.course])).toEqual([
      ["sheet:10", "sheet", "Row 10", 1],
      ["sheet:12", "sheet", "Long part 2", 1],
      ["sheet:13", "class", "H21", 1],
    ]);
    expect(short.children).toEqual([]);
    // The variant course's sheet belongs to its root.
    expect(relay.children.map((e) => [e.key, e.kind, e.course])).toEqual([["sheet:14", "variant", 3]]);
  });

  it("a sheet without a template is the course's entry only when it has no other, tagged noLayout", () => {
    expect(groups[0].entries[1]).toMatchObject({ sheet: 19, noLayout: true });
    const both = mapsListOf([row(1, "course", 1, { templateId: null }), row(2, "course", 1, { sortOrder: 3 })], courses)[0].entries[0];
    expect(both).toMatchObject({ sheet: 2, noLayout: false });
    expect(both.children.map((e) => [e.sheet, e.noLayout])).toEqual([[1, true]]);
  });

  it("Whole event: All controls is always an entry, with a stable key", () => {
    expect(groups[1].entries).toMatchObject([{ key: ALL_CONTROLS_KEY, kind: "all-controls", sheet: 15, course: null, label: null }]);
    expect(mapsListOf([], courses)[1].entries).toMatchObject([{ key: ALL_CONTROLS_KEY, sheet: null, noLayout: false }]);
  });

  it("Setter maps: the event's first by setter number (the list's own words), then the old ones of a course under their stored names", () => {
    expect(groups[2].entries.map((e) => [e.sheet, e.course, e.label, e.setterIndex])).toEqual([
      [17, null, null, 1], [16, null, null, 2], [18, 2, "Short setter 1", null],
    ]);
  });

  it("Other maps: what nothing else took", () => {
    expect(groups[3].entries.map((e) => [e.sheet, e.kind, e.course])).toEqual([[21, "other", null], [20, "other", null]]);
  });

  it("finds an entry by key and by sheet", () => {
    expect(entryOf(groups, "sheet:13")?.label).toBe("H21");
    expect(entryOf(groups, "sheet:999")).toBeNull();
    expect(entryOfSheet(groups, 11)?.key).toBe(courseKey(1));
    expect(entryOfSheet(groups, 999)).toBeNull();
  });

  describe("what is shown (one rule)", () => {
    it("no pick: the selected course's entry; nothing without a course or for a course the list lacks", () => {
      expect(shownEntryOf(groups, null, 2)?.key).toBe(courseKey(2));
      expect(shownEntryOf(groups, null, null)).toBeNull();
      expect(shownEntryOf(groups, null, 99)).toBeNull();
    });

    it("a pick is shown while its entry exists and the course is the one it was picked under", () => {
      const setter = entryOf(groups, "sheet:17")!;
      const pick = pickOf(setter, 1);
      expect(pick).toEqual({ key: "sheet:17", course: 1 });
      expect(shownEntryOf(groups, pick, 1)?.key).toBe("sheet:17");
      // 11-layout-model §1 issue 1: the stuck sheet. Another course picked (Course mode's picker): its entry, not the setter map.
      expect(shownEntryOf(groups, pick, 2)?.key).toBe(courseKey(2));
      // Its row deleted: the selected course's entry.
      expect(shownEntryOf(mapsListOf(rows.filter((r) => r.seq !== 17), courses), pick, 1)?.key).toBe(courseKey(1));
    });

    it("a pick lapses when the course moves away: back on the first course, its own map (A, B, A)", () => {
      const pick = pickOf(entryOf(groups, ALL_CONTROLS_KEY)!, 1);
      expect(keptPick(pick, 1)).toBe(pick);
      const afterB = keptPick(pick, 2);
      expect(afterB).toBeNull();
      expect(shownEntryOf(groups, keptPick(afterB, 1), 1)?.key).toBe(courseKey(1));
      expect(keptPick(null, 1)).toBeNull();
    });

    it("a pick of an entry with a course is under that course", () => {
      expect(pickOf(entryOf(groups, "sheet:13")!, 2)).toEqual({ key: "sheet:13", course: 1 });
      expect(pickOf(entryOf(groups, ALL_CONTROLS_KEY)!, null)).toEqual({ key: ALL_CONTROLS_KEY, course: null });
      expect(shownEntryOf(groups, { key: ALL_CONTROLS_KEY, course: null }, null)?.key).toBe(ALL_CONTROLS_KEY);
    });

    it("the stable keys survive their sheet: All controls stays picked across its create and delete", () => {
      const pick = { key: ALL_CONTROLS_KEY, course: 1 };
      expect(shownEntryOf(mapsListOf([], courses), pick, 1)).toMatchObject({ key: ALL_CONTROLS_KEY, sheet: null });
      expect(shownEntryOf(groups, pick, 1)).toMatchObject({ key: ALL_CONTROLS_KEY, sheet: 15 });
    });
  });

  it("the arrow keys step through the entries in list order without wrapping; Home and End", () => {
    const keys = flatEntries(groups).map((e) => e.key);
    expect(keys.slice(0, 5)).toEqual([courseKey(1), "sheet:10", "sheet:12", "sheet:13", courseKey(2)]);
    expect(stepEntry(groups, courseKey(1), "down")).toBe("sheet:10");
    expect(stepEntry(groups, courseKey(1), "up")).toBe(courseKey(1));
    expect(stepEntry(groups, keys[keys.length - 1], "down")).toBe(keys[keys.length - 1]);
    expect(stepEntry(groups, "sheet:13", "home")).toBe(courseKey(1));
    expect(stepEntry(groups, null, "end")).toBe(keys[keys.length - 1]);
    expect(stepEntry(groups, "gone", "down")).toBe(courseKey(1));
    expect(stepEntry([], null, "down")).toBeNull();
  });

  it("the canvas follows the shown map", () => {
    expect(canvasViewOf(entryOf(groups, ALL_CONTROLS_KEY))).toBe("all");
    expect(canvasViewOf(entryOf(groups, "sheet:17"))).toBe("all");
    // K2: a course's setter map prints no course either.
    expect(canvasViewOf(entryOf(groups, "sheet:18"))).toBe("all");
    expect(canvasViewOf(entryOf(groups, "sheet:13"))).toBe("course");
    expect(canvasViewOf(entryOf(groups, courseKey(1)))).toBe("course");
    expect(canvasViewOf(null)).toBe("course");
  });
});

import { describe, expect, it } from "vitest";
import { descriptionSheetsUrl, exportEntries, offlineMapQueries, PRINT_QUALITIES, withExportOptions, withFlattenQuery } from "../export-menu";
import { PRINT_QUALITIES as SHARED_QUALITIES } from "@oxygen/shared/print";

const base = { nameId: "my event", courseSeq: 3, sheetSeq: null, canEdit: true };
const classes = [{ seq: 9, name: "H21" }, { seq: 4, name: "D21" }];

describe("exportEntries (course-layout.md §7)", () => {
  it("lists the phase-1 entries on the existing routes", () => {
    const e = exportEntries(base);
    expect(e.map((x) => x.id)).toEqual(["sheet", "course", "all", "allControls", "setter", "offline", "descriptions", "iofxml", "ppen"]);
    const by = Object.fromEntries(e.map((x) => [x.id, x]));
    expect(by.course.url).toBe("/api/maps/my%20event/maps.pdf?courses=3");
    expect(by.all.url).toBe("/api/maps/my%20event/maps.pdf");
    expect(by.allControls.url).toBe("/api/maps/my%20event/maps.pdf?allControls=1");
    expect(by.iofxml.url).toBe("/api/export/course-data?name=my+event&format=iofxml");
    expect(by.ppen.url).toBe("/api/export/course-data?name=my+event&format=ppen");
  });

  it("ensures the sheets before a map export: the course's, or every course's", () => {
    const by = Object.fromEntries(exportEntries(base).map((x) => [x.id, x]));
    expect(by.course.ensure).toEqual({ courseId: 3 });
    expect(by.all.ensure).toEqual({});
    // The all-controls sheet is created on demand (E-pages).
    expect(by.allControls.ensure).toEqual({ allControls: true });
    expect(by.iofxml.ensure).toBeNull();
  });

  it("this sheet: Layout mode's shown sheet, as it is (E-pages)", () => {
    let by = Object.fromEntries(exportEntries(base).map((x) => [x.id, x]));
    expect(by.sheet.disabled).toBe(true);
    by = Object.fromEntries(exportEntries({ ...base, sheetSeq: 12 }).map((x) => [x.id, x]));
    expect(by.sheet).toMatchObject({ disabled: false, url: "/api/maps/my%20event/maps.pdf?maps=12", ensure: null });
  });

  it("this course needs a course; the course's classes are listed, one entry each, after the course's (K14)", () => {
    const by = Object.fromEntries(exportEntries({ ...base, courseSeq: null }).map((x) => [x.id, x]));
    expect(by.course.disabled).toBe(true);
    expect(by.class).toBeUndefined();
    expect(by.all.disabled).toBe(false);
    const e = exportEntries({ ...base, classes });
    expect(e.map((x) => x.id)).toEqual(["sheet", "course", "class", "class", "all", "allControls", "setter", "offline", "descriptions", "iofxml", "ppen"]);
    // In the order given (the course's class list), each by its seq, named by the class.
    expect(e.filter((x) => x.id === "class")).toEqual([
      { id: "class", classSeq: 9, url: "/api/maps/my%20event/maps.pdf?classes=9", ensure: { courseId: 3 }, disabled: false, labelValues: { name: "H21" } },
      { id: "class", classSeq: 4, url: "/api/maps/my%20event/maps.pdf?classes=4", ensure: { courseId: 3 }, disabled: false, labelValues: { name: "D21" } },
    ]);
  });

  it("without courses.edit nothing is created first", () => {
    expect(exportEntries({ ...base, classes, canEdit: false }).every((x) => x.ensure === null)).toBe(true);
  });

  it("description sheets open a dialog: nothing to ensure, never disabled (course-print.md §6.4)", () => {
    const by = Object.fromEntries(exportEntries({ ...base, courseSeq: null, canEdit: false }).map((x) => [x.id, x]));
    expect(by.descriptions).toMatchObject({ ensure: null, disabled: false, dialog: "descriptions" });
    expect(by.descriptions.url).toBe("/api/maps/my%20event/descriptions.pdf");
    expect(by.course.dialog).toBeUndefined();
  });

  it("setter maps: every setter sheet (`?setter=1`), nothing ensured, never disabled (course-layout.md §7, §8)", () => {
    for (const s of [base, { ...base, courseSeq: null, canEdit: false }]) {
      const by = Object.fromEntries(exportEntries(s).map((x) => [x.id, x]));
      expect(by.setter).toMatchObject({ url: "/api/maps/my%20event/maps.pdf?setter=1", ensure: null, disabled: false });
    }
  });
});

describe("exportEntries of a course with variants (F8; course-layout.md §7)", () => {
  const variants = [{ key: "AB", runnerCount: 12 }, { key: "BA", runnerCount: 11 }];

  it("this course names its variants and prints them all; this variant, all variations and one map per runner follow it", () => {
    const e = exportEntries({ ...base, variants, variantKey: "BA", classes: classes.slice(0, 1) });
    expect(e.map((x) => x.id)).toEqual(["sheet", "course", "variant", "allVariations", "courseRunners", "class", "all", "allControls", "setter", "offline", "descriptions", "iofxml", "ppen"]);
    const by = Object.fromEntries(e.map((x) => [x.id, x]));
    expect(by.course).toMatchObject({ url: "/api/maps/my%20event/maps.pdf?courses=3", labelValues: { count: 2 } });
    expect(by.variant).toMatchObject({ url: "/api/maps/my%20event/maps.pdf?variants=3%3ABA", ensure: { courseId: 3 }, disabled: false, labelValues: { key: "BA", count: 11 } });
    expect(by.allVariations).toMatchObject({ url: "/api/maps/my%20event/maps.pdf?allVariations=3", ensure: { courseId: 3 }, disabled: false });
    expect(by.courseRunners).toMatchObject({ url: "/api/maps/my%20event/maps.pdf?courses=3&copies=runners", ensure: { courseId: 3 }, disabled: false, labelValues: { count: 23 } });
  });

  it("this variant needs a shown key the course has; one map per runner needs a runner; without courses.edit nothing is ensured", () => {
    let by = Object.fromEntries(exportEntries({ ...base, variants, variantKey: null }).map((x) => [x.id, x]));
    expect(by.variant).toMatchObject({ disabled: true, labelValues: { key: "", count: 0 } });
    by = Object.fromEntries(exportEntries({ ...base, variants, variantKey: "ZZ" }).map((x) => [x.id, x]));
    expect(by.variant.disabled).toBe(true);
    by = Object.fromEntries(exportEntries({ ...base, variants: variants.map((v) => ({ ...v, runnerCount: 0 })), variantKey: "AB" }).map((x) => [x.id, x]));
    expect(by.courseRunners.disabled).toBe(true);
    by = Object.fromEntries(exportEntries({ ...base, canEdit: false, variants, variantKey: "AB" }).map((x) => [x.id, x]));
    expect([by.variant.ensure, by.allVariations.ensure, by.courseRunners.ensure]).toEqual([null, null, null]);
  });

  it("a course without variants has none of the variant entries, and this course no count", () => {
    const by = Object.fromEntries(exportEntries({ ...base, variants: [] }).map((x) => [x.id, x]));
    expect([by.variant, by.allVariations, by.courseRunners]).toEqual([undefined, undefined, undefined]);
    expect(by.course.labelValues).toBeUndefined();
  });
});

describe("descriptionSheetsUrl", () => {
  it("names the classes, the copies mode and the cell size", () => {
    expect(descriptionSheetsUrl("my event", { classSeqs: [4, 2], copies: "count", cell: 6 })).toBe("/api/maps/my%20event/descriptions.pdf?classes=4%2C2&copies=count&cell=6");
    expect(descriptionSheetsUrl("e", { classSeqs: [1], copies: "fill", cell: 5 })).toBe("/api/maps/e/descriptions.pdf?classes=1&copies=fill&cell=5");
    expect(descriptionSheetsUrl("e", { classSeqs: [1], copies: 12, cell: 7, gap: 3 })).toBe("/api/maps/e/descriptions.pdf?classes=1&copies=12&cell=7&gap=3");
  });
});

describe("offlineMapQueries (course-print.md §8.6 \"Offline\", G17)", () => {
  it("the offline entry is an action, not a download", () => {
    const by = Object.fromEntries(exportEntries(base).map((x) => [x.id, x]));
    expect(by.offline).toMatchObject({ action: "offline", ensure: null, disabled: false });
  });

  it("every map export the menu and the Courses page can issue, normalised and once", () => {
    const q = offlineMapQueries({
      nameId: "my event",
      courses: [{ seq: 1, parentSeq: null }, { seq: 2, parentSeq: null }, { seq: 5, parentSeq: 2 }],
      variants: new Map([[2, [{ key: "A", runnerCount: 3 }, { key: "B", runnerCount: 0 }]]]),
      classes: [{ seq: 9, courseSeq: 1 }, { seq: 10, courseSeq: null }],
      sheetSeqs: [4, 6],
    });
    expect(q).toEqual([
      "",
      "?allControls=1",
      "?setter=1",
      "?courses=1",
      "?courses=2",
      "?allVariations=2",
      "?copies=runners&courses=2",
      `?${new URLSearchParams({ variants: "2:A" })}`,
      `?${new URLSearchParams({ variants: "2:B" })}`,
      "?classes=9",
      "?classes=10",
      "?maps=4",
      "?maps=6",
    ]);
    // A variant course prints through its root (no ?courses=5); no descriptions, IOF XML or Purple Pen.
    expect(q.some((x) => x.includes("courses=5") || x.includes("format="))).toBe(false);
  });

  it("a root without assigned runners has no per-runner export", () => {
    const q = offlineMapQueries({ nameId: "e", courses: [{ seq: 2, parentSeq: null }], variants: new Map([[2, [{ key: "A", runnerCount: 0 }]]]), classes: [], sheetSeqs: [] });
    expect(q).not.toContain("?copies=runners&courses=2");
    expect(q).toContain("?allVariations=2");
  });
});

describe("withExportOptions (M5a, course-print.md §6.3 \"Flatten transparency\")", () => {
  const maps = "/api/maps/my%20event/maps.pdf";
  it("leaves every URL as it is without Flatten ticked", () => {
    for (const url of [maps, `${maps}?courses=3`, "/api/export/course-data?name=e&format=ppen"]) {
      expect(withExportOptions(url, {})).toBe(url);
      expect(withExportOptions(url, { flatten: false })).toBe(url);
    }
  });
  it("adds flatten=1 to a maps.pdf export and keeps its other parameters", () => {
    expect(withExportOptions(maps, { flatten: true })).toBe(`${maps}?flatten=1`);
    expect(withExportOptions(`${maps}?courses=3&copies=runners`, { flatten: true })).toBe(`${maps}?courses=3&copies=runners&flatten=1`);
    expect(withExportOptions(`${maps}?variants=3%3AAB`, { flatten: true })).toBe(`${maps}?variants=3%3AAB&flatten=1`);
    // Already there: set once.
    expect(withExportOptions(`${maps}?flatten=1&maps=2`, { flatten: true })).toBe(`${maps}?flatten=1&maps=2`);
  });
  it("leaves every other file alone", () => {
    for (const e of exportEntries({ nameId: "e", courseSeq: 3, sheetSeq: null, canEdit: true })) {
      if (e.url.includes("/maps.pdf")) expect(withExportOptions(e.url, { flatten: true })).toMatch(/[?&]flatten=1(&|$)/);
      else expect(withExportOptions(e.url, { flatten: true })).toBe(e.url);
    }
  });
  it("never reaches the offline set: a device stores no flatten export", () => {
    const q = offlineMapQueries({ nameId: "e", courses: [{ seq: 2, parentSeq: null }], variants: new Map(), classes: [{ seq: 5, courseSeq: 2 }], sheetSeqs: [1] });
    expect(q.length).toBeGreaterThan(0);
    expect(q.some((x) => /flatten|quality/.test(x))).toBe(false);
  });
});

describe("withFlattenQuery (M5a, the Courses page's exports)", () => {
  it("adds flatten=1 to an empty query, one with and without '?', once", () => {
    expect(withFlattenQuery("")).toBe("?flatten=1");
    expect(withFlattenQuery("?courses=3")).toBe("?courses=3&flatten=1");
    expect(withFlattenQuery("allControls=1")).toBe("?allControls=1&flatten=1");
    expect(withFlattenQuery("?flatten=1&maps=2")).toBe("?flatten=1&maps=2");
    expect(withFlattenQuery(`?${new URLSearchParams({ variants: "4:AB" })}`)).toBe("?variants=4%3AAB&flatten=1");
  });
});

describe("PrintExportSettings' quality list", () => {
  it("is the shared print module's, in its order", () => {
    expect([...PRINT_QUALITIES]).toEqual([...SHARED_QUALITIES]);
  });
});

import { describe, it, expect } from "vitest";
import { applyFilters } from "../filter";
import { createClassAnchors } from "../anchors/class-anchors";
import { createCourseAnchors } from "../anchors/course-anchors";
import {
  createControlAnchors,
  controlFieldState,
  buildControlOrdinals,
  coursesMatchingName,
  courseControlPositions,
  focusedCourse,
} from "../anchors/control-anchors";
import { createCardAnchors, type CardListItem } from "../anchors/card-anchors";
import { createTrackAnchors, type TrackRow } from "../anchors/track-anchors";
import { createClubAnchors } from "../anchors/club-anchors";
import { createBackupPunchAnchors, type BackupPunchRow } from "../anchors/backup-punch-anchors";
import { createStartListAnchors } from "../anchors/start-list-anchors";
import { createResultAnchors } from "../anchors/result-anchors";
import type { AnchorDef } from "../types";
import type {
  ClassSummary,
  CourseSummary,
  ControlInfo,
  ClubSummary,
  StartListEntry,
  ResultEntry,
} from "@oxygen/shared";
import { ControlStatus, RunnerStatus } from "@oxygen/shared";

const lbl = (k: string) => k;
/** The D0 site fields of `ControlInfo` (course-layer.md §6). */
const SITE = { kind: "control" as const, circleGaps: [], notes: "", checkedAt: null, version: "0" };

// ─── Class anchors ─────────────────────────────────────────
describe("class anchors", () => {
  const anchors = createClassAnchors(lbl) as AnchorDef<ClassSummary>[];
  const classes: ClassSummary[] = [
    {
      id: 1, name: "H21", courseId: 1, courseName: "Lång", courseIds: [1],
      courseNames: ["Lång"], runnerCount: 30, sortIndex: 10, sex: "M",
      lowAge: 0, highAge: 0, freeStart: false, noTiming: false,
      allowQuickEntry: true, classType: "Elite", classFee: 200, maxTime: 0,
    },
    {
      id: 2, name: "D21", courseId: 2, courseName: "Medel", courseIds: [2, 3],
      courseNames: ["Medel-A", "Medel-B"], runnerCount: 18, sortIndex: 20, sex: "F",
      lowAge: 0, highAge: 0, freeStart: true, noTiming: false,
      allowQuickEntry: false, classType: "", classFee: 200, maxTime: 6000,
    },
    {
      id: 3, name: "Öppen 1", courseId: 0, courseName: "", courseIds: [],
      courseNames: [], runnerCount: 0, sortIndex: 30, sex: "",
      lowAge: 0, highAge: 0, freeStart: true, noTiming: true,
      allowQuickEntry: true, classType: "Open", classFee: 0, maxTime: 0,
    },
  ];

  it("filters by name contains", () => {
    const tokens = [{ id: "1", anchor: "name", operator: "contains" as const, value: "21" }];
    expect(applyFilters(classes, tokens, anchors).map((c) => c.id)).toEqual([1, 2]);
  });

  it("filters by sex", () => {
    const tokens = [{ id: "1", anchor: "sex", operator: "eq" as const, value: "men" }];
    expect(applyFilters(classes, tokens, anchors).map((c) => c.id)).toEqual([1]);
  });

  it("filters by runners gte", () => {
    const tokens = [{ id: "1", anchor: "runners", operator: "gte" as const, value: "20" }];
    expect(applyFilters(classes, tokens, anchors).map((c) => c.id)).toEqual([1]);
  });

  it("filters by forked yes", () => {
    const tokens = [{ id: "1", anchor: "forked", operator: "eq" as const, value: "yes" }];
    expect(applyFilters(classes, tokens, anchors).map((c) => c.id)).toEqual([2]);
  });

  it("filters by quickEntry no", () => {
    const tokens = [{ id: "1", anchor: "quickEntry", operator: "eq" as const, value: "no" }];
    expect(applyFilters(classes, tokens, anchors).map((c) => c.id)).toEqual([2]);
  });
});

// ─── Course anchors ────────────────────────────────────────
describe("course anchors", () => {
  const anchors = createCourseAnchors(lbl) as AnchorDef<CourseSummary>[];
  const courses: CourseSummary[] = [
            { id: 1, name: "Lång", controls: "31;42;55", controlCount: 3, length: 5200, climb: 100, numberOfMaps: 30, orderMode: "ordered", firstAsStart: false, lastAsFinish: true, startControlId: null, finishControlId: null, descriptionInstructions: null, labelOffsets: {}, version: "0", parentCourseId: null, variantKey: null },
    { id: 2, name: "Medel", controls: "31;42", controlCount: 2, length: 3200, climb: 50, numberOfMaps: 20, orderMode: "ordered", firstAsStart: true, lastAsFinish: false, startControlId: null, finishControlId: null, descriptionInstructions: null, labelOffsets: {}, version: "0", parentCourseId: null, variantKey: null },
    { id: 3, name: "Kort", controls: "31", controlCount: 1, length: 1500, climb: 20, numberOfMaps: 5, orderMode: "ordered", firstAsStart: true, lastAsFinish: true, startControlId: null, finishControlId: null, descriptionInstructions: null, labelOffsets: {}, version: "0", parentCourseId: null, variantKey: null },
  ];

  it("filters by length in km", () => {
    const tokens = [{ id: "1", anchor: "length", operator: "gte" as const, value: "3" }];
    expect(applyFilters(courses, tokens, anchors).map((c) => c.id)).toEqual([1, 2]);
  });

  it("filters by length in meters", () => {
    const tokens = [{ id: "1", anchor: "length", operator: "lt" as const, value: "2000" }];
    expect(applyFilters(courses, tokens, anchors).map((c) => c.id)).toEqual([3]);
  });

  it("filters by start (firstAsStart) yes", () => {
    const tokens = [{ id: "1", anchor: "start", operator: "eq" as const, value: "yes" }];
    expect(applyFilters(courses, tokens, anchors).map((c) => c.id)).toEqual([2, 3]);
  });

  it("filters by controls eq", () => {
    const tokens = [{ id: "1", anchor: "controls", operator: "eq" as const, value: "2" }];
    expect(applyFilters(courses, tokens, anchors).map((c) => c.id)).toEqual([2]);
  });

  // E-pages: the Maps page's template and print-status filters live on the Courses page.
  it("filters by layout and print status (the Courses page's overview)", () => {
    const withMaps = createCourseAnchors(lbl, ["A4 · Portrait · 1:10000"]);
    const rows = courses.map((c, i) => ({
      ...c,
      layouts: i === 0 ? ["A4 · Portrait · 1:10000"] : [],
      printStatus: (["ready", "noMap", "issues"] as const)[i],
    }));
    expect(withMaps.find((a) => a.key === "layout")!.suggest!("", undefined)).toEqual([{ key: "A4 · Portrait · 1:10000", label: "A4 · Portrait · 1:10000" }]);
    const byLayout = [{ id: "1", anchor: "layout", operator: "eq" as const, value: "a4 · portrait · 1:10000" }];
    expect(applyFilters(rows, byLayout, withMaps).map((c) => c.id)).toEqual([1]);
    const byStatus = [{ id: "1", anchor: "status", operator: "eq" as const, value: "issues" }];
    expect(applyFilters(rows, byStatus, withMaps).map((c) => c.id)).toEqual([3]);
    // Rows without the overview fields match neither.
    expect(applyFilters(courses, byStatus, withMaps)).toEqual([]);
  });
});

// ─── Control anchors ───────────────────────────────────────
describe("control anchors", () => {
  const anchors = createControlAnchors(lbl) as AnchorDef<ControlInfo>[];
  const ctrls: ControlInfo[] = [
    {
      id: 31, name: "", codes: "31", status: ControlStatus.OK, timeAdjust: 0, minTime: 0,
      runnerCount: 12,
      config: { radioType: "internal_radio", airPlus: "default", autosendMode: "last", batteryVoltage: 2.6, batteryLow: false, checkedAt: "2026-04-01T10:00:00Z", memoryClearedAt: null },
      units: [], description: null, ...SITE,
    },
    {
      id: 42, name: "Radio 1", codes: "42", status: ControlStatus.OK, timeAdjust: 0, minTime: 0,
      runnerCount: 5,
      config: { radioType: "public_radio", airPlus: "default", autosendMode: "last", batteryVoltage: 2.4, batteryLow: true, checkedAt: null, memoryClearedAt: null },
      units: [], description: null, ...SITE,
    },
    {
      id: 55, name: "Mål", codes: "55", status: ControlStatus.Finish, timeAdjust: 0, minTime: 0,
      runnerCount: 0, config: null, units: [], description: null, ...SITE, kind: "finish",
    },
    {
      id: 60, name: "", codes: "60", status: ControlStatus.OK, timeAdjust: 0, minTime: 0,
      runnerCount: 8,
      config: { radioType: "normal", airPlus: "default", autosendMode: "last", batteryVoltage: 3.0, batteryLow: false, checkedAt: "2026-04-02T10:00:00Z", memoryClearedAt: null },
      units: [], description: null, ...SITE,
    },
  ];

  it("filters by code eq matches id or codes", () => {
    const tokens = [{ id: "1", anchor: "code", operator: "eq" as const, value: "42" }];
    expect(applyFilters(ctrls, tokens, anchors).map((c) => c.id)).toEqual([42]);
  });

  it("filters by status finish", () => {
    const tokens = [{ id: "1", anchor: "status", operator: "eq" as const, value: "finish" }];
    expect(applyFilters(ctrls, tokens, anchors).map((c) => c.id)).toEqual([55]);
  });

  it("filters by radio internal", () => {
    const tokens = [{ id: "1", anchor: "radio", operator: "eq" as const, value: "internal" }];
    expect(applyFilters(ctrls, tokens, anchors).map((c) => c.id)).toEqual([31]);
  });

  it("filters by battery low", () => {
    const tokens = [{ id: "1", anchor: "battery", operator: "eq" as const, value: "low" }];
    expect(applyFilters(ctrls, tokens, anchors).map((c) => c.id)).toEqual([42]);
  });

  it("filters by battery ok", () => {
    const tokens = [{ id: "1", anchor: "battery", operator: "eq" as const, value: "ok" }];
    expect(applyFilters(ctrls, tokens, anchors).map((c) => c.id)).toEqual([60]);
  });

  it("filters by checked yes", () => {
    const tokens = [{ id: "1", anchor: "checked", operator: "eq" as const, value: "yes" }];
    expect(applyFilters(ctrls, tokens, anchors).map((c) => c.id)).toEqual([31, 60]);
  });

  it("filters by placed: still in the forest, collected, neither (slice L, §9 \"Field tasks\")", () => {
    const marks = new Map([[31, { out: { at: "a" }, collected: null }], [42, { out: { at: "a" }, collected: { at: "b" } }], [55, { out: null, collected: { at: "b" } }]]);
    const withMarks = createControlAnchors(lbl, undefined, undefined, marks) as AnchorDef<ControlInfo>[];
    const by = (value: string) => applyFilters(ctrls, [{ id: "1", anchor: "placed", operator: "eq" as const, value }], withMarks).map((c) => c.id);
    expect(by("yes")).toEqual([31]);
    expect(by("collected")).toEqual([42, 55]);
    expect(by("no")).toEqual([60]);
    expect(controlFieldState(undefined)).toBeNull();
    // Without the marks (not loaded yet): every control is "not placed".
    expect(applyFilters(ctrls, [{ id: "1", anchor: "placed", operator: "eq" as const, value: "no" }], anchors).map((c) => c.id)).toEqual([31, 42, 55, 60]);
  });
});

// ─── Control ordinal anchor ────────────────────────────────
describe("control ordinal anchor", () => {
  // Course A: 31 → 42 → 60; Course B: 42 → 31. Control 55 on no course.
  const ordinals = buildControlOrdinals([
    { controls: "31;42;60" },
    { controls: "42;31" },
  ]);
  const anchors = createControlAnchors(lbl, ordinals) as AnchorDef<ControlInfo>[];
  const mkCtrl = (id: number): ControlInfo => ({
    id, name: "", codes: String(id), status: ControlStatus.OK,
    timeAdjust: 0, minTime: 0, runnerCount: 0, config: null, units: [], description: null, ...SITE,
  });
  const ctrls = [mkCtrl(31), mkCtrl(42), mkCtrl(55), mkCtrl(60)];

  const run = (value: string, op: "eq" | "in" = "eq", negated = false) =>
    applyFilters(
      ctrls,
      [{ id: "1", anchor: "ordinal", operator: op, value, negated }],
      anchors,
    ).map((c) => c.id);

  it("ordinal:1 matches the first control of any course", () => {
    expect(run("1")).toEqual([31, 42]);
  });

  it("ordinal:2 matches second positions across courses", () => {
    expect(run("2")).toEqual([31, 42]);
  });

  it("ordinal:-1 matches the last control before finish of any course", () => {
    expect(run("-1")).toEqual([31, 60]);
  });

  it("ordinal:-2 matches the second-to-last control", () => {
    expect(run("-2")).toEqual([42]);
  });

  it("supports comma lists (in operator)", () => {
    expect(run("1,-1", "in")).toEqual([31, 42, 60]);
  });

  it("negation excludes matching controls", () => {
    expect(run("1", "eq", true)).toEqual([55, 60]);
  });

  it("controls on no course never match", () => {
    expect(run("3")).toEqual([60]);
    expect(run("99")).toEqual([]);
  });

  it("non-numeric values match nothing", () => {
    expect(run("first")).toEqual([]);
  });

  it("matches nothing when no course data is available", () => {
    const bare = createControlAnchors(lbl) as AnchorDef<ControlInfo>[];
    const tokens = [{ id: "1", anchor: "ordinal", operator: "eq" as const, value: "1" }];
    expect(applyFilters(ctrls, tokens, bare)).toEqual([]);
  });
});

describe("buildControlOrdinals", () => {
  it("assigns both from-start and from-end ordinals", () => {
    const map = buildControlOrdinals([{ controls: "31;42;60" }]);
    expect([...map.get(31)!].sort((a, b) => a - b)).toEqual([-3, 1]);
    expect([...map.get(42)!].sort((a, b) => a - b)).toEqual([-2, 2]);
    expect([...map.get(60)!].sort((a, b) => a - b)).toEqual([-1, 3]);
  });

  it("records every occurrence for repeated controls (butterfly)", () => {
    const map = buildControlOrdinals([{ controls: "31;42;31;60" }]);
    expect([...map.get(31)!].sort((a, b) => a - b)).toEqual([-4, -2, 1, 3]);
  });

  it("ignores empty and malformed tokens", () => {
    const map = buildControlOrdinals([{ controls: "31;;x;42;" }]);
    expect([...map.get(31)!].sort((a, b) => a - b)).toEqual([-2, 1]);
    expect([...map.get(42)!].sort((a, b) => a - b)).toEqual([-1, 2]);
    expect(map.size).toBe(2);
  });
});

// ─── Control course anchor ─────────────────────────────────
describe("control course anchor", () => {
  // Gul: 31 → 42 → 31 (butterfly). Vuxen lång: 42 → 60. Control 55 on no course.
  const courses = [
    { name: "Gul", controls: "31;42;31" },
    { name: "Vuxen lång", controls: "42;60" },
  ];
  const anchors = createControlAnchors(lbl, undefined, courses) as AnchorDef<ControlInfo>[];
  const mkCtrl = (id: number): ControlInfo => ({
    id, name: "", codes: String(id), status: ControlStatus.OK,
    timeAdjust: 0, minTime: 0, runnerCount: 0, config: null, units: [], description: null, ...SITE,
  });
  const ctrls = [mkCtrl(31), mkCtrl(42), mkCtrl(55), mkCtrl(60)];
  const run = (value: string, op: "eq" | "in" | "wildcard" = "eq", negated = false) =>
    applyFilters(ctrls, [{ id: "1", anchor: "course", operator: op, value, negated }], anchors).map((c) => c.id);

  it("course:<name> keeps the controls on that course, case-insensitively", () => {
    expect(run("Gul")).toEqual([31, 42]);
    expect(run("gul")).toEqual([31, 42]);
    expect(run("vuxen lång")).toEqual([42, 60]);
  });

  it("eq compares whole names", () => {
    expect(run("Vuxen")).toEqual([]);
  });

  it("wildcard reaches partial names", () => {
    expect(run("V*", "wildcard")).toEqual([42, 60]);
    expect(run("*u*", "wildcard")).toEqual([31, 42, 60]);
  });

  it("a comma list keeps controls on any of the courses", () => {
    expect(run("Gul,Vuxen lång", "in")).toEqual([31, 42, 60]);
  });

  it("negation keeps the controls not on the course", () => {
    expect(run("Gul", "eq", true)).toEqual([55, 60]);
  });

  it("an unknown course matches nothing", () => {
    expect(run("Blå")).toEqual([]);
  });

  it("suggests course names", () => {
    const course = anchors.find((a) => a.key === "course")!;
    expect(course.suggest!("vu", undefined).map((s) => s.key)).toEqual(["Vuxen lång"]);
    expect(course.suggest!("", undefined).map((s) => s.key)).toEqual(["Gul", "Vuxen lång"]);
  });

  it("keeps every control while the courses are not loaded", () => {
    const bare = createControlAnchors(lbl) as AnchorDef<ControlInfo>[];
    expect(applyFilters(ctrls, [{ id: "1", anchor: "course", operator: "eq", value: "Gul" }], bare).map((c) => c.id)).toEqual([31, 42, 55, 60]);
  });

  it("matches nothing when the event has no courses", () => {
    const none = createControlAnchors(lbl, undefined, []) as AnchorDef<ControlInfo>[];
    expect(applyFilters(ctrls, [{ id: "1", anchor: "course", operator: "eq", value: "Gul" }], none)).toEqual([]);
  });

  it("coursesMatchingName returns the matched course rows", () => {
    expect(coursesMatchingName(courses, "eq", "GUL").map((c) => c.name)).toEqual(["Gul"]);
    expect(coursesMatchingName(courses, "wildcard", "*u*").length).toBe(2);
  });
});

describe("focusedCourse", () => {
  const courses = [
    { name: "Gul", controls: "31;42" },
    { name: "Vuxen lång", controls: "42;60" },
    { name: "Vuxen kort", controls: "60" },
  ];
  const atom = (value: string, operator: "eq" | "in" | "wildcard" = "eq", negated = false) =>
    ({ id: value, anchor: "course", operator, value, negated });

  it("picks the one course a single course filter names", () => {
    expect(focusedCourse([atom("gul")], courses)?.name).toBe("Gul");
    expect(focusedCourse([atom("Vuxen l*", "wildcard")], courses)?.name).toBe("Vuxen lång");
    expect(focusedCourse([atom("Gul", "in")], courses)?.name).toBe("Gul");
  });

  it("ignores other anchors beside it", () => {
    expect(focusedCourse([atom("Gul"), { id: "n", anchor: "name", operator: "contains", value: "x" }], courses)?.name).toBe("Gul");
  });

  it("is null for no course, two courses, a negated one, or an OR group", () => {
    expect(focusedCourse([], courses)).toBeNull();
    expect(focusedCourse([atom("Gul,Vuxen kort", "in")], courses)).toBeNull();
    expect(focusedCourse([atom("Vuxen*", "wildcard")], courses)).toBeNull();
    expect(focusedCourse([atom("Gul"), atom("Vuxen kort")], courses)).toBeNull();
    expect(focusedCourse([atom("Gul", "eq", true)], courses)).toBeNull();
    expect(focusedCourse([{ kind: "or", id: "g", children: [atom("Gul")] }], courses)).toBeNull();
    expect(focusedCourse([atom("Blå")], courses)).toBeNull();
  });
});

describe("courseControlPositions", () => {
  it("gives 1-based places, every visit of a repeated control", () => {
    const map = courseControlPositions("31;42;31;;x;60");
    expect(map.get(31)).toEqual([1, 3]);
    expect(map.get(42)).toEqual([2]);
    expect(map.get(60)).toEqual([4]);
    expect(map.size).toBe(3);
  });
});

// ─── Card anchors ──────────────────────────────────────────
describe("card anchors", () => {
  const anchors = createCardAnchors(lbl) as AnchorDef<CardListItem>[];
  const cards: CardListItem[] = [
    {
      id: 1, cardNo: 8001234, cardType: "SIAC", batteryVoltage: 2.45,
      punchCount: 12, hasPunches: true, modified: "2026-04-25",
      runner: { id: 1, name: "A", clubName: "Skog", clubId: 1, className: "H21", status: 1, isRentalCard: true, cardReturned: false },
    },
    {
      id: 2, cardNo: 500123, cardType: "SI6", batteryVoltage: null,
      punchCount: 0, hasPunches: false, modified: "2026-04-25",
      runner: null,
    },
    {
      id: 3, cardNo: 2345678, cardType: "SI8", batteryVoltage: null,
      punchCount: 5, hasPunches: true, modified: "2026-04-25",
      runner: { id: 3, name: "C", clubName: "OK", clubId: 2, className: "D21", status: 0, isRentalCard: true, cardReturned: true },
    },
  ];

  it("filters by type SIAC", () => {
    const tokens = [{ id: "1", anchor: "type", operator: "eq" as const, value: "siac" }];
    expect(applyFilters(cards, tokens, anchors).map((c) => c.id)).toEqual([1]);
  });

  it("filters by linked no", () => {
    const tokens = [{ id: "1", anchor: "linked", operator: "eq" as const, value: "no" }];
    expect(applyFilters(cards, tokens, anchors).map((c) => c.id)).toEqual([2]);
  });

  it("filters by rental yes", () => {
    const tokens = [{ id: "1", anchor: "rental", operator: "eq" as const, value: "yes" }];
    expect(applyFilters(cards, tokens, anchors).map((c) => c.id)).toEqual([1, 3]);
  });

  it("filters by returned no (only rentals)", () => {
    const tokens = [{ id: "1", anchor: "returned", operator: "eq" as const, value: "no" }];
    expect(applyFilters(cards, tokens, anchors).map((c) => c.id)).toEqual([1]);
  });

  it("filters by punches > 0", () => {
    const tokens = [{ id: "1", anchor: "punches", operator: "gt" as const, value: "0" }];
    expect(applyFilters(cards, tokens, anchors).map((c) => c.id)).toEqual([1, 3]);
  });

  it("filters by battery low (siac)", () => {
    const tokens = [{ id: "1", anchor: "battery", operator: "eq" as const, value: "low" }];
    expect(applyFilters(cards, tokens, anchors).map((c) => c.id)).toEqual([1]);
  });

  it("a card stored as low is low at any voltage, and not ok", () => {
    const flagged = cards.map((c) => (c.id === 3 ? { ...c, batteryVoltage: 2.98, batteryLow: true } : c));
    const by = (value: string) =>
      applyFilters(flagged, [{ id: "1", anchor: "battery", operator: "eq" as const, value }], anchors).map((c) => c.id);
    expect(by("low")).toEqual([1, 3]);
    expect(by("ok")).toEqual([]);
  });

  it("filters by battery missing", () => {
    const tokens = [{ id: "1", anchor: "battery", operator: "eq" as const, value: "missing" }];
    expect(applyFilters(cards, tokens, anchors).map((c) => c.id)).toEqual([2, 3]);
  });
});

// ─── Track anchors ─────────────────────────────────────────
describe("track anchors", () => {
  const anchors = createTrackAnchors(lbl) as AnchorDef<TrackRow>[];
  const rows: TrackRow[] = [
    {
      id: 1, runnerId: 1, runnerName: "Anna", organisation: "OK Skog", classId: 1, className: "H21",
      color: "#e6194b", raceStartMs: 0,
      result: { status: "ok", timeMs: 1800000 }, syncedAt: "2026-04-25",
    },
    {
      id: 2, runnerId: 2, runnerName: "Erik", organisation: "IF Linné", classId: 2, className: "D21",
      color: "#ff0", raceStartMs: 0,
      result: { status: "mp", timeMs: 2400000 }, syncedAt: "2026-04-25",
    },
    {
      id: 3, runnerId: 3, runnerName: "Lisa", organisation: "OK Skog", classId: 1, className: "H21",
      color: "#0f0", raceStartMs: 0,
      result: null, syncedAt: "2026-04-25",
    },
  ];

  it("filters by status ok", () => {
    const tokens = [{ id: "1", anchor: "status", operator: "eq" as const, value: "ok" }];
    expect(applyFilters(rows, tokens, anchors).map((r) => r.id)).toEqual([1]);
  });

  it("filters by class H21", () => {
    const tokens = [{ id: "1", anchor: "class", operator: "eq" as const, value: "H21" }];
    expect(applyFilters(rows, tokens, anchors).map((r) => r.id)).toEqual([1, 3]);
  });

  it("filters by time lt 35:00", () => {
    const tokens = [{ id: "1", anchor: "time", operator: "lt" as const, value: "35:00" }];
    expect(applyFilters(rows, tokens, anchors).map((r) => r.id)).toEqual([1]);
  });

  it("filters by club contains", () => {
    const tokens = [{ id: "1", anchor: "club", operator: "contains" as const, value: "Skog" }];
    expect(applyFilters(rows, tokens, anchors).map((r) => r.id)).toEqual([1, 3]);
  });
});

// ─── Club anchors ──────────────────────────────────────────
describe("club anchors", () => {
  const anchors = createClubAnchors(lbl) as AnchorDef<ClubSummary>[];
  const clubs: ClubSummary[] = [
    { id: 1, name: "OK Skog", shortName: "Skog", runnerCount: 12, extId: 100 },
    { id: 2, name: "IF Linné", shortName: "Linné", runnerCount: 0, extId: 0 },
    { id: 3, name: "Halmstad SOK", shortName: "HSOK", runnerCount: 4, extId: 250 },
  ];

  it("filters by eventor yes", () => {
    const tokens = [{ id: "1", anchor: "eventor", operator: "eq" as const, value: "yes" }];
    expect(applyFilters(clubs, tokens, anchors).map((c) => c.id)).toEqual([1, 3]);
  });

  it("filters by runners gte 5", () => {
    const tokens = [{ id: "1", anchor: "runners", operator: "gte" as const, value: "5" }];
    expect(applyFilters(clubs, tokens, anchors).map((c) => c.id)).toEqual([1]);
  });

  it("filters by shortName contains", () => {
    const tokens = [{ id: "1", anchor: "shortName", operator: "contains" as const, value: "ok" }];
    expect(applyFilters(clubs, tokens, anchors).map((c) => c.id)).toEqual([3]);
  });
});

// ─── Backup punch anchors ──────────────────────────────────
describe("backup punch anchors", () => {
  const anchors = createBackupPunchAnchors(lbl) as AnchorDef<BackupPunchRow>[];
  const rows: BackupPunchRow[] = [
    {
      id: "00000000-0000-7000-8000-000000000001", controlId: 31, controlCodes: "31", controlName: "", cardNo: 12345,
      punchTime: 0, punchDatetime: null, subSecond: null, stationSerial: null,
      importedAt: "2026-04-25", pushedToPunch: false, runnerName: "Anna",
      runnerId: 1, runnerStatus: 0, registeredTime: 36000, matchStatus: "matched",
    },
    {
      id: "00000000-0000-7000-8000-000000000002", controlId: 42, controlCodes: "42", controlName: "Radio", cardNo: 67890,
      punchTime: 0, punchDatetime: null, subSecond: null, stationSerial: null,
      importedAt: "2026-04-25", pushedToPunch: false, runnerName: null,
      runnerId: null, runnerStatus: null, registeredTime: null, matchStatus: "no_runner",
    },
    {
      id: "00000000-0000-7000-8000-000000000003", controlId: 31, controlCodes: "31", controlName: "", cardNo: 11111,
      punchTime: 0, punchDatetime: null, subSecond: null, stationSerial: null,
      importedAt: "2026-04-25", pushedToPunch: true, runnerName: "Erik",
      runnerId: 2, runnerStatus: 0, registeredTime: null, matchStatus: "time_mismatch",
    },
  ];

  // IDs are UUIDv7 strings now (post-PG migration); shorten to the
  // last block in assertions so the tests stay readable.
  const idTail = (id: string) => id.slice(-1);

  it("filters by match anomalies", () => {
    const tokens = [{ id: "1", anchor: "match", operator: "eq" as const, value: "anomalies" }];
    expect(applyFilters(rows, tokens, anchors).map((r) => idTail(r.id))).toEqual([
      "2",
      "3",
    ]);
  });

  it("filters by match matched", () => {
    const tokens = [{ id: "1", anchor: "match", operator: "eq" as const, value: "matched" }];
    expect(applyFilters(rows, tokens, anchors).map((r) => idTail(r.id))).toEqual(["1"]);
  });

  it("filters by control 42", () => {
    const tokens = [{ id: "1", anchor: "control", operator: "eq" as const, value: "42" }];
    expect(applyFilters(rows, tokens, anchors).map((r) => idTail(r.id))).toEqual(["2"]);
  });

  it("filters by pushed yes", () => {
    const tokens = [{ id: "1", anchor: "pushed", operator: "eq" as const, value: "yes" }];
    expect(applyFilters(rows, tokens, anchors).map((r) => idTail(r.id))).toEqual(["3"]);
  });

  it("filters by card eq", () => {
    const tokens = [{ id: "1", anchor: "card", operator: "eq" as const, value: "67890" }];
    expect(applyFilters(rows, tokens, anchors).map((r) => idTail(r.id))).toEqual(["2"]);
  });
});

// ─── Start list anchors ────────────────────────────────────
describe("start list anchors", () => {
  const anchors = createStartListAnchors(lbl) as AnchorDef<StartListEntry>[];
  const entries: StartListEntry[] = [
    {
      id: 1, startNo: 1, name: "Anna", clubId: 1, clubName: "OK Skog",
      className: "H21", classId: 1, startTime: 36000, cardNo: 8001234, bib: "1",
      hasPunches: false, hasStarted: false,
    },
    {
      id: 2, startNo: 2, name: "Erik", clubId: 2, clubName: "IF Linné",
      className: "D21", classId: 2, startTime: 0, cardNo: 0, bib: "2",
      hasPunches: false, hasStarted: false,
    },
    {
      id: 3, startNo: 3, name: "Lisa", clubId: 1, clubName: "OK Skog",
      className: "H21", classId: 1, startTime: 37000, cardNo: 12345, bib: "3",
      hasPunches: true, hasStarted: true,
    },
  ];

  it("filters by club", () => {
    const tokens = [{ id: "1", anchor: "club", operator: "eq" as const, value: "OK Skog" }];
    expect(applyFilters(entries, tokens, anchors).map((e) => e.id)).toEqual([1, 3]);
  });

  it("filters by start assigned", () => {
    const tokens = [{ id: "1", anchor: "start", operator: "eq" as const, value: "assigned" }];
    expect(applyFilters(entries, tokens, anchors).map((e) => e.id)).toEqual([1, 3]);
  });

  it("filters by start in-forest", () => {
    const tokens = [{ id: "1", anchor: "start", operator: "eq" as const, value: "in-forest" }];
    expect(applyFilters(entries, tokens, anchors).map((e) => e.id)).toEqual([3]);
  });
});

// ─── Result anchors ────────────────────────────────────────
describe("result anchors", () => {
  const anchors = createResultAnchors(lbl) as AnchorDef<ResultEntry>[];
  const entries: ResultEntry[] = [
    {
      id: 1, place: 1, name: "Anna", clubId: 1, clubName: "OK Skog",
      className: "H21", classId: 1, startTime: 36000, finishTime: 39600,
      runningTime: 3600, timeBehind: 0, status: RunnerStatus.OK, startNo: 1,
      hasPunches: true, hasStarted: true,
    },
    {
      id: 2, place: 2, name: "Erik", clubId: 2, clubName: "IF Linné",
      className: "H21", classId: 1, startTime: 36100, finishTime: 39900,
      runningTime: 3800, timeBehind: 200, status: RunnerStatus.OK, startNo: 2,
      hasPunches: true, hasStarted: true,
    },
    {
      id: 3, place: 0, name: "Lisa", clubId: 1, clubName: "OK Skog",
      className: "H21", classId: 1, startTime: 36200, finishTime: 0,
      runningTime: 0, timeBehind: 0, status: RunnerStatus.MissingPunch, startNo: 3,
      hasPunches: true, hasStarted: true,
    },
  ];

  it("filters by status mp", () => {
    const tokens = [{ id: "1", anchor: "status", operator: "eq" as const, value: "mp" }];
    expect(applyFilters(entries, tokens, anchors).map((e) => e.id)).toEqual([3]);
  });

  it("filters by status finished", () => {
    const tokens = [{ id: "1", anchor: "status", operator: "eq" as const, value: "finished" }];
    expect(applyFilters(entries, tokens, anchors).map((e) => e.id)).toEqual([1, 2, 3]);
  });

  it("filters by place lte 1", () => {
    const tokens = [{ id: "1", anchor: "place", operator: "lte" as const, value: "1" }];
    expect(applyFilters(entries, tokens, anchors).map((e) => e.id)).toEqual([1]);
  });

  it("filters by time lt 6:10 (m:ss)", () => {
    const tokens = [{ id: "1", anchor: "time", operator: "lt" as const, value: "6:10" }];
    expect(applyFilters(entries, tokens, anchors).map((e) => e.id)).toEqual([1]);
  });
});

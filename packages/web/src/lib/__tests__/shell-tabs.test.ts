import { describe, it, expect } from "vitest";
import type { ContentSignals } from "@oxygen/shared";
import {
  ALL_TABS,
  computeTabLayout,
  shouldShowProgressiveHint,
  type ShellTabId,
} from "../shell-tabs";
import type { Capability } from "@oxygen/shared";

const empty: ContentSignals = {
  hasMap: false,
  hasClasses: false,
  hasCourses: false,
  hasRunners: false,
  hasResults: false,
};

function ids(tabs: { id: ShellTabId }[]): ShellTabId[] {
  return tabs.map((t) => t.id);
}

function assertPartition(signals: ContentSignals | null) {
  const { primary, overflow } = computeTabLayout(signals, null, true);
  const combined = [...ids(primary), ...ids(overflow)].sort();
  const all = ids(ALL_TABS).sort();
  expect(combined).toEqual(all);
  const overlap = ids(primary).filter((id) => ids(overflow).includes(id));
  expect(overlap).toEqual([]);
}

describe("computeTabLayout", () => {
  it("keeps never-primary tabs in overflow for every signal combination", () => {
    const combos: ContentSignals[] = [
      empty,
      { ...empty, hasRunners: true },
      { ...empty, hasResults: true },
      { ...empty, hasRunners: true, hasResults: true },
      { ...empty, hasMap: true, hasClasses: true, hasCourses: true },
    ];
    const neverPrimary: ShellTabId[] = [
      "event",
      "registration-trends",
      "clubs",
      "start-station",
      "finish-station",
      "card-readout",
      "backup-punches",
      "test-lab",
    ];
    for (const signals of combos) {
      assertPartition(signals);
      const { overflow } = computeTabLayout(signals, null, true);
      for (const id of neverPrimary) {
        expect(ids(overflow)).toContain(id);
      }
    }
    assertPartition(null);
  });

  it("has no Maps or Map templates tab (E-pages: folded into Courses and Layout mode)", () => {
    for (const layout of [computeTabLayout(empty, null, true), computeTabLayout(null, null, true), computeTabLayout({ ...empty, hasRunners: true }, null, true)]) {
      expect([...ids(layout.primary), ...ids(layout.overflow)]).not.toEqual(expect.arrayContaining(["maps"]));
      expect([...ids(layout.primary), ...ids(layout.overflow)]).not.toEqual(expect.arrayContaining(["map-templates"]));
    }
  });

  it("uses a planning bar for an empty event", () => {
    const { primary, overflow } = computeTabLayout(empty, null, true);
    expect(ids(primary)).toEqual([
      "dashboard",
      "classes",
      "courses",
      "controls",
      "course-editor",
    ]);
    expect(ids(overflow)).toContain("runners");
    expect(ids(overflow)).toContain("startlist");
    expect(ids(overflow)).toContain("results");
    expect(ids(overflow)).toContain("cards");
    expect(ids(overflow)).toContain("tracks");
    expect(shouldShowProgressiveHint(overflow)).toBe(true);
  });

  it("promotes runners/startlist/cards and demotes course-editor once there are entries", () => {
    const { primary, overflow } = computeTabLayout({ ...empty, hasRunners: true }, null, true);
    expect(ids(primary)).toEqual([
      "dashboard",
      "runners",
      "startlist",
      "classes",
      "courses",
      "controls",
      "cards",
    ]);
    expect(ids(overflow)).toContain("course-editor");
    expect(ids(overflow)).toContain("results");
    expect(ids(overflow)).toContain("tracks");
  });

  it("promotes results and tracks when there are results", () => {
    const { primary, overflow } = computeTabLayout(
      { ...empty, hasRunners: true, hasResults: true },
      null,
      true,
    );
    expect(ids(primary)).toContain("results");
    expect(ids(primary)).toContain("tracks");
    expect(ids(overflow)).not.toContain("results");
    expect(ids(overflow)).toContain("course-editor");
  });

  it("uses the legacy layout while dashboard signals are unknown", () => {
    const { primary, overflow } = computeTabLayout(null, null, true);
    expect(ids(primary)).toEqual([
      "dashboard",
      "runners",
      "startlist",
      "results",
      "classes",
      "courses",
      "controls",
      "cards",
      "tracks",
    ]);
    expect(ids(overflow)).toEqual([
      "event",
      "course-editor",
      "registration-trends",
      "clubs",
      "start-station",
      "finish-station",
      "card-readout",
      "backup-punches",
      "test-lab",
    ]);
    expect(shouldShowProgressiveHint(overflow)).toBe(false);
  });

  it("hides tabs the user lacks capability for", () => {
    const member = new Set<Capability>(["event.view", "results.view"]);
    const { primary, overflow } = computeTabLayout(empty, member);
    // Courses needs only event.view: without courses.view the page shows the
    // course names and the embargo until the day after the race.
    expect(ids(primary)).toEqual(["dashboard", "classes", "courses"]);
    expect(ids(overflow)).not.toContain("controls");
    expect(ids(overflow)).not.toContain("course-editor");
    expect(ids(overflow)).not.toContain("start-station");
  });

  it("cards needs race.operate — its data endpoints do too", () => {
    const member = new Set<Capability>(["event.view", "results.view"]);
    const withRunners = { ...empty, hasRunners: true };
    const forMember = computeTabLayout(withRunners, member);
    expect(ids(forMember.primary)).not.toContain("cards");
    expect(ids(forMember.overflow)).not.toContain("cards");

    const crew = new Set<Capability>(["event.view", "race.operate"]);
    const forCrew = computeTabLayout(withRunners, crew);
    expect([...ids(forCrew.primary), ...ids(forCrew.overflow)]).toContain("cards");
  });

  it("has no test-lab tab unless the event is a test event (API-06)", () => {
    for (const signals of [null, empty, { ...empty, hasRunners: true, hasResults: true }]) {
      for (const caps of [null, new Set<Capability>(["event.manage"])]) {
        const off = computeTabLayout(signals, caps);
        expect([...ids(off.primary), ...ids(off.overflow)]).not.toContain("test-lab");
        const on = computeTabLayout(signals, caps, true);
        expect(ids(on.overflow)).toContain("test-lab");
      }
    }
  });
});

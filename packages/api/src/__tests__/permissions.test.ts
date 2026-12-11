import { describe, it, expect } from "vitest";
import {
  ALL_CAPABILITIES,
  COMPLETION_CAPABILITIES,
  COURSE_CAPABILITIES,
  adminCoursesOpen,
  courseReleaseDate,
  coursesReleased,
  courseReleaseInstant,
  effectiveCapabilities,
  finishedCountMatters,
  isEventCompleted,
} from "../permissions.js";
import type { AuthUser } from "../auth.js";
import { SYSTEM_GROUP_CAPABILITIES } from "@oxygen/shared";

const member: AuthUser = {
  id: "u1",
  email: "m@x.se",
  displayName: "M",
  isAdmin: false,
  active: true,
};

const admin: AuthUser = { ...member, id: "a1", isAdmin: true };

describe("effectiveCapabilities", () => {
  it("returns every capability when auth is off", () => {
    expect(
      effectiveCapabilities({
        user: null,
        grants: [],
        eventCompleted: false,
        coursesReleased: false,
        authEnabled: false,
      }),
    ).toEqual(new Set(ALL_CAPABILITIES));
  });

  it("returns none when there is no user and auth is on", () => {
    expect(
      effectiveCapabilities({
        user: null,
        grants: [],
        eventCompleted: true,
        coursesReleased: false,
        authEnabled: true,
      }),
    ).toEqual(new Set());
  });

  it("returns every capability for an instance admin once courses are released", () => {
    expect(
      effectiveCapabilities({
        user: admin,
        grants: [],
        eventCompleted: true,
        coursesReleased: true,
        authEnabled: true,
      }),
    ).toEqual(new Set(ALL_CAPABILITIES));
  });

  it("gives an instance admin no course capability before release", () => {
    const caps = effectiveCapabilities({
      user: admin,
      grants: [],
      eventCompleted: true,
      coursesReleased: false,
      authEnabled: true,
    });
    expect(caps).toEqual(new Set(ALL_CAPABILITIES.filter((c) => !COURSE_CAPABILITIES.includes(c as never))));
    expect(caps.has("event.manage")).toBe(true);
    expect(caps.has("results.view")).toBe(true);
  });

  it("gives an instance admin the courses through an explicit grant before release", () => {
    const caps = effectiveCapabilities({
      user: admin,
      grants: [[...SYSTEM_GROUP_CAPABILITIES.courseSetter]],
      eventCompleted: false,
      coursesReleased: false,
      authEnabled: true,
    });
    expect(caps).toEqual(new Set(ALL_CAPABILITIES));
  });

  it("unions a single grant group", () => {
    expect(
      effectiveCapabilities({
        user: member,
        grants: [["event.view", "results.view"]],
        eventCompleted: false,
        coursesReleased: false,
        authEnabled: true,
      }),
    ).toEqual(new Set(["event.view", "results.view"]));
  });

  it("unions multiple grant groups", () => {
    expect(
      effectiveCapabilities({
        user: member,
        grants: [
          ["event.view", "courses.view"],
          ["event.view", "race.operate"],
        ],
        eventCompleted: false,
        coursesReleased: false,
        authEnabled: true,
      }),
    ).toEqual(new Set(["event.view", "courses.view", "race.operate"]));
  });

  it("adds event and results view on completion, but not courses (a finisher on race day)", () => {
    expect(
      effectiveCapabilities({
        user: member,
        grants: [],
        eventCompleted: true,
        coursesReleased: false,
        authEnabled: true,
      }),
    ).toEqual(new Set(["event.view", "results.view"]));
  });

  it("adds courses.view for every signed-in user once released", () => {
    expect(
      effectiveCapabilities({
        user: member,
        grants: [],
        eventCompleted: true,
        coursesReleased: true,
        authEnabled: true,
      }),
    ).toEqual(new Set(["event.view", "results.view", "courses.view"]));
  });

  it("keeps an explicit course grant before release", () => {
    const caps = effectiveCapabilities({
      user: member,
      grants: [[...SYSTEM_GROUP_CAPABILITIES.courseSetter]],
      eventCompleted: false,
      coursesReleased: false,
      authEnabled: true,
    });
    expect(caps.has("courses.view")).toBe(true);
    expect(caps.has("courses.edit")).toBe(true);
  });

  it("does not add mutate capabilities after the race", () => {
    const caps = effectiveCapabilities({
      user: member,
      grants: [["event.view", "results.view"]],
      eventCompleted: true,
      coursesReleased: false,
      authEnabled: true,
    });
    expect(caps.has("courses.edit")).toBe(false);
    expect(caps.has("event.manage")).toBe(false);
    expect(caps.has("race.operate")).toBe(false);
  });
});

// Controller capability (SLICES.md slice D, decision 4): control.check and a
// control's notes. Setters and event admins hold it; a controller group is
// `courses.view` + `courses.review` without `courses.edit`.
describe("courses.review", () => {
  it("is a capability, granted to the course-setter and event-admin system groups only", () => {
    expect(ALL_CAPABILITIES).toContain("courses.review");
    expect(SYSTEM_GROUP_CAPABILITIES.courseSetter).toContain("courses.review");
    expect(SYSTEM_GROUP_CAPABILITIES.eventAdmin).toContain("courses.review");
    expect(SYSTEM_GROUP_CAPABILITIES.raceCrew).not.toContain("courses.review");
    expect(SYSTEM_GROUP_CAPABILITIES.member).not.toContain("courses.review");
  });

  it("is not added by event completion", () => {
    const caps = effectiveCapabilities({
      user: member,
      grants: [["event.view"]],
      eventCompleted: true,
      coursesReleased: false,
      authEnabled: true,
    });
    expect(caps.has("courses.review")).toBe(false);
  });

  it("does not imply courses.edit", () => {
    const caps = effectiveCapabilities({
      user: member,
      grants: [["event.view", "courses.view", "courses.review"]],
      eventCompleted: false,
      coursesReleased: false,
      authEnabled: true,
    });
    expect(caps.has("courses.review")).toBe(true);
    expect(caps.has("courses.edit")).toBe(false);
  });
});

// `events.date` is a @db.Date (UTC midnight); "today" is the venue's date.
const stockholm = (day: string) => ({ date: new Date(`${day}T00:00:00Z`), timeZone: "Europe/Stockholm" });
const la = (day: string) => ({ date: new Date(`${day}T00:00:00Z`), timeZone: "America/Los_Angeles" });

describe("isEventCompleted", () => {
  it("treats a past date with no results as completed", () => {
    expect(isEventCompleted(stockholm("2020-01-01"), 0)).toBe(true);
  });

  it("treats race day as completed only with results", () => {
    const raceDay = Date.parse("2026-06-01T12:00:00Z");
    expect(isEventCompleted(stockholm("2026-06-01"), 1, raceDay)).toBe(true);
    expect(isEventCompleted(stockholm("2026-06-01"), 0, raceDay)).toBe(false);
  });

  it("treats a future date with no results as not completed", () => {
    expect(isEventCompleted(stockholm("2099-12-31"), 0)).toBe(false);
  });
});

describe("coursesReleased", () => {
  it("is closed on race day even with finishers", () => {
    expect(coursesReleased(stockholm("2026-06-01"), Date.parse("2026-06-01T20:00:00Z"))).toBe(false);
  });

  it("opens at midnight after the event date in the event's time zone", () => {
    // 22:30 UTC on race day is 00:30 the next day in Stockholm (summer, UTC+2).
    expect(coursesReleased(stockholm("2026-06-01"), Date.parse("2026-06-01T21:59:00Z"))).toBe(false);
    expect(coursesReleased(stockholm("2026-06-01"), Date.parse("2026-06-01T22:30:00Z"))).toBe(true);
  });

  it("uses the venue's date, not UTC, west of Greenwich", () => {
    // 03:00 UTC on 2 June is still 1 June (20:00) in Los Angeles.
    expect(coursesReleased(la("2026-06-01"), Date.parse("2026-06-02T03:00:00Z"))).toBe(false);
    expect(coursesReleased(la("2026-06-01"), Date.parse("2026-06-02T07:30:00Z"))).toBe(true);
  });

  it("does not open a Test Lab event to everyone before its date, but opens it to instance admins", () => {
    const testLab = { ...stockholm("2099-12-31"), isTestEvent: true };
    expect(coursesReleased(testLab)).toBe(false);
    expect(adminCoursesOpen(testLab)).toBe(true);
    expect(adminCoursesOpen(stockholm("2099-12-31"))).toBe(false);
  });

  it("opens the courses to instance admins on a venue box", () => {
    const prev = process.env.NODE_ROLE;
    process.env.NODE_ROLE = "venue";
    try {
      expect(adminCoursesOpen(stockholm("2099-12-31"))).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.NODE_ROLE;
      else process.env.NODE_ROLE = prev;
    }
  });

  it("falls back to the default zone for an unknown stored zone", () => {
    expect(coursesReleased({ date: new Date("2020-01-01T00:00:00Z"), timeZone: "Not/AZone" })).toBe(true);
  });

  it("names the day after the event as the release date", () => {
    expect(courseReleaseDate(stockholm("2026-06-30"))).toBe("2026-07-01");
    expect(courseReleaseDate(stockholm("2026-12-31"))).toBe("2027-01-01");
  });
});

// The finished-runner count runs on every authenticated request purely to
// decide whether completion should add event and results view. It is
// skipped whenever it cannot change the outcome.
describe("finishedCountMatters", () => {
  const future = stockholm("2099-12-31");
  it("is false when the date alone completes the event", () => {
    expect(finishedCountMatters([["courses.edit"]], stockholm("2020-01-01"))).toBe(false);
  });

  it("is false for an instance admin", () => {
    expect(finishedCountMatters([], future, true)).toBe(false);
  });

  it("is false when the grants already include every completion capability", () => {
    expect(finishedCountMatters([[...COMPLETION_CAPABILITIES]], future)).toBe(false);
    // Spread across groups counts too.
    expect(finishedCountMatters([["event.view"], ["results.view"]], future)).toBe(false);
  });

  it("is true for a current or future event whose grants leave a completion capability out", () => {
    expect(finishedCountMatters([["courses.view", "courses.edit"]], future)).toBe(true);
    expect(finishedCountMatters([], future)).toBe(true);
  });
});

describe("courseReleaseInstant", () => {
  const d = new Date("2026-12-13T00:00:00Z");
  it("is midnight after the date in the event's zone", () => {
    expect(new Date(courseReleaseInstant({ date: d, timeZone: "Europe/Stockholm" })).toISOString()).toBe(
      "2026-12-13T23:00:00.000Z",
    );
    expect(new Date(courseReleaseInstant({ date: d, timeZone: "Pacific/Kiritimati" })).toISOString()).toBe(
      "2026-12-13T10:00:00.000Z",
    );
    expect(new Date(courseReleaseInstant({ date: d, timeZone: "Etc/GMT+12" })).toISOString()).toBe(
      "2026-12-14T12:00:00.000Z",
    );
    expect(new Date(courseReleaseInstant({ date: d, timeZone: "Asia/Kathmandu" })).toISOString()).toBe(
      "2026-12-13T18:15:00.000Z",
    );
  });
  it("uses summer time and the default zone", () => {
    const s = new Date("2026-06-20T00:00:00Z");
    expect(new Date(courseReleaseInstant({ date: s, timeZone: "Europe/Stockholm" })).toISOString()).toBe(
      "2026-06-20T22:00:00.000Z",
    );
    expect(courseReleaseInstant({ date: s, timeZone: null })).toBe(
      courseReleaseInstant({ date: s, timeZone: "Europe/Stockholm" }),
    );
  });
  it("agrees with coursesReleased", () => {
    const ev = { date: d, timeZone: "America/New_York" };
    const at = courseReleaseInstant(ev);
    expect(coursesReleased(ev, at - 1)).toBe(false);
    expect(coursesReleased(ev, at)).toBe(true);
  });
});

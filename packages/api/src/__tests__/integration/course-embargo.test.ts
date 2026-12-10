/**
 * The course embargo (docs/system/authentication.md "Course release"):
 * course layout opens at midnight after the event date in the event's time
 * zone. Before that only an explicit grant gives course access — not a
 * first finisher, not an instance admin. A kiosk key counts as the
 * organiser's explicit grant.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomBytes } from "crypto";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { RunnerStatus, SYSTEM_GROUP_IDS, dateInZone } from "@oxygen/shared";
import { grantSystemGroup } from "../../permissions.js";
import { valueToRunnerStatus } from "../../statusConvert.js";
import type { AuthUser } from "../../auth.js";

const suffix = randomBytes(4).toString("hex");
let ctx: TestEventContext;
let admin: AuthUser;
let organiser: AuthUser;
let member: AuthUser;
/** An instance admin who never grants themselves anything. */
let barAdmin: AuthUser;
let runnerSeq: number;

const call = (user: AuthUser) => makeCaller(ctx.event, { user, authEnabled: true, identityEmail: user.email, kioskKey: null });

/** Today in Stockholm as a @db.Date (UTC midnight). */
function venueToday(): Date {
  const k = dateInZone(Date.now(), "Europe/Stockholm");
  return new Date(Date.UTC(Math.floor(k / 10000), Math.floor(k / 100) % 100 - 1, k % 100));
}

async function setEvent(data: { date?: Date; isTestEvent?: boolean }) {
  await ctx.db.event.update({ where: { id: ctx.eventId }, data });
  // Leave isTestEvent off the ref so every check re-reads the row.
  ctx.event = { ...ctx.event, ...(data.date ? { date: data.date } : {}) };
}

beforeAll(async () => {
  ctx = await createTestEvent("embargo");
  const mk = async (name: string, isAdmin: boolean): Promise<AuthUser> =>
    ctx.db.user.create({
      data: { email: `${name}-${suffix}@embargo-test.example`, displayName: name, isAdmin, active: true },
    });
  admin = await mk("admin", true);
  organiser = await mk("organiser", false);
  member = await mk("member", false);
  barAdmin = await mk("bar-admin", true);
  await grantSystemGroup(ctx.db, { eventId: ctx.eventId, userId: organiser.id, groupId: SYSTEM_GROUP_IDS.eventAdmin });
  await grantSystemGroup(ctx.db, { eventId: ctx.eventId, userId: member.id, groupId: SYSTEM_GROUP_IDS.member });

  // Race day at the venue, one course, one runner who has finished.
  await setEvent({ date: venueToday() });
  await call(organiser).course.create({ name: "Long", length: 5400 });
  const cls = await call(organiser).class.create({ name: "H21" });
  await call(organiser).runner.create({ name: "Early Finisher", classId: cls.id, clubName: "OK" });
  const runner = await ctx.db.runner.findFirstOrThrow({ where: { eventId: ctx.eventId, name: "Early Finisher" } });
  await ctx.db.runner.update({
    where: { id: runner.id },
    data: { status: valueToRunnerStatus(RunnerStatus.OK), finishTime: 36000 },
  });
  runnerSeq = runner.seq;
});

afterAll(async () => {
  await ctx.db.user.deleteMany({ where: { email: { endsWith: "@embargo-test.example" } } });
  await ctx.cleanup();
  await disconnect();
});

describe("course embargo on race day", () => {
  it("a finisher opens results to a member, but not the courses", async () => {
    expect(Array.isArray(await call(member).lists.resultList())).toBe(true);
    await expect(call(member).course.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call(member).course.controlCoordinates()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call(member).tracks.routeByRunner({ runnerId: runnerSeq })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Names, lengths and control counts are not layout.
    expect((await call(member).course.summaries()).map((c) => c.name)).toEqual(["Long"]);
  });

  it("an instance admin without a grant manages the event but sees no courses", async () => {
    const caps = await call(admin).permission.myCapabilities();
    expect(caps).toContain("event.manage");
    expect(caps).toContain("results.view");
    expect(caps).not.toContain("courses.view");
    expect(caps).not.toContain("courses.edit");
    expect(Array.isArray(await call(admin).class.list())).toBe(true);
    await expect(call(admin).course.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call(admin).course.create({ name: "Nope" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call(admin).course.downloadMap()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await call(admin).permission.courseRelease()).toMatchObject({
      released: false,
      canViewCourses: false,
      canSelfGrant: true,
    });
  });

  it("the event's own Event admin grant is explicit and keeps full course access", async () => {
    expect((await call(organiser).course.list()).map((c) => c.name)).toEqual(["Long"]);
    expect(await call(organiser).course.downloadMap()).toBeNull();
    expect(await call(organiser).permission.courseRelease()).toMatchObject({ released: false, canViewCourses: true, canSelfGrant: false });
  });

  it("a member cannot grant themselves Course setter", async () => {
    await expect(call(member).permission.grantSelfCourseSetter()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await call(member).permission.courseRelease()).canSelfGrant).toBe(false);
  });

  it("a kiosk key still shows the courses (the organiser's explicit grant)", async () => {
    const key = `kiosk-embargo-${suffix}-xxxxxxxx`;
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { kioskKey: key } });
    const kiosk = makeCaller({ ...ctx.event, kioskKey: key }, { user: null, authEnabled: true, identityEmail: null, kioskKey: key });
    expect((await kiosk.course.list()).map((c) => c.name)).toEqual(["Long"]);
    expect(Array.isArray(await kiosk.course.controlCoordinates())).toBe(true);
  });

  it("an admin who grants themselves Course setter sees the courses, and the grant is listed", async () => {
    expect(await call(admin).permission.grantSelfCourseSetter()).toEqual({ ok: true });
    expect((await call(admin).course.list()).map((c) => c.name)).toEqual(["Long"]);
    const grants = await call(admin).permission.listGrants();
    expect(grants.some((g) => g.groupId === SYSTEM_GROUP_IDS.courseSetter && g.grantedBy === admin.id)).toBe(true);
  });
});

describe("course release", () => {
  it("opens the courses to every signed-in user the day after the race", async () => {
    const yesterday = new Date(venueToday().getTime() - 86_400_000);
    await setEvent({ date: yesterday });
    expect((await call(member).course.list()).map((c) => c.name)).toEqual(["Long"]);
    expect(await call(member).permission.courseRelease()).toMatchObject({ released: true, canViewCourses: true });
  });

  it("opens a Test Lab event to instance admins at once, but not to every user", async () => {
    await setEvent({ date: new Date("2099-06-15"), isTestEvent: true });
    expect(Array.isArray(await call(barAdmin).course.list())).toBe(true);
    await expect(call(member).course.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setEvent({ isTestEvent: false });
    await expect(call(barAdmin).course.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("an admin without course access cannot mark the event a test event once it has courses", async () => {
    await expect(call(barAdmin).event.setTestEvent({ enabled: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("an admin without course access cannot release early by moving the time zone east", async () => {
    // Race day in Stockholm; a +14 zone releases ten hours sooner, whether or
    // not it is already the next day there.
    await setEvent({ date: venueToday() });
    const input = { zeroTime: 324000, timeZone: "Pacific/Kiritimati" };
    await expect(call(barAdmin).event.setTimeSettings(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // One hour east is sooner too.
    await expect(
      call(barAdmin).event.setTimeSettings({ zeroTime: 324000, timeZone: "Europe/Helsinki" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // A zone with the same offset, or one further west, is fine.
    await call(barAdmin).event.setTimeSettings({ zeroTime: 324000, timeZone: "Europe/Oslo" });
    await call(barAdmin).event.setTimeSettings({ zeroTime: 324000, timeZone: "Europe/London" });
    await ctx.db.event.update({ where: { id: ctx.eventId }, data: { timeZone: "Europe/Stockholm" } });
  });

  describe("moving the event date", () => {
    const day = (offset: number): Date => {
      const t = venueToday();
      return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + offset));
    };
    const ymd = (d: Date) => d.toISOString().slice(0, 10);
    const base = { zeroTime: 324000, timeZone: "Europe/Stockholm" };
    const storedDate = async () =>
      ymd((await ctx.db.event.findUniqueOrThrow({ where: { id: ctx.eventId }, select: { date: true } })).date);
    afterEach(async () => {
      // Race day in Stockholm again, whatever a test left.
      await ctx.db.event.update({ where: { id: ctx.eventId }, data: { timeZone: "Europe/Stockholm" } });
      await setEvent({ date: venueToday() });
    });

    it("an admin without course access cannot move a hidden event's date to the past", async () => {
      await setEvent({ date: day(7) });
      await expect(call(barAdmin).event.setTimeSettings({ ...base, date: ymd(day(-1)) })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await storedDate()).toBe(ymd(day(7)));
    });

    it("an admin without course access cannot move a hidden event's date earlier, even into the future", async () => {
      await setEvent({ date: day(14) });
      await expect(call(barAdmin).event.setTimeSettings({ ...base, date: ymd(day(0)) })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(call(barAdmin).event.setTimeSettings({ ...base, date: ymd(day(7)) })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await storedDate()).toBe(ymd(day(14)));
    });

    it("an admin without course access may move a hidden event's date later", async () => {
      await setEvent({ date: day(7) });
      expect(await call(barAdmin).event.setTimeSettings({ ...base, date: ymd(day(8)) })).toMatchObject({
        date: ymd(day(8)),
      });
      expect(await storedDate()).toBe(ymd(day(8)));
    });

    it("once the courses are released, an admin without course access may move the date either way", async () => {
      await setEvent({ date: day(-3) });
      await call(barAdmin).event.setTimeSettings({ ...base, date: ymd(day(-5)) });
      expect(await storedDate()).toBe(ymd(day(-5)));
      // Moving a released event into the future hides its courses again.
      await call(barAdmin).event.setTimeSettings({ ...base, date: ymd(day(10)) });
      await setEvent({ date: day(10) });
      await expect(call(member).course.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("a date and zone change together are judged as one release instant", async () => {
      await setEvent({ date: day(1) });
      // An earlier date is sooner in any zone.
      await expect(
        call(barAdmin).event.setTimeSettings({ zeroTime: 324000, timeZone: "Pacific/Kiritimati", date: ymd(day(0)) }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      // A day later but 13 hours east: still later (Stockholm D+1 → Kiritimati D+2).
      await call(barAdmin).event.setTimeSettings({ zeroTime: 324000, timeZone: "Pacific/Kiritimati", date: ymd(day(2)) });
      expect(await storedDate()).toBe(ymd(day(2)));
      // From UTC−12 a day later at +14 is two hours sooner.
      await ctx.db.event.update({ where: { id: ctx.eventId }, data: { timeZone: "Etc/GMT+12", date: day(5) } });
      await expect(
        call(barAdmin).event.setTimeSettings({ zeroTime: 324000, timeZone: "Pacific/Kiritimati", date: ymd(day(6)) }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("an organiser with course access may release the courses by moving the date back", async () => {
      await setEvent({ date: day(7) });
      await expect(call(member).course.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await call(organiser).event.setTimeSettings({ ...base, date: ymd(day(-1)) });
      await setEvent({ date: day(-1) });
      expect((await call(member).course.list()).map((c) => c.name)).toEqual(["Long"]);
    });
  });

  it("an admin without course access cannot see or rotate the kiosk key", async () => {
    await expect(call(barAdmin).event.getKioskKey()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call(barAdmin).event.regenerateKioskKey()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await call(organiser).event.getKioskKey()).kioskKey).toBeTruthy();
  });
});

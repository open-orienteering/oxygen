/**
 * Integration tests for the event tRPC router (lifecycle + dashboard).
 *
 * Covers create / select / delete / purgeDeleted, the dashboard counts
 * that drive CompetitionDashboard, and the change-watermark surface used
 * by the web client to invalidate caches.
 */

import { describe, it, expect, afterAll } from "vitest";
import { disconnect } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { resolveEvent, prisma } from "../../db.js";
import { createTestEvent } from "../helpers/test-db.js";
import { acquireLease, releaseLease } from "../../sync/lease.js";
import { RunnerStatus } from "@oxygen/shared";

afterAll(async () => {
  await disconnect();
});

describe("event.create / delete / purgeDeleted", () => {
  it("creates an event with a sanitized nameId", async () => {
    const slug = `oxygen_test_lifecycle_${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const publicCaller = makeCaller(null);
    const created = await publicCaller.event.create({
      name: "Lifecycle test",
      nameId: slug,
      date: "2026-04-15",
    });
    expect(created.nameId).toBe(slug);

    // Resolve via DB helper to confirm the row landed.
    const ref = await resolveEvent(slug);
    expect(ref?.nameId).toBe(slug);

    // Soft-delete + purge round-trip.
    await publicCaller.event.delete({ nameId: slug });
    const afterDelete = await resolveEvent(slug);
    expect(afterDelete).toBeNull();

    const purge = await publicCaller.event.purgeDeleted();
    expect(purge.purged).toBeGreaterThanOrEqual(1);
    // Row really gone.
    const row = await prisma().event.findUnique({ where: { nameId: slug } });
    expect(row).toBeNull();
  });

  it("validates and stores curated and custom event types", async () => {
    const caller = makeCaller(null);
    const curatedSlug = `oxygen_test_kind_${Math.random().toString(36).slice(2, 8)}`;
    const customSlug = `oxygen_test_kind_custom_${Math.random().toString(36).slice(2, 8)}`;
    try {
      await caller.event.create({
        name: "District kind",
        nameId: curatedSlug,
        date: "2026-04-15",
        kind: "district",
      });
      await caller.event.create({
        name: "Custom kind",
        nameId: customSlug,
        date: "2026-04-15",
        kind: "other",
        kindCustom: "Night cup",
      });

      const curatedRef = (await resolveEvent(curatedSlug))!;
      const customRef = (await resolveEvent(customSlug))!;
      const updated = await makeCaller(customRef).event.updateType({
        kind: "weekly_course",
      });

      expect(updated).toMatchObject({ kind: "weekly_course", kindCustom: "" });
      expect((await caller.event.list()).find((e) => e.nameId === curatedSlug))
        .toMatchObject({ kind: "district", kindCustom: "" });
      expect((await caller.event.list()).find((e) => e.nameId === customSlug))
        .toMatchObject({ kind: "weekly_course", kindCustom: "" });
      expect((await makeCaller(curatedRef).event.dashboard()).event)
        .toMatchObject({ kind: "district", kindCustom: "" });

      await expect(
        caller.event.create({
          name: "Invalid custom kind",
          date: "2026-04-15",
          kind: "other",
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    } finally {
      for (const nameId of [curatedSlug, customSlug]) {
        const row = await prisma().event.findUnique({ where: { nameId } });
        if (row) await prisma().event.delete({ where: { id: row.id } });
      }
    }
  });

  it("event.select returns a 404-ish error for an unknown nameId", async () => {
    const publicCaller = makeCaller(null);
    await expect(
      publicCaller.event.select({ nameId: "oxygen_test_does_not_exist" }),
    ).rejects.toThrow();
  });
});

describe("event.dashboard", () => {
  it("reports counts for an event with classes + runners + punches", async () => {
    const slug = `oxygen_test_dashboard_${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const publicCaller = makeCaller(null);
    await publicCaller.event.create({
      name: "Dashboard test",
      nameId: slug,
      date: "2026-04-15",
    });
    const ref = (await resolveEvent(slug))!;
    const caller = makeCaller(ref);
    try {
      const cls = await caller.class.create({ name: "H21" });
      await caller.runner.create({
        name: "A",
        classId: cls.id,
        cardNo: 91001,
        clubName: "OK A",
      });
      await caller.runner.create({
        name: "B",
        classId: cls.id,
        cardNo: 91002,
        clubName: "OK A",
      });

      const dash = await caller.event.dashboard();
      expect(dash.totalRunners).toBe(2);
      expect(dash.totalClubs).toBe(1);
      expect(dash.competition.nameId).toBe(slug);
      expect(dash.event.nameId).toBe(slug);

      // Status counts have the right shape.
      expect(typeof dash.statusCounts.notStarted).toBe("number");
      expect(typeof dash.statusCounts.cancelled).toBe("number");
      expect(dash.contentSignals).toEqual({
        hasMap: false,
        hasClasses: true,
        hasCourses: false,
        hasRunners: true,
        hasResults: false,
      });
      expect(dash.contentSignals).toEqual({
        hasMap: false,
        hasClasses: true,
        hasCourses: false,
        hasRunners: true,
        hasResults: false,
      });
    } finally {
      await publicCaller.event.delete({ nameId: slug });
      await publicCaller.event.purgeDeleted();
    }
  });
});

describe("event.dashboard contentSignals", () => {
  it("is all-false on a fresh event, then reflects map / results", async () => {
    const slug = `oxygen_test_signals_${Math.random().toString(36).slice(2, 8)}`;
    const publicCaller = makeCaller(null);
    await publicCaller.event.create({
      name: "Signals test",
      nameId: slug,
      date: "2026-04-15",
    });
    const ref = (await resolveEvent(slug))!;
    const caller = makeCaller(ref);
    const db = prisma();
    try {
      const empty = await caller.event.dashboard();
      expect(empty.contentSignals).toEqual({
        hasMap: false,
        hasClasses: false,
        hasCourses: false,
        hasRunners: false,
        hasResults: false,
      });

      await db.mapFile.create({
        data: {
          eventId: ref.id,
          fileName: "base.ocd",
        },
      });
      await caller.course.create({ name: "Bana 1" });
      const cls = await caller.class.create({ name: "H21" });
      await caller.runner.create({
        name: "Finished",
        classId: cls.id,
        cardNo: 93001,
        status: RunnerStatus.OK,
        finishTime: 400000,
      });

      const filled = await caller.event.dashboard();
      expect(filled.contentSignals).toEqual({
        hasMap: true,
        hasClasses: true,
        hasCourses: true,
        hasRunners: true,
        hasResults: true,
      });
    } finally {
      await publicCaller.event.delete({ nameId: slug });
      await publicCaller.event.purgeDeleted();
    }
  });
});

describe("event.changeWatermarks", () => {
  it("returns a watermark string per entity table", async () => {
    const slug = `oxygen_test_watermark_${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const publicCaller = makeCaller(null);
    await publicCaller.event.create({
      name: "Watermark test",
      nameId: slug,
      date: "2026-04-15",
    });
    const ref = (await resolveEvent(slug))!;
    const caller = makeCaller(ref);
    try {
      // Create some activity so updated_at columns are populated.
      const cls = await caller.class.create({ name: "H21" });
      await caller.runner.create({
        name: "Watermark A",
        classId: cls.id,
        cardNo: 92001,
      });

      const wm = await caller.event.changeWatermarks();
      // ISO string for tables with rows, "" for empty tables.
      expect(wm.runners).toMatch(/^\d{4}-/);
      expect(wm.classes).toMatch(/^\d{4}-/);
      expect(wm.punches).toBe("");
      expect(wm.controls).toBe("");
    } finally {
      await publicCaller.event.delete({ nameId: slug });
      await publicCaller.event.purgeDeleted();
    }
  });
});

describe("event.list", () => {
  it("returns kind and Eventor classificationId when meta is linked", async () => {
    const slug = `oxygen_test_list_${Math.random().toString(36).slice(2, 8)}`;
    const eventorEventId = 8_000_000 + Math.floor(Math.random() * 100_000);
    const publicCaller = makeCaller(null);
    await publicCaller.event.create({
      name: "List classification test",
      nameId: slug,
      date: "2026-04-15",
    });
    const db = prisma();
    try {
      await db.event.update({
        where: { nameId: slug },
        data: { eventorEventId: BigInt(eventorEventId) },
      });
      await db.eventorEventMeta.create({
        data: {
          eventorEventId,
          name: "List classification test",
          startDate: new Date("2026-04-15"),
          classificationId: 3,
          organiser: "E2E",
          entryCount: 0,
          fetchedAt: new Date(),
        },
      });

      const listed = await publicCaller.event.list();
      const row = listed.find((e) => e.nameId === slug);
      expect(row).toBeDefined();
      expect(row!.kind).toBe("competition");
      expect(row!.kindCustom).toBe("");
      expect(row!.classificationId).toBe(3);
    } finally {
      await db.eventorEventMeta.deleteMany({ where: { eventorEventId } });
      await publicCaller.event.delete({ nameId: slug });
      await publicCaller.event.purgeDeleted();
    }
  });

  it("omits classificationId when the event is not linked to Eventor meta", async () => {
    const slug = `oxygen_test_list_plain_${Math.random().toString(36).slice(2, 8)}`;
    const publicCaller = makeCaller(null);
    await publicCaller.event.create({
      name: "Plain list test",
      nameId: slug,
      date: "2026-04-15",
    });
    try {
      const listed = await publicCaller.event.list();
      const row = listed.find((e) => e.nameId === slug);
      expect(row).toBeDefined();
      expect(row!.kind).toBe("competition");
      expect(row!.kindCustom).toBe("");
      expect(row!.classificationId).toBeUndefined();
    } finally {
      await publicCaller.event.delete({ nameId: slug });
      await publicCaller.event.purgeDeleted();
    }
  });
});

describe("event.counterState (legacy alias)", () => {
  it("returns numeric ms counters keyed by legacy table names", async () => {
    const slug = `oxygen_test_counter_${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const publicCaller = makeCaller(null);
    await publicCaller.event.create({
      name: "Counter test",
      nameId: slug,
      date: "2026-04-15",
    });
    const ref = (await resolveEvent(slug))!;
    const caller = makeCaller(ref);
    try {
      const cls = await caller.class.create({ name: "H21" });
      const counters = await caller.event.counterState();
      // Every legacy key the web hook diffs against, all numeric ms.
      for (const key of [
        "oRunner",
        "oClass",
        "oCourse",
        "oControl",
        "oCard",
        "oTeam",
        "oPunch",
        "oEvent",
        "oClub",
      ]) {
        expect(typeof counters[key]).toBe("number");
        expect(Number.isInteger(counters[key])).toBe(true);
      }
      expect(counters.oClass).toBeGreaterThan(0);
      expect(counters.oEvent).toBeGreaterThan(0);
      expect(counters.oRunner).toBe(0);
      expect(counters.oPunch).toBe(0);

      // A runner bumps oRunner and oClub alike; a *removed* runner only
      // bumps oRunner — oClub tracks live entries, which is what the
      // club list on the web keys off.
      await caller.runner.create({ name: "A", classId: cls.id, clubName: "OK A" });
      const after = await caller.event.counterState();
      expect(after.oRunner).toBeGreaterThan(0);
      expect(after.oClub).toBe(after.oRunner);

      await new Promise((r) => setTimeout(r, 5));
      await caller.runner.create({ name: "B", classId: cls.id, clubName: "OK B" });
      const db = prisma();
      const b = await db.runner.findFirstOrThrow({
        where: { eventId: ref.id, name: "B" },
        select: { id: true },
      });
      await db.runner.update({ where: { id: b.id }, data: { removed: true } });
      const removed = await caller.event.counterState();
      expect(removed.oRunner).toBeGreaterThan(after.oRunner);
      expect(removed.oClub).toBeLessThan(removed.oRunner);
    } finally {
      await publicCaller.event.delete({ nameId: slug });
      await publicCaller.event.purgeDeleted();
    }
  });
});

describe("event.counterState: the layout's tables", () => {
  const LAYOUT_KEYS = ["courseObjects", "courseMaps", "pageObjects", "graphics", "mapPatch"] as const;
  const area = { kind: "whiteout" as const, geometry: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }], props: {}, scope: { all: true as const } };
  const text = { id: "a", kind: "text" as const, anchor: "page" as const, x: 5, y: 5, text: "Hi", fontSizeMm: 4, color: "#000000" };
  const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 2"><rect width="4" height="2"/></svg>').toString("base64");

  /** Which of the layout's watermarks a write moves. */
  async function moved(caller: ReturnType<typeof makeCaller>, write: () => Promise<unknown>): Promise<string[]> {
    const before = await caller.event.counterState();
    await write();
    const after = await caller.event.counterState();
    return LAYOUT_KEYS.filter((key) => before[key] !== after[key]);
  }

  it("a watermark per layout table follows create, update and delete", async () => {
    const f = await createTestEvent("counter_layout");
    const caller = makeCaller(f.event);
    try {
      const counters = await caller.event.counterState();
      for (const key of LAYOUT_KEYS) expect(typeof counters[key], key).toBe("string");
      let object = 0, sheet = 0, shared = 0, graphic = 0;
      expect(await moved(caller, async () => { object = (await caller.courseObject.create(area)).id; })).toEqual(["courseObjects"]);
      expect(await moved(caller, () => caller.courseObject.update({ id: object, props: { opacity: 0.5 } }))).toEqual(["courseObjects"]);
      expect(await moved(caller, () => caller.courseObject.delete({ id: object }))).toEqual(["courseObjects"]);
      expect(await moved(caller, async () => { sheet = (await caller.courseMap.create({ kind: "all_controls" })).seq; })).toEqual(["courseMaps"]);
      expect(await moved(caller, () => caller.courseMap.update({ id: sheet, name: "All" }))).toEqual(["courseMaps"]);
      expect(await moved(caller, async () => { shared = (await caller.pageObject.create({ map: sheet, object: text, scope: { courses: "all" } })).id; })).toEqual(["pageObjects"]);
      expect(await moved(caller, () => caller.pageObject.update({ id: shared, z: 9 }))).toEqual(["pageObjects"]);
      expect(await moved(caller, () => caller.pageObject.remove({ id: shared }))).toEqual(["pageObjects"]);
      expect(await moved(caller, () => caller.courseMap.delete({ id: sheet }))).toEqual(["courseMaps"]);
      expect(await moved(caller, async () => { graphic = (await caller.graphics.upload({ name: "Logo", fileDataBase64: SVG })).id; })).toEqual(["graphics"]);
      expect(await moved(caller, () => caller.graphics.delete({ id: graphic }))).toEqual(["graphics"]);
      expect(await moved(caller, async () => undefined)).toEqual([]);
    } finally {
      await f.cleanup();
    }
  });

  it("deleting an older row moves the watermark", async () => {
    const f = await createTestEvent("counter_older");
    const caller = makeCaller(f.event);
    try {
      const older = await caller.courseObject.create(area);
      await caller.courseObject.create(area);
      expect(await moved(caller, () => caller.courseObject.delete({ id: older.id }))).toEqual(["courseObjects"]);
    } finally {
      await f.cleanup();
    }
  });

  it("graphics counts the club library; another event's rows move nothing", async () => {
    const f = await createTestEvent("counter_club");
    const other = await createTestEvent("counter_other");
    const caller = makeCaller(f.event);
    const elsewhere = makeCaller(other.event);
    let club = 0;
    try {
      expect(await moved(caller, () => elsewhere.courseObject.create(area))).toEqual([]);
      expect(await moved(caller, () => elsewhere.graphics.upload({ name: "Theirs", fileDataBase64: SVG }))).toEqual([]);
      expect(await moved(caller, async () => { club = (await elsewhere.graphics.upload({ name: "Club", scope: "club", fileDataBase64: SVG })).id; })).toEqual(["graphics"]);
    } finally {
      if (club) await elsewhere.graphics.delete({ id: club });
      await other.cleanup();
      await f.cleanup();
    }
  });
});

describe("event.setTestEvent (API-06)", () => {
  it("create takes an optional isTestEvent flag, default false; the event info carries it", async () => {
    const caller = makeCaller(null);
    const a = `oxygen_test_flag_a_${Math.random().toString(36).slice(2, 8)}`;
    const b = `oxygen_test_flag_b_${Math.random().toString(36).slice(2, 8)}`;
    try {
      await caller.event.create({ name: "Plain", nameId: a, date: "2026-04-15" });
      await caller.event.create({ name: "Test", nameId: b, date: "2026-04-15", isTestEvent: true });
      expect((await prisma().event.findUniqueOrThrow({ where: { nameId: a } })).isTestEvent).toBe(false);
      expect((await prisma().event.findUniqueOrThrow({ where: { nameId: b } })).isTestEvent).toBe(true);
      const ref = (await resolveEvent(b))!;
      const dash = await makeCaller(ref).event.dashboard();
      expect(dash.event.isTestEvent).toBe(true);
    } finally {
      await prisma().event.deleteMany({ where: { nameId: { in: [a, b] } } });
    }
  });

  it("turns on for a plain event and off again", async () => {
    const f = await createTestEvent("flag-toggle");
    try {
      const caller = makeCaller(f.event);
      expect(await caller.event.setTestEvent({ enabled: true })).toEqual({ isTestEvent: true });
      expect((await f.db.event.findUniqueOrThrow({ where: { id: f.eventId } })).isTestEvent).toBe(true);
      expect(await caller.event.setTestEvent({ enabled: false })).toEqual({ isTestEvent: false });
      expect((await f.db.event.findUniqueOrThrow({ where: { id: f.eventId } })).isTestEvent).toBe(false);
    } finally {
      await f.cleanup();
    }
  });

  it("refuses to turn on with a card readout, an Eventor link or an active lease", async () => {
    const readout = await createTestEvent("flag-readout");
    const linked = await createTestEvent("flag-eventor");
    const leased = await createTestEvent("flag-lease");
    try {
      await readout.db.cardReadout.create({
        data: { eventId: readout.eventId, cardNo: 500001, punches: [] },
      });
      await linked.db.event.update({ where: { id: linked.eventId }, data: { eventorEventId: 12345n } });
      for (const f of [readout, linked]) {
        await expect(makeCaller(f.event).event.setTestEvent({ enabled: true })).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
        expect((await f.db.event.findUniqueOrThrow({ where: { id: f.eventId } })).isTestEvent).toBe(false);
      }
      await acquireLease(leased.db, leased.eventId, "venue-flag");
      try {
        await expect(makeCaller(leased.event).event.setTestEvent({ enabled: true })).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
      } finally {
        await releaseLease(leased.db, leased.eventId, { forced: true });
      }
      expect((await leased.db.event.findUniqueOrThrow({ where: { id: leased.eventId } })).isTestEvent).toBe(false);
    } finally {
      await readout.cleanup();
      await linked.cleanup();
      await leased.cleanup();
    }
  });

  it("refuses to turn on once the event has runners, cards or punches", async () => {
    const withRunner = await createTestEvent("flag-runner");
    const withCard = await createTestEvent("flag-card");
    const withPunch = await createTestEvent("flag-punch");
    try {
      await withRunner.db.runner.create({ data: { eventId: withRunner.eventId, name: "R" } });
      await withCard.db.card.create({ data: { eventId: withCard.eventId, cardNo: 500010 } });
      await withPunch.db.punch.create({
        data: { eventId: withPunch.eventId, cardNo: 500011, controlCode: 31, time: 1, source: "backup_memory" },
      });
      for (const f of [withRunner, withCard, withPunch]) {
        await expect(makeCaller(f.event).event.setTestEvent({ enabled: true })).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
        expect((await f.db.event.findUniqueOrThrow({ where: { id: f.eventId } })).isTestEvent).toBe(false);
      }
    } finally {
      await withRunner.cleanup();
      await withCard.cleanup();
      await withPunch.cleanup();
    }
  });

  it("a test event cannot be checked out (lease acquisition is refused)", async () => {
    const f = await createTestEvent("flag-checkout");
    try {
      await f.db.event.update({ where: { id: f.eventId }, data: { isTestEvent: true } });
      await expect(acquireLease(f.db, f.eventId, "venue-x")).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(await f.db.eventLease.count({ where: { eventId: f.eventId } })).toBe(0);
    } finally {
      await f.cleanup();
    }
  });

  it("turning off is allowed even with readouts present", async () => {
    const f = await createTestEvent("flag-off");
    try {
      await f.db.event.update({ where: { id: f.eventId }, data: { isTestEvent: true } });
      await f.db.cardReadout.create({ data: { eventId: f.eventId, cardNo: 500002, punches: [] } });
      expect(await makeCaller(f.event).event.setTestEvent({ enabled: false })).toEqual({ isTestEvent: false });
    } finally {
      await f.cleanup();
    }
  });
});

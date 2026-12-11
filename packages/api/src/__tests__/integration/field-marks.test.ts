/**
 * Field marks: controls put out in the forest and collected (docs/course-editor.md §9 "Field tasks"; slice L,
 * row L1).
 *
 *   - set / list round trip, keyed by the control's public id; clear; out and collected independent; a put-out
 *     after a collect shows out only
 *   - a replayed op id inserts nothing; an op id of another mark is refused
 *   - the device's time is kept, clamped to [now − 24 h, now + 1 min]; the fix is kept for a GPS mark
 *   - a removed control's marks are not listed; a deleted event's go with it
 *   - access: a course setter writes; a viewer reads but cannot write; a kiosk key and a stranger neither
 *   - works while the event is checked out to a venue box (cloud-owned, not lease-guarded); a check-off does not
 *   - not journaled, not in the checkout snapshot
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes, randomUUID } from "crypto";
import { SYSTEM_GROUP_IDS, isCloudOwnedMutation } from "@oxygen/shared";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { grantSystemGroup } from "../../permissions.js";
import { exportEventSnapshot } from "../../sync/lease.js";
import { clampMarkedAt } from "../../field-marks.js";
import type { AuthUser } from "../../auth.js";

const suffix = randomBytes(4).toString("hex");
const EMAIL_DOMAIN = `@field-marks-${suffix}.example`;
const KIOSK = `kiosk-${suffix}`;

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let setter: AuthUser;
let viewer: AuthUser;
let stranger: AuthUser;
let previousAuthMode: string | undefined;

const now = () => new Date().toISOString();
const mark = (controlId: number, m: "out" | "collected", on: boolean, extra: Record<string, unknown> = {}) =>
  ({ id: randomUUID(), controlId, mark: m, on, at: now(), via: "tap" as const, ...extra });

async function mkUser(name: string): Promise<AuthUser> {
  return ctx.db.user.create({ data: { email: `${name}${EMAIL_DOMAIN}`, displayName: name, isAdmin: false, active: true } });
}

beforeAll(async () => {
  ctx = await createTestEvent("field_marks");
  caller = makeCaller(ctx.event);
  for (const codes of ["31", "32", "33;133", "34", "35"]) await caller.control.create({ codes });
  setter = await mkUser("setter");
  viewer = await mkUser("viewer");
  stranger = await mkUser("stranger");
  await grantSystemGroup(ctx.db, { eventId: ctx.eventId, userId: setter.id, groupId: SYSTEM_GROUP_IDS.courseSetter, grantedBy: setter.id });
  const group = await ctx.db.permissionGroup.create({ data: { name: `Mark viewer ${suffix}`, capabilities: ["event.view", "courses.view"] } });
  await ctx.db.eventPermission.create({ data: { eventId: ctx.eventId, userId: viewer.id, groupId: group.id } });
  // A future date: a completed event grants courses.view to every signed-in user.
  await ctx.db.event.update({ where: { id: ctx.eventId }, data: { kioskKey: KIOSK, date: new Date("2099-06-01T00:00:00Z") } });
  ctx.event.kioskKey = KIOSK;
  ctx.event.date = new Date("2099-06-01T00:00:00Z");
  previousAuthMode = process.env.AUTH_MODE;
  process.env.AUTH_MODE = "proxy";
}, 60_000);

afterAll(async () => {
  if (previousAuthMode === undefined) delete process.env.AUTH_MODE;
  else process.env.AUTH_MODE = previousAuthMode;
  await ctx?.cleanup();
  await ctx.db.permissionGroup.deleteMany({ where: { name: `Mark viewer ${suffix}` } });
  await ctx.db.user.deleteMany({ where: { email: { endsWith: EMAIL_DOMAIN } } });
  await disconnect();
}, 30_000);

const stateOf = async (id: number) => (await caller.fieldMark.list()).controls.find((c) => c.controlId === id);

describe("fieldMark.set / list", () => {
  it("sets and clears a mark, listed by the control's public id", async () => {
    const s = await caller.fieldMark.set(mark(31, "out", true));
    expect(s).toMatchObject({ controlId: 31, out: { via: "tap" }, collected: null });
    expect((await stateOf(31))?.out).not.toBeNull();
    await caller.fieldMark.set(mark(31, "out", false));
    expect(await stateOf(31)).toBeUndefined();
  });

  it("answers with the control's public id when written by another of its codes", async () => {
    const s = await caller.fieldMark.set(mark(133, "collected", true));
    expect(s.controlId).toBe(33);
    expect((await stateOf(33))?.collected).not.toBeNull();
  });

  it("keeps out and collected apart; a put-out after a collect shows out only", async () => {
    await caller.fieldMark.set(mark(32, "collected", true, { at: new Date(Date.now() - 60_000).toISOString() }));
    expect(await stateOf(32)).toMatchObject({ out: null, collected: { via: "tap" } });
    await caller.fieldMark.set(mark(32, "out", true));
    expect(await stateOf(32)).toMatchObject({ out: { via: "tap" }, collected: null });
  });

  it("a replayed op id inserts nothing; an op id of another mark is refused", async () => {
    const m = mark(34, "out", true);
    await caller.fieldMark.set(m);
    await caller.fieldMark.set(m);
    expect(await ctx.db.controlFieldMark.count({ where: { id: m.id } })).toBe(1);
    await expect(caller.fieldMark.set({ ...m, mark: "collected" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.fieldMark.set({ ...m, controlId: 35 })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("keeps the device's time, clamped, and a GPS mark's fix", async () => {
    const at = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    const fix = { lat: 59.3, lng: 18.1, accuracyM: 6, distanceM: 4 };
    const s = await caller.fieldMark.set(mark(35, "out", true, { at, via: "gps", fix }));
    expect(s.out).toMatchObject({ at, via: "gps" });
    const row = await ctx.db.controlFieldMark.findFirst({ where: { eventId: ctx.eventId, via: "gps" } });
    expect(row?.fix).toEqual(fix);
    const t = new Date("2026-12-13T10:00:00Z");
    expect(clampMarkedAt(new Date("2026-12-10T10:00:00Z"), t).toISOString()).toBe("2026-12-12T10:00:00.000Z");
    expect(clampMarkedAt(new Date("2026-12-13T11:00:00Z"), t).toISOString()).toBe("2026-12-13T10:01:00.000Z");
    expect(clampMarkedAt(new Date(Number.NaN), t)).toBe(t);
  });

  it("refuses an unknown control and a bad input", async () => {
    await expect(caller.fieldMark.set(mark(999, "out", true))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.fieldMark.set({ ...mark(31, "out", true), at: "yesterday" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.fieldMark.set({ ...mark(31, "out", true), id: "nope" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("leaves a removed control's marks out of the list; the event's marks go with the event", async () => {
    const c = await caller.control.create({ codes: "36" });
    await caller.fieldMark.set(mark(c.id, "out", true));
    expect(await stateOf(36)).toBeDefined();
    await caller.control.delete({ id: 36 });
    expect(await stateOf(36)).toBeUndefined();

    const doomed = await createTestEvent("field_marks_doomed");
    const dc = makeCaller(doomed.event);
    await dc.control.create({ codes: "31" });
    const m = mark(31, "out", true);
    await dc.fieldMark.set(m);
    await doomed.cleanup();
    expect(await ctx.db.controlFieldMark.findUnique({ where: { id: m.id } })).toBeNull();
  });
});

describe("access", () => {
  it("a course setter writes and is recorded", async () => {
    const as = makeCaller(ctx.event, { user: setter, authEnabled: true, authMode: "proxy", identityEmail: setter.email });
    const m = mark(31, "collected", true);
    await as.fieldMark.set(m);
    expect((await ctx.db.controlFieldMark.findUnique({ where: { id: m.id } }))?.markedBy).toBe(setter.id);
    expect((await as.fieldMark.list()).controls.length).toBeGreaterThan(0);
  });

  it("a viewer reads but cannot write; a kiosk key and a stranger do neither", async () => {
    const v = makeCaller(ctx.event, { user: viewer, authEnabled: true, authMode: "proxy", identityEmail: viewer.email });
    await v.fieldMark.list();
    const refused = { code: expect.stringMatching(/UNAUTHORIZED|FORBIDDEN/) };
    await expect(v.fieldMark.set(mark(31, "out", true))).rejects.toMatchObject(refused);
    for (const c of [
      makeCaller(ctx.event, { user: null, authEnabled: true, authMode: "proxy", kioskKey: KIOSK }),
      makeCaller(ctx.event, { user: stranger, authEnabled: true, authMode: "proxy", identityEmail: stranger.email }),
    ]) {
      await expect(c.fieldMark.list()).rejects.toMatchObject(refused);
      await expect(c.fieldMark.set(mark(31, "out", true))).rejects.toMatchObject(refused);
    }
  });
});

describe("ownership", () => {
  it("writes while the event is checked out to a venue box (a check-off is refused)", async () => {
    expect(isCloudOwnedMutation("fieldMark.set")).toBe(true);
    await ctx.db.eventLease.create({ data: { eventId: ctx.eventId, holderNodeId: `box-${suffix}` } });
    try {
      await expect(caller.control.check({ controlId: 34, checked: true })).rejects.toThrow();
      const s = await caller.fieldMark.set(mark(34, "collected", true));
      expect(s.collected).not.toBeNull();
    } finally {
      await ctx.db.eventLease.deleteMany({ where: { eventId: ctx.eventId } });
    }
  });

  it("leaves the marks out of the checkout snapshot and journals nothing", async () => {
    const before = await ctx.db.journalEntry.count({ where: { eventId: ctx.eventId } });
    const m = mark(35, "collected", true);
    await caller.fieldMark.set(m);
    await caller.fieldMark.set(mark(35, "collected", false));
    expect(await ctx.db.journalEntry.count({ where: { eventId: ctx.eventId } })).toBe(before);
    const snapshot = await exportEventSnapshot(ctx.db, ctx.event);
    const text = JSON.stringify(snapshot, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
    expect(text).not.toContain(m.id);
    expect(Object.keys(snapshot.tables).filter((k) => /mark/i.test(k))).toEqual([]);
  });
});

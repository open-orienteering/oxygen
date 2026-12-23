/**
 * Integration test for course.setMapRotation — persist a north/grivation
 * correction, re-derive the map metadata from the pinned document and the
 * control coordinates from it.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import {
  createTestEvent,
  disconnect,
  type TestEventContext,
} from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";
import { uploadEventMap } from "../helpers/upload-map.js";
import { parseOcadMapMetadata } from "../helpers/ocad-oracle.js";
import { acquireLease, releaseLease } from "../../sync/lease.js";
import { loadEventCrs } from "../../event-crs.js";
import { mapMmToWgs84 } from "../../map-projection.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(__dirname, "../../../../../e2e/test.ocd");

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;

beforeAll(async () => {
  ctx = await createTestEvent("map_rotation");
  caller = makeCaller(ctx.event);
  const buf = readFileSync(FIXTURE);
  await uploadEventMap(caller, ctx.nameId, buf);
});

afterAll(async () => {
  await ctx.cleanup();
  await disconnect();
});

describe("course.setMapRotation", () => {
  it("is no difference to a restore point, and a control that goes back gets its place under the new rotation", async () => {
    const { id } = await caller.control.create({ codes: "77", xpos: 10, ypos: 20 });
    const point = await caller.restorePoint.create();
    await caller.course.setMapRotation({ degrees: 5 });
    expect((await caller.restorePoint.preview({ id: point.id })).same).toBe(true);
    await caller.control.update({ id, xpos: 30, ypos: 40 });
    await caller.restorePoint.restore({ id: point.id });
    const row = await ctx.db.control.findFirstOrThrow({ where: { eventId: ctx.eventId, codes: "77" } });
    const expected = mapMmToWgs84(10, 20, (await loadEventCrs(ctx.db, ctx.eventId))!)!;
    expect(row.xpos).toBe(10);
    expect(row.lat).toBeCloseTo(expected.lat, 8);
    expect(row.lng).toBeCloseTo(expected.lng, 8);
    await ctx.db.control.delete({ where: { id: row.id } });
    await caller.course.setMapRotation({ degrees: 0 });
  });

  it("stores the correction and re-derives metadata and control coordinates", async () => {
    const control = await ctx.db.control.create({
      data: {
        eventId: ctx.eventId,
        codes: "31",
        xpos: 10,
        ypos: 20,
        // Deliberately stale: rotation update must replace these.
        lat: 1,
        lng: 2,
      },
    });
    const before = await caller.course.mapMetadata();
    expect(before).not.toBeNull();
    expect(before!.rotationCorrection).toBe(0);

    const result = await caller.course.setMapRotation({ degrees: 11 });
    expect(result.success).toBe(true);
    expect(result.rotationCorrection).toBe(11);
    expect(result.northOffset).not.toBeNull();

    const correctedCrs = await loadEventCrs(ctx.db, ctx.eventId);
    const expectedControl = correctedCrs
      ? mapMmToWgs84(10, 20, correctedCrs)
      : null;
    expect(expectedControl).not.toBeNull();
    const persistedControl = await ctx.db.control.findUniqueOrThrow({
      where: { id: control.id },
      select: { lat: true, lng: true },
    });
    expect(persistedControl.lat).toBeCloseTo(expectedControl!.lat, 8);
    expect(persistedControl.lng).toBeCloseTo(expectedControl!.lng, 8);
    const listedControl = (await caller.course.controlCoordinates()).find(
      (entry) => entry.code === "31",
    );
    expect(listedControl?.lat).toBeCloseTo(expectedControl!.lat, 8);
    expect(listedControl?.lng).toBeCloseTo(expectedControl!.lng, 8);

    const expected = await parseOcadMapMetadata(readFileSync(FIXTURE), 11);
    expect(result.northOffset).toBeCloseTo(expected.northOffset!, 6);
    if (result.bounds && expected.bounds) {
      expect(result.bounds.north).toBeCloseTo(expected.bounds.north, 6);
      expect(result.bounds.west).toBeCloseTo(expected.bounds.west, 6);
    }

    const after = await caller.course.mapMetadata();
    expect(after!.rotationCorrection).toBe(11);
    expect(after!.northOffset).toBeCloseTo(expected.northOffset!, 6);

    // Reset to 0 should restore the uncorrected northOffset.
    const reset = await caller.course.setMapRotation({ degrees: 0 });
    expect(reset.rotationCorrection).toBe(0);
    const uncorrected = await parseOcadMapMetadata(readFileSync(FIXTURE), 0);
    expect(reset.northOffset).toBeCloseTo(uncorrected.northOffset!, 6);
  });

  it("re-derives the legs of derived courses only: a file course keeps its length, legs and source", async () => {
    await ctx.db.control.createMany({ data: [{ eventId: ctx.eventId, codes: "41", xpos: 10, ypos: 10 }, { eventId: ctx.eventId, codes: "42", xpos: 40, ypos: 10 }] });
    const derived = await caller.course.create({ name: "Derived", controlIds: [41, 42] });
    const file = await ctx.db.course.create({ data: { eventId: ctx.eventId, name: "From file", lengthM: 1234, legs: "600;634;", lengthSource: "file" } });
    const before = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: derived.id } });
    expect(before.lengthSource).toBe("derived");

    await caller.course.setMapRotation({ degrees: 3 });
    try {
      const after = await ctx.db.course.findUniqueOrThrow({ where: { id: file.id } });
      expect([after.lengthM, after.legs, after.lengthSource]).toEqual([1234, "600;634;", "file"]);
      const derivedAfter = await ctx.db.course.findUniqueOrThrow({ where: { id: before.id } });
      expect(derivedAfter.lengthSource).toBe("derived");
      expect(derivedAfter.legs).toMatch(/^\d+;$/);
      // Lengths stay as stored on a map change (updateLength: false); only the legs follow.
      expect(derivedAfter.lengthM).toBe(before.lengthM);
    } finally {
      await caller.course.setMapRotation({ degrees: 0 });
    }
  });

  it("while a venue box holds the lease, the map change goes ahead but no course row is re-derived or journaled (D8)", async () => {
    await ctx.db.control.createMany({ data: [{ eventId: ctx.eventId, codes: "51", xpos: 10, ypos: 10 }, { eventId: ctx.eventId, codes: "52", xpos: 40, ypos: 10 }] });
    const derived = await caller.course.create({ name: "Held", controlIds: [51, 52] });
    const row = await ctx.db.course.findFirstOrThrow({ where: { eventId: ctx.eventId, seq: derived.id } });
    await ctx.db.course.update({ where: { id: row.id }, data: { legs: "stale;" } });
    const journaled = () => ctx.db.journalEntry.count({ where: { eventId: ctx.eventId, type: "course.upserted" } });
    const before = await journaled();
    await acquireLease(ctx.db, ctx.eventId, "venue-d8");
    try {
      const res = await caller.course.setMapRotation({ degrees: 4 });
      expect(res.rotationCorrection).toBe(4);
      expect((await ctx.db.course.findUniqueOrThrow({ where: { id: row.id } })).legs).toBe("stale;");
      expect(await journaled()).toBe(before);
    } finally {
      await releaseLease(ctx.db, ctx.eventId);
      await caller.course.setMapRotation({ degrees: 0 });
    }
    // Without the lease the same change re-derives and journals again.
    expect((await ctx.db.course.findUniqueOrThrow({ where: { id: row.id } })).legs).not.toBe("stale;");
    expect(await journaled()).toBeGreaterThan(before);
  });

  it("a computed climb cleared by a map change is journaled even on a course whose length is not derived (§6)", async () => {
    const file = await ctx.db.course.create({ data: { eventId: ctx.eventId, name: "File with climb", lengthM: 900, legs: "900;", lengthSource: "file", climbM: 41, climbSource: "computed" } });
    const latest = async () => {
      const e = await ctx.db.journalEntry.findFirst({ where: { eventId: ctx.eventId, type: "course.upserted", payload: { path: ["id"], equals: file.id } }, orderBy: { hlc: "desc" } });
      return e ? (e.payload as { fields: { climbM: number } }).fields.climbM : null;
    };
    expect(await latest()).toBeNull();
    await caller.course.setMapRotation({ degrees: 6 });
    try {
      expect(await latest()).toBe(0);
      expect((await ctx.db.course.findUniqueOrThrow({ where: { id: file.id } })).climbSource).toBeNull();
    } finally {
      await caller.course.setMapRotation({ degrees: 0 });
    }
  });

  it("rejects when no map is uploaded", async () => {
    const other = await createTestEvent("map_rotation_empty");
    const emptyCaller = makeCaller(other.event);
    await expect(
      emptyCaller.course.setMapRotation({ degrees: 5 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await other.cleanup();
  });
});

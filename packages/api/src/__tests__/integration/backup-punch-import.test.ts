/**
 * Reading a unit's backup again must add nothing (slice R, R1).
 * docs/bugfixes/backup-punch-reimport-duplicates.md
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEvent, disconnect, type TestEventContext } from "../helpers/test-db.js";
import { makeCaller } from "../helpers/caller.js";

const H = 36_000;

let ctx: TestEventContext;
let caller: ReturnType<typeof makeCaller>;
let controlSeq: number;

beforeAll(async () => {
  ctx = await createTestEvent("backup-reimport");
  caller = makeCaller(ctx.event);
  const control = await ctx.db.control.create({
    data: { eventId: ctx.eventId, codes: "45", name: "" },
  });
  controlSeq = control.seq;
  await ctx.db.controlUnit.createMany({
    data: [
      { eventId: ctx.eventId, stationSerial: 1001, controlId: control.id },
      { eventId: ctx.eventId, stationSerial: 1002, controlId: control.id },
    ],
  });
});

afterAll(async () => {
  await ctx.cleanup();
  await disconnect();
});

const punch = (cardNo: number, minute: number) => ({
  cardNo,
  punchTime: 10 * H + minute * 600,
  punchDatetime: new Date(Date.UTC(2026, 4, 24, 10, minute)).toISOString(),
  subSecond: 17,
});

const rows = (cardNo: number) =>
  ctx.db.punch.count({ where: { eventId: ctx.eventId, cardNo, source: "backup_memory" } });

const journalled = async (cardNo: number) =>
  (
    await ctx.db.journalEntry.findMany({
      where: { eventId: ctx.eventId, type: "punch.recorded" },
      select: { payload: true },
    })
  ).filter((e) => (e.payload as { cardNo?: number }).cardNo === cardNo).length;

describe("importBackupPunches, repeated", () => {
  it("stores and journals each record once, and adds only what is new", async () => {
    const first = [punch(8_100_001, 1), punch(8_100_001, 2)];
    const read = (punches: ReturnType<typeof punch>[]) =>
      caller.control.importBackupPunches({ controlId: controlSeq, stationSerial: 1001, punches });

    expect(await read(first)).toMatchObject({ inserted: 2, duplicates: 0 });
    expect(await read(first)).toMatchObject({ inserted: 0, duplicates: 2, count: 0 });
    expect(await read([...first, punch(8_100_001, 3)])).toMatchObject({ inserted: 1, duplicates: 2 });
    expect(await rows(8_100_001)).toBe(3);
    expect(await journalled(8_100_001)).toBe(3);
  });

  it("does not bring back a punch that was pushed", async () => {
    const batch = { controlId: controlSeq, stationSerial: 1001, punches: [punch(8_100_002, 1)] };
    await caller.control.importBackupPunches(batch);
    const row = await ctx.db.punch.findFirstOrThrow({
      where: { eventId: ctx.eventId, cardNo: 8_100_002 },
    });
    await caller.control.pushBackupPunch({ punchId: row.id });
    expect(await caller.control.importBackupPunches(batch)).toMatchObject({ inserted: 0 });
  });

  it("keeps the punch of each unit at a control with two units", async () => {
    for (const stationSerial of [1001, 1002]) {
      const res = await caller.control.importBackupPunches({
        controlId: controlSeq,
        stationSerial,
        punches: [punch(8_100_003, 1)],
      });
      expect(res.inserted).toBe(1);
    }
    expect(await rows(8_100_003)).toBe(2);
  });

  it("stores a record once when two imports run at the same time", async () => {
    const batch = { controlId: controlSeq, stationSerial: 1001, punches: [punch(8_100_004, 1)] };
    const both = await Promise.all([
      caller.control.importBackupPunches(batch),
      caller.control.importBackupPunches(batch),
    ]);
    expect(both.map((r) => r.inserted).sort()).toEqual([0, 1]);
    expect(await rows(8_100_004)).toBe(1);
  });

  it("recognises a row that came from another node", async () => {
    await caller.events.push({
      events: [
        {
          id: randomUUID(),
          type: "punch.recorded" as never,
          competitionId: ctx.nameId,
          stationId: "venue",
          timestamp: 1_700_000_000_000,
          payload: {
            id: randomUUID(),
            cardNo: 8_100_005,
            controlCode: 45,
            time: punch(8_100_005, 1).punchTime,
            origin: "backup_memory",
            backupRow: true,
          },
        },
      ],
    });
    expect(await rows(8_100_005)).toBe(1);
    const again = await caller.control.importBackupPunches({
      controlId: controlSeq,
      stationSerial: 1001,
      punches: [punch(8_100_005, 1)],
    });
    expect(again).toMatchObject({ inserted: 0, duplicates: 1 });
  });
});

import { describe, expect, it } from "vitest";
import { newBackupPunches, type BackupPunchIdentity } from "../backupPunchDedupe.js";

const punch = (over: Partial<BackupPunchIdentity> = {}): BackupPunchIdentity => ({
  cardNo: 8_000_123,
  controlCode: 45,
  unitId: "unit-a",
  time: 36_000,
  punchedAt: new Date("2026-05-24T10:00:00Z"),
  subSecond: 12,
  ...over,
});

describe("newBackupPunches", () => {
  it("drops a row the event already has and one repeated in the batch", () => {
    const later = punch({ time: 36_010 });
    expect(newBackupPunches([punch()], [punch(), later, { ...later }])).toEqual([later]);
  });

  it("keeps the same punch from another unit at the control", () => {
    expect(newBackupPunches([punch()], [punch({ unitId: "unit-b" })])).toHaveLength(1);
  });

  it("treats a row stored before its unit was known as the same record", () => {
    expect(newBackupPunches([punch({ unitId: null })], [punch()])).toEqual([]);
    expect(newBackupPunches([punch()], [punch({ unitId: null })])).toEqual([]);
  });

  it("keeps punches that differ in card, date or fraction", () => {
    const others = [
      punch({ cardNo: 8_000_124 }),
      punch({ punchedAt: new Date("2026-05-23T10:00:00Z") }),
      punch({ subSecond: 13 }),
    ];
    expect(newBackupPunches([punch()], others)).toEqual(others);
  });

  it("recognises a row that came through the journal, without date and fraction", () => {
    expect(newBackupPunches([punch({ unitId: null, punchedAt: null, subSecond: null })], [punch()])).toEqual([]);
  });

  it("recognises the record when another laptop read the unit in another time zone", () => {
    expect(newBackupPunches([punch()], [punch({ punchedAt: new Date("2026-05-24T08:00:00Z") })])).toEqual([]);
  });
});

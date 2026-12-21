/**
 * Which rows of a unit's backup are new to the event.
 *
 * Reading the same unit twice must add nothing: `punches` has no unique index
 * for backup rows (existing events already hold duplicates and the key has
 * nullable parts), so the import compares before it inserts.
 */
export interface BackupPunchIdentity {
  cardNo: number;
  controlCode: number;
  unitId: string | null;
  /** ZeroTime-relative deciseconds, 0 = no time. */
  time: number;
  punchedAt: Date | null;
  subSecond: number | null;
}

function recordKey(p: BackupPunchIdentity): string {
  return [
    p.cardNo,
    p.controlCode,
    p.time,
    p.punchedAt?.getTime() ?? "",
    p.subSecond ?? "",
  ].join("|");
}

/**
 * The rows of `incoming` that neither `existing` nor an earlier incoming row
 * already covers. Two units may hold the same punch of the same card (two
 * units at one control), so the unit is part of the identity; a row stored
 * before its unit was known (`unitId` null) counts as the same record.
 */
export function newBackupPunches<T extends BackupPunchIdentity>(
  existing: readonly BackupPunchIdentity[],
  incoming: readonly T[],
): T[] {
  const seen = new Map<string, Set<string | null>>();
  const add = (p: BackupPunchIdentity) => {
    const key = recordKey(p);
    const units = seen.get(key) ?? new Set<string | null>();
    units.add(p.unitId);
    seen.set(key, units);
  };
  for (const p of existing) add(p);
  const fresh: T[] = [];
  for (const p of incoming) {
    const units = seen.get(recordKey(p));
    if (units && (p.unitId === null || units.has(p.unitId) || units.has(null))) continue;
    add(p);
    fresh.push(p);
  }
  return fresh;
}

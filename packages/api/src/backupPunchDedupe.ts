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

/**
 * A browser turns the unit's wall clock into an instant in its own zone, so
 * two laptops in different zones give one record two instants, some hours
 * apart. The same time of day on another day is at least 23 hours away.
 */
const SAME_RECORD_MS = 20 * 3600 * 1000;

function sameRecord(a: BackupPunchIdentity, b: BackupPunchIdentity): boolean {
  // Two units may hold the same punch of the same card (two units at one
  // control). A row stored before its unit was known is the same record.
  if (a.unitId !== null && b.unitId !== null && a.unitId !== b.unitId) return false;
  // A row that came through the journal has neither date nor fraction.
  if (a.punchedAt === null || b.punchedAt === null) return true;
  return (
    a.subSecond === b.subSecond &&
    Math.abs(a.punchedAt.getTime() - b.punchedAt.getTime()) < SAME_RECORD_MS
  );
}

/**
 * The rows of `incoming` that neither `existing` nor an earlier incoming row
 * already covers.
 */
export function newBackupPunches<T extends BackupPunchIdentity>(
  existing: readonly BackupPunchIdentity[],
  incoming: readonly T[],
): T[] {
  const byPunch = new Map<string, BackupPunchIdentity[]>();
  const candidates = (p: BackupPunchIdentity) => {
    const key = `${p.cardNo}|${p.controlCode}|${p.time}`;
    let list = byPunch.get(key);
    if (!list) byPunch.set(key, (list = []));
    return list;
  };
  for (const p of existing) candidates(p).push(p);
  return incoming.filter((p) => {
    const known = candidates(p);
    if (known.some((k) => sameRecord(k, p))) return false;
    known.push(p);
    return true;
  });
}

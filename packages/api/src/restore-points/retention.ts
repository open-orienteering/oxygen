/** Which restore points go (docs/system/restore-points.md §2.3). Pure. */

export const MAX_POINTS = 20;
export const KEEP_DAYS = 30;

export interface KeptPoint {
  id: string;
  kind: string;
  createdAt: Date;
}

/**
 * Those older than 30 days, and those over 20: of the automatic ones the one
 * that came soonest after another, so that a session's start outlives the many
 * within it; without any, the oldest. Never the newest, nor one named in `keep`.
 */
export function expired(points: readonly KeptPoint[], now: Date, keep: readonly string[] = []): string[] {
  const byAge = [...points].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const safe = new Set([...keep, ...byAge.slice(-1).map(({ id }) => id)]);
  const open = byAge.filter(({ id }) => !safe.has(id));
  const old = open.filter(({ createdAt }) => createdAt.getTime() < now.getTime() - KEEP_DAYS * 86_400_000);
  const gone = new Set(old);
  while (points.length - gone.size > MAX_POINTS) {
    const left = byAge.filter((point) => !gone.has(point));
    const wait = (point: KeptPoint) => point.createdAt.getTime() - (left[left.indexOf(point) - 1]?.createdAt.getTime() ?? -Infinity);
    const free = left.filter((point) => open.includes(point));
    const automatic = free.filter(({ kind }) => kind === "auto");
    const next = automatic.length > 0 ? automatic.reduce((a, b) => (wait(b) < wait(a) ? b : a)) : free[0];
    if (!next) break;
    gone.add(next);
  }
  return byAge.filter((point) => gone.has(point)).map(({ id }) => id);
}

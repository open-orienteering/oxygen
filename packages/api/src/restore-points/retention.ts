/** Which restore points go (docs/system/restore-points.md §2.3). Pure. */

export const MAX_POINTS = 20;
export const KEEP_DAYS = 30;

export interface KeptPoint {
  id: string;
  kind: string;
  createdAt: Date;
}

/**
 * Those older than 30 days, and those over 20: the oldest automatic ones
 * first, then the oldest. Never the newest, nor one named in `keep`.
 */
export function expired(points: readonly KeptPoint[], now: Date, keep: readonly string[] = []): string[] {
  const byAge = [...points].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const safe = new Set([...keep, ...byAge.slice(-1).map(({ id }) => id)]);
  const open = byAge.filter(({ id }) => !safe.has(id));
  const old = open.filter(({ createdAt }) => createdAt.getTime() < now.getTime() - KEEP_DAYS * 86_400_000);
  const rest = open.filter((point) => !old.includes(point));
  const over = Math.max(0, points.length - old.length - MAX_POINTS);
  const order = [...rest.filter(({ kind }) => kind === "auto"), ...rest.filter(({ kind }) => kind !== "auto")];
  return [...old, ...order.slice(0, over)].map(({ id }) => id);
}

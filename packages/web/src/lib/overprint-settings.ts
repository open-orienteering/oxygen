/**
 * The values of the event's overprint setting as its fields show and store them (slice K, K13;
 * docs/course-layout.md §10 "Where it is set"). The component is `components/OverprintSettings.tsx`.
 */
import type { EventOverprint } from "@oxygen/shared";

/** The section's anchor: Layout mode's Paper info links here (`/…/event#map-print`). */
export const MAP_PRINT_ANCHOR = "map-print";

export const OVERPRINT_KEYS = ["circle", "line", "number"] as const;
export type OverprintKey = (typeof OVERPRINT_KEYS)[number];
export const OVERPRINT_MIN_PCT = 25;
export const OVERPRINT_MAX_PCT = 400;

/** A stored multiplier as the field shows it: per cent to one decimal, 100 for a missing key. */
export const overprintPct = (v: number | undefined): number => Math.round((v ?? 1) * 1000) / 10;

/** The fields as the value to store, or null when one is not a number within the bounds. */
export function overprintOfFields(fields: Record<OverprintKey, string>): EventOverprint | null {
  const out: EventOverprint = {};
  for (const key of OVERPRINT_KEYS) {
    const pct = Number(fields[key].trim().replace(",", "."));
    if (fields[key].trim() === "" || !Number.isFinite(pct) || pct < OVERPRINT_MIN_PCT || pct > OVERPRINT_MAX_PCT) return null;
    if (pct !== 100) out[key] = pct / 100;
  }
  return out;
}

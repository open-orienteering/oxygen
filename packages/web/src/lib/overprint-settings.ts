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

/** A stored value as the three fields show it. */
export const overprintFields = (o: EventOverprint): Record<OverprintKey, string> => ({ circle: String(overprintPct(o.circle)), line: String(overprintPct(o.line)), number: String(overprintPct(o.number)) });

/**
 * The fields as the value to store, or null when a field that was changed is not a number within the bounds.
 * A field that still shows what is stored keeps the stored number as it is: a value the field only shows
 * rounded (a converted template's 114.2857… %) or one outside the setting's bounds (the API's are wider) is not
 * rewritten, and does not stop the other fields from being saved. A changed field is read to one decimal.
 */
export function overprintOfFields(fields: Record<OverprintKey, string>, stored: EventOverprint = {}): EventOverprint | null {
  const shown = overprintFields(stored);
  const out: EventOverprint = {};
  for (const key of OVERPRINT_KEYS) {
    const text = fields[key].trim();
    if (text === shown[key]) {
      if (stored[key] !== undefined && stored[key] !== 1) out[key] = stored[key];
      continue;
    }
    const pct = Math.round(Number(text.replace(",", ".")) * 10) / 10;
    if (text === "" || !Number.isFinite(pct) || pct < OVERPRINT_MIN_PCT || pct > OVERPRINT_MAX_PCT) return null;
    if (pct !== 100) out[key] = pct / 100;
  }
  return out;
}

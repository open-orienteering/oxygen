/** What differs between a restore point and the event as it is (docs/system/restore-points.md §3). Pure. */
import { PARTS, type Part, type PointContent, type PointRow } from "./format.js";

export interface PartDiff {
  /** In the event and not in the point. */
  made: PointRow[];
  /** In both and different: the point's row. */
  changed: PointRow[];
  /** In the point and not in the event any more: the point's row. */
  gone: PointRow[];
}

export interface PointDiff {
  parts: Record<Part, PartDiff>;
  event: boolean;
  empty: boolean;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A column that only one of two rows has came or went with a version of Oxygen: no difference. */
function sameRow(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return Object.keys(a).every((key) => {
    if (!(key in b) || same(a[key], b[key])) return true;
    if (key !== "courseControls") return false;
    const [left, right] = [a[key], b[key]] as Record<string, unknown>[][];
    return left.length === right.length && left.every((row, i) => sameRow(row, right[i]));
  });
}

export function diffOf(point: PointContent, now: PointContent): PointDiff {
  const parts = Object.fromEntries(
    PARTS.map((part) => {
      const present = new Map(now.parts[part].map((row) => [row.id, row]));
      const kept = new Set(point.parts[part].map((row) => row.id));
      const diff: PartDiff = { made: now.parts[part].filter((row) => !kept.has(row.id)), changed: [], gone: [] };
      for (const row of point.parts[part]) {
        const current = present.get(row.id);
        if (!current) diff.gone.push(row);
        else if (!sameRow(row, current)) diff.changed.push(row);
      }
      return [part, diff];
    }),
  ) as Record<Part, PartDiff>;
  const event = !same(point.event, now.event);
  // A class made or deleted since stays so: of a class only its links are the point's.
  const counts = PARTS.map((part) => (part === "classes" ? parts.classes.changed : Object.values(parts[part]).flat()).length);
  const empty = !event && counts.every((count) => count === 0);
  return { parts, event, empty };
}

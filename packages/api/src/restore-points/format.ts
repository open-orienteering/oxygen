/**
 * What a restore point holds and how it is stored (docs/system/restore-points.md
 * §2): the event's course setting and layout, never its entries, cards or
 * results. Pure; `take.ts` reads the rows and `apply.ts` writes them back.
 */
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

/** The version of the JSON below. A reader refuses one it does not know. */
export const FORMAT = 1;

/** In the order a restore writes them: what others refer to comes first. */
export const PARTS = ["controls", "courses", "graphics", "templates", "maps", "pageObjects", "mapObjects", "classes", "routes"] as const;
export type Part = (typeof PARTS)[number];

/** A row as JSON holds it: `BigInt` as a decimal string, a time as ISO text. */
export type PointRow = Record<string, unknown> & { id: string };

export interface PointContent {
  parts: Record<Part, PointRow[]>;
  /** The columns of the event row that are about printing. */
  event: Record<string, unknown>;
  /** The map the positions belong to. */
  map: { documentHash: string | null };
}

/**
 * Not kept: which event it is, and what every write stamps. A row that a
 * restore writes gets a version of its own.
 */
const DROPPED = new Set(["eventId", "version", "updatedAt"]);

export function toJson(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, inner]) => inner !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, toJson(inner)]),
    );
  }
  return value;
}

export function pointRow(row: Record<string, unknown>): PointRow {
  return toJson(Object.fromEntries(Object.entries(row).filter(([key]) => !DROPPED.has(key)))) as PointRow;
}

/** The same content gives the same text, whatever order its rows and keys came in. */
function canonical({ parts, event, map }: PointContent): string {
  const sorted = Object.fromEntries(PARTS.map((part) => [part, [...parts[part]].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))]));
  return JSON.stringify(toJson({ parts: sorted, event, map }));
}

export const digestOf = (content: PointContent) => createHash("sha256").update(canonical(content)).digest("hex");

export const pack = (content: PointContent): Buffer => gzipSync(`{"format":${FORMAT},"content":${canonical(content)}}`);

export function unpack(data: Uint8Array): PointContent {
  const { format, content } = JSON.parse(gunzipSync(data).toString("utf8")) as { format: number; content: PointContent };
  if (format !== FORMAT) throw new Error(`Restore point format ${format} is not known here`);
  // A part that a later version added is empty in an older point.
  for (const part of PARTS) content.parts[part] ??= [];
  return content;
}

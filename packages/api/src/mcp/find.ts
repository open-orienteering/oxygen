/** Search over the operations (docs/system/mcp.md §4.2). */
import type { Operation, Registry } from "./registry.js";

export interface Found {
  op: string;
  summary: string;
  risk: string;
  data?: string;
}

/** Words that say nothing about an operation. */
const EMPTY = new Set(["a", "an", "and", "by", "for", "in", "is", "my", "of", "on", "or", "the", "to", "what", "which", "with"]);

const words = (text: string): string[] =>
  text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !EMPTY.has(word));

/** A word matches its plural and its other endings: "courses" finds "course". */
const matches = (have: string, want: string) => {
  const stem = want.length > 4 ? want.replace(/(ies|es|s)$/, "") : want.length === 4 ? want.replace(/s$/, "") : want;
  return have.startsWith(stem);
};

interface Wanted {
  word: string;
  /** From 1 for a word of nearly every operation to 2 for one that few have: "date" says more than "event". */
  weight: number;
}

const allWords = ({ path, meta }: Operation) => words(`${path} ${meta.summary}`);

function weighed(wanted: readonly string[], operations: readonly Operation[]): Wanted[] {
  const texts = operations.map(allWords);
  return wanted.map((word) => {
    const share = texts.filter((text) => text.some((w) => matches(w, word))).length / texts.length;
    return { word, weight: 1 + (1 - share) ** 8 };
  });
}

function score(op: Operation, wanted: readonly Wanted[]): number {
  const name = words(op.path);
  const summary = words(op.meta.summary);
  const rest = words(op.meta.description ?? "");
  let total = 0;
  for (const { word, weight } of wanted) {
    if (name.some((w) => matches(w, word))) total += 5 * weight;
    else if (summary.some((w) => matches(w, word))) total += 3 * weight;
    else if (rest.some((w) => matches(w, word))) total += weight;
  }
  return total;
}

export function foundOf({ path, meta }: Operation): Found {
  return { op: path, summary: meta.summary, risk: meta.risk, ...(meta.data ? { data: meta.data } : {}) };
}

const isRead = ({ meta }: Operation) => meta.risk === "read";

/** The best matches first, reads before the rest where they are equal; every operation of the area when there is no query. A query without a word matches nothing. */
export function findOperations(registry: Registry, query: string | undefined, area: string | undefined, limit: number) {
  const wanted = weighed(words(query ?? ""), [...registry.operations.values()]);
  const pool = [...registry.operations.values()].filter((op) => !area || op.area === area);
  const hits = query
    ? pool
        .map((op) => ({ op, score: score(op, wanted) }))
        .filter((hit) => hit.score > 0)
        .sort((a, b) => b.score - a.score || Number(isRead(b.op)) - Number(isRead(a.op)) || a.op.path.localeCompare(b.op.path))
        .map((hit) => hit.op)
    : pool;
  return { total: hits.length, operations: hits.slice(0, limit).map(foundOf) };
}

/** The areas with how many operations each has. */
export function areasOf(registry: Registry): Record<string, number> {
  const areas: Record<string, number> = {};
  for (const { area } of registry.operations.values()) areas[area] = (areas[area] ?? 0) + 1;
  return areas;
}

/** Keeps an answer small enough to read (docs/system/mcp.md §4.5). All values are plain JSON. */

/** The most characters one tool call answers with. */
export const MAX_RESULT_CHARS = 60_000;

type Json = unknown;

const isObject = (value: Json): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Only the named fields, as dot paths; an array on the way is mapped through. */
export function project(value: Json, fields: readonly string[]): Json {
  if (Array.isArray(value)) return value.map((item) => project(item, fields));
  if (!isObject(value)) return value;
  const inner = new Map<string, string[] | null>();
  for (const field of fields) {
    const dot = field.indexOf(".");
    const head = dot < 0 ? field : field.slice(0, dot);
    if (dot < 0) inner.set(head, null);
    else if (inner.get(head) !== null) inner.set(head, [...(inner.get(head) ?? []), field.slice(dot + 1)]);
  }
  const out: Record<string, Json> = {};
  for (const [head, rest] of inner) {
    if (Object.hasOwn(value, head)) out[head] = rest ? project(value[head], rest) : value[head];
  }
  return out;
}

export interface Page {
  value: Json;
  /** Set when the answer was a list: how long it is in full. */
  total?: number;
  offset?: number;
}

/** `limit` and `offset` on an answer that is a list; anything else passes. */
export function page(value: Json, limit?: number, offset = 0): Page {
  if (!Array.isArray(value)) return { value };
  const end = limit === undefined ? undefined : offset + limit;
  return { value: value.slice(offset, end), total: value.length, ...(offset > 0 ? { offset } : {}) };
}

export interface Fitted {
  value: Json;
  truncated?: true;
  /** How many of a cut list's items are here. */
  returned?: number;
  hint?: string;
}

/** How many characters a value takes as JSON. */
export const sizeOf = (value: Json) => JSON.stringify(value)?.length ?? 0;

/** `value` in at most about `max` characters: the head of a list, the outline of an object. */
export function fit(value: Json, max: number): Fitted {
  if (sizeOf(value) <= max) return { value };
  if (Array.isArray(value)) {
    let used = 2;
    let count = 0;
    while (count < value.length) {
      used += sizeOf(value[count]) + 1;
      if (used > max) break;
      count++;
    }
    if (count > 0) {
      return {
        value: value.slice(0, count),
        truncated: true,
        returned: count,
        hint: "Too long. Read on with offset, or ask for fewer fields.",
      };
    }
  }
  // As deep as there is room for; one line always fits.
  const outlines = [2, 1, 0].map((depth) => outline(value, depth));
  return {
    value: outlines.find((candidate) => sizeOf(candidate) <= max) ?? `${typeName(value).slice(0, 200)}…`,
    truncated: true,
    hint: "Too long. This is only its outline: ask for the parts you need with fields.",
  };
}

/** Names, types and lengths, some levels down, so that the caller can pick `fields`. */
function outline(value: Json, depth: number): Json {
  if (Array.isArray(value)) return `list of ${value.length}${value.length > 0 ? `, each ${typeName(value[0])}` : ""}`;
  if (!isObject(value) || depth === 0) return typeName(value);
  const entries = Object.entries(value);
  const shown = entries.slice(0, 60).map(([key, inner]) => [key, outline(inner, depth - 1)] as const);
  if (entries.length > shown.length) shown.push(["…", `${entries.length - shown.length} more`]);
  return Object.fromEntries(shown);
}

function typeName(value: Json): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `list of ${value.length}`;
  if (isObject(value)) return `{ ${Object.keys(value).slice(0, 40).join(", ")} }`;
  return typeof value;
}

/** How many characters each answer may take: the short ones what they need, the long ones an equal share of the rest. */
export function shares(sizes: readonly number[], max: number): number[] {
  const out = new Array<number>(sizes.length);
  let left = max;
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[a] - sizes[b]);
  order.forEach((index, done) => {
    out[index] = Math.min(sizes[index], Math.floor(left / (order.length - done)));
    left -= out[index];
  });
  return out;
}

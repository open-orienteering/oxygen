/**
 * `{ "$ref": "label.path" }` in an input stands for a value from an earlier
 * call's answer in the same batch (docs/system/mcp.md §6.1), so that nine
 * new controls and the course through them are one call.
 */

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function refOf(value: unknown): string | null {
  return isObject(value) && typeof value.$ref === "string" && Object.keys(value).length === 1 ? value.$ref : null;
}

export const isReference = (value: unknown) => refOf(value) !== null;

const labelOf = (ref: string) => ref.split(".", 1)[0];

/** The labels an input refers to. */
export function labelsIn(input: unknown): string[] {
  const labels = new Set<string>();
  const walk = (value: unknown) => {
    const ref = refOf(value);
    if (ref !== null) labels.add(labelOf(ref));
    else if (Array.isArray(value)) value.forEach(walk);
    else if (isObject(value)) Object.values(value).forEach(walk);
  };
  walk(input);
  return [...labels];
}

/** A reference that leads nowhere. */
export class BadReferenceError extends Error {}

/** The input with every reference replaced; numbers stay numbers. */
export function resolveRefs(input: unknown, answers: ReadonlyMap<string, unknown>): unknown {
  const ref = refOf(input);
  if (ref !== null) return follow(ref, answers);
  if (Array.isArray(input)) return input.map((item) => resolveRefs(item, answers));
  if (isObject(input)) return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, resolveRefs(value, answers)]));
  return input;
}

function follow(ref: string, answers: ReadonlyMap<string, unknown>): unknown {
  const [label, ...path] = ref.split(".");
  let value = answers.get(label);
  for (const key of path) {
    value = (isObject(value) || Array.isArray(value)) && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
  }
  if (value === undefined) throw new BadReferenceError(`{"$ref":"${ref.slice(0, 200)}"} leads to nothing in the answer of ${label.slice(0, 40)}.`);
  return value;
}

/**
 * The input of a procedure as JSON Schema, and what the MCP rule asks of it:
 * every field described, every untyped part owned up to, and a hash that moves
 * when the input does (docs/system/mcp.md §1.3, §1.6).
 */
import { createHash } from "node:crypto";
import { z } from "zod";

export type JsonSchema = { [keyword: string]: unknown };

function isSchema(value: unknown): value is JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The JSON Schema a client fills in. Throws on a type JSON has no form for. */
export function inputJsonSchema(input: unknown): JsonSchema {
  const schema: JsonSchema = { ...z.toJSONSchema(input as z.ZodType, { io: "input" }) };
  delete schema.$schema;
  return schema;
}

/** A schema longer than this is shown with its repeated parts written once, under $defs. */
const LONG_SCHEMA = 5_000;
const NO_LIMIT = [["minimum", Number.MIN_SAFE_INTEGER], ["maximum", Number.MAX_SAFE_INTEGER]] as const;

/** The same schema as a client reads it: without the bounds every whole number has, and short where it repeats itself. */
export function readableSchema(schema: JsonSchema, input: unknown): JsonSchema {
  const plain = (own: JsonSchema) =>
    JSON.parse(JSON.stringify(own), (_key, value: unknown) => {
      if (isSchema(value)) for (const [bound, none] of NO_LIMIT) if (value[bound] === none) delete value[bound];
      return value;
    }) as JsonSchema;
  const whole = plain(schema);
  const { length } = JSON.stringify(whole);
  if (length <= LONG_SCHEMA) return whole;
  const { $schema: _, ...shared } = z.toJSONSchema(input as z.ZodType, { io: "input", reused: "ref" }) as JsonSchema;
  const short = plain(shared);
  return JSON.stringify(short).length < length ? short : whole;
}

const UNIONS = ["anyOf", "oneOf", "allOf"] as const;

interface Child {
  path: string;
  schema: JsonSchema;
  /** A named field, which the rule wants described; the others are the containers in between. */
  field: boolean;
  /** The object is one branch of a union. */
  branch?: boolean;
  /** A literal field of such a branch: it tells the branches apart and says itself. */
  tag?: boolean;
  /** The other fields that branch must have. */
  beside?: string[];
}

function childrenOf(schema: JsonSchema, path: string, branch: boolean): Child[] {
  const children: Child[] = [];
  const at = (part: string) => (path ? `${path}.${part}` : part);
  if (isSchema(schema.properties)) {
    for (const [name, value] of Object.entries(schema.properties)) {
      if (!isSchema(value)) continue;
      const beside = branch ? ((schema.required ?? []) as string[]).filter((other) => other !== name) : undefined;
      children.push({ path: at(name), schema: value, field: true, tag: branch && "const" in value, beside });
    }
  }
  if (isSchema(schema.items)) children.push({ path: at("[]"), schema: schema.items, field: false });
  if (Array.isArray(schema.prefixItems)) {
    schema.prefixItems.forEach((value, i) => {
      if (isSchema(value)) children.push({ path: at(`[${i}]`), schema: value, field: false });
    });
  }
  if (isSchema(schema.additionalProperties)) {
    children.push({ path: at("*"), schema: schema.additionalProperties, field: false });
  }
  for (const key of UNIONS) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      for (const value of branches) if (isSchema(value)) children.push({ path, schema: value, field: false, branch: key !== "allOf" });
    }
  }
  return children;
}

function visit(root: JsonSchema, each: (child: Child, resolved: JsonSchema) => void): void {
  const seen = new Set<JsonSchema>();
  const walk = (child: Child) => {
    const resolved = resolveRef(child.schema, root);
    each(child, resolved);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    for (const next of childrenOf(resolved, child.path, child.branch ?? false)) walk(next);
  };
  walk({ path: "", schema: root, field: false });
}

function resolveRef(schema: JsonSchema, root: JsonSchema): JsonSchema {
  const ref = schema.$ref;
  if (typeof ref !== "string") return schema;
  if (ref === "#") return root;
  const target = ref
    .replace(/^#\//, "")
    .split("/")
    .reduce<unknown>((node, key) => (isSchema(node) ? node[key] : undefined), root);
  if (!isSchema(target)) throw new Error(`Unresolved $ref ${ref}`);
  return target;
}

function isDescribed(schema: JsonSchema): boolean {
  if (typeof schema.description === "string" && schema.description.trim() !== "") return true;
  const branches = schema.anyOf ?? schema.oneOf;
  if (!Array.isArray(branches)) return false;
  const real = branches.filter((b): b is JsonSchema => isSchema(b) && b.type !== "null");
  return real.length > 0 && real.every(isDescribed);
}

/** The fields at any depth that carry no description, as dot paths. */
export function undescribedFields(schema: JsonSchema): string[] {
  const missing = new Set<string>();
  visit(schema, ({ path, schema: own, field, tag }, resolved) => {
    if (field && !tag && !isDescribed(own) && !isDescribed(resolved)) missing.add(path);
  });
  return [...missing];
}

export interface VersionField {
  /** `baseVersion`, `mapBaseVersion`, `objects.[].baseVersion`. */
  path: string;
  /** In one form of several: the fields that tell the form is this one. */
  beside?: readonly string[];
}

/** Where an input says which version of a row it edits from. */
export function versionFields(schema: JsonSchema): VersionField[] {
  const found = new Map<string, VersionField>();
  visit(schema, ({ path, field, beside }) => {
    if (field && /(^|\.)(baseVersion|\w+BaseVersion)$/.test(path)) found.set(path, beside?.length ? { path, beside } : { path });
  });
  return [...found.values()];
}

interface Shape {
  properties: ReadonlyMap<string, JsonSchema>;
  /** Takes other keys as well. */
  open: boolean;
}

/** The schema without null as the only other choice, and of a tagged union the branch that `value` names; null when the parser has to judge. */
function settled(own: JsonSchema, value: unknown, root: JsonSchema): JsonSchema | null {
  const schema = resolveRef(own, root);
  const branches = schema.anyOf ?? schema.oneOf;
  if (!Array.isArray(branches)) return schema;
  const real = branches.filter((b): b is JsonSchema => isSchema(b) && b.type !== "null").map((b) => resolveRef(b, root));
  if (real.length === 1) return settled(real[0], value, root);
  if (!isSchema(value)) return null;
  const tagsOf = (branch: JsonSchema) =>
    Object.entries(isSchema(branch.properties) ? branch.properties : {}).filter((entry): entry is [string, JsonSchema] => isSchema(entry[1]) && "const" in entry[1]);
  if (!real.every((branch) => tagsOf(branch).length > 0)) return null;
  const named = real.filter((branch) => tagsOf(branch).every(([key, tag]) => !(key in value) || value[key] === tag.const) && tagsOf(branch).some(([key]) => key in value));
  return named.length === 1 ? named[0] : null;
}

function shapeOf(own: JsonSchema, value: unknown, root: JsonSchema): Shape | null {
  const schema = settled(own, value, root);
  if (!schema) return null;
  const parts = Array.isArray(schema.allOf) ? schema.allOf.filter(isSchema).map((part) => shapeOf(part, value, root)) : [];
  if (isSchema(schema.properties)) {
    const rest = schema.additionalProperties;
    const properties = Object.entries(schema.properties).filter((entry): entry is [string, JsonSchema] => isSchema(entry[1]));
    parts.push({ properties: new Map(properties), open: rest !== undefined && rest !== false });
  }
  if (parts.length === 0 || parts.includes(null)) return null;
  const known = parts as Shape[];
  return { properties: new Map(known.flatMap(({ properties }) => [...properties])), open: known.some(({ open }) => open) };
}

/**
 * The fields an input has and its schema does not, as dot paths. zod drops
 * them, so a misspelt or misplaced field would pass for one that was used.
 * The branches of a union without tags are its parser's to judge.
 */
export function unknownFields(root: JsonSchema, input: unknown, isOpaque: (value: unknown) => boolean = () => false): string[] {
  const unknown: string[] = [];
  const walk = (own: JsonSchema, value: unknown, at: string) => {
    if (isOpaque(value)) return;
    if (Array.isArray(value)) {
      const items = settled(own, value, root)?.items;
      if (isSchema(items)) for (const [i, item] of value.entries()) walk(items, item, `${at}[${i}]`);
      return;
    }
    if (!isSchema(value)) return;
    const shape = shapeOf(own, value, root);
    if (!shape) return;
    for (const [key, item] of Object.entries(value)) {
      const path = at ? `${at}.${key}` : key;
      const known = shape.properties.get(key);
      if (known) walk(known, item, path);
      else if (!shape.open) unknown.push(path);
    }
  };
  walk(root, input, "");
  return unknown;
}

/** The keywords that narrow what a schema accepts, as far as zod writes them. */
const CONSTRAINTS = [
  "type", "properties", "required", "items", "prefixItems", "anyOf", "oneOf", "allOf", "not", "enum", "const",
  "additionalProperties", "propertyNames", "$ref", "multipleOf",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "minLength", "maxLength", "minItems", "maxItems",
] as const;
const CONSTRAINING: ReadonlySet<string> = new Set([...CONSTRAINTS, "pattern", "format"]);

/** The parts that accept anything at all (`z.unknown()`, `z.any()`), as dot paths. */
export function looseLeaves(schema: JsonSchema): string[] {
  const loose = new Set<string>();
  visit(schema, ({ path }, resolved) => {
    if (!Object.keys(resolved).some((key) => CONSTRAINING.has(key))) loose.add(path);
  });
  return [...loose];
}

/**
 * The keywords the hash covers: what a caller may send, and what it is told.
 * `pattern`, `format` and `default` are left out: they are where a zod patch
 * release changes its output without the input having changed.
 */
const HASHED: ReadonlySet<string> = new Set([...CONSTRAINTS, "description"]);
const NAMED_SCHEMAS: ReadonlySet<string> = new Set(["properties", "$defs"]);

/** `schema` cut down to the hashed keywords, with sorted keys and `required`. */
export function surfaceProjection(schema: JsonSchema): unknown {
  const out: JsonSchema = {};
  for (const key of Object.keys(schema).sort()) {
    const value = schema[key];
    if (NAMED_SCHEMAS.has(key) && isSchema(value)) {
      const named: JsonSchema = {};
      for (const name of Object.keys(value).sort()) named[name] = projectValue(value[name]);
      out[key] = named;
    } else if (key === "required" && Array.isArray(value)) {
      if (value.length > 0) out.required = [...(value as string[])].sort();
    } else if (HASHED.has(key)) {
      // `.int()` writes the safe integer range out as bounds; it says nothing.
      if (typeof value === "number" && Math.abs(value) === Number.MAX_SAFE_INTEGER) continue;
      // Every record with plain string keys has these; only other keys say something.
      if (key === "propertyNames" && isSchema(value) && Object.keys(value).join() === "type") continue;
      out[key] = key === "enum" || key === "const" ? value : projectValue(value);
    }
  }
  return out;
}

function projectValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(projectValue);
  return isSchema(value) ? surfaceProjection(value) : value;
}

/** Sixteen hex digits that move when the input does; null for a procedure without one. */
export function schemaHash(schema: JsonSchema | null, optional: boolean): string | null {
  if (!schema) return null;
  const material = JSON.stringify({ optional, schema: surfaceProjection(schema) });
  return createHash("sha256").update(material).digest("hex").slice(0, 16);
}

/**
 * The input of a procedure as JSON Schema, and what the MCP rule asks of it:
 * every field described, every untyped part owned up to, and a hash that moves
 * when the input does (docs/system/mcp.md §1.3, §1.7).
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
}

function childrenOf(schema: JsonSchema, path: string, branch: boolean): Child[] {
  const children: Child[] = [];
  const at = (part: string) => (path ? `${path}.${part}` : part);
  if (isSchema(schema.properties)) {
    for (const [name, value] of Object.entries(schema.properties)) {
      if (isSchema(value)) children.push({ path: at(name), schema: value, field: true, tag: branch && "const" in value });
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

/** Where an input says which version of a row it edits from: `baseVersion`, `mapBaseVersion`, `objects.[].baseVersion`. */
export function versionFields(schema: JsonSchema): string[] {
  const found = new Set<string>();
  visit(schema, ({ path, field }) => {
    if (field && /(^|\.)(baseVersion|\w+BaseVersion)$/.test(path)) found.add(path);
  });
  return [...found];
}

/**
 * The fields an input has and its schema does not, as dot paths. zod drops
 * them, so a misspelt or misplaced field would pass for one that was used.
 * A union's branches are its parser's to judge, unless null is the only other.
 */
export function unknownFields(root: JsonSchema, input: unknown, isOpaque: (value: unknown) => boolean = () => false): string[] {
  const unknown: string[] = [];
  const walk = (own: JsonSchema, value: unknown, at: string) => {
    if (isOpaque(value)) return;
    let schema = resolveRef(own, root);
    const branches = schema.anyOf ?? schema.oneOf;
    if (Array.isArray(branches)) {
      const real = branches.filter((b): b is JsonSchema => isSchema(b) && b.type !== "null");
      if (real.length !== 1) return;
      schema = resolveRef(real[0], root);
    }
    if (Array.isArray(value)) {
      if (isSchema(schema.items)) for (const [i, item] of value.entries()) walk(schema.items, item, `${at}[${i}]`);
      return;
    }
    if (!isSchema(value) || !isSchema(schema.properties)) return;
    const rest = schema.additionalProperties;
    for (const [key, item] of Object.entries(value)) {
      const path = at ? `${at}.${key}` : key;
      const known = Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
      if (isSchema(known)) walk(known, item, path);
      else if (rest === undefined || rest === false) unknown.push(path);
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

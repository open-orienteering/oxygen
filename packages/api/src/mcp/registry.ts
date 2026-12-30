/**
 * Every procedure of the router with what it declares about itself
 * (docs/system/mcp.md §1). This is the one file that reads tRPC's `_def`.
 */
import type { z } from "zod";
import { isHidden, metaProblems, type McpDescribed, type OxygenMeta, type ProcedureType } from "./meta.js";
import { inputJsonSchema, looseLeaves, schemaHash, undescribedFields, versionFields, type JsonSchema, type VersionField } from "./schema.js";

/** Router names kept for old web bundles; the MCP surface has the name on the right only. */
export const ALIAS_ROUTERS: Readonly<Record<string, string>> = { competition: "event" };

export interface Operation {
  /** The tRPC path, which is the operation's name: `course.create`. */
  path: string;
  /** The router the path starts with. */
  area: string;
  type: ProcedureType;
  meta: McpDescribed;
  /** Refused while another node holds the event (`raceProcedure`). */
  race: boolean;
  /** About the one event its caller names, and not the whole instance. */
  inEvent: boolean;
  /** Null when the procedure takes no input. */
  input: JsonSchema | null;
  /** The whole input may be left out. */
  inputOptional: boolean;
  inputHash: string | null;
  /** Checks an input without running anything; null when there is none. */
  parser: z.ZodType | null;
  /** Where the input names the version it edits from (`baseVersion`), as dot paths. */
  versionFields: readonly VersionField[];
}

export interface Registry {
  operations: ReadonlyMap<string, Operation>;
  /** Path to reason. */
  hidden: ReadonlyMap<string, string>;
  /** Paths that declare nothing. */
  undescribed: readonly string[];
  /** Alias path to the path it stands for. */
  aliases: ReadonlyMap<string, string>;
  /** Everything that breaks the rule, for the surface test. */
  problems: readonly string[];
}

/** The part of a built procedure this file relies on (tRPC 11). */
interface ProcedureDef {
  type: string;
  inputs: readonly z.ZodType[];
  meta?: OxygenMeta;
}

export interface WalkableRouter {
  _def: { procedures: Record<string, unknown>; lazy?: Record<string, unknown> };
}

function defOf(procedure: unknown): ProcedureDef {
  return (procedure as { _def: ProcedureDef })._def;
}

export function buildRegistry(router: WalkableRouter): Registry {
  const { procedures } = router._def;
  const operations = new Map<string, Operation>();
  const hidden = new Map<string, string>();
  const undescribed: string[] = [];
  const aliases = new Map<string, string>();
  const problems: string[] = [];
  const summaries = new Map<string, string>();
  for (const name of Object.keys(router._def.lazy ?? {})) {
    problems.push(`${name}: a lazy router cannot be walked; import it`);
  }

  for (const path of Object.keys(procedures).sort()) {
    const dot = path.indexOf(".");
    if (dot < 0) {
      problems.push(`${path}: a procedure outside a router has no area`);
      continue;
    }
    const area = path.slice(0, dot);
    const target = ALIAS_ROUTERS[area];
    if (target !== undefined) {
      const real = `${target}${path.slice(area.length)}`;
      aliases.set(path, real);
      if (procedures[real] !== procedures[path]) problems.push(`${path}: is not the same procedure as ${real}`);
      continue;
    }

    const { type, inputs, meta } = defOf(procedures[path]);
    if (type !== "query" && type !== "mutation") {
      problems.push(`${path}: a ${type} has no MCP form`);
      continue;
    }
    const mcp = meta?.mcp;
    if (!mcp) {
      undescribed.push(path);
      continue;
    }
    problems.push(...metaProblems(path, type, mcp));
    if (isHidden(mcp)) {
      hidden.set(path, mcp.hidden);
      continue;
    }

    const twin = summaries.get(mcp.summary);
    if (twin) problems.push(`${path}: has the same summary as ${twin}`);
    summaries.set(mcp.summary, path);

    if (inputs.length > 1) {
      problems.push(`${path}: chains ${inputs.length} inputs; give it one`);
      continue;
    }
    const parser = inputs[0];
    let input: JsonSchema | null = null;
    if (parser) {
      try {
        input = inputJsonSchema(parser);
      } catch (err) {
        problems.push(`${path}: the input has no JSON Schema: ${(err as Error).message}`);
        continue;
      }
      problems.push(...inputProblems(path, input, mcp));
    }
    if (mcp.example !== undefined && !(parser ? parser.safeParse(mcp.example).success : false)) {
      problems.push(`${path}: the example does not parse`);
    }
    const inputOptional = parser ? acceptsNothing(parser) : true;
    operations.set(path, {
      path,
      area,
      type,
      meta: mcp,
      race: meta?.race === true,
      inEvent: meta?.inEvent === true || mcp.eventField !== undefined,
      input,
      inputOptional,
      inputHash: schemaHash(input, inputOptional),
      parser: parser ?? null,
      versionFields: input ? versionFields(input) : [],
    });
  }
  for (const op of operations.values()) problems.push(...previewProblems(op, operations));
  return { operations, hidden, undescribed, aliases, problems };
}

/** A preview reads, may be shown to whoever may run the operation, and has all it needs in the input it is given. */
function previewProblems({ path, meta, input }: Operation, operations: ReadonlyMap<string, Operation>): string[] {
  if (!meta.preview) return meta.risk === "destructive" && !meta.dryRun ? [`${path}: a destructive operation names the read that shows what it takes along (preview)`] : [];
  const read = operations.get(meta.preview.op);
  const shows = read?.meta.risk === "read" || (read?.type === "query" && read.meta.risk === "admin" && meta.risk === "admin");
  if (!read || !shows) return [`${path}: the preview ${meta.preview.op} is not a described read`];
  if (read.meta.data === "personal" && meta.data !== "personal") return [`${path}: the preview ${read.path} is personal, so this is too`];
  const has = Object.keys((input?.properties ?? {}) as object);
  const lacks = ((read.input?.required ?? []) as string[]).filter((field) => !has.includes(field));
  return lacks.length > 0 ? [`${path}: the preview ${read.path} needs ${lacks.join(", ")}`] : [];
}

/** zod drops an optional root from the JSON Schema, so ask the parser. */
function acceptsNothing(parser: z.ZodType): boolean {
  try {
    return parser.safeParse(undefined).success;
  } catch {
    return false; // a preprocess step that reads its argument
  }
}

function inputProblems(path: string, input: JsonSchema, meta: McpDescribed): string[] {
  const problems = undescribedFields(input).map((field) => `${path}: the field ${field} has no .describe()`);
  const loose = looseLeaves(input);
  if (loose.length > 0 && !meta.looseInput) {
    problems.push(`${path}: ${loose.join(", ") || "the input"} takes anything; say why in looseInput`);
  }
  if (loose.length === 0 && meta.looseInput) problems.push(`${path}: looseInput is set but every part is typed`);
  problems.push(...fileProblems(path, input, meta));
  if (meta.dryRun && ((input.properties ?? {}) as Record<string, JsonSchema>)[meta.dryRun]?.type !== "boolean") problems.push(`${path}: dryRun names ${meta.dryRun}, which is no boolean of the input`);
  if (meta.eventField && !isRequiredText(input, meta.eventField)) problems.push(`${path}: eventField names ${meta.eventField}, which is no required string of the input`);
  return problems;
}

const isRequiredText = (input: JsonSchema, field: string) =>
  ((input.required ?? []) as string[]).includes(field) && ((input.properties ?? {}) as Record<string, JsonSchema>)[field]?.type === "string";

/** A string named as content is a file, and says so; what says so is a string. */
function fileProblems(path: string, input: JsonSchema, { files = {} }: McpDescribed): string[] {
  const fields = (input.properties ?? {}) as Record<string, JsonSchema>;
  const isText = (field: string) => fields[field]?.type === "string";
  return [
    ...Object.keys(fields).filter((field) => /(Base64|Content)$/.test(field) && isText(field) && !Object.hasOwn(files, field)).map((field) => `${path}: ${field} holds a file; say in files what it takes`),
    ...Object.keys(files).filter((field) => !isText(field)).map((field) => `${path}: files names ${field}, which is no string of the input`),
  ];
}

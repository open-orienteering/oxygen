/**
 * What a tRPC procedure says about itself to an MCP client
 * (docs/system/mcp.md §1). Every procedure declares `meta.mcp`: described, or
 * hidden with the reason.
 */

/**
 * - `read`: changes nothing, in the instance or outside. A query, or a mutation that says why it is one.
 * - `write`: an ordinary edit, undone by hand or by a restore point.
 * - `destructive`: removes something other data hangs on, or something shared.
 * - `external`: reaches a system outside the instance (Eventor, LiveResults, Sheets).
 * - `admin`: needs an instance admin.
 */
export type McpRisk = "read" | "write" | "destructive" | "external" | "admin";

/**
 * - `personal`: the answer or the input names people (runners, their cards and
 *   contact details, or Oxygen's users).
 * - `secret`: the input carries a credential. A procedure that answers with one is hidden.
 */
export type McpDataClass = "personal" | "secret";

/** What a file is, told from its bytes. */
export type FileType = "png" | "svg" | "xml" | "ocd" | "omap";

export interface FileField {
  takes: readonly FileType[];
  /** How the field holds it; `mapSource` is the hash of a map file, which lies in the map store. */
  as: "base64" | "text" | "mapSource";
}

export interface McpDescribed {
  /** One line, 20 to 160 characters: what the search shows. */
  summary: string;
  /** What the summary leaves out: units, rules, what to call first. */
  description?: string;
  risk: McpRisk;
  data?: McpDataClass;
  /** Why a part of the input is untyped, and where its shape is written down. */
  looseInput?: string;
  /**
   * The read that shows what the operation is about to change, before the
   * user confirms it: it takes the same input, as far as it has the fields.
   */
  preview?: { op: string; fields?: readonly string[] };
  /**
   * The field of a mutation's input that, when true, makes it only say what it would do. Such a call needs no
   * confirmation, and it is what the user is shown before the real one: there is no other `preview`.
   */
  dryRun?: string;
  /** The field of a mutation's input with the nameId of the event it is about, when it is not the event the call is made in. */
  eventField?: string;
  /** The fields of the input that hold a file, which a call names as `{ "$file": id }`. */
  files?: Readonly<Record<string, FileField>>;
  /** Why something that only reads is a mutation: it may then be of risk `read`. */
  readsOnly?: string;
  /** An input that parses. */
  example?: unknown;
}

export interface McpHidden {
  /** The reason, as a sentence. */
  hidden: string;
}

export type McpMeta = McpDescribed | McpHidden;

/** The meta type of the tRPC instance (`trpc.ts`). */
export interface OxygenMeta {
  mcp?: McpMeta;
  /** Refused while another node holds the event. Set by `raceProcedure`, and by a procedure that checks the lease itself. */
  race?: true;
  /** Runs in one event, the one its caller names. Set by `eventProcedure`. */
  inEvent?: true;
}

export type ProcedureType = "query" | "mutation";

export const SUMMARY_MIN = 20;
export const SUMMARY_MAX = 160;

const QUERY_RISKS: ReadonlySet<McpRisk> = new Set(["read", "external", "admin"]);

export function isHidden(meta: McpMeta): meta is McpHidden {
  return "hidden" in meta;
}

/** What is wrong with one procedure's declaration, on its own; empty when nothing is. */
export function metaProblems(path: string, type: ProcedureType, meta: McpMeta): string[] {
  const problems: string[] = [];
  if (isHidden(meta)) {
    const reason = meta.hidden.trim();
    if (reason.split(/\s+/).length < 3 || !reason.endsWith(".")) {
      problems.push(`${path}: the hidden reason is not a sentence: "${meta.hidden}"`);
    }
    return problems;
  }
  const { risk } = meta;
  const summary = meta.summary.trim();
  if (summary.length < SUMMARY_MIN || summary.length > SUMMARY_MAX) {
    problems.push(`${path}: the summary has ${summary.length} characters, not ${SUMMARY_MIN} to ${SUMMARY_MAX}`);
  }
  if (summary.includes(path)) problems.push(`${path}: the summary repeats the path`);
  if (type === "mutation" && risk === "read" && !meta.readsOnly) problems.push(`${path}: a mutation of risk "read" says in readsOnly why it is one`);
  if (meta.readsOnly && !(type === "mutation" && risk === "read")) problems.push(`${path}: readsOnly is for a mutation of risk "read"`);
  if (meta.dryRun && (type === "query" || risk === "read" || risk === "write")) problems.push(`${path}: dryRun is for a mutation that is confirmed`);
  if (meta.dryRun && meta.preview) problems.push(`${path}: a dry run is the preview; name no other`);
  if (meta.eventField && type === "query") problems.push(`${path}: eventField is for a mutation; a read is made in no event or in the call's`);
  if (type === "query" && !QUERY_RISKS.has(risk)) problems.push(`${path}: a query is never risk "${risk}"`);
  return problems;
}

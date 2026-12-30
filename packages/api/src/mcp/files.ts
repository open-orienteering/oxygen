/**
 * Files in a call (docs/system/mcp.md §6.7), without a database: what a slot
 * takes, what the bytes are, and `{ "$file": id }` in an input.
 */
import { createHash, randomBytes } from "node:crypto";
import { MAX_GRAPHIC_UPLOAD_BYTES } from "../course-maps/graphics.js";
import { MAX_UPLOAD_BYTES, sniffMapKind } from "../map-store/uploads.js";
import { maxUploadBytes } from "./config.js";
import type { FileField, FileType, McpDescribed } from "./meta.js";
import { isObject } from "./refs.js";

/** Where a slot takes its file, with the token behind it. */
export const UPLOAD_PATH = "/api/mcp/files/up";

export const PURPOSES = {
  graphic: { takes: ["svg", "png"], maxBytes: MAX_GRAPHIC_UPLOAD_BYTES },
  courses: { takes: ["xml", "ocd"], maxBytes: 30 * 1024 * 1024 },
  map: { takes: ["ocd", "omap"], maxBytes: MAX_UPLOAD_BYTES },
} as const satisfies Record<string, { takes: readonly FileType[]; maxBytes: number }>;

export type FilePurpose = keyof typeof PURPOSES;

/** What a place takes on this instance: a map file may be held to less (`MCP_MAX_UPLOAD_MB`). */
export const maxBytesOf = (purpose: FilePurpose) => Math.min(PURPOSES[purpose].maxBytes, maxUploadBytes());

export const MAX_FILE_BYTES = Math.max(...Object.values(PURPOSES).map(({ maxBytes }) => maxBytes));

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** "AD0C", the first two bytes of every OCAD file. */
const OCD_MAGIC = Buffer.from([0xad, 0x0c]);
/** The root element stands behind a declaration, comments and a DOCTYPE. */
const HEAD_BYTES = 64 * 1024;

/** What a file is, by its first bytes. Whether it is a good one is for the operation that takes it. */
export function sniffFile(bytes: Uint8Array): FileType | null {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (file.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) return "png";
  if (file.subarray(0, OCD_MAGIC.length).equals(OCD_MAGIC)) return "ocd";
  if (sniffMapKind(file) === "omap") return "omap";
  const root = rootElement(textOf(file.subarray(0, HEAD_BYTES)));
  if (root === "svg") return "svg";
  return root === "CourseData" || root === "course-scribe-event" ? "xml" : null;
}

/** The local name of the first element, past declarations, comments and a DOCTYPE. */
function rootElement(head: string): string | null {
  let at = head.startsWith("\uFEFF") ? 1 : 0;
  for (;;) {
    while (/\s/.test(head.charAt(at))) at++;
    const end = head.startsWith("<!--", at) ? "-->" : head.startsWith("<?", at) ? "?>" : head.startsWith("<!", at) ? doctypeEnd(head, at) : null;
    if (end === null) break;
    const close = head.indexOf(end, at + 2);
    if (close < 0) return null;
    at = close + end.length;
  }
  return /^<(?:[\w.-]+:)?([\w.-]+)[\s/>]/.exec(head.slice(at, at + 200))?.[1] ?? null;
}

/** A DOCTYPE with declarations of its own ends behind their bracket. */
function doctypeEnd(head: string, at: number): string {
  const bracket = head.indexOf("[", at);
  return bracket >= 0 && bracket < head.indexOf(">", at) ? "]>" : ">";
}

/** XML as text: UTF-8, or the encoding its byte order mark or declaration names. */
export function textOf(bytes: Uint8Array): string {
  const [a, b] = bytes;
  if (a === 0xff && b === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const declared = /^\s*<\?xml[^>]*\sencoding\s*=\s*["']([\w.:-]+)["']/.exec(Buffer.from(bytes.subarray(0, 200)).toString("latin1"))?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes); // an encoding nobody knows
  }
}

/** The secret part of a slot's address. */
export const mintToken = () => randomBytes(32).toString("base64url");
export const isToken = (text: string) => /^[A-Za-z0-9_-]{43}$/.test(text);
export const hashOfToken = (token: string) => createHash("sha256").update(token).digest("hex");

const fileOf = (value: unknown): string | null =>
  isObject(value) && typeof value.$file === "string" && Object.keys(value).length === 1 ? value.$file : null;

export const isFile = (value: unknown) => fileOf(value) !== null;

export interface FileUse {
  /** The input's field. */
  field: string;
  id: string;
  /** What the operation says of that field; null where it takes no file. */
  takes: FileField | null;
}

/** Every `{ "$file": id }` in an input. Only a field of the input itself takes one. */
export function filesIn(input: unknown, fields: McpDescribed["files"] = {}): FileUse[] {
  const uses: FileUse[] = [];
  const walk = (value: unknown, path: string) => {
    const id = fileOf(value);
    if (id !== null) uses.push({ field: path, id, takes: Object.hasOwn(fields, path) ? fields[path] : null });
    else if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${path}[${i}]`));
    else if (isObject(value)) for (const [key, inner] of Object.entries(value)) walk(inner, path ? `${path}.${key}` : key);
  };
  walk(input, "");
  return uses;
}

/** Has the form of the content, for a check that reads no file. */
const standIn = ({ takes }: FileUse) => (takes?.as === "mapSource" ? "0".repeat(64) : "-");

/** The input with its files put in, or with a stand-in for each while only its form is checked. */
export function withFiles(input: unknown, uses: readonly FileUse[], contentOf: (use: FileUse) => string = standIn): unknown {
  if (uses.length === 0) return input;
  return { ...(input as Record<string, unknown>), ...Object.fromEntries(uses.map((use) => [use.field, contentOf(use)])) };
}

export const encoded = (bytes: Uint8Array, as: "base64" | "text") => (as === "text" ? textOf(bytes) : Buffer.from(bytes).toString("base64"));

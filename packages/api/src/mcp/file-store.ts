/**
 * Upload slots and the files in them (docs/system/mcp.md §6.7). A slot is
 * opened by `oxygen_file`, takes one `PUT`, and its file goes when an edit has
 * used it or its hour is over. Rows and not files on disk: on the cloud
 * instance two services share the database and nothing else.
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../db.js";
import { storeMapSource } from "../map-store/source-possession.js";
import type { Context } from "../trpc.js";
import type { ToolError } from "./errors.js";
import { encoded, filesIn, hashOfToken, isFile, mintToken, PURPOSES, sniffFile, withFiles, type FilePurpose, type FileUse } from "./files.js";
import type { FileType } from "./meta.js";
import { isObject } from "./refs.js";
import { connectionById } from "./oauth/grants.js";
import type { Operation } from "./registry.js";

export const SLOT_MS = 10 * 60_000;
export const FILE_MS = 60 * 60_000;
/** Slots and files of one event at a time. */
export const MAX_LIVE = 100;
/** A map file of 128 MB goes in by one statement. */
const STORE_TX = { timeout: 60_000, maxWait: 10_000 } as const;

/** A refusal in place of an answer. */
export class FileError extends Error {
  constructor(readonly error: ToolError) {
    super(error.message);
    this.name = "FileError";
  }
}

const refused = (code: string, message: string) => new FileError({ code, message });

interface Owner {
  eventId: bigint;
  userId: string | null;
  grantId: string | null;
}

export interface OpenSlot {
  id: string;
  name: string;
  token: string;
  expiresAt: Date;
}

export async function openSlots(db: PrismaClient, owner: Owner, purpose: FilePurpose, names: readonly string[], now = new Date()): Promise<OpenSlot[]> {
  await sweepFiles(db, now);
  const live = await db.mcpUpload.count({ where: { eventId: owner.eventId, usedAt: null } });
  if (live + names.length > MAX_LIVE) {
    throw refused("FILE_LIMIT", `An event has at most ${MAX_LIVE} files on their way, and ${live} are. Use those first; an empty slot goes after ten minutes, a file after an hour.`);
  }
  if (owner.grantId) await withinBudget(db, owner.grantId, names.length, now);
  const expiresAt = new Date(now.getTime() + SLOT_MS);
  const slots = names.map((name) => ({ name, token: mintToken() }));
  const rows = await db.mcpUpload.createManyAndReturn({
    data: slots.map(({ name, token }) => ({ ...owner, purpose, name, tokenHash: hashOfToken(token), expiresAt })),
    select: { id: true, tokenHash: true },
  });
  const ids = new Map(rows.map((row) => [row.tokenHash, row.id]));
  return slots.map(({ name, token }) => ({ id: ids.get(hashOfToken(token))!, name, token, expiresAt }));
}

/** What one connection sends in an hour. A row stays an hour from its file, so this counts what is there. */
const BUDGET = { files: 60, bytes: 300 * 1024 * 1024 } as const;

async function withinBudget(db: PrismaClient, grantId: string, more: number, now: Date): Promise<void> {
  const { _count, _sum } = await db.mcpUpload.aggregate({
    where: { grantId, createdAt: { gt: new Date(now.getTime() - FILE_MS) } },
    _count: true,
    _sum: { sizeBytes: true },
  });
  if (_count + more > BUDGET.files || (_sum.sizeBytes ?? 0) >= BUDGET.bytes) {
    throw refused("FILE_LIMIT", `A connection sends at most ${BUDGET.files} files and ${BUDGET.bytes / 1024 / 1024} MB an hour. Go on later, or let the user upload them in the app.`);
  }
}

/** What a `PUT` finds behind its address, or null. */
export async function slotOf(db: PrismaClient, token: string, now = new Date()) {
  const slot = await db.mcpUpload.findUnique({
    where: { tokenHash: hashOfToken(token) },
    select: { id: true, purpose: true, name: true, eventId: true, userId: true, grantId: true, expiresAt: true, uploadedAt: true, event: { select: { nameId: true } } },
  });
  if (!slot || slot.expiresAt <= now) return null;
  if (slot.grantId) {
    const connection = await connectionById(db, slot.grantId, now);
    if (!connection?.scopes.has("write") || (connection.events && !connection.events.has(slot.eventId))) return null;
  }
  return { ...slot, purpose: slot.purpose as FilePurpose };
}

export type Slot = NonNullable<Awaited<ReturnType<typeof slotOf>>>;

export type StoredFile = { file: string; type: FileType; bytes: number; sha256: string };

/**
 * Puts the bytes in a slot, or a map file where the web app's upload puts one (docs/map-storage.md §5), as an
 * upload of whoever opened the slot; the reason when they are not what it takes, "taken"
 * when another `PUT` came first.
 */
export async function fillSlot(db: PrismaClient, slot: Pick<Slot, "grantId" | "id" | "purpose" | "name" | "eventId" | "userId">, bytes: Uint8Array, now = new Date()): Promise<StoredFile | "wrong" | "taken"> {
  if (slot.grantId) await withinBudget(db, slot.grantId, 0, now);
  const type = sniffFile(bytes);
  if (!type || !(PURPOSES[slot.purpose].takes as readonly FileType[]).includes(type)) return "wrong";
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const kind = slot.purpose === "map" ? (type === "ocd" ? "ocad" : "omap") : null;
  const filled = await db.$transaction(async (tx) => {
    const { count } = await tx.mcpUpload.updateMany({
      where: { id: slot.id, uploadedAt: null, expiresAt: { gt: now } },
      data: { uploadedAt: now, expiresAt: new Date(now.getTime() + FILE_MS), type, sizeBytes: bytes.byteLength, sha256, bytes: kind ? null : Uint8Array.from(bytes) },
    });
    if (count === 1 && kind) {
      const { byteLength } = bytes;
      await storeMapSource(tx, { fileHash: sha256, kind, bytes, fileName: slot.name, uploadedBy: slot.userId });
      await tx.mapUpload.create({
        data: { eventId: slot.eventId, fileName: slot.name, kind, declaredBytes: byteLength, chunkBytes: byteLength, uploadedBy: slot.userId, finalisedHash: sha256 },
      });
    }
    return count === 1;
  }, STORE_TX);
  return filled ? { file: slot.id, type, bytes: bytes.byteLength, sha256 } : "taken";
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Why an input's files cannot be used, or null; reads no bytes. */
export async function fileProblem(db: PrismaClient, ctx: Context, op: Operation, input: unknown, now = new Date()): Promise<ToolError | null> {
  // A hash alone is no file: it would take a map around the place, the hour and the event it belongs to.
  const named = Object.entries(op.meta.files ?? {}).find(([field, { as }]) => as === "mapSource" && isObject(input) && input[field] !== undefined && !isFile(input[field]));
  if (named) return { code: "BAD_FILE", message: `${named[0]} of ${op.path} takes a map file that was sent in, as { "$file": id }. oxygen_file opens a place for one.` };
  for (const use of filesIn(input, op.meta.files)) {
    try {
      await usable(db, ctx, op, use, now);
    } catch (err) {
      if (err instanceof FileError) return err.error;
      throw err;
    }
  }
  return null;
}

async function usable(db: PrismaClient, ctx: Context, op: Operation, { field, id, takes }: FileUse, now: Date): Promise<string> {
  const says = id.slice(0, 40);
  if (!takes) throw refused("BAD_FILE", `${op.path} takes no file in ${field.slice(0, 100)}. oxygen_describe says which fields do.`);
  const row = UUID.test(id)
    ? await db.mcpUpload.findUnique({ where: { id }, select: { eventId: true, userId: true, grantId: true, type: true, uploadedAt: true, usedAt: true, expiresAt: true } })
    : null;
  // Another event's, person's or connection's is no file of theirs.
  if (!row || !ctx.event || row.eventId !== ctx.event.id || row.userId !== (ctx.user?.id ?? null) || row.grantId !== (ctx.mcp?.grantId ?? null) || (row.expiresAt <= now && !row.usedAt)) {
    throw refused("BAD_FILE", `There is no file ${says} in this event, or its time is over. oxygen_file opens a place for one.`);
  }
  if (row.usedAt) throw refused("FILE_USED", `The file ${says} has been used by an edit. Upload it again for another.`);
  if (!row.uploadedAt) throw refused("FILE_NOT_UPLOADED", `Nothing has been sent to ${says} yet. PUT the file to its address first.`);
  if (!takes.takes.includes(row.type as FileType)) {
    throw refused("BAD_FILE", `${field} of ${op.path} takes ${takes.takes.join(" or ")}, and the file ${says} is ${row.type}.`);
  }
  return id;
}

/** The input with the bytes in place of its files. */
export async function loadFiles(db: PrismaClient, ctx: Context, op: Operation, input: unknown, now = new Date()): Promise<unknown> {
  const uses = filesIn(input, op.meta.files);
  const contents = new Map<FileUse, string>();
  for (const use of uses) {
    const id = await usable(db, ctx, op, use, now);
    const { as } = use.takes!;
    const row = await db.mcpUpload.findUnique({ where: { id }, select: { bytes: as !== "mapSource", sha256: true } });
    const content = as === "mapSource" ? row?.sha256 : row?.bytes && encoded(row.bytes, as);
    if (!content) throw refused("FILE_USED", `The file ${id} has been used by an edit. Upload it again for another.`);
    contents.set(use, content);
  }
  return withFiles(input, uses, (use) => contents.get(use)!);
}

/**
 * Runs an edit with its files taken, so that a call sent twice cannot use one
 * twice. After it the bytes go, and the row says so until its hour is over; an
 * edit that fails gives the files back.
 */
export async function usingFiles<T>(db: PrismaClient, op: Operation, input: unknown, run: () => Promise<T>): Promise<T> {
  const ids = [...new Set(filesIn(input, op.meta.files).map(({ id }) => id))];
  if (ids.length === 0) return run();
  const where = { id: { in: ids } };
  await db.$transaction(async (tx) => {
    const { count } = await tx.mcpUpload.updateMany({ where: { ...where, usedAt: null }, data: { usedAt: new Date() } });
    if (count < ids.length) throw refused("FILE_USED", "Another call is using a file of this one, or has used it. Upload it again for another edit.");
  });
  // The edit is over, so a failure here only reaches the server's log.
  const settle = (data: { usedAt: null } | { bytes: null }) => db.mcpUpload.updateMany({ where, data }).catch((err: unknown) => console.error("[MCP FILE]", err));
  try {
    const result = await run();
    await settle({ bytes: null });
    return result;
  } catch (err) {
    await settle({ usedAt: null });
    throw err;
  }
}

export async function sweepFiles(db: Pick<PrismaClient, "mcpUpload">, now = new Date()): Promise<number> {
  return (await db.mcpUpload.deleteMany({ where: { expiresAt: { lte: now } } })).count;
}

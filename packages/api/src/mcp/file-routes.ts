/**
 * `PUT /api/mcp/files/up/<token>`: where a client's shell sends a file
 * (docs/system/mcp.md §6.7). The address is the credential: it works once, for
 * ten minutes. There is no way to read a file back.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Readable } from "node:stream";
import { errorCodes, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { prisma } from "../db.js";
import { FileError, fillSlot, slotOf, type Slot, type StoredFile } from "./file-store.js";
import { isToken, MAX_FILE_BYTES, maxBytesOf, PURPOSES, UPLOAD_PATH } from "./files.js";
import { logCall } from "./log.js";
import { fromUserAgent } from "./server.js";
import type { Door } from "./signed-in.js";
import { originRefusal } from "./transport.js";

type Put = { Params: { token: string } };

/** The body as bytes; it stops at what the place takes, not at what the largest place would. */
async function bodyOf(payload: Readable, declared: number, maxBytes: number): Promise<Buffer> {
  if (declared > maxBytes) throw new errorCodes.FST_ERR_CTP_BODY_TOO_LARGE();
  const chunks: Buffer[] = [];
  let size = 0;
  // Left open on the way out: destroying it would cut the line before the client has its answer.
  for await (const chunk of payload.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new errorCodes.FST_ERR_CTP_BODY_TOO_LARGE();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const NO_PLACE = { error: "There is no place for a file here, or its ten minutes are over. Ask oxygen_file for a new one." };
const TAKEN = { error: "A file was sent here already. Ask oxygen_file for a new address." };
const tooLarge = ({ purpose }: Slot) => ({
  error: `A file here is at most ${maxBytesOf(purpose) / 1024 / 1024} MB.${maxBytesOf(purpose) < PURPOSES[purpose].maxBytes ? " The user can upload a larger one in the app." : ""}`,
});

/** Answers a `PUT` to a place that exists; each has a row in the call log. */
async function answer(req: FastifyRequest<Put>, reply: FastifyReply, slot: Slot, status: number, body: { error: string } | StoredFile, errorCode?: string) {
  await logCall(
    {
      tool: "file.put",
      client: fromUserAgent(req.headers["user-agent"]),
      userId: slot.userId,
      grantId: slot.grantId,
      batchId: randomUUID(),
      event: slot.event.nameId,
      args: "error" in body ? { file: slot.id, ...(Buffer.isBuffer(req.body) ? { bytes: req.body.byteLength } : {}) } : body,
    },
    { outcome: errorCode ? "refused" : "ok", errorCode },
  );
  return reply.code(status).send(body);
}

export function registerFileRoutes(server: FastifyInstance, allowedOrigins: string[], door: Door | null = null): void {
  // A scope of its own: here every body is bytes, whatever the client calls it (`curl -T` calls it nothing).
  void server.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    const limits = new WeakMap<object, number>();
    scope.addContentTypeParser("*", (req: FastifyRequest, payload: IncomingMessage) => bodyOf(payload, Number(req.headers["content-length"] ?? 0), limits.get(req.raw) ?? 0));
    scope.put<Put>(`${UPLOAD_PATH}/:token`, {
      bodyLimit: MAX_FILE_BYTES,
      // Before the body is read.
      onRequest: async (req, reply) => {
        const refusal = originRefusal(req.headers.origin, allowedOrigins);
        if (refusal) return reply.code(refusal.status).send(refusal.body);
        const { token } = req.params;
        const slot = isToken(token) ? await slotOf(prisma(), token) : null;
        if (!slot) {
          // No filter on the address here: a client's shell is not where the client's service is.
          return door?.tooMany(req, reply) ? reply : reply.code(404).send(NO_PLACE);
        }
        if (slot.uploadedAt) return answer(req, reply, slot, 409, TAKEN, "FILE_USED");
        limits.set(req.raw, maxBytesOf(slot.purpose));
      },
      // The body limit ends a request before the handler has it.
      errorHandler: async (err, req, reply) => {
        const slot = err.code === "FST_ERR_CTP_BODY_TOO_LARGE" ? await slotOf(prisma(), req.params.token) : null;
        if (!slot) throw err;
        return answer(req, reply, slot, 413, tooLarge(slot), "TOO_LARGE");
      },
      handler: async (req, reply) => {
        const slot = await slotOf(prisma(), req.params.token);
        if (!slot) return reply.code(404).send(NO_PLACE);
        const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const { takes } = PURPOSES[slot.purpose];
        const stored = await fillSlot(prisma(), slot, bytes).catch((err: unknown) => {
          if (err instanceof FileError) return err;
          throw err;
        });
        if (stored instanceof FileError) return answer(req, reply, slot, 429, { error: stored.error.message }, stored.error.code);
        if (stored === "wrong") return answer(req, reply, slot, 415, { error: `The file is not what goes here: ${takes.join(" or ")}. The address still works.` }, "BAD_FILE");
        if (stored === "taken") return answer(req, reply, slot, 409, TAKEN, "FILE_USED");
        return answer(req, reply, slot, 201, stored);
      },
    });
  });
}

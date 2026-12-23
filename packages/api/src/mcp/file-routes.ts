/**
 * `PUT /api/mcp/files/up/<token>`: where a client's shell sends a file
 * (docs/system/mcp.md §6.7). The address is the credential: it works once, for
 * ten minutes. There is no way to read a file back.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db.js";
import { fillSlot, slotOf, type StoredFile } from "./file-store.js";
import { isToken, MAX_FILE_BYTES, PURPOSES, UPLOAD_PATH } from "./files.js";
import { logCall } from "./log.js";
import { fromUserAgent } from "./server.js";
import { originRefusal } from "./transport.js";

type Put = { Params: { token: string } };
type Slot = NonNullable<Awaited<ReturnType<typeof slotOf>>>;

const NO_PLACE = { error: "There is no place for a file here, or its ten minutes are over. Ask oxygen_file for a new one." };
const TAKEN = { error: "A file was sent here already. Ask oxygen_file for a new address." };
const tooLarge = ({ purpose }: Slot) => ({ error: `A file here is at most ${PURPOSES[purpose].maxBytes / 1024 / 1024} MB.` });

/** Answers a `PUT` to a place that exists; each has a row in the call log. */
async function answer(req: FastifyRequest<Put>, reply: FastifyReply, slot: Slot, status: number, body: { error: string } | StoredFile, errorCode?: string) {
  await logCall(
    {
      tool: "file.put",
      client: fromUserAgent(req.headers["user-agent"]),
      userId: slot.userId,
      batchId: randomUUID(),
      event: slot.event.nameId,
      args: "error" in body ? { file: slot.id, ...(Buffer.isBuffer(req.body) ? { bytes: req.body.byteLength } : {}) } : body,
    },
    { outcome: errorCode ? "refused" : "ok", errorCode },
  );
  return reply.code(status).send(body);
}

export function registerFileRoutes(server: FastifyInstance, allowedOrigins: string[]): void {
  // A scope of its own: here every body is bytes, whatever the client calls it (`curl -T` calls it nothing).
  void server.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    scope.put<Put>(`${UPLOAD_PATH}/:token`, {
      bodyLimit: MAX_FILE_BYTES,
      // Before the body is read.
      onRequest: async (req, reply) => {
        const refusal = originRefusal(req.headers.origin, allowedOrigins);
        if (refusal) return reply.code(refusal.status).send(refusal.body);
        const { token } = req.params;
        const slot = isToken(token) ? await slotOf(prisma(), token) : null;
        if (!slot) return reply.code(404).send(NO_PLACE);
        if (slot.uploadedAt) return answer(req, reply, slot, 409, TAKEN, "FILE_USED");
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
        const { takes, maxBytes } = PURPOSES[slot.purpose];
        if (bytes.byteLength > maxBytes) return answer(req, reply, slot, 413, tooLarge(slot), "TOO_LARGE");
        const stored = await fillSlot(prisma(), slot, bytes);
        if (stored === "wrong") return answer(req, reply, slot, 415, { error: `The file is not what goes here: ${takes.join(" or ")}. The address still works.` }, "BAD_FILE");
        if (stored === "taken") return answer(req, reply, slot, 409, TAKEN, "FILE_USED");
        return answer(req, reply, slot, 201, stored);
      },
    });
  });
}

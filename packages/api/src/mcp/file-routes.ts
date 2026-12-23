/**
 * `PUT /api/mcp/files/up/<token>`: where a client's shell sends a file
 * (docs/system/mcp.md §6.7). The address is the credential: it works once, for
 * ten minutes. There is no way to read a file back.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { prisma } from "../db.js";
import { fillSlot, slotOf } from "./file-store.js";
import { isToken, MAX_FILE_BYTES, PURPOSES, UPLOAD_PATH } from "./files.js";
import { logCall } from "./log.js";
import { fromUserAgent } from "./server.js";
import { originRefusal } from "./transport.js";

export function registerFileRoutes(server: FastifyInstance, allowedOrigins: string[]): void {
  // A scope of its own: here every body is bytes, whatever the client calls it (`curl -T` calls it nothing).
  void server.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    scope.put<{ Params: { token: string } }>(`${UPLOAD_PATH}/:token`, {
      bodyLimit: MAX_FILE_BYTES,
      // Before the body is read.
      onRequest: async (req, reply) => {
        const refusal = originRefusal(req.headers.origin, allowedOrigins);
        if (refusal) return reply.code(refusal.status).send(refusal.body);
        const { token } = req.params;
        const slot = isToken(token) ? await slotOf(prisma(), token) : null;
        if (!slot) return reply.code(404).send({ error: "There is no place for a file here, or its ten minutes are over. Ask oxygen_file for a new one." });
        if (slot.uploadedAt) return reply.code(409).send({ error: "A file was sent here already. Ask oxygen_file for a new address." });
      },
      handler: async (req, reply) => {
        const db = prisma();
        const slot = await slotOf(db, req.params.token);
        if (!slot) return reply.code(404).send({ error: "The ten minutes of this address are over. Ask oxygen_file for a new one." });
        const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const { takes, maxBytes } = PURPOSES[slot.purpose];
        const done = async (status: number, answer: { error: string } | object, errorCode?: string) => {
          const file = "error" in answer ? { file: slot.id, bytes: bytes.byteLength } : answer;
          await logCall(
            { tool: "file.put", client: fromUserAgent(req.headers["user-agent"]), userId: slot.userId, batchId: randomUUID(), event: slot.event.nameId, args: file },
            { outcome: errorCode ? "refused" : "ok", errorCode },
          );
          return reply.code(status).send(answer);
        };
        if (bytes.byteLength > maxBytes) return done(413, { error: `A file here is at most ${maxBytes / 1024 / 1024} MB.` }, "TOO_LARGE");
        const stored = await fillSlot(db, slot, bytes);
        if (stored === "wrong") return done(415, { error: `The file is not what goes here: ${takes.join(" or ")}. The address still works.` }, "BAD_FILE");
        if (stored === "taken") return done(409, { error: "A file was sent here already. Ask oxygen_file for a new address." }, "FILE_USED");
        return done(201, stored);
      },
    });
  });
}

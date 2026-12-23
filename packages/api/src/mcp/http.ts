/** `/api/mcp` (docs/system/mcp.md §2). */
import type { FastifyInstance } from "fastify";
import { appRegistry } from "./app.js";
import { allowedOriginHostnames, mcpState, OFF_REASONS } from "./config.js";
import { localPrincipal } from "./context.js";
import { UPLOAD_PATH } from "./files.js";
import { registerFileRoutes } from "./file-routes.js";
import { mcpServerFactory } from "./server.js";
import { createOxygenMcpHandler, originRefusal, serveMcp } from "./transport.js";

const PATH = "/api/mcp";
const METHODS = ["GET", "POST", "DELETE"];
/** Files go beside a call (`file-routes.ts`), so a call is small. */
const BODY_LIMIT = 1024 * 1024;

export function registerMcp(server: FastifyInstance): void {
  const state = mcpState();
  if (!state.on) {
    // Not a 401, which would send a client off to sign in.
    const body = { error: "MCP is off", reason: OFF_REASONS[state.reason] };
    server.route({ method: METHODS, url: PATH, handler: (_req, reply) => reply.code(404).send(body) });
    server.route({ method: "PUT", url: `${UPLOAD_PATH}/:token`, onRequest: async (_req, reply) => reply.code(404).send(body), handler: () => body });
    server.log.info(`[MCP] off: ${OFF_REASONS[state.reason]}`);
    return;
  }

  const hostnames = allowedOriginHostnames();
  const log = {
    debug: (message: string) => server.log.debug(message),
    info: (message: string) => server.log.info(message),
    warn: (message: string) => server.log.warn(message),
    error: (message: string) => server.log.error(message),
  };
  const handler = createOxygenMcpHandler(
    mcpServerFactory({
      registry: appRegistry(),
      // The only kind of caller while MCP runs without a sign-in; the bearer check comes here (row Q6b).
      principal: localPrincipal(),
      version: process.env.OXYGEN_VERSION || "dev",
    }),
    log,
  );
  server.addHook("onClose", () => handler.close());
  server.route({
    method: METHODS,
    url: PATH,
    bodyLimit: BODY_LIMIT,
    onRequest: async (req, reply) => {
      const refusal = originRefusal(req.headers.origin, hostnames);
      if (refusal) return reply.code(refusal.status).send(refusal.body);
    },
    handler: (req, reply) => serveMcp(handler, req, reply),
  });
  registerFileRoutes(server, hostnames);
  server.log.info(`[MCP] on at ${PATH}, without a sign-in`);
}

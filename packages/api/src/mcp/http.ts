/** `/api/mcp` (docs/system/mcp.md §2). */
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { appRegistry } from "./app.js";
import { allowedOriginHostnames, mcpState } from "./config.js";
import { localPrincipal } from "./context.js";
import { UPLOAD_PATH } from "./files.js";
import { registerFileRoutes } from "./file-routes.js";
import { registerOAuth } from "./oauth/routes.js";
import { mcpServerFactory } from "./server.js";
import { createDoor } from "./signed-in.js";
import { createOxygenMcpHandler, originRefusal, serveMcp } from "./transport.js";

const PATH = "/api/mcp";
const METHODS = ["GET", "POST", "DELETE"];
/** Files go beside a call (`file-routes.ts`), so a call is small. */
const BODY_LIMIT = 1024 * 1024;

export function registerMcp(server: FastifyInstance): void {
  const state = mcpState();
  if (!state.on) {
    // Not a 401, which would send a client off to sign in.
    const body = { error: "MCP is off", reason: state.reason };
    server.route({ method: METHODS, url: PATH, handler: (_req, reply) => reply.code(404).send(body) });
    server.route({ method: "PUT", url: `${UPLOAD_PATH}/:token`, onRequest: async (_req, reply) => reply.code(404).send(body), handler: () => body });
    server.log.info(`[MCP] off: ${state.reason}`);
    return;
  }

  const { signIn } = state;
  const door = signIn && createDoor(signIn);
  const callers = new WeakMap<object, AuthInfo>();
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
      // Of a caller nobody asked to sign in. Behind a login proxy there is none.
      principal: signIn ? null : localPrincipal(),
      addresses: signIn && { files: signIn.issuer, app: signIn.app },
      version: process.env.OXYGEN_VERSION || "dev",
    }),
    log,
  );
  server.addHook("onClose", () => handler.close());
  server.route({
    method: METHODS,
    url: PATH,
    bodyLimit: BODY_LIMIT,
    // Before the body is read.
    onRequest: async (req: FastifyRequest, reply) => {
      const refusal = originRefusal(req.headers.origin, hostnames);
      if (refusal) return reply.code(refusal.status).send(refusal.body);
      if (!door) return;
      const info = await door.letIn(req, reply);
      if (!info) return reply;
      callers.set(req.raw, info);
    },
    handler: (req, reply) => serveMcp(handler, req, reply, callers.get(req.raw)),
  });
  registerFileRoutes(server, hostnames, door);
  if (signIn) registerOAuth(server, signIn, door!);
  server.log.info(`[MCP] on at ${signIn ? signIn.mcp : `${PATH}, without a sign-in`}`);
}

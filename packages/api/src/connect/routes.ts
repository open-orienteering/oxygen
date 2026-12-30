/** `/api/connect`: Oxygen's own pages for connected apps, on the web app's address only (docs/system/mcp.md §9.4). */
import type { CreateFastifyContextOptions } from "@trpc/server/adapters/fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { mcpState } from "../mcp/config.js";
import { createContext } from "../trpc.js";
import { registerApprove } from "./approve.js";
import { registerConsent } from "./consent.js";

export function registerConnectPages(server: FastifyInstance): void {
  const state = mcpState();
  if (!state.on || !state.signIn) return;
  const urls = state.signIn;
  void server.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 64 * 1024 }, (_req, body, done) => done(null, new URLSearchParams(String(body))));
    // Who is signed in is asked the way every request of the web app asks it.
    const contextOf = (req: FastifyRequest, reply: FastifyReply) => createContext({ req, res: reply } as unknown as CreateFastifyContextOptions);
    registerConsent(scope, urls, contextOf);
    registerApprove(scope, urls, contextOf);
  });
}

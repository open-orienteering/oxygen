/** What a client reads to find its way to a sign-in (docs/system/mcp.md §9.1). */
import type { FastifyInstance } from "fastify";
import { getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";
import type { PublicUrls } from "../config.js";
import type { Door } from "../signed-in.js";
import { SCOPES } from "./grants.js";

export function registerOAuth(server: FastifyInstance, urls: PublicUrls, door: Door): void {
  const document = (paths: string[], body: object) => {
    for (const url of paths) {
      server.get(url, async (req, reply) => {
        if (door.turnedAway(req, reply)) return reply;
        return reply.header("Cache-Control", "public, max-age=300").send(body);
      });
    }
  };
  document(["/.well-known/oauth-protected-resource", new URL(getOAuthProtectedResourceMetadataUrl(new URL(urls.mcp))).pathname], {
    resource: urls.mcp,
    resource_name: "Oxygen",
    authorization_servers: [urls.issuer],
    scopes_supported: SCOPES,
    bearer_methods_supported: ["header"],
  });
}

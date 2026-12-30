/**
 * The public half of the sign-in (docs/system/mcp.md §9.1, §9.2): the two
 * documents a client finds its way by, and the token and revocation endpoints.
 * The other half, the page where a person approves, stands behind the login
 * proxy (`connect/`).
 */
import { getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import { errorCodes, type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { prisma } from "../../db.js";
import type { PublicUrls } from "../config.js";
import { logCall } from "../log.js";
import { clientAddress } from "../public-guard.js";
import { type Door, PAUSED } from "../signed-in.js";
import { ACCESS_MS, exchangeCode, revokeToken, rotateRefresh, sweepTokens, type Exchange } from "./exchange.js";
import { SCOPES } from "./grants.js";
import { connectionSettings } from "./settings.js";

const BODY_LIMIT = 16 * 1024;
export const CONSENT_PATH = "/api/connect/consent";

/** A form's fields, or null when one is given twice (RFC 6749 §3.2). */
export function formOf(text: string): Map<string, string> | null {
  const fields = new Map<string, string>();
  for (const [name, value] of new URLSearchParams(text)) {
    if (fields.has(name)) return null;
    // An empty one counts as left out.
    if (value !== "") fields.set(name, value);
  }
  return fields;
}

const invalid = (error: string, error_description: string) => ({ error, error_description });

export type SignInStep = "approved" | "denied" | "connected" | "refreshed" | "reuse" | "changed" | "revoked" | "paused" | "resumed";

/** A row in the call log for a step of the sign-in. No token or code is in it. */
export async function logSignIn(op: SignInStep, who: { grantId?: string; userId: string | null; clientName: string }, remoteAddr?: string, errorCode?: string): Promise<void> {
  await logCall(
    { tool: "auth", client: { name: who.clientName, version: "" }, userId: who.userId, grantId: who.grantId, batchId: randomUUID(), op, remoteAddr },
    { outcome: errorCode ? "refused" : "ok", errorCode },
  );
}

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
  document(["/.well-known/oauth-authorization-server"], {
    issuer: urls.issuer,
    // On the web app's own address: a person approves there, behind the login proxy.
    authorization_endpoint: `${urls.app}${CONSENT_PATH}`,
    token_endpoint: `${urls.issuer}/api/mcp/oauth/token`,
    revocation_endpoint: `${urls.issuer}/api/mcp/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    // Asked for by clients that want a refresh token; everybody gets one.
    scopes_supported: [...SCOPES, "offline_access"],
  });

  void server.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: BODY_LIMIT }, (_req, body, done) => done(null, formOf(String(body))));
    scope.addContentTypeParser("*", (_req, payload, done) => {
      payload.resume();
      done(null, null);
    });
    scope.setErrorHandler<FastifyError>((err, req, reply) => {
      if (err.code === "FST_ERR_CTP_BODY_TOO_LARGE") return reply.code(413).send(invalid("invalid_request", "The request is too large."));
      // Never the body: it holds a secret.
      req.log.error({ err: { code: err.code, message: err.message } }, "[MCP] the token endpoint failed");
      return reply.code(503).header("Retry-After", "5").send(invalid("temporarily_unavailable", "Try again."));
    });
    scope.addHook("onRequest", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (door.turnedAway(req, reply)) return reply;
      if (Number(req.headers["content-length"] ?? 0) > BODY_LIMIT) throw new errorCodes.FST_ERR_CTP_BODY_TOO_LARGE();
    });
    /** Only what fails is counted: many people may call from one address of Claude's. */
    const refuse = (req: FastifyRequest, reply: FastifyReply, body: object) => (door.tooMany(req, reply) ? reply : reply.code(400).send(body));

    scope.post("/api/mcp/oauth/token", async (req, reply) => {
      if ((await connectionSettings()).paused) return reply.code(503).header("Retry-After", "60").send(PAUSED);
      const form = req.body as Map<string, string> | null;
      if (!form) return refuse(req, reply, invalid("invalid_request", "Send application/x-www-form-urlencoded, each field once."));
      const kind = form.get("grant_type");
      const [clientId, resource] = [form.get("client_id"), form.get("resource")];
      const missing = ["client_id", ...(kind === "refresh_token" ? ["refresh_token"] : ["code", "code_verifier", "redirect_uri"])].filter((field) => !form.has(field));
      let result: Exchange;
      if (kind !== "authorization_code" && kind !== "refresh_token") return refuse(req, reply, invalid("unsupported_grant_type", "authorization_code or refresh_token"));
      if (missing.length > 0) return refuse(req, reply, invalid("invalid_request", `Missing: ${missing.join(", ")}`));
      if (kind === "refresh_token") result = await rotateRefresh(prisma(), { token: form.get("refresh_token")!, clientId: clientId!, resource });
      else result = await exchangeCode(prisma(), { code: form.get("code")!, verifier: form.get("code_verifier")!, redirectUri: form.get("redirect_uri")!, clientId: clientId!, resource });

      const from = clientAddress(req);
      if ("error" in result) {
        if (result.ended) {
          const grant = await prisma().mcpGrant.findUnique({ where: { id: result.ended.grantId }, select: { userId: true, clientName: true } });
          if (grant) await logSignIn("reuse", { ...grant, grantId: result.ended.grantId }, from, result.ended.reason.toUpperCase());
        }
        if (result.error === "slow_down") return reply.code(429).header("Retry-After", "60").send(invalid("slow_down", "Too many refreshes. Keep the tokens you get."));
        return refuse(req, reply, invalid(result.error, result.error === "invalid_target" ? "The resource is another address than the one approved." : "The code or token is used up, expired, or its connection has ended. Connect again."));
      }
      const { pair, connection } = result;
      await logSignIn(kind === "refresh_token" ? "refreshed" : "connected", { grantId: connection.grantId, userId: connection.user.id, clientName: connection.clientName }, from);
      // The answer does not wait for it, nor fail with it.
      void sweepTokens(prisma()).catch((err: unknown) => req.log.error({ err }, "[MCP] old tokens were not cleared away"));
      return { access_token: pair.access, token_type: "Bearer", expires_in: ACCESS_MS / 1000, refresh_token: pair.refresh, scope: [...connection.scopes].join(" ") };
    });

    scope.post("/api/mcp/oauth/revoke", async (req, reply) => {
      const form = req.body as Map<string, string> | null;
      const token = form?.get("token");
      if (!token) return refuse(req, reply, invalid("invalid_request", "Missing: token"));
      const ended = await revokeToken(prisma(), token, form!.get("client_id"));
      if (!ended && door.tooMany(req, reply)) return reply;
      if (ended) {
        const grant = await prisma().mcpGrant.findUniqueOrThrow({ where: { id: ended }, select: { userId: true, clientName: true } });
        await logSignIn("revoked", { ...grant, grantId: ended }, clientAddress(req));
      }
      // Of a token that was not found, too (RFC 7009 §2.2).
      return reply.code(200).send({});
    });
  });
}

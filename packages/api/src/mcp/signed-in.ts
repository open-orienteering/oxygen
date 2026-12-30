/**
 * The door of `/api/mcp` behind a login proxy (docs/system/mcp.md §8.3, §9.1):
 * who may knock, whose token it is, and how often. The identity header of the
 * proxy is never looked at: on the MCP-only service nothing would strip a forged one.
 */
import {
  type AuthInfo,
  bearerAuthChallengeResponse,
  getOAuthProtectedResourceMetadataUrl,
  OAuthError,
  OAuthErrorCode,
  verifyBearerToken,
} from "@modelcontextprotocol/server";
import type { FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db.js";
import type { PublicUrls } from "./config.js";
import type { GrantPrincipal } from "./context.js";
import { connectionOfToken, touch } from "./oauth/grants.js";
import { connectionSettings } from "./oauth/settings.js";
import { addressFilter, clientAddress, createRateLimiter } from "./public-guard.js";

const MINUTE = 60_000;
/** What a client asks for that asks for nothing else; the page decides. */
const ASKED_SCOPES = ["read", "write", "render"];

export interface Door {
  /** Sends the refusal and answers true, when the caller's address is not one that may call. */
  turnedAway(req: FastifyRequest, reply: FastifyReply): boolean;
  /** Counts a call that showed no right to be here; sends the refusal and answers true when there were too many. */
  tooMany(req: FastifyRequest, reply: FastifyReply): boolean;
  /** The caller's connection, or null after the refusal was sent. */
  letIn(req: FastifyRequest, reply: FastifyReply): Promise<AuthInfo | null>;
}

export const PAUSED = { error: "temporarily_unavailable", error_description: "Connections to this Oxygen are paused." };

function wait(reply: FastifyReply, status: 429 | 503, seconds: number, body: unknown): void {
  void reply.code(status).header("Retry-After", String(seconds)).send(body);
}

export function createDoor(urls: PublicUrls): Door {
  const allowed = addressFilter();
  const strangers = createRateLimiter({ limit: 30, windowMs: MINUTE });
  const calls = createRateLimiter({ limit: 120, windowMs: MINUTE });
  const resource = new URL(urls.mcp);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resource);

  async function verifyAccessToken(token: string): Promise<AuthInfo> {
    const connection = await connectionOfToken(prisma(), token);
    if (!connection) throw new OAuthError(OAuthErrorCode.InvalidToken, "The token is unknown, or its connection has ended");
    const principal: GrantPrincipal = { kind: "grant", ...connection };
    return {
      token: "",
      clientId: connection.clientId,
      scopes: [...connection.scopes],
      expiresAt: Math.floor(connection.tokenExpiresAt!.getTime() / 1000),
      resource: new URL(connection.resource),
      extra: { principal },
    };
  }

  const door: Door = {
    turnedAway(req, reply) {
      if (allowed(clientAddress(req))) return false;
      void reply.code(403).send({ error: "This address may not call here (MCP_ALLOWED_CIDRS)." });
      return true;
    },
    tooMany(req, reply) {
      const seconds = strangers.take(clientAddress(req));
      if (seconds === null) return false;
      wait(reply, 429, seconds, { error: "Too many calls without a sign-in. Wait a minute." });
      return true;
    },
    async letIn(req, reply) {
      if (door.turnedAway(req, reply)) return null;
      try {
        if ((await connectionSettings()).paused) {
          wait(reply, 503, 60, PAUSED);
          return null;
        }
        const info = await verifyBearerToken(req.headers.authorization, { verifier: { verifyAccessToken }, expectedResource: resource });
        const principal = principalOf(info)!;
        const seconds = calls.take(principal.grantId);
        if (seconds !== null) {
          wait(reply, 429, seconds, { error: "Too many calls. Put several operations into one, and wait." });
          return null;
        }
        touch(prisma(), principal);
        return info;
      } catch (err) {
        if (!(err instanceof OAuthError)) {
          // The database, not the token: a 401 would send the client off to sign in again.
          req.log.error({ err }, "[MCP] the token could not be checked");
          wait(reply, 503, 5, { error: "Oxygen cannot check the sign-in right now. Try again." });
        } else if (!door.tooMany(req, reply)) {
          const challenge = bearerAuthChallengeResponse(err, { requiredScopes: ASKED_SCOPES, resourceMetadataUrl });
          challenge.headers.forEach((value, name) => reply.header(name, value));
          void reply.code(challenge.status).header("Cache-Control", "no-store").send(await challenge.text());
        }
        return null;
      }
    },
  };
  return door;
}

export const principalOf = (info: AuthInfo | undefined) => info?.extra?.principal as GrantPrincipal | undefined;

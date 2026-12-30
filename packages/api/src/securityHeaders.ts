/**
 * Headers every API response carries. No response is to be sniffed into
 * another type (an uploaded file served as `text/html`, CRS-003); a route that
 * sets the header itself keeps its value. A page may not be framed by another
 * site; there is no wider application-wide CSP yet
 * (docs/bugfixes/proxy-auth-followups.md).
 */
import type { FastifyInstance } from "fastify";

export function registerSecurityHeaders(server: FastifyInstance): void {
  server.addHook("onSend", async (_req, reply) => {
    if (!reply.hasHeader("x-content-type-options")) reply.header("X-Content-Type-Options", "nosniff");
    // The web app stays out of other sites' frames: under Settings → Connected apps a click widens a connection.
    if (!reply.hasHeader("content-security-policy") && String(reply.getHeader("content-type") ?? "").startsWith("text/html")) {
      reply.header("Content-Security-Policy", "frame-ancestors 'self'").header("X-Frame-Options", "SAMEORIGIN");
    }
  });
}

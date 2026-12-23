/**
 * The one file that knows the MCP SDK's HTTP side (docs/system/mcp.md §2).
 *
 * The SDK serves web-standard requests; Fastify has parsed the body by then.
 * Its own Fastify package only adds header checks, and its Node package brings
 * a second HTTP framework, so the bridge is these few lines.
 */
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createMcpHandler,
  validateOriginHeader,
  type AuthInfo,
  type McpHttpHandler,
  type McpServerFactory,
  type SdkLogger,
} from "@modelcontextprotocol/server";

/** Both protocol generations: 2026-07-28, and the stateless form of 2025's. */
export function createOxygenMcpHandler(factory: McpServerFactory, logger: SdkLogger): McpHttpHandler {
  return createMcpHandler(factory, { logger, onerror: (err) => logger.warn?.(err.message) });
}

/** The answer to a request a web page made, or null when it may go on. An MCP client sends no Origin. */
export function originRefusal(origin: string | undefined, allowedHostnames: string[]): { status: 403; body: unknown } | null {
  const checked = validateOriginHeader(origin, allowedHostnames);
  if (checked.ok) return null;
  return { status: 403, body: { jsonrpc: "2.0", error: { code: -32000, message: checked.message }, id: null } };
}

export async function serveMcp(
  handler: McpHttpHandler,
  req: FastifyRequest,
  reply: FastifyReply,
  authInfo?: AuthInfo,
): Promise<FastifyReply> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const abort = new AbortController();
  reply.raw.once("close", () => {
    if (!reply.raw.writableFinished) abort.abort();
  });
  const post = req.method === "POST";
  const request = new Request(new URL(req.url, "http://mcp.internal"), {
    method: req.method,
    headers,
    body: post ? JSON.stringify(req.body ?? null) : undefined,
    signal: abort.signal,
  });
  const response = await handler.fetch(request, { authInfo, ...(post ? { parsedBody: req.body } : {}) });

  reply.code(response.status);
  response.headers.forEach((value, name) => reply.header(name, value));
  return reply.send(response.body ? Readable.fromWeb(response.body as NodeReadableStream) : null);
}

/** The SDK's own client against a Fastify instance, without a socket. */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { FastifyInstance } from "fastify";

export type Era = "2026-07-28" | "2025";

/** Request headers added to every call. */
type ExtraHeaders = Record<string, string>;

function injectFetch(server: FastifyInstance, extra: ExtraHeaders) {
  return async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers: Record<string, string> = { host: url.host, ...extra };
    new Headers(init.headers).forEach((value, name) => (headers[name] = value));
    const res = await server.inject({
      method: (init.method ?? "GET") as "GET" | "POST" | "DELETE",
      url: url.pathname + url.search,
      headers,
      ...(init.body ? { payload: init.body as string } : {}),
    });
    const bodyless = res.statusCode === 202 || res.statusCode === 204;
    return new Response(bodyless ? null : new Uint8Array(res.rawPayload), {
      status: res.statusCode,
      headers: res.headers as Record<string, string>,
    });
  };
}

export async function connectMcp(server: FastifyInstance, era: Era = "2026-07-28", headers: ExtraHeaders = {}): Promise<Client> {
  const client = new Client(
    { name: "oxygen-test", version: "0" },
    era === "2025" ? {} : { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), { fetch: injectFetch(server, headers) }));
  return client;
}

/** The tools that tell the user in `what` what a call is for. */
const TELLS = new Set(["oxygen_write", "oxygen_preview", "oxygen_danger"]);
export const WHAT = "Tries this operation in the test event";

/** A tool's answer: its JSON, and whether the tool says it failed. */
export async function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: TELLS.has(name) ? { what: WHAT, ...args } : args });
  const [first] = result.content as { type: string; text: string }[];
  return { isError: result.isError === true, value: JSON.parse(first.text) };
}

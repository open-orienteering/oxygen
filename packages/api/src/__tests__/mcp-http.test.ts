/** `/api/mcp` over HTTP, without a database: when it answers, to whom, and in both protocol generations. */
import { Server } from "@modelcontextprotocol/server";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { callTool, connectMcp, type Era } from "./helpers/mcp-client.js";
import { createOxygenMcpHandler, serveMcp } from "../mcp/transport.js";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";

const servers: FastifyInstance[] = [];
let registerMcp: (server: FastifyInstance) => void;

// The whole router loads with it, which takes longer than a test may.
beforeAll(async () => {
  ({ registerMcp } = await import("../mcp/http.js"));
}, 30_000);

async function start(env: Record<string, string> = {}): Promise<FastifyInstance> {
  for (const name of ["AUTH_MODE", "NODE_ROLE", "MCP_ENABLED", "MCP_ALLOWED_ORIGINS"]) vi.stubEnv(name, env[name] ?? "");
  const server = Fastify({ bodyLimit: 50 * 1024 * 1024 });
  registerMcp(server);
  await server.ready();
  servers.push(server);
  return server;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const post = (server: FastifyInstance, payload: string | object, headers: Record<string, string> = {}) =>
  server.inject({
    method: "POST",
    url: "/api/mcp",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    payload,
  });
const LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };

describe("/api/mcp", () => {
  it.each<Era>(["2026-07-28", "2025"])("lists its tools and runs one for a %s client", async (era) => {
    const client = await connectMcp(await start(), era);
    expect(client.getInstructions()).toContain("oxygen_events");
    expect(client.getInstructions()!.length).toBeLessThan(4096);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["oxygen_events", "oxygen_find", "oxygen_describe", "oxygen_read", "oxygen_render", "oxygen_write", "oxygen_preview", "oxygen_danger", "oxygen_file"]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(!["oxygen_write", "oxygen_danger", "oxygen_file"].includes(tool.name));
      expect(tool.inputSchema.type, tool.name).toBe("object");
    }

    // What makes the client ask the user, on every call.
    // What a call does comes first, in words: it is what the user reads when asked to allow it.
    for (const name of ["oxygen_write", "oxygen_preview", "oxygen_danger"]) {
      const { properties = {}, required } = tools.find((tool) => tool.name === name)!.inputSchema;
      expect([Object.keys(properties)[0], required?.includes("what")], name).toEqual(["what", true]);
    }
    expect(tools.find((tool) => tool.name === "oxygen_danger")).toMatchObject({ annotations: { destructiveHint: true }, _meta: { "anthropic/requiresUserInteraction": true } });

    const { value } = await callTool(client, "oxygen_describe", { ops: ["course.detail"] });
    expect(value.operations[0]).toMatchObject({
      op: "course.detail",
      kind: "read",
      input: { type: "object", required: ["id"], properties: { id: { description: expect.any(String) } } },
    });
    await client.close();
  });

  it("refuses an unknown tool, and an input that does not fit with the reason", async () => {
    const client = await connectMcp(await start());
    await expect(client.callTool({ name: "oxygen_drop", arguments: {} })).rejects.toThrow(/Unknown tool/);
    expect(await callTool(client, "oxygen_read", { calls: [] })).toMatchObject({
      isError: true,
      value: { error: { code: "BAD_REQUEST", issues: [{ path: "calls" }] } },
    });
    await client.close();
  });

  it("answers 404 with the reason when it is off, whatever the method", async () => {
    for (const [env, reason] of [
      [{ AUTH_MODE: "proxy" }, "sign-in"],
      [{ NODE_ROLE: "venue" }, "venue"],
      [{ MCP_ENABLED: "off" }, "MCP_ENABLED"],
    ] as const) {
      const server = await start(env);
      for (const method of ["GET", "POST", "DELETE"] as const) {
        const res = await server.inject({ method, url: "/api/mcp" });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({ error: "MCP is off", reason: expect.stringContaining(reason) });
      }
      const res = await server.inject({ method: "PUT", url: "/api/mcp/files/up/x", payload: Buffer.from("a file") });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: "MCP is off" });
    }
  });

  it("refuses web pages, also through a name that points at this machine", async () => {
    const server = await start();
    for (const origin of ["https://evil.example", "http://localhost:5173", "null"]) {
      expect((await post(server, LIST, { origin })).statusCode, origin).toBe(403);
    }
    const open = await start({ MCP_ALLOWED_ORIGINS: "localhost" });
    expect((await post(open, LIST, { origin: "http://localhost:6274" })).statusCode).toBe(200);
    expect((await post(open, LIST, { origin: "https://evil.example" })).statusCode).toBe(403);
  });

  it("takes a file at no address it did not give out, and none from a web page", async () => {
    const server = await start();
    const put = (token: string, headers = {}) => server.inject({ method: "PUT", url: `/api/mcp/files/up/${token}`, headers, payload: "x" });
    const res = await put("guess");
    expect([res.statusCode, res.json().error]).toEqual([404, expect.stringContaining("oxygen_file")]);
    expect((await put("guess", { origin: "https://evil.example" })).statusCode).toBe(403);
    expect((await server.inject({ method: "GET", url: "/api/mcp/files/up/guess" })).statusCode).toBe(404);
  });

  it("takes small JSON posts only", async () => {
    const server = await start();
    expect((await post(server, { ...LIST, params: { pad: "x".repeat(1_100_000) } })).statusCode).toBe(413);
    expect((await post(server, "hello", { "content-type": "text/plain" })).statusCode).toBe(415);
    expect((await server.inject({ method: "GET", url: "/api/mcp" })).statusCode).toBe(405);
  });
});

it("a handler's own failure does not reach the client as a stack or a hang", async () => {
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const handler = createOxygenMcpHandler(() => {
    const server = new Server({ name: "t", version: "0" }, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", async () => {
      throw new Error("boom");
    });
    return server;
  }, quiet);
  const server = Fastify();
  servers.push(server);
  server.post("/api/mcp", (req, reply) => serveMcp(handler, req, reply));
  const res = await post(server, LIST);
  expect(res.body).toContain('"error"');
  expect(res.body).not.toContain("at ");
});

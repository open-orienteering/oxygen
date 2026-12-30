/** What the MCP-only service answers on the internet, and that it answers nothing else (docs/system/mcp.md §8). */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as auth from "../auth.js";
import { buildServer } from "../server.js";

vi.mock("../auth.js", { spy: true });
vi.mock("../ready.js", async (original) => ({
  ...(await original<typeof import("../ready.js")>()),
  createReadyCheck: () => ({ check: async () => ({ ok: true }), migrated: async () => migrated }),
}));
let migrated: { ok: boolean } = { ok: true };

const ROUTES = ["GET /.well-known/oauth-protected-resource", "GET /.well-known/oauth-protected-resource/api/mcp", "GET /.well-known/oauth-authorization-server", "POST /api/mcp/oauth/token", "POST /api/mcp/oauth/revoke", "GET /health", "DELETE /api/mcp", "GET /api/mcp", "POST /api/mcp", "PUT /api/mcp/files/up/:token"];

let server: FastifyInstance;
const routesOf = async (profile: "full" | "mcp-only") => {
  const routes: string[] = [];
  const built = await buildServer(profile, {
    logger: false,
    onRoute: ({ method, url }) => routes.push(...[method].flat().filter((name) => name !== "HEAD").map((name) => `${name} ${url}`)),
  });
  await built.server.ready();
  return { routes: routes.sort(), server: built.server };
};
let routes: string[];
let fullRoutes: string[];

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", "postgresql://nobody:nobody@127.0.0.1:1/none");
  vi.stubEnv("AUTH_MODE", "proxy");
  vi.stubEnv("MCP_PUBLIC_URL", "https://mcp.example.org/api/mcp");
  vi.stubEnv("MCP_APP_URL", "https://oxygen.example.org");
  vi.stubEnv("WEB_DIST_DIR", "/nowhere");
  ({ routes, server } = await routesOf("mcp-only"));
  vi.stubEnv("WEB_DIST_DIR", "");
  const full = await routesOf("full");
  fullRoutes = full.routes;
  await full.server.close();
}, 30_000);
afterAll(() => server.close());

it("registers these routes and no others", () => {
  expect(routes).toEqual([...ROUTES].sort());
});

it("answers 404 where the web app's server answers", async () => {
  const others = fullRoutes.filter((route) => !ROUTES.includes(route) && !route.endsWith(" *"));
  expect(others.length).toBeGreaterThan(30);
  for (const route of others) {
    const [method, url] = route.split(" ");
    const res = await server.inject({ method: method as "GET", url: url.replace(":path", "event.list").replace(/:\w+/g, "1"), ...(method === "QUERY" ? { payload: {} } : {}) });
    expect(res.statusCode, route).toBe(404);
  }
  for (const url of ["/", "/index.html", "/Lusseloppet/courses"]) expect((await server.inject(url)).statusCode, url).toBe(404);
});

it("says nothing about itself, and lets no web page read an answer", async () => {
  const health = await server.inject({ url: "/health", headers: { origin: "http://localhost:5173" } });
  expect(health.json()).toEqual({ status: "ok" });
  expect(health.headers).not.toHaveProperty("access-control-allow-origin");
  expect(health.headers["x-content-type-options"]).toBe("nosniff");
});

it("answers 503 on a database that is not migrated yet, but for the health check", async () => {
  migrated = { ok: false };
  const res = await server.inject({ method: "POST", url: "/api/mcp", payload: {} });
  expect([res.statusCode, res.headers["retry-after"]]).toEqual([503, "30"]);
  expect((await server.inject("/health")).statusCode).toBe(200);
  migrated = { ok: true };
});

it("does not tell what went wrong inside", async () => {
  // There is no database behind this server.
  const res = await server.inject({ method: "PUT", url: `/api/mcp/files/up/${"a".repeat(43)}`, payload: "x", headers: { "content-type": "image/png" } });
  expect([res.statusCode, res.json()]).toEqual([503, { error: "Oxygen could not do that right now. Try again." }]);
});

it("never looks for the login proxy's header", async () => {
  vi.mocked(auth.parseIdentityEmail).mockClear();
  vi.mocked(auth.resolveUser).mockClear();
  vi.mocked(auth.authHeaderName).mockClear();
  await server.inject({ method: "POST", url: "/api/mcp", headers: { "x-forwarded-email": "admin@example.org", "x-goog-authenticated-user-email": "accounts.google.com:admin@example.org" }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  expect(auth.parseIdentityEmail).not.toHaveBeenCalled();
  expect(auth.resolveUser).not.toHaveBeenCalled();
  expect(auth.authHeaderName).not.toHaveBeenCalled();
});

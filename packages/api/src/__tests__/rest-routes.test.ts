/** Every HTTP route says whether and how Claude gets at what it serves (docs/system/mcp.md §1.4). */
import { expect, it, vi } from "vitest";
import { TOOL_LIST } from "../mcp/tools.js";
import { REST_ROUTES } from "../mcp/rest-routes.js";
import { buildServer } from "../server.js";

vi.stubEnv("DATABASE_URL", "postgresql://nobody:nobody@127.0.0.1:1/none");

it("lists each route of the server, and none that is gone", async () => {
  const urls = new Set<string>();
  const { server } = await buildServer("full", { logger: false, onRoute: ({ url }) => urls.add(url) });
  await server.ready();
  await server.close();
  const own = [...urls].filter((url) => url !== "*" && !url.startsWith("/trpc") && !url.startsWith("/api/mcp"));
  expect(own.sort(), "add the route to mcp/rest-routes.ts: the tool that serves it, or why none does").toEqual(Object.keys(REST_ROUTES).sort());
}, 30_000);

it("names tools that exist", () => {
  const tools = new Set(TOOL_LIST.map(({ name }) => name));
  for (const [url, route] of Object.entries(REST_ROUTES)) {
    if ("servedBy" in route) expect(tools, url).toContain(/^\w+/.exec(route.servedBy)![0]);
    else expect(route.hidden.length, url).toBeGreaterThan(20);
  }
});

/**
 * The MCP endpoint on the real server. The E2E stack runs with
 * `AUTH_MODE=proxy`, where MCP is off until it has its own sign-in
 * (docs/system/mcp.md §2); the tools are covered by the API's own tests.
 */
import { expect, test } from "@playwright/test";

test("behind a login proxy the MCP endpoint is off, and says why", async ({ request }) => {
  const res = await request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  expect(res.status()).toBe(404);
  expect(await res.json()).toMatchObject({ error: "MCP is off", reason: expect.stringContaining("sign-in") });
  // As `curl -T` sends a file: no content type.
  const put = await request.fetch("/api/mcp/files/up/x", { method: "PUT", data: Buffer.from("a file"), headers: { "content-type": "" } });
  expect([put.status(), (await put.json()).error]).toEqual([404, "MCP is off"]);
});

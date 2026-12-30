/** The program of the MCP-only service (docs/system/mcp.md §8.1). */
import { afterEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ whenLoaded: "" }));
vi.mock("../index.js", () => {
  seen.whenLoaded = process.env.MCP_ONLY ?? "";
  return {};
});
afterEach(() => vi.unstubAllEnvs());

it("asks for the narrow profile before the server is even loaded", async () => {
  // With a static import the server would come first, and be the whole app at the open address.
  vi.stubEnv("MCP_ONLY", "0");
  await import("../mcp-only.js");
  expect(seen.whenLoaded).toBe("1");
});

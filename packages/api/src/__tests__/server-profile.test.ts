/** When the process may start as the MCP-only service (docs/system/mcp.md §8.1). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { publicUrls } from "../mcp/config.js";
import { profileFromEnv } from "../server.js";

const GOOD = { MCP_ONLY: "1", AUTH_MODE: "proxy", MCP_PUBLIC_URL: "https://mcp.example.org/api/mcp", MCP_APP_URL: "https://oxygen.example.org" };

function withEnv(env: Record<string, string>) {
  for (const name of ["MCP_ONLY", "AUTH_MODE", "NODE_ROLE", "MCP_PUBLIC_URL", "MCP_APP_URL"]) vi.stubEnv(name, env[name] ?? "");
}
afterEach(() => vi.unstubAllEnvs());

describe("profileFromEnv", () => {
  it("is the whole server unless told otherwise", () => {
    withEnv({});
    expect(profileFromEnv()).toBe("full");
    withEnv(GOOD);
    expect(profileFromEnv()).toBe("mcp-only");
  });

  it.each([
    [{ AUTH_MODE: "off" }, /AUTH_MODE=proxy/],
    [{ AUTH_MODE: "" }, /AUTH_MODE=proxy/],
    [{ AUTH_MODE: "dev" }, /AUTH_MODE=proxy/],
    [{ NODE_ROLE: "venue" }, /venue/],
    [{ MCP_PUBLIC_URL: "" }, /MCP_PUBLIC_URL is not set/],
    [{ MCP_APP_URL: "http://oxygen.example.org" }, /MCP_APP_URL must start with https/],
  ])("does not start with %j", (change, reason) => {
    withEnv({ ...GOOD, ...change });
    expect(profileFromEnv).toThrow(reason);
  });
});

describe("publicUrls", () => {
  it("gives the issuer and the app as origins", () => {
    withEnv(GOOD);
    expect(publicUrls()).toEqual({ mcp: "https://mcp.example.org/api/mcp", issuer: "https://mcp.example.org", app: "https://oxygen.example.org" });
    withEnv({ MCP_PUBLIC_URL: "http://localhost:3002/api/mcp", MCP_APP_URL: "http://127.0.0.1:5173/" });
    expect(publicUrls()).toEqual({ mcp: "http://localhost:3002/api/mcp", issuer: "http://localhost:3002", app: "http://127.0.0.1:5173" });
  });

  it.each(["mcp.example.org", "https://mcp.example.org", "https://mcp.example.org/api/mcp/", "https://mcp.example.org/api/mcp?x=1", "https://u:p@mcp.example.org/api/mcp", "http://192.168.1.4/api/mcp", "http://localhost.example.org/api/mcp"])(
    "refuses %s as the MCP address",
    (url) => {
      withEnv({ ...GOOD, MCP_PUBLIC_URL: url });
      expect(publicUrls()).toEqual({ problem: expect.stringMatching(/^MCP_PUBLIC_URL /) });
    },
  );
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedOriginHostnames, localPeople, mcpState } from "../mcp/config.js";

afterEach(() => vi.unstubAllEnvs());

function withEnv(env: Record<string, string>) {
  for (const name of ["AUTH_MODE", "NODE_ROLE", "MCP_ENABLED", "MCP_ALLOWED_ORIGINS", "MCP_LOCAL_PEOPLE", "MCP_PUBLIC_URL", "MCP_APP_URL"]) vi.stubEnv(name, env[name] ?? "");
}

describe("mcpState", () => {
  const URLS = { MCP_PUBLIC_URL: "https://mcp.example.org/api/mcp", MCP_APP_URL: "https://oxygen.example.org" };
  const signIn = { mcp: URLS.MCP_PUBLIC_URL, issuer: "https://mcp.example.org", app: URLS.MCP_APP_URL };
  it.each([
    [{}, null],
    [{ AUTH_MODE: "off", ...URLS }, null],
    [{ AUTH_MODE: "dev" }, null],
    [{ AUTH_MODE: "proxy", ...URLS }, signIn],
  ])("is on with %j", (env, expected) => {
    withEnv(env as Record<string, string>);
    expect(mcpState()).toEqual({ on: true, signIn: expected });
  });

  it.each([
    [{ AUTH_MODE: "dev", MCP_ENABLED: "off" }, "MCP_ENABLED"],
    [{ AUTH_MODE: "proxy", MCP_ENABLED: "0", ...URLS }, "MCP_ENABLED"],
    [{ AUTH_MODE: "proxy" }, "MCP_PUBLIC_URL is not set"],
    [{ AUTH_MODE: "proxy", MCP_ENABLED: "1", MCP_PUBLIC_URL: URLS.MCP_PUBLIC_URL }, "MCP_APP_URL is not set"],
    [{ NODE_ROLE: "venue", MCP_ENABLED: "1", AUTH_MODE: "proxy", ...URLS }, "venue"],
  ])("is off with %j, and says why", (env, reason) => {
    withEnv(env as Record<string, string>);
    expect(mcpState()).toEqual({ on: false, reason: expect.stringContaining(reason) });
  });
});

it("takes no web origin and no personal data unless told to", () => {
  withEnv({});
  expect(allowedOriginHostnames()).toEqual([]);
  expect(localPeople()).toBe(false);
  withEnv({ MCP_ALLOWED_ORIGINS: "Localhost, inspector.example ,", MCP_LOCAL_PEOPLE: "1" });
  expect(allowedOriginHostnames()).toEqual(["localhost", "inspector.example"]);
  expect(localPeople()).toBe(true);
});

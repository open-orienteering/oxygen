import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedOriginHostnames, localPeople, mcpState } from "../mcp/config.js";

afterEach(() => vi.unstubAllEnvs());

function withEnv(env: Record<string, string>) {
  for (const name of ["AUTH_MODE", "NODE_ROLE", "MCP_ENABLED", "MCP_ALLOWED_ORIGINS", "MCP_LOCAL_PEOPLE"]) vi.stubEnv(name, env[name] ?? "");
}

describe("mcpState", () => {
  it.each([
    [{}, { on: true }],
    [{ AUTH_MODE: "off" }, { on: true }],
    [{ AUTH_MODE: "dev" }, { on: true }],
    [{ AUTH_MODE: "dev", MCP_ENABLED: "off" }, { on: false, reason: "disabled" }],
    [{ MCP_ENABLED: "0" }, { on: false, reason: "disabled" }],
    [{ AUTH_MODE: "proxy" }, { on: false, reason: "proxy" }],
    [{ AUTH_MODE: "proxy", MCP_ENABLED: "1" }, { on: false, reason: "proxy" }],
    [{ NODE_ROLE: "venue" }, { on: false, reason: "venue" }],
    [{ NODE_ROLE: "venue", MCP_ENABLED: "1" }, { on: false, reason: "venue" }],
  ])("%j", (env, expected) => {
    withEnv(env as Record<string, string>);
    expect(mcpState()).toEqual(expected);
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

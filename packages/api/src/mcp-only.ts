/**
 * The MCP-only service (docs/ops/mcp.md): Oxygen with nothing but `/api/mcp`
 * on it, for the address that has no login in front. A program of its own,
 * not only a variable: an image from before MCP has no such file and does not
 * start, where it would ignore `MCP_ONLY` and put the whole app on the
 * internet.
 */
process.env.MCP_ONLY = "1";
await import("./index.js");
export {};

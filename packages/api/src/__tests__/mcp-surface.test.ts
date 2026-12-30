/**
 * The rule that keeps Oxygen reachable for Claude (docs/system/mcp.md §1,
 * AGENTS.md §8): every tRPC procedure declares `meta.mcp`, described or hidden
 * with a reason. A new procedure without it fails here.
 */
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Registry } from "../mcp/registry.js";
import { serializeSurface, surfaceOf } from "../mcp/surface.js";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";

describe("MCP surface", () => {
  let registry: Registry;
  beforeAll(async () => {
    registry = (await import("../mcp/app.js")).appRegistry();
  });

  it("every procedure declares meta.mcp", () => {
    expect(registry.undescribed, "give each of these .meta({ mcp: … }), see docs/system/mcp.md §1").toEqual([]);
  });

  it("every declaration follows the rule", () => {
    expect(registry.problems).toEqual([]);
  });

  it("the competition.* alias stays off the surface", () => {
    expect(registry.aliases.get("competition.list")).toBe("event.list");
    const { operations } = surfaceOf(registry);
    expect(Object.keys(operations).filter((path) => path.startsWith("competition."))).toEqual([]);
  });

  it("no base procedure declares anything for the procedures built on it", async () => {
    const trpc = (await import("../trpc.js")) as unknown as Record<string, { _def?: { meta?: { mcp?: unknown } } }>;
    const bases = Object.keys(trpc).filter((name) => name.endsWith("Procedure"));
    expect(bases.length).toBeGreaterThan(10);
    for (const name of bases) expect(trpc[name]._def?.meta?.mcp, name).toBeUndefined();

    // A base a router file makes for itself, which nothing exports.
    const routers = new URL("../routers/", import.meta.url);
    const local: string[] = [];
    for (const file of readdirSync(routers).filter((name) => name.endsWith(".ts"))) {
      const source = readFileSync(new URL(file, routers), "utf8");
      local.push(...(source.match(/^(?:export )?const \w+Procedure = [\s\S]*?\n(?=\n|export |const )/gm) ?? []));
    }
    expect(local.length).toBeGreaterThan(0);
    for (const statement of local) expect(statement).not.toContain(".meta(");
  });

  it("equals the committed snapshot", () => {
    const committed = readFileSync(new URL("../mcp/surface.snapshot.json", import.meta.url), "utf8");
    expect(serializeSurface(surfaceOf(registry)), "run pnpm mcp:surface and commit the result").toBe(committed);
  });
});

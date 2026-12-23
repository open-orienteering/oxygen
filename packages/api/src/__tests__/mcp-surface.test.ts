/**
 * The rule that keeps Oxygen reachable for Claude (docs/system/mcp.md §1,
 * AGENTS.md §8): every tRPC procedure declares `meta.mcp`, described or hidden
 * with a reason. A new procedure without it fails here.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { BEFORE_THE_RULE } from "../mcp/frozen.js";
import type { Registry } from "../mcp/registry.js";
import { serializeSurface, surfaceOf } from "../mcp/surface.js";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";

/** The list of the procedures from before the rule never changes, and so neither does this. */
const BEFORE_THE_RULE_DIGEST = "5eeba301e4225a72";
/** How many of them still declare nothing. It only goes down, with the commit that describes one. */
const UNDESCRIBED_LEFT = 122;

describe("MCP surface", () => {
  let registry: Registry;
  beforeAll(async () => {
    registry = (await import("../mcp/app.js")).appRegistry();
  });

  it("every procedure declares meta.mcp, unless it is from before the rule", () => {
    const old = new Set(BEFORE_THE_RULE);
    const undeclared = registry.undescribed.filter((path) => !old.has(path));
    expect(undeclared, "give each of these .meta({ mcp: … }), see docs/system/mcp.md §1").toEqual([]);
  });

  it("the list from before the rule is as it was, and what is left of it only shrinks", () => {
    const digest = createHash("sha256").update(BEFORE_THE_RULE.join("\n")).digest("hex").slice(0, 16);
    expect(digest, "mcp/frozen.ts is never edited").toBe(BEFORE_THE_RULE_DIGEST);
    expect(registry.undescribed.length, "lower UNDESCRIBED_LEFT, never raise it").toBe(UNDESCRIBED_LEFT);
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

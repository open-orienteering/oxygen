/**
 * The rule that keeps Oxygen reachable for Claude (docs/system/mcp.md §1,
 * AGENTS.md §8): every tRPC procedure declares `meta.mcp`, described or hidden
 * with a reason. A new procedure without it fails here.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { FROZEN_UNDESCRIBED } from "../mcp/frozen.js";
import type { Registry } from "../mcp/registry.js";
import { serializeSurface, surfaceOf } from "../mcp/surface.js";

process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none";

/** Lower it with the list, never raise it: the list holds what was there before the rule. */
const FROZEN_COUNT = 291;

describe("MCP surface", () => {
  let registry: Registry;
  beforeAll(async () => {
    registry = (await import("../mcp/app.js")).appRegistry();
  });

  it("every procedure declares meta.mcp or is on the frozen list", () => {
    const frozen = new Set(FROZEN_UNDESCRIBED);
    const undeclared = registry.undescribed.filter((path) => !frozen.has(path));
    expect(undeclared, "give each of these .meta({ mcp: … }), see docs/system/mcp.md §1").toEqual([]);
  });

  it("the frozen list only shrinks, and holds no path that is described or gone", () => {
    const undescribed = new Set(registry.undescribed);
    expect(FROZEN_UNDESCRIBED.filter((path) => !undescribed.has(path)), "remove these from mcp/frozen.ts").toEqual([]);
    expect(new Set(FROZEN_UNDESCRIBED).size).toBe(FROZEN_UNDESCRIBED.length);
    expect(FROZEN_UNDESCRIBED.length).toBe(FROZEN_COUNT);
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
  });

  it("equals the committed snapshot", () => {
    const committed = readFileSync(new URL("../mcp/surface.snapshot.json", import.meta.url), "utf8");
    expect(serializeSurface(surfaceOf(registry)), "run pnpm mcp:surface and commit the result").toBe(committed);
  });
});

/**
 * Writes the committed MCP surface (docs/system/mcp.md §1.6) from the router:
 *
 *   pnpm mcp:surface
 *
 * Run it after a procedure's `meta.mcp` or a described input changed, and
 * commit the result. No database is reached.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.env.DATABASE_URL ??= "postgresql://nobody:nobody@127.0.0.1:1/none";

const { appRegistry } = await import("../src/mcp/app.js");
const { serializeSurface, surfaceOf } = await import("../src/mcp/surface.js");

const registry = appRegistry();
const file = fileURLToPath(new URL("../src/mcp/surface.snapshot.json", import.meta.url));
writeFileSync(file, serializeSurface(surfaceOf(registry)));
console.log(
  `${registry.operations.size} described, ${registry.hidden.size} hidden, ${registry.undescribed.length} undescribed`,
);
for (const problem of registry.problems) console.error(`  ${problem}`);
process.exit(registry.problems.length > 0 ? 1 : 0);

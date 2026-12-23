/**
 * The MCP surface as a file in the repository: a change to what Claude can
 * reach shows up in the diff of the pull request (docs/system/mcp.md §1.7).
 */
import type { McpDataClass, McpRisk, ProcedureType } from "./meta.js";
import type { Registry } from "./registry.js";

export type SurfaceEntry =
  | { type: ProcedureType; risk: McpRisk; data?: McpDataClass; summary: string; input: string | null }
  | { hidden: string };

export interface Surface {
  version: 1;
  operations: Record<string, SurfaceEntry>;
}

export function surfaceOf({ operations, hidden }: Registry): Surface {
  const entries: Record<string, SurfaceEntry> = {};
  for (const path of [...operations.keys(), ...hidden.keys()].sort()) {
    const op = operations.get(path);
    entries[path] = op
      ? {
          type: op.type,
          risk: op.meta.risk,
          ...(op.meta.data ? { data: op.meta.data } : {}),
          summary: op.meta.summary,
          input: op.inputHash,
        }
      : { hidden: hidden.get(path)! };
  }
  return { version: 1, operations: entries };
}

export function serializeSurface(surface: Surface): string {
  return `${JSON.stringify(surface, null, 2)}\n`;
}

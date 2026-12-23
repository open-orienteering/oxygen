# MCP: Claude as a client of Oxygen

Oxygen has a server for the Model Context Protocol (MCP) inside the API process. An MCP client such as Claude reads and edits an event through it with the same permission checks the web app passes through. There is no hand-written tool per feature: the server reads the tRPC router, so a procedure that exists and is described is reachable.

This page is normative. What is planned but not built is in [Pending](#pending); the plan with its alternatives and measurements is [docs/research/mcp/plan.md](../research/mcp/plan.md), the rows are in [slice-q.md](../research/vector-map-pipeline/slices/slice-q.md) and the user's decisions in the [decision log](../research/vector-map-pipeline/decisions/slice-q.md).

## 1. The rule for every procedure

(Q1)

## Pending

| Part | Row |
|---|---|
| The rule, the registry, the surface test and the snapshot | Q1 |
| The endpoint `/api/mcp`, the context and the four read tools | Q2 |
| `oxygen_render` | Q3 |
| Writes: `oxygen_write`, `oxygen_danger`, batches, the call log, race-day confirmation | Q4 |
| Open tabs follow outside edits to objects, sheets, page objects and graphics | Q5 |
| Connections, scopes, OAuth, the MCP-only service | Q6a to Q6g (waits for the user) |
| Upload slots and download links | Q7 |
| Restore points | Q8 |
| Cloning a course with its sheets, fitting an image to the frame | Q9 |
| Descriptions for the remaining routers | Q10a to Q10e |
| A venue box as an MCP server | Q11 (deferred) |

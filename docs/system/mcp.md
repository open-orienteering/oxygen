# MCP: Claude as a client of Oxygen

Oxygen has a server for the Model Context Protocol (MCP) inside the API process. An MCP client such as Claude reads and edits an event through it with the same permission checks the web app passes through. There is no hand-written tool per feature: the server reads the tRPC router, so a procedure that exists and is described is reachable.

This page is normative. What is planned but not built is in [Pending](#pending); the plan with its alternatives and measurements is [docs/research/mcp/plan.md](../research/mcp/plan.md), the rows are in [slice-q.md](../research/vector-map-pipeline/slices/slice-q.md) and the user's decisions in the [decision log](../research/vector-map-pipeline/decisions/slice-q.md).

## 1. The rule for every procedure

Every tRPC procedure declares `meta.mcp`: it is **described**, and an MCP client can find it and run it, or it is **hidden** with the reason. A procedure that declares nothing fails `mcp-surface.test.ts`. New capability is built as a tRPC procedure, never as an MCP-only tool, so the web app and Claude cannot drift apart.

```ts
create: coursesEditRaceProcedure
  .meta({ mcp: { summary: "Creates a course from a list of controls", risk: "write" } })
  .input(z.object({ name: z.string().min(1).describe("The course's name, unique in the event") }))
  .mutation(…)

acquire: peerProcedure
  .meta({ mcp: { hidden: "Node-to-node call of the venue checkout, authenticated by the node secret." } })
```

### 1.1 What a declaration holds

The types are in `packages/api/src/mcp/meta.ts`; `trpc.ts` gives the tRPC instance the meta type.

| Field | |
|---|---|
| `summary` | One line of 20 to 160 characters, unique, without the operation's name. It is what a search shows |
| `description` | What the summary leaves out: units, rules, what to read first. Optional |
| `risk` | Section 1.2 |
| `data` | Section 1.2. Optional |
| `looseInput` | Set exactly when a part of the input is untyped (`z.unknown()`): why, and where its shape is written down |
| `example` | An input that parses. Optional |
| `hidden` | Instead of all of the above: the reason, as a sentence |

A base procedure (`viewProcedure`, …) declares nothing. tRPC keeps the last `.meta()` of a chain, so a default on a base would pass for a declaration.

### 1.2 Risk and data classes

| `risk` | Means |
|---|---|
| `read` | A query with no effect outside the instance. A mutation is never `read` |
| `write` | An ordinary edit, which can be undone by hand or from a restore point. Deleting one course object, page object or sheet is `write` |
| `destructive` | Deletes a course, series, class, runner or event, or something the club shares |
| `external` | Reaches a system outside the instance: Eventor, LiveResults, Sheets |
| `admin` | Needs an instance admin. Every described `adminProcedure` is `admin` |

A query is `read`, `external` or `admin`.

| `data` | Means |
|---|---|
| `personal` | The input or the answer names people: runners with their clubs, birth years, cards and contact details, and Oxygen's own users by name or address |
| `secret` | The input carries a credential. A procedure that answers with one is hidden |

### 1.3 The input

- A described procedure has at most one `.input()`, and it converts with `z.toJSONSchema(input, { io: "input" })`.
- Every field at any depth has a description, inside arrays, records and unions as well. The literal that tells the branches of a union apart (`kind: "circle"`) says itself and is exempt, a literal anywhere else is not; a union without a description of its own is described when every branch is. A schema from `packages/shared` is described where it is defined.
- An untyped part needs `looseInput`.

### 1.4 What is hidden

| Procedures | Why |
|---|---|
| `lease.acquire`, `release`, `holder`, `exportSnapshot`, `exportSettings`, `importSettings`, `exportBlob`, `exportMapRows`; `events.since`, `unshipped`, `ackShipped` | Node to node, by the node secret |
| `events.push` | Journal ingestion from stations and nodes |
| `users.me`, `event.select` | The web client's own start-up calls |
| `mapImport.review`, `mapImport.exportCrt` | Decide access by map document or kiosk key, not by the caller's role |
| `event.getKioskKey`, `event.regenerateKioskKey`, `event.getGoogleSheetsConfig` | Answer with a credential |
| `course.downloadMap`, `clubMap.download`, `mapPatch.get`, `applyChange`, `attachUnresolved`, `setEnabled` | Answer with vector map data, which never leaves through MCP |
| `testLab.*` | Fills a test event with synthetic data |
| `club.create`, `club.update` | Dead stubs that always refuse |

`router-auth-sweep.test.ts` holds two lines of this: every procedure an anonymous caller may reach, and every one that asks for the node secret, is hidden. Procedures that also answer a kiosk key (`course.list`, `event.dashboard`) are not hidden: a kiosk is one more caller of them, and an MCP call never carries its key.

### 1.5 The registry

`buildRegistry(appRouter)` (`packages/api/src/mcp/registry.ts`) walks the router once and sorts every path into described operations with their JSON Schema, hidden ones with their reason, and undeclared ones. It is the only code that reads tRPC's internals. What it cannot walk is a problem the test reports: a lazy router, a subscription, a procedure outside a router. `competition.*` is the same router as `event.*`, kept for old web bundles; it stays off the surface.

### 1.6 Procedures from before the rule

`packages/api/src/mcp/frozen.ts` lists the 292 procedures that existed on 2026-12-23 without a declaration. One that still declares nothing is allowed to, and is unreachable. The list never changes: the test holds its digest, so a new procedure cannot be slipped onto it, not even in exchange for an old one. The test also holds how many are left, a number that goes down with each commit that describes or hides one. At zero the file and its test go.

### 1.7 The snapshot

`packages/api/src/mcp/surface.snapshot.json` is the surface as a file: per operation its type, risk, data class, summary and a hash of the input, or the hidden reason. The test compares it with the router, so what a pull request opens to Claude stands in its diff. `pnpm mcp:surface` rewrites it.

The hash covers what a caller may send and what it is told: types, fields, bounds, enums, record keys and descriptions. It leaves out `pattern`, `format`, `default`, the safe-integer bounds and other annotations, where a zod patch release may change its output although no input changed; one fixed schema in `mcp-schema.test.ts` catches such a release before 300 lines of the snapshot move.

## Tests

| What | Where |
|---|---|
| Declarations, field descriptions, loose parts, the hash | `packages/api/src/__tests__/mcp-meta.test.ts`, `mcp-schema.test.ts` |
| The registry on a small router: alias, optional root, every kind of problem | `mcp-registry.test.ts` |
| The rule on Oxygen's own router: undeclared, the list from before it, snapshot | `mcp-surface.test.ts` |
| Peer and self-deciding procedures are hidden, admin operations say `admin` | `router-auth-sweep.test.ts` |

## Pending

| Part | Row |
|---|---|
| The endpoint `/api/mcp`, the context and the four read tools | Q2 |
| `oxygen_render` | Q3 |
| Writes: `oxygen_write`, `oxygen_danger`, batches, the call log, race-day confirmation | Q4 |
| Open tabs follow outside edits to objects, sheets, page objects and graphics | Q5 |
| Connections, scopes, OAuth, the MCP-only service | Q6a to Q6g (waits for the user) |
| The list of REST routes with what serves each, and its test (needs the server builder) | Q6a |
| Upload slots and download links | Q7 |
| Restore points | Q8 |
| Cloning a course with its sheets, fitting an image to the frame | Q9 |
| Descriptions for the remaining routers | Q10a to Q10e |
| A venue box as an MCP server | Q11 (deferred) |

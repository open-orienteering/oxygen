# MCP: Claude as a client of Oxygen

Oxygen has a server for the Model Context Protocol (MCP) inside the API process. An MCP client such as Claude reads an event through it (edits: see Pending) with the same permission checks the web app passes through. There is no hand-written tool per feature: the server reads the tRPC router, so a procedure that exists and is described is reachable.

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
| `event.current`, `changeWatermarks`, `counterState`, `dbStatus` | The web client's own state and change polls |
| `course.getById`, `control.getById` | Overlap `course.detail`, `control.list` and `control.detail` |
| `control.serverTime` | Station programming; every call asks an NTP server |
| `control.suggestDescription` | Answers which map symbol lies where; asked point by point it would give the vector map away |

`router-auth-sweep.test.ts` holds two lines of this: every procedure an anonymous caller may reach, and every one that asks for the node secret, is hidden. Procedures that also answer a kiosk key (`course.list`, `event.dashboard`) are not hidden: a kiosk is one more caller of them, and an MCP call never carries its key.

### 1.5 The registry

`buildRegistry(appRouter)` (`packages/api/src/mcp/registry.ts`) walks the router once and sorts every path into described operations with their JSON Schema, hidden ones with their reason, and undeclared ones. It is the only code that reads tRPC's internals. What it cannot walk is a problem the test reports: a lazy router, a subscription, a procedure outside a router. `competition.*` is the same router as `event.*`, kept for old web bundles; it stays off the surface.

### 1.6 Procedures from before the rule

`packages/api/src/mcp/frozen.ts` lists the 292 procedures that existed on 2026-12-23 without a declaration. One that still declares nothing is allowed to, and is unreachable. The list never changes: the test holds its digest, so a new procedure cannot be slipped onto it, not even in exchange for an old one. The test also holds how many are left, a number that goes down with each commit that describes or hides one. At zero the file and its test go.

### 1.7 The snapshot

`packages/api/src/mcp/surface.snapshot.json` is the surface as a file: per operation its type, risk, data class, summary and a hash of the input, or the hidden reason. The test compares it with the router, so what a pull request opens to Claude stands in its diff. `pnpm mcp:surface` rewrites it.

The hash covers what a caller may send and what it is told: types, fields, bounds, enums, record keys and descriptions. It leaves out `pattern`, `format`, `default`, the safe-integer bounds and other annotations, where a zod patch release may change its output although no input changed; one fixed schema in `mcp-schema.test.ts` catches such a release before 300 lines of the snapshot move.

## 2. The endpoint

`/api/mcp` speaks MCP over HTTP: the protocol of 2026-07-28 and the stateless form of 2025's, chosen per request by the SDK (`@modelcontextprotocol/server`). There are no sessions; every request gets a server of its own, and `GET` answers `405`. `packages/api/src/mcp/transport.ts` is the only file that knows the SDK's HTTP side; it hands Fastify's parsed body over, so the endpoint lives on the API's own server behind the same reverse proxy path as every `/api` route.

It is on where the web app itself asks nobody to sign in:

| | |
|---|---|
| `AUTH_MODE` `off` or `dev` | On, without a sign-in |
| `AUTH_MODE=proxy` | Off until its own sign-in is built (Q6b), whatever the flags say |
| `NODE_ROLE=venue` | Off (Q11), whatever the flags say |
| `MCP_ENABLED` `0`, `off`, `false` or `no` | Off |

Off is a `404` with `{ "error": "MCP is off", "reason": … }`, not a `401`, which would send a client off to look for a sign-in. The API logs which of the two it is when it starts.

A body is at most 1 MiB (`413`); files never travel in a call. A request with an `Origin` header comes from a web page and gets `403` unless its hostname is in `MCP_ALLOWED_ORIGINS` (comma-separated, empty by default), so a page open in the browser cannot use an Oxygen on the same machine, by DNS rebinding either. An MCP client sends no `Origin`.

## 3. The context

A call runs through `createCallerFactory(appRouter)`, so every tRPC middleware applies: roles, the course embargo, lease and archive guards, input validation. The answer is what the web app would get over the wire (`JSON.stringify` with the BigInt rule).

`buildMcpContext(principal, event)` makes the context from two things: who the connection is, and the event the call names. **No request header reaches it.** An identity header, kiosk key, node secret or capability list sent along changes nothing. With `AUTH_MODE=off` the user is null and nothing is gated, as in the app; with `dev` it is the dev user, resolved as for a web request.

**A guard at the HTTP level needs a twin here.** The router's caller does not pass Fastify's hooks, so a check added in `index.ts` or to a route does not cover MCP. Put a new guard in a tRPC middleware; if it must be a hook, add the same check to `dispatch.ts` and test both.

### 3.1 Personal data

An operation marked `personal` is refused with `PERSONAL_DATA` unless the connection may read about people. On a signed-in connection that will be a box its owner ticks (Q6b). Without a sign-in it is `MCP_LOCAL_PEOPLE=1`, unset by default. `refusalFor` in `dispatch.ts` is the one gate, and the place where scopes go.

The class holds for whole operations. One that is not marked must not name a person in any field of its answer; `oxygen_events` leaves out each event's owner for that reason.

### 3.2 Map data

Map content leaves in one form: a picture from `oxygen_render`, at most 2,000 pixels on its long side (section 4.6). No operation answers with vector map data. `course.mapMetadata` gives scale, bounds, calibration and the document's hash; the downloads behind the hash are REST routes, which MCP does not call. Nor does one answer what the map shows at a point: a sweep of such questions is the map again.

## 4. The tools

The list is fixed: it does not grow with the router, so a client's prompt stays small and cached. Now there are five, all annotated `readOnlyHint`:

| Tool | Input | Answer |
|---|---|---|
| `oxygen_events` | `event?`, `query?` | The instance, what the connection may do, the events, or those with the query in their name or date. With `event`, also the caller's capabilities in it and whether its courses are released |
| `oxygen_find` | `query?`, `area?`, `limit` (20) | Operations that match, one line each with risk and data class; the areas when neither is given or nothing matched |
| `oxygen_describe` | `ops` or `area` | Per operation what it does and the JSON Schema of its input |
| `oxygen_read` | `event?`, `calls` (1 to 20) | One answer per call, in order |
| `oxygen_render` | `event`, `sheet`, `variant?`, `region?`, `dpi?` | A picture of a printed map, and what it shows |

The server's `instructions` say in under 4,096 characters how to work and what the domain's words and units mean. A tool's name, input and order are part of the interface: changing one is a change to this section.

### 4.1 `oxygen_read`

A call is `{ op, input?, event?, fields?, limit?, offset? }`. It runs queries of risk `read` only. A call that fails has `error` in its place and the rest still run; the tool result is an error only when every call failed. `fields` are dot paths, and a list on the way is mapped through (`"controls.code"`). `limit` and `offset` page an answer that is a list, which then also carries `total`.

### 4.2 `oxygen_find`

Every word of the query is looked for in the operation's name (5 points), its summary (3) and its description (1), at the start of a word and without its plural ending; words such as "of" and "the" do not count. Best first, then by name. A query without a word matches nothing.

### 4.3 What is described

The reads of `event`, `course`, `control`, `courseMap`, `courseObject`, `pageObject` and `graphics`, with `permission.myCapabilities` and `permission.courseRelease`. The snapshot (section 1.7) is the full list.

### 4.4 Errors

An error is `{ code, message, issues?, data? }`. Oxygen's own refusals keep tRPC's code and message; input that does not fit has `issues` with path and message; a stale `baseVersion` has the server's row in `data`. Beside tRPC's codes there are `UNKNOWN_EVENT`, `UNKNOWN_OPERATION`, `NOT_OFFERED` (hidden, with the reason, or not described yet; pictures turned off), `NOT_A_READ`, `PERSONAL_DATA`, `BUSY` (a full picture queue: come back later) and `RENDER_FAILED`. An unexpected error is "Internal error": SQL, paths and stack traces stay in the server's log.

### 4.5 Long answers

The text of a tool result holds at most about 60,000 characters; a picture has its own limit (section 4.6). When several calls share it, the short answers get what they need and the long ones an equal share of the rest. A list that is too long is cut after a whole item, with `truncated`, `returned` and `total`; anything else is replaced by its outline (names, types, lengths), so that the caller can ask for `fields`; the outline is as deep as there is room for. A list of events or descriptions is cut the same way and says how to narrow it. An error names at most 20 issues, in at most 400 characters each.

### 4.6 `oxygen_render`

A picture of one printed map as it prints, or of a rectangle of its paper: `{ event, sheet, variant?, region?: { x, y, width, height }, dpi? }`. `sheet` is `seq` from `courseMap.list`; `region` is in millimetres from the paper's top left corner, y down, as a map's frame and page objects are. A map of a course with variations prints once per variant, so it needs `variant`; the refusal names the keys. The answer is an `image/png` and a text with `sheet`, `regionMm`, `dpi`, `widthPx`, `heightPx`, `bytes` and `notes`, which say what was lowered or cut.

It is the one tool that no procedure serves. The picture is binary, so its twin is the REST route `render.png` beside `maps.pdf`, and both answer the bytes of `renderSheetPicture`; limits, input bounds, queue and deadlines are in [course-print.md](../course-print.md) §8.8. The route checks `courses.view` in `assertRestAccess`, the tool runs `permission.myCapabilities` through the router and looks for the same right, so the course embargo holds for both.

## 5. Settings

| Variable | Default | |
|---|---|---|
| `MCP_ENABLED` | on | `0` turns the endpoint off |
| `MCP_LOCAL_PEOPLE` | off | `1` lets a connection without a sign-in read about people |
| `MCP_ALLOWED_ORIGINS` | empty | Hostnames of web pages that may call the endpoint |
| `MCP_RENDER_MAX_DPI` | 300 | Lowers the resolution of pictures, for the tool and the route; `0` turns them off |

How to connect a client is in the [guide](../guide/mcp.md).

## Tests

| What | Where |
|---|---|
| Declarations, field descriptions, loose parts, the hash | `packages/api/src/__tests__/mcp-meta.test.ts`, `mcp-schema.test.ts` |
| The registry on a small router: alias, optional root, every kind of problem | `mcp-registry.test.ts` |
| The rule on Oxygen's own router: undeclared, the list from before it, snapshot | `mcp-surface.test.ts` |
| Peer and self-deciding procedures are hidden, admin operations say `admin` | `router-auth-sweep.test.ts` |
| When it is on; search; errors; paging and trimming | `mcp-config.test.ts`, `mcp-find.test.ts`, `mcp-errors.test.ts`, `mcp-trim.test.ts` |
| What the tools refuse, `NOT_A_READ` among it; answers within the limit | `mcp-tools.test.ts` |
| The endpoint with the SDK's own client in both protocol forms; body limit, `Origin`, off | `mcp-http.test.ts` |
| Reads against a database: same answers as the router, forged headers, embargo, refusals, no person in an answer that is not marked `personal` | `integration/mcp-read.test.ts` |
| Off behind a login proxy, on the built stack | `e2e/mcp.spec.ts` |
| `oxygen_render` and its route: the same bytes, refusals, a full queue, embargo and headers | `integration/render-picture.test.ts` |

## Pending

| Part | Row |
|---|---|
| A scope and a rate for pictures | Q6a, Q6b |
| Writes: `oxygen_write`, `oxygen_danger`, batches, the call log, race-day confirmation | Q4 |
| Open tabs follow outside edits to objects, sheets, page objects and graphics | Q5 |
| Connections, scopes, OAuth, the MCP-only service | Q6a to Q6g (waits for the user) |
| The list of REST routes with what serves each, and its test (needs the server builder) | Q6a |
| Upload slots and download links | Q7 |
| Restore points | Q8 |
| Cloning a course with its sheets, fitting an image to the frame | Q9 |
| Descriptions for the remaining routers | Q10a to Q10e |
| A venue box as an MCP server | Q11 (deferred) |

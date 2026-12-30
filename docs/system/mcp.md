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
| `preview` | For an operation that is confirmed (section 6.6): `{ op, fields? }`, the read that shows what it is about to change. It gets the operation's own input, and the registry checks that this has what the read needs. A `destructive` operation must have one. The read is of risk `read`; an `admin` operation may name an `admin` query. One that is `personal` makes the operation `personal` too, so that nobody confirms what could not be shown |
| `dryRun` | Of a mutation that is confirmed: the boolean input field that makes it only say what it would do (`eventor.sync`). It takes the place of `preview`: the user is shown what the operation itself says, and a call with the field true is answered without a code |
| `eventField` | Of a mutation: the input field with the nameId of the event the operation is about, for one that names it there instead of running in it (`event.delete`). Its date, its lease and the log go by that event; the call's own `event` may be left out, and may not be another |
| `files` | The fields of the input that hold a file: what kinds each takes and how it holds it (section 6.7). A described string field named `…Base64` or `…Content` must be here |
| `readsOnly` | Why something that only reads is a mutation. It is what lets a mutation be of risk `read` |
| `example` | An input that parses. Optional |
| `hidden` | Instead of all of the above: the reason, as a sentence |

A base procedure (`viewProcedure`, …) declares nothing. tRPC keeps the last `.meta()` of a chain, so a default on a base would pass for a declaration.

### 1.2 Risk and data classes

| `risk` | Means |
|---|---|
| `read` | Changes nothing, in the instance or outside. A query, or a mutation with `readsOnly`: `course.previewImport` is one because a course file is too long for a query's address |
| `write` | An ordinary edit, which can be undone by hand or from a restore point. Deleting one course object, page object or sheet is `write` |
| `destructive` | Deletes a control, course, series, class, runner, event or image, puts a course file, a map file or a restore point over what is there, deletes a runner's GPS route or a track on the map, or changes something the club shares: a map of the library and its contour interval, a club template (saved new or over an old one), a class preset, the club's control units. Also what an edit back would not make good: a role given or taken, the event's date (an earlier one opens the courses), on-site registration (people pay to its number), an event taken back from a venue's box |
| `external` | Reaches a system outside the instance: Eventor, LiveResults, an online punch service, or an address the user names. What the event sends on by itself, as the user has set it up, does not make an edit `external`: a read-out that is stored goes to the event's Google Sheet wherever it came from, and a result to LiveResults |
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
| `mapImport.decide`, `setColourOrder`, `setDeviation`, `importCrt`, `finalise` | The review of a map's symbols, which a person does by looking at the map |
| `event.getKioskKey`, `event.regenerateKioskKey`, `event.getGoogleSheetsConfig` | Answer with a credential |
| `course.downloadMap`, `clubMap.download`, `mapPatch.get`, `applyChange`, `attachUnresolved`, `setEnabled`, `promote` | Answer with vector map data, which never leaves through MCP |
| `testLab.*` | Fills a test event with synthetic data |
| `club.create`, `club.update`, `club.delete` | Dead stubs that always refuse |
| `event.current`, `changeWatermarks`, `counterState`, `dbStatus` | The web client's own state and change polls |
| `course.getById`, `control.getById`, `class.getById`, `club.detail`, `runner.findByCard`, `lists.classesWithCounts`, `eventor.getKey`, `onlineInput.setConfig`, `external.*` | Overlap `course.detail`, `control.list` and `control.detail`, `class.detail`, `club.getById`, `race.lookupByCard`, `class.list`, `eventor.keyStatus`, `onlineInput.saveConfig`, and the event's own lists |
| `mapTrack.get`, `mapTrack.import`, `mapTrack.markConverted` | The points of recorded tracks, up to 200,000 each, and the correction editor's bookkeeping |
| `clubTemplate.graphics` | Tells the web client which images it can show |
| `eventor.setKey`, `eventor.validateKey`, `demSettings.setAccount` | Take a credential, which is typed in Settings and never goes through Claude |
| `eventor.runnerDbDump` | The whole register of runners at once; `eventor.searchRunnerDb` looks one up |
| `eventor.importEntries` | A dead stub |
| `permission.grantSelfCourseSetter` | Opens courses that are not released to whoever asks; a person does that in the app |
| `event.setGoogleSheetsConfig`, `event.testGoogleSheetsWebhook` | Take the address of the webhook, which is a credential |
| `lease.checkout`, `lease.checkin` | Done on the venue's box, where MCP is off |
| `club.logoMap` | Tells the web client which logos it can load |
| `control.serverTime`, `race.serverTime` | Station programming, where every call asks an NTP server; the clock that stations tick from |
| `control.suggestDescription` | Answers which map symbol lies where; asked point by point it would give the vector map away |

`router-auth-sweep.test.ts` holds two lines of this: every procedure an anonymous caller may reach, and every one that asks for the node secret, is hidden. Procedures that also answer a kiosk key (`course.list`, `event.dashboard`) are not hidden: a kiosk is one more caller of them, and an MCP call never carries its key.

A route beside `/trpc` has no place for a declaration, so `packages/api/src/mcp/rest-routes.ts` lists each: the tool that serves the same thing, or why none does. `rest-routes.test.ts` holds the list against the routes the server registers.

### 1.5 The registry

`buildRegistry(appRouter)` (`packages/api/src/mcp/registry.ts`) walks the router once and sorts every path into described operations with their JSON Schema, hidden ones with their reason, and undeclared ones. It is the only code that reads tRPC's internals. What it cannot walk is a problem the test reports: a lazy router, a subscription, a procedure outside a router. `competition.*` is the same router as `event.*`, kept for old web bundles; it stays off the surface.

### 1.6 The snapshot

`packages/api/src/mcp/surface.snapshot.json` is the surface as a file: per operation its type, risk, data class, summary and a hash of the input, or the hidden reason. The test compares it with the router, so what a pull request opens to Claude stands in its diff. `pnpm mcp:surface` rewrites it.

The hash covers what a caller may send and what it is told: types, fields, bounds, enums, record keys and descriptions. It leaves out `pattern`, `format`, `default`, the safe-integer bounds and other annotations, where a zod patch release may change its output although no input changed; one fixed schema in `mcp-schema.test.ts` catches such a release before 300 lines of the snapshot move.

## 2. The endpoint

`/api/mcp` speaks MCP over HTTP: the protocol of 2026-07-28 and the stateless form of 2025's, chosen per request by the SDK (`@modelcontextprotocol/server`). There are no sessions; every request gets a server of its own, and `GET` answers `405`. `packages/api/src/mcp/transport.ts` is the only file that knows the SDK's HTTP side; it hands Fastify's parsed body over, so the endpoint lives on the API's own server behind the same reverse proxy path as every `/api` route.

Where the web app asks nobody to sign in, MCP does not either. Behind a login proxy it has a sign-in of its own (section 9):

| | |
|---|---|
| `AUTH_MODE` `off` or `dev` | On, without a sign-in |
| `AUTH_MODE=proxy` | On with its own sign-in when `MCP_PUBLIC_URL` and `MCP_APP_URL` are set (section 8.1), else off |
| `NODE_ROLE=venue` | Off (Q11), whatever the flags say |
| `MCP_ENABLED` `0`, `off`, `false` or `no` | Off |

Off is a `404` with `{ "error": "MCP is off", "reason": … }`, not a `401`, which would send a client off to look for a sign-in. The API logs which it is when it starts.

A body is at most 1 MiB (`413`); files never travel in a call. A request with an `Origin` header comes from a web page and gets `403` unless its hostname is in `MCP_ALLOWED_ORIGINS` (comma-separated, empty by default), so a page open in the browser cannot use an Oxygen on the same machine, by DNS rebinding either. An MCP client sends no `Origin`.

## 3. The context

A call runs through `createCallerFactory(appRouter)`, so every tRPC middleware applies: roles, the course embargo, lease and archive guards, input validation. The answer is what the web app would get over the wire (`JSON.stringify` with the BigInt rule).

`buildMcpContext(principal, event)` makes the context from two things: who the connection is, and the event the call names. **No request header reaches it.** An identity header, kiosk key, node secret or capability list sent along changes nothing. With `AUTH_MODE=off` the user is null and nothing is gated, as in the app; with `dev` it is the dev user, resolved as for a web request. On a signed-in connection it is the connection's user, read anew for every call and, in a batch, before every edit: a connection that is ended, or a user who is deactivated, stops there.

**A guard at the HTTP level needs a twin here.** The router's caller does not pass Fastify's hooks, so a check added in `server.ts` or to a route does not cover MCP. Put a new guard in a tRPC middleware; if it must be a hook, add the same check to `dispatch.ts` and test both.

### 3.1 Scopes and personal data

A connection has scopes, and an operation needs the one of its risk: `read` for `read`, `write` for `write`, `danger` for `destructive` and `external`, `admin` for `admin`. A picture needs `render`. `refusalFor` in `dispatch.ts` is the one gate for operations; without the scope the answer is `SCOPE`. The caller's own rights apply on top. A connection without a sign-in has every scope but one: nobody could tick a box for it. With `MCP_WRITES=off` it has neither `write`, `danger` nor `admin`.

The exception is `people`. An operation marked `personal`, a read or an edit, is refused with `PERSONAL_DATA` without it. On a signed-in connection it is a box its owner ticks (section 9.4). Without a sign-in it is `MCP_LOCAL_PEOPLE=1`, unset by default.

The class holds for whole operations. One that is not marked must not name a person in any field of its answer; `oxygen_events` leaves out each event's owner for that reason.

### 3.2 Map data

Map content leaves in one form: a picture from `oxygen_render`, at most 2,000 pixels on its long side (section 4.6). No operation answers with vector map data. `course.mapMetadata` gives scale, bounds, calibration and the document's hash; the downloads behind the hash are REST routes, which MCP does not call. Nor does one answer what the map shows at a point: a sweep of such questions is the map again.

A PDF of a printed map holds the map as vectors, so no tool answers with one. `oxygen_file` gives its address, for the user to open in the browser, and says so. That is a request to the client and not a wall: where nobody signs in, every REST route already answers any program that reaches Oxygen, a client's shell included, whether MCP is on or not. What stands behind a login proxy it cannot reach, and the MCP-only service has no such route: there the address is the web app's own.

## 4. The tools

The list is fixed: it does not grow with the router, so a client's prompt stays small and cached. There are nine; all but `oxygen_write`, `oxygen_danger` and `oxygen_file` are annotated `readOnlyHint`. A client shows its user a tool's title and input when it asks for permission, so the titles are plain words, and `oxygen_write`, `oxygen_preview` and `oxygen_danger` begin with `what`, required: what the user gets, in one sentence of the client's.

| Tool | Input | Answer |
|---|---|---|
| `oxygen_events` | `event?`, `query?` | The instance, what the connection may do, the events, or those with the query in their name or date. With `event`, also the caller's capabilities in it, whether its courses are released and whether edits need a confirmation (section 6.3) |
| `oxygen_find` | `query?`, `area?`, `limit` (20) | Operations that match, one line each with risk and data class; the areas when neither is given or nothing matched |
| `oxygen_describe` | `ops` or `area` | Per operation what it does and the JSON Schema of its input |
| `oxygen_read` | `event?`, `calls` (1 to 20) | One answer per call, in order |
| `oxygen_render` | `event`, `sheet`, `variant?`, `region?`, `dpi?` | A picture of a printed map, and what it shows |
| `oxygen_write` | `what`, `event?`, `calls` (1 to 50), `validateOnly` (false) | How many edits were applied, failed and not run, and one answer per call (section 6) |
| `oxygen_preview` | `what`, `event?`, `calls` (1 to 50) | What a deletion or another confirmed step would change, a code, and on a signed-in connection the address where the user approves it (section 6.6). Runs nothing, so a client need not ask before it |
| `oxygen_danger` | `what`, `event?`, `calls` (1 to 50), `confirm?` | With the code, as `oxygen_write`; without it, as `oxygen_preview` (section 6.6) |
| `oxygen_file` | `event`, and `upload: { purpose, names }` or `link: { file, … }` | An address per file to send, or the address of a file to fetch (section 4.7) |

The server's `instructions` say in under 4,096 characters how to work and what the domain's words and units mean. A tool's name, input and order are part of the interface: changing one is a change to this section.

`oxygen_describe` shows the schema shortened: without the bounds every whole number has, and in one over 5,000 characters a part that repeats stands once, under `$defs`. It adds `baseVersionRequired` where the schema has a version as optional and section 6.2 does not.

### 4.1 `oxygen_read`

A call is `{ op, input?, event?, fields?, limit?, offset? }`. It runs queries of risk `read` only. A call that fails has `error` in its place and the rest still run; the tool result is an error only when every call failed. `fields` are dot paths, and a list on the way is mapped through (`"controls.code"`). `limit` and `offset` page an answer that is a list, which then also carries `total`.

### 4.2 `oxygen_find`

Every word of the query is looked for in the operation's name (5 points), its summary (3) and its description (1), at the start of a word and without its plural ending; words such as "of" and "the" do not count. A word that few operations have counts up to twice as much as one that nearly all have, so "change the event's date" finds the date. Best first; among equals the reads, then by name. A query without a word matches nothing.

### 4.3 What is described

The reads of `event`, `course`, `control`, `courseMap`, `courseObject`, `pageObject` and `graphics`, with `clubTemplate.list`, `layout.classOverrides`, `permission.myCapabilities` and `permission.courseRelease`. The edits: create, clone (with its printed maps and objects, if asked), change and restore a course, its variations, number positions and overprint settings; create, change, check and restore a control; make, lay out, copy, order and delete printed maps; make, change and delete map objects and page objects, fit an image to a map's frame, and share them between maps; make setter maps and move controls between them; load a club template; add an image, and copy one to the club. List, make and compare restore points ([restore-points.md](restore-points.md)). With a confirmation: import a course file, go back to a restore point, delete a course, a control or an image, and save a club template.

The people of an event: classes with their course, fee and settings, one by one, many at once or from the club's class presets, and their order; runners, entered, changed one by one or many alike, set to Eventor's value, given back their rented card; clubs in the event and the club directory; the start draw; start list and results. Everything that names a runner is `personal`, the bulk edits too. A draw is previewed with `draw.preview` and saved with `draw.execute`, which takes the preview's seed and token and is confirmed: nothing brings the replaced start times back. Deleting a runner or a class is confirmed, and `class.deletePreview` says how many runners would be left in a class no list shows. A class preset belongs to the whole club, so adding, changing and deleting one is confirmed.

The race: a card's punches against its runner's course, with splits and what is missing; punches added, moved in time and removed by hand; a read-out's result saved, under the same guard as at a reader (`protected`, `needsConfirmation`); a finish time set by hand; cards given to runners; read-outs and punches out of readers' and units' memory, taken in and taken over; receipts; runners' GPS routes. All of it is `personal`, a card's number included. What a unit is (radio, AIR+, who stands where, that it was programmed) is an ordinary edit; the club's own units (`controlSeries`) are every event's, so their edits are confirmed. Claude programs no unit and reads no card: that needs the hardware.

What is outside the instance: Eventor, LiveResults and the service that radio punches come from. All of it that reaches out is `external` and goes through `oxygen_danger`: a search among the club's events in Eventor is answered at once, the rest is confirmed. `eventor.sync` runs twice, first with `dryRun` for what it would add, change and withdraw, then with the runners who may be withdrawn; the dry run is shown again with the code, and a code is void when Eventor's answer has changed meanwhile. An upload of start list or results says first how many runners it holds and to which event of which Eventor it goes, the real one or the test instance. The address of the punch service is `external` too, because the server fetches from it and stores what it answers. The register of runners and the entries to other events are read from what was fetched before, without asking Eventor. The key to Eventor can be removed but not set.

The maps: a map file sent in (section 6.7) becomes the event's map or goes to the club's library, a map of the library becomes the event's, and `mapImport.latestForEvent` or `status` says how far the import is. Putting another map under the courses is confirmed, and no restore point brings the old one back. A map of the library, its contour interval and its page templates belong to every event, so changing them is confirmed; `clubMap.usage` says how many events use a map, without naming who uploaded it, which `clubMap.list` does. The settings of height data and the clearing of stored files are for instance admins; `mapStorage.gcRun` has a dry run. Routes between controls, which climbs are counted along, GPS tracks on the map (their names, trim and splits, never their points) and the marks for controls put out and collected are ordinary edits. The corrections of a map and the review of its symbols stay with the app.

Events, rights and users: make an event, set its date, time zone, zero time, kind, card fee and on-site registration, and delete it. `event.create` and `event.delete` run without an event in the call; the second names it in its input (`eventField`), and `event.deletePreview` says what goes with it. The Swish number is confirmed, because people pay to it, and so are the date and the times, because an earlier date opens the courses. `event.purgeDeleted` erases all that `event.deleted` lists, for instance admins only. A role in an event is given and taken with `permission.grant` and `revoke`, both confirmed; groups of users and the users themselves are for instance admins. All that names a user is `personal`. An event that a venue's box holds is taken back with `lease.forceTakeover`; checking out and in is done on the box.

The snapshot (section 1.6) is the full list.

### 4.4 Errors

An error is `{ code, message, issues?, data? }`. Oxygen's own refusals keep tRPC's code and message; input that does not fit has `issues` with path and message; a stale `baseVersion` is a `CONFLICT` with the version the row has now in `data`, and which parts differ where the journal knows; a track on the map, which has no journal, says its version in the message (`TRACK_CHANGED`). Beside tRPC's codes there are `UNKNOWN_EVENT`, `UNKNOWN_OPERATION`, `NOT_OFFERED` (hidden, with the reason; pictures turned off), `NOT_A_READ`, `SCOPE`, `PERSONAL_DATA`, those of sections 6.4, 6.7 and 9, `BUSY` (a full picture queue, or no free database connection: come back later), `RATE_LIMIT` and `RENDER_FAILED`. A course's `CONFLICT` says its name now. An unexpected error is "Internal error": SQL, paths and stack traces stay in the server's log.

### 4.5 Long answers

The text of a tool result holds at most about 60,000 characters; a picture has its own limit (section 4.6). When several calls share it, the short answers get what they need and the long ones an equal share of the rest. A list that is too long is cut after a whole item, with `truncated`, `returned` and `total`; anything else is replaced by its outline (names, types, lengths), so that the caller can ask for `fields`; the outline is as deep as there is room for. A list of events or descriptions is cut the same way and says how to narrow it. An error names at most 20 issues, in at most 400 characters each.

### 4.6 `oxygen_render`

A picture of one printed map as it prints, or of a rectangle of its paper: `{ event, sheet, variant?, region?: { x, y, width, height }, dpi? }`. `sheet` is `seq` from `courseMap.list`; `region` is in millimetres from the paper's top left corner, y down, as a map's frame and page objects are. A map of a course with variations prints once per variant, so it needs `variant`; the refusal names the keys. The answer is an `image/png` and a text with `sheet`, `regionMm`, `dpi`, `widthPx`, `heightPx`, `bytes` and `notes`, which say what was lowered or cut.

It is the one tool that no procedure serves. The picture is binary, so its twin is the REST route `render.png` beside `maps.pdf`, and both answer the bytes of `renderSheetPicture`; limits, input bounds, queue and deadlines are in [course-print.md](../course-print.md) §8.8. The route checks `courses.view` in `assertRestAccess`, the tool runs `permission.myCapabilities` through the router and looks for the same right, so the course embargo holds for both.

### 4.7 `oxygen_file`

The second tool that no procedure serves. What it opens is transport: the web app sends an image or a course file inside its own call, an MCP client cannot, because a model would have to write every byte. The capability stays the procedure that takes the file, so the rule of section 1 holds.

`upload` opens a place for each of 1 to 50 `names` and answers `{ uploads: [{ file, name, put }], takes, maxBytes, expiresAt, next }`. `purpose` is `graphic` (SVG or PNG, 16 MB), `courses` (IOF XML, Purple Pen or OCAD, 30 MB) or `map` (OCAD or OpenOrienteering Mapper, 128 MB). It needs the `write` scope and `courses.edit`. Opening a place changes nothing in the event, so it needs no confirmation on race day; the edit that takes the file does.

`link` answers `{ url, for, note }` with the address the web app itself uses, once it has checked that the printed maps asked for exist:

- `{ file: "maps.pdf", maps? | courses? | classes? }`: for the user, never for the client (section 3.2). It needs `courses.view`.
- `{ file: "render.png", … }`, with the input of `oxygen_render`: the same picture, for the client's shell to save. It needs the `render` scope as well as `read`.

On a signed-in connection `render.png` is `NOT_OFFERED`, since the client could not open it; the PDF's address begins with `MCP_APP_URL`, and a place's with the origin of `MCP_PUBLIC_URL`. Otherwise an address begins with the host the client itself used: the first of `X-Forwarded-Host`, which the bundled nginx and the dev server set, or `Host`. It is `https` when the first of `X-Forwarded-Proto` says so; nginx passes on that of a proxy in front of it. A caller that sends another only misleads itself.

## 5. Settings

| Variable | Default | |
|---|---|---|
| `MCP_ENABLED` | on | `0` turns the endpoint off |
| `MCP_WRITES` | on | `off` leaves the reads |
| `MCP_LOG_DAYS` | 180 | How long the call log keeps a row (section 7) |
| `MCP_LOCAL_PEOPLE` | off | `1` lets a connection without a sign-in use operations about people |
| `MCP_ALLOWED_ORIGINS` | empty | Hostnames of web pages that may call the endpoint |
| `MCP_RENDER_MAX_DPI` | 300 | Lowers the resolution of pictures, for the tool and the route; `0` turns them off |
| `MCP_MAX_UPLOAD_MB` | 128 | The largest map file; the ways in for a larger one stay in the app |
| `MCP_PUBLIC_URL`, `MCP_APP_URL`, `MCP_ALLOWED_CIDRS` | | Section 8.1 |
| `MCP_REAPPROVE_DAYS` | 30 | How long an approval holds (section 9.2) |
| `MCP_OAUTH_CLIENT_HOSTS` | `claude.ai,claude.com` | Whose client documents are taken (section 9.1) |
| `DATABASE_POOL_WAIT_MS` | no limit | How long a call waits for a database connection. For a service with a small pool; past it the answer is `BUSY` |

How to connect a client is in the [guide](../guide/mcp.md).

## 6. Edits

`oxygen_write` runs mutations of risk `write` and nothing else; `NOT_A_WRITE` says what the operation is instead. A call is `{ op, input?, as?, fields? }`.

First everything that can be checked is checked, for every call: that the operation exists, is described, is a `write` and in the connection's scopes, its references, its versions, that its input has no field the operation does not take, and its input against the procedure's own schema. If one fails, nothing runs. An unknown field is refused, in `oxygen_read` too, because zod would drop it in silence and the answer would read as if it had counted. Then the edits run in order through the router's caller, each in the transaction the procedure makes for itself. The first that fails ends the batch. **A batch is not a transaction**: what ran before the failure stays, and the answer says so, with a `status` per call (`applied`, `failed`, `notRun`). The tool result is an error when any call failed.

`validateOnly` stops after the check: `valid`, `invalid`, or `unchecked` for a call with references, whose input has no value yet. It does not look at the caller's rights in the event or at what is there.

All calls of a batch are about one event.

### 6.1 References

`{ "$ref": "label.path" }`, an object with that one key, stands for a value from the answer of an earlier call in the batch, the one with `as: "label"`. It may stand anywhere in an input, is replaced before the input is checked, keeps its type, and reads the whole answer whatever `fields` picks. Nine new controls and the course through them are one batch. What a reference decides is checked once it has its value, right before the edit runs. A label that no earlier call has, or a path that leads nowhere, is `BAD_REFERENCE`.

### 6.2 Versions

The routers let a client leave out `baseVersion`, and then the last writer wins. An MCP client may not: where an input has a field `baseVersion` or `…BaseVersion`, at any depth, an edit without it is `BASE_VERSION_REQUIRED` with the missing paths. A field inside an optional part is asked for when the part is there, and one that only some forms of a part have (`layout.loadTemplate`: one map, or courses) when the input is that form. An operation without such a field checks no version, and refuses one that is sent along: `course.bulkUpdate`, `course.clone`, the restores, the event's settings, what works on many maps at once (`layout.autoSheets`, `layout.setterMaps`, the moves between setter maps, `layout.loadTemplate` onto courses, the `reorder`s), and the deletes of courses, controls, printed maps and images.

### 6.3 When an edit needs a confirmation

On the event's date at the venue, and while the event is checked out to another node (`confirmationReasons` in `race-day.ts`), edits need the user's confirmation. Test events are no exception. `oxygen_write` refuses with `NEEDS_CONFIRMATION`, and the same batch goes to `oxygen_danger`, which previews and confirms it as one. `oxygen_events` says beforehand, under `confirmEdits`. The lease guard comes first: while a venue box has the event, a batch with an operation of `raceProcedure` (nearly everything about courses and controls) is refused at once with `PRECONDITION_FAILED`, by both tools, so that nobody is asked about an edit that cannot run. What is left to confirm then is what the box does not own, such as the overprint settings and the printed maps.

### 6.4 Refusals

`WRITES_OFF`, `EVENT_LIMIT` (section 9.3), `CONNECTION_ENDED`, `NOT_A_WRITE`, `BASE_VERSION_REQUIRED`, `BAD_REFERENCE`, `NEEDS_CONFIRMATION`, `LOG_UNAVAILABLE` (section 7), `RESTORE_POINT_UNAVAILABLE` (section 6.8); from `oxygen_preview` and `oxygen_danger` also `NOT_DANGEROUS`, `NO_PREVIEW_NEEDED`, `ONE_AT_A_TIME`, `INPUT_TOO_LARGE`, `NOT_APPROVED`, `DENIED`, `CONFIRM_MISMATCH`, `CONFIRM_EXPIRED`, `CONFIRM_USED` and `CHANGED_SINCE_PREVIEW`.

### 6.5 Who made an edit

An edit runs as the connection's user, so the journal, presence and "changed by" name that person as for an edit in the app. That it came from an MCP client stands in the call log.

### 6.6 Confirmed operations

`oxygen_danger` runs one operation of risk `destructive`, `external` or `admin`, or, while edits need a confirmation (section 6.3), a batch of ordinary ones. An ordinary edit at any other time is `NOT_DANGEROUS`; a dangerous operation among others is `ONE_AT_A_TIME`.

A query of risk `external` or `admin`, or a dry run (`dryRun`, section 1.1), is answered by the first call, without a code: it changes nothing, and the client's prompt is the yes to asking Eventor. `limit` and `offset` page its answer as in `oxygen_read`. What follows is about the rest.

**The preview runs nothing.** `oxygen_preview`, or `oxygen_danger` without a code, checks the calls as `oxygen_write` does and answers `{ status: "preview", event, why, calls: [{ op, as?, summary, risk, affected?, truncated? }], confirm, expiresAt, next }`. `affected` is what the operation's `preview` reads (section 1.1): the course with its classes, or the courses that lose a control, as part of the sequence, start, finish or crossing point. An error of that read is the answer, since there is nothing to confirm. An ordinary edit has no `affected`: the client has just written what it changes, and `baseVersion` guards it where there is one.

**The run** is `oxygen_danger` with the same event and calls and `confirm`; `what` may differ. The code is random, holds for five minutes (fifteen where the user approves on a page) and works once. It is bound to who asked, the event, the calls with their inputs, and what `affected` showed: if that has changed meanwhile, `CHANGED_SINCE_PREVIEW`. A code is spent by the run it starts, also when that run fails.

The log keeps the code's hash, never the code. The preview's row has the input of its one call as any row does, or the names of the operations when there are several; what binds the code to the whole of it, and to what was shown, are hashes keyed by the code. The run's row names the preview's in `confirms_id`, which is unique: two runs with one code cannot both start.

**What this protects against.** The two steps stop a mistake and an edit on stale knowledge. They do not stop a client, or a model misled by text it read, that means to go on by itself: it holds the code. The gate that a person holds is the client's own prompt, and the tool asks for one on every call (`destructiveHint`, and `anthropic/requiresUserInteraction` in its `_meta`, which Claude Code follows even where the user has allowed tools for good). On a signed-in connection Oxygen asks the user itself:

#### Approval on a page

On a signed-in connection the code of a `destructive`, `external` or `admin` operation is worth nothing until the connection's own user has pressed Approve on a page of Oxygen, behind the login proxy. A batch of ordinary edits on race day keeps the client's prompt.

- The preview answers `approve`, the address of the page (`/api/connect/approve/<id>`), and the client gives it to the user. The id is no secret: anyone but that user gets a 404.
- The page shows, in the user's language, who asks, the event, what the operation does, what it affects, the whole input, and last the client's `what`, marked as its own words. Nothing of the input is left out or shortened; one over 10,000 characters is `INPUT_TOO_LARGE` instead. Of what is affected, a long list ends with how many more there are.
- Pressing Approve runs nothing. The client then sends the run; without a yes it is `NOT_APPROVED`, after a no `DENIED`, for good. Everything the code is bound to still holds, so a yes is for these calls, once, within the fifteen minutes.
- `mcp_approvals` has a row per question: what the page shows, the answer and when. What it shows may name people, so it is erased with the answer; a question nobody answered is deleted when it is over.

**Its limit.** A browser that the client drives itself, in the user's own signed-in profile, could press the button. The preview tells the client not to open the page, and Claude's apps do not have such a browser without the user's say.

### 6.7 Files

`{ "$file": "<id>" }`, an object with that one key, stands for a file's content in a field that the operation declares under `files` (section 1.1); `oxygen_describe` lists them with the kinds they take. The operation's input is unchanged: the content goes in as the text or base64 the web app would send, or as the hash of a map file, right before the operation runs. Small content can also be written into the field as it is, but not a map's hash, which would take a map past what binds a file to its event, its hour and its one use (`BAD_FILE`).

A file comes in by `PUT /api/mcp/files/up/<token>`, whose address `oxygen_file` gave:

| | |
|---|---|
| The address is the credential | 256 random bits. The database has only a hash of it, and neither the API's log nor nginx's keeps the address. It takes one file, within ten minutes. The `file` id that the calls and the log carry opens nothing |
| `201` | `{ file, type, bytes, sha256 }` |
| `404`, `409` | No such place, or its time is over; a file is there already |
| `413`, `415` | Too large; not of the purpose's kinds, told from the content and not from its name. Neither uses the place up |
| `403` | A web page sent it (section 2). Where MCP is off the address is a `404` like the endpoint |

**A map file** (`purpose` `map`) is put where the web app's upload puts it: in `map_sources` by its content, with a `map_uploads` row in the name of who asked for the place ([map-storage.md](../map-storage.md) §5). The hash goes into the call, and the rule there about who may use a file holds. It comes whole, in one request of at most 128 MB, not in pieces.

Nothing can be read back. The file waits an hour in `mcp_uploads`, bound to the event and to who asked for its place; an edit takes it before it runs, so a call that is sent twice cannot use it twice, and its bytes go when the edit has succeeded. A read (`course.previewImport`), a preview, a refusal or an edit that fails leaves it. Rows whose time is over are deleted when the next place is opened and by the import engine's tick. An event has at most 100 at a time.

The files of a batch are checked with everything else before it runs (section 6): `BAD_FILE` (none of theirs in this event, over, not a kind the field takes, a field that takes none, or the same file for two edits), `FILE_NOT_UPLOADED`, `FILE_USED`, and `FILE_LIMIT` from `oxygen_file`. Whether an image or a course file is a good one is said by the operation, in its own words.

### 6.8 A restore point first

Before the first edit of a session, a large batch or a destructive operation, a restore point of the event's course setting and layout is made, and the answer names it in `restorePoint`. When it is due and what it holds is in [restore-points.md](restore-points.md) §2.4. A client goes back to one with `restorePoint.restore` in `oxygen_danger`. That is what lets an instance whose data matters run with `MCP_WRITES` on.

## 7. The call log

`mcp_calls` has a row per operation that `oxygen_read`, `oxygen_write` or `oxygen_danger` ran or refused, a row per preview, and a row per call of the other tools. The steps of a sign-in have one each (`auth`: approved, denied, connected, refreshed, reuse, changed, revoked, paused, resumed), with the caller's address in `remote_addr`; no token or code is in any row. On a signed-in connection `grant_id` names it. A `PUT` to a place that exists has one too, as `file.put`, with the file's id, kind, size and hash, or why it was refused. A call that was not run because of another has none, nor has one that `validateOnly` found in order; a batch refused as a whole has one row. A row holds when, who, which client (its own name, or the start of the `User-Agent` for a 2025 client), tool, operation, event, risk, the input, the outcome (`ok`, `error`, `refused`, `preview`), the error's code and how long it took. An answer or an error's message is never stored.

- **An edit is logged before it runs** as `started`, and completed after. If the row cannot be written, the edit does not run (`LOG_UNAVAILABLE`). A row still `started` is an edit whose end was not recorded: the process died, or the database did not take the outcome. Look at what it was about to see whether it was made. A read is answered whether or not it can be logged.
- **The input** is kept when it is small: strings over 256 characters and file contents become their length, and one over 4,096 characters becomes its outline. Of an operation marked `personal` only the outline is kept, of one marked `secret` nothing. `args_digest` is a hash of the whole input, for unmarked operations only.
- **`token_first` and `token_last`** are the first and last version token the edit minted, so `mcpWriteOf` leads from a row's `version` to the call that wrote it. A version another client minted in that moment, in the same event, lies in the span as well.
- **`restore_point_id`** is the point that was made, or found, before the batch. It may be gone: the log is kept longer.
- Rows older than `MCP_LOG_DAYS` are deleted, at most once a day, when a read is logged.
- The event is there by its nameId, without a foreign key, so the log outlives the event. It is not in an event's backup file.

## 8. The MCP-only service

An instance behind a login proxy cannot be reached by Claude's hosted apps: they call from Anthropic's servers, which cannot sign in there. So a second service runs from the same image, on an address of its own without the proxy, and serves nothing but MCP. This is the one part of Oxygen that answers the internet.

### 8.1 The profile

`MCP_ONLY=1` makes the process that service. `buildServer(profile)` in `packages/api/src/server.ts` registers what it answers and nothing else: no tRPC, no REST routes, no web bundle (the image's `WEB_DIST_DIR` is ignored), no CORS, no venue forwarder. Nothing is filtered: a path that was never registered is a 404. No engine and no background supervisor is started; only the node clock is seeded, since an edit mints version stamps.

It does not start where that would open something else: `AUTH_MODE` other than `proxy`, `NODE_ROLE=venue`, or an address that is missing or not HTTPS. HTTP is taken for this machine itself (`localhost`, `127.0.0.1`), for tests and a local trial.

| Setting | |
|---|---|
| `MCP_PUBLIC_URL` | The MCP address exactly as typed into Claude: `https://<host>/api/mcp` |
| `MCP_APP_URL` | The web app's own address, behind the login proxy: `https://<host>` |
| `MCP_ALLOWED_CIDRS` | Who may call: address ranges, separated by commas; `any` for everybody. Unset: the ranges Claude's hosted apps call from |

While the database is behind the image's migrations, for the minutes of a deploy, every route but `/health` answers `503`.

The program is `dist/mcp-only.js`, which sets `MCP_ONLY` and starts the server. That it is a program of its own matters when somebody goes back to an older version: an image from before MCP does not have it and does not start, where it would ignore the variable and put the whole app on an address without a login.

What an edit sets off runs in this process when it is the one that was asked: the import of a map, climbs, automatic routes. On Cloud Run it has little CPU between requests, so the main service, whose engines look for waiting work, may be the one that finishes it.

### 8.2 What it answers

| Route | |
|---|---|
| `POST`, `GET`, `DELETE /api/mcp` | The endpoint (the last two are `405`) |
| `PUT /api/mcp/files/up/:token` | A file (section 6.7) |
| `GET /.well-known/oauth-protected-resource`, also with `/api/mcp` behind it; `GET /.well-known/oauth-authorization-server` | Where the sign-in is (section 9.1) |
| `POST /api/mcp/oauth/token`, `/revoke` | Tokens (section 9.2) |
| `GET /health` | `{ "status": "ok" }` |

`mcp-exposure.test.ts` holds the list, and that every route of the full server is a 404 here. The approval page is not among them: it is on the web app's address only.

### 8.3 The filter and the count

`public-guard.ts` looks at the caller's address: the last entry of `X-Forwarded-For`, which the platform writes behind whatever the caller wrote there itself. It is a filter against noise, since the platform does not document that header for a service reached directly. The lock is the token. A `PUT` of a file passes no filter, because a client's shell is not where the client's service is; its address is the credential.

| Counted per minute | At most |
|---|---|
| Calls without a right to be here, per address: no or a wrong token, code or upload address | 30 |
| Calls of a connection | 120 |
| Pictures of a connection | 10 |
| Token pairs of a connection | 10 |

A connection also sends at most 60 files and 300 MB an hour. Over a limit the answer is `429` with `Retry-After`, or `RATE_LIMIT` and `FILE_LIMIT` in a tool's answer. The counts are held in memory, one instance serves the address, and a restart forgets them.

A failed call is counted after its token was looked up and not before: Claude's hosted apps share a few addresses, and a stranger there must not be able to lock the others out.

## 9. Connections

A user lets a client in once, in the browser, and can end it at any time. Oxygen is its own OAuth 2.1 authorization server. No secret is ever shown to be copied.

### 9.1 Finding the sign-in, and who asks

A call without a token gets `401` with `WWW-Authenticate`, which names the resource metadata; that names Oxygen's own origin as the authorization server; its metadata names the approval page on `MCP_APP_URL` and the token endpoint here. Both documents are written out in `mcp/oauth/routes.ts`.

A client names itself by the address of a document about itself (Client ID Metadata Document). There is no registration and no list of clients. When a signed-in user opens the approval page, Oxygen fetches the document (`connect/client-document.ts`): only over HTTPS, only from a host in `MCP_OAUTH_CLIENT_HOSTS`, without following a redirect, at most 5 seconds and 64 kB, kept for an hour. Its `client_id` must be its own address. The redirect address must be one the document has, character by character, on a listed host; for a program on the user's own computer (`http://localhost` or `127.0.0.1`) the port is not compared, since it takes another one every time. Where Oxygen itself runs on this machine (`MCP_APP_URL` is a loopback address) a listed loopback host may be a client too, for trials and tests.

`resource` may be left out: there is one address here to ask for. One that is sent must be `MCP_PUBLIC_URL`.

### 9.2 Tokens

All are 256 random bits with a prefix (`oxa_`, `oxr_`, `oxc_`), and the database has only their hash. They are not signed: every call reads the connection anyway, and the service then holds no key.

| | Holds | |
|---|---|---|
| Code | 1 minute | For one exchange, with PKCE (`S256`), the same client, redirect and resource. Brought twice it ends the connection |
| Access token | 1 hour | |
| Refresh token | 30 days, and never past the approval | Gives a new pair and is used up. Brought again within 30 seconds, when an answer got lost, it gives another pair, and the refresh token that is used first ends the others; their access tokens run out within the hour. Later than that two hold it: the connection ends |
| Approval | `MCP_REAPPROVE_DAYS` | Computed from when it was given. Then its user signs in again |

An exchange runs under a lock on its connection, with the answer's content read inside the same transaction: a pair is not stored that its client never hears of, and a refusal because connections are paused spends nothing. Revoking takes a live token of either kind and ends the connection; it answers `200` whatever it was given. Tokens a day past their time are deleted.

### 9.3 What a connection may do

It can never do more than its user, and is less wherever its user ticked less:

- **Scopes**: `read` always, `write`, `render`, `people`, `danger`, `admin` (section 3.1).
- **Admin**: without the `admin` scope an instance admin counts as a member, so the connection works in the events where they have a role.
- **Events**: all of its user's, those to come too, or some. For a connection limited to some the others do not exist (`UNKNOWN_EVENT`, in the same words as for one that never was). It may read what the club shares and not change it (`EVENT_LIMIT`; `FORBIDDEN` where a procedure of one event also writes to the club's library: `assertMayChangeShared` in `trpc.ts`; `eventor.sync` runs and leaves the club directory as it is. **A new procedure that does so calls it.**). When its last event is deleted it has none, not all.

A map file, a confirmation code and a session's restore point belong to the connection that made them.

### 9.4 The approval page

`/api/connect/consent`, on the full server only, behind the login proxy; its user is the one the web app has. It is made by the server without a script, in Swedish or English by the browser's language. It shows the host the client's document came from, its name as its own word, where the approval goes, the account, the address and until when. `people`, `danger` and `admin` are not ticked at first; after that the page begins with what the user chose last. The client's request only narrows what is ticked. What the user has no right to is dropped.

Nobody is sent anywhere before the client and its redirect address are found right; until then an error is a page. The form is sealed: a HMAC over the user and every value shown, keyed by a cookie (`HttpOnly`, `SameSite=Strict`), and `Origin` must be `MCP_APP_URL`. The page cannot be framed. The connection is stored when it is approved and lives from the exchange of its code; one that is never exchanged is deleted after a day.

Everyone who may use Oxygen may connect, or instance admins only: a setting (section 9.5). It is asked again at every exchange and call.

### 9.5 Connected apps

Settings → Connected apps (`routers/connectedApps.ts`): the address to give to a client; the user's connections with scopes, events, last use and until when; change, end, and what each did (section 7). An instance admin sees everybody's and may end them, not change them, chooses who may connect, and can **pause**: then nobody gets in and no token is given out, within ten seconds, and the connections are there again afterwards. None of it can be reached over MCP, so no connection can widen itself.

### 9.6 What could go wrong, and what holds it

The verdict of the security review (Q6e, 30 December 2026: two reviews with clean context, the second on the whole after the fixes of the first; nothing that opens Oxygen to a stranger; every finding fixed or decided):

| Threat | What holds it | Where |
|---|---|---|
| A stolen access token | One hour; the connection's scopes and events; ended by hand, by pausing or with its user | `mcp/oauth/grants.ts` |
| A stolen refresh token | Rotation: the second to use it ends the connection, and the log has `reuse` | `mcp/oauth/exchange.ts` |
| An intercepted code | PKCE, one minute, once; bound to client and redirect | `exchange.ts` |
| A forged identity header at the open address | No code path there reads one; there is no context for it to reach | `mcp/context.ts`, `mcp-exposure.test.ts` |
| Another site approving in the user's name | Sealed form, `SameSite=Strict`, `Origin` | `connect/page.ts` |
| Framing | `frame-ancestors 'none'` on the pages, `'self'` on the web app, whose Settings can widen a connection | `connect/page.ts`, `securityHeaders.ts`, `docker/nginx*.conf` |
| A hostile client document, or Oxygen made to fetch something inside | Listed hosts, HTTPS, no redirects, limits; its name is plain text and called its own word | `connect/client-document.ts` |
| An approval sent to somebody else | Redirect compared with the document; the page says where it goes; it asks to go on only if you have just begun | `client-document.ts`, `consent.ts` |
| A removed or deactivated user | Read with every call, and before every edit of a batch | `mcp/oauth/grants.ts` |
| A caller that does not stop | The filter, the counts, the limits of body, answer, pool and queue | section 8.3 |
| A leaked log | No token, code or upload address in Oxygen's log, nginx's or the call log. The platform's own request log leaves out upload addresses by a filter that `provision.sh` sets | `requestForLog`, `scripts/gcp/provision.sh` |
| A model misled by text it read | It has what the connection has: the scopes ticked, restore points, the approval page. It can still read all that its user let it read, and make ordinary edits | section 6.6 |
| An older image at the open address | It does not start | section 8.1 |

What remains is known: whoever controls the user's browser session controls the approvals, and what Claude has read has left Oxygen.

## Tests

| What | Where |
|---|---|
| Declarations, field descriptions, loose parts, the hash | `packages/api/src/__tests__/mcp-meta.test.ts`, `mcp-schema.test.ts` |
| The registry on a small router: alias, optional root, every kind of problem | `mcp-registry.test.ts` |
| The rule on Oxygen's own router: nothing undeclared, snapshot | `mcp-surface.test.ts` |
| Peer and self-deciding procedures are hidden, admin operations say `admin` | `router-auth-sweep.test.ts` |
| When it is on; search; errors; paging and trimming | `mcp-config.test.ts`, `mcp-find.test.ts`, `mcp-errors.test.ts`, `mcp-trim.test.ts` |
| What the tools refuse, `NOT_A_READ` among it; answers within the limit | `mcp-tools.test.ts` |
| The endpoint with the SDK's own client in both protocol forms; body limit, `Origin`, off | `mcp-http.test.ts` |
| Reads against a database: same answers as the router, forged headers, embargo, refusals, no person in an answer that is not marked `personal` | `integration/mcp-read.test.ts` |
| References, versions, race day, what the log keeps | `mcp-refs.test.ts`, `mcp-base-version.test.ts`, `mcp-race-day.test.ts`, `mcp-log.test.ts` |
| Edits against a database: a batch with references, where it stops, every refusal, event date, attribution, the log | `integration/mcp-write.test.ts` |
| Previews and codes: once, for the same calls and person, unchanged, in time; race day | `integration/mcp-danger.test.ts` |
| Restore points: what one holds, going back, every refusal; over MCP | `integration/restore-point.test.ts`, `integration/mcp-danger.test.ts` |
| Printed maps, map objects, page objects, setter maps, images and templates: each edit made from what a read answered | `integration/mcp-layout.test.ts` |
| The profile and what it refuses to start with; its routes, and none of the others; the filter and the counts | `server-profile.test.ts`, `mcp-only.test.ts`, `mcp-exposure.test.ts`, `mcp-public-guard.test.ts` |
| Connections: tokens, forged headers, scopes, events, an ending in the middle of a batch, no other event's data in any read | `integration/mcp-connection.test.ts` |
| Codes and refresh tokens: twice, at the same moment, late, over; revoking; pausing | `mcp-oauth.test.ts`, `integration/mcp-oauth.test.ts` |
| The client's document and redirect; the approval page and Connected apps | `connect-client-document.test.ts`, `integration/mcp-consent.test.ts` |
| Approval on a page: the whole input, one yes, a no, somebody else | `integration/mcp-approve.test.ts` |
| Sign-in in a browser, a call with the token, the end of the connection | `e2e/mcp.spec.ts` |
| The deploy scripts: a second service only when asked for, its settings, what stops before anything is changed | `scripts/__tests__/gcp-deploy.test.mjs` |
| The server's log without the address of a place | `request-log.test.ts` |
| What a file is by its content, files in an input, tokens; `PUT` with a wrong address, from a web page, when MCP is off | `mcp-files.test.ts`, `mcp-http.test.ts` |
| Classes, runners, clubs, the draw and the lists: from presets to results, a stale draw, club presets, a connection without personal data, the event's date | `integration/mcp-people.test.ts` |
| Read-outs, punches by hand, finishes, memories, the club's units, GPS routes; what is asked before a result is replaced | `integration/mcp-race.test.ts` |
| Eventor (search, import, sync, upload), live results and radio punches, with what is outside mocked: nothing is sent before the yes | `integration/mcp-outside.test.ts` |
| A map file from the shell to the event's map and to the library, club maps and templates, height data, leg routes, map tracks, field marks | `integration/mcp-maps.test.ts` |
| An event from its making to its erasing; users, groups and roles; an event held by a venue's box | `integration/mcp-admin.test.ts` |
| Files against a database: 24 images and their objects in one batch, two at the same moment, every refusal, time, limit, trail; a course import from preview to confirmation; addresses out | `integration/mcp-files.test.ts` |
| `oxygen_render` and its route: the same bytes, refusals, a full queue, embargo and headers | `integration/render-picture.test.ts` |

## Pending

| Part | Row |
|---|---|
| A map file over 32 MB on Cloud Run, whose requests end there: in pieces, or straight to storage. Until then the user uploads it in the app | not planned |
| Claude in the editor's list of who is there (presence is per course and per page; many operations name neither) | not planned |
| The first run on prod: the checks in [docs/ops/mcp.md](../ops/mcp.md) | Q6g |
| A venue box as an MCP server | Q11 (deferred) |

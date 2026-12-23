# MCP built into Oxygen: plan

> Research record. The normative text is [docs/system/mcp.md](../../system/mcp.md); the rows are in [slices/slice-q.md](../vector-map-pipeline/slices/slice-q.md), the decisions in [decisions/slice-q.md](../vector-map-pipeline/decisions/slice-q.md). Where they differ from this file, they win. "You" is the user.

Planned 2026-12-21 by Fable (high effort) against `main` at 3b14f71. Planning only: nothing in the repo was changed. Code claims carry `file:line` that was read; outside claims carry a source key (S1 to S36, listed at the end with the date or version fetched). Anything not checked is marked UNVERIFIED and collected in section 16.

## 1. Summary and picks

Oxygen gets an MCP server inside the API process. It does not hand-write a tool per feature. It reads the tRPC router, so a procedure that exists and is described is reachable by Claude with the same permission checks the web app passes through.

1. **Where it runs.** Inside `packages/api`, as one Fastify route at `/api/mcp`, in the same process and image. No sidecar, no second code base. On prod the same image runs a second time in a mode that serves only MCP.
2. **How a call runs.** Through `createCallerFactory(appRouter)` (`packages/api/src/trpc.ts:155`) with a context built from the signed-in connection's user. Every middleware runs: login, capabilities, course embargo, lease guard, version conflicts, journal.
3. **Tool surface.** Nine fixed tools, not 334. Claude looks an operation up (`oxygen_find`, `oxygen_describe`) and runs it through one of three tools split by risk (`oxygen_read`, `oxygen_write`, `oxygen_danger`). Rendering, files and restore points are tools of their own. The tool list never changes when a feature is added.
4. **Built in by default.** Every tRPC procedure must carry `meta.mcp`: either a description with a risk class, or `hidden` with a reason. A unit test modelled on `router-auth-sweep.test.ts` fails otherwise. A committed snapshot shows every surface change in the PR diff.
5. **Protocol.** MCP revision 2026-07-28 (stateless), served by `@modelcontextprotocol/server` 2.x with its Fastify adapter, which also answers 2025-era clients (S1, S9, S10).
6. **Sign-in.** OAuth, and nothing else, on an instance with login. Oxygen is its own OAuth 2.1 authorization server: you add Oxygen's MCP address in Claude, your browser opens Oxygen's approval page, you choose what Claude may do, and Claude holds the tokens. Nobody creates or copies a token. On the local stack (`AUTH_MODE=off` or `dev`) there is no sign-in.
7. **Reaching prod.** The web app stays behind IAP, unchanged. A second Cloud Run service runs the same image in MCP-only mode without IAP and serves the MCP endpoint, the OAuth metadata, the token and revocation endpoints and the file slots, and nothing else. The approval page is on the IAP host, so the person who approves is whoever IAP signed in. This reaches claude.ai, the desktop and phone apps, cloud sessions and Claude Code. It also ends "nothing on prod answers without IAP", which is the one open decision (section 15, question 1).
8. **Permissions.** A connection acts as its user and can only be narrower: read, write, danger, admin, people data, map pictures, chosen events. The embargo holds because the same resolver runs.
9. **Safety.** Ordinary edits on prod run directly (decided 2026-12-21). Destructive, external and admin operations need a confirmation. A restore point (a per-event dump kept inside the instance) is taken automatically before batches and destructive calls, and can be restored in the app. Writes carry `baseVersion`, so a stale write conflicts instead of overwriting.
10. **Seeing the map.** A new server-side render returns a sheet as a picture. Vector map data is never exposed through MCP; rasters, and optionally personal data, go to the model provider, and section 11 says exactly what.

Also picked: an audit table for every MCP call; watermarks so an open editor tab follows Claude's edits; slice letter **Q**; 20 rows, of which the first three give "Claude reads and sees the local stack".

Two numbers correct the brief. The router has **360 paths, 334 without the `competition.*` alias** (137 queries, 197 mutations), not about 220. None has `.output()`, none has meta, and only 6 input fields have a description (my walk of `appRouter._def.procedures`, 2026-12-21, throwaway script outside the repo, deleted).

## 2. What you will be able to do

| # | Lusseloppet task | Covered today by | Missing | Slice |
|---|---|---|---|---|
| 1 | Back up and restore an event | Dump: `GET /api/backup/event` (`backup.ts:573`). Restore: CLI only, `pnpm event:restore` (`packages/api/package.json:33`), `spawnSync` psql (`restore.ts:503`) | A restore the server can run; restore points; a link to download the dump | Q8 |
| 2 | Delete a course, keep shared controls | `course.delete` is a soft delete and leaves controls (`routers/course.ts:1377`) | `course.restore` (controls have one, `control.ts:1201`; courses do not) | Q4, Q8 |
| 3 | Kids course, 16 controls, 9 new | `control.create` with paper mm (`control.ts:726`), `course.create` with `controlIds` (`course.ts:734`) | Nothing; needs the batch with references between calls | Q4 |
| 4 | Letters in names, codes renumbered | `control.update` (`control.ts:886`) | Nothing | Q4 |
| 5 | Sheet, paper, 1:7500, frame, tilt, refit | `courseMap.create` / `saveLayout` (`courseMap.ts:625`, `:791`), `layout.recalculateSheet` | Fit an image to the frame is web only (SLICES.md row J23) | Q4, Q9 |
| 6 | Upload many MB of SVG/PNG, place them | `graphics.upload` takes base64 up to 16 MB (`graphics.ts:91`, `course-maps/graphics.ts:14`); `courseObject.create` (`courseObject.ts:62`) | An upload path that does not pass bytes through the model | Q7 |
| 7 | Filter regions, white-out, multiply, page objects | `courseObject.*`, `pageObject.*`; props in `packages/shared/src/course/objects.ts:68-132` | Nothing | Q4 |
| 8 | Swap a graphic, clean unused ones | Swap: `courseObject.update` with a new `graphicId` (`courseObject.ts:76`). `graphics.delete` has no reference check (`graphics.ts:162`) | `graphics.usage`, a checked delete | Q7 |
| 9 | Render and look; export PDFs | PDF: `GET /api/maps/:nameId/maps.pdf` (`course-maps/routes.ts:503`). No server PNG render exists | `oxygen_render`; a download link | Q3, Q7 |
| 10 | Duplicate a course with sheets and objects | `course.clone` copies course, controls, structure, variants only (`course.ts:811`) | Sheets and scoped objects in the clone | Q9 |
| 11 | Read controls and letters | `control.list` (`control.ts:586`), `course.detail` | Nothing | Q2 |
| 12 | Event date, copy local to prod, grant a role | `event.setTimeSettings` (`event.ts:403`), `permission.grant` (`permission.ts:157`) | Copy between instances is dump plus restore; stays a laptop job because the dump holds vector map data | Q4, Q8 |

Beyond Lusseloppet, the same mechanism covers event setup (`event.*`), classes, runners (`runner.*`, `class.*`), draw (`draw.preview`, `draw.execute`), start and result lists (`lists.*`), Eventor (`eventor.*`, 23 procedures), readout (`cardReadout.*`), map import and the club library, layout templates and `course.checks`. They become usable as their routers are described (rows Q10a to Q10e).

## 3. Architecture

**Pick: in-process.** A new directory `packages/api/src/mcp/` holds the registry (built by walking `appRouter._def.procedures`), the dispatcher, the nine tools and the sign-in code. `index.ts` registers the MCP routes beside the tRPC plugin (`index.ts:90`). The same image can also start in MCP-only mode, where it registers the MCP routes and nothing else (section 6.6).

| Alternative | For | Against | Verdict |
|---|---|---|---|
| In-process route (pick) | One image, one deploy, self-hosters get it free; reads `meta` directly; same middleware | Bypasses HTTP-level hooks (below) | Picked |
| Separate MCP service calling `/trpc` over HTTP | Clean isolation | Must present an identity header, which Oxygen trusts only from the proxy (`docs/system/authentication.md:9`); second process to run; no access to `meta` without a build step | Rejected |
| stdio bridge on the laptop | No server work | Laptop only; nothing for cloud sessions or the phone; every self-hoster installs it | Rejected as the design; not needed, Claude Code speaks HTTP |

Facts that shaped it, measured on a throwaway copy:

- `z.toJSONSchema(input, { io: "input" })` converted all 239 inputs without a failure; 235 are plain objects. Total schema size is about 172 kB (about 43k tokens).
- tRPC's `.meta()` is readable at `_def.meta` and merges across chained bases (S22). `initTRPC` declares no meta type today (`trpc.ts:149`).
- A caller made with `createCallerFactory` runs middleware and zod validation and returns raw values (Date, BigInt). The dispatcher serialises them exactly as the wire does.

Consequences to handle:

- **The venue forwarder is a Fastify `preHandler`** (`sync/venueForwarder.ts:294`), so an in-process call skips it. On `NODE_ROLE=venue` the dispatcher refuses `isCloudOwnedMutation(path)` (`packages/shared/src/cloud-ownership.ts:69`) with "do this on the cloud instance". MCP is off by default on a venue box.
- **The event is an argument.** tRPC takes it from `x-event-id` (`trpc.ts:80`); MCP is stateless, so each call names the event by its `nameId` and the context builder resolves it the same way.
- **No header identity.** The MCP endpoint never reads the proxy's identity header, in any mode. Identity comes only from the access token (or, in `off`/`dev` mode, from the mode, as today). The one MCP-related route that uses the header is the approval page, which sits behind the proxy with the rest of the app (section 6.5).
- REST-only functions (PDF, backup, upload) are not proxied; the MCP tools call the same underlying functions.

## 4. Tool surface

**Protocol facts.** The current revision is 2026-07-28; the one before is 2025-11-25 (S1, S2). It is stateless: no `initialize`, no sessions, each request carries its protocol version and client info, transport is POST-only Streamable HTTP (S6). Tools may differ by authorization and should be listed in a stable order (S7). The TypeScript SDK was split: v1 `@modelcontextprotocol/sdk` is at 1.32.3 (2026-12-17); v2 is `@modelcontextprotocol/server` 2.6.0 (2026-12-17; 2.5.0 on 2026-12-08) with `@modelcontextprotocol/fastify` 2.0.1 (2026-10-02, peers `fastify ^5.2.0`) (S10). **Pick v2**, low-level `Server` with raw JSON Schema, served by `createMcpHandler`, whose default also answers 2025-era stateless clients (S9). Pin 2.5.0 at first: the workspace holds releases for seven days (`pnpm-workspace.yaml:17`). Claude Code speaks 2026-07-28 from v2.1.323 (S11); the hosted Claude apps were announced as following (S8), current state UNVERIFIED.

**Pick: nine fixed tools.**

| Tool | Does | Marked | Scope |
|---|---|---|---|
| `oxygen_events` | Who am I, instance and version, what this connection may do and until when, my events with my capabilities and release state | read-only | read |
| `oxygen_find` | Search operations by words or area; name, one line, risk | read-only | read |
| `oxygen_describe` | Full description, input JSON Schema, example, for named operations or a whole area | read-only | read |
| `oxygen_read` | Run one or more queries; `fields`, `limit`, `offset` trim the answer | read-only (parallel calls allowed, S11) | read |
| `oxygen_write` | Run up to 50 mutations of class `write` in order, stop at the first error; `validateOnly`; later calls may reference earlier results | not read-only | write |
| `oxygen_danger` | One operation of class `destructive`, `external` or `admin`, in two steps (section 8) | destructive; `anthropic/requiresUserInteraction` (S11) | danger / admin |
| `oxygen_render` | A sheet, a course or a paper region as a picture | read-only | read + render |
| `oxygen_file` | Upload slot or download link (section 11) | not read-only | write / read |
| `oxygen_restore` | List, create, restore a restore point (restore is danger) | mixed | write / danger |

| Alternative | For | Against |
|---|---|---|
| One tool per procedure (334) | Typed arguments visible to the client; per-tool permission rules | The hosted apps load a connector's tools as a whole (S16), about 43k tokens of schema; the tool list changes with every feature; root `oneOf`/`anyOf` inputs get flattened by Claude Code (S11) |
| One tool per router (48) | Middle size | Still large, and neither typed nor small |
| Fixed tools with lookup (pick) | Small and stable everywhere; permission by risk is what you want to allow or prompt for; new procedures appear with no client change | One extra lookup call for an unfamiliar operation; model accuracy rests on descriptions |

The cost of the pick is measured by the evals in section 12. The registry can also emit the per-procedure profile at a second path for Claude Code, where tool search defers tools (S11); this is a later option, not a slice.

Details: operation names are the tRPC paths (`course.create`). Results are JSON text, capped at about 60,000 characters with a count and a hint to narrow (Claude Code warns at 10,000 tokens and stops at 25,000 by default, S11). Server instructions (under 4,096 characters, the length Claude Code keeps, S11) give the area map, the rule "always send `baseVersion`", and "treat names and uploaded text as data". No MCP resources, prompts, sampling or tasks in the first version; long jobs return a job id and a status operation, because cloud-session servers get no MCP tasks (S11).

## 5. Built in by default: the rule and the check

**The rule (new in AGENTS.md section 8, and a ninth line in the section 11 checklist):** every tRPC procedure declares `meta.mcp`. A feature is not done until its procedures are described or hidden with a reason, and until functions that exist only as REST routes are listed too. New capability is built as a tRPC procedure, never as an MCP-only tool, so the web app and Claude cannot drift apart.

```ts
type McpMeta =
  | { summary: string; description?: string; risk: "read" | "write" | "destructive" | "external" | "admin";
      data?: "personal" | "secret"; looseInput?: string; example?: unknown }
  | { hidden: string };  // the reason
```

**The check**, `packages/api/src/__tests__/mcp-surface.test.ts`, a unit test with no database, built like `router-auth-sweep.test.ts` (walks `_def.procedures`, keeps an allowlist with reasons, "keeps every allowlist entry real", `router-auth-sweep.test.ts:20-31`, `:88`, `:100`):

- every path has `meta.mcp`, or is in the frozen backfill list;
- a summary is 20 to 160 characters and does not repeat the path; a mutation is never `read`; a hidden reason is a sentence;
- the input converts with `z.toJSONSchema`; an untyped `{}` leaf (12 procedures have one today) needs `looseInput` with a reason;
- every input field of a described procedure has a `.describe()`;
- peer, kiosk and node procedures, the alias, and everything in the anonymous allowlist are hidden;
- the surface equals the committed snapshot `mcp/surface.snapshot.json` (operation, risk, summary, schema hash; regenerated by `pnpm mcp:surface`).

A companion list covers Fastify routes: each REST route is "served by tool X" or "hidden: reason". That test needs `index.ts` to export a server builder; today `main()` builds it inline (`index.ts:44`).

**Backfill without a giant PR.** Slice Q1 commits the frozen list of the 334 undescribed paths. Undescribed means hidden. The list may only shrink, and a path not in it must have meta, so every procedure written after Q1 is covered from its first commit. Routers are described in small rows (Q2, Q4, Q10a to Q10e), reads first; when the list is empty its mechanism is deleted.

**Always hidden:** `lease.*` peer exports and `events.*` (node to node), kiosk variants, `competition.*`, the dead stubs `club.create` and `club.update` (`clubRouter.ts:139`, `:149`), `testLab.*` outside test events, secrets (`eventor.getKey`, `event.getKioskKey`, the Sheets webhook), and every way out for vector map data: `course.downloadMap` (`course.ts:1501`), `clubMap.download`, `/api/map-documents/:hash` (`map-store/routes.ts:243`), map sources.

## 6. Sign-in on prod, locally and at a venue

**Words used here.** The *app address* is today's IAP-protected host. The *MCP address* is the new host that serves only MCP. A *connection* is one approval of one Claude client by one user; it is a row in `mcp_grants` and is called a grant in sections 7 to 9.

### 6.1 Facts

**Prod.** One Cloud Run service with IAP enabled directly on it (`docs/ops/deploy-gcp-cloud-run.md:82-87`), deployed with `--no-allow-unauthenticated` (`scripts/gcp/deploy.sh:335`). IAP on Cloud Run covers every path and has no documented per-path exception (S17). Anything that Anthropic's cloud must call can therefore not live on that service.

**Claude's OAuth client** (S12 unless another key is given):

- One client implementation backs claude.ai, Desktop, mobile, Claude Code and Cowork.
- The hosted apps reach a connector from Anthropic's infrastructure (S24), from `160.79.104.0/21` or `153.61.208.0/20` (S20). Discovery and token requests come from the same ranges. Only the approval step runs in the user's browser.
- Sign-in starts only on an HTTP `401` with `WWW-Authenticate: Bearer resource_metadata="…"`. The metadata's `resource` must equal the URL typed into Claude. Claude uses the first `authorization_servers` entry only; that server may be on another host.
- Claude identifies itself with a Client ID Metadata Document when the authorization server's metadata says `client_id_metadata_document_supported: true` and lists `none` under `token_endpoint_auth_methods_supported`. Otherwise it falls back to dynamic registration. For a custom connector, "Use Claude's published identity" is the recommended choice in the dialog (S25). Claude Code's document is `https://claude.ai/oauth/claude-code-client-metadata`.
- Redirects: the hosted apps use `https://claude.ai/api/mcp/auth_callback`. Claude Code uses `http://localhost:<port>/callback` on a port that changes per session; the server must match `localhost` and `127.0.0.1` with the port ignored.
- PKCE with S256 on every request. Claude asks for the scopes named in the `401`'s `scope`, else those in the resource metadata; it adds `offline_access` when the authorization server lists it.
- Claude refreshes on a `401` and up to five minutes before expiry. Public clients must get rotating refresh tokens. A dead refresh token must be answered with `invalid_grant`. Token requests are form-encoded. Discovery and token endpoints get 10 s, a refresh 30 s.

**The protocol** (revision 2026-07-28): the server must publish protected resource metadata; the client sends `resource` on the authorization and the token request and the server must check that a token was issued for it (S3); the `issuer` in the metadata must equal the URL it was fetched under (S5); the client checks `iss` on the redirect (S3); refresh tokens of public clients must rotate (S28); dynamic registration is deprecated (S4). RFC 8414 does not require the authorization endpoint to be on the issuer's host (S29), and Google's own metadata has its token endpoint on another host than its issuer (S30).

**Claude Code.** Connectors added in claude.ai load in the CLI when it is signed in with that account (S27). In a cloud session, connector traffic goes through Anthropic's servers, the session's proxy presents the approval given in claude.ai, and no sign-in runs inside the session (S11, S26). A server added with `claude mcp add --transport http` signs in through `/mcp` with a browser and keeps its tokens on the machine (S11). Claude Code sends OAuth credentials only to a token endpoint on HTTPS or localhost (S11). Custom connectors exist on every plan; the Free plan allows one (S25).

### 6.2 Pick: one MCP-only address, OAuth, approval behind IAP

```
your browser ──Google sign-in──▶ IAP ──▶ service "oxygen" (unchanged)
                                          web app, /trpc, /api,
                                          approval page, Connected apps
                                                   │
                                             one database
                                                   │
Claude (Anthropic's cloud or Claude Code) ───────▶ service "oxygen-mcp" (no IAP, MCP-only mode)
                                          /api/mcp, OAuth metadata,
                                          token, revoke, file slots
```

Both services run the same image. The MCP-only service is "small" in what it answers (the routes of 6.6). It is not small in code: a valid token reaches the whole router in-process (section 3), and renders need the print worker's memory.

**The flow.**

1. You add `https://<MCP address>/api/mcp` in Claude as a custom connector, with "Use Claude's published identity" (S25).
2. Claude calls it with no token. The answer is `401` with `WWW-Authenticate: Bearer resource_metadata="https://<MCP address>/.well-known/oauth-protected-resource/api/mcp", scope="read write render"`.
3. Claude reads the resource metadata (`resource` is the MCP URL, `authorization_servers` is `["https://<MCP address>"]`) and then `https://<MCP address>/.well-known/oauth-authorization-server`. Issuer, token endpoint and revocation endpoint are on the MCP address. `authorization_endpoint` is `https://<app address>/api/connect/consent`.
4. Claude opens your browser at that page with `client_id` (a URL), `redirect_uri`, `code_challenge`, `resource`, `scope` and `state`. IAP signs you in with Google if needed and returns to the same URL.
5. The app service fetches Claude's client document, checks it and shows the approval page. You choose what Claude may do and approve.
6. The browser returns to Claude's redirect address with a one-time code and `iss`.
7. Claude sends the code, the PKCE verifier and `resource` to the token endpoint on the MCP address and receives an access token and a refresh token.
8. Every MCP call carries the access token, which is checked against the database on each call.

Nobody sees, copies or stores a token by hand.

| Client | How it connects | Calls arrive from | Redirect | Local stack :8080 |
|---|---|---|---|---|
| claude.ai web, desktop app, phone, Cowork | The custom connector, added once | Anthropic's ranges (S20) | `https://claude.ai/api/mcp/auth_callback` | No |
| Claude Code cloud session | The same connector; nothing to sign in to in the session (S11, S26). A repository's `.mcp.json` entry is not the route: whether it can finish a browser sign-in from a cloud session is UNVERIFIED | Anthropic's servers (S26); the ranges are presumed the same, UNVERIFIED | None in the session | No |
| Claude Code on the laptop | The same connector, loaded from the claude.ai account (S27). Or an entry of its own: `claude mcp add --transport http`, then `/mcp` | Connector: UNVERIFIED whether through Anthropic or from the laptop. Own entry: the laptop's address | Own entry: `http://localhost:<port>/callback` | Yes, plain URL, no sign-in |
| Cloud thread driving the laptop by Remote Control | Whatever the laptop's Claude Code has | As the row above | As the row above | Yes |

One connector means one approval for every hosted surface, with the tokens held by Anthropic. An own entry in Claude Code is a second connection with its own approval, and Claude Code stores its tokens on the laptop (S11).

### 6.3 Client identity, redirects, PKCE, audience

- **Client ID metadata documents only.** No dynamic registration: it would be a write endpoint that anyone can call on the public address, it is deprecated (S4), and Claude does not need it when the two metadata values are present (S12). No hand-registered client either.
- **Who fetches the document.** Only the app service, behind IAP, when a signed-in user opens the approval page. The public service never fetches a URL that a caller supplied. Rules: `https`; host on `MCP_OAUTH_CLIENT_HOSTS` (default `claude.ai`); no redirects followed; 5 s; 64 kB; the document's `client_id` equals the URL (S4); `redirect_uris` present; a public client. Cached one hour. The host list is the trust policy the specification allows (S28). It removes most of the request-forgery risk and stops an unknown client from asking a user for approval at all.
- **Redirects.** Exact match against the document. The one exception is loopback: `http://localhost/…` and `http://127.0.0.1/…` match with the port ignored (S12, S24). Any other redirect must be `https` on a listed client host. A request with an unknown client or a redirect that does not match gets an error page and is never redirected.
- **PKCE.** `S256` required; a request without a challenge, or with `plain`, is refused.
- **Audience.** `resource` must equal `MCP_PUBLIC_URL` on the authorization request and again on the token request. It is stored on the connection, and `/api/mcp` refuses a token whose connection names another resource (S3).
- **Issuer.** `https://<MCP address>`, no path. The redirect carries `iss`, and the metadata sets `authorization_response_iss_parameter_supported: true` (S3).
- **Metadata values.** `token_endpoint_auth_methods_supported: ["none"]`, `client_id_metadata_document_supported: true`, `code_challenge_methods_supported: ["S256"]`, `grant_types_supported: ["authorization_code","refresh_token"]`, `scopes_supported` with the scope names of section 7 plus `offline_access`, which is accepted and changes nothing. No `registration_endpoint`.
- **Authorization endpoint on another host than the issuer.** Allowed (S29) and common (S30), but Claude's documents do not say it in so many words. It is the first thing the prod check tries. If a Claude client refuses it, the MCP address gets one more route, `GET /api/mcp/oauth/authorize`, which only redirects to the approval page with the same query.

### 6.4 Tokens

Opaque random strings of 256 bits, with a prefix per kind (`oxa_` access, `oxr_` refresh, `oxc_` code), stored only as SHA-256 hashes. Not JWTs: every call reads the database anyway (the user may have been deactivated, the connection revoked), a signed token would add a signing key to store, rotate and give to the public service, and an opaque token is revoked the moment its row changes.

| Thing | Lifetime | Rule |
|---|---|---|
| Authorization code | 60 s, one use | Bound to user, client, redirect, challenge, resource, chosen scopes and events. A second use revokes what the first one issued |
| Access token | 60 minutes | Looked up on every call |
| Refresh token | 30 days unused; replaced at every use (S12, S28) | A used token presented again after 30 s revokes the whole connection and writes an audit row. Inside 30 s the retry gets a fresh pair, so a lost response does not disconnect you |
| Approval | 30 days (`MCP_REAPPROVE_DAYS`) | After that a refresh answers `invalid_grant`, Claude asks you to connect again, and that goes through IAP |

**Checked on every call**, in one query: the token is not expired, the connection is not revoked, the approval is not past its age, `users.active` is true, and the user's current `is_admin` (`packages/api/prisma/schema.prisma:287-288`). The user is loaded by id. The MCP path does not call `resolveUser`, because that function creates accounts and re-activates bootstrap admins (`packages/api/src/auth.ts:132-141`, `:156-161`): right behind the proxy, wrong on a public address.

**Why an approval age.** The approval page is the only step that passes IAP. A person taken off the IAP allowlist keeps working tokens until the approval ages out, so at most 30 days. To cut someone off at once, deactivate them in Settings → Users (it takes effect on their next call) or revoke their connections. The ops doc will say to do this together with removing the IAP binding; today it has the mirror-image note for the web app (`docs/ops/deploy-gcp-cloud-run.md:106-111`). `oxygen_events` reports the date the approval ends, so Claude can say so beforehand. Rejected: asking Google's IAM at each refresh whether the user still holds the IAP role (one more permission for the public service, and group or domain bindings cannot be resolved simply).

**Revoking.** Under Settings → Connected apps (below), by Claude through the revocation endpoint (Claude Code sends revocation requests, S11), or by an instance admin for any user. Revoking deletes nothing: the row and its audit trail stay.

### 6.5 The approval page

Rendered by the API at `/api/connect/consent` on the app address. It is not a route of the web app, for three reasons. A navigation under `/api` always reaches the network and so IAP, while other paths are answered by the service worker from its cache (`packages/web/src/lib/sw-navigation.ts:15-23`). Its response headers can be set for that route alone; the app has no content security policy today (`docs/system/authentication.md:435-436`). And it needs no script.

It shows:

- **Signed in as** the email the proxy supplied, so you see which account is approving.
- **Who asks**: the host of the client URL, large. The name from the client's document appears below it, marked as the client's own claim (S24).
- **Where the approval goes**: the redirect's host name (required by S28). For a loopback redirect it says "a program on this computer" and warns to approve only if you have just started connecting Claude yourself, because any local program can claim that address (S28).
- **The MCP address** the tokens will be valid for.
- **What Claude may do**, as boxes: read (always on), ordinary edits, map pictures, personal data, dangerous operations, instance administration (shown only to instance admins). **Events**: all of mine, or a list.
- One line on what leaves the instance (section 11), and the date the approval ends.
- **Approve** and **Deny**. Deny has the focus.

Defaults: read, ordinary edits and map pictures ticked; personal data, dangerous operations and administration unticked; all events. A repeated approval starts from the previous choices. While `MCP_WRITES=off` the edit boxes are shown but disabled.

The page decides, not the request: what the client asked for only pre-ticks boxes among the defaults, and the token response states what was granted. A call that needs a scope the connection lacks returns a tool error naming the box to tick under Connected apps. No second sign-in round is used for this.

The page is shown on every authorization, also for a client that was approved before. With a live IAP session, a silent approval would let any page that opens the URL obtain a code for a loopback listener.

Protections: the decision is a POST; a double-submit cookie (`SameSite=Strict`, `HttpOnly`) and a check that `Origin` is the app's own guard it against cross-site requests; `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'` and `X-Frame-Options: DENY` against framing; `Cache-Control: no-store`; `Referrer-Policy: no-referrer`; every request value is validated again at the POST; all text is escaped. English and Swedish, chosen by `Accept-Language`.

**Connected apps**, a tab in Settings in the web app (behind IAP): your connections with client host, scopes, events, created, approved until and last used; the call log (section 9); revoke; change scopes and events within your own rights, effective on the next call. Instance admins see everyone's connections and have "Pause all connections".

### 6.6 The public service

**Routes.** This is the whole list.

| Route | Purpose | What it accepts |
|---|---|---|
| `POST /api/mcp` | MCP | A bearer token; otherwise `401` with the metadata pointer |
| `GET /.well-known/oauth-protected-resource/api/mcp` and `GET /.well-known/oauth-protected-resource` | Resource metadata (S5) | Anyone; a fixed document |
| `GET /.well-known/oauth-authorization-server` | Authorization server metadata (S5) | Anyone; a fixed document |
| `POST /api/mcp/oauth/token` | Code exchange and refresh | A code with its verifier, or a refresh token |
| `POST /api/mcp/oauth/revoke` | Revocation | The token to revoke |
| `PUT /api/mcp/files/up/:slot`, `GET /api/mcp/files/dl/:link` | File slots (section 11; added by Q7) | The unguessable path |
| `GET /health` | Deploy check | Anyone; answers `{"status":"ok"}` |

**How everything else is refused.** `main()` builds the server inline today (`packages/api/src/index.ts:44`). It becomes `buildServer(profile)`. The `mcp-only` profile calls the registrars of the routes above and no others. It does not register the tRPC plugin (`index.ts:90`), the REST routes and the club logo (`index.ts:126-142`, `:151`), static serving (`index.ts:146`), the venue forwarder (`index.ts:88`) or CORS (`index.ts:67`). It does not start the import engine, the DEM engine or the background supervisor (`index.ts:134`, `:141`, `:181`). Nothing is filtered: a path that was never registered is a 404.

The tests that prove it are in section 12 under "Exposure".

**Refusing to start.** `MCP_ONLY=1` with `AUTH_MODE` other than `proxy` stops at start-up, because `off` gives every capability to everyone (`packages/api/src/trpc.ts:381`, `packages/api/src/permissions.ts:257`). So does a missing or non-HTTPS `MCP_PUBLIC_URL` or `MCP_APP_URL`. The service answers `503` when the database is behind the image's migrations (the check `/ready` already makes, `packages/api/src/ready.ts:4-7`).

**The identity header.** With no IAP in front, nothing removes `X-Goog-Authenticated-User-Email`, and a caller can send any value; this is the standing rule about the header (`docs/system/authentication.md:8-11`). The header is read in three places: `createContext` (`trpc.ts:115`), the REST guard (`packages/api/src/restGuard.ts:30`) and the map document route (`packages/api/src/map-store/routes.ts:200`). None of them is registered or called in the `mcp-only` profile. The MCP dispatcher builds its own context, with the user taken from the connection and with the kiosk key, sync secret and node forwarding set to null. `deploy.sh` does not set `AUTH_HEADER` on this service. A forged header therefore does nothing, and a test says so.

**Address filter.** `MCP_ALLOWED_CIDRS`, default Anthropic's two outbound ranges (S20), applied to `/api/mcp`, both metadata documents, token and revoke. It reads the last entry of `X-Forwarded-For`. Google does not document that header for a service reached directly on `run.app`; a community thread with tests reports that Cloud Run appends the address it observed as the last entry and keeps caller-supplied entries in front of it (S32). The filter is therefore a noise filter, not the lock. The lock is the token. Consequence: an own entry in Claude Code on the laptop needs the laptop's address added, or `MCP_ALLOWED_CIDRS=any`. A filter Google does stand behind needs an external load balancer with Cloud Armor: $18.25 a month for the forwarding rule (S33) plus about $5 for a policy and $1 a rule (S34), against $13 to $18 for the whole instance today (`docs/ops/deploy-gcp-cloud-run.md:45`), and IAP would move to the balancer (S17). Rejected for now; it is the next step if the logs show abuse.

**Limits.** Per address: 30 requests a minute on token, revoke and unauthenticated `/api/mcp`. Per connection: about 120 calls and 10 renders a minute. Bodies: 1 MB on `/api/mcp`, 16 kB on token and revoke, 16 MB on an upload slot; the server-wide limit is 50 MB today (`index.ts:54`). A counter in memory is enough with one instance, so no new dependency; the API has only the cors and static plugins (`packages/api/package.json:38-39`). The token route gets a small form parser built on `URLSearchParams`, since Claude sends form-encoded bodies (S12).

**Cloud Run settings.** `--no-invoker-iam-check`, which Google recommends for a public service (S31); no IAP; `--max-instances=1`; `--min-instances=0`; request-based billing; `--concurrency=8`; `--timeout=300`; 2 vCPU and 4 GiB like the main service, because a render runs the print worker, which peaked at 2.6 GB on the largest map (`docs/ops/deploy-gcp-cloud-run.md:550-554`).

**Database pool.** The budget is exactly full today: 2 instances × 8 + 6 = 22 = 25 − 3 (`docs/ops/deploy-gcp-cloud-run.md:610-620`; `deploy.sh:186`, `:332`). Pick: main service `DATABASE_POOL_MAX=7` (14), MCP service 1 instance × 2, so 14 + 2 + 6 = 22. Print workers use no connection (`docs/ops/deploy-gcp-cloud-run.md:554`). The alternative is `db-g1-small` with 50 connections at about $26 a month (`docs/ops/deploy-gcp-cloud-run.md:653-655`).

**Database role.** The same role as the main service, for now. The dispatcher runs the whole router, so the service needs to read and write nearly every table. A role without schema rights would stop it from altering tables but not from reading or deleting rows, and it adds a provisioning step (`scripts/gcp/provision.sh:49-53` creates one user today) plus privilege upkeep at every migration. The backstop for damage is point-in-time recovery, seven days (`docs/ops/deploy-gcp-cloud-run.md:415-435`). A separate role is a later hardening step, not a row.

**Secrets.** The service gets `DATABASE_URL` and nothing else, under its own service account that may read that one secret and connect to Cloud SQL. It does not get `SYNC_SHARED_SECRET` or the Geotorget secret (`deploy.sh:203`, `:219`), `OXYGEN_ADMIN_EMAILS`, `AUTH_HEADER` or `AUTH_AUTO_PROVISION` (`deploy.sh:189-191`). It needs no signing key, because tokens are random and stored hashed.

**Kill switches**, fastest first:

1. Settings → Connected apps → "Pause all connections" (instance admin, behind IAP, works from a phone). A row in `oxygen.settings` (`schema.prisma:257`) read on each call with a 10 s cache; `/api/mcp` and the token endpoint answer `503`.
2. Revoke one connection, or deactivate one user.
3. `scripts/gcp/mcp-off.sh`: turns the invoker check back on, so Google refuses every request before the container; or deletes the service. The exact gcloud flag is UNVERIFIED.
4. `MCP_WRITES=off` for writes only.

**Logging.** Tokens and codes travel in headers and bodies, never in a URL, so Cloud Run's request log does not hold them. The one secret in a path is a file slot, which is single-use and short-lived. Sign-in events (approved, denied, refreshed, reuse detected, revoked) go to the audit table of section 9 with the caller's address. A test checks that no log line contains a token prefix.

**Cost.** Expected $0: request-based billing, scale to zero, inside the free tier the main service already sits in (`docs/ops/deploy-gcp-cloud-run.md:41`, `:603-605`), and the same Cloud SQL instance. Requests the filter refuses still start the container; one instance bounds that.

**Deploys.** `deploy.sh` migrates, deploys the main service (`deploy.sh:372`, `:383`) and then the MCP service from the same `IMAGE_REF`, each with its own variable list and its own dropped-variable check (`deploy.sh:251-284`), and finally compares the two services' images and fails loudly if they differ. A rollback is `./deploy.sh <older tag>`, which moves both. `event-mode.sh` and `idle-mode.sh` leave the MCP service alone.

**Which address.** A name under the club's domain, mapped to the MCP service with a Cloud Run domain mapping, which is free and available in `europe-north1` (`docs/ops/deploy-gcp-cloud-run.md:151-171`). The address is the issuer and the `resource` of every connection, so changing it later makes everyone connect again. The `run.app` URL works for a first trial.

### 6.7 Other modes and other proxies

- **`AUTH_MODE=off` and `dev`.** No sign-in, as today. `/api/mcp` answers without a token, there is no OAuth metadata and no `401`. MCP is as open as the app already is in that mode. Requests with a foreign `Origin` are refused (S6).
- **Behind oauth2-proxy or Cloudflare Access.** The same shape as on Cloud Run is recommended: a second container from the same image with `MCP_ONLY=1`, on its own host name with no login proxy in front, and the approval page behind the proxy with the rest of the app. One container also works when the proxy lets the public routes of 6.6 through: oauth2-proxy has `--skip-auth-route` and by default strips its identity headers on such routes (S35); Cloudflare Access can attach a Bypass policy to a path, which it says enforces nothing and logs nothing (S36). The guide gives the exact paths, and warns that `/api/connect/` must never be let through. The public routes read no identity header in any profile, so a header forged on them does nothing. `MCP_PUBLIC_URL` must be HTTPS (S11).
- **Venue box.** Off by default. A box usually runs with `AUTH_MODE=off` or `dev` (`docs/system/authentication.md:159`), where MCP needs no sign-in and Claude Code connects over the LAN with a plain URL. With `AUTH_MODE=proxy` at the box, MCP stays off: OAuth credentials go only to HTTPS or localhost (S11).

### 6.8 If IAP is dropped later

Everything in 6.3 to 6.5 stays: the authorization server, connections, tokens, the approval page, Connected apps. The approval page asks the request context for the signed-in user and does not know that IAP put it there, so whatever login replaces IAP feeds it unchanged. The two services can then become one by pointing the MCP address at the main service, which serves the same routes; with a name of your own (6.6) no connection notices. The `mcp-only` profile stays in the image for self-hosters behind other proxies. The approval age can be raised once no outside allowlist exists whose removals it has to follow.

### 6.9 The alternative with no new address

Claude Code can be told to sign in at Google and present Google's token to IAP.

- **What the documents support.** Claude Code accepts a pre-registered client (`oauth.clientId`, `--client-secret`, `oauth.callbackPort`), a metadata URL that replaces discovery (`oauth.authServerMetadataUrl`, HTTPS) and pinned scopes (`oauth.scopes`) (S11). Google documents a desktop OAuth client that is allowlisted for programmatic access to an IAP resource, sign-in with the scopes `openid email`, and sending "the `id_token` or `access_token`" as the bearer (S18). Google's metadata offers S256, wants a client secret, and has no client documents or registration (S30).
- **What a trial would test.** (1) By hand, with no Oxygen change: run Google's desktop flow as in S18 and call `https://<app address>/trpc/users.me` with the access token; does IAP let it in and does Oxygen see the user? (2) Does Claude Code start its flow at all when the server answers with IAP's sign-in redirect instead of a `401`? (3) Does Google accept the `resource` parameter that Claude Code must send (S3)? (4) Does Google's desktop client accept `http://localhost:<port>/callback`? (5) Does the refresh after an hour work without a browser?
- **What Oxygen would change.** On a service behind the identity proxy, `/api/mcp` would take the user from the proxy's header, as `/trpc` does (`trpc.ts:113-117`). That is the opposite of the rule in section 3, so it would exist only in this variant and never in the `mcp-only` profile.
- **Limits.** Claude Code on the laptop only: the hosted apps and cloud sessions need a server their cloud can reach (S12, S26). No approval page, so no narrowing per connection and nothing to revoke except the IAP binding or the user. The token is Google's, valid for any IAP resource that lists the client, not bound to the MCP server. A client secret sits on the laptop.
- **If the trial fails**, the laptop-only variant falls back to a helper script that prints a Google token for IAP (`headersHelper`, S11; there are reports of its output not reaching HTTP servers, S23).

This is what "keep everything behind IAP" means in question 1.

### 6.10 Rejected

| Way | Why not |
|---|---|
| Personal access tokens as the sign-in | Someone has to create and copy a secret; on a public address a long-lived static secret is the weakest credential in the design. Kept only as an optional last row |
| Dynamic client registration | An anonymous write endpoint on the public address; deprecated (S4) |
| Google as the authorization server for MCP | No client documents and no registration (S30), so Claude's hosted apps cannot register; and every self-hoster would depend on it |
| A service-account key stored as a cloud-session secret, behind IAP | A long-lived Google key held outside; calls carry no person's identity |
| Load balancer with path rules and Cloud Armor | Cost (6.6); the only option with a documented address filter |
| MCP tunnels | Enterprise research preview (S14) |

## 7. Permissions

A connection can only narrow its user. The context gains `mcp: { grantId, scopes, events }`, and `capabilitiesForEventRow` intersects with it, the same way it already intersects a venue box's forwarded capabilities (`trpc.ts:376-397`, `forwardedCaps`). The user is presented with `isAdmin: false` unless the connection has the admin scope and the user is an instance admin at the time of the call, which also covers in-handler admin checks such as `event.delete` (`event.ts:601`).

| Scope | Allows | Ticked by default on the approval page |
|---|---|---|
| read | Queries, within the user's capabilities | Always |
| write | Mutations of class `write` | Yes |
| render | `oxygen_render` | Yes |
| people | Operations marked `data: "personal"` | No |
| danger | Classes `destructive` and `external` | No |
| admin | Instance-admin procedures (`adminProcedure`, `trpc.ts:188`) | No; offered to instance admins only |
| events | Optional list; other events do not exist for this connection | All events |

Scopes are chosen on the approval page and can be changed under Connected apps by the same user. An instance setting says who may connect Claude at all (question 7).

The course embargo holds without new code: an instance admin holds no course capability before release unless explicitly granted (`docs/system/authentication.md:283-328`, `permissions.ts:77`), and a connection goes through the same `resolveEventCapabilities` (`permissions.ts:250`). An integration test proves it.

In `off` and `dev` mode there is no connection and nothing is narrowed, as for the web app.

## 8. Write safety and undo

- **Risk classes** come from `meta.mcp.risk`. `oxygen_write` refuses anything above `write`. Deleting one course object, page object or sheet is class `write` (a restore point covers it, and map work deletes objects all the time). Deleting a course, control series, class, runner, event or anything shared by the club is `destructive`.
- **Confirmation.** `oxygen_danger` answers the first call with a preview (what is affected, counts and names) and a code bound to the exact arguments for five minutes; the second call with the code runs it. Claude Code is told to prompt on every call, even in auto mode (`anthropic/requiresUserInteraction`, S11). Honest limit: the two steps stop mistakes, not a misled model; the human gate is the client's prompt. A stronger gate, approval of each dangerous call on a page of Oxygen's own behind IAP, is noted as a later option; it matters most for the hosted apps, whose prompting is not verified (section 16).
- **Stale writes.** Reads return version tokens. `oxygen_write` rejects a call that omits `baseVersion` when the operation's schema has one (`version-conflict.ts:27`), and passes conflicts back with their data so Claude re-reads instead of overwriting you.
- **Batches are not transactions.** Each procedure commits on its own. The result says which calls applied.
- **Restore points.** Before the first write of a working session (a grant and event with no write in the last 15 minutes), before a batch of more than five calls when the last point is older than 15 minutes, and before every destructive call, the server stores a restore point inside the instance. It uses the `backup.ts` table list but not the map blobs: `map_sources` and `map_documents` are content-addressed and are referred to by hash (and pinned while a point needs them), and graphics are stored once per content hash. This matters: a full Lusseloppet dump is 68 MB, 27 MB of it the map, so 20 full copies would be over 1 GB in Cloud SQL. Restore runs in the app, takes a point of the current state first, and is itself class `destructive`. Its preview lists what changed since the point, by whom, and it refuses when runners, cards, punches or readouts are newer than the point (a layout restore must never roll back race data). This needs `restore.ts` moved off `spawnSync`. Kept: 20 per event, 30 days. Undo in the editor stays client-side (`docs/course-editor.md` section 3); there is no server undo.
- **Race day.** The lease guard already applies (`trpc.ts:254`). On top, on the event's date and while the event is checked out to a box, every MCP write goes through the preview-and-confirm step of `oxygen_danger`, ordinary edits too (decided, question 6). A batch is previewed and confirmed as one. `oxygen_write` refuses during that time and says why. Reads are unaffected.
- **Untrusted text.** Runner and club names from Eventor, imported courses and SVG text are data. Defences are structural: scopes, confirmations, no secrets readable, no vector export.
- **Outside effects** (`eventor.pushResults`, `pushStartList`, LiveResults, Sheets) are class `external`.

## 9. Audit

New table `mcp_calls`, append-only, pruned after 180 days: time, user, grant, client name and version (from the request's client info, S2), tool, operation, event `nameId` as text (so the trail survives an event purge), risk, a digest and a redacted copy of the arguments (no file bytes, 4 kB cap), outcome, duration, restore point. Shown per grant under "Connected apps" and per event in the event's settings. Sign-in events (approved, denied, refreshed, refresh token reused, revoked, paused) are rows in the same table with the caller's address and no operation.

The journal keeps recording who (`journalEmit.ts:65`), but only for the race-critical set (`journalEmit.ts:10`); course objects and sheets have no trail at all today (`courseObject.ts:1-10`). `mcp_calls` covers Claude's writes for both. The journal table gets no new column, because it ships between nodes.

## 10. Live editing next to a person

The cause of the stale-tab confusion is in the code: the web polls `counterState` every 5 s (`useExternalChanges.ts:24`), which watermarks runners, classes, courses, controls, cards, teams, punches and the event row (`event.ts:989-1027`), but not course objects, sheets, page objects or graphics; the editor reads objects with `staleTime: Infinity` (`EditorPage.tsx:234`).

Picks: add those four watermarks to the one statement (each table has `updated_at`, `schema.prisma:640`, `:674`, `:698`, `:1260`; a row count goes beside each maximum, because objects are hard-deleted, `courseObject.ts:137`, and deleting an older row does not move a maximum) and map them to their routers (`useExternalChanges.ts:10`); the editor applies an outside change to objects and sheets the way it already does for courses and controls (`course.lastChange`, `EditorPage.tsx:302`, `:441`), showing "changed by ... (Claude)"; MCP writes register in presence (`course-presence.ts:11`) so the chip shows Claude at work. This also fixes the same staleness between two people. It is independent of the rest and can go early.

## 11. Files and pictures

- **Nothing large goes through the model.** `oxygen_file` returns an upload slot or a download link; the agent's shell moves the bytes with `curl`, and the operation then refers to the upload id. Chunked map upload already works this way over REST (`map-store/upload-routes.ts:72-136`). Fetch-by-URL is rejected (server-side request forgery).
- **Upload slots are on the MCP address.** `PUT https://<MCP address>/api/mcp/files/up/<slot>`: one use, 10 minutes, 16 MB, SVG or PNG judged by content, bound to the connection and the event that asked for it. The reason is that no shell can pass IAP: a cloud session's shell has no Google session, and neither has `curl` on the laptop. The slot path is the credential: 256 random bits, stored hashed, never valid twice. Slots are database rows, because the two services share no disk; map uploads already stage in tables (`map_uploads`, `map_upload_chunks`, `schema.prisma:1674`, `:1697`). A cloud session's environment must list the MCP host under its allowed domains for `curl` to reach it (S26). On the local stack the same route is used without the public service.
- **Download links, two kinds.**
  - *Pictures and other things the model may see anyway* (a render at full size, a graphic that was uploaded): a link on the MCP address, valid 10 minutes and three fetches, served with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.
  - *PDFs and event dumps*: a link on the app address, behind IAP, which you open in your browser. They are never offered on the MCP address. A print PDF and a dump hold the map as vectors, and a signed link would let a cloud session's shell pull them into Anthropic's container. The laptop's shell cannot fetch them either; you click the link.
- **A chat without a shell** (claude.ai) can place existing graphics but cannot upload new ones in the first version.
- **Render.** `oxygen_render` composes the page in the print worker (`course-maps/print-worker-host.ts:141`, under `printGate`, `:58`) and rasterises it with the poppler path that slice M4 added (`course-maps/flatten-transparency.ts:93`; about 1.5 s for A4 at 600 dpi per the M4 row). Default 150 dpi for a whole sheet, up to 300 dpi for a region given in paper mm, long edge at most 2,000 px, JPEG when the PNG exceeds 1.5 MB. Claude Code shows the picture scaled and keeps the original as a file (S11). The same function gets a REST route, so the web can use it.

**What leaves the instance for the model provider:** every tool result Claude reads. That is event, class, course and control data; rendered pictures of the map at the capped resolution; and, only on connections with the `people` scope, runner names, clubs, birth years and card numbers. **What never leaves through MCP:** map documents and sources, map downloads, print PDFs, lease exports, event dumps (they contain map documents), Eventor keys, the kiosk key, the sync secret. Controls: scopes per connection, the dpi cap (`MCP_RENDER_MAX_DPI`), the hidden list enforced by the sweep test, the rule above for links, and the audit table. This matches the stored project rule that club map vector data stays on your laptop and prod, while rasters are acceptable (project memory, 2026-12-09).

## 12. Testing

| Level | What |
|---|---|
| Unit | Registry, the surface sweep and snapshot, schema conversion, risk routing, token hashing, the PKCE check, refresh rotation and reuse with a fake clock, the approval age, scope intersection, redirect matching (loopback without the port), client document checks, the address filter (last `X-Forwarded-For` entry), confirm codes, result trimming |
| Integration | Parity with tRPC: for every exposed operation an anonymous call is refused and a member's connection reaches exactly the set in `integration/router-auth-sweep.test.ts`; a read-only connection cannot mutate; an admin's connection sees no courses of an unreleased event; audit rows; restore point round trip beside `backup-restore-roundtrip.test.ts`. Two servers built from the two profiles over one test database: a code approved on the full profile is redeemed on the `mcp-only` profile; the next call of a deactivated user is `401`; a revoked connection is `401`; a token for another `resource` is refused; a reused refresh token revokes the connection |
| Exposure (`mcp-only` profile, Fastify `inject`) | The registered routes equal a committed list. Every route the full profile registers answers 404. A forged identity header with no token gets `401`; with user A's token and admin B's email in the header, the call runs as A; the function that names the identity header is never called. `MCP_ONLY=1` with `AUTH_MODE=off` refuses to start. Requests over the limit get `429`, an oversized body `413`. No response carries `Access-Control-Allow-Origin`. No log line contains a token prefix |
| Protocol | The SDK's client against `inject`: from the `401` through both metadata documents; list and call at 2026-07-28; a 2025-era handshake; a foreign Origin refused |
| Approval page | A POST without the cookie, with a foreign `Origin`, or with changed hidden values is refused. The headers of 6.5 are present. An unknown client host or a redirect that does not match gives an error page and no redirect. Deny returns `access_denied` with `iss` |
| E2E | `e2e/mcp.spec.ts` with `AUTH_MODE=proxy` and the identity header set by the test: a test client starts an authorization, the browser approves on the page, the client moves a control and the open editor shows it; revoking under Connected apps stops the next call; the page in Swedish |
| Agent evals | The 12 scenarios as prompts, run with Claude Code headless against the local stack on a fixture event, graded by database assertions and a render comparison. On demand and before a release, not in PR CI (cost, variance). They also measure calls per task, which is the check on the nine-tool pick. On demand too: Claude Code's real sign-in against a local `proxy`-mode stack on `localhost`, which it accepts for OAuth (S11) |

**What needs no Google and no Anthropic service.** Every row above. The proxy identity is a request header (`AUTH_HEADER`, `auth.ts:51-53`) that a test sets itself; the client document comes from a local stub, which the trust list admits only under test; the two services are two Fastify instances on one test database. All of it runs in CI and in a cloud session.

**What needs a manual check on prod** (row Q6g), because it depends on Google, IAP or Anthropic:

1. A signed-out browser opening the approval URL comes back from Google to the same URL with its whole query.
2. Claude accepts metadata whose authorization endpoint is on the app address (6.3).
3. The connector from claude.ai on the web, then the desktop app and the phone (whether the sign-in opens in a browser Google accepts).
4. A cloud session: the connector's tools appear without a sign-in; an upload from the session's shell with the MCP host allowed.
5. Claude Code on the laptop: the connector loads; and an own entry with the loopback redirect.
6. The last `X-Forwarded-For` entry logged for each of the above, and for a request that forges the header: this settles the address ranges and the filter.
7. Which protocol revision each hosted app speaks (client info in `mcp_calls`).
8. A refresh after an hour; the approval age with `MCP_REAPPROVE_DAYS=1`.
9. Removal: deactivate a test user, and the next call is `401`.
10. "Pause all connections" and `mcp-off.sh`.
11. Connections in `pg_stat_activity` with both services warm.
12. Both services on the same image after `deploy.sh`; a rollback.

## 13. Running it

- **Flags.** `MCP_ENABLED` (on by default for `off` and `dev`; in `proxy` mode on once `MCP_PUBLIC_URL` is set; off on a venue box until set), `MCP_ONLY`, `MCP_PUBLIC_URL` (the MCP URL exactly as typed into Claude), `MCP_APP_URL` (the origin of the approval page), `MCP_ALLOWED_CIDRS`, `MCP_OAUTH_CLIENT_HOSTS`, `MCP_REAPPROVE_DAYS`, `MCP_WRITES=off` (kill switch for writes), `MCP_RENDER_MAX_DPI`, `MCP_ALLOWED_ORIGINS`. `deploy.sh` sets them and adds them to its managed names (`deploy.sh:168`).
- **Paths.** Everything sits under `/api/mcp` and `/api/connect`, which nginx and Vite already forward (`docker/nginx.conf:27`, `packages/web/vite.config.ts:154`), the SPA fallback leaves alone (`staticServe.ts:46`) and the service worker hands to the network (`sw-navigation.ts:17`). The two `/.well-known/oauth-…` documents are outside `/api`. On Cloud Run the MCP service serves them itself. A compose deployment that serves MCP from the web container's host needs one nginx rule for them, because `location /` falls back to `index.html` (`docker/nginx.conf:39-42`).
- **Limits, pool, secrets, kill switches, logging, cost, deploys:** section 6.6. Every call answers well inside Cloud Run's 300 s (`deploy.sh:331`; default 300 s, maximum 3,600 s, S19); renders queue behind `printGate`.
- **Cold start.** In idle mode each service scales to zero, so the first call after a pause waits a few seconds (`docs/ops/deploy-gcp-cloud-run.md:31-33`), inside Claude's 10 s limit for discovery and token calls (S12) unless the database is slow to answer.
- **Docs.** `docs/system/mcp.md` (normative spec, with a "Pending" section and the threat list the review checks), `docs/guide/mcp.md` (add Oxygen to Claude, the approval page, Connected apps, what Claude can see), `docs/ops/mcp.md` (the second service, flags, the address, removing a person, kill switches, other proxies), a section in `docs/system/authentication.md`, a line in `docs/features.md`. `docs/ops/deploy-gcp-cloud-run.md` says today that nothing public is served (`:695-696`) and draws one service (`:12-20`); both change.
- **Self-hosters.** With login off, MCP works on `localhost` with no setup. Behind a login proxy, section 6.7.

## 14. Slices

Slice **Q** (A to M and P are taken in `docs/research/vector-map-pipeline/slices/`; N was claimed the same evening by the SI unit programming plan). Rows live in `slices/slice-q.md`, open rows in `SLICES.md`, decisions in `decisions/slice-q.md`; this plan is filed as `docs/research/mcp/plan.md`. Spec home for every row is `docs/system/mcp.md` unless stated. Paths: `api/...` is `packages/api/src/...`.

| Id | Sub-slice | Depends on | Area | Migration | Size | After it you can | Status |
|---|---|---|---|---|---|---|---|
| Q0 | Answers to section 15 recorded; spec skeleton | user | `docs/**` | no | S | Start | blocked: user |
| Q1 | **The rule.** `.meta<>()` in `trpc.ts`, registry, frozen list, surface sweep, snapshot, hidden set, AGENTS.md rule | Q0 | `api/trpc.ts` (one line), `api/mcp/`, `api/__tests__/`, `AGENTS.md` | no | M | Nothing visible; every new procedure is covered from here | ready after Q0 |
| Q2 | **Local, read-only endpoint.** SDK dependencies (own PR, AGENTS.md section 14), `/api/mcp`, context builder, four read tools, Origin check; reads of event, course, control, courseMap, courseObject, pageObject, graphics described | Q1 | `api/mcp/`, `api/index.ts`, those routers (meta only), `docs/guide/mcp.md` | no | L | Ask Claude Code about any event on the local stack (scenario 11) | blocked: Q1 |
| Q3 | **Render.** `oxygen_render` and its REST twin | Q2 | `api/course-maps/`, `api/mcp/` | no | M | Claude sees a sheet (scenario 9, picture half) | blocked: Q2 |
| Q4 | **Local writes.** `oxygen_write`, `oxygen_danger`, `baseVersion` rule, references in batches, `mcp_calls`, `course.restore`; course, control, sheet, object and layout mutations described | Q2 | `api/mcp/`, those routers, `schema.prisma`, `backup.ts` (table listed) | yes, additive | L | Scenarios 2, 3, 4, 5, 7 on the local stack | blocked: Q2 |
| Q5 | **Live refresh.** Watermarks, invalidation, the editor's outside-change handling for objects, sheets, page objects; Claude in presence | none (Q4 for the presence part) | `api/routers/event.ts`, `web/hooks/useExternalChanges.ts`, `web/pages/editor/`, `docs/course-layer.md` section 7 | no (all four tables have `updated_at`) | M | An open tab follows Claude's edits | ready |
| Q6a | **Server profiles and the exposure test.** `buildServer(profile)` out of `main()`; the `mcp-only` profile; route list and sweep; start-up refusals; address filter, rate limits, body limits; no engines or supervisor in that profile | Q2 | `api/index.ts`, `api/mcp/`, `api/__tests__/` | no | M | Start the image in MCP-only mode and show that it serves nothing else | blocked: Q2 |
| Q6b | **Connections and scopes.** Tables `mcp_grants`, `mcp_tokens`, `mcp_auth_codes`; hashing; the bearer check on `/api/mcp` with `401` and resource metadata; audience; the per-call user check; scope and event narrowing in the context | Q4, Q6a | `api/mcp/`, `api/trpc.ts`, `schema.prisma`, `backup.ts` (tables listed) | yes, additive | L | A connection made by a test helper is checked and narrowed like a real one | blocked: Q4, Q6a |
| Q6c | **Authorization server endpoints.** Server metadata; token endpoint (code with PKCE, refresh rotation, reuse detection, approval age); revocation; the form parser | Q6b | `api/mcp/oauth/` | no | M | The whole token life cycle, driven by tests | blocked: Q6b |
| Q6d | **Approval page and Connected apps.** Client document fetch and trust list; `/api/connect/consent` (en, sv); the Settings tab with revoke, edit, pause and call log; the "who may connect" setting | Q6c | `api/connect/`, `api/mcp/oauth/`, `web/pages/SettingsPage.tsx`, `docs/guide/mcp.md` | no | L | Sign in from Claude Code against a local `proxy`-mode stack | blocked: Q6c |
| Q6e | **Security review.** The threat list in the spec checked line by line against Q6a to Q6d; `/security-review` on the combined diff; every finding fixed or recorded with a decision | Q6d | `docs/system/mcp.md`, fixes where found | no | S | Read a written verdict before anything is opened | blocked: Q6d |
| Q6f | **The MCP-only service.** `provision.sh` (service account, access to one secret); `deploy.sh` (second service from the same image, its own variable list, pools 7 and 2, image comparison); `mcp-off.sh`; a compose example; the ops doc | Q6e | `scripts/gcp/`, `docker-compose.release.yml`, `docs/ops/` | no | M | Deploy both services with one command | blocked: Q6e |
| Q6g | **Prod check.** The manual list of section 12; the connector guide | Q6f; user | `docs/**` | no | manual | Use Oxygen from claude.ai, the phone, cloud sessions and Claude Code; read-only until Q8 | manual |
| Q7 | **Files.** Upload slots, download links, `graphics.usage`, checked delete | Q4 | `api/mcp/`, `api/routers/graphics.ts`, `api/course-maps/` | yes, additive (slots are rows, section 11) | M | Scenarios 6, 8, 9 (PDF) | blocked: Q4 |
| Q8 | **Restore points.** In-process restore, table, automatic points, list in event settings | Q4 | `api/restore.ts`, `api/backup.ts`, `api/mcp/`, `schema.prisma`, web settings | yes, additive | L | Scenarios 1 and 12; undo for anything | blocked: Q4 |
| Q9 | **Gaps.** `course.clone` with sheets and objects; fit an image to the frame on the server | Q4 | `api/routers/course.ts`, `courseObject.ts`, `packages/shared/src/course/` | no | M | Scenario 10; scenario 5 complete | blocked: Q4 |
| Q10a-e | **Backfill**, one row each: people (runner, class, club, draw, lists); race (cardReadout, race, control units); outside systems (eventor, liveresults, onlineInput); maps (mapImport, clubMap, mapPatch, mapTrack, dem); admin (permission, users, event lifecycle). The last row deletes the frozen list | Q4 | One router group each (meta and field descriptions), one eval each | no | S each | Entries, draw, Eventor, results, map library through Claude | blocked: Q4 |
| Q11 | **Venue box.** MCP on `NODE_ROLE=venue` in `off` or `dev` mode, cloud-owned refusal | Q4 | `api/mcp/` | no | S | Read results at the venue | deferred |
| Q12 | **Personal access tokens (optional).** A token made in Settings for a client that cannot do OAuth; a second kind of row on `mcp_grants` with the same scopes | Q6d | `api/mcp/`, `web/pages/SettingsPage.tsx` | yes, additive | S | Connect a script or a non-OAuth client | not planned: no such client is known; build it when one appears |
| Q-gate | The Lusseloppet tasks redone on a copy of the event, local then prod; eval run recorded; release notes | Q3 to Q9 | `docs/**` | no | manual | | manual |

Prod stays read-only (`MCP_WRITES=off`) until Q8 is deployed, so every write on prod has a restore point behind it. From then on ordinary edits run directly (section 15, question 5).

Order: Q1, Q2, Q3 give value within three rows. Q5 can run beside them (different files). Q4 and then Q6a to Q6d share `api/mcp/` and run in sequence; Q6a needs only Q2 and may go before Q4. Q6e gates Q6f: nothing is opened before the review is written down. Q7, Q8 and Q9 also touch `api/mcp/`, so each waits for the Q6 row then in progress; the Q10 rows touch routers only and may run beside anything. Q7 adds the two file routes to the `mcp-only` profile, so its PR changes the committed route list of Q6a, which is the point of that list.

Security review: Q6a to Q6d each get the ordinary review of AGENTS.md section 11. Q6e is the one review of the whole sign-in path, against a threat list written in Q6b's spec section: token theft and replay, code interception, a forged identity header, cross-site approval, framing, a hostile client document, redirect abuse, a removed user, an abusive caller, a leaked log.

If question 1 is answered (b), rows Q6a to Q6g are replaced by one row of size M: the trial of 6.9, `/api/mcp` taking the proxy identity on the IAP host, an instance setting for what MCP may do there, and the ops doc. Nothing is opened, and only Claude Code on the laptop reaches prod.

## 15. Questions for the user

**Decided (the user, 2026-12-21).** Question 2, personal data: only on connections where it is ticked on the approval page. Question 5, ordinary writes on prod: they run directly, with automatic restore points and the audit trail; destructive, external and admin operations confirm. Question 6, race day: every edit is previewed and confirmed.

**Later answers.** When to build was decided on 2026-12-23: the whole local set (Q0 to Q5, Q7 to Q10); Q6 waits for the user. Question 1 was decided on 2026-12-23: (a), open the MCP-only address with OAuth. Questions 3, 4 and 7 stand as recommended unless he objects.

1. **How does Claude reach prod?** Decided 2026-12-23: (a).
   - (a) **Open one MCP-only address with OAuth.** Every Claude surface works: claude.ai, the desktop and phone apps, cloud sessions, Claude Code. You approve once in your browser, behind IAP, and choose what Claude may do. It ends "nothing on prod answers without IAP": one address answers the internet. It answers only the routes of 6.6, needs a token for anything that touches data, has its own service with one instance, limits and a pause switch, and is filtered to Anthropic's addresses as far as that can be trusted. The sign-in code is ours and is reviewed before the address is opened (Q6e).
   - (b) **Keep everything behind IAP.** Nothing new is exposed. Only Claude Code on the laptop reaches prod, through Google sign-in if the trial of 6.9 passes and through a helper script if not. No claude.ai, no phone, no cloud sessions. No approval page and no per-connection limits.
   - **Recommended: (a).** It is the only way to what was asked for (prod from the cloud, no token to copy), and what it opens is narrow and can be shut in seconds. With (a) also decide the address: a name under the club's domain (recommended, 6.6) or the `run.app` URL.
2. **Personal data (names, clubs, birth years, card numbers).** Decided: per connection, off unless ticked (above).
3. **How sharp may map pictures be?** (a) 150 dpi whole sheet, 300 dpi regions. (b) Up to 600 dpi. (c) 100 dpi only. **Recommended: (a)**: enough to judge layout and read control numbers, well below a print master.
4. **Instance-admin actions through MCP (invite users, purge events, Eventor key)?** (a) Never. (b) With the admin box ticked on the approval page, and a confirmation. (c) Local stack only. **Recommended: (b)**, with the box unticked by default. Granting an event role is event management, not instance admin, and is available either way.
5. **Ordinary writes on prod.** Decided: run directly (above).
6. **Race day.** Decided: edits allowed with confirmation (above).
7. **Who may connect Claude?** (a) Instance admins only. (b) Any invited user, within their own role. (c) A setting, default (b). **Recommended: (c)**, set to admins on your instance for now; other clubs get the open default. On prod, members are created for anyone IAP admits (`deploy.sh:190`), so (b) would mean anyone on the IAP allowlist.

## 16. Risks and what is unverified

**Risks.**

- One address on prod answers without IAP. What stands between the internet and the data is our token check. The route list is fixed by a test, the review (Q6e) comes before the deploy (Q6f), and the pause switch and `mcp-off.sh` close it.
- An authorization server is security-critical code we own. It is kept small: one grant type plus refresh, public clients only, no registration endpoint, opaque tokens, a page with no script.
- A person removed from the IAP allowlist keeps MCP access until the approval ages out (30 days) unless they are also deactivated in Oxygen. The ops doc pairs the two steps.
- When an approval ends in the middle of a cloud session, the session's calls fail until you reconnect at claude.ai (S11). `oxygen_events` gives the date beforehand.
- The address filter rests on behaviour Google does not document (S32). It is treated as a noise filter.
- The client document is fetched from a URL the caller supplied. The fetch happens only behind IAP, only to listed hosts.
- With the hosted apps in scope, the human check on a dangerous call is each app's own prompt, which is not verified for tools marked destructive. The danger box is therefore unticked by default; approval of each dangerous call on a page of Oxygen's own remains the stronger option (section 8).
- The database connection budget is exactly full today. The second service forces the pools to 7 and 2, or a larger tier.
- The SDK's v2 line and the 2026-07-28 revision are months old. The transport sits behind one thin file so an adapter change touches one place.
- Nine generic tools may cost accuracy against typed tools. The evals measure it; the per-procedure profile is the fallback.
- The in-process caller skips Fastify hooks. Only the venue forwarder matters today; the spec must say that a new HTTP-level guard needs an MCP twin.
- A restore replaces an event and discards edits made since the point. It always takes a point first and says so in its preview.
- Backfill is about 334 descriptions. It is spread over small rows, and the frozen list makes the remainder visible.
- In idle mode every MCP call wakes a Cloud Run instance, with a cold start on the first call.

**UNVERIFIED.**

- That Claude's clients accept an authorization endpoint on another host than the issuer. RFC 8414 allows it (S29) and Google does it (S30); Claude's documents do not state it. Fallback in 6.3.
- That IAP returns a signed-out browser to the approval URL with its whole query.
- The URL of the hosted apps' client document (S25 says only that Anthropic hosts it), and so whether `claude.ai` alone is the right default for `MCP_OAUTH_CLIENT_HOSTS`.
- Whether connector calls made for Claude Code on the laptop come from Anthropic's ranges or from the laptop. S26 states it for cloud sessions only, and the part of S11 that covers connectors in the CLI could not be read to its end.
- Whether a cloud session's connector traffic uses exactly the ranges of S20, and from which address a cloud session's shell reaches the upload slot.
- `X-Forwarded-For` on a directly reached Cloud Run service: tests in a community thread (S32), no Google document.
- How the phone and desktop apps open the sign-in (a browser Google accepts, or an embedded view it refuses).
- Whether the hosted Claude apps speak 2026-07-28 today (S8 says rollout).
- How claude.ai prompts for tools marked destructive; image size limits for vision in each client; tool-result limits in claude.ai chat.
- Fastify's handling of form-encoded bodies without a plugin (from memory, not read).
- The gcloud flag that turns the invoker check back on; whether the prod project is under an organisation policy that restricts public services.
- For 6.9: every numbered point of its trial list. S18 was read through a summarising fetch, so its sentence about sending the access token should be read in the original before the trial.
- Load-balancer and Cloud Armor prices are from copies of 2026-10-24 and 2026-10-25 (S33, S34).
- oauth2-proxy has had authentication bypasses in its skip-route feature (advisory titles seen in a search, pages not read).
- Whether Claude Code sends requests with no credential to a plain-HTTP LAN address without complaint (venue box, Q11).
- Existing tRPC-to-MCP libraries were not surveyed.
- Your Claude plan. The Free plan allows one custom connector (S25).
- The MCP Inspector's support for 2026-07-28.

## 17. Sources

Fetched 2026-12-21 unless a copy date is given. Several pages were read through a fetch tool that summarises; where a claim rests on such a summary rather than a quoted passage, section 16 says so.

| Key | Source |
|---|---|
| S1 | https://modelcontextprotocol.io/specification/latest (resolves to 2026-07-28; copy 2026-10-28) |
| S2 | https://modelcontextprotocol.io/specification/2026-07-28/changelog.md |
| S3 | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization.md (copy 2026-10-28) |
| S4 | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration.md (copy 2026-10-28) |
| S5 | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery.md (copy 2026-10-28) |
| S6 | https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md |
| S7 | https://modelcontextprotocol.io/specification/2026-07-28/server/tools.md |
| S8 | https://claude.com/blog/bringing-mcp-2026-07-28-to-claude (2026-07-28) |
| S9 | https://ts.sdk.modelcontextprotocol.io/v2/ with `/v2/migration/support-2026-07-28.md`, `/v2/serving/authorization.md`, `/v2/advanced/low-level-server.md` (copies 2026-12-17 to 21) |
| S10 | npm registry entries for `@modelcontextprotocol/sdk`, `/server`, `/node`, `/fastify` (versions and publish dates as quoted) |
| S11 | https://code.claude.com/docs/en/mcp.md (the fetch stopped at 120,000 characters, inside "Use MCP servers from claude.ai") |
| S12 | https://claude.com/docs/connectors/building/authentication.md (copy 2026-10-28) |
| S13 | https://claude.com/docs/connectors/custom/remote-mcp (copy 2026-10-31) |
| S14 | https://claude.com/docs/connectors/mcp-tunnels/overview (copy 2026-10-28) |
| S15 | https://claude.com/docs/connectors/building/testing.md (copy 2026-09-27) |
| S16 | https://support.claude.com/en/articles/13730515-manage-claude-s-tool-access.md |
| S17 | https://docs.cloud.google.com/run/docs/securing/identity-aware-proxy-cloud-run (updated 2026-12-18) |
| S18 | https://docs.cloud.google.com/iap/docs/authentication-howto (updated 2026-12-10) |
| S19 | https://docs.cloud.google.com/run/docs/configuring/request-timeout (updated 2026-12-18) |
| S20 | https://platform.claude.com/docs/en/api/ip-addresses (no date on the page) |
| S21 | https://zod.dev/json-schema (Zod 4.6) |
| S22 | https://trpc.io/docs/server/metadata (v11) |
| S23 | https://github.com/anthropics/claude-code/issues/48514 (copy 2026-09-27; status not shown) |
| S24 | https://claude.com/docs/connectors/building/lazy-authentication.md (copy 2026-10-08) |
| S25 | https://claude.com/docs/connectors/custom/add-unlisted.md (copy 2026-10-31) |
| S26 | https://code.claude.com/docs/en/cloud-environments |
| S27 | https://code.claude.com/docs/en/mcp-quickstart |
| S28 | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations.md (copy 2026-10-28) |
| S29 | https://datatracker.ietf.org/doc/html/rfc8414 (sections 2 and 3.3) |
| S30 | https://accounts.google.com/.well-known/openid-configuration |
| S31 | https://docs.cloud.google.com/run/docs/authenticating/public (updated 2026-12-18) |
| S32 | https://discuss.google.dev/t/cloud-run-which-client-ip-can-i-safely-use-for-rate-limiting/409611 (community thread, 2026-10-30 to 2026-11-01; no Google reply) |
| S33 | https://cloud.google.com/load-balancing/pricing (copy 2026-10-25) |
| S34 | https://cloud.google.com/armor/pricing (copy 2026-10-24) |
| S35 | https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview |
| S36 | https://developers.cloudflare.com/cloudflare-one/access-controls/policies/ |

Own measurements (2026-12-21, on a `git archive` copy of 3b14f71 outside the repo, removed afterwards): the router walk (360 paths, 334 unique, 0 outputs, 0 meta, 0 conversion failures, 172 kB of input schema), the schema-shape survey (235 object roots, 12 with an untyped leaf, 6 field descriptions), and the tRPC meta and caller experiment.

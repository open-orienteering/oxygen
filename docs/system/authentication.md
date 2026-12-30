# Authentication

Oxygen does not store passwords. When identity is enabled, a **trusted reverse
proxy** (oauth2-proxy, Cloudflare Access, GCP IAP) authenticates the browser
and injects the user's email as an HTTP header. Oxygen looks that email up in
an invite-only `users` table.

The identity header is **only trustworthy if the proxy strips inbound copies**.
If a client can set `X-Forwarded-Email` themselves, they can impersonate any
invited user. Put Oxygen behind a proxy that overwrites (or drops) that header
on every request.

## Environment

| Variable | Default | Meaning |
|----------|---------|---------|
| `AUTH_MODE` | `off` | `off`: no gating (legacy). `proxy`: read `AUTH_HEADER`. `dev`: fixed `AUTH_DEV_EMAIL`, auto-provisioned as an instance admin. |
| `AUTH_HEADER` | `x-forwarded-email` | Header carrying the authenticated email. Fastify lowercases header names. |
| `AUTH_DEV_EMAIL` | `dev@localhost` | Identity used in `dev` mode. |
| `OXYGEN_ADMIN_EMAILS` | empty | Comma-separated bootstrap admins. On every request with that identity Oxygen guarantees an active admin row — creating it (display name = email local part) or promoting and reactivating an existing one. Grant-only: dropping an email never demotes. |
| `AUTH_AUTO_PROVISION` | unset (off) | `member` / `on` / `true` / `1`: create an active non-admin user for any authenticated email that is not yet in `users`. IAP (or the proxy) is then the allowlist; Oxygen still assigns admin and event roles. Leave unset for invite-only. |

Header parsing: trim, lowercase; if the value contains `:`, take the substring
after the **last** `:` (GCP IAP sends `accounts.google.com:user@example.com`).
Values that do not look like `local@domain` are treated as unauthenticated.

See `packages/api/.env.example`.

## Modes

### `AUTH_MODE=off` (default)

`ctx.user` is always null. tRPC procedures do not require a user. The web app
does not show a user chip or access-denied page. Use this until the proxy is
wired, and typically on LAN venue boxes that do not terminate SSO.

### `AUTH_MODE=proxy`

Every request except health/version and kiosk/start-screen pages (which
still render without an invite) is gated at the tRPC layer once
`eventProcedure` / `authedProcedure` run. The procedures an anonymous caller
may reach are a short, written-down list: `users.me`, `event.select` /
`competition.select` and `mapImport.review` / `mapImport.exportCrt` (each
decides inside its handler), and `events.push` (node secret or signed-in
user, then a per-entry capability check). `router-auth-sweep.test.ts` calls
every procedure anonymously and fails when anything outside that list answers
something other than `UNAUTHORIZED` / `FORBIDDEN`; its integration twin does
the same as a member with no grant on a real event, against the club-wide
list (`permission.groups`, `clubMap.*`, `classPreset.*`, `controlSeries.*`,
the Eventor browse calls, `lease.checkout`, …). A new `publicProcedure`
therefore has to be written into one of those lists, with its reason. Unknown emails get `UNAUTHORIZED`
from event-scoped procedures unless `AUTH_AUTO_PROVISION` is on, in which
case they are created as members on first sight. The UI shows **Access denied**
for every route except `/:nameId/kiosk` and `/:nameId/start-screen` when there
is no identity, or when the account exists but is deactivated. Those
public pages require a valid kiosk key (`?k=` / `x-kiosk-key`) when no
invited user is present.

Bootstrap: put the first operator in `OXYGEN_ADMIN_EMAILS`. They can promote
everyone else from **Settings → Users** (`/settings?tab=users`).

`OXYGEN_ADMIN_EMAILS` is the break-glass path, so it is reconciled on every
resolve rather than only at row creation — otherwise an account that already
exists (a restored dump, or a member auto-provisioned before the variable was
set) could never be promoted by it, and setting it would silently do nothing.
It only ever grants: an email you remove keeps whatever the Users page says,
and admins granted in the UI are never touched. To revoke a bootstrap admin,
take them out of the variable *and* clear the flag in **Settings → Users** —
otherwise the next request restores it.

### `AUTH_MODE=dev`

Always resolve `AUTH_DEV_EMAIL` (default `dev@localhost`) and create that row
as an admin if missing. Convenient for `pnpm dev` without a proxy. Do not use
in production.

## MCP

`/api/mcp` ([mcp.md](mcp.md)) follows these modes: in `off` and `dev` it answers without a sign-in, as the web app does, and in `proxy` it has a sign-in of its own: a user approves an app on a page of Oxygen's behind the login proxy (`/api/connect`, whose user is resolved as for any request), and the app then calls with a token at an address without the proxy, served by a second process that has nothing but MCP on it ([mcp.md](mcp.md) sections 8 and 9). Without `MCP_PUBLIC_URL` and `MCP_APP_URL` it is off there. **Removing a person from the login proxy does not end their connected apps: deactivate them under Users as well.** `/api/mcp` never reads `AUTH_HEADER` or any other header for an identity, and an MCP call passes tRPC middleware but not Fastify hooks: a new guard written as a hook needs its twin there (mcp.md section 3).

## Proxy snippets

### oauth2-proxy

Run oauth2-proxy in front of the API (or nginx) with `--set-xauthrequest` /
email pass-through so `X-Forwarded-Email` is set from the IdP. Configure
`--reverse-proxy` and **do not** honour a client-supplied `X-Forwarded-Email`.

Example flags (adapt to your IdP):

```
--upstream=http://127.0.0.1:3001
--set-xauthrequest=true
--pass-user-headers=true
```

nginx in front of the API should pass the header the proxy set:

```
proxy_set_header X-Forwarded-Email $http_x_auth_request_email;
```

(Exact variable name depends on oauth2-proxy / auth_request config.)

### Cloudflare Access

Cloudflare injects `Cf-Access-Authenticated-User-Email`. Set

```
AUTH_MODE=proxy
AUTH_HEADER=cf-access-authenticated-user-email
```

and ensure Access is required for the hostname so anonymous clients never
reach Oxygen with a forged copy of that header.

### GCP IAP

IAP sends `X-Goog-Authenticated-User-Email` as
`accounts.google.com:user@example.com`. Oxygen strips the issuer prefix.
Set `AUTH_HEADER=x-goog-authenticated-user-email`. IAP must be the only
path to the load balancer.

**An expired IAP cookie in an open tab.** Same-origin `/trpc` calls are then
redirected to the Google sign-in and fail as CORS "Failed to fetch", which
looks like no network. The web client tells the two apart with a probe of
`/trpc/users.me` that does not follow redirects (`lib/session-probe.ts`): an
opaque redirect, an HTML answer or a non-JSON 401/403 is "expired", no
answer or a 502/503/504 is "unreachable". Only a top-level navigation that
reaches IAP renews the cookie, and a plain reload does not: the service
worker answers it from the precache. So recovery navigates to the page's own
URL with `?oxygen-signin=`, which the worker leaves to the network
(`lib/sign-in-navigation.ts`); IAP sends it through Google and back.
Expired over a page in use shows a "Your sign-in has expired" banner with
Sign in again (not on the public kiosk and start screen); the event list, or
a device with nothing saved to show, signs in by itself once per tab per
30 minutes and never right after coming back from sign-in. Unreachable
never navigates. See `docs/bugfixes/pwa-iap-reload-loop.md` and
`docs/bugfixes/station-outage-resilience.md`.

## Provisioning

1. Set `OXYGEN_ADMIN_EMAILS` to at least one real mailbox.
2. Enable `AUTH_MODE=proxy` behind the IdP.
3. Optionally set `AUTH_AUTO_PROVISION=member` so anyone the proxy admits
   is created as a member (Cloud Run deploy does this).
4. Sign in; the bootstrap admin is created — or promoted, if the row already
   exists — on first request.
5. Open **Settings → Users** and invite clubmates or
   grant admin. The table shows role, club groups, last seen, and active.
6. Deactivating a user locks them out on the next request (`resolveUser`
   returns null for `active = false`). Admins cannot deactivate or de-admin
   themselves.

Journal mutations that run inside tRPC stamp `actor_id` with the user's UUID.
So does a station's `events.push` when auth is on: the signed-in user is the
actor whatever `actorId` the wire entry carries. Background jobs and ROC
pullers leave `actor_id` null; a peer node's push (node secret) keeps the
entry's own `actorId`, the origin node's attribution.

## Venue nodes

LAN venue boxes usually keep `AUTH_MODE=off` or `dev`. When a venue forwards
cloud-owned mutations (`venueForwarder`, [offline-architecture.md](offline-architecture.md)),
the call is the **box's**, not the caller's:

- It carries the node secret (`x-oxygen-sync-secret`, when `SYNC_SHARED_SECRET`
  is set), the node id (`x-oxygen-node-id`), the marker
  `x-oxygen-forwarded: 1` and, behind IAP, the `Authorization: Bearer` ID
  token. The caller's identity header is **not** relayed (a header the cloud's
  proxy never set would otherwise pass for a user), and the forwarder follows
  no redirects and gives up after 30 s.
- The cloud's `createContext` turns a marked call with a matching secret into
  `ctx.nodeForward = { nodeId }` and does not read the identity header. A
  marker with a wrong or missing secret is an anonymous request
  (`UNAUTHORIZED`).
- With auth on, `authedProcedure` admits `ctx.nodeForward`; `adminProcedure`
  does not (a forwarded call is never an instance admin), and `kioskOrCapProcedure`
  and the REST guards ignore it. Its capabilities on an event are **all of
  them when the event's active lease is held by that node id, none otherwise**
  (`capabilitiesForEventRow`; the in-handler check of `mapPatch.promote` uses
  the same rule). Calls with no event pass at the authed level, except the
  event create / import / delete refusals below. The journal's `actor_id` of a forwarded write is
  null for now.
- A cloud that answers the forward with a redirect (IAP sending the box to a
  sign-in page) or a non-JSON page is the cloud's front door refusing the
  box: the venue answers `412` with `data.reason: "CLOUD_AUTH"` ("The cloud
  refused this box's credentials (check `SYNC_SHARED_SECRET` and the IAP
  settings)") and does not refresh. A silent or unreachable cloud stays
  `CLOUD_UNREACHABLE`.

**The box checks its own caller first, and vouches for what they may do.**
With login on at the box (`AUTH_MODE` `proxy` or `dev`), `venueForwarder`
resolves the local caller before lending the box's authority: anonymous is
`UNAUTHORIZED` (401); on a forward that names an event (`x-event-id` /
`x-competition-id`) the caller's capabilities on the box's copy of it are
computed (with the same rules as on the cloud, so an instance admin gets no
course capability before the [course release](#course-release)) and an empty set is `FORBIDDEN` (403); a
forward naming no event needs a signed-in user only. Refusals are tRPC-shaped,
per call in a batch, and nothing is forwarded. The set travels in
`x-oxygen-forwarded-caps` (comma list; an event-less forward carries all of them
except the `courses.*` ones for an admin — the box cannot tell whether courses are released — and `none` for anyone else; an empty value is never sent), and on
the cloud a `nodeForward` call holds the lease-holder rule **intersected with**
that set (unknown names are ignored). The cloud fails closed: an absent header
is no capability at all. The box sends exactly one event header, `x-event-id`,
with the event as it resolved it, and answers 400 when the caller named an event
that does not resolve on the box; an empty `x-event-id` never shadows
`x-competition-id` (on either side). So a course setter with only `courses.edit` can forward a course
object edit, a viewer cannot, and nobody can do through the box what they could
not do at it. With login off at the box (the usual LAN venue box) the header is `*`,
every device on the LAN is trusted, as for all local writes, and the cloud
applies the lease rule alone. A box whose `NODE_ID` is unset or still the
default `cloud` answers a forward with `412` `CLOUD_AUTH` ("set NODE_ID …")
without calling the cloud: the cloud would treat it as itself.

**What a node may and may not do on the cloud.** A forwarded call never
creates, imports or deletes events (`event.create`, `eventor.importEvent`,
`event.delete` answer `FORBIDDEN` "Do this on the cloud": no ownerless events,
and the checked-out event cannot be removed from under its own lease),
it never changes the club's page template library (`clubTemplate.create`,
`update`, `duplicate`, `remove` answer `FORBIDDEN` "Do this on the cloud",
[course-layout.md](../course-layout.md) §9 "On a venue box": the library is no
event's, so no lease could bound the write),
`event.list` shows it only the events whose lease it holds, and a forward that
names no node, or names the cloud's own `NODE_ID`, is anonymous. The node id is
not proof of identity: with one instance-wide `SYNC_SHARED_SECRET`, a box that
knows the secret can claim another box's id and so act on that box's events (a
per-event checkout token would close it,
[proxy-auth-followups](../bugfixes/proxy-auth-followups.md)). A 401 from the
cloud on a forward (wrong or missing secret on a cloud not behind IAP) comes
back as `CLOUD_AUTH`.

**A node with the secret but no lease still passes authed-level procedures.** A
forward with the right secret and a node id is `ctx.nodeForward`, which
`authedProcedure` admits whether or not that node holds any lease, so it can call
what only needs a signed-in user: `classPreset`, `controlSeries`, the club map
rename, Eventor browsing, `clubTemplate.list` and `clubTemplate.graphics`
(the library's writes refuse it, above). Event capabilities are never granted without the
lease. This is by design for the node-owned cloud data; narrowing it needs
per-procedure review
([proxy-auth-followups](../bugfixes/proxy-auth-followups.md)).

Who may check an event out on a box is in
[offline-architecture.md](offline-architecture.md) ("The lease").

## Transition

Leave `AUTH_MODE=off` until the proxy is in place **and** at least one
bootstrap admin email is configured. Flipping to `proxy` without
`OXYGEN_ADMIN_EMAILS` (and without an existing admin row) locks everyone out
of the admin UI.

## Permissions

Per-event grants assign a **role** (a capability set, stored in
`permission_groups`) to a subject: either a single invited user or a
**club user group** (see below). Four system roles are seeded with fixed
UUIDs (`SYSTEM_GROUP_IDS` in `@oxygen/shared`):

| Role | Capabilities |
|-------|----------------|
| Event admin | `event.view`, `event.manage`, `courses.view`, `courses.edit`, `courses.review`, `race.operate`, `results.view` |
| Course setter | `event.view`, `courses.view`, `courses.edit`, `courses.review` |
| Race crew | `event.view`, `race.operate`, `results.view` |
| Member | `event.view`, `results.view` |

Race crew registers runners (`runner.create` needs `race.operate`, like a
station's queued `runner.registered`); editing a runner (`runner.update`,
`bulkUpdate`) and deleting one stay Event admin.

Instance admins receive every capability on every event, **except the course
capabilities before the [course release](#course-release)**. `AUTH_MODE=off`
bypasses checks (all capabilities).

**`courses.review`** (the controller's capability, slice D decision 4):
`control.check` (field check-off) and writing a control's `notes`. Every
other course and control write needs `courses.edit`, so a controller is
a custom role with `courses.view` + `courses.review` — it can check off
controls and leave notes but not move them. The migration
`20261031120000_course_structure` added it to the two seeded roles above.

**Post-race rule:** if `event.date` is before today at the venue (the event's
`time_zone`) **or** the event has at least one finished-status runner, every
invited user also gains `event.view` and `results.view`. Mutating capabilities
(`event.manage`, `courses.edit`, `courses.review`, `race.operate`) are never added this way.

### Course release

Course layout is embargoed until **midnight after the event date, in the
event's own time zone** (`coursesReleased` in `packages/api/src/permissions.ts`;
`courseReleaseDate` names that day). Until then `courses.view`, `courses.edit`
and `courses.review` come **only from an explicit grant**: an
`event_permissions` row whose role holds them, directly or through a club
group. That covers the creator's automatic Event admin grant and any Event
admin or Course setter grant. It does **not** cover:

- instance admins: they keep every other capability (they can manage the event,
  see entries, start lists and results) but get no course capability;
- the post-race rule: a first finisher opens results, not courses;
- the venue box's vouching for its caller (`venueForwarder`).

From the release day on, every signed-in user also gains `courses.view` and
instance admins hold everything again. Instance admins also hold the course
capabilities without a grant (`adminCoursesOpen`):

- on a Test Lab event (`is_test_event`, synthetic data). It is not opened to
  every user before its date, so it stays out of their event list.
  `setTestEvent` refuses to turn the mark on for a caller without
  `courses.view` once the event has courses or controls;
- on a venue box (`NODE_ROLE=venue`) with login on. The box is the organiser's
  machine at the arena, and the event's grants do not travel with a checkout,
  so without this nobody on the box could print or show a course map on race day.

`AUTH_MODE=off` (a venue box with login off) is unchanged: everything. This is
the hook for a later "published to Livelox" release. While the courses are hidden,
`setTimeSettings` refuses any date or time-zone change that moves the release
instant earlier (`courseReleaseInstant`: an earlier date, a zone further east,
or both together), not only one that opens the embargo at once, unless the
caller holds `courses.view`. A change that keeps or delays the release is open
to every `event.manage` holder; a later date hides released courses again, and
also closes the post-race view (`isEventCompleted`) until the new date passes
or someone finishes.

The kiosk key is treated as an explicit grant by the event's organiser
(Marcus, 2026-11-29): a matching key still opens the course list, the course
map and the graphics before release. **Anyone holding the kiosk link sees every
course**, so before the race keep `?k=` URLs off public screens and QR codes
that runners who have not started can reach, and rotate the key
(`competition.regenerateKioskKey`) if one leaks. Because the key opens the
courses, `getKioskKey` and `regenerateKioskKey` need `courses.view` as well as
`event.manage`: an instance admin cannot hand the courses out through a kiosk
link before release without first granting themselves a course role.

What counts as course layout: everything behind `courses.view` (courses,
controls and their coordinates, course maps and print jobs, descriptions PDF,
course export, overprint cuts, course objects, graphics, map patches, the
event's map document and its import jobs), plus three paths that used other
gates and now also need `courses.view`: `course.downloadMap` and
`/api/map-sources/:hash` (the OCAD source can carry the course setting),
`/api/backup/*` (the dump holds courses and controls), and the GPS waypoint
reads `tracks.getRoutePreview`, `getClassRoutes` and `routeByRunner` (a route
traces the controls). Not layout, and unchanged: course names, lengths, climb
and control counts (`course.summaries`, on `event.view`), which class runs which
course (`class.list`), each course's sequence of control codes (`competition.dashboard`'s
expected positions, the same codes split results show), entries, start lists, results with splits by control
code, and the Eventor and LiveResults uploads.

In the web client a user without `courses.view` sees the Courses tab with
`CoursesEmbargoPane`: the release date, the course summaries, and for an event
manager a **Give myself the Course setter role** button
(`permission.grantSelfCourseSetter`, recorded with `grantedBy` in the grant
list). Map panels show a "hidden until the day after the race" notice instead
of querying. `permission.courseRelease` answers `{ released, releaseDate,
canViewCourses, canSelfGrant }`.

Creating an event (`competition.create` / `eventor.importEvent`) auto-grants
**Event admin** to the creator. `competition.list` only returns events where
the user has any effective capability (directly or through a club group);
the payload includes `canManage` when they have `event.manage`.

Event admins manage grants on the Event page. Custom role CRUD is not in the
UI yet; the `permission_groups` table already supports extra rows.

### Club user groups

`club_user_groups` + `club_user_group_members` define named sets of users
("Trainers", "Board", …), managed on the **Groups** tab of the settings page
(`/settings?tab=groups`). A grant row (`event_permissions`) targets exactly one of
`user_id` / `club_group_id` (enforced by a CHECK constraint). Group grants
are resolved **live**: capability checks match
`clubGroup.members.some(userId)`, so adding or removing a member takes
effect immediately on every event the group has a role on, with no grant
rows to update. Deleting a group cascades its grants away.

Because membership gates event permissions, group CRUD and membership
mutations require an instance admin (`adminProcedure`); any authed user can
read the list (the grant form and the library tab need it). Members must first
be invited through **Settings → Users**. When an admin enters an unknown email
on the Groups tab, **Invite and add** composes `users.invite` with the membership
mutation and retries the add.

### Kiosk key

`events.kiosk_key` is a random token. Event admins generate/rotate it
(`competition.regenerateKioskKey`) and put `?k=` on kiosk and start-screen
URLs. The web client sends `x-kiosk-key`. Middleware accepts a matching key
**or** a logged-in user with the relevant capability (`kioskOrCapProcedure`).
Identity-less devices without a key see an error pane (`kiosk-key-required`).

A key-only device is **display-only** apart from its own outbox, and it
cannot read the runner directory (`eventor.runnerDbDump` and the lookups need
`race.operate`): it cannot call
`cardReadout.storeReadout`, `cardReadout.applyResult`, `race.recordFinish` or
`events.push` (all need a signed-in user, or the node secret for a peer;
`recordFinish` was kiosk-key callable
until work package 2, which closed API-13), and it does not queue `result.applied`. A standalone kiosk
that loses the server keeps its `card.read` entries on the device; they are sent
when an operator signs in on the same browser profile. A venue box runs with
auth off, where none of this applies. Pinned by a test in
`permissions.test.ts`.

The key covers everything the kiosk renders after a readout, including the
course map, also before the [course release](#course-release) (the key is the
organiser's explicit grant; anyone with the link sees the courses): the read-only course/map procedures (`course.list`,
`mapMetadata`, `mapFileInfo`, `controlCoordinates`,
`controlCompletionStatus`, `getOverprintCuts`, `getOverprint`, `class.list`) sit on
`kioskOr*` procedures, and the map document fetch sends `x-kiosk-key`
itself (`lib/map-document-cache.ts`). The graphic routes
(`/api/maps/:nameId/graphics/:id`, `…/print.png`, `…/thumb.png`) accept it
too (J2): the event's own graphics and any club graphic by id
([course-maps.md](../course-maps.md) API). Mutations never accept the key.

### Runner directory and Eventor browse

With `AUTH_AUTO_PROVISION=member` (the documented deploy) "signed in" means
"anyone the proxy admits", so personal-data lookups need a capability, not just
a user:

| Procedures | Gate |
|------------|------|
| `eventor.runnerDbDump`, `searchRunnerDb`, `lookupByCardNo`, `clubMembers` (names, birth years, card numbers) | `race.operate`, event header required; **no kiosk key** (the kiosk looks cards up through `race.lookupByCard` and does not prefetch the dump) |
| `eventor.syncRunnerDb`, `runnerDbStatus` | `event.manage`; one sync at a time **per API process** (a second call on that process is `CONFLICT`; a cluster-wide lock is a follow-up) |
| `club.searchDirectory` (club names only), `eventor.events` / `searchEvents` / `eventDetail` / `fetchEntryHistory`, `registrationTrends.*`, `event.dbStatus` | any signed-in user |

Race crew registers runners, so the registration dialog's lookups work for
them; for anyone else a refused lookup leaves manual entry.

### REST protection

| Route | Required |
|-------|----------|
| `/api/backup/*` | `event.manage` and `courses.view` (the dump holds the courses: before the [course release](#course-release) only an explicit grant); **instance admin** if the event's current map was copied from the club library (the dump contains the OCAD blob) |
| `/api/export/course-data` | `courses.view` |
| `/api/map-sources/:hash` | `event.manage` and `courses.view` on an event whose map is that source (`?event=` / `x-event-id`), **instance admin** if it was copied from the club library; or the uploader of a club map version with that source, or an instance admin. Never the kiosk key. See [map-storage.md](../map-storage.md) §4.4 |
| `/api/maps/:nameId/graphics/:id[/print.png\|/thumb.png]` | `courses.view`, or the event's kiosk key (J2). All three answer `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `X-Content-Type-Options: nosniff`; the raw route also `Content-Disposition: attachment` for an SVG (CRS-003) |
| `/api/club/graphics/:id/thumb.png` | any signed-in user (`assertClubRestAccess`), no event and never a kiosk key: a club graphic at most 256 px for the club's Map templates page (K10a, [course-layout.md](../course-layout.md) §9 "The club's page"); an event's graphic is 404. The same headers as the event's thumbnail |
| `/health`, `/ready`, `/api/version`, `/api/club-logo/*` | open |

Every API response carries `X-Content-Type-Options: nosniff` (a global
`onSend` hook). There is no application-wide CSP yet.

`course.downloadMap` requires `event.manage` and `courses.view`, and instance admin when
`map_files.from_club_library` is set. `clubMap.download` matches delete:
uploader or instance admin. Tiles and previews are rendered views and stay
on the existing capability / invited-user gates — they are not the source
file. See [system/club-library.md](club-library.md#ocad-source-files).

`events.push` (the journal sink) is not an `eventProcedure`; see
[Journal push](#journal-push). Instance `users` and Eventor API-key admin are
`adminProcedure`: `eventor.validateKey`, `eventor.setKey` and
`eventor.clearKey` back the **Settings → Eventor** tab
(`/settings?tab=eventor`), which is hidden from members like the Users
and Maintenance tabs. `eventor.keyStatus` / `eventor.getKey` are
`authedProcedure` — they only say whether a key exists, and the import
panel and registration dialog need that for any invited user.

## Journal push

`events.push` is the sink for a station's outbox drain and for a peer node's
shipper. It authenticates itself (`publicEventProcedure`, not
`authedProcedure`), in this order:

1. **A node secret is presented** (`x-oxygen-sync-secret`). A wrong secret is
   `UNAUTHORIZED` (compared in constant time, like the kiosk key and
   `events.since`); a secret presented to a node with no `SYNC_SHARED_SECRET`
   is `PRECONDITION_FAILED`. Neither falls through to the user path, so a
   misconfigured box shows a clear error instead of every entry coming back
   `FORBIDDEN`. A valid secret is a peer node: no user needed (it works on an
   invite-only cloud), every entry type is accepted.
2. **No secret.** With auth on a signed-in user is required (`UNAUTHORIZED`
   otherwise; a kiosk key alone cannot push, D11). Each entry then needs the
   capability its type maps to (`journalCapabilities.ts`); with auth off every
   capability is held.

| Entry type | Capability |
|---|---|
| `card.read`, `result.applied`, `finish.recorded`, `finish.adjusted`, `start.recorded`, `punch.recorded` / `removed` / `updated`, `runner.registered` | `race.operate` |
| `start.adjusted`, `runner.updated`, `runner.deleted`, `class.upserted` | `event.manage` |
| `course.upserted`, `control.upserted`, `reference.imported` | `courses.edit` (`reference.imported` with a non-empty `classes[]` also needs `event.manage`: it writes whole class rows) |
| any other type | refused |

The table mirrors the online procedures: a queued entry is never a way around
the gate of the call it replaces. One exception: a `runner.updated` whose
`fields` is exactly `{ finishTime }` (the finish station's confirmed
overwrite, online `race.recordFinish`) needs only `race.operate`.

An entry whose id is already journaled under this event answers `synced`
before the capability check (a role revoked since does not turn an applied
entry red); the competition check still applies to it.

A refusal does not fail the request. The entry comes back in `failed[]` as
`{ id, error, capability? }` with a stable code and the batch carries on, so
one missing role does not block the rest of a queue; nothing was written, the
entry stays on the sender, and once the role is granted the same id syncs.

| `error` | Meaning |
|---|---|
| `FORBIDDEN` | the user lacks `capability` |
| `COMPETITION_MISMATCH` | the entry's `competitionId` is not the request's event (both paths) |
| `ENTRY_IN_OTHER_EVENT` | the entry id is already journaled under another event |
| `ROW_IN_OTHER_EVENT` | the entry addresses a row (runner, punch, class, course, control) of another event |
| `INVALID_PAYLOAD` | malformed payload, or a reference to a row outside the event |
| `APPLY_FAILED` | the apply threw; the message is only in the server log |

An empty `events` array answers `{ synced: [], failed: [], serverTimeMs }` for
any signed-in user (the clients' clock probe). Details of the ingest
(transaction, ordering) are in
[offline-architecture.md](offline-architecture.md#the-journal).

# Restore points

A restore point is an event's course setting and layout as they were at one moment, kept in the event's own database so that a large change can be taken back in one step. It exists because an MCP client can change fifty things in a minute ([mcp.md](mcp.md)), and because Undo in the course editor covers only what that editor did.

It is not a backup: it is gone with the event, it holds nothing about the race, and the event's backup file leaves it out ([ops/backup-restore.md](../ops/backup-restore.md)).

The code is `packages/api/src/restore-points/` and `routers/restorePoint.ts`.

## 1. What a point holds

| Held, and put back | Not held, and never touched |
|---|---|
| Controls; courses with their controls, structure and variants | Runners, teams, cards, readouts, punches, starts, finishes, results |
| Of a class: its course, print scale and sheet template | Everything else about a class, and which classes there are |
| Printed maps, the event's templates, page objects, map objects | The club's maps, images and templates |
| The event's own images, with their bytes | The event's map, its corrections and colour settings |
| Routes that somebody drew between two controls | Automatic routes and computed climb: worked out again after a restore |
| The event's overprint sizes, cuts and print quality | The event's other settings, access, units, journal, field marks, tracks |

Rows that were removed (`removed: true`) are not in it. What follows from the rest is not in it either: which variants a class may run is worked out from its course after a restore.

## 2. How it is stored

### 2.1 The format

`restore_points.data` is gzipped JSON, `{ format, content }`. `content` has a list of rows per part, the event's print columns, and the hash of the map the positions belong to. A row is the table's columns by their Prisma names, with a `BigInt` as a decimal string and a time as ISO text, without `event_id`, `version` and `updated_at`. An image is its row without the bytes, with their sha256; the bytes are in `restore_point_blobs`, once per event and content.

`digest` is the sha256 of the content with rows and keys in a fixed order. Two points of the same state have the same digest whenever they were made.

`format` goes up when what is stored changes its meaning. A new column needs nothing: a restore leaves a column alone that the point does not name, and drops one that the table no longer has. **A migration that rewrites the data of a table in section 1 must do the same to the points, or delete them** (`DELETE FROM restore_points`).

### 2.2 Making one

`takePoint` reads everything in one `REPEATABLE READ` transaction, so a point is one moment also while others edit. When the newest point has the same digest, that one is the answer and nothing is stored; a name given by hand is put on it if it has none. A point over 8 MiB packed is refused.

`kind` is `manual`, `auto` (section 2.4) or `restore` (what was there before a restore); `via` is `web` or `mcp`; `created_by` is the user.

### 2.3 How long it is kept

20 points per event, for 30 days. When a new one is stored, those that are too old go, then those over 20: the oldest automatic ones first, then the oldest. The newest always stays, and so does the one that a restore is going back to. An image's bytes go with the last point that has them.

### 2.4 Before an MCP client's edits

`oxygen_write` and `oxygen_danger` make a point of kind `auto` before a batch that has an operation on what a point holds (`HELD_AREAS` in `mcp/auto-point.ts`; a test holds the list against the routers), when one of these is so:

- The connection, that is the same user and program, has not edited the event through MCP for 15 minutes. A point stands at the start of each session.
- The batch has more than five such operations, and the newest point is 15 minutes old or more.
- The operation is destructive. A restore is not among them: it saves the state itself.

The answer names it in `restorePoint: { id, createdAt }`, and so does each call's row in the log ([mcp.md](mcp.md) §7). When nothing has changed since the newest point, that one is named. When a point cannot be made nothing runs: `RESTORE_POINT_UNAVAILABLE`.

## 3. Comparing

`restorePoint.preview` says what a restore would do, by kind: what comes back, what gets its old form, what goes away, each with a count and up to 30 names; whether the print settings differ; `blocked`, the reasons of section 4.1; and `state`, the digest of the event as it is. A variant counts as its course. A class says only that its links change. No person is named.

## 4. Going back

`restorePoint.restore { id, expect? }` needs `event.manage` and `courses.edit`. It is one transaction. It takes the lease lock (no checkout starts under it), the course import's lock, the event's lock for points, and then every row it compares, so an edit that arrives in the meantime waits and is then refused for its old version. With `expect` (the `state` of a preview) it runs only while the event is still as it was shown; otherwise `CONFLICT`.

**The state before it is saved first**, as a point of kind `restore`, and its id is in the answer as `savedAs`. Going back to that one undoes the restore.

### 4.1 When it is refused

`PRECONDITION_FAILED`, with nothing changed:

| `reason` | When |
|---|---|
| `checkedOut` | The event is checked out to a venue box, or being checked in |
| `race` | Since the point was made a card was read, or a start, a finish, a punch or a result was recorded: the courses are then what was run. Entries and changes to runners do not count |
| `map` | The event has another map than at the point, so the positions would not fit it |

When it meets another write that it cannot wait for, or takes over a minute, it is undone as a whole and answers `TIMEOUT`: try again.

### 4.2 What it writes

Only what differs. A row that is back has its old id and number, so links, addresses and other rows' references hold.

- Controls and courses made since are removed as when somebody deletes them (`removed: true`), never dropped: a journal entry or a runner may name them. Maps, objects, templates, images and routes made since are deleted.
- A class made since stays. If its course goes, it has none.
- A runner's variant follows the class's course, as after an import. It is the only thing about a runner that can change, and it cannot once the race has begun (section 4.1).
- Every row written gets one new version. An editor that has the old one open gets `CONFLICT` for its next edit; rows that did not differ keep theirs.
- The journal gets one `reference.imported` with `replaceAll: false` ([offline-architecture.md](offline-architecture.md) "Reference data during a lease") with the controls, courses and classes that changed.

## 5. Procedures

| Procedure | Needs | MCP |
|---|---|---|
| `list` | `courses.view` | `read` |
| `create { label? }` | `courses.edit` | `write` |
| `preview { id }` | `courses.view` | `read` |
| `restore { id, expect? }` | `event.manage`, `courses.edit` | `destructive`, shown by `preview` |

All are the cloud's: a venue box forwards them (`cloud-ownership.ts`). A point cannot be deleted by hand.

## Tests

| What | Where |
|---|---|
| Format, digest, comparing, what is kept | `packages/api/src/__tests__/restore-point-format.test.ts` |
| What a point holds; images stored once; going back with ids and numbers, versions, journal, names that changed places, routes, variants; every refusal; a failure half way | `integration/restore-point.test.ts` |
| When an automatic one is due, and before which operations | `mcp-auto-point.test.ts`, `integration/mcp-restore-point.test.ts` |
| From an MCP client: shown, confirmed, and not when something has changed | `integration/mcp-danger.test.ts` |

## Pending

| Part | Row |
|---|---|
| The section on the Event page; other tabs told of a restore | Q8c |
| Going back across a change of map | Q10d |

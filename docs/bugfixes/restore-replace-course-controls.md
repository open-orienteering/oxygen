# Bugfix: `event:restore --replace` failed on any event with courses

## Symptoms

On 2026-12-10, pushing the final Lusseloppet from a laptop to the
production instance, `event:restore --replace` stopped in its first phase
on an event that already existed there. Nothing was changed (phase 1 is
one transaction), and the old copy had to be deleted by hand before a
plain restore. Any event with at least one course control fails the same
way:

```
restore failed: event and race data failed (nothing was restored):
ERROR:  update or delete on table "controls" violates foreign key constraint
        "course_controls_control_id_fkey" on table "course_controls"
```

The same delete sits under the purge of removed events (`event.purge`)
and a venue box's re-checkout (`sync/lease.ts`), so both fail the same way
on such a database.

## Cause

`--replace` deletes the existing event and relies on the foreign keys to
take its rows with it. `course_controls.control_id` was created
`ON DELETE RESTRICT`; `20260521_course_controls_cascade` switched it to
`CASCADE` because the restriction only ever fired on an event delete. But
`schema.prisma` kept `onDelete: Restrict` on `CourseControl.control`.

A database built with migrations is fine, which is why the round-trip test
passed. A database built or touched by `prisma db push` (`pnpm db:push`,
the showcase loader's `APPLY_SCHEMA=1`) takes the actions from
`schema.prisma` and has RESTRICT back, while `_prisma_migrations` still
lists every migration as applied, so `migrate deploy` never repairs it.
The production database was seeded from a dump of a dev database
(`docs/ops/deploy-gcp-cloud-run.md`), which is how a drifted constraint
can reach it. With RESTRICT, the event's cascade deletes its controls
while their `course_controls` rows still exist (the course side of the
cascade has not reached them yet), and the delete fails.

The failure was reproduced in a cloud test database by putting RESTRICT
back on that one key: the replace then fails exactly as above. Whether
production has RESTRICT today has not been read; the symptom matches.

## Fix

- `schema.prisma`: `CourseControl.control` is `onDelete: Cascade`, as the
  migrations have it, so `db push` no longer brings RESTRICT back.
- Migration `20261215120000_course_controls_cascade_heal` rebuilds the
  key with `ON DELETE CASCADE` only where it is not CASCADE already: a
  healthy database (CI, venue boxes) changes nothing and takes no lock; a
  drifted one (production, a dev database) is repaired at the next
  `migrate deploy`. The rebuild locks `course_controls` and `controls`
  while the key is checked (both are small), under a 10 s lock timeout,
  so a deploy that meets a long transaction fails with nothing changed
  instead of queueing every query; rerun it.
- The README quick start and the showcase loader's `APPLY_SCHEMA=1` now
  run `pnpm db:migrate`, not `db:push`; AGENTS.md says a pushed database
  is for scratch use only.
- `schema-delete-actions.test.ts` (integration) compares every foreign
  key's `ON DELETE` action in `schema.prisma` with the migrated database's
  through `prisma migrate diff`, so the two cannot drift apart again
  unnoticed. Checked against the old schema: it names this key.
- `backup-restore-roundtrip.test.ts` puts RESTRICT back, sees the replace
  fail with nothing changed, runs the heal migration and replaces the
  event with its courses and course controls intact.

## Not changed

`migrate diff` still reports other differences between `schema.prisma`
and the migrations: ON UPDATE actions on many keys, the
`runners_event_card_idx` index, the default of `teams.members`. None
changes what a delete does; they are left for a schema tidy-up.

A database that was pushed may also lack indexes the migrations made
(`runners_event_card_idx`, the partial `punches_oi_dedup_idx`), which
neither the heal nor the guard sees. Production should get a read-only
check of its keys and indexes against the migrations
(`docs/ops/deploy-gcp-cloud-run.md`, "Checking the schema against the
migrations"); its result goes here.

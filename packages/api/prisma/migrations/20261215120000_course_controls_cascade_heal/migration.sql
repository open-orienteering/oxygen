-- Re-assert ON DELETE CASCADE on course_controls.control_id.
--
-- 20260521_course_controls_cascade switched this foreign key from RESTRICT
-- to CASCADE, but schema.prisma kept `onDelete: Restrict`, so a database
-- built or touched by `prisma db push` (the showcase loader's
-- APPLY_SCHEMA=1, `pnpm db:push`) got RESTRICT back while its migration
-- history still reads as fully applied. The production database was seeded
-- from such a dev database (docs/ops/deploy-gcp-cloud-run.md). With
-- RESTRICT, deleting an event that has courses fails: the cascade deletes
-- the event's controls while their course_controls rows still exist. That
-- broke `event:restore --replace`, the purge of removed events and a venue
-- re-checkout (docs/bugfixes/restore-replace-course-controls.md).
--
-- Only a database whose key is not CASCADE is touched: a healthy one (CI,
-- venue boxes) changes nothing and takes no lock. The rebuild locks
-- course_controls and controls while the key is checked (both are small);
-- the lock timeout makes a deploy that meets a long transaction on them
-- fail (nothing changed, rerun) instead of queueing every query behind it.
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF (SELECT confdeltype FROM pg_constraint
       WHERE conname = 'course_controls_control_id_fkey'
         AND conrelid = 'oxygen.course_controls'::regclass) IS DISTINCT FROM 'c' THEN
    ALTER TABLE "oxygen"."course_controls"
      DROP CONSTRAINT IF EXISTS "course_controls_control_id_fkey",
      ADD CONSTRAINT "course_controls_control_id_fkey"
        FOREIGN KEY ("control_id") REFERENCES "oxygen"."controls"("id")
        ON DELETE CASCADE;
  END IF;
END $$;

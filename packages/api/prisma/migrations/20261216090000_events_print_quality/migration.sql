-- The event's export quality (slice M, M2b; docs/course-print.md §6.3 "Export quality"; the user's answer 8,
-- 2026-12-15: stored per event, every export point uses it). `draft` (300 dpi), `high` (600 dpi, the default),
-- `original` (no resampling).
-- Additive: a NOT NULL column with a constant default is a catalog-only change in PostgreSQL 11 and later (no
-- table rewrite, no long lock), and an insert by the previous image, which does not name the column, takes the
-- default. The check is validated against the default alone, so it cannot fail on existing rows.
ALTER TABLE "oxygen"."events" ADD COLUMN "print_quality" TEXT NOT NULL DEFAULT 'high';
ALTER TABLE "oxygen"."events" ADD CONSTRAINT "events_print_quality_check"
  CHECK ("print_quality" IN ('draft', 'high', 'original'));

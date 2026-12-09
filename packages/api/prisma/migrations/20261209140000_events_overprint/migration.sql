-- The event's overprint sizes (slice K, K13; docs/course-layout.md §10, research 11-layout-model §4).
-- `{ circle?, line?, number? }`: multipliers of the IOF dimensions of the course overprint (circle: 701, 703 and
-- 706; line: every 7xx line width; number: 704). `{}` = follow IOF, which is what every event drew before.
-- Additive: a NOT NULL column with a constant default is a catalog-only change in PostgreSQL 11 and later (no
-- table rewrite), and an insert by the previous image, which does not name the column, takes the default.
-- The check keeps "no value" to one form, `{}`: no SQL NULL and no JSON null, array or scalar. It is validated
-- against the default alone, so it cannot fail on existing rows.
ALTER TABLE "oxygen"."events" ADD COLUMN "overprint" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "oxygen"."events" ADD CONSTRAINT "events_overprint_check"
  CHECK (jsonb_typeof("overprint") = 'object');

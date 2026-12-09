-- A map's own layout (slice K, K4a; docs/course-maps.md "Data model", research 11-layout-model §4).
-- NULL = a legacy row: its layout is the template merged with the row's `overrides` and `objects`, as before.
-- An object = a flat row: the layout is read from here alone. Nothing writes it before K7.
-- Additive: a nullable column without a default (catalog only). The check keeps a JSON `null` out, so that
-- "IS NULL" in SQL and `null` in the application always agree; it scans the table once (sheet rows are few).
ALTER TABLE "oxygen"."course_maps" ADD COLUMN "layout" JSONB;
ALTER TABLE "oxygen"."course_maps" ADD CONSTRAINT "course_maps_layout_check"
  CHECK ("layout" IS NULL OR jsonb_typeof("layout") = 'object');

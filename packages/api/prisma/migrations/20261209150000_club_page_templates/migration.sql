-- The club's page templates (slice K, row K8a; docs/course-layout.md §9;
-- research 11-layout-model.md §4). Page furniture that is copied into a
-- map: a paper, objects, and optionally the control description's spot,
-- the map frame and the margin. No print scale and no overprint sizes.
-- The club's, not an event's: no event_id, no seq, no version token.
-- Cloud-owned; not in a venue checkout snapshot or an event dump.
-- Additive: a new table an older image never reads, so an image
-- rollback is safe. The old club_map_templates is left untouched (its
-- rows are read through a normaliser until K16 converts them).
CREATE TABLE "oxygen"."club_page_templates" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    -- pageTemplateSchema (packages/shared/src/course-maps/template.ts), camelCase keys.
    "payload" JSONB NOT NULL,
    -- club_map_templates.id this row was converted from (K16), else NULL.
    -- No FK: that table is dropped in the drop release.
    "legacy_id" BIGINT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "club_page_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "club_page_templates_created_by_fkey"
      FOREIGN KEY ("created_by") REFERENCES "oxygen"."users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE,
    -- A JSON null, an array or a scalar is refused: Prisma can write a JSON
    -- null into a required JSON column.
    CONSTRAINT "club_page_templates_payload_check" CHECK (jsonb_typeof("payload") = 'object'),
    CONSTRAINT "club_page_templates_name_check" CHECK (btrim("name") <> '')
);

CREATE UNIQUE INDEX "club_page_templates_name_key"
  ON "oxygen"."club_page_templates"("name");
-- One converted row per old row (NULLs are distinct).
CREATE UNIQUE INDEX "club_page_templates_legacy_id_key"
  ON "oxygen"."club_page_templates"("legacy_id");

CREATE TRIGGER trg_club_page_templates_updated_at
  BEFORE UPDATE ON "oxygen"."club_page_templates"
  FOR EACH ROW EXECUTE FUNCTION "oxygen"."set_updated_at"();

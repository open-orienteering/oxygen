-- Shared page objects (slice K, row K5a; docs/course-maps.md "Shared page
-- objects"; research 11-layout-model.md §4). A page object that several
-- maps draw is a row here instead of a copy in each map: its scope names
-- the maps, its paper the size and orientation it was placed on. Modelled
-- on course_objects. Cloud-owned, not journaled. Additive: a new table an
-- older image never reads, so an image rollback is safe.
CREATE TABLE "oxygen"."page_objects" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "event_id" BIGINT NOT NULL,
    "seq" INTEGER NOT NULL DEFAULT 0,
    -- A layout object (CourseMapObject), page mm.
    "object" JSONB NOT NULL,
    -- { "courses": "all" | [uuid], "allControls"?: true, "setter"?: true };
    -- no FK (JSONB): a removed course simply matches nothing.
    "scope" JSONB NOT NULL,
    -- The paper it was placed on: "A4-portrait", "custom210x297-portrait".
    -- A map draws it only on the same paper.
    "paper" TEXT NOT NULL,
    -- Draw order among the shared objects of a map (then id).
    "z" INTEGER NOT NULL DEFAULT 0,
    -- Optimistic-concurrency token: an HLC minted on every write.
    "version" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "page_objects_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "page_objects_event_id_fkey"
      FOREIGN KEY ("event_id") REFERENCES "oxygen"."events"("id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    -- A JSON null, an array or a scalar is refused: Prisma can write a JSON
    -- null into a required JSON column.
    CONSTRAINT "page_objects_object_check" CHECK (jsonb_typeof("object") = 'object'),
    CONSTRAINT "page_objects_scope_check" CHECK (jsonb_typeof("scope") = 'object'),
    CONSTRAINT "page_objects_paper_check" CHECK ("paper" <> '')
);

CREATE UNIQUE INDEX "page_objects_event_id_seq_key"
  ON "oxygen"."page_objects"("event_id", "seq");
CREATE INDEX "page_objects_event_id_z_id_idx"
  ON "oxygen"."page_objects"("event_id", "z", "id");

CREATE TRIGGER trg_page_objects_seq
  BEFORE INSERT ON "oxygen"."page_objects"
  FOR EACH ROW EXECUTE FUNCTION "oxygen"."allocate_event_seq"();
CREATE TRIGGER trg_page_objects_updated_at
  BEFORE UPDATE ON "oxygen"."page_objects"
  FOR EACH ROW EXECUTE FUNCTION "oxygen"."set_updated_at"();

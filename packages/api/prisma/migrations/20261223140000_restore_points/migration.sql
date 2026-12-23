-- Restore points (slice Q, row Q8a; docs/system/restore-points.md): an event's
-- course setting and layout as they were, packed, and the bytes of its own
-- images once per event and content. Not in the per-event dump.
-- Additive: new tables an older image never reads.
CREATE TABLE "oxygen"."restore_points" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "event_id" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    -- A user id, no FK (as journal.actor_id).
    "created_by" UUID,
    "via" TEXT NOT NULL,
    -- The journal's head when it was made: a race entry after it blocks a restore.
    "journal_seq" BIGINT NOT NULL,
    "format" INTEGER NOT NULL,
    -- sha256 of the content: the same state is not stored twice in a row.
    "digest" TEXT NOT NULL,
    -- The map the positions belong to. Not a reference that keeps the document.
    "document_hash" TEXT,
    "counts" JSONB NOT NULL,
    "graphic_hashes" TEXT[] NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    -- When the event last went back to it; open tabs watch the newest.
    "restored_at" TIMESTAMPTZ(6),

    CONSTRAINT "restore_points_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restore_points_kind_check" CHECK ("kind" IN ('manual', 'auto', 'restore')),
    CONSTRAINT "restore_points_via_check" CHECK ("via" IN ('web', 'mcp'))
);
-- Packed already: do not try again.
ALTER TABLE "oxygen"."restore_points" ALTER COLUMN "data" SET STORAGE EXTERNAL;
CREATE INDEX "restore_points_event_id_created_at_idx" ON "oxygen"."restore_points"("event_id", "created_at" DESC);
ALTER TABLE "oxygen"."restore_points" ADD CONSTRAINT "restore_points_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "oxygen"."events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "oxygen"."restore_point_blobs" (
    "event_id" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "restore_point_blobs_pkey" PRIMARY KEY ("event_id", "sha256")
);
ALTER TABLE "oxygen"."restore_point_blobs" ADD CONSTRAINT "restore_point_blobs_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "oxygen"."events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

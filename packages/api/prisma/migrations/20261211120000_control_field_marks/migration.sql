-- Field marks (slice L, row L1; docs/course-editor.md §9 "Field tasks"):
-- a control put out in the forest or collected, one append-only row per tap
-- or GPS mark; the newest row by `marked_at` is the state. Cloud-owned, not
-- journaled, not in the checkout snapshot; in the per-event dump. Additive:
-- a new table an older image never reads.
CREATE TABLE "oxygen"."control_field_marks" (
    -- Minted by the device (the write's op id): a replay inserts nothing.
    "id" UUID NOT NULL,
    "event_id" BIGINT NOT NULL,
    "control_id" UUID NOT NULL,
    "mark" TEXT NOT NULL,
    "is_set" BOOLEAN NOT NULL,
    -- When it happened on the device, clamped by the server.
    "marked_at" TIMESTAMPTZ(6) NOT NULL,
    -- A user id, no FK (as controls.checked_by).
    "marked_by" UUID,
    "via" TEXT NOT NULL,
    -- A GPS mark's fix { lat, lng, accuracyM, distanceM }.
    "fix" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "control_field_marks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "control_field_marks_event_id_fkey"
      FOREIGN KEY ("event_id") REFERENCES "oxygen"."events"("id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "control_field_marks_control_id_fkey"
      FOREIGN KEY ("control_id") REFERENCES "oxygen"."controls"("id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "control_field_marks_mark_check" CHECK ("mark" IN ('out', 'collected')),
    CONSTRAINT "control_field_marks_via_check" CHECK ("via" IN ('tap', 'gps')),
    CONSTRAINT "control_field_marks_fix_check" CHECK ("fix" IS NULL OR jsonb_typeof("fix") = 'object')
);

-- The newest row per control and mark.
CREATE INDEX "control_field_marks_event_id_control_id_mark_marked_at_idx"
  ON "oxygen"."control_field_marks"("event_id", "control_id", "mark", "marked_at");

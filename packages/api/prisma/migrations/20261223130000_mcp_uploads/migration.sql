-- Files on their way into an MCP call (slice Q, row Q7; docs/system/mcp.md
-- §6.7): one row per upload slot. The bytes are here from the PUT until an edit
-- has used them, at most an hour. Not in the per-event dump.
-- Additive: a new table an older image never reads.
CREATE TABLE "oxygen"."mcp_uploads" (
    -- What an input names as {"$file": id}. No credential.
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "event_id" BIGINT NOT NULL,
    -- sha256 of the token in the PUT address; the token itself is kept nowhere.
    "token_hash" TEXT NOT NULL,
    -- A user id, no FK (as mcp_calls.user_id).
    "user_id" UUID,
    -- The connection, once connections are rows (row Q6b).
    "grant_id" UUID,
    "purpose" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Until when the slot takes a file; after the PUT, until when the file holds.
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "uploaded_at" TIMESTAMPTZ(6),
    "used_at" TIMESTAMPTZ(6),
    "type" TEXT,
    "size_bytes" INTEGER,
    "sha256" TEXT,
    "bytes" BYTEA,

    CONSTRAINT "mcp_uploads_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mcp_uploads_purpose_check" CHECK ("purpose" IN ('graphic', 'courses'))
);

CREATE UNIQUE INDEX "mcp_uploads_token_hash_key" ON "oxygen"."mcp_uploads"("token_hash");
CREATE INDEX "mcp_uploads_event_id_idx" ON "oxygen"."mcp_uploads"("event_id");
CREATE INDEX "mcp_uploads_expires_at_idx" ON "oxygen"."mcp_uploads"("expires_at");

ALTER TABLE "oxygen"."mcp_uploads" ADD CONSTRAINT "mcp_uploads_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "oxygen"."events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

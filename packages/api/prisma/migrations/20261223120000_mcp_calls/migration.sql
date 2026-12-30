-- The MCP call log (slice Q, row Q4a; docs/system/mcp.md §7): one row per
-- operation an MCP client ran, previewed or was refused, and one per call of
-- the other tools. Keyed by the event's name id as text, so the trail outlives
-- the event; not in the per-event dump. Rows older than MCP_LOG_DAYS go.
-- Additive: a new table an older image never reads.
CREATE TABLE "oxygen"."mcp_calls" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- A user id, no FK (as journal.actor_id).
    "user_id" UUID,
    -- The connection, once connections are rows (row Q6b).
    "grant_id" UUID,
    "client_name" TEXT NOT NULL DEFAULT '',
    "client_version" TEXT NOT NULL DEFAULT '',
    "tool" TEXT NOT NULL,
    "op" TEXT,
    "event_name_id" TEXT,
    "risk" TEXT,
    -- The operations of one tool call.
    "batch_id" UUID NOT NULL,
    "batch_index" INTEGER NOT NULL DEFAULT 0,
    -- The input, shortened; an outline when it names people, nothing when it holds a credential.
    "args" JSONB,
    "args_digest" TEXT,
    "outcome" TEXT NOT NULL,
    "error_code" TEXT,
    "duration_ms" INTEGER,
    -- The first and last version token the operation minted: how a row's version leads back to the call.
    "token_first" BIGINT,
    "token_last" BIGINT,
    -- A preview: the hash of its confirmation code, what it showed, how long it holds.
    "confirm_hash" TEXT,
    "state_digest" TEXT,
    "expires_at" TIMESTAMPTZ(6),
    -- The run that a preview led to names the preview; unique, so a code works once.
    "confirms_id" UUID,

    CONSTRAINT "mcp_calls_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mcp_calls_outcome_check" CHECK ("outcome" IN ('started', 'ok', 'error', 'refused', 'preview'))
);

CREATE UNIQUE INDEX "mcp_calls_confirm_hash_key" ON "oxygen"."mcp_calls"("confirm_hash");
CREATE UNIQUE INDEX "mcp_calls_confirms_id_key" ON "oxygen"."mcp_calls"("confirms_id");
CREATE INDEX "mcp_calls_event_name_id_at_idx" ON "oxygen"."mcp_calls"("event_name_id", "at" DESC);
CREATE INDEX "mcp_calls_at_idx" ON "oxygen"."mcp_calls"("at");
CREATE INDEX "mcp_calls_event_name_id_token_last_idx" ON "oxygen"."mcp_calls"("event_name_id", "token_last");

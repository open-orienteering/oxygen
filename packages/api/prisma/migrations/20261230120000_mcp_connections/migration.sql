-- Connections of MCP clients that signed in (slice Q, row Q6b;
-- docs/system/mcp.md §9). Per instance: not in an event's dump.
-- Additive: four tables an older image never reads, a nullable column and an
-- index on mcp_calls. The foreign keys take a short lock on users and events.

-- One approval of one client by one user.
CREATE TABLE "oxygen"."mcp_grants" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    -- The address of the client's own document about itself.
    "client_id" TEXT NOT NULL,
    -- What that document calls it: the client's word, not a fact.
    "client_name" TEXT NOT NULL DEFAULT '',
    "redirect_uri" TEXT NOT NULL,
    -- The MCP address the tokens are good for.
    "resource" TEXT NOT NULL,
    "scopes" TEXT[] NOT NULL,
    -- Said outright: were it "no rows below", deleting the one event of a
    -- connection would open all the others to it.
    "all_events" BOOLEAN NOT NULL,
    "approved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- When the client fetched its first token; null while only the page was answered.
    "activated_at" TIMESTAMPTZ(6),
    "last_used_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    -- A user id, no FK (as mcp_calls.user_id); null when Oxygen or the client did it.
    "revoked_by" UUID,
    "revoke_reason" TEXT,

    CONSTRAINT "mcp_grants_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "mcp_grants_user_id_revoked_at_idx" ON "oxygen"."mcp_grants"("user_id", "revoked_at");

-- The events of a connection that is not for all of them.
CREATE TABLE "oxygen"."mcp_grant_events" (
    "grant_id" UUID NOT NULL,
    "event_id" BIGINT NOT NULL,

    CONSTRAINT "mcp_grant_events_pkey" PRIMARY KEY ("grant_id", "event_id")
);
CREATE INDEX "mcp_grant_events_event_id_idx" ON "oxygen"."mcp_grant_events"("event_id");

-- Access and refresh tokens, by their sha256. The tokens themselves are kept nowhere.
CREATE TABLE "oxygen"."mcp_tokens" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "grant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    -- A refresh token: when it was exchanged, and the one it came from.
    "used_at" TIMESTAMPTZ(6),
    "parent_id" UUID,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "mcp_tokens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mcp_tokens_kind_check" CHECK ("kind" IN ('access', 'refresh'))
);
CREATE UNIQUE INDEX "mcp_tokens_token_hash_key" ON "oxygen"."mcp_tokens"("token_hash");
CREATE INDEX "mcp_tokens_grant_id_idx" ON "oxygen"."mcp_tokens"("grant_id");
CREATE INDEX "mcp_tokens_parent_id_idx" ON "oxygen"."mcp_tokens"("parent_id");
CREATE INDEX "mcp_tokens_expires_at_idx" ON "oxygen"."mcp_tokens"("expires_at");

-- The code a browser carries from the approval page to the client: a minute, once.
CREATE TABLE "oxygen"."mcp_auth_codes" (
    "code_hash" TEXT NOT NULL,
    "grant_id" UUID NOT NULL,
    "code_challenge" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),

    CONSTRAINT "mcp_auth_codes_pkey" PRIMARY KEY ("code_hash")
);
CREATE INDEX "mcp_auth_codes_grant_id_idx" ON "oxygen"."mcp_auth_codes"("grant_id");

ALTER TABLE "oxygen"."mcp_grants" ADD CONSTRAINT "mcp_grants_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "oxygen"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "oxygen"."mcp_grant_events" ADD CONSTRAINT "mcp_grant_events_grant_id_fkey"
    FOREIGN KEY ("grant_id") REFERENCES "oxygen"."mcp_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "oxygen"."mcp_grant_events" ADD CONSTRAINT "mcp_grant_events_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "oxygen"."events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "oxygen"."mcp_tokens" ADD CONSTRAINT "mcp_tokens_grant_id_fkey"
    FOREIGN KEY ("grant_id") REFERENCES "oxygen"."mcp_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "oxygen"."mcp_auth_codes" ADD CONSTRAINT "mcp_auth_codes_grant_id_fkey"
    FOREIGN KEY ("grant_id") REFERENCES "oxygen"."mcp_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The log also holds sign-ins, with the address they came from.
ALTER TABLE "oxygen"."mcp_calls" ADD COLUMN "remote_addr" TEXT;
CREATE INDEX "mcp_calls_grant_id_at_idx" ON "oxygen"."mcp_calls"("grant_id", "at" DESC);
CREATE INDEX "mcp_uploads_grant_id_idx" ON "oxygen"."mcp_uploads"("grant_id");

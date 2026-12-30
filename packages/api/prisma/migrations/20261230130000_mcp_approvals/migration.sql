-- What a user is asked on Oxygen's own page before a signed-in connection does
-- something risky (slice Q, row Q6h; docs/system/mcp.md §6.7). Additive: one
-- table an older image never reads. The foreign key takes a short lock on mcp_calls.

CREATE TABLE "oxygen"."mcp_approvals" (
    -- The preview in the call log; who, which connection, event and how long are there.
    "call_id" UUID NOT NULL,
    -- What the page shows; taken away once the user has answered.
    "shown" JSONB,
    -- 'approved' or 'denied'; null while nobody answered. Set once.
    "decision" TEXT,
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "mcp_approvals_pkey" PRIMARY KEY ("call_id"),
    CONSTRAINT "mcp_approvals_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "oxygen"."mcp_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

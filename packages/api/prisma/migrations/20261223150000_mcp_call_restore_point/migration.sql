-- The restore point an MCP client's edits can be taken back to (slice Q, row
-- Q8b; docs/system/mcp.md §7). No foreign key: the log outlives the point.
-- Additive: a nullable column an older image never reads.
ALTER TABLE "oxygen"."mcp_calls" ADD COLUMN "restore_point_id" UUID;

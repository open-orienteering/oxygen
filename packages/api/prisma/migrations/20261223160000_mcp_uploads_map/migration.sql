-- A place for a map file (docs/system/mcp.md §6.7). Its bytes go to "map_sources", so "bytes" stays null.
ALTER TABLE "oxygen"."mcp_uploads"
    DROP CONSTRAINT "mcp_uploads_purpose_check",
    ADD CONSTRAINT "mcp_uploads_purpose_check" CHECK ("purpose" IN ('graphic', 'courses', 'map'));

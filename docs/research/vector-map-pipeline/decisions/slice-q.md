# Decision log: Slice Q — MCP built into Oxygen

Part of the decision log; the index and the rules for adding rows are in [../README.md](../README.md#decision-log). Rows are in the order they were recorded. "Plan" is [docs/research/mcp/plan.md](../../mcp/plan.md).

| Date | Topic | Decision | Rationale |
|------|-------|----------|-----------|
| 2026-12-21 | The goal | **The user: MCP support built into Oxygen**, so Claude can help with basically everything in Oxygen, with proper authentication, natively instead of through the database, and as an integrated part so that every feature added later is covered as well | The user's request |
| 2026-12-21 | Ordinary edits on prod | **The user: run directly**, with restore points and a log behind them; destructive, external and admin operations are previewed and confirmed | Card answer (plan section 15, question 5) |
| 2026-12-21 | Race day | **The user: edit with confirmation.** On the event date, and while the event is checked out to a box, every edit is previewed and confirmed | Card answer (question 6) |
| 2026-12-21 | Personal data | **The user: only on a connection where it is ticked** | Card answer (question 2) |
| 2026-12-21 | No token minted in Oxygen | **The user** did not want to create and copy a token; sign-in is OAuth, and IAP stays in front of the app | Answer in the thread; it replaced the first plan's access tokens |
| 2026-12-23 | Reaching prod | **The user: open one MCP-only address with OAuth**, IAP kept on everything else. Built later: rows Q6a to Q6g wait for the user's word | Card answer (question 1) |
| 2026-12-23 | When to build | **The user: build everything for the local stack**: the rule for new features, the local read-only endpoint, map pictures, open tabs that follow edits, then editing, uploads, restore points and the remaining areas | Card answer |
| 2026-12-21 | Defaults that stand unless the user objects | Map pictures at most 150 dpi for a whole sheet and 300 dpi for a region (question 3); instance-admin operations only with their own scope, off by default, and confirmed (question 4); who may connect Claude is a setting (question 7) | Recommended in the plan, put to the user as defaults |
| 2026-12-21 | In-process, nine fixed tools, MCP 2026-07-28 with SDK v2 | Taken by the plan: the server runs inside `packages/api` and calls the router through `createCallerFactory`; nine tools with lookup instead of one tool per procedure; restore points refer to map blobs by hash | Plan sections 3, 4 and 8 with the alternatives weighed |
| 2026-12-23 | Q1: what is hidden (`docs/system/mcp.md` §1.4) | **Deviation** from plan section 5's list. Procedures that also answer a kiosk key are not hidden: no kiosk-only procedure exists, and `course.list` and `event.dashboard` are among them. Hidden beyond the list: `event.regenerateKioskKey` (answers with the key), the four `mapPatch` procedures that answer with the patch, `lease.importSettings` | The plan named classes; the router has other members |
| 2026-12-23 | Q1: the declaration sits on the procedure, hidden ones too | No central table. Q1 therefore touches eleven router files beyond the row's area, with meta lines only | "Every procedure declares" holds for the next peer export as well |
| 2026-12-23 | Q1: the REST route list moves to Q6a | The list of Fastify routes and its test need a server builder out of `main()`, which is Q6a's | Plan section 5 says so itself |
| 2026-12-23 | Q1: the snapshot | Also records type, data class and hidden reasons; the hash is over a projection of the JSON Schema, not zod's raw output | A zod patch release must not rewrite 300 lines |
| 2026-12-23 | Oxygen users' names and addresses are `personal` | Taken for the user's review: an event's owner and "changed by" count as personal data, like runners | The cautious reading of the user's answer on personal data; one meta line each to change |

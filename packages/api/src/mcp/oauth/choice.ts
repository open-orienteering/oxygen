/** What a user may tick for a connection, on the approval page and under Connected apps (docs/system/mcp.md §9.4). */
import type { AuthUser } from "../../auth.js";
import { createCallerFactory, type Context } from "../../trpc.js";
import { eventRouter } from "../../routers/event.js";
import type { McpScope } from "../context.js";
import { isScope, SCOPES } from "./grants.js";
import type { ConnectionSettings } from "./settings.js";

const events = createCallerFactory(eventRouter);

/** The events a connection of this user can be limited to: those the web app lists for them. */
export async function choosableEvents(ctx: Context): Promise<{ id: string; name: string; nameId: string; date: string }[]> {
  return (await events(ctx).list()).map(({ id, name, nameId, date }) => ({ id: String(id), name, nameId, date }));
}

export const mayConnect = (user: Pick<AuthUser, "isAdmin">, { whoMayConnect }: ConnectionSettings) => user.isAdmin || whoMayConnect === "members";

export interface Choice {
  scopes: McpScope[];
  /** Null for all events, those of the future too. */
  events: bigint[] | null;
}

/** What was ticked, less what this user has no right to; null when that leaves no event. */
export function choiceOf(user: Pick<AuthUser, "isAdmin">, asked: { scopes: readonly string[]; events: readonly string[] | null }, choosable: readonly { id: string }[]): Choice | null {
  const ticked = new Set<string>(["read", ...asked.scopes.filter(isScope)]);
  if (!user.isAdmin) ticked.delete("admin");
  const scopes = SCOPES.filter((scope) => ticked.has(scope));
  if (!asked.events) return { scopes, events: null };
  const chosen = new Set(asked.events);
  const some = choosable.filter(({ id }) => chosen.has(id)).map(({ id }) => BigInt(id));
  return some.length > 0 ? { scopes, events: some } : null;
}

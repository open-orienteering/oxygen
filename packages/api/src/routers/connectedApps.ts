/**
 * Settings → Connected apps (docs/system/mcp.md §9.5): the connections a user
 * has approved, what each did, and the switches of an instance admin. For the
 * web app alone: a connection must never be able to widen itself.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { prisma } from "../db.js";
import { appRegistry } from "../mcp/app.js";
import { mcpState } from "../mcp/config.js";
import { choiceOf, choosableEvents } from "../mcp/oauth/choice.js";
import { approvedUntil, endConnection, isScope, SCOPES } from "../mcp/oauth/grants.js";
import { logSignIn, type SignInStep } from "../mcp/oauth/routes.js";
import { approvalDays, connectionSettings, saveConnectionSettings } from "../mcp/oauth/settings.js";
import { adminProcedure, authedProcedure, middleware, router } from "../trpc.js";

const DAY_MS = 86_400_000;

const hidden = { mcp: { hidden: "Only the user decides what a connection may do, in the web app." } };
const notThroughMcp = middleware(({ ctx, next }) => {
  if (ctx.via === "mcp") throw new TRPCError({ code: "FORBIDDEN", message: "A connected app cannot change connections" });
  return next();
});
const userProcedure = authedProcedure.use(notThroughMcp);
const instanceProcedure = adminProcedure.use(notThroughMcp);

const byId = z.object({ id: z.string().uuid() });

/** The connection, when the user may see it: their own, or any for an admin. */
async function connectionFor(user: { id: string; isAdmin: boolean } | null, id: string) {
  const grant = await prisma().mcpGrant.findUnique({ where: { id } });
  if (!user || !grant || (grant.userId !== user.id && !user.isAdmin)) throw new TRPCError({ code: "NOT_FOUND", message: "There is no such connection" });
  return grant;
}

const note = (op: SignInStep, user: { id: string }, grant?: { id: string; clientName: string }) => logSignIn(op, { userId: user.id, grantId: grant?.id, clientName: grant?.clientName ?? "" });

export const connectedAppsRouter = router({
  /** How apps connect to this Oxygen, or why they cannot. */
  state: userProcedure.meta(hidden).query(async () => {
    const state = mcpState();
    return {
      ...(state.on ? { on: true as const, address: state.signIn?.mcp ?? null } : { on: false as const, reason: state.reason }),
      ...(await connectionSettings()),
      days: approvalDays(),
    };
  }),

  /** The live connections: the user's own, and everybody's when an admin asks for them. */
  list: userProcedure.meta(hidden).input(z.object({ everybody: z.boolean() })).query(async ({ ctx, input }) => {
    const { user } = ctx;
    if (!user) return [];
    const grants = await prisma().mcpGrant.findMany({
      where: {
        ...(input.everybody && user.isAdmin ? {} : { userId: user.id }),
        revokedAt: null,
        activatedAt: { not: null },
        approvedAt: { gt: new Date(Date.now() - approvalDays() * DAY_MS) },
      },
      orderBy: { approvedAt: "desc" },
      include: {
        user: { select: { displayName: true, email: true } },
        events: { select: { event: { select: { id: true, name: true, nameId: true } } } },
      },
    });
    return grants.map((grant) => ({
      id: grant.id,
      host: new URL(grant.clientId).host,
      name: grant.clientName,
      onComputer: grant.redirectUri.startsWith("http:"),
      mine: grant.userId === user.id,
      user: grant.user,
      scopes: grant.scopes.filter(isScope),
      events: grant.allEvents ? null : grant.events.map(({ event }) => ({ id: String(event.id), name: event.name, nameId: event.nameId })),
      approvedAt: grant.approvedAt,
      approvedUntil: approvedUntil(grant.approvedAt),
      lastUsedAt: grant.lastUsedAt,
    }));
  }),

  /** What a connection did last, newest first. */
  calls: userProcedure.meta(hidden).input(byId.extend({ limit: z.number().int().min(1).max(200).default(50) })).query(async ({ ctx, input }) => {
    const grant = await connectionFor(ctx.user, input.id);
    const calls = await prisma().mcpCall.findMany({
      where: { grantId: grant.id },
      orderBy: { at: "desc" },
      take: input.limit,
      select: { id: true, at: true, tool: true, op: true, eventNameId: true, outcome: true, errorCode: true },
    });
    const { operations } = appRegistry();
    return calls.map((call) => ({ ...call, summary: (call.op && operations.get(call.op)?.meta.summary) || null }));
  }),

  /** Effective on the connection's next call. Its approval still ends when it did. */
  update: userProcedure.meta(hidden)
    .input(byId.extend({ scopes: z.array(z.enum(SCOPES)), events: z.array(z.string().regex(/^\d+$/)).max(1000).nullable() }))
    .mutation(async ({ ctx, input }) => {
      const grant = await connectionFor(ctx.user, input.id);
      // An admin may end another's connection, not decide what it does in their name.
      if (grant.userId !== ctx.user!.id) throw new TRPCError({ code: "FORBIDDEN", message: "Only its own user can change a connection" });
      if (grant.revokedAt) throw new TRPCError({ code: "NOT_FOUND", message: "There is no such connection" });
      const choice = choiceOf(ctx.user!, input, await choosableEvents(ctx));
      if (!choice) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose at least one event, or all" });
      await prisma().$transaction([
        prisma().mcpGrantEvent.deleteMany({ where: { grantId: grant.id } }),
        prisma().mcpGrant.update({
          where: { id: grant.id },
          data: { scopes: choice.scopes, allEvents: choice.events === null, events: { create: (choice.events ?? []).map((eventId) => ({ eventId })) } },
        }),
      ]);
      await note("changed", ctx.user!, grant);
      return { ok: true };
    }),

  /** Ends it for good; the app has to be approved anew. */
  revoke: userProcedure.meta(hidden).input(byId).mutation(async ({ ctx, input }) => {
    const grant = await connectionFor(ctx.user, input.id);
    if (await endConnection(prisma(), grant.id, "user", ctx.user!.id)) await note("revoked", ctx.user!, grant);
    return { ok: true };
  }),

  saveSettings: instanceProcedure.meta(hidden)
    .input(z.object({ paused: z.boolean().optional(), whoMayConnect: z.enum(["members", "admins"]).optional() }))
    .mutation(async ({ ctx, input }) => {
      const saved = await saveConnectionSettings(input);
      if (ctx.user && input.paused !== undefined) await note(input.paused ? "paused" : "resumed", ctx.user);
      return saved;
    }),
});

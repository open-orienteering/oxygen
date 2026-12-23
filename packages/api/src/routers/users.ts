import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, publicProcedure, adminProcedure } from "../trpc.js";
import { prisma } from "../db.js";
import { authMode } from "../auth.js";

const userPublicSelect = {
  id: true,
  email: true,
  displayName: true,
  isAdmin: true,
  active: true,
  createdAt: true,
  lastSeenAt: true,
} as const;

export const usersRouter = router({
  /**
   * Current identity. Stays public so the UI can distinguish "no header"
   * from "signed in but not invited".
   */
  me: publicProcedure.meta({ mcp: { hidden: "The web client's sign-in probe; oxygen_events says who the caller is." } }).query(async ({ ctx }) => ({
    authMode: authMode(),
    authEnabled: ctx.authEnabled,
    identityEmail: ctx.identityEmail,
    user: ctx.user
      ? {
          id: ctx.user.id,
          email: ctx.user.email,
          displayName: ctx.user.displayName,
          isAdmin: ctx.user.isAdmin,
        }
      : null,
  })),

  list: adminProcedure
    .meta({
      mcp: {
        summary: "Lists Oxygen's users: address, name, whether admin or active, when last seen, their groups",
        risk: "admin",
        data: "personal",
      },
    }).query(async () => {
    const rows = await prisma().user.findMany({
      orderBy: { email: "asc" },
      select: {
        ...userPublicSelect,
        clubGroupMemberships: {
          select: { group: { select: { id: true, name: true } } },
          orderBy: { group: { name: "asc" } },
        },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      isAdmin: row.isAdmin,
      active: row.active,
      createdAt: row.createdAt,
      lastSeenAt: row.lastSeenAt,
      groups: row.clubGroupMemberships.map((m) => m.group),
    }));
  }),

  invite: adminProcedure
    .meta({
      mcp: {
        summary: "Lets somebody into Oxygen, by the address they sign in with",
        description: "No message goes out: tell them yourself. An instance admin manages every event and all settings. permission.grant gives a role in one event.",
        risk: "admin",
        data: "personal",
        preview: { op: "users.list", fields: ["id", "email", "displayName", "isAdmin", "active"] },
      },
    })
    .input(
      z.object({
        email: z.string().email().describe("The address they sign in with"),
        displayName: z.string().describe("Their name; made of the address when left out").optional(),
        isAdmin: z.boolean().describe("Instance admin").optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const email = input.email.trim().toLowerCase();
      const displayName =
        input.displayName?.trim() || email.split("@")[0] || email;
      try {
        return await prisma().user.create({
          data: {
            email,
            displayName,
            isAdmin: input.isAdmin ?? false,
            active: true,
          },
          select: userPublicSelect,
        });
      } catch (err) {
        if ((err as { code?: string }).code === "P2002") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "A user with that email already exists",
          });
        }
        throw err;
      }
    }),

  update: adminProcedure
    .meta({
      mcp: {
        summary: "Renames a user, makes them admin or not, or shuts them out",
        description: "Nobody can take these from themselves.",
        risk: "admin",
        data: "personal",
        preview: { op: "users.list", fields: ["id", "email", "displayName", "isAdmin", "active"] },
      },
    })
    .input(
      z.object({
        id: z.string().uuid().describe("The user, by id in users.list"),
        // Trimmed and non-empty: a blank rename would leave the Users
        // table with an unidentifiable row.
        displayName: z.string().trim().min(1).max(200).describe("Their new name").optional(),
        isAdmin: z.boolean().describe("Instance admin").optional(),
        active: z.boolean().describe("false shuts them out; their roles stay for when they are let in again").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (
        ctx.user &&
        input.id === ctx.user.id &&
        (input.active === false || input.isAdmin === false)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You cannot deactivate or remove admin from your own account",
        });
      }
      try {
        return await prisma().user.update({
          where: { id: input.id },
          data: {
            ...(input.displayName !== undefined
              ? { displayName: input.displayName }
              : {}),
            ...(input.isAdmin !== undefined ? { isAdmin: input.isAdmin } : {}),
            ...(input.active !== undefined ? { active: input.active } : {}),
          },
          select: userPublicSelect,
        });
      } catch {
        throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
      }
    }),
});

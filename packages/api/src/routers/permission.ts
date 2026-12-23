import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, authedProcedure, adminProcedure, eventProcedure, viewProcedure, manageProcedure, capabilitiesForContext, loadEventReleaseRef } from "../trpc.js";
import { prisma } from "../db.js";
import { grantSystemGroup, parseCapabilities, coursesReleased, courseReleaseDate } from "../permissions.js";
import { SYSTEM_GROUP_IDS, type Capability } from "@oxygen/shared";

export const permissionRouter = router({
  /** Capability roles (system permission groups). UI label: "Role". */
  groups: authedProcedure
    .meta({
      mcp: {
        summary: "The roles that can be given in an event, with what each may do",
        risk: "read",
      },
    }).query(async () => {
    const rows = await prisma().permissionGroup.findMany({
      orderBy: { name: "asc" },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      capabilities: parseCapabilities(row.capabilities),
      isSystem: row.isSystem,
    }));
  }),

  // ─── Club user groups (defined once, granted per event) ──────────
  //
  // Membership gates event permissions, so mutations are instance-admin
  // only. Reads are open to any authed user (the grant form needs the
  // list, and the library page shows it).

  clubGroups: authedProcedure
    .meta({
      mcp: {
        summary: "The club's groups of users, with their members",
        description: "A group is given a role in an event as one, with permission.grant.",
        risk: "read",
        data: "personal",
      },
    }).query(async () => {
    const rows = await prisma().clubUserGroup.findMany({
      orderBy: { name: "asc" },
      include: {
        members: {
          include: { user: { select: { email: true, displayName: true } } },
          orderBy: { addedAt: "asc" },
        },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      members: row.members.map((m) => ({
        userId: m.userId,
        email: m.user.email,
        displayName: m.user.displayName,
      })),
    }));
  }),

  createClubGroup: adminProcedure
    .meta({
      mcp: { summary: "Makes a new, empty group of users", risk: "admin" },
    })
    .input(z.object({ name: z.string().trim().min(1).max(100).describe("Its name; no two are the same") }))
    .mutation(async ({ input }) => {
      const existing = await prisma().clubUserGroup.findUnique({
        where: { name: input.name },
      });
      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "A group with that name already exists",
        });
      }
      const row = await prisma().clubUserGroup.create({
        data: { name: input.name },
      });
      return { id: row.id, name: row.name };
    }),

  renameClubGroup: adminProcedure
    .meta({
      mcp: { summary: "Renames a group of users", risk: "admin" },
    })
    .input(z.object({ id: z.string().uuid().describe("The group, by id in permission.clubGroups"), name: z.string().trim().min(1).max(100).describe("Its new name") }))
    .mutation(async ({ input }) => {
      try {
        await prisma().clubUserGroup.update({
          where: { id: input.id },
          data: { name: input.name },
        });
      } catch {
        throw new TRPCError({ code: "NOT_FOUND", message: "Group not found" });
      }
      return { ok: true as const };
    }),

  deleteClubGroup: adminProcedure
    .meta({
      mcp: {
        summary: "Deletes a group of users, and with it every role the group has in any event",
        description: "The users stay.",
        risk: "admin",
        data: "personal",
        preview: { op: "permission.clubGroups", fields: ["id", "name", "members"] },
      },
    })
    .input(z.object({ id: z.string().uuid().describe("The group, by id in permission.clubGroups") }))
    .mutation(async ({ input }) => {
      // Grants referencing the group cascade away with it.
      const deleted = await prisma().clubUserGroup.deleteMany({
        where: { id: input.id },
      });
      if (deleted.count === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Group not found" });
      }
      return { ok: true as const };
    }),

  addClubGroupMember: adminProcedure
    .meta({
      mcp: {
        summary: "Puts a user in a group, which gives them the group's role in every event it has one in",
        risk: "admin",
        data: "personal",
        preview: { op: "permission.clubGroups", fields: ["id", "name", "members"] },
      },
    })
    .input(z.object({ groupId: z.string().uuid().describe("The group, by id in permission.clubGroups"), userEmail: z.string().email().describe("The user's address, as in users.list") }))
    .mutation(async ({ input }) => {
      const email = input.userEmail.trim().toLowerCase();
      const user = await prisma().user.findUnique({ where: { email } });
      if (!user) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No invited user with that email",
        });
      }
      const group = await prisma().clubUserGroup.findUnique({
        where: { id: input.groupId },
      });
      if (!group) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Group not found" });
      }
      await prisma().clubUserGroupMember.upsert({
        where: { groupId_userId: { groupId: group.id, userId: user.id } },
        create: { groupId: group.id, userId: user.id },
        update: {},
      });
      return { ok: true as const };
    }),

  removeClubGroupMember: adminProcedure
    .meta({
      mcp: {
        summary: "Takes a user out of a group, and so the roles they had through it",
        risk: "admin",
        data: "personal",
        preview: { op: "permission.clubGroups", fields: ["id", "name", "members"] },
      },
    })
    .input(z.object({ groupId: z.string().uuid().describe("The group, by id in permission.clubGroups"), userId: z.string().uuid().describe("The member, by userId there") }))
    .mutation(async ({ input }) => {
      await prisma().clubUserGroupMember.deleteMany({
        where: { groupId: input.groupId, userId: input.userId },
      });
      return { ok: true as const };
    }),

  // ─── Per-event grants ─────────────────────────────────────────────

  listGrants: manageProcedure
    .meta({
      mcp: {
        summary: "Who has which role in the event, users and groups",
        risk: "read",
        data: "personal",
      },
    }).query(async ({ ctx }) => {
    const rows = await ctx.db.eventPermission.findMany({
      where: { eventId: ctx.event.id },
      include: {
        user: { select: { email: true, displayName: true } },
        clubGroup: {
          select: { name: true, _count: { select: { members: true } } },
        },
        group: { select: { name: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => ({
      id: row.id,
      subjectType: row.clubGroupId ? ("clubGroup" as const) : ("user" as const),
      userEmail: row.user?.email ?? null,
      userDisplayName: row.user?.displayName ?? null,
      clubGroupId: row.clubGroupId,
      clubGroupName: row.clubGroup?.name ?? null,
      clubGroupMemberCount: row.clubGroup?._count.members ?? null,
      groupId: row.groupId,
      groupName: row.group.name,
      grantedBy: row.grantedBy,
      createdAt: row.createdAt.toISOString(),
    }));
  }),

  grant: manageProcedure
    .meta({
      mcp: {
        summary: "Gives a user or a group a role in the event",
        description: "The roles are in permission.groups. Course setter and Event admin see the courses before they are released. The user must have been invited to Oxygen (users.invite).",
        risk: "destructive",
        data: "personal",
        preview: { op: "permission.listGrants" },
      },
    })
    .input(
      z
        .object({
          groupId: z.string().uuid().describe("The role, by id in permission.groups"),
          userEmail: z.string().email().describe("The user's address; or say clubGroupId").optional(),
          clubGroupId: z.string().uuid().describe("The group of users, by id in permission.clubGroups; or say userEmail").optional(),
        })
        .refine((v) => (v.userEmail === undefined) !== (v.clubGroupId === undefined), {
          message: "Provide exactly one of userEmail / clubGroupId",
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const group = await ctx.db.permissionGroup.findUnique({
        where: { id: input.groupId },
      });
      if (!group) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Unknown role" });
      }

      if (input.userEmail !== undefined) {
        const email = input.userEmail.trim().toLowerCase();
        const user = await ctx.db.user.findUnique({ where: { email } });
        if (!user) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "No invited user with that email",
          });
        }
        await grantSystemGroup(ctx.db, {
          eventId: ctx.event.id,
          userId: user.id,
          groupId: group.id,
          grantedBy: ctx.user?.id ?? null,
        });
        return { ok: true as const };
      }

      const clubGroup = await ctx.db.clubUserGroup.findUnique({
        where: { id: input.clubGroupId! },
      });
      if (!clubGroup) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Group not found" });
      }
      const existing = await ctx.db.eventPermission.findFirst({
        where: {
          eventId: ctx.event.id,
          clubGroupId: clubGroup.id,
          groupId: group.id,
        },
      });
      if (!existing) {
        await ctx.db.eventPermission.create({
          data: {
            eventId: ctx.event.id,
            clubGroupId: clubGroup.id,
            groupId: group.id,
            grantedBy: ctx.user?.id ?? null,
          },
        });
      }
      return { ok: true as const };
    }),

  revoke: manageProcedure
    .meta({
      mcp: {
        summary: "Takes a role in the event away from a user or a group",
        risk: "destructive",
        data: "personal",
        preview: { op: "permission.listGrants" },
      },
    })
    .input(z.object({ grantId: z.string().uuid().describe("What to take away, by id in permission.listGrants") }))
    .mutation(async ({ ctx, input }) => {
      const deleted = await ctx.db.eventPermission.deleteMany({
        where: { id: input.grantId, eventId: ctx.event.id },
      });
      if (deleted.count === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Grant not found" });
      }
      return { ok: true as const };
    }),

  /**
   * The course embargo as this user meets it (docs/system/authentication.md,
   * "Course release"): whether the courses are released, the first day they
   * are (the day after the event date, in the event's time zone), whether
   * this user can see them, and whether they may grant themselves Course
   * setter (they hold `event.manage`).
   */
  courseRelease: viewProcedure
    .meta({
      mcp: {
        summary: "Whether the event's courses are released, when they will be, and whether you may see them",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const ref = await loadEventReleaseRef(ctx.event, ctx.db);
    const caps = await capabilitiesForContext(ctx);
    return {
      released: coursesReleased(ref),
      releaseDate: courseReleaseDate(ref),
      canViewCourses: caps.has("courses.view"),
      canSelfGrant: Boolean(ctx.user) && caps.has("event.manage") && !caps.has("courses.view"),
    };
  }),

  /**
   * Give yourself the Course setter role on this event: the explicit grant
   * that opens the courses before release (an instance admin has
   * `event.manage` but no course access until then). Recorded like any grant.
   */
  grantSelfCourseSetter: manageProcedure
    .meta({ mcp: { hidden: "Opens unreleased courses to whoever asks, which a person does in the app." } }).mutation(async ({ ctx }) => {
    if (!ctx.user) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Sign in to grant yourself a role" });
    }
    await grantSystemGroup(ctx.db, {
      eventId: ctx.event.id,
      userId: ctx.user.id,
      groupId: SYSTEM_GROUP_IDS.courseSetter,
      grantedBy: ctx.user.id,
    });
    return { ok: true as const };
  }),

  myCapabilities: eventProcedure
    .meta({ mcp: { summary: "What you may do in the event, as a list of capabilities", risk: "read" } })
    .query(async ({ ctx }): Promise<Capability[]> => {
    const caps = await capabilitiesForContext(ctx);
    return [...caps];
  }),
});

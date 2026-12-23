/**
 * Tracks router — GPS route lookups for the Tracks page and replay viewer.
 *
 * Read-only over the `routes` table. Routes are source-agnostic: the
 * `sourceType` column records where a track came from, and nothing in this
 * router talks to any external service.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, viewProcedure, manageProcedure, coursesViewProcedure } from "../trpc.js";

export const tracksRouter = router({
  listRoutes: viewProcedure
    .meta({
      mcp: {
        summary: "Lists the runners' GPS routes in the event: runner, class, result and source",
        description: "Without the positions themselves. These are routes that were run; map tracks are something else.",
        risk: "read",
        data: "personal",
      },
    })
    .query(async ({ ctx }) => {
    const routes = await ctx.db.route.findMany({
      where: { eventId: ctx.event.id },
      include: {
        runner: { select: { name: true, clubName: true, seq: true } },
        class: { select: { name: true, seq: true } },
      },
      orderBy: { syncedAt: "desc" },
    });
    type RouteResult = {
      status: "ok" | "mp" | "dnf" | "dns" | "dq" | "unknown";
      timeMs?: number;
      rank?: number;
      splitTimes?: { controlCode: string; timeMs: number }[];
    };
    return routes.map((r) => ({
      id: Number(r.id),
      runnerId: r.runner?.seq ?? null,
      runnerName: r.runner?.name ?? "",
      organisation: r.runner?.clubName ?? "",
      classId: r.class?.seq ?? null,
      className: r.class?.name ?? "",
      sourceType: r.sourceType,
      color: r.color,
      raceStartMs: r.raceStartMs != null ? Number(r.raceStartMs) : null,
      result: (r.result as RouteResult | null) ?? null,
      syncedAt: r.syncedAt.toISOString(),
    }));
  }),

  /**
   * One row per class that has synced routes, with a human-readable
   * className alongside so the TracksPage filter chips can render without
   * an additional class lookup.
   */
  listSyncedClasses: viewProcedure
    .meta({
      mcp: {
        summary: "Lists the classes that have GPS routes, with how many",
        risk: "read",
      },
    })
    .query(async ({ ctx }) => {
    const rows = await ctx.db.route.groupBy({
      by: ["classId"],
      where: { eventId: ctx.event.id },
      _count: { id: true },
      _max: { syncedAt: true },
    });
    const classIds = rows
      .map((r) => r.classId)
      .filter((id): id is string => !!id);
    const classes = classIds.length
      ? await ctx.db.class.findMany({
          where: { id: { in: classIds } },
          select: { id: true, name: true, seq: true },
        })
      : [];
    const byId = new Map(classes.map((c) => [c.id, c]));
    return rows.map((r) => {
      const cls = r.classId ? byId.get(r.classId) ?? null : null;
      return {
        classId: cls?.seq ?? null,
        className: cls?.name ?? "",
        routeCount: r._count.id,
        syncedAt: r._max.syncedAt?.toISOString() ?? null,
      };
    });
  }),

  /** Delete a single route by its numeric id. */
  deleteRoute: manageProcedure
    .meta({
      mcp: {
        summary: "Deletes one runner's GPS route from the event",
        description: "Nothing brings it back but taking it in again.",
        risk: "destructive",
        data: "personal",
        preview: { op: "tracks.getRoutePreview", fields: ["id", "runnerName", "courseName"] },
      },
    })
    .input(z.object({ routeId: z.number().int().describe("The route's number, `id` in tracks.listRoutes") }))
    .mutation(async ({ ctx, input }) => {
      const { count } = await ctx.db.route.deleteMany({ where: { id: BigInt(input.routeId), eventId: ctx.event.id } });
      if (count === 0) throw new TRPCError({ code: "NOT_FOUND", message: `Route ${input.routeId} not found` });
      return { ok: true as const };
    }),

  /**
   * Fetch the GPS waypoints for a single route so the TracksPage
   * "expanded row" can overlay one runner on the map.
   */
  getRoutePreview: coursesViewProcedure
    .meta({
      mcp: {
        summary: "One GPS route with all its positions",
        description: "Long: thousands of positions, in latitude and longitude. `courseName` is the class's name.",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ routeId: z.number().int().describe("The route's number, `id` in tracks.listRoutes") }))
    .query(async ({ ctx, input }) => {
      const route = await ctx.db.route.findUnique({
        where: { id: BigInt(input.routeId) },
        include: {
          class: { select: { name: true } },
          runner: { select: { name: true } },
        },
      });
      if (!route || route.eventId !== ctx.event.id) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Route ${input.routeId} not found`,
        });
      }
      const waypoints =
        ((route.waypoints as unknown) as Array<{ lat: number; lng: number; t?: number }> | null) ??
        [];
      return {
        id: Number(route.id),
        // The TracksPage uses `courseName` to highlight the matching
        // course overlay; we surface the className the route belongs to.
        courseName: route.class?.name ?? "",
        runnerName: route.runner?.name ?? "",
        waypoints,
        color: route.color,
        raceStartMs: route.raceStartMs != null ? Number(route.raceStartMs) : null,
      };
    }),

  /** Bulk fetch of route GPS data for a whole class. */
  getClassRoutes: coursesViewProcedure
    .meta({
      mcp: {
        summary: "The GPS routes of a class, or of the event, with all their positions",
        description:
          "Very long. Take tracks.listRoutes first, then tracks.getRoutePreview for one. Positions are latitude and longitude.",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ classId: z.number().int().optional().describe("Only this class (`id` in class.list)") }))
    .query(async ({ ctx, input }) => {
      const where: Record<string, unknown> = { eventId: ctx.event.id };
      if (input.classId) {
        const cls = await ctx.db.class.findFirst({
          where: { eventId: ctx.event.id, seq: input.classId, removed: false },
          select: { id: true },
        });
        if (!cls) return [];
        where.classId = cls.id;
      }
      const routes = await ctx.db.route.findMany({
        where,
        include: {
          runner: { select: { seq: true, name: true, clubName: true } },
        },
        orderBy: { syncedAt: "desc" },
      });
      return routes.map((r) => ({
        id: Number(r.id),
        runnerId: r.runner?.seq ?? null,
        runnerName: r.runner?.name ?? "",
        organisation: r.runner?.clubName ?? "",
        color: r.color,
        raceStartMs: r.raceStartMs != null ? Number(r.raceStartMs) : null,
        waypoints:
          ((r.waypoints as unknown) as Array<{ lat: number; lng: number; t?: number }> | null) ?? [],
      }));
    }),

  /** Route by runner seq. */
  routeByRunner: coursesViewProcedure
    .meta({
      mcp: {
        summary: "A runner's latest GPS route with all its positions and pauses",
        description:
          "Long: thousands of positions. null when the runner has none. Positions are latitude and longitude.",
        risk: "read",
        data: "personal",
      },
    })
    .input(z.object({ runnerId: z.number().int().describe("The runner's number, `id` in runner.list") }))
    .query(async ({ ctx, input }) => {
      const runner = await ctx.db.runner.findFirst({
        where: { eventId: ctx.event.id, seq: input.runnerId, removed: false },
        select: { id: true },
      });
      if (!runner) return null;
      const route = await ctx.db.route.findFirst({
        where: { eventId: ctx.event.id, runnerId: runner.id },
        orderBy: { syncedAt: "desc" },
      });
      if (!route) return null;
      return {
        id: Number(route.id),
        sourceType: route.sourceType,
        color: route.color,
        raceStartMs: route.raceStartMs != null ? Number(route.raceStartMs) : null,
        waypoints: route.waypoints,
        interruptions: route.interruptions,
        result: route.result,
        syncedAt: route.syncedAt.toISOString(),
      };
    }),
});

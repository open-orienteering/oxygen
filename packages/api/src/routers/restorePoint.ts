/** Restore points: an event's course setting and layout as they were (docs/system/restore-points.md). */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { coursesEditProcedure, coursesViewProcedure, manageCoursesRaceProcedure, router } from "../trpc.js";
import { blockersOf, loadPoint, restorePoint as restore, type Blocker } from "../restore-points/apply.js";
import { diffOf } from "../restore-points/diff.js";
import { digestOf, type Part, type PointRow } from "../restore-points/format.js";
import { PointTooLargeError, readContent, takePoint, type PointKind } from "../restore-points/take.js";

const pointId = z.string().uuid().describe("The point's id, from restorePoint.list");

export interface RestorePointItem {
  id: string;
  createdAt: string;
  /** Made by hand, before edits of an MCP client, or before a restore. */
  kind: PointKind;
  label: string;
  counts: { controls: number; courses: number; maps: number; objects: number; images: number };
}

/** One kind of thing in a preview: how many a restore brings back, puts back as they were and takes away, with names. */
export interface PreviewPart {
  back: number;
  changed: number;
  away: number;
  names: { back: string[]; changed: string[]; away: string[] };
}

export type PreviewKind = "controls" | "courses" | "classes" | "maps" | "objects" | "images" | "routes";

export interface RestorePreview {
  id: string;
  createdAt: string;
  /** Nothing differs: a restore would change nothing. */
  same: boolean;
  /** Only kinds with a difference. */
  parts: Partial<Record<PreviewKind, PreviewPart>>;
  /** The event's print settings (overprint sizes, cuts, quality) differ. */
  settings: boolean;
  /** Why it cannot be restored now; empty when it can. */
  blocked: Blocker[];
  /** The state this was compared with; pass it as `expect` to restore only while it holds. */
  state: string;
}

const KIND_OF: Record<Part, PreviewKind> = {
  controls: "controls",
  courses: "courses",
  classes: "classes",
  maps: "maps",
  templates: "maps",
  pageObjects: "objects",
  mapObjects: "objects",
  graphics: "images",
  routes: "routes",
};

const MAX_NAMES = 30;

function nameOf(part: Part, row: PointRow): string {
  if (part === "controls") return String(row.codes || row.name || row.seq);
  if (part === "pageObjects" || part === "mapObjects") {
    const object = (part === "pageObjects" ? row.object : row) as { kind?: unknown; text?: unknown; props?: { text?: unknown } };
    const text = object.text ?? object.props?.text;
    return typeof text === "string" && text ? text.slice(0, 40) : String(object.kind);
  }
  return typeof row.name === "string" ? row.name : "";
}

export const restorePointRouter = router({
  list: coursesViewProcedure
    .meta({
      mcp: {
        summary: "Lists the restore points of the event's courses, controls and printed maps, newest first",
        description:
          "A point holds controls, courses, which course a class runs, printed maps, objects, images and print settings as they were. Never entries, start times, cards or results. " +
          "kind: manual, auto (before edits like yours) or restore (the state before a restore). The 20 newest are kept, for 30 days.",
        risk: "read",
      },
    })
    .query(async ({ ctx }): Promise<RestorePointItem[]> => {
      const rows = await ctx.db.restorePoint.findMany({
        where: { eventId: ctx.event.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, createdAt: true, kind: true, label: true, counts: true },
      });
      return rows.map(({ id, createdAt, kind, label, counts }) => {
        const n = (part: Part) => Number((counts as Record<string, unknown>)[part] ?? 0);
        return {
          id,
          createdAt: createdAt.toISOString(),
          kind: kind as PointKind,
          label,
          counts: { controls: n("controls"), courses: n("courses"), maps: n("maps"), objects: n("pageObjects") + n("mapObjects"), images: n("graphics") },
        };
      });
    }),

  create: coursesEditProcedure
    .meta({
      mcp: {
        summary: "Makes a restore point of the event's courses, controls and printed maps as they are now",
        description: "Answers with the newest point instead when nothing has changed since it was made (existing).",
        risk: "write",
      },
    })
    .input(z.object({ label: z.string().trim().max(120).describe("A name for it, such as why it is made").optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      try {
        const { id, createdAt, existing } = await takePoint(ctx.db, ctx.event.id, { kind: "manual", label: input?.label, createdBy: ctx.user?.id ?? null, via: ctx.via ?? "web" });
        return { id, createdAt: createdAt.toISOString(), existing };
      } catch (err) {
        if (err instanceof PointTooLargeError) throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: err.message });
        throw err;
      }
    }),

  preview: coursesViewProcedure
    .meta({
      mcp: {
        summary: "Shows what going back to a restore point would change, without changing anything",
        description: "Per kind what comes back, what gets its old form and what goes away, with names; blocked says why it cannot be restored now.",
        risk: "read",
      },
    })
    .input(z.object({ id: pointId }))
    .query(async ({ ctx, input }): Promise<RestorePreview> => {
      const point = await loadPoint(ctx.db, ctx.event.id, input.id);
      const now = await ctx.db.$transaction((tx) => readContent(tx, ctx.event.id), { isolationLevel: "RepeatableRead", timeout: 30_000 });
      const diff = diffOf(point.content, now);
      const classNames = new Map((await ctx.db.class.findMany({ where: { id: { in: diff.parts.classes.changed.map(({ id }) => id) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
      const parts: RestorePreview["parts"] = {};
      for (const [part, rows] of Object.entries(diff.parts) as [Part, (typeof diff.parts)[Part]][]) {
        // A variant follows its course, and of a class only its links are the point's.
        const own = (list: PointRow[]) => (part === "courses" ? list.filter((row) => !row.parentCourseId) : list);
        const [back, changed, away] = part === "classes" ? [[], rows.changed, []] : [own(rows.gone), own(rows.changed), own(rows.made)];
        if (back.length + changed.length + away.length === 0) continue;
        const into = (parts[KIND_OF[part]] ??= { back: 0, changed: 0, away: 0, names: { back: [], changed: [], away: [] } });
        for (const [key, list] of [["back", back], ["changed", changed], ["away", away]] as const) {
          into[key] += list.length;
          const names = list.map((row) => (part === "classes" ? (classNames.get(row.id) ?? "") : nameOf(part, row))).filter(Boolean);
          into.names[key] = [...into.names[key], ...names].slice(0, MAX_NAMES);
        }
      }
      return {
        id: point.id,
        createdAt: point.createdAt.toISOString(),
        same: diff.empty,
        parts,
        settings: diff.event,
        blocked: await blockersOf(ctx.db, ctx.event.id, point),
        state: digestOf(now),
      };
    }),

  restore: manageCoursesRaceProcedure
    .meta({
      mcp: {
        summary: "Puts the event's courses, controls and printed maps back as they were at a restore point",
        description:
          "Everything changed since then in them is replaced, whoever changed it; entries, start times, cards and results are not touched. " +
          "The present state is saved as a point first (savedAs), so this can be undone the same way. Refused once cards have been read or the map replaced since the point.",
        risk: "destructive",
        preview: { op: "restorePoint.preview" },
      },
    })
    .input(
      z.object({
        id: pointId,
        expect: z.string().regex(/^[0-9a-f]{64}$/).describe("state from restorePoint.preview: restore only when nothing has changed since").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const { savedAs, diff } = await restore(ctx.db, ctx.event.id, input.id, { userId: ctx.user?.id ?? null, via: ctx.via ?? "web", expect: input.expect });
        return { savedAs: { id: savedAs.id, createdAt: savedAs.createdAt.toISOString() }, changed: !diff.empty };
      } catch (err) {
        if (err instanceof PointTooLargeError) throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: err.message });
        throw err;
      }
    }),
});

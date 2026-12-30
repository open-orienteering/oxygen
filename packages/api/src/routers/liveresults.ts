/**
 * LiveResults router. Exposes the config + manual sync + status surface
 * to the EventPage. The periodic push itself is owned by whichever
 * instance holds the background-jobs lease: these mutations write
 * `events.liveresultsConfig` and ask the holder to reconcile, and
 * `reconcileEnabledPushers()` re-arms every enabled event there. That
 * indirection is what keeps two instances from pushing the same results
 * twice — see ../background/supervisor.ts.
 *
 * Settings live in `events.liveresultsConfig` (JSONB) so we don't need
 * a per-event settings table.
 */

import { z } from "zod";
import { router, viewProcedure, manageProcedure } from "../trpc.js";
import {
  ensureCompetition,
  liveResultsPusherManager,
  loadPushStatus,
  updateCompetitionMeta,
} from "../liveresults.js";
import {
  publishesLiveResults,
  requestBackgroundReconcile,
} from "../background/supervisor.js";

export interface LRConfig {
  enabled: boolean;
  tavid: number | null;
  intervalSeconds: number;
  country: string;
  isPublic: boolean;
  publicUrl: string;
}

const DEFAULT_CFG: LRConfig = {
  enabled: false,
  tavid: null,
  intervalSeconds: 30,
  country: "SE",
  isPublic: false,
  publicUrl: "",
};

function readConfig(
  jsonb: unknown,
  tavidColumn: number | null,
): LRConfig {
  const j = (jsonb ?? {}) as Partial<LRConfig>;
  return {
    enabled: j.enabled === true,
    tavid: tavidColumn ?? j.tavid ?? null,
    intervalSeconds:
      typeof j.intervalSeconds === "number"
        ? j.intervalSeconds
        : DEFAULT_CFG.intervalSeconds,
    country: typeof j.country === "string" ? j.country : DEFAULT_CFG.country,
    isPublic: j.isPublic === true,
    publicUrl: typeof j.publicUrl === "string" ? j.publicUrl : "",
  };
}

export const liveresultsRouter = router({
  getConfig: viewProcedure
    .meta({
      mcp: {
        summary: "How the event's live results are set up, and whether they are on",
        description: "tavid is the competition's number on the LiveResults server; null until live results have been on or sent once.",
        risk: "read",
      },
    }).query(async ({ ctx }) => {
    const event = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { liveresultsTavid: true, liveresultsConfig: true },
    });
    return readConfig(event?.liveresultsConfig, event?.liveresultsTavid ?? null);
  }),

  /**
   * Live snapshot for the status indicator.
   *
   * Everything here comes from the database rather than the local
   * pusher's memory: the timer runs on whichever instance holds the
   * background-jobs lease, so an in-process reading would report
   * "not running" on every other instance. `running` is therefore the
   * configured intent, and `lastPush` / `lastError` are what the holder
   * last recorded — which is what tells the operator whether the intent
   * is actually being carried out.
   */
  getStatus: viewProcedure
    .meta({
      mcp: {
        summary: "How the sending of live results goes: the last time, how many times, the last error",
        description: "running says that they are switched on; lastPush says whether anything is sent.",
        risk: "read",
      },
    }).query(async ({ ctx }) => {
    const event = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { liveresultsTavid: true, liveresultsConfig: true },
    });
    const cfg = readConfig(
      event?.liveresultsConfig,
      event?.liveresultsTavid ?? null,
    );
    const status = await loadPushStatus(ctx.event.id);
    return {
      running: cfg.enabled,
      tavid: cfg.tavid,
      publicUrl: cfg.publicUrl,
      lastPush: status.lastPush,
      pushCount: status.pushCount,
      lastError: status.lastError,
      // A venue box never pushes (SYNC-14): the cloud does, and its push
      // status lives in the cloud's database, not in this one.
      pushedByCloud: !publishesLiveResults(),
    };
  }),

  /**
   * Save the operator-editable subset of the config.
   *
   * We deliberately don't include `enabled` here — toggling that goes
   * through `enable` / `disable` so the EventPage UI can render an
   * unambiguous toggle that only flips the boolean.
   */
  saveConfig: manageProcedure
    .meta({
      mcp: {
        summary: "Changes how live results are sent: how often, for which country, whether listed publicly",
        description: "Fields left out keep their value. It switches nothing on or off. A new interval is used at once; isPublic and country reach the LiveResults server the next time live results are switched on.",
        risk: "write",
      },
    })
    .input(
      z.object({
        intervalSeconds: z.number().int().min(5).max(3600).describe("Seconds between two sendings").optional(),
        country: z.string().max(8).describe("Country code, such as SE").optional(),
        isPublic: z.boolean().describe("Listed on the LiveResults site; else only who has the address finds it").optional(),
        publicUrl: z.string().describe("The address of the results page that Oxygen shows; it is not sent anywhere").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.db.event.findUnique({
        where: { id: ctx.event.id },
        select: { liveresultsTavid: true, liveresultsConfig: true },
      });
      const cfg = readConfig(
        existing?.liveresultsConfig,
        existing?.liveresultsTavid ?? null,
      );
      if (input.intervalSeconds !== undefined)
        cfg.intervalSeconds = input.intervalSeconds;
      if (input.country !== undefined) cfg.country = input.country;
      if (input.isPublic !== undefined) cfg.isPublic = input.isPublic;
      if (input.publicUrl !== undefined) cfg.publicUrl = input.publicUrl;
      // The tavid is allocated by `enable` and never set by hand (MC-29):
      // two events on one competition would push into and delete from each
      // other's rows. The column is unique.
      await ctx.db.event.update({
        where: { id: ctx.event.id },
        data: { liveresultsConfig: cfg as never },
      });
      return { ok: true as const };
    }),

  enable: manageProcedure
    .meta({
      mcp: {
        summary: "Switches live results on: from now on names, times and results go to LiveResults",
        description: "The first time it also makes the competition there. They go on being sent at the chosen interval until live results are switched off.",
        risk: "external",
        preview: { op: "liveresults.getConfig", fields: ["tavid", "isPublic", "country", "intervalSeconds"] },
      },
    }).mutation(async ({ ctx }) => {
    const existing = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: {
        liveresultsTavid: true,
        liveresultsConfig: true,
        name: true,
        date: true,
        organizerName: true,
      },
    });
    const cfg = readConfig(
      existing?.liveresultsConfig,
      existing?.liveresultsTavid ?? null,
    );

    // Allocate a tavid lazily on first enable so the operator never
    // has to know what it is. ensureCompetition is idempotent.
    const tavid = await ensureCompetition(ctx.event.id);
    cfg.tavid = tavid;
    cfg.enabled = true;
    await ctx.db.event.update({
      where: { id: ctx.event.id },
      data: { liveresultsConfig: cfg as never, liveresultsTavid: tavid },
    });

    // Keep the remote `login` row in sync with the latest event name +
    // organizer + public flag before the timer starts pushing
    // splitcontrols/results into it.
    try {
      await updateCompetitionMeta(tavid, {
        compName: existing?.name,
        compDate: existing?.date.toISOString().slice(0, 10),
        organizer: existing?.organizerName ?? "",
        isPublic: cfg.isPublic,
        country: cfg.country,
      });
    } catch (err) {
      console.error("[LiveResults] updateCompetitionMeta failed:", err);
    }

    await requestBackgroundReconcile();
    return { ok: true as const, tavid };
  }),

  disable: manageProcedure
    .meta({
      mcp: {
        summary: "Switches live results off; what was sent stays on LiveResults",
        risk: "external",
      },
    }).mutation(async ({ ctx }) => {
    const existing = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { liveresultsTavid: true, liveresultsConfig: true },
    });
    const cfg = readConfig(
      existing?.liveresultsConfig,
      existing?.liveresultsTavid ?? null,
    );
    cfg.enabled = false;
    await ctx.db.event.update({
      where: { id: ctx.event.id },
      data: { liveresultsConfig: cfg as never },
    });
    await requestBackgroundReconcile();
    return { ok: true as const };
  }),

  /**
   * Manual one-shot push. Bypasses the interval timer entirely so the
   * operator can verify connectivity / data shape on demand. Returns
   * the same `{ runners, results, splitcontrols }` shape the timer
   * exposes via status.
   */
  pushNow: manageProcedure
    .meta({
      mcp: {
        summary: "Sends the results to LiveResults once, now",
        description: "Works with live results switched off too, and then leaves them off. The answer counts what was sent.",
        risk: "external",
        preview: { op: "liveresults.getConfig", fields: ["tavid", "isPublic", "country", "intervalSeconds"] },
      },
    }).mutation(async ({ ctx }) => {
    const event = await ctx.db.event.findUnique({
      where: { id: ctx.event.id },
      select: { liveresultsTavid: true },
    });
    let tavid = event?.liveresultsTavid ?? null;
    if (!tavid) {
      tavid = await ensureCompetition(ctx.event.id);
    }
    // Through the manager, so a manual push never runs alongside the
    // timer's cycle for the same event (SYNC-15).
    const stats = await liveResultsPusherManager.pushNow(tavid, ctx.event.id);
    return {
      ok: true as const,
      message: "LiveResults push complete.",
      stats,
    };
  }),
});

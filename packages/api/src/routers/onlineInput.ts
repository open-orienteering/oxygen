/**
 * Online-input (ROC / SICenter) router. Exposes config + enable /
 * disable + a manual `pollNow` to the EventPage panel; the actual
 * pull pipeline lives in `../online-input/puller.ts` and the API
 * boot calls `reconcileEnabledPullers()` so enabled events resume
 * polling after a restart without manual intervention.
 *
 * Config (persisted as JSON in `settings.online_input_<eventId>_config`):
 *   - `unitId`: ROC / SICenter station id (string, e.g. "12345")
 *   - `endpointUrl`: HTTP base URL
 *   - `intervalSeconds`: poll cadence (seconds)
 *   - `mapping`: `{ [rawCode: number]: 1 | 2 | 3 }` — raw control codes
 *     that should be re-mapped to special punches; the legacy targets
 *     are 1=start, 2=finish, 3=check.
 *   - `lastId`: highest punch id we've already consumed (so the puller
 *     can ask ROC for "everything after this"). The puller moves it with
 *     a compare-and-set; every write here goes through `updateConfig`,
 *     which locks the row, so a save can never roll it back.
 */

import { z } from "zod";
import { router, raceOperateProcedure } from "../trpc.js";
import { prisma, getSetting } from "../db.js";
import { pollOnceForEvent } from "../online-input/puller.js";
import { sanitizeMapping } from "../online-input/mapping.js";
import { requestBackgroundReconcile } from "../background/supervisor.js";

type SpecialTarget = 1 | 2 | 3;

type OnlineInputConfig = {
  enabled: boolean;
  protocol: "roc" | "sicenter";
  unitId: string;
  endpointUrl: string;
  intervalSeconds: number;
  mapping: Record<number, SpecialTarget>;
  lastId: number;
};

const DEFAULT_CONFIG: OnlineInputConfig = {
  enabled: false,
  protocol: "roc",
  unitId: "",
  endpointUrl: "",
  intervalSeconds: 10,
  mapping: {},
  lastId: 0,
};

function settingKey(eventId: bigint, name: string) {
  return `online_input_${eventId.toString()}_${name}`;
}

async function loadConfig(eventId: bigint): Promise<OnlineInputConfig> {
  return parseConfig(await getSetting(settingKey(eventId, "config")));
}

function parseConfig(raw: string | null): OnlineInputConfig {
  if (!raw) return { ...DEFAULT_CONFIG };
  try {
    const parsed = JSON.parse(raw) as Partial<OnlineInputConfig>;
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      // mapping needs an explicit clone so the in-memory edits don't
      // leak across requests via the JSON parser's default behaviour.
      mapping: sanitizeMapping(parsed.mapping) as Record<number, SpecialTarget>,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/**
 * Read-modify-write the config row under a row lock.
 *
 * The puller moves `lastId` inside the same row with a compare-and-set
 * (`advanceWatermark` in `../online-input/puller.ts`). An unlocked
 * load-then-save that straddled a poll commit would write the older
 * `lastId` back, so the next poll would fetch and import that range a
 * second time. Holding `FOR UPDATE` serialises the two: the poll's
 * `UPDATE` waits for this transaction and then re-checks its condition
 * against the row as this one left it.
 */
async function updateConfig(
  eventId: bigint,
  mutate: (cfg: OnlineInputConfig) => void,
): Promise<OnlineInputConfig> {
  const key = settingKey(eventId, "config");
  return prisma().$transaction(async (tx) => {
    // Make sure there is a row to lock; a first save creates it.
    await tx.$executeRaw`
      INSERT INTO oxygen.settings (key, value)
      VALUES (${key}, ${JSON.stringify(DEFAULT_CONFIG)})
      ON CONFLICT (key) DO NOTHING
    `;
    const rows = await tx.$queryRaw<{ value: string | null }[]>`
      SELECT value FROM oxygen.settings WHERE key = ${key} FOR UPDATE
    `;
    const cfg = parseConfig(rows[0]?.value ?? null);
    mutate(cfg);
    await tx.setting.update({
      where: { key },
      data: { value: JSON.stringify(cfg) },
    });
    return cfg;
  });
}

export const onlineInputRouter = router({
  getConfig: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Where punches from radio controls are fetched, and which codes mean start, finish or check",
        description: "mapping has raw code to 1 start, 2 finish, 3 check. lastId is the last punch that was taken in. Only the ROC protocol is built; sicenter is fetched as ROC. Personal, because the unit's id opens its punches, with their card numbers, to anyone.",
        risk: "read",
        data: "personal",
      },
    }).query(async ({ ctx }) => loadConfig(ctx.event.id)),

  getStatus: raceOperateProcedure
    .meta({
      mcp: {
        summary: "How the fetching of radio punches goes: the last time, how many punches, the last error",
        risk: "read",
      },
    }).query(async ({ ctx }) => {
    const cfg = await loadConfig(ctx.event.id);
    const lastPolledRaw = await getSetting(
      settingKey(ctx.event.id, "last_polled"),
    );
    const pollCountRaw = await getSetting(
      settingKey(ctx.event.id, "poll_count"),
    );
    const importedRaw = await getSetting(
      settingKey(ctx.event.id, "punches_imported"),
    );
    const lastError = await getSetting(
      settingKey(ctx.event.id, "last_error"),
    );
    const skippedRaw = await getSetting(
      settingKey(ctx.event.id, "rows_skipped"),
    );
    return {
      running: cfg.enabled,
      lastPoll: lastPolledRaw,
      pollCount: pollCountRaw ? parseInt(pollCountRaw, 10) : 0,
      punchesImported: importedRaw ? parseInt(importedRaw, 10) : 0,
      lastError: lastError && lastError.length > 0 ? lastError : null,
      // ROC rows that were not a valid punch (malformed, out of range).
      rowsSkipped: skippedRaw ? parseInt(skippedRaw, 10) || 0 : 0,
    };
  }),

  /**
   * Save the operator-editable subset of the config. `enabled` is
   * intentionally excluded — that goes through `enable` / `disable`
   * so the EventPage toggle is unambiguous.
   */
  saveConfig: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Changes the address that radio punches are fetched from, the unit and how often",
        description: "Fields left out keep their value. While fetching is on the server uses the new address at once, and what the address answers is stored as punches.",
        risk: "external",
        data: "personal",
        preview: { op: "onlineInput.getConfig", fields: ["unitId", "endpointUrl", "intervalSeconds", "mapping"] },
      },
    })
    .input(
      z.object({
        protocol: z.enum(["roc", "sicenter"]).describe("Only roc is built; sicenter is fetched as roc").optional(),
        unitId: z.string().describe("The ROC account, or the hardware address of one radio").optional(),
        endpointUrl: z.string().describe("The address to fetch from, such as http://roc.olresultat.se/getpunches.asp").optional(),
        intervalSeconds: z.number().int().positive().describe("Seconds between two fetches").optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await updateConfig(ctx.event.id, (cfg) => {
        if (input.protocol !== undefined) cfg.protocol = input.protocol;
        if (input.unitId !== undefined) cfg.unitId = input.unitId;
        if (input.endpointUrl !== undefined) cfg.endpointUrl = input.endpointUrl;
        if (input.intervalSeconds !== undefined)
          cfg.intervalSeconds = input.intervalSeconds;
      });
      return { ok: true as const };
    }),

  setConfig: raceOperateProcedure
    .meta({ mcp: { hidden: "Overlaps onlineInput.saveConfig, enable and disable." } })
    .input(
      z.object({
        enabled: z.boolean(),
        protocol: z.enum(["roc", "sicenter"]).default("roc"),
        url: z.string().url().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await updateConfig(ctx.event.id, (cfg) => {
        cfg.enabled = input.enabled;
        cfg.protocol = input.protocol;
        if (input.url) cfg.endpointUrl = input.url;
      });
      await requestBackgroundReconcile();
      return { ok: true as const };
    }),

  enable: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Switches the fetching of radio punches on",
        description: "The server asks the address in the settings for new punches at the chosen interval, until it is switched off.",
        risk: "external",
        data: "personal",
        preview: { op: "onlineInput.getConfig", fields: ["unitId", "endpointUrl", "intervalSeconds", "mapping"] },
      },
    }).mutation(async ({ ctx }) => {
    await updateConfig(ctx.event.id, (cfg) => {
      cfg.enabled = true;
    });
    await requestBackgroundReconcile();
    return { ok: true as const };
  }),

  disable: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Switches the fetching of radio punches off; punches taken in stay",
        risk: "write",
      },
    }).mutation(async ({ ctx }) => {
    await updateConfig(ctx.event.id, (cfg) => {
      cfg.enabled = false;
    });
    await requestBackgroundReconcile();
    return { ok: true as const };
  }),

  /**
   * One-shot poll. Runs synchronously and returns whatever the puller
   * managed to ingest. The interval poller keeps running independently.
   */
  pollNow: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Fetches radio punches once, now",
        description: "Works with the fetching switched off too, and then leaves it off. ok says that the address was asked, not that it answered: onlineInput.getStatus has the error.",
        risk: "external",
        data: "personal",
        preview: { op: "onlineInput.getConfig", fields: ["unitId", "endpointUrl", "intervalSeconds", "mapping"] },
      },
    }).mutation(async ({ ctx }) => {
    const cfg = await loadConfig(ctx.event.id);
    if (!cfg.endpointUrl || !cfg.unitId) {
      return {
        ok: false as const,
        message: "Configure endpoint URL and unit id first.",
        stats: { fetched: 0, inserted: 0 },
      };
    }
    // Force-enable for the duration of the poll so a manual click works
    // before the operator has flipped the running toggle.
    const wasEnabled = cfg.enabled;
    if (!wasEnabled) {
      await updateConfig(ctx.event.id, (c) => {
        c.enabled = true;
      });
    }
    let stats = { fetched: 0, inserted: 0 };
    try {
      stats = await pollOnceForEvent(ctx.event.id);
    } finally {
      if (!wasEnabled) {
        await updateConfig(ctx.event.id, (c) => {
          c.enabled = false;
        });
      }
    }
    return { ok: true as const, message: "Poll complete.", stats };
  }),

  /**
   * Reset the watermark so the next poll asks ROC for every punch again.
   * Safe mid-event: punches already stored are skipped by the puller's
   * conflict-skipping insert, so only the missing ones are added.
   */
  clearLastId: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Makes the next fetch ask for all radio punches again, from the first",
        description: "Punches that are stored already do not come twice; missing ones are filled in.",
        risk: "write",
      },
    }).mutation(async ({ ctx }) => {
    await updateConfig(ctx.event.id, (cfg) => {
      cfg.lastId = 0;
    });
    return { ok: true as const };
  }),

  /**
   * Add or update one raw-code → target mapping. `target` is one of
   * 1 (start), 2 (finish), 3 (check) — see legacy SPECIAL_PUNCH_OPTIONS
   * for the canonical names.
   */
  addMapping: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Says that a radio's code means start, finish or check",
        description: "It replaces what the code meant. Only punches fetched from now on follow it.",
        risk: "write",
      },
    })
    .input(
      z.object({
        rawCode: z.number().int().positive().describe("The code the radio sends"),
        target: z.union([z.literal(1), z.literal(2), z.literal(3)]).describe("1 start, 2 finish, 3 check"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await updateConfig(ctx.event.id, (cfg) => {
        cfg.mapping[input.rawCode] = input.target;
      });
      return { ok: true as const };
    }),

  removeMapping: raceOperateProcedure
    .meta({
      mcp: {
        summary: "Lets a radio's code be an ordinary control again",
        description: "Only punches fetched from now on follow it.",
        risk: "write",
      },
    })
    .input(z.object({ rawCode: z.number().int().positive().describe("The code the radio sends") }))
    .mutation(async ({ ctx, input }) => {
      await updateConfig(ctx.event.id, (cfg) => {
        delete cfg.mapping[input.rawCode];
      });
      return { ok: true as const };
    }),
});

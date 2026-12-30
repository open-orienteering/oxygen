/**
 * Settings → Height data (docs/map-terrain.md §7.0b, §7.8). Every
 * procedure is `adminProcedure`, the queries too (§7.0b answer 11). No
 * response carries the Geotorget password: the view is built from
 * `demSettingsStatus`, errors pass through `maskSecret`.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { prisma } from "../db.js";
import { adminProcedure, router } from "../trpc.js";
import { DEM_ACCOUNT_USER } from "../map-store/dem-settings.js";
import { demSettingsStore } from "../map-store/dem-settings-store.js";
import {
  clearDemAccount,
  demSettingsView,
  DemSettingsError,
  listDemMaps,
  retryDemMap,
  saveDemSettings,
  setDemAccount,
  startDemLiveCheck,
} from "../map-store/dem-settings-service.js";

// `mapterhorn` may be left out (a caller from before §7.0d): it is then saved off
const providersInput = z.object({
  lantmateriet: z.boolean().describe("Lantmäteriet, Sweden; needs the account"),
  mapterhorn: z.boolean().default(false).describe("Mapterhorn, open data for many countries"),
  glo30: z.boolean().describe("Copernicus GLO-30, the whole world, coarse"),
});
const resolutionInput = z.union([z.literal(1), z.literal(2)]);

function rethrow(err: unknown): never {
  if (err instanceof DemSettingsError) throw new TRPCError({ code: err.code, message: err.message });
  throw err;
}

export const demSettingsRouter = router({
  get: adminProcedure
    .meta({
      mcp: {
        summary: "Where height data is fetched from, at what resolution, and how the last connection test went",
        description: "It says whether an account is saved and by whom, never its password.",
        risk: "admin",
        data: "personal",
      },
    }).query(() => demSettingsView(demSettingsStore, process.env)),

  /** Providers and / or resolution; null resets one to the deploy's default. */
  save: adminProcedure
    .meta({
      mcp: {
        summary: "Chooses the sources and the resolution of height data for all maps of the instance",
        description: "Every map without height data is then tried with the new sources. Changing one source means sending all three.",
        risk: "admin",
        data: "personal",
        preview: { op: "demSettings.get", fields: ["status"] },
      },
    })
    .input(z.object({ providers: providersInput.nullable().describe("The sources that are on; null for the server's default").optional(), resolutionM: resolutionInput.nullable().describe("Metres between two heights; null for the server's default").optional() }))
    .mutation(async ({ input }) => {
      await saveDemSettings(prisma(), demSettingsStore, input);
      return demSettingsView(demSettingsStore, process.env);
    }),

  /** Checks the form only; no request is made (Test connection is the check). */
  setAccount: adminProcedure
    .meta({ mcp: { hidden: "Takes a credential, which is typed in Settings and never goes through Claude." } })
    .input(
      z.object({
        user: z.string().trim().min(1).max(200).regex(DEM_ACCOUNT_USER, "the user name must not contain ':' or spaces"),
        password: z.string().min(1).max(500),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const requeued = await setDemAccount(prisma(), demSettingsStore, { user: input.user, password: input.password, savedBy: ctx.user?.displayName || ctx.user?.email || null });
      return { requeued, view: await demSettingsView(demSettingsStore, process.env) };
    }),

  clearAccount: adminProcedure
    .meta({
      mcp: {
        summary: "Removes the saved Lantmäteriet account, so that no more height data comes from there",
        description: "The password is typed in again under Settings, Height data. An account from the server's own settings is used in its place, when there is one.",
        risk: "admin",
        data: "personal",
        preview: { op: "demSettings.get", fields: ["status"] },
      },
    }).mutation(async () => {
    await clearDemAccount(demSettingsStore);
    return demSettingsView(demSettingsStore, process.env);
  }),

  /** Each club map's DEM state (its newest version). */
  maps: adminProcedure
    .meta({
      mcp: {
        summary: "Which maps of the club's library have height data, from where, and why others lack it",
        risk: "admin",
      },
    }).query(() => listDemMaps(prisma(), demSettingsStore, process.env)),

  retry: adminProcedure
    .meta({
      mcp: {
        summary: "Tries again to fetch height data for a club map where that failed",
        description: "queued false says that there was nothing to try again: it has its data, or is being fetched.",
        risk: "admin",
      },
    }).input(z.object({ clubMapId: z.string().uuid().describe("The club map, by id in clubMap.usage") })).mutation(async ({ input }) => {
    try {
      return await retryDemMap(prisma(), input.clubMapId);
    } catch (err) {
      rethrow(err);
    }
  }),

  /** Starts §7.6's live check; the panel polls `get` for its result. */
  testConnection: adminProcedure
    .meta({
      mcp: {
        summary: "Tests the Lantmäteriet account by fetching height data for one club map",
        description: "It goes on after the answer: demSettings.get has the result under liveCheck.",
        risk: "admin",
        data: "personal",
      },
    }).input(z.object({ clubMapId: z.string().uuid().describe("The club map, by id in clubMap.usage") })).mutation(async ({ input, ctx }) => {
    try {
      const { record } = await startDemLiveCheck(prisma(), demSettingsStore, process.env, { clubMapId: input.clubMapId, by: ctx.user?.displayName || ctx.user?.email || null });
      return record;
    } catch (err) {
      rethrow(err);
    }
  }),
});

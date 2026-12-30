/**
 * What the process serves, by profile (docs/system/mcp.md §8). `full` is
 * Oxygen. `mcp-only` is the second service of an instance behind a login proxy:
 * it stands on the internet without that proxy, so it registers the routes of
 * MCP and nothing else. Nothing is filtered there; what is not registered is a 404.
 */
import "./bigint-json.js";
import Fastify, { type FastifyError, type FastifyInstance, type RouteOptions } from "fastify";
import cors from "@fastify/cors";
import {
  fastifyTRPCPlugin,
  type FastifyTRPCPluginOptions,
} from "@trpc/server/adapters/fastify";
import { appRouter, type AppRouter } from "./routers/index.js";
import { createContext } from "./trpc.js";
import { prisma } from "./db.js";
import { seedServerClock } from "./serverClock.js";
import { backgroundSupervisor } from "./background/supervisor.js";
import { registerVenueForwarder } from "./sync/venueForwarder.js";
import { nodeRole, SYNC_NODE_ID_HEADER, SYNC_SECRET_HEADER } from "./sync/nodeIdentity.js";
import { authHeaderName, authMode } from "./auth.js";
import { registerBackupRoute } from "./backup.js";
import { registerCourseExportRoute } from "./course-export.js";
import { registerDescriptionsPdfRoute } from "./course-maps/descriptions-pdf.js";
import { registerMapDocumentRoutes } from "./map-store/routes.js";
import { registerMapPreviewRoutes } from "./map-store/preview-routes.js";
import { registerMapHeightfieldRoutes } from "./map-store/heightfield-routes.js";
import { registerMapSourceRoutes } from "./map-store/source-routes.js";
import { registerMapUploadRoutes } from "./map-store/upload-routes.js";
import { startImportJobEngine } from "./map-store/jobs.js";
import { installDemConfigSource } from "./map-store/dem-settings-store.js";
import { startDemJobEngine } from "./map-store/dem-jobs.js";
import { registerRenderRoute } from "./course-maps/render-route.js";
import { registerCourseMapRoutes } from "./course-maps/routes.js";
import { registerStaticServe } from "./staticServe.js";
import { registerMcp } from "./mcp/http.js";
import { registerConnectPages } from "./connect/routes.js";
import { createReadyCheck, registerReadyRoute } from "./ready.js";
import { requestForLog } from "./request-log.js";
import { registerSecurityHeaders } from "./securityHeaders.js";
import { isOn, publicUrls } from "./mcp/config.js";

export type ServerProfile = "full" | "mcp-only";

export interface OxygenServer {
  server: FastifyInstance;
  /** What runs beside the requests. Before `listen`: a request may mint a version stamp. */
  startBackground(): Promise<void>;
  stopBackground(): Promise<void>;
}

/** The profile `MCP_ONLY` asks for. Throws where that would put something else than intended on the internet. */
export function profileFromEnv(): ServerProfile {
  if (!isOn(process.env.MCP_ONLY)) return "full";
  if (authMode() !== "proxy") {
    throw new Error("MCP_ONLY needs AUTH_MODE=proxy: in any other mode everybody may do everything.");
  }
  if (nodeRole() === "venue") throw new Error("MCP_ONLY is for the cloud instance; a venue box (NODE_ROLE=venue) does not serve MCP.");
  const urls = publicUrls();
  if ("problem" in urls) throw new Error(`MCP_ONLY: ${urls.problem}`);
  return "mcp-only";
}

export interface BuildOptions {
  logger?: boolean;
  /** Hears of every route, for the tests that hold the list. */
  onRoute?: (route: RouteOptions) => void;
}

export async function buildServer(profile: ServerProfile, options: BuildOptions = {}): Promise<OxygenServer> {
  const server = Fastify({
    logger: options.logger !== false && {
      level: "info",
      serializers: { req: requestForLog },
      transport: {
        target: "pino-pretty",
        options: { translateTime: "HH:MM:ss Z", ignore: "pid,hostname" },
      },
    },
    bodyLimit: (profile === "full" ? 50 : 1) * 1024 * 1024,
    maxParamLength: 500,
  });
  if (options.onRoute) server.addHook("onRoute", options.onRoute);

  registerSecurityHeaders(server);

  if (profile === "mcp-only") {
    registerMcpOnly(server);
    return { server, startBackground: seedClock, stopBackground: async () => {} };
  }
  await registerFull(server);
  return { server, startBackground, stopBackground: () => backgroundSupervisor().stop() };
}

function registerMcpOnly(server: FastifyInstance): void {
  server.get("/health", async () => ({ status: "ok" }));
  // The image's code on a database that is not migrated yet, for the minutes of a deploy.
  const { migrated } = createReadyCheck({ db: () => prisma() }, server.log);
  server.addHook("onRequest", async (req, reply) => {
    if (req.routeOptions.url === "/health" || (await migrated()).ok) return;
    return reply.code(503).header("Retry-After", "30").send({ error: "Oxygen is being updated. Try again in a minute." });
  });
  // A fault of the database or the code is not told to the internet.
  server.setErrorHandler<FastifyError>((err, req, reply) => {
    if (err.statusCode && err.statusCode < 500) return reply.send(err);
    req.log.error({ err }, "[MCP] a request failed");
    return reply.code(503).header("Retry-After", "5").send({ error: "Oxygen could not do that right now. Try again." });
  });
  registerMcp(server);
}

/**
 * The node clock restarts at zero: fold in the journal's highest stamp
 * before the first request can mint one (review SYNC-01).
 */
async function seedClock(): Promise<void> {
  seedServerClock((await prisma().journalEntry.aggregate({ _max: { hlc: true } }))._max.hlc);
}

async function startBackground(): Promise<void> {
  startImportJobEngine(prisma());
  await seedClock();
  startDemJobEngine(prisma());
  // Background services (LiveResults push, ROC polling, journal
  // shipping). Exactly one instance runs them, decided by a lease; the
  // holder keeps its timers in line with the per-event configuration so
  // a restart doesn't silently drop pushes and a change made on another
  // instance still takes effect. See background/supervisor.ts.
  void backgroundSupervisor()
    .start()
    .catch((err) => console.error("[background] startup failed:", err));
}

async function registerFull(server: FastifyInstance): Promise<void> {
  // CORS_ORIGINS (comma-separated) extends the dev defaults — a venue box
  // must allow the cloud-served PWA's HTTPS origin so stations on the LAN
  // can call it cross-origin (Chrome LNA lifts the mixed-content block).
  const extraOrigins = (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  await server.register(cors, {
    origin: [
      "http://localhost:5173",
      "http://localhost:4173",
      "http://localhost:8080",
      ...extraOrigins,
    ],
    credentials: true,
    allowedHeaders: [
      "content-type",
      "x-competition-id",
      "x-event-id",
      SYNC_SECRET_HEADER,
      SYNC_NODE_ID_HEADER,
      authHeaderName(),
      "x-kiosk-key",
    ],
  });

  // Venue role: cloud-owned mutations forward upstream before tRPC sees
  // them. No-op on the cloud / single-node deployments.
  registerVenueForwarder(server);

  await server.register(fastifyTRPCPlugin, {
    prefix: "/trpc",
    trpcOptions: {
      router: appRouter,
      createContext,
    } satisfies FastifyTRPCPluginOptions<AppRouter>["trpcOptions"],
  });

  registerMcp(server);
  registerConnectPages(server);

  const SERVER_START = new Date().toISOString();
  // Baked in at image build time (Dockerfile ARG BUILD_ID). Gives the web
  // client a version identity that survives process restarts — on Cloud Run
  // the process restarts constantly (scale-to-zero, instance swaps) without
  // any code change, so startedAt alone triggers false update prompts.
  const BUILD_ID = process.env.OXYGEN_BUILD_ID || null;
  // The image reference selected by the operator (`edge`, `v1.2.3`,
  // `sha-…`). Images carry their immutable SHA ref by default; deploy
  // tooling overrides it with the actual tag used for the rollout.
  const DEPLOY_REF = process.env.OXYGEN_DEPLOY_REF || null;
  // The application version (Dockerfile ARG BUILD_VERSION, computed by
  // scripts/build-version.mjs): `0.7.0` on a release, `0.7.0-3-gabc1234`
  // past it. Null on a local build; the web then shows its own baked value.
  const VERSION = process.env.OXYGEN_VERSION || null;
  server.get("/health", async () => ({ status: "ok", startedAt: SERVER_START }));
  // Readiness (database + migrations); /health stays the cheap liveness probe.
  registerReadyRoute(server, { db: () => prisma() });
  server.get("/api/version", async (_req, reply) =>
    reply
      .header("Cache-Control", "no-store")
      .send({
        startedAt: SERVER_START,
        buildId: BUILD_ID,
        deployRef: DEPLOY_REF,
        version: VERSION,
      }),
  );

  registerBackupRoute(server);
  registerCourseExportRoute(server);
  registerDescriptionsPdfRoute(server);
  registerMapDocumentRoutes(server);
  registerMapPreviewRoutes(server);
  registerMapHeightfieldRoutes(server);
  registerMapSourceRoutes(server);
  registerMapUploadRoutes(server);
  // DEM providers (docs/map-terrain.md §7.0 answer 4, §7.0d, §7.8): Settings →
  // Height data over the MAP_DEM_* environment, else Mapterhorn; re-read before each engine kick.
  installDemConfigSource(process.env);
  registerCourseMapRoutes(server);
  registerRenderRoute(server);

  // Single-container deployments (Cloud Run) serve the web bundle from the
  // API itself; compose deployments keep nginx and leave this unset.
  if (process.env.WEB_DIST_DIR) {
    await registerStaticServe(server, process.env.WEB_DIST_DIR);
  }

  // Club logo endpoint — serves PNGs from the global club_directory.
  server.get<{ Params: { eventorId: string }; Querystring: { variant?: string } }>(
    "/api/club-logo/:eventorId",
    async (req, reply) => {
      const eventorId = parseInt(req.params.eventorId, 10);
      if (!eventorId || isNaN(eventorId)) {
        return reply.code(400).send({ error: "Invalid eventorId" });
      }
      const variant = req.query.variant === "large" ? "large" : "small";
      const row = await prisma().clubDirectory.findUnique({
        where: { eventorId: BigInt(eventorId) },
      });
      const data =
        variant === "large" && row?.largeLogoPng
          ? row.largeLogoPng
          : row?.smallLogoPng;
      if (!data || data.length === 0) {
        return reply.code(404).send({ error: "No logo" });
      }
      return reply
        .header("Content-Type", "image/png")
        .header("Cache-Control", "public, max-age=86400")
        .send(Buffer.from(data));
    },
  );
}

import { defineConfig, devices } from "@playwright/test";
import { E2E_API_PORT, E2E_EVENTOR_PORT, E2E_PREVIEW_PORT, E2E_WEB_PORT } from "./e2e/helpers/ports";

/**
 * Every event reads the vector pipeline since E3 (docs/history/map-pipeline-switch.md,
 * history note): every spec runs once, in `chromium`, except the phone's.
 *
 * Specs for the phone (docs/course-editor.md §10; 08 §7): project `mobile`
 * runs them, and only them, on `devices["Pixel 7"]` (touch, coarse pointer,
 * 412 px); project `chromium` runs every other spec. `course-editor-phone.spec.ts`
 * is the course editor's phone subset (the editor's desktop flows are the
 * other `course-editor*.spec.ts`); `field-mode.spec.ts`'s desktop describe
 * sets its own device. A file run by more than one project would need a
 * per-project weight in `scripts/e2e-weights.mjs`
 * (`scripts/__tests__/e2e-config.test.mjs`).
 */
export const MOBILE_SPECS = [
  "**/field-mode.spec.ts",
  "**/course-editor-phone.spec.ts",
];

/**
 * Specs for the production bundle (G29; docs/dev/e2e-sharding.md "The preview
 * stack"; course-print.md §8.6 "Delivery"): `E2E_PREVIEW=1` swaps the
 * Vite dev server for `vite build` + `vite preview` on `E2E_PREVIEW_PORT`
 * (4400), where the service worker registers, and project `preview` runs
 * these files and only these. Without it they are in no project: the dev
 * server registers no service worker. The suffix is the one rule the
 * runner (`scripts/e2e-weights.mjs` `isPreviewSpec`) shares with this file.
 */
export const PREVIEW_SPECS = ["**/*.preview.spec.ts"];
const PREVIEW = process.env.E2E_PREVIEW === "1";

/**
 * The stack is parameterized so the sharded runner
 * (`scripts/e2e-sharded.mjs`) can launch N fully isolated stacks in
 * parallel — each with its own Postgres database, API server, and Vite
 * dev server. Without these env vars set, a plain `playwright test` run
 * is a single stack on 4100/4200/4300 against `oxygen_e2e` — ports of its
 * own (`e2e/helpers/ports.ts`), never the dev servers' 3002/5173, and
 * every server is started by the run itself (see `webServer` below), so
 * it always tests the code of the checkout it is run from.
 */
const API_PORT = E2E_API_PORT;
const WEB_PORT = PREVIEW ? E2E_PREVIEW_PORT : E2E_WEB_PORT;
const EVENTOR_PORT = E2E_EVENTOR_PORT;
const DB_NAME = process.env.E2E_DB_NAME ?? "oxygen_e2e";
// Shard label (e.g. "1") — used to keep per-shard artifact dirs apart (the
// preview stack's are `preview`).
const SHARD = process.env.E2E_SHARD;

const DATABASE_URL = `postgresql://oxygen:oxygen@localhost:5433/${DB_NAME}?schema=oxygen`;

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  outputDir: PREVIEW ? "test-results/preview" : SHARD ? `test-results/shard-${SHARD}` : "test-results",
  reporter: [
    ["html", { open: "never", outputFolder: PREVIEW ? "playwright-report/preview" : SHARD ? `playwright-report/shard-${SHARD}` : "playwright-report" }],
    ["list"],
  ],

  use: {
    // 127.0.0.1, NOT localhost: the dev servers listen on IPv4 only, and
    // Playwright's request stack resolves localhost to ::1 first with a
    // ~10s fallback — every page.request call would stall (observed after
    // the 1.62 bump as 30s beforeEach timeouts).
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    // The browser at the venue is in Sweden, the API (as in the Docker and
    // Cloud Run images) in UTC: a time-zone mix-up between them fails the
    // suite instead of passing only because both sides are UTC (BLD-14).
    timezoneId: "Europe/Stockholm",
    extraHTTPHeaders: {
      "x-forwarded-email": "e2e-admin@oxygen.test",
    },
  },

  projects: PREVIEW
    ? [
        {
          name: "preview",
          testMatch: PREVIEW_SPECS,
          use: { ...devices["Desktop Chrome"] },
        },
      ]
    : [
        {
          name: "chromium",
          testIgnore: [...MOBILE_SPECS, ...PREVIEW_SPECS],
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "mobile",
          testMatch: MOBILE_SPECS,
          use: { ...devices["Pixel 7"] },
        },
      ],

  /* Start the servers before the tests. `reuseExistingServer` is false for
   * all three on purpose: a run must never attach to a server it did not
   * start. Attaching silently tests whatever code that server runs — the
   * main checkout's `pnpm dev` from a worktree, or an orphan left behind by
   * a crashed run of another worktree — so a port already in use is an
   * error ("... is already used"), not a shortcut. */
  webServer: [
    {
      command: "pnpm exec tsx e2e/helpers/ensure-e2e-db.ts && pnpm exec tsx packages/api/src/index.ts",
      port: API_PORT,
      reuseExistingServer: false,
      env: {
        // Dedicated E2E database in the test PG container (:5433). Kept
        // separate from the integration test DB so the two suites can't
        // clobber each other.
        DATABASE_URL,
        PORT: String(API_PORT),
        TZ: "UTC",
        // Lets lease.spec.ts drive the node-to-node lease surface
        // (lease.acquire) the way a peer node would.
        SYNC_SHARED_SECRET: "e2e-sync-secret",
        // Keep Eventor calls inside the stack. Without this the suite
        // depends on eventor.orientering.se being up and on it accepting
        // the placeholder key, neither of which holds.
        EVENTOR_API_BASE_URL: `http://127.0.0.1:${EVENTOR_PORT}/`,
        // Short upload deadline so eventor-push.spec.ts can stall the stub
        // and see the "outcome unknown" notice without waiting a minute.
        EVENTOR_UPLOAD_TIMEOUT_MS: "2000",
        // No DEM request leaves the stack, even with a provider switched on in
        // Settings → Height data (docs/map-terrain.md §7.8 "Offline stacks").
        MAP_DEM_OFFLINE: "1",
        AUTH_MODE: "proxy",
        // Claude's connections (docs/system/mcp.md §9): the stub plays the client.
        MCP_PUBLIC_URL: `http://127.0.0.1:${API_PORT}/api/mcp`,
        MCP_APP_URL: `http://127.0.0.1:${WEB_PORT}`,
        MCP_ALLOWED_CIDRS: "any",
        MCP_OAUTH_CLIENT_HOSTS: `127.0.0.1:${EVENTOR_PORT}`,
        OXYGEN_ADMIN_EMAILS: "e2e-admin@oxygen.test",
        OXYGEN_BUILD_ID: "e81729be4f7fd564c47bb2098137403ef6dcb922",
        OXYGEN_DEPLOY_REF: "e2e",
        // A past-the-tag version, distinct from the web's own baked
        // `<package version>-dev`, so the footer test sees the server's.
        OXYGEN_VERSION: "0.7.0-3-ge81729b",
      },
    },
    {
      command: "node e2e/eventor-stub.mjs",
      port: EVENTOR_PORT,
      reuseExistingServer: false,
      env: {
        EVENTOR_STUB_PORT: String(EVENTOR_PORT),
      },
    },
    PREVIEW
      ? {
          // The production bundle (G29): `vite build` (the bundle only — type
          // checking is `pnpm build`'s), then `vite preview`, which takes
          // `server.proxy`, `host` and `strictPort` from vite.config.ts (the
          // port does not carry over, hence `--port`). The service worker
          // registers here, unlike on the dev server.
          command: `pnpm --filter @oxygen/web exec vite build && pnpm --filter @oxygen/web exec vite preview --port ${WEB_PORT}`,
          port: WEB_PORT,
          reuseExistingServer: false,
          timeout: 180_000,
          env: {
            WEB_PORT: String(WEB_PORT),
            API_PROXY_PORT: String(API_PORT),
          },
        }
      : {
          command: "pnpm --filter @oxygen/web dev",
          port: WEB_PORT,
          reuseExistingServer: false,
          env: {
            WEB_PORT: String(WEB_PORT),
            API_PROXY_PORT: String(API_PORT),
          },
        },
  ],
});

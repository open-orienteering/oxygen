import { test, expect, type Page } from "@playwright/test";
import { Client } from "pg";
import { API_BASE } from "./helpers/api-base";

/**
 * Settings → Height data (docs/map-terrain.md §7.0b, §7.8): the admin tab
 * and its explanation, saving the Geotorget account (write-only: shown as
 * saved with the user name, never sent back), clearing it, a provider
 * switched on and the club map's DEM state with its retry, Test
 * connection. The stack runs with `MAP_DEM_OFFLINE=1`, so no request
 * leaves it: the map's job ends `failed: http`, the test ends in an error.
 *
 * Leaves the settings as it found them: the account cleared, providers and
 * resolution reset, the live-check record, the sealing key and the DEM jobs
 * deleted, and the club map it uploaded removed, so later specs see DEM
 * fetch off and the next run starts clean.
 */

/** Obviously fake test values. */
const USER = "e2e-test-geotorget-user";
const PASSWORD = "e2e-test-password-not-real";
const HEADERS = { "content-type": "application/json", "x-forwarded-email": "e2e-admin@oxygen.test" };

async function trpc(path: string, input?: unknown, mutation = true): Promise<string> {
  const res = mutation
    ? await fetch(`${API_BASE}/trpc/${path}`, { method: "POST", headers: HEADERS, body: JSON.stringify(input ?? {}), signal: AbortSignal.timeout(20_000) })
    : await fetch(`${API_BASE}/trpc/${path}`, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  expect(res.ok, text).toBe(true);
  return text;
}

const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? `postgresql://oxygen:oxygen@localhost:5433/${process.env.E2E_DB_NAME ?? "oxygen_e2e"}?schema=oxygen`;

async function resetSettings(): Promise<void> {
  await trpc("demSettings.clearAccount");
  await trpc("demSettings.save", { providers: null, resolutionM: null });
  // the rows the tab has no control for: the last connection test and the sealing key; and the
  // DEM jobs, which only this spec makes on the E2E stack — the uploaded map's document is
  // content-addressed and outlives the club map, so a job would carry over to the next run
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query("DELETE FROM oxygen.settings WHERE key LIKE 'map\\_dem.%'");
    await db.query("DELETE FROM oxygen.map_dem_jobs");
    // and the DEM rows the coarser-level test seeds (offline, no other spec writes one)
    await db.query("DELETE FROM oxygen.map_heightfields WHERE source <> 'contours'");
  } finally {
    await db.end();
  }
}

let clubMapId: string | null = null;
const extraClubMaps: string[] = [];

/** Runs `sql` on the E2E database. */
async function sql<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    return (await db.query(text, values)).rows as T[];
  } finally {
    await db.end();
  }
}

/** Uploads the georeferenced test map to the club library; its id. */
async function uploadClubMap(page: Page): Promise<string> {
  await page.goto("/settings");
  await expect(page.getByTestId("library-dropzone")).toBeVisible({ timeout: 15_000 });
  const cards = page.locator('[data-testid^="library-map-card-"]');
  const cardIds = async () => (await cards.evaluateAll((els) => els.map((e) => e.getAttribute("data-testid") ?? ""))).filter(Boolean);
  const before = new Set(await cardIds());
  await page.getByTestId("library-map-upload").setInputFiles("e2e/test.ocd");
  await expect.poll(async () => (await cardIds()).filter((id) => !before.has(id)).length, { timeout: 30_000 }).toBe(1);
  const id = ((await cardIds()).find((c) => !before.has(c)) ?? "").replace("library-map-card-", "");
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  return id;
}

async function openTerrainTab(page: Page): Promise<void> {
  await page.goto("/settings?tab=terrain");
  await expect(page.getByTestId("height-data-panel")).toBeVisible({ timeout: 15_000 });
}

test.describe("Settings → Height data", () => {
  test.beforeAll(resetSettings);
  test.afterAll(async () => {
    await resetSettings();
    if (clubMapId) await trpc("clubMap.remove", { id: clubMapId });
    for (const id of extraClubMaps) await trpc("clubMap.remove", { id });
  });

  test("the tab, the account saved and cleared, a provider on, the map's state and retry", async ({ page }) => {
    test.setTimeout(120_000);

    // a georeferenced club map (SWEREF 99 TM) to list
    await page.goto("/settings");
    await expect(page.getByTestId("library-dropzone")).toBeVisible({ timeout: 15_000 });
    const cards = page.locator('[data-testid^="library-map-card-"]');
    const cardIds = async () => (await cards.evaluateAll((els) => els.map((e) => e.getAttribute("data-testid") ?? ""))).filter(Boolean);
    const before = new Set(await cardIds());
    await page.getByTestId("library-map-upload").setInputFiles("e2e/test.ocd");
    await expect.poll(async () => (await cardIds()).filter((id) => !before.has(id)).length, { timeout: 30_000 }).toBe(1);
    const added = (await cardIds()).find((id) => !before.has(id)) ?? "";
    clubMapId = added.replace("library-map-card-", "");
    expect(clubMapId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByTestId(added).getByTestId("library-map-name")).toBeVisible({ timeout: 30_000 });

    // the admin tab beside Eventor, with its explanation
    const tabs = page.getByTestId("library-tabs").locator("button");
    const names = await tabs.evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    expect(names.indexOf("library-tab-terrain")).toBe(names.indexOf("library-tab-eventor") + 1);
    await page.getByTestId("library-tab-terrain").click();
    await expect(page).toHaveURL(/[?&]tab=terrain/);
    const explanation = page.getByTestId("height-data-explanation");
    await expect(explanation).toContainText("Markhöjdmodell Nedladdning");
    await expect(explanation).toContainText("© Lantmäteriet");
    await expect(explanation).toContainText("Copernicus GLO-30");
    await expect(explanation).toContainText("Mapterhorn");
    await expect(page.getByTestId("height-data-geotorget-link")).toHaveAttribute("href", /^https:\/\/geotorget\.lantmateriet\.se\//);

    // nothing saved, nothing in the stack's environment, and an offline stack (MAP_DEM_OFFLINE): off
    await expect(page.getByTestId("height-data-provider-lantmateriet")).not.toBeChecked();
    await expect(page.getByTestId("height-data-provider-mapterhorn")).not.toBeChecked();
    await expect(page.getByTestId("height-data-provider-glo30")).not.toBeChecked();
    await expect(page.getByTestId("height-data-providers-origin")).toHaveText("Default");
    await expect(page.getByTestId("height-data-account-status")).toHaveText("No account");
    const row = page.getByTestId(`height-data-map-${clubMapId}`);
    await expect(row).toHaveAttribute("data-state", "disabled");
    await expect(row.getByTestId("height-data-map-retry")).toHaveCount(0);

    // save the account: shown as saved with the user name, the password never comes back
    await page.getByTestId("height-data-account-user").fill(USER);
    await page.getByTestId("height-data-account-password").fill(PASSWORD);
    await page.getByTestId("height-data-account-save").click();
    await expect(page.getByTestId("height-data-account-status")).toHaveText(`Saved: ${USER}`);
    await expect(page.getByTestId("height-data-account-saved-at")).toContainText("e2e-admin");
    await expect(page.getByTestId("height-data-account-password")).toHaveCount(0);
    expect(await trpc("demSettings.get", undefined, false)).not.toContain(PASSWORD);
    expect(await trpc("demSettings.maps", undefined, false)).not.toContain(PASSWORD);

    await page.reload();
    await expect(page.getByTestId("height-data-account-status")).toHaveText(`Saved: ${USER}`);
    await page.getByTestId("height-data-account-change").click();
    await expect(page.getByTestId("height-data-account-password")).toHaveValue("");
    await expect(page.getByTestId("height-data-account-user")).toHaveValue("");
    expect(await page.content()).not.toContain(PASSWORD);

    // GLO-30 on, saved here over the (empty) environment
    await page.getByTestId("height-data-provider-glo30").click();
    await expect(page.getByTestId("height-data-providers-origin")).toHaveText("Saved here");
    await expect(page.getByTestId("height-data-provider-glo30")).toBeChecked();

    // the map has not been fetched: fetch now, which fails offline and offers a retry
    await expect(row).toHaveAttribute("data-state", "pending");
    await row.getByTestId("height-data-map-retry").click();
    await expect(row).toHaveAttribute("data-state", "failed", { timeout: 30_000 });
    await expect(row).toContainText("the download failed");
    await expect(row).toContainText("glo30-30m");
    await expect(row.getByTestId("height-data-map-retry")).toHaveText("Retry");
    await row.getByTestId("height-data-map-retry").click();
    await expect(row).toHaveAttribute("data-state", "failed", { timeout: 30_000 });

    // Test connection on the map: offline, it ends in an error that is stored and shown
    await page.getByTestId("height-data-test-map").selectOption(clubMapId);
    await page.getByTestId("height-data-test-run").click();
    const result = page.getByTestId("height-data-test-result");
    await expect(result).toHaveAttribute("data-state", "error", { timeout: 60_000 });
    await expect(result).toContainText("MAP_DEM_OFFLINE");
    await page.reload();
    await expect(page.getByTestId("height-data-test-result")).toHaveAttribute("data-state", "error");
    expect(await page.content()).not.toContain(PASSWORD);

    // clear the account; reset the providers to the deploy's default: off again
    await page.getByTestId("height-data-account-clear").click();
    await expect(page.getByTestId("height-data-account-status")).toHaveText("No account");
    await expect(page.getByTestId("height-data-account-password")).toBeVisible();
    await page.getByTestId("height-data-providers-reset").click();
    await expect(page.getByTestId("height-data-providers-origin")).toHaveText("Default");
    await expect(page.getByTestId("height-data-provider-glo30")).not.toBeChecked();
    await expect(row).toHaveAttribute("data-state", "disabled");
  });

  test("Lantmäteriet on without an account stays off and says so; the resolution saves and resets", async ({ page }) => {
    await openTerrainTab(page);
    await page.getByTestId("height-data-provider-lantmateriet").click();
    await expect(page.getByTestId("height-data-provider-lantmateriet")).toBeChecked();
    await expect(page.getByTestId("height-data-lm-needs-account")).toBeVisible();
    await page.getByTestId("height-data-resolution-1").click();
    await expect(page.getByTestId("height-data-resolution-1")).toBeChecked();
    await expect(page.getByTestId("height-data-resolution-origin")).toHaveText("Saved here");
    await page.getByTestId("height-data-resolution-reset").click();
    await expect(page.getByTestId("height-data-resolution-origin")).toHaveText("Default");
    await expect(page.getByTestId("height-data-resolution-2")).toBeChecked();
    await page.getByTestId("height-data-providers-reset").click();
    await expect(page.getByTestId("height-data-lm-needs-account")).toHaveCount(0);
  });

  test("Mapterhorn switches on with its tile host shown, and a map then waits for it (§7.0d)", async ({ page }) => {
    test.setTimeout(120_000);
    const id = await uploadClubMap(page);
    extraClubMaps.push(id);
    await openTerrainTab(page);
    await expect(page.getByTestId("height-data-mapterhorn-host")).toHaveText("Tiles from tiles.mapterhorn.com");
    await page.getByTestId("height-data-provider-mapterhorn").click();
    await expect(page.getByTestId("height-data-provider-mapterhorn")).toBeChecked();
    await expect(page.getByTestId("height-data-providers-origin")).toHaveText("Saved here");
    const row = page.getByTestId(`height-data-map-${id}`);
    await expect(row).toHaveAttribute("data-state", "pending");
    // offline, the fetch fails on the Mapterhorn job
    await row.getByTestId("height-data-map-retry").click();
    await expect(row).toHaveAttribute("data-state", "failed", { timeout: 30_000 });
    await expect(row).toContainText("mapterhorn-2m");
    await page.getByTestId("height-data-providers-reset").click();
    await expect(page.getByTestId("height-data-provider-mapterhorn")).not.toBeChecked();
    await expect(row).toHaveAttribute("data-state", "disabled");
  });

  test("a map read one level coarser, and one over the cap naming the cap, in en and sv (§7.0c answer 12)", async ({ page }) => {
    test.setTimeout(120_000);
    const id = await uploadClubMap(page);
    extraClubMaps.push(id);
    // Lantmäteriet on with a (fake) account; offline, Fetch now ends failed: http and makes the job row
    await trpc("demSettings.setAccount", { user: USER, password: PASSWORD });
    await trpc("demSettings.save", { providers: { lantmateriet: true, mapterhorn: false, glo30: false } });
    await openTerrainTab(page);
    const row = page.getByTestId(`height-data-map-${id}`);
    await row.getByTestId("height-data-map-retry").click();
    await expect(row).toHaveAttribute("data-state", "failed", { timeout: 30_000 });
    const [job] = await sql<{ document_hash: string; version: number }>(
      "SELECT j.document_hash, j.version FROM oxygen.map_dem_jobs j JOIN oxygen.club_map_versions v ON v.document_hash = j.document_hash WHERE v.club_map_id = $1 AND j.provider = 'lantmateriet-2m'",
      [id],
    );
    expect(job).toBeTruthy();
    const key = [job.document_hash, job.version];

    // over the cap at 2 m and 4 m: the job names the window cells, as the engine writes it
    const overCap = async () => {
      const done = await sql("UPDATE oxygen.map_dem_jobs SET state = 'unavailable', reason = 'over-cap', error = $3, next_attempt_at = NULL WHERE document_hash = $1 AND version = $2 AND provider = 'lantmateriet-2m' RETURNING state", [
        ...key, "window-cells: the window needs 89.2 M cells at 2 m and 22.3 M at 4 m, over the cap of 64.0 M",
      ]);
      expect(done).toHaveLength(1);
    };
    // the panel's list comes from the persisted query cache for its 5 s staleTime: reload until the new state shows
    const reloadUntil = async (state: string) =>
      expect(async () => {
        await page.reload();
        await expect(row).toHaveAttribute("data-state", state, { timeout: 2_000 });
      }).toPass({ timeout: 20_000 });
    // done, read at 4 m: the anchored row's provider block carries the level read
    const readAt4 = async () => {
      await sql("UPDATE oxygen.map_dem_jobs SET state = 'done', reason = NULL, error = NULL, next_attempt_at = NULL WHERE document_hash = $1 AND version = $2 AND provider = 'lantmateriet-2m'", key);
      const header = { provider: { id: "lantmateriet-2m", resolutionM: 4, grade: "anchor", licence: "CC BY 4.0", attribution: "© Lantmäteriet", verticalDatum: "RH 2000" } };
      for (const source of ["ground.lantmateriet-2m", "contours.lantmateriet-2m"])
        await sql("INSERT INTO oxygen.map_heightfields (document_hash, source, version, bytes, size_bytes, header, report) VALUES ($1, $3, $2, '\\x00', 1, $4, $5) ON CONFLICT DO NOTHING", [...key, source, JSON.stringify(header), JSON.stringify({ share: { decided: 0.9 } })]);
    };

    await overCap();
    await reloadUntil("unavailable");
    await expect(row).toContainText("the map is too large");
    await expect(row.getByTestId("height-data-map-cap")).toHaveAttribute("data-cap", "window-cells");
    await expect(row.getByTestId("height-data-map-cap")).toHaveText("even one level coarser it needs more than 64 million height cells");
    await expect(row.getByTestId("height-data-map-retry")).toHaveCount(0);

    await readAt4();
    await reloadUntil("ready");
    await expect(row.getByTestId("height-data-map-cap")).toHaveCount(0);
    await expect(row.getByTestId("height-data-map-read-at")).toHaveAttribute("data-read-at", "4");
    await expect(row.getByTestId("height-data-map-read-at")).toHaveText("read at 4 m, one level coarser: the map is too large for 2 m");

    // Swedish
    await page.evaluate(() => localStorage.setItem("oxygen-lang", "sv"));
    await page.reload();
    await expect(row.getByTestId("height-data-map-read-at")).toHaveText("läst med 4 m, en nivå grövre: kartan är för stor för 2 m", { timeout: 15_000 });
    await sql("DELETE FROM oxygen.map_heightfields WHERE document_hash = $1 AND version = $2 AND source LIKE '%.lantmateriet-2m'", key);
    await overCap();
    await reloadUntil("unavailable");
    await expect(row).toContainText("kartan är för stor");
    await expect(row.getByTestId("height-data-map-cap")).toHaveText("även en nivå grövre behöver den fler än 64 miljoner höjdceller");
    await page.evaluate(() => localStorage.removeItem("oxygen-lang"));
  });

  test("Swedish explanation", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("oxygen-lang", "sv"));
    await openTerrainTab(page);
    await expect(page.getByTestId("library-tab-terrain")).toHaveText("Höjddata");
    await expect(page.getByTestId("height-data-explanation")).toContainText("Markhöjdmodell Nedladdning");
    await expect(page.getByTestId("height-data-explanation")).toContainText("Skapa en användare på Lantmäteriets Geotorget");
  });
});

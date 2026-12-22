/**
 * E2E tests for the kiosk readout station flow.
 *
 * Tests the critical path: mock-webserial card read → DeviceManager pipeline →
 * runner status updated in DB → correct kiosk readout screen displayed.
 *
 * Two test modes:
 * - Paired mode: admin page has mock-webserial, kiosk page receives via BroadcastChannel
 * - Standalone mode: kiosk page has mock-webserial directly (no admin page)
 *
 * IMPORTANT: Uses SI8 card numbers (2000000+) because an SI6 only gets a
 * minimal readout (card number only) from the WebSerial parser — no punch data.
 */

import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { getMockWebSerialScript } from "./helpers/mock-webserial";
import { connectMockSerialReader } from "./helpers/reader";
import { waitForTrpc } from "./helpers/trpc";
import { KIOSK_TAB_READY_TIMEOUT, openKioskTab } from "./helpers/kiosk";
import { API_BASE } from "./helpers/api-base";

declare global {
  interface Window {
    __siMock: {
      insertCard(
        cardNumber: number,
        punches?: Array<{ controlCode: number; time: number }>,
        options?: { hasFinish?: boolean; silentBlocks?: number[] },
      ): boolean;
      removeCard(): boolean;
      isConnected(): boolean;
    };
  }
}

const COMPETITION_NAME = "My example tävling";
const COMPETITION_ID = "itest";
const COMP_HEADERS = { "x-competition-id": COMPETITION_ID };

// Course 2 "Bana 2" controls (Öppen 2 class) — only 5 controls, manageable
const COURSE_2_CONTROLS = [81, 50, 40, 150, 100];

// ─── Helpers ───────────────────────────────────────────────

async function selectCompetition(page: Page) {
  await page.goto("/");
  await page.getByText(COMPETITION_NAME).click();
  await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible({
    timeout: 10000,
  });
}

function getNameId(page: Page): string {
  const url = new URL(page.url());
  return url.pathname.split("/").filter(Boolean)[0] || "";
}

/** Create a runner via direct API call */
async function createRunner(
  request: import("@playwright/test").APIRequestContext,
  name: string,
  cardNo: number,
  classId: number,
  startTime: number,
): Promise<{ id: number }> {
  const resp = await request.post(`${API_BASE}/trpc/runner.create`, {
    headers: COMP_HEADERS,
    data: { name, cardNo, classId, startTime },
  });
  const body = await resp.json();
  const id = body?.result?.data?.id ?? body?.result?.data?.json?.id;
  if (!id) throw new Error(`Failed to create runner: ${JSON.stringify(body).slice(0, 300)}`);
  return { id };
}

/** Look up a class ID by name via direct API call */
async function getClassId(
  request: import("@playwright/test").APIRequestContext,
  className: string,
): Promise<number> {
  const resp = await request.get(`${API_BASE}/trpc/class.list`, { headers: COMP_HEADERS });
  const body = await resp.json();
  const classes = (body?.result?.data ?? []) as Array<{ id: number; name: string }>;
  const cls = classes.find((c) => c.name === className);
  if (!cls) throw new Error(`Class "${className}" not found. Response: ${JSON.stringify(body).slice(0, 300)}`);
  return cls.id;
}

/** Set up admin page (with mock-webserial) and kiosk page in the same browser context */
async function setupAdminAndKiosk(context: BrowserContext) {
  const adminPage = await context.newPage();
  await adminPage.addInitScript(getMockWebSerialScript());

  // Select competition on admin page
  await selectCompetition(adminPage);
  const nameId = getNameId(adminPage);

  // Open kiosk page in same context (shares BroadcastChannel)
  const kioskPage = await openKioskTab(context, nameId);

  // Connect the mock SI reader on admin page
  await connectMockSerialReader(adminPage, 5000);

  return { adminPage, kioskPage, nameId };
}

// ─── Tests ─────────────────────────────────────────────────

test.describe("Kiosk Readout Station Flow", () => {
  // Track created runner IDs for cleanup
  const createdRunnerIds: number[] = [];

  test.afterAll(async ({ request }) => {
    // Clean up created runners so other test files aren't affected
    for (const id of createdRunnerIds) {
      try {
        await request.post(`${API_BASE}/trpc/runner.delete`, {
          headers: COMP_HEADERS,
          data: { id },
        });
      } catch {
        // Best-effort cleanup
      }
    }
  });

  test("a card that cannot be read completely tells the runner to insert it again", async ({ context }) => {
    const { adminPage, kioskPage } = await setupAdminAndKiosk(context);

    await adminPage.evaluate(() =>
      window.__siMock.insertCard(2800077, [{ controlCode: 81, time: 36360 }], { silentBlocks: [1] }),
    );

    await expect(kioskPage.getByText("Reading card...")).toBeVisible({ timeout: 10000 });
    await expect(kioskPage.getByTestId("kiosk-read-failed")).toBeVisible({ timeout: 15000 });
    await expect(kioskPage.getByTestId("kiosk-read-failed")).toContainText(
      "Insert your card again and wait for the beep.",
    );
    await expect(adminPage.getByTestId("card-read-failed-banner")).toBeVisible();
  });

  test("a card type that cannot be read sends the runner to the organisers", async ({ context }) => {
    const { adminPage, kioskPage } = await setupAdminAndKiosk(context);
    await adminPage.evaluate(() => window.__siMock.insertCard(14000123, []));
    const failed = kioskPage.getByTestId("kiosk-read-failed");
    await expect(failed).toBeVisible({ timeout: 10000 });
    await expect(failed).toContainText("14000123");
    await expect(failed).toContainText("cannot be read here");
    await expect(failed).not.toContainText("Insert your card again");
  });

  test("OK readout updates kiosk and persists runner status to DB", async ({ context, request }) => {
    const { adminPage, kioskPage } = await setupAdminAndKiosk(context);

    const classId = await getClassId(request, "Öppen 2");
    const cardNo = 2800003;
    const startTimeDs = 363000;
    const runner = await createRunner(request, "Test PersistRunner", cardNo, classId, startTimeDs);
    createdRunnerIds.push(runner.id);
    expect(runner.id).toBeGreaterThan(0);

    const beforeResp = await request.get(`${API_BASE}/trpc/runner.getById?input=${encodeURIComponent(JSON.stringify({ id: runner.id }))}`, { headers: COMP_HEADERS });
    const beforeBody = await beforeResp.json();
    const beforeStatus = beforeBody?.result?.data?.status ?? beforeBody?.result?.data?.json?.status;
    expect(beforeStatus).toBe(0);

    const readoutPromise = waitForTrpc(adminPage, "cardReadout.readout");
    const applyPromise = waitForTrpc(adminPage, "cardReadout.applyResult");

    await adminPage.evaluate(
      ({ cardNo, controls }) => {
        const punches = controls.map((code: number, i: number) => ({
          controlCode: code,
          time: 36600 + i * 120,
        }));
        window.__siMock.insertCard(cardNo, punches);
      },
      { cardNo, controls: COURSE_2_CONTROLS },
    );

    await readoutPromise;

    await expect(kioskPage.getByText("Test PersistRunner")).toBeVisible({ timeout: 10000 });
    await expect(kioskPage.getByText("Completed")).toBeVisible();
    await expect(kioskPage.getByText("Öppen 2")).toBeVisible();

    // Resolves only once applyResult has answered successfully.
    await applyPromise;

    const afterResp = await request.get(`${API_BASE}/trpc/runner.getById?input=${encodeURIComponent(JSON.stringify({ id: runner.id }))}`, { headers: COMP_HEADERS });
    const afterBody = await afterResp.json();
    const afterStatus = afterBody?.result?.data?.status ?? afterBody?.result?.data?.json?.status;
    expect(afterStatus).toBe(1); // RunnerStatus.OK = 1
  });

  test("a card read again prints the receipt of its current runner, not the cached one (WEB-02)", async ({ context, request }) => {
    test.setTimeout(60_000);
    const { adminPage, kioskPage, nameId } = await setupAdminAndKiosk(context);
    // Every print request the kiosk sends to the admin tab.
    await adminPage.evaluate((id) => {
      const w = window as unknown as { __prints: number[] };
      w.__prints = [];
      new BroadcastChannel(`oxygen-kiosk-${id}`).onmessage = (e) => {
        if (e.data?.type === "kiosk-print-receipt") w.__prints.push(e.data.runnerId);
      };
    }, nameId);
    const prints = () => adminPage.evaluate(() => (window as unknown as { __prints: number[] }).__prints);

    const classId = await getClassId(request, "Öppen 2");
    const cardNo = 2800031;
    const first = await createRunner(request, "E2E FirstHolder", cardNo, classId, 363000);
    createdRunnerIds.push(first.id);
    const punches = COURSE_2_CONTROLS.map((code, i) => ({ controlCode: code, time: 36600 + i * 120 }));
    const read = async () => {
      const done = waitForTrpc(adminPage, "cardReadout.readout");
      await adminPage.evaluate(({ cardNo, punches }) => { window.__siMock.insertCard(cardNo, punches); }, { cardNo, punches });
      await done;
    };

    await read();
    await expect(kioskPage.getByRole("heading", { name: "E2E FirstHolder" })).toBeVisible({ timeout: 10_000 });
    await expect.poll(prints, { timeout: 10_000 }).toEqual([first.id]);
    await adminPage.evaluate(() => { window.__siMock.removeCard(); });

    // The card changes hands (another day, a rental card): the kiosk's cache
    // still says it belongs to the first runner.
    await request.post(`${API_BASE}/trpc/runner.update`, { headers: COMP_HEADERS, data: { id: first.id, cardNo: 0 } });
    const second = await createRunner(request, "E2E SecondHolder", cardNo, classId, 363000);
    createdRunnerIds.push(second.id);

    await read();
    await expect(kioskPage.getByRole("heading", { name: "E2E SecondHolder" })).toBeVisible({ timeout: 10_000 });
    await expect.poll(prints, { timeout: 10_000 }).toEqual([first.id, second.id]);
    // Never a second print for the first holder from the cached row.
    await kioskPage.waitForTimeout(3_000);
    expect(await prints()).toEqual([first.id, second.id]);
  });

  test("MP readout shows missing punch on kiosk", async ({ context, request }) => {
    const { adminPage, kioskPage } = await setupAdminAndKiosk(context);

    const classId = await getClassId(request, "Öppen 2");
    const cardNo = 2800002;
    const startTimeDs = 363000;
    const runner = await createRunner(request, "Test MpRunner", cardNo, classId, startTimeDs);
    createdRunnerIds.push(runner.id);

    const readoutPromise = waitForTrpc(adminPage, "cardReadout.readout");
    const applyPromise = waitForTrpc(adminPage, "cardReadout.applyResult");

    // Insert card with only first 2 of 5 course controls → MP
    await adminPage.evaluate(
      ({ cardNo, controls }) => {
        const partial = controls.slice(0, 2);
        const punches = partial.map((code: number, i: number) => ({
          controlCode: code,
          time: 36600 + i * 120,
        }));
        window.__siMock.insertCard(cardNo, punches);
      },
      { cardNo, controls: COURSE_2_CONTROLS },
    );

    await readoutPromise;

    // Kiosk should show MP status
    await expect(kioskPage.getByText("Test MpRunner")).toBeVisible({ timeout: 10000 });
    await expect(kioskPage.getByText("Missing Punch")).toBeVisible();

    // Resolves only once applyResult has answered successfully.
    await applyPromise;
  });

  test("re-reading same card after registration shows pre-start (not register)", async ({ context, request }) => {
    const { adminPage, kioskPage } = await setupAdminAndKiosk(context);

    const cardNo = 2800004;

    // First read — card is unregistered, no punches (clean card)
    const firstReadoutPromise = waitForTrpc(adminPage, "cardReadout.readout");
    await adminPage.evaluate(
      ({ cardNo }) => { window.__siMock.insertCard(cardNo, []); },
      { cardNo },
    );
    await firstReadoutPromise;

    // Kiosk should show registration-waiting (card not registered)
    await expect(kioskPage.getByText("Registration in progress")).toBeVisible({ timeout: 10000 });

    // Remove card and wait for reader to return to idle
    await adminPage.evaluate(() => { window.__siMock.removeCard(); });
    await expect(adminPage.getByTestId("reader-status")).toBeVisible();

    // Register the runner via API
    const classId = await getClassId(request, "Öppen 2");
    const runner = await createRunner(request, "Test RereadRunner", cardNo, classId, 363000);
    createdRunnerIds.push(runner.id);

    // Re-read the SAME card — should now resolve as pre-start
    const secondReadoutPromise = waitForTrpc(adminPage, "cardReadout.readout");
    await adminPage.evaluate(
      ({ cardNo }) => { window.__siMock.insertCard(cardNo, []); },
      { cardNo },
    );
    await secondReadoutPromise;

    // Kiosk should show pre-start screen (runner is now registered)
    await expect(kioskPage.getByText("Ready to Start")).toBeVisible({ timeout: 10000 });
    await expect(kioskPage.getByText("Test RereadRunner")).toBeVisible();
  });

  test("re-reading card with punches after registration shows readout", async ({ context, request }) => {
    const { adminPage, kioskPage } = await setupAdminAndKiosk(context);

    const cardNo = 2800005;

    // First read — card has punches but runner not registered
    const firstReadoutPromise = waitForTrpc(adminPage, "cardReadout.readout");
    await adminPage.evaluate(
      ({ cardNo, controls }) => {
        const punches = controls.map((code: number, i: number) => ({
          controlCode: code,
          time: 36600 + i * 120,
        }));
        window.__siMock.insertCard(cardNo, punches);
      },
      { cardNo, controls: COURSE_2_CONTROLS },
    );
    await firstReadoutPromise;

    // The readout response arriving is not the end of the first read: the
    // admin still resolves the action and broadcasts it. Wait for the
    // kiosk to show that outcome so the second read cannot overlap it.
    await expect(kioskPage.getByText("Registration in progress")).toBeVisible({ timeout: 10000 });

    await adminPage.evaluate(() => { window.__siMock.removeCard(); });

    // Register runner and assign start time
    const classId = await getClassId(request, "Öppen 2");
    const runner = await createRunner(request, "Test RereadPunchRunner", cardNo, classId, 363000);
    createdRunnerIds.push(runner.id);

    // Re-read same card with same punches — should now be readout (not register)
    const secondReadoutPromise = waitForTrpc(adminPage, "cardReadout.readout");
    const applyPromise = waitForTrpc(adminPage, "cardReadout.applyResult");
    await adminPage.evaluate(
      ({ cardNo, controls }) => {
        const punches = controls.map((code: number, i: number) => ({
          controlCode: code,
          time: 36600 + i * 120,
        }));
        window.__siMock.insertCard(cardNo, punches);
      },
      { cardNo, controls: COURSE_2_CONTROLS },
    );
    await secondReadoutPromise;

    // Kiosk should show readout with completed status
    await expect(kioskPage.getByText("Test RereadPunchRunner")).toBeVisible({ timeout: 10000 });
    await expect(kioskPage.getByText("Completed")).toBeVisible();

    // Resolves only once applyResult has answered successfully.
    await applyPromise;
  });
});

// ─── Standalone mode tests ─────────────────────────────────
//
// These tests connect mock-webserial directly to the kiosk page.
// Standalone mode is injected via localStorage before page load,
// with autoResetSeconds=5 to avoid waiting 15 s for the default timer.
//
// Card numbers 2800020+ are used to avoid collision with paired-mode tests.

test.describe("Standalone mode: re-read after idle", () => {
  const createdRunnerIds: number[] = [];

  test.beforeAll(async ({ request }) => {
    // When the API server is reused between test runs (reuseExistingServer: true),
    // its in-memory `competitionConfigTableReady` set may be stale — it marks 'itest'
    // as already migrated even after global-setup has DROP+RECREATEd the database.
    // Switching to a different competition clears all table-ready caches via
    // getCompetitionClient's cache-clearing logic, so that the subsequent
    // competition.select("itest") call re-runs ensureCompetitionConfigTable and
    // adds the oos_card_returned column to the fresh database.
    await request.post(`${API_BASE}/trpc/competition.select`, { headers: COMP_HEADERS, data: { nameId: "itest_multirace" } });
  });

  test.afterAll(async ({ request }) => {
    for (const id of createdRunnerIds) {
      try {
        await request.post(`${API_BASE}/trpc/runner.delete`, { headers: COMP_HEADERS, data: { id } });
      } catch {
        // Best-effort cleanup
      }
    }
  });

  /**
   * Set up a standalone kiosk page:
   * - mock-webserial injected so __siMock is available
   * - localStorage settings injected so the kiosk starts in standalone mode
   *   with a short autoResetSeconds so tests don't wait 15 s
   */
  async function setupStandaloneKiosk(
    context: BrowserContext,
    nameId: string,
    autoResetSeconds = 5,
  ): Promise<Page> {
    const kioskPage = await context.newPage();

    // Inject mock-webserial before any page scripts run
    await kioskPage.addInitScript(getMockWebSerialScript());

    // Inject kiosk settings so the page starts in standalone mode
    await kioskPage.addInitScript(
      ({ nameId, autoResetSeconds }) => {
        localStorage.setItem(
          `oxygen-kiosk-settings-${nameId}`,
          JSON.stringify({ standalone: true, autoResetSeconds, requireClearCheck: false, writeToCard: false }),
        );
      },
      { nameId, autoResetSeconds },
    );

    await kioskPage.goto(`/${nameId}/kiosk`);
    await expect(kioskPage.getByText("Insert your SI card")).toBeVisible({
      timeout: KIOSK_TAB_READY_TIMEOUT,
    });

    // Connect the mock SI reader on the kiosk page itself
    await connectMockSerialReader(kioskPage, 5000);

    return kioskPage;
  }

  /** Resolve the competition nameId by navigating to "/" and clicking the competition */
  async function resolveNameId(context: BrowserContext): Promise<string> {
    const helperPage = await context.newPage();
    await helperPage.goto("/");
    await helperPage.getByText(COMPETITION_NAME).click();
    await expect(helperPage.getByRole("link", { name: "Dashboard" })).toBeVisible({ timeout: 10000 });
    const nameId = getNameId(helperPage);
    await helperPage.close();
    return nameId;
  }

  test("same card re-read after auto-reset shows readout again — regression test for lastProcessedRef bug", async ({
    context,
    request,
  }) => {
    // This test caught the bug where lastCardIdRef was never reset on idle,
    // meaning re-reading the same card after the kiosk auto-reset would be silently
    // ignored and the kiosk would stay stuck on the idle screen.
    // The first half also covers "first card read shows readout in standalone mode".
    const nameId = await resolveNameId(context);
    const kioskPage = await setupStandaloneKiosk(context, nameId, 5); // 5 s auto-reset

    const classId = await getClassId(request, "Öppen 2");
    const cardNo = 2800021;
    const runner = await createRunner(request, "E2E StandaloneReread", cardNo, classId, 363000);
    createdRunnerIds.push(runner.id);

    const punches = COURSE_2_CONTROLS.map((code, i) => ({
      controlCode: code,
      time: 36600 + i * 120,
    }));

    // ── First read ─────────────────────────────────────────
    const firstReadoutPromise = waitForTrpc(kioskPage, "cardReadout.readout");
    await kioskPage.evaluate(
      ({ cardNo, punches }) => { window.__siMock.insertCard(cardNo, punches); },
      { cardNo, punches },
    );
    await firstReadoutPromise;

    await expect(kioskPage.getByRole("heading", { name: "E2E StandaloneReread" })).toBeVisible({ timeout: 10000 });
    await expect(kioskPage.getByText("Completed")).toBeVisible();

    // Remove card and wait for auto-reset (5s timer) — assert directly with sufficient timeout
    await kioskPage.evaluate(() => { window.__siMock.removeCard(); });
    await expect(kioskPage.getByText("Insert your SI card")).toBeVisible({ timeout: 10000 });

    // ── Second read of the SAME card ───────────────────────
    const secondReadoutPromise = waitForTrpc(kioskPage, "cardReadout.readout");
    await kioskPage.evaluate(
      ({ cardNo, punches }) => { window.__siMock.insertCard(cardNo, punches); },
      { cardNo, punches },
    );
    await secondReadoutPromise;

    // Without the fix, the kiosk would stay on "Insert your SI card".
    await expect(kioskPage.getByRole("heading", { name: "E2E StandaloneReread" })).toBeVisible({ timeout: 10000 });
    await expect(kioskPage.getByText("Completed")).toBeVisible();
  });

  test("unresolved card entry does not trigger screen transition — guards against premature deduplication", async ({
    context,
    request,
  }) => {
    // Verifies that the standalone effect skips entries with actionResolved:false.
    // (DeviceManager emits these before its DB lookup completes.)
    // The kiosk should stay on the idle screen until the resolved update arrives.
    const nameId = await resolveNameId(context);
    const kioskPage = await setupStandaloneKiosk(context, nameId);

    const classId = await getClassId(request, "Öppen 2");
    const cardNo = 2800022;
    const runner = await createRunner(request, "E2E StandaloneUnresolved", cardNo, classId, 363000);
    createdRunnerIds.push(runner.id);

    // Insert the card — DeviceManager will emit an unresolved entry first and then
    // a resolved update. We cannot observe the intermediate unresolved state directly,
    // but we CAN verify the final screen is correct (readout, not idle or stuck).
    // This test primarily guards against regressions where the unresolved entry
    // permanently blocks the resolved update.
    const readoutPromise = waitForTrpc(kioskPage, "cardReadout.readout");
    await kioskPage.evaluate(
      ({ cardNo, controls }) => {
        const punches = controls.map((code: number, i: number) => ({
          controlCode: code,
          time: 36600 + i * 120,
        }));
        window.__siMock.insertCard(cardNo, punches);
      },
      { cardNo, controls: COURSE_2_CONTROLS },
    );

    await readoutPromise;

    // The resolved update must reach ReadoutScreen — not get blocked by the unresolved entry.
    await expect(kioskPage.getByRole("heading", { name: "E2E StandaloneUnresolved" })).toBeVisible({ timeout: 10000 });
    await expect(kioskPage.getByText("Completed")).toBeVisible();
  });
});

// ─── Standalone kiosk with the network down (SYNC-03 / SI-02 / SI-03 / MC-05) ──
//
// The standalone kiosk route sits outside CompetitionShell. With the server
// unreachable it used to store and queue nothing, never queue result.applied,
// and mark the card a duplicate so a re-read was skipped as well.

test.describe("Standalone kiosk: network down", () => {
  const createdRunnerIds: number[] = [];

  test.afterAll(async ({ request }) => {
    for (const id of createdRunnerIds) {
      try {
        await request.post(`${API_BASE}/trpc/runner.delete`, { headers: COMP_HEADERS, data: { id } });
      } catch {
        // Best-effort cleanup
      }
    }
  });

  /** The offline outbox of this browser profile, read straight from IndexedDB. */
  async function outbox(page: Page) {
    return page.evaluate(
      () =>
        new Promise<Array<{ type: string; status: string; competitionId: string; payload: Record<string, unknown> }>>(
          (resolve, reject) => {
            const open = indexedDB.open("oxygen-offline");
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              if (!db.objectStoreNames.contains("events")) return resolve([]);
              const all = db.transaction("events").objectStore("events").getAll();
              all.onsuccess = () => resolve(all.result);
              all.onerror = () => reject(all.error);
            };
          },
        ),
    );
  }

  async function resolveNameId(context: BrowserContext): Promise<string> {
    const helperPage = await context.newPage();
    await helperPage.goto("/");
    await helperPage.getByText(COMPETITION_NAME).click();
    await expect(helperPage.getByRole("link", { name: "Dashboard" })).toBeVisible({ timeout: 10000 });
    const nameId = getNameId(helperPage);
    await helperPage.close();
    return nameId;
  }

  async function openStandaloneKiosk(context: BrowserContext, nameId: string): Promise<Page> {
    const kioskPage = await context.newPage();
    await kioskPage.addInitScript(getMockWebSerialScript());
    await kioskPage.addInitScript(
      ({ nameId }) => {
        localStorage.setItem(
          `oxygen-kiosk-settings-${nameId}`,
          JSON.stringify({ standalone: true, autoResetSeconds: 5, requireClearCheck: false, writeToCard: false }),
        );
      },
      { nameId },
    );
    // The station sync prefetches the runner list once the event is selected.
    const warmed = context.waitForEvent("response", {
      predicate: (r) => r.url().includes("runner.list"),
      timeout: KIOSK_TAB_READY_TIMEOUT,
    });
    await kioskPage.goto(`/${nameId}/kiosk`);
    await expect(kioskPage.getByText("Insert your SI card")).toBeVisible({ timeout: KIOSK_TAB_READY_TIMEOUT });
    await warmed;
    await connectMockSerialReader(kioskPage, 5000);
    return kioskPage;
  }

  test("offline read is queued with its result, shown locally, and drains after reconnect", async ({
    context,
    request,
  }) => {
    const nameId = await resolveNameId(context);
    const classId = await getClassId(request, "Öppen 2");
    const cardNo = 2800061;
    const runner = await createRunner(request, "E2E OfflineKiosk", cardNo, classId, 363000);
    createdRunnerIds.push(runner.id);
    const punches = COURSE_2_CONTROLS.map((code, i) => ({ controlCode: code, time: 36600 + i * 120 }));

    const kioskPage = await openStandaloneKiosk(context, nameId);
    await context.setOffline(true);

    await kioskPage.evaluate(({ cardNo, punches }) => window.__siMock.insertCard(cardNo, punches), { cardNo, punches });

    // Resolved from the cached runner list, without the server.
    await expect(kioskPage.getByRole("heading", { name: "E2E OfflineKiosk" })).toBeVisible({ timeout: 10000 });

    // Both entries are in this browser's outbox, under the event of the URL.
    await expect(async () => {
      const events = (await outbox(kioskPage)).filter((e) => e.payload.cardNo === cardNo);
      expect(events.map((e) => e.type).sort()).toEqual(["card.read", "result.applied"]);
      expect(events.every((e) => e.competitionId === nameId && e.status === "pending")).toBe(true);
    }).toPass({ timeout: 10000 });
    await expect(kioskPage.getByTestId("kiosk-sync-badge")).toHaveAttribute("data-pending", "2");

    // Network back: the kiosk drains its own outbox and the result lands.
    await context.setOffline(false);
    await expect(kioskPage.getByTestId("kiosk-sync-badge")).toHaveCount(0, { timeout: 30000 });
    await expect(async () => {
      const resp = await request.get(
        `${API_BASE}/trpc/runner.getById?input=${encodeURIComponent(JSON.stringify({ id: runner.id }))}`,
        { headers: COMP_HEADERS },
      );
      const body = await resp.json();
      expect(body?.result?.data?.status ?? body?.result?.data?.json?.status).toBe(1);
    }).toPass({ timeout: 15000 });
  });
});

import { test, expect } from "@playwright/test";
import { reseed } from "./helpers/reseed";
import { uploadEventMap } from "./helpers/map-upload";
import { getMockWebSerialScript } from "./helpers/mock-webserial";
import { connectMockSerialReader } from "./helpers/reader";
import { waitForTrpc } from "./helpers/trpc";

// Malin Johannesson holds this SI6 card in the seed, with a stored OK result.
const SEED_CARD = 501438;

// Declare the global mock interface for TypeScript
declare global {
  interface Window {
    __siMock: {
      insertCard(
        cardNumber: number,
        punches?: Array<{ controlCode: number; time: number }>,
        options?: {
          hasFinish?: boolean;
          silentBlocks?: number[];
          ownerData?: {
            firstName?: string;
            lastName?: string;
            club?: string;
            sex?: string;
            dateOfBirth?: string;
            phone?: string;
          };
        },
      ): boolean;
      removeCard(): boolean;
      isConnected(): boolean;
      getWrittenData(): Uint8Array[];
      reset(): void;
    };
  }
}

// ─── Helpers ───────────────────────────────────────────────

async function selectCompetition(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByText("My example tävling").click();
  await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible({
    timeout: 10000,
  });
}

// Inject mock WebSerial before each test
test.beforeEach(async ({ page }) => {
  await page.addInitScript(getMockWebSerialScript());
});

// ─── Tests ─────────────────────────────────────────────────

test.describe("WebSerial SI Reader", () => {
  // The readouts write results; put the seed back.
  test.afterAll(reseed);
  test("connects reader and shows status indicator", async ({ page }) => {
    await selectCompetition(page);
    await expect(page.getByTestId("reader-menu")).toBeVisible();
    await expect(page.getByTestId("reader-menu")).toHaveText(/Connect Reader/);

    await connectMockSerialReader(page, 5000);
    await expect(page.getByTestId("reader-status")).toHaveText(/SI Reader/);

    const isConnected = await page.evaluate(() => window.__siMock.isConnected());
    expect(isConnected).toBe(true);
  });

  test("reader dialog lists the connected station", async ({ page }) => {
    await selectCompetition(page);

    await page.getByTestId("reader-menu").click();
    const dialog = page.getByTestId("reader-dialog");
    await expect(dialog.getByTestId("no-readers")).toBeVisible();
    await expect(dialog.getByTestId("connect-reader")).toContainText("USB station");
    await page.getByTestId("reader-dialog-close").click();
    await expect(dialog).toBeHidden();

    await connectMockSerialReader(page, 5000);
    await page.getByTestId("reader-status").click();
    const row = dialog.getByTestId("reader-row-serial");
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId("reader-status-chip")).toHaveText("Ready");
  });

  test("should disconnect reader via the reader dialog", async ({ page }) => {
    await selectCompetition(page);

    await connectMockSerialReader(page, 5000);

    await page.getByTestId("reader-status").click();
    await page.getByTestId("disconnect-reader").click();

    await expect(page.getByTestId("reader-dialog").getByTestId("no-readers")).toBeVisible({
      timeout: 5000,
    });
    await page.getByTestId("reader-dialog-close").click();
    await expect(page.getByTestId("reader-menu")).toBeVisible();
    expect(await page.evaluate(() => window.__siMock.isConnected())).toBe(false);
  });

  test("a card that cannot be read completely shows a banner and no readout", async ({ page }) => {
    await selectCompetition(page);
    await connectMockSerialReader(page, 5000);

    // Block 1 never arrives: the reader asks again once, then gives up (~4 s).
    await page.evaluate(() =>
      window.__siMock.insertCard(2401438, [{ controlCode: 31, time: 36360 }], { silentBlocks: [1] }),
    );

    const banner = page.getByTestId("card-read-failed-banner");
    await expect(banner).toBeVisible({ timeout: 10000 });
    await expect(banner).toContainText("2401438");
    await expect(banner).toContainText("was not read");
    // No result row and no readout notification for a card that was not read.
    await expect(page.getByTestId("card-notification")).toHaveCount(0);

    // The same card inserted again, this time answered in full, is read.
    await page.evaluate(() => window.__siMock.removeCard());
    const readout = waitForTrpc(page, "cardReadout.readout");
    await page.evaluate(() =>
      window.__siMock.insertCard(2401438, [{ controlCode: 31, time: 36360 }]),
    );
    await readout;
    await expect(page.getByTestId("card-notification")).toBeVisible({ timeout: 5000 });
  });

  test("an SI5 card is read with its punches", async ({ page }) => {
    await selectCompetition(page);
    await connectMockSerialReader(page, 5000);
    const stored = page.waitForRequest((r) => r.url().includes("cardReadout.storeReadout"));
    await page.evaluate(() =>
      window.__siMock.insertCard(209604, [
        { controlCode: 31, time: 36360 },
        { controlCode: 32, time: 36420 },
      ]),
    );
    const body = (await stored).postData() ?? "";
    expect(body).toContain('"cardNo":209604');
    expect(body).toContain('"cardType":"SI5"');
    expect(body).toMatch(/"controlCode":31.*"controlCode":32/);
    await expect(page.getByTestId("card-notification")).toContainText("209604");
  });

  test("a tCard is read with its punches and the units that made them", async ({ page }) => {
    await selectCompetition(page);
    await connectMockSerialReader(page, 5000);
    const stored = page.waitForResponse((r) => r.url().includes("cardReadout.storeReadout") && r.ok());
    await page.evaluate(() =>
      window.__siMock.insertCard(6123456, [
        { controlCode: 31, time: 36360 },
        { controlCode: 32, time: 36420 },
      ]),
    );
    const body = (await stored).request().postData() ?? "";
    expect(body).toContain('"cardType":"tCard"');
    expect(body).toContain('"punches":[{"controlCode":31,"time":363600,"unit":145678},{"controlCode":32,"time":364200,"unit":145678}]');
    await expect(page.getByTestId("card-notification")).toContainText("6123456");
  });

  test("an SI6 with more than 64 punches that stops at punch 64 points at the 192 setting", async ({ page }) => {
    await selectCompetition(page);
    await connectMockSerialReader(page, 5000);
    const punches = Array.from({ length: 70 }, (_, k) => ({ controlCode: 31 + k, time: 36360 + k * 10 }));
    // Block 2, the first above punch 64, never comes.
    await page.evaluate((p) => window.__siMock.insertCard(501900, p, { silentBlocks: [2] }), punches);
    const banner = page.getByTestId("card-read-failed-banner");
    await expect(banner).toBeVisible({ timeout: 10000 });
    await expect(banner).toContainText("192-punch setting");

    // When it comes, all 70 are read.
    await page.evaluate(() => window.__siMock.removeCard());
    const stored = page.waitForRequest((r) => r.url().includes("cardReadout.storeReadout"));
    await page.evaluate((p) => window.__siMock.insertCard(501900, p), punches);
    const body = (await stored).postData() ?? "";
    expect(body).toContain('"cardType":"SI6"');
    expect(body.match(/"controlCode"/g)).toHaveLength(70);
  });

  test("a card type Oxygen cannot read is refused by name", async ({ page }) => {
    await selectCompetition(page);
    await connectMockSerialReader(page, 5000);
    await page.evaluate(() => window.__siMock.insertCard(14000123, []));

    const banner = page.getByTestId("card-read-failed-banner");
    await expect(banner).toBeVisible({ timeout: 5000 });
    await expect(banner).toContainText("Card 14000123 (fCard) cannot be read by Oxygen");
    await expect(page.getByTestId("card-notification")).toHaveCount(0);
  });

  test("a 9 million card is an SI11 on the Cards page, with its memory warnings", async ({ page }) => {
    await selectCompetition(page);
    await connectMockSerialReader(page, 5000);
    const stored = page.waitForResponse((r) => r.url().includes("cardReadout.storeReadout") && r.ok());
    // The mock's flag byte: bit 7 set makes the control code 31 + 512.
    await page.evaluate(() =>
      window.__siMock.insertCard(9000123, [{ controlCode: 543, time: 36360 }]),
    );
    await stored;

    await page.goto(new URL(page.url()).pathname.split("/").slice(0, 2).join("/") + "/cards?card=9000123");
    const readout = page.getByTestId("readout-history-row").first();
    await expect(readout).toContainText("SI11");
    await readout.getByRole("button").click();
    await expect(page.getByTestId("card-read-warnings")).toContainText("control code above 511");
  });

  test("a SIAC measures its battery at readout, unless switched off in the reader dialog", async ({ page }) => {
    const measureWrites = () =>
      page.evaluate(
        () =>
          window.__siMock
            .getWrittenData()
            .filter((w) => Array.from(w).some((b, i) => b === 0x02 && w[i + 1] === 0xea)).length,
      );
    const read = async () => {
      const stored = page.waitForResponse((r) => r.url().includes("cardReadout.storeReadout") && r.ok());
      await page.evaluate(() => window.__siMock.insertCard(8123456, [{ controlCode: 31, time: 36360 }]));
      await stored;
      await page.evaluate(() => window.__siMock.removeCard());
    };
    const cardPage = () => new URL(page.url()).pathname.split("/").slice(0, 2).join("/") + "/cards?card=8123456";

    await selectCompetition(page);
    await connectMockSerialReader(page, 5000);
    await read();
    expect(await measureWrites()).toBe(1);
    await page.goto(cardPage());
    await expect(page.getByTestId("battery-measured")).toHaveText("measured at this read");
    await expect(page.getByText("2.98V").first()).toBeVisible();

    await connectMockSerialReader(page, 5000);
    await page.getByTestId("reader-status").click();
    await page.getByTestId("siac-measure").uncheck();
    await page.keyboard.press("Escape");
    const before = await measureWrites();
    await read();
    expect(await measureWrites()).toBe(before);
    await page.goto(cardPage());
    await expect(page.getByTestId("battery-measured")).toHaveText("stored on the card earlier");
    await expect(page.getByText("2.71V").first()).toBeVisible();
  });

  test("readout notification navigates to card readout", async ({ page }) => {
    await selectCompetition(page);

    await connectMockSerialReader(page, 5000);

    const resolutionPromise = waitForTrpc(page, "cardReadout.readout");

    await page.evaluate(() =>
      window.__siMock.insertCard(501438, [
        { controlCode: 31, time: 36360 },
        { controlCode: 32, time: 36420 },
        { controlCode: 33, time: 36480 },
      ]),
    );

    await resolutionPromise;

    await expect(page.getByTestId("card-notification")).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId("card-notification")).toContainText("501438");
    await expect(page.getByTestId("card-notification-view")).toContainText("View Readout");

    await page.getByTestId("card-notification-view").click();

    await expect(page).toHaveURL(/card-readout.*card=501438/);
    await expect(page.getByPlaceholder("Enter SI card number...")).toHaveValue("501438");
  });

  test("should auto-populate card readout page on card read", async ({
    page,
  }) => {
    // Go directly to card-readout page
    await selectCompetition(page);
    await page.getByTestId("more-menu-button").click();
    await page.getByTestId("more-menu-content").getByRole("link", { name: "Card Readout", exact: true }).click();

    await expect(
      page.getByPlaceholder("Enter SI card number..."),
    ).toBeVisible({ timeout: 5000 });

    // Connect reader
    await connectMockSerialReader(page, 5000);

    // Verify the "SI Reader connected" hint is shown
    await expect(page.getByText("SI Reader connected")).toBeVisible();

    // Insert a card
    await page.evaluate(() =>
      window.__siMock.insertCard(2501438, [
        { controlCode: 31, time: 36360 },
        { controlCode: 32, time: 36420 },
      ]),
    );

    // Card number should auto-populate
    await expect(
      page.getByPlaceholder("Enter SI card number..."),
    ).toHaveValue("2501438", { timeout: 5000 });

    // "Card read from SI reader" banner should appear
    await expect(page.getByTestId("from-reader-banner")).toBeVisible({
      timeout: 5000,
    });

    // The notification banner should NOT appear (we're on card-readout page)
    await expect(page.getByTestId("card-notification")).not.toBeVisible();
  });

  test("should show pre-start notification for known runner with clean card", async ({
    page,
  }) => {
    await selectCompetition(page);

    // Connect reader
    await connectMockSerialReader(page, 5000);

    // Wait for the runner resolution API call to complete after inserting the card
    const resolutionPromise = waitForTrpc(page, "cardReadout.readout");

    // Insert card 500671 (Eva Rådberg — Status=0, no FinishTime, truly pre-start)
    // with NO punches and NO finish
    await page.evaluate(() =>
      window.__siMock.insertCard(500671, [], { hasFinish: false }),
    );

    await resolutionPromise;

    // Notification should show "View Start" action
    await expect(page.getByTestId("card-notification")).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByTestId("card-notification")).toContainText("500671");
    await expect(page.getByTestId("card-notification-view")).toContainText(
      "View Start",
    );

    // Click → should navigate to start station
    await page.getByTestId("card-notification-view").click();
    await expect(page).toHaveURL(/start-station.*card=500671/);
  });

  test("should show owner data from SIAC card in register notification", async ({
    page,
  }) => {
    await selectCompetition(page);

    // Connect reader
    await connectMockSerialReader(page, 5000);

    // Wait for the runner resolution API call to complete after inserting the card.
    // The DeviceManager first stores the readout, then calls cardReadout.readout
    // to determine the action (register/readout/pre-start). Without waiting, the
    // notification may still show the default action.
    const resolutionPromise = waitForTrpc(page, "cardReadout.readout");

    // Insert a SIAC card (8xxx range = SI10 layout) with owner data
    await page.evaluate(() =>
      window.__siMock.insertCard(
        8007045,
        [{ controlCode: 31, time: 36360 }],
        {
          ownerData: {
            firstName: "Marcus",
            lastName: "Andersson",
            club: "Skogslansen",
            sex: "M",
          },
        },
      ),
    );

    await resolutionPromise;

    // Notification should show owner name and club
    const notif = page.getByTestId("card-notification");
    await expect(notif).toBeVisible({ timeout: 5000 });
    await expect(notif).toContainText("8007045");
    await expect(notif).toContainText("Marcus Andersson", { timeout: 5000 });
    await expect(notif).toContainText("Skogslansen");

    // Click Register — RegistrationDialog should open with data pre-filled
    await page.getByTestId("card-notification-view").click();
    await expect(page.getByTestId("registration-dialog")).toBeVisible({ timeout: 5000 });

    const dialog = page.getByTestId("registration-dialog");

    // Card number should be pre-filled
    await expect(dialog.locator("input[placeholder='e.g. 500123']")).toHaveValue(
      "8007045",
    );
    // Name should be pre-filled
    await expect(
      dialog.locator("input[placeholder='First Last']"),
    ).toHaveValue("Marcus Andersson");
  });

  test("should show register notification for unknown card", async ({
    page,
  }) => {
    await selectCompetition(page);

    // Connect reader
    await connectMockSerialReader(page, 5000);

    // Wait for the runner resolution API call to complete after inserting the card
    const resolutionPromise = waitForTrpc(page, "cardReadout.readout");

    // Insert a card that doesn't exist in the DB
    await page.evaluate(() =>
      window.__siMock.insertCard(2999999, [
        { controlCode: 31, time: 36360 },
      ]),
    );

    await resolutionPromise;

    // Notification should show with card number and "Register" action
    await expect(page.getByTestId("card-notification")).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByTestId("card-notification")).toContainText(
      "2999999",
    );
    // The action button should say "Register"
    await expect(page.getByTestId("card-notification-view")).toContainText(
      "Register",
    );

    // Click "Register" — RegistrationDialog should open (no navigation)
    await page.getByTestId("card-notification-view").click();
    await expect(page.getByTestId("registration-dialog")).toBeVisible({ timeout: 5000 });

    const dialog = page.getByTestId("registration-dialog");
    // Card number should be pre-filled
    await expect(dialog.locator("input[placeholder='e.g. 500123']")).toHaveValue(
      "2999999",
    );
  });

  test("should track recent cards in floating panel", async ({ page }) => {
    await selectCompetition(page);

    // Connect reader
    await connectMockSerialReader(page, 5000);

    // Read two cards
    await page.evaluate(() =>
      window.__siMock.insertCard(2501001, [
        { controlCode: 31, time: 36360 },
      ]),
    );
    // Wait for first card to be processed
    await expect(page.getByTestId("card-notification")).toBeVisible({ timeout: 5000 });
    await page.evaluate(() => window.__siMock.removeCard());
    await page.evaluate(() =>
      window.__siMock.insertCard(2501002, [
        { controlCode: 32, time: 36420 },
      ]),
    );

    // Wait for the recent cards button to appear with badge
    await expect(page.getByTestId("recent-cards-button")).toBeVisible({
      timeout: 5000,
    });

    // Open the recent cards panel
    await page.getByTestId("recent-cards-button").click();
    await expect(page.getByTestId("recent-cards-panel")).toBeVisible();

    // Should contain both card numbers
    const panel = page.getByTestId("recent-cards-panel");
    await expect(panel).toContainText("2501002");
    await expect(panel).toContainText("2501001");
  });
});

// The post-readout map draws the event's map document (09 §4 B gate,
// docs/map-rendering.md §5.4). Last in the file: it gives the seed event a
// map, and `reseed()` takes it away again for the specs after this one.
test.describe("post-readout map", () => {
  test.afterAll(reseed);

  test("the card readout map draws the map document", async ({ page }) => {
    test.setTimeout(120_000);
    await selectCompetition(page);
    const viewer = page.getByTestId("map-viewer").first();
    const upload = page.getByTestId("map-panel").first().getByRole("button", { name: "Upload map" });
    await expect(viewer.or(upload)).toBeVisible({ timeout: 60_000 });
    if (!(await viewer.isVisible())) await uploadEventMap(page);
    await expect(viewer).toBeVisible({ timeout: 60_000 });

    await connectMockSerialReader(page, 5000);
    const resolved = waitForTrpc(page, "cardReadout.readout");
    await page.evaluate(() =>
      window.__siMock.insertCard(501438, [
        { controlCode: 31, time: 36360 },
        { controlCode: 32, time: 36420 },
        { controlCode: 33, time: 36480 },
      ]),
    );
    await resolved;
    await page.getByTestId("card-notification-view").click();
    await expect(page).toHaveURL(/card-readout.*card=501438/);

    const readoutMap = page.getByTestId("map-viewer").last();
    await expect(readoutMap).toBeVisible({ timeout: 60_000 });
    await expect(readoutMap.getByTestId("map-vector-layer")).toHaveAttribute("data-ready", "true", {
      timeout: 30_000,
    });
  });
});

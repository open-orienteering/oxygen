import { test, expect } from "@playwright/test";

test.describe("Competition Selection", () => {
  test("should show the build version in the footer", async ({ page }) => {
    // An operator needs to be able to tell which build a tab is running —
    // a stale tab after a deploy is otherwise invisible.
    await page.goto("/");

    const version = page.getByTestId("build-version");
    await expect(version).toBeVisible({ timeout: 10000 });
    await expect(version).toHaveText(/Build: \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    await expect(version).toContainText("Image: e2e");
    await expect(version).toContainText("Commit: e81729b");
    // The application version is the server's (OXYGEN_VERSION in
    // playwright.config.ts), not the dev bundle's `<package>-dev`.
    await expect(page.getByTestId("app-version")).toHaveText(
      "Oxygen v0.7.0-3-ge81729b · Connected to PostgreSQL",
    );
    // A build past a tag links to its commit.
    await expect(page.getByTestId("app-version-link")).toHaveAttribute(
      "href",
      "https://github.com/open-orienteering/oxygen/commit/e81729b",
    );
  });

  test("hides Image: when the deploy ref is the version's own tag", async ({ page }) => {
    // A release deployed by its tag (`deploy.sh v0.7.0`): the footer reads
    // `Oxygen v0.7.0` and the build line carries no `Image: v0.7.0`.
    await page.route("**/api/version", (route) =>
      route.fulfill({
        json: {
          startedAt: "2026-11-13T17:14:00.000Z",
          buildId: "2dd412d0000000000000000000000000000000000",
          deployRef: "ghcr.io/open-orienteering/oxygen:v0.7.0",
          version: "0.7.0",
        },
      }),
    );
    await page.goto("/");

    const version = page.getByTestId("build-version");
    await expect(version).toContainText("Commit: 2dd412d", { timeout: 10000 });
    await expect(version).not.toContainText("Image:");
    await expect(page.getByTestId("app-version")).toHaveText(
      "Oxygen v0.7.0 · Connected to PostgreSQL",
    );
    // A release links to its GitHub release page.
    await expect(page.getByTestId("app-version-link")).toHaveAttribute(
      "href",
      "https://github.com/open-orienteering/oxygen/releases/tag/v0.7.0",
    );
  });

  test("falls back to the bundle's own version when the server has none", async ({ page }) => {
    // A local build (`pnpm dev`, `docker compose --build`): the API answers
    // `version: null` and the dev bundle bakes `<package version>-dev`.
    await page.route("**/api/version", (route) =>
      route.fulfill({
        json: { startedAt: "2026-11-13T17:14:00.000Z", buildId: null, deployRef: null, version: null },
      }),
    );
    await page.goto("/");

    await expect(page.getByTestId("app-version")).toHaveText(
      /^Oxygen v\d+\.\d+\.\d+-dev · Connected to PostgreSQL$/,
      { timeout: 10000 },
    );
    // A local build has no release to link to.
    await expect(page.getByTestId("app-version-link")).toHaveCount(0);
  });

  test("should list competitions from the database", async ({ page }) => {
    await page.goto("/");

    await expect(page.getByRole("heading", { name: "Oxygen" })).toBeVisible();
    await expect(page.getByText("Select an event to manage")).toBeVisible();

    await expect(page.getByText("My example tävling")).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByText("2026-04-15")).toBeVisible();
    await expect(page.getByText("Test competition", { exact: true })).toBeVisible();
  });

  test("should select a competition and show dashboard", async ({ page }) => {
    await page.goto("/");

    await page.getByText("My example tävling").click();

    // Should navigate to the dashboard with tabs
    await expect(
      page.locator("header").getByText("My example tävling"),
    ).toBeVisible({ timeout: 10000 });

    // Should show tab navigation
    await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Runners", exact: true })).toBeVisible();

    // Event is now in the More menu
    await page.getByTestId("more-menu-button").click();
    await expect(page.getByTestId("more-menu-content").getByRole("link", { name: "Event", exact: true })).toBeVisible();
  });

});

test.describe("Competition Dashboard", () => {
  async function goToDashboard(page: import("@playwright/test").Page) {
    await page.goto("/");
    await page.getByText("My example tävling").click();
    // Wait for dashboard to load by checking for the "Not Yet Started"
    // status card. Wide timeout: under parallel-shard load the initial
    // dashboard queries can exceed 10s.
    await expect(page.getByText("Not Yet Started")).toBeVisible({
      timeout: 20000,
    });
  }

  test("should display correct runner and club counts", async ({ page }) => {
    await goToDashboard(page);

    // Check that runner and club stat cards display numbers
    // Stat cards are the first grid (cols-5), use getByRole scoped to it
    const statsGrid = page.locator(".grid.grid-cols-2").first();
    await expect(statsGrid.getByRole("button", { name: /Runners.*54/ })).toBeVisible();
    // Club count may vary due to Eventor sync tests, just verify it's > 0
    const clubCard = statsGrid.getByRole("button", { name: /Clubs/ });
    const clubText = await clubCard.textContent();
    const clubCount = parseInt(clubText?.replace(/\D/g, "") ?? "0", 10);
    expect(clubCount).toBeGreaterThan(0);
  });

  test("should display race status cards", async ({ page }) => {
    await goToDashboard(page);

    await expect(page.getByText("Not Yet Started")).toBeVisible();
    await expect(page.getByText("In the Forest")).toBeVisible();
    await expect(page.getByText("Finished")).toBeVisible();
  });

  test("should display map section", async ({ page }) => {
    await goToDashboard(page);

    // Map section should be present — either upload prompt or loaded map
    // The itest competition may or may not have a map uploaded
    await expect(
      page.getByRole("button", { name: "Upload map" })
        .or(page.getByTestId("map-viewer"))
    ).toBeVisible({ timeout: 5000 });
  });

  test("should show descriptions toggle when a class is selected on map", async ({ page }) => {
    await goToDashboard(page);

    // Wait for map panel to become interactive (upload button or loaded map)
    const uploadBtn = page.getByRole("button", { name: "Upload map" });
    const allClassesText = page.getByText("All classes");
    await expect(uploadBtn.or(allClassesText).first()).toBeVisible({ timeout: 10000 });

    if (await uploadBtn.isVisible()) {
      const fileChooserPromise = page.waitForEvent("filechooser");
      await uploadBtn.click();
      const fileChooser = await fileChooserPromise;
      await fileChooser.setFiles("e2e/test.ocd");
      // Wait for map to load
      await expect(page.getByTestId("map-viewer").first()).toBeVisible({ timeout: 15000 });
    }

    // Select a class in the map panel's filter dropdown
    await expect(page.getByText("All classes")).toBeVisible({ timeout: 15000 });
    await page.getByText("All classes").click();
    await page.getByText("Öppen 1", { exact: true }).click();

    // The Descriptions button should appear
    const descBtn = page.getByRole("button", { name: "Descriptions" });
    await expect(descBtn).toBeVisible({ timeout: 5000 });

    // Click to toggle on
    await descBtn.click();
    await expect(page.getByRole("button", { name: "Hide descriptions" })).toBeVisible();

    // Click to toggle off
    await page.getByRole("button", { name: "Hide descriptions" }).click();
    await expect(page.getByRole("button", { name: "Descriptions" })).toBeVisible();
  });

  test("should navigate back to competition list", async ({ page }) => {
    await goToDashboard(page);

    await page
      .getByRole("button", { name: "Back to event list" })
      .click();

    await expect(page.getByRole("heading", { name: "Oxygen" })).toBeVisible();
    await expect(page.getByText("My example tävling")).toBeVisible();
  });
});

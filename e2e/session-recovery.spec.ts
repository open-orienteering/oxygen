/**
 * PWA / IAP session recovery: expired sessions fail competition.select as a
 * CORS "Failed to fetch" (no tRPC code). The shell must show Reconnecting…
 * rather than "Event not found", then recover when the network works again.
 */
import { test, expect } from "@playwright/test";

test.describe("session recovery", () => {
  test("network-class select failure shows reconnecting, not not-found", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    let failSelect = true;
    await page.route("**/trpc/**", async (route) => {
      const url = route.request().url();
      if (failSelect && url.includes("competition.select")) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });

    await page.goto("/itest");
    await expect(page.getByTestId("session-reconnecting")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("Event not found")).toHaveCount(0);
    await expect(page.getByText(/Reconnecting/)).toBeVisible();

    // The retry page retries by itself (2 s, then backoff).
    failSelect = false;

    await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("Event not found")).toHaveCount(0);
  });
});

test.describe("event list offline", () => {
  test("the saved list shows when the server cannot be reached, with a note and retry", async ({ page, context }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    await expect(page.getByText("My example tävling")).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("oxygen.eventList"))).toContain("itest");
    await expect(page.getByTestId("event-list-status")).toHaveCount(0);

    let down = true;
    await context.route("**/trpc/**", (route) => (down ? route.abort("failed") : route.fallback()));
    // Nothing persisted but the saved list (as after weeks away).
    await page.evaluate(() => indexedDB.deleteDatabase("keyval-store"));
    await page.reload();
    await expect(page.getByText("My example tävling")).toBeVisible();
    await expect(page.getByTestId("event-list-status")).toHaveAttribute("data-state", "offline", { timeout: 20_000 });
    await expect(page.getByText("Connection Error")).toHaveCount(0);

    down = false;
    await page.getByTestId("event-list-status").getByRole("button").click();
    await expect(page.getByTestId("event-list-status")).toHaveCount(0, { timeout: 20_000 });
  });
});

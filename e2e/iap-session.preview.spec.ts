import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { agePersistedQueryCache } from "./helpers/query-blob";

/**
 * An expired Cloud IAP session under the service worker
 * (docs/bugfixes/pwa-iap-reload-loop.md). Only the preview stack registers
 * the worker, so only here is the production path seen: a plain reload is
 * answered from the precache and never reaches IAP, so the app renews the
 * session with one sign-in navigation (`?oxygen-signin=`) that the worker
 * leaves to the network, and shows the saved event list meanwhile.
 *
 * IAP is faked with `context.route`, which in Chromium also sees the
 * worker's own requests: while "expired", every same-origin API request is
 * redirected to a sign-in host on another origin (fetches then fail on
 * CORS, as in production), requests marked as XHR get IAP's 401, and a
 * top-level navigation through the sign-in host comes back to the URL it
 * started from.
 */

const EVENT_NAME = "My example tävling";

interface FakeIap {
  expired: boolean;
  /** Renew the session when a navigation passes through sign-in. */
  renewOnSignIn: boolean;
  signInNavigations: number;
  /** Navigations to app pages that reached the network (not the worker's precache). */
  networkNavigations: string[];
}

const closers: Array<() => Promise<void>> = [];

/**
 * The sign-in host is a real server on another origin (a routed host would
 * not see the browser follow a redirect to it): a top-level navigation
 * comes back to the URL in `state`, a fetch gets a page without
 * Access-Control-Allow-Origin and so fails on CORS.
 */
async function signInServer(iap: FakeIap): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (req.headers["sec-fetch-mode"] === "navigate") {
      iap.signInNavigations++;
      if (iap.renewOnSignIn) iap.expired = false;
      res.writeHead(302, { location: url.searchParams.get("state") ?? "/" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>Google sign-in</html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function fakeIap(context: BrowserContext): Promise<FakeIap & { close: () => Promise<void> }> {
  const iap: FakeIap = { expired: false, renewOnSignIn: true, signInNavigations: 0, networkNavigations: [] };
  const signIn = await signInServer(iap);
  const toSignIn = (url: string) => `${signIn.origin}/o/oauth2/v2/auth?state=${encodeURIComponent(url)}`;

  await context.route(
    (url) => url.pathname.startsWith("/trpc/") || url.pathname.startsWith("/api/") || url.searchParams.has("oxygen-signin"),
    async (route) => {
      const req = route.request();
      if (req.isNavigationRequest()) iap.networkNavigations.push(req.url());
      if (!iap.expired) return route.fallback();
      if (!req.isNavigationRequest() && req.headers()["x-requested-with"] === "XMLHttpRequest") {
        // IAP answers XHR-marked requests with 401 instead of a redirect.
        return route.fulfill({ status: 401, contentType: "text/html", body: "<html>sign in</html>" });
      }
      return route.fulfill({ status: 302, headers: { location: toSignIn(req.url()) } });
    },
  );
  closers.push(signIn.close);
  return Object.assign(iap, { close: signIn.close });
}

async function controlledSelector(page: Page) {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null)).toMatch(/\/sw\.js$/);
  await expect(page.getByText(EVENT_NAME)).toBeVisible();
  // The list is saved for the next visit.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("oxygen.eventList"))).toContain("itest");
}

/** Weeks away: the persisted query cache is past its 24 h and is dropped on load. */
async function awayForWeeks(page: Page) {
  // Let the persister's throttled write land before aging what it wrote.
  await page.waitForTimeout(1_500);
  expect(await agePersistedQueryCache(page, 30 * 24 * 3600_000)).toBeGreaterThan(0);
}

test.describe("expired IAP session under the service worker", () => {
  test.afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  test("a plain reload never reaches the network; one sign-in navigation renews the session", async ({ page, context }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    const iap = await fakeIap(context);
    await controlledSelector(page);

    // Why reloading never helped: the worker answers it from the precache.
    iap.networkNavigations = [];
    await page.reload();
    await expect(page.getByText(EVENT_NAME)).toBeVisible();
    expect(iap.networkNavigations).toEqual([]);

    // Weeks later: the session has expired. The saved list shows at once,
    // and the app signs in again by itself, once, and comes back to "/".
    await awayForWeeks(page);
    iap.expired = true;
    await page.reload();
    await expect(page.getByText(EVENT_NAME)).toBeVisible();
    await expect.poll(() => iap.signInNavigations, { timeout: 30_000 }).toBe(1);
    await expect(page).toHaveURL((url) => url.pathname === "/" && !url.searchParams.has("oxygen-signin"));
    expect(iap.expired).toBe(false);
    await expect(page.getByText(EVENT_NAME)).toBeVisible();
    await expect(page.getByTestId("event-list-status")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("session-expired-banner")).toHaveCount(0);
  });

  test("IAP still refusing after the round trip: no loop, the saved list and a sign-in button", async ({ page, context }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    const iap = await fakeIap(context);
    await controlledSelector(page);

    await awayForWeeks(page);
    iap.expired = true;
    iap.renewOnSignIn = false;
    await page.reload();
    await expect.poll(() => iap.signInNavigations, { timeout: 30_000 }).toBe(1);
    await expect(page).toHaveURL((url) => !url.searchParams.has("oxygen-signin"));
    await expect(page.getByText(EVENT_NAME)).toBeVisible();
    await expect(page.getByTestId("event-list-status")).toHaveAttribute("data-state", "expired", { timeout: 30_000 });

    // users.me is retried every 15 s while failing; none of those starts
    // another sign-in navigation.
    await page.waitForTimeout(35_000);
    expect(iap.signInNavigations).toBe(1);

    // The button always works, and the renewed session clears the strip.
    iap.renewOnSignIn = true;
    await page.getByTestId("event-list-sign-in").click();
    await expect.poll(() => iap.signInNavigations).toBe(2);
    await expect(page.getByTestId("event-list-status")).toHaveCount(0, { timeout: 30_000 });
  });
});

/**
 * Which navigations the service worker leaves to the network
 * (`navigateFallbackDenylist` in vite.config.ts; Workbox tests these
 * against `pathname + search`). Everything else is answered with the
 * precached `index.html`, so a plain `location.reload()` never reaches
 * the server, nor Cloud IAP in front of it
 * (docs/bugfixes/pwa-iap-reload-loop.md).
 *
 * Kept free of imports: vite.config.ts loads this file.
 */

/** Query parameter that marks a sign-in navigation (lib/sign-in-navigation.ts). */
export const SIGNIN_PARAM = "oxygen-signin";

export const NAVIGATE_FALLBACK_DENYLIST: RegExp[] = [
  /^\/trpc/,
  /^\/api/,
  /^\/health/,
  /^\/ready/,
  // A sign-in navigation must reach IAP, which sends it through Google and
  // back to this same URL; the server then answers index.html itself.
  new RegExp(`[?&]${SIGNIN_PARAM}=`),
];

/** Would the service worker hand this navigation to the network? */
export function bypassesServiceWorker(pathAndSearch: string): boolean {
  return NAVIGATE_FALLBACK_DENYLIST.some((re) => re.test(pathAndSearch));
}

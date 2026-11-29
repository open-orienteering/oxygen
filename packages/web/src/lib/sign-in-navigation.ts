/**
 * Renew an expired Cloud IAP session (docs/bugfixes/pwa-iap-reload-loop.md).
 *
 * Only a top-level navigation that reaches IAP renews its cookie: IAP sends
 * it through accounts.google.com and back to the URL it asked for. A plain
 * `location.reload()` does not do that while the service worker controls
 * the page, because the worker answers every navigation with the precached
 * shell. So the sign-in navigation goes to the page's own URL with
 * `?oxygen-signin=<ts>`, a parameter the worker leaves to the network
 * (lib/sw-navigation.ts). The way back is the page's own URL, so there is
 * no return parameter to validate. On load, `consumeSignInReturn` strips the
 * parameter again.
 *
 * Automatic attempts are one-shot: at most one per tab per
 * `AUTO_WINDOW_MS`, and never right after coming back from one (IAP still
 * refusing must not turn into a loop). A button press always navigates.
 */
import { SIGNIN_PARAM } from "./sw-navigation";

const AUTO_KEY = "oxygen.signIn.lastAutoAt";
const RETURNED_KEY = "oxygen.signIn.returnedAt";
export const AUTO_WINDOW_MS = 30 * 60_000;

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function sessionStore(): KV | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

interface LocationLike {
  pathname: string;
  search: string;
  hash: string;
}

/** The current URL plus the sign-in marker (path, other params and hash kept). */
export function signInUrl(loc: LocationLike, now = Date.now()): string {
  const params = new URLSearchParams(loc.search);
  params.set(SIGNIN_PARAM, String(now));
  return `${loc.pathname}?${params.toString()}${loc.hash}`;
}

/** The URL with the sign-in marker removed, or null when it has none. */
export function stripSignInParam(loc: LocationLike): string | null {
  const params = new URLSearchParams(loc.search);
  if (!params.has(SIGNIN_PARAM)) return null;
  params.delete(SIGNIN_PARAM);
  const search = params.toString();
  return `${loc.pathname}${search ? `?${search}` : ""}${loc.hash}`;
}

/**
 * Run first thing on load: if this page is the way back from a sign-in
 * navigation, drop the marker from the address bar and remember the return,
 * so the session check does not start another automatic attempt at once.
 */
export function consumeSignInReturn(
  win: Pick<Window, "location" | "history"> = window,
  storage: KV | null = sessionStore(),
  now = Date.now(),
): boolean {
  const clean = stripSignInParam(win.location);
  if (clean === null) return false;
  try {
    storage?.setItem(RETURNED_KEY, String(now));
  } catch {
    // Private mode: the window guard below still holds.
  }
  win.history.replaceState(win.history.state, "", clean);
  return true;
}

const PUBLIC_SURFACE = /^\/[^/]+\/(kiosk|start-screen)(\/|$)/;

/**
 * May the app start a sign-in navigation by itself now? Counts the attempt
 * it allows. Never with a venue node active (no IAP there), never on the
 * kiosk / start screen, never within the window of the previous automatic
 * attempt or of a return from sign-in.
 */
export function canAutoSignIn({
  pathname,
  activeBaseUrl,
  storage = sessionStore(),
  now = Date.now(),
}: {
  pathname: string;
  activeBaseUrl: string;
  storage?: KV | null;
  now?: number;
}): boolean {
  if (activeBaseUrl !== "") return false;
  if (PUBLIC_SURFACE.test(pathname)) return false;
  if (!storage) return false;
  try {
    for (const key of [AUTO_KEY, RETURNED_KEY]) {
      const last = Number(storage.getItem(key));
      if (Number.isFinite(last) && last > 0 && now - last < AUTO_WINDOW_MS) return false;
    }
    storage.setItem(AUTO_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

/** Navigate to the sign-in URL (a full navigation the service worker lets through). */
export function startSignIn(
  win: Pick<Window, "location"> = window,
  now = Date.now(),
): void {
  win.location.assign(signInUrl(win.location, now));
}

/**
 * For a button on a page that does not yet know why the server is silent:
 * sign in again when the probe sees an expired session, otherwise reload
 * (answered from the precache, so it works during an outage too, where a
 * sign-in navigation would land on the browser's offline page).
 */
export async function signInOrReload(
  probe: () => Promise<"ok" | "expired" | "unreachable">,
  win: Pick<Window, "location"> = window,
): Promise<void> {
  if ((await probe()) === "expired") startSignIn(win);
  else win.location.reload();
}

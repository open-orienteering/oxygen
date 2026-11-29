# Bugfix: reload loop after the IAP session expired, and no event list after a long absence

## Symptoms

Opening the cloud instance after not visiting for a while (days, weeks), the
competition list never loaded and the page reloaded again and again. A hard
reload (Ctrl+Shift+R) fixed it at once. Several users saw it. The console
showed `/trpc/competition.list`, `/trpc/users.me` and `/api/version` failing
with `net::ERR_FAILED` and CORS errors on a redirect to
`accounts.google.com/o/oauth2/v2/auth`, from the Workbox service worker.

Separately: the list waited for the server every time, although the app is
meant to work offline.

## Root cause

1. **The recovery reload never reached IAP.** With the Cloud IAP cookie
   expired, every API request is redirected to the Google sign-in and fails
   on CORS. The app recognised that (`session-probe.ts`) and called
   `location.reload()` to sign in again. But the service worker answers
   every navigation outside `navigateFallbackDenylist` with the precached
   `index.html` (`navigateFallback`), so the reload never went to the
   network, IAP never saw a top-level navigation it could send through
   Google, and the session stayed expired. A hard reload bypasses the service
   worker, which is why it helped.
2. **v0.9.0 repeated it every 15 s.** Its `CurrentUserProvider` re-armed the
   reload each time `users.me` was refetched (the query's error resets while
   it fetches), and the only guard was one reload per 15 s per tab. Review
   package 9 later limited automatic reloads to two per five minutes, but each
   was still useless. (v0.9.0 also still had NetworkFirst routes for `/trpc`
   and `/api/version` in the worker, hence the `workbox … no-response` lines;
   those were removed in package 9, SYNC-16.)
3. **Nothing to show after 24 h.** The persisted query cache is dropped once
   it is older than 24 h, and `competition.list` lived only in whichever
   event's blob was written last (and was cleared on every event switch). After
   a long absence the selector had no list and showed a spinner, then
   "Connection error".

## Fix

1. **Sign-in navigation** (`packages/web/src/lib/sign-in-navigation.ts`,
   `lib/sw-navigation.ts`). Recovery navigates to the page's own URL with
   `?oxygen-signin=<ts>`. That parameter is in the worker's
   `navigateFallbackDenylist`, so the navigation reaches the network: IAP
   sends it through Google and back to the same URL, and the server answers
   `index.html`. On load, `consumeSignInReturn` (in `main.tsx`) strips the
   parameter with `history.replaceState`. The way back is the page's own URL,
   so there is no return parameter and no open redirect.
2. **One shot, no loop.** An automatic attempt is allowed once per tab per
   30 minutes and never right after a return from sign-in
   (`canAutoSignIn`, sessionStorage), so IAP still refusing ends on a
   "Sign in again" button instead of a loop. It runs only where nothing can
   be lost: nothing mounted yet, or the event list before the server has
   answered in this page load (later a create form or the Eventor import may
   be open). A page in use keeps the
   banner (WEB-04), the kiosk and start screen never navigate, and with a
   venue node active nothing happens (no IAP there; the probe already says
   "unreachable"). Every "Reload" for an expired session (gate, banner, shell)
   is now **Sign in again**; the shell's button, which does not know the
   cause, probes first and only reloads when the server is merely silent.
3. **The saved event list** (`lib/offline/event-list-cache.ts`). The last
   `competition.list` answer is kept in localStorage with no age limit,
   tagged with the identity the server confirmed when it was saved (it is
   not offered to another confirmed account).
   The selector shows it at once and checks with the server in the
   background: a quiet "Checking for changes…" line while a saved list older
   than a minute is checked, an amber "Saved list from … The server cannot be
   reached." with Retry, or "Saved list from … Your sign-in has expired." with
   Sign in again. The spinner and the error panel appear only with no list at
   all (`eventListStatus` in `lib/event-list.ts`).
4. `useBuildInfo` and `useVersionCheck` fetch `/api/version` with
   `redirect: "manual"`, so an expired session no longer logs CORS errors and
   "Could not load build provenance".

## Tests

- Unit: `lib/__tests__/sign-in-navigation.test.ts` (the URL, the denylist,
  the return, twenty expired probes give one attempt, venue/kiosk refusals),
  `event-list-cache.test.ts`, `event-list.test.ts` (`eventListStatus`).
- E2E, preview stack (service worker registered):
  `e2e/iap-session.preview.spec.ts` fakes IAP (API requests redirected to a
  sign-in server on another origin). It shows that a plain reload is answered
  by the service worker (`response.fromServiceWorker()`), that a 30-day-old cache still shows the list and one
  sign-in navigation renews the session, and that IAP still refusing gives
  exactly one attempt plus the button.
- E2E, dev stack: `e2e/session-recovery.spec.ts` "event list offline".

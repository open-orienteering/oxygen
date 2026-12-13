# The Oxygen app for Android

A small Android app, called **Oxygen**, that opens any Oxygen instance in a
WebView and adds what a phone browser cannot do: GPS with the screen off. Its
first use is Field mode's GPS marks while placing and collecting controls
([course-editor.md](../course-editor.md) §9 "Field tasks", "In the Oxygen
app"). Planned 2026-12-12 (plan:
<https://claude.ai/artifact/3hNULHzF8yqxSKNv7Nsh3w>).

**State:** a test version, side-loaded, not on Google Play. The app's code
lives outside this repository for now (the user's `androlox` folder, app id
`org.open_orienteering.oxygen`); this page is the contract between the two
sides. The web side ships in this repository and does nothing in a browser.

## Choices (the user's picks, 2026-12-12)

| Question | Pick |
|---|---|
| Wrapper | A plain Android WebView with a message bridge. A Trusted Web Activity runs the page in Chrome, where nothing native can reach the page; Capacitor is built around bundled web assets, not a server the user picks. |
| Which server | Any: the first screen takes the instance's address and remembers earlier ones. |
| When the app's GPS runs | Only while Place or Collect is picked in Field mode. Check keeps the page's own GPS. |
| Where the marking rule runs | In the page (`lib/editor/auto-mark.ts`), fed every fix; the app keeps a buffer of recent fixes so the page can fill gaps. No Kotlin copy of the rule unless the forest test shows the page stalling. |
| Sign-in behind Google IAP | Google refuses its sign-in in an embedded WebView. The test version sends a browser user agent, which works today but is against Google's policy; this needs a real answer before Play. |
| Where the APK is built | On the user's laptop (the cloud environment cannot download the Android SDK). |

## The bridge

The app registers `WebViewCompat.addWebMessageListener` under the name
`oxygenNative`, allowed only for the origin of the instance the user picked,
so `window.oxygenNative` exists on that instance's pages and nowhere else.
Messages are JSON strings with the protocol version `v` (now `1`); a message
of another version is dropped (`lib/native-bridge.ts`).

| Direction | Message | Meaning |
|---|---|---|
| page → app | `gps.start` | Start the GPS service (a foreground service with a notification). |
| page → app | `gps.stop` | Stop it. |
| page → app | `gps.drain {after}` | Send again every buffered fix with `seq` greater than `after`. |
| page → app | `signal.mark` | A GPS mark was made: buzz and beep. |
| page → app | `gps.note {text}` | One line for the GPS notification (app 0.1.3; older apps ignore it). |
| page → app | `gps.alive` | The page still takes the fixes: sent from the fixes it handles, at most every 30 s of fix time (app 0.1.4). |
| app → page | `gps.fix {fix}` | A fix: `seq` (one up per fix since the service started), `lat`, `lng`, `accuracy` (m), `timestamp` (ms), `speed` (m/s or null). |
| app → page | `gps.fixes {after, fixes}` | The answer to `gps.drain`, oldest first, possibly empty. |
| app → page | `gps.error {error}` | `denied` (no permission; the page's watch ends) or `unavailable` (no fix for now). |
| app → page | `gps.state {running}` | `running: false`: the service stopped on its own (the notification's Stop, the system). |

### The page's side

- `lib/native-geo-watch.ts`: the watch over the bridge. It never pauses
  while the page is hidden, needs no secure origin (a venue box on plain
  http works), and passes on every fix in order: a fix that skips a `seq`
  is held while the missing ones are drained (3 s without an answer: the
  held fixes go on without them; a gap still open after the answer is
  asked for once more); when the page is shown again it drains anything
  newer than its last fix (live fixes wait for that answer, at most 3 s).
  A lower `seq` with a newer `timestamp` means the service started over,
  and the count starts over with it. An answer whose `after` is not the
  pending drain's is treated as plain fixes.
- When the app stops its GPS by itself (`gps.state`), the watch ends and
  the fix line shows no fix; picking Place or Collect again starts it.
- `useGeolocationWatch({ resilient, native })` picks it inside the app and
  hands every fix to `takeFixes`; `useFieldFix` asks for it while placing
  or collecting.
- `useAutoMark` steps through every fix since its last step
  (`lib/editor/auto-batch.ts`), judges the app's fixes at their own time,
  counts a control marked earlier in the batch as done, and dates a mark
  with its fix's time.
- `signalFieldMark` posts `signal.mark` instead of vibrating and beeping.
- While the app's GPS runs, the editor posts `gps.note` with the card's
  line: "At 54 · 4 m · Placed ✓" at a control, else "Next 54 · 38 m ·
  120°" or "All placed". A change of control or state goes at once; the
  metres counting, at most every 3 s; the same line again every 5 s.
- No screen wake lock in the app; the fix line reads "GPS on with the
  screen off" (`data-screen="app"`).

### The app's side

- **GPS service:** a `location` foreground service on the fused location
  provider at high accuracy, a fix every 1–2 s, started only from
  `gps.start` while the app is in front (the tap on Place or Collect), so
  while-in-use location access holds with the screen off and the app does
  not ask for background location. It holds a partial wake lock, keeps the
  recent fixes in a ring buffer for `gps.drain`, and has Stop on its
  notification.
- **Notification:** on the channel `gps_on` at default importance with no
  sound or vibration, public on the lock screen, with the Oxygen compass as
  its status-bar icon, so it shows that the GPS runs with the screen off
  (the first test's `gps` channel was low importance, which Samsung keeps
  out of the status bar and the lock screen; it is deleted). Its text is the
  page's `gps.note` followed by the time the app got it ("Next 54 · 38 m ·
  120° · 13:02:05"), and below it the GPS's own line, the time of its last
  fix and its accuracy ("GPS 13:02:07 · ±4 m", refreshed at most every
  5 s): the GPS time moving while the page's time stands still says the page
  has stopped. With
  notifications turned off, starting the GPS says so in a toast.
- **WebView:** never paused (`onPause` / `pauseTimers` not called while the
  service runs) and its renderer kept at important priority, so posted
  fixes are handled with the screen off. DOM storage on, so the service
  worker, the offline cache and the outbox work as in a browser (each
  instance keeps its own storage).
- **Buzz and beep:** vibration with alarm usage and a double beep at full
  volume on the alarm stream, which Android plays with the screen off and
  with the phone on vibrate or silent (the notification stream, used in the
  first test, is muted then).
- **Icon:** the Oxygen mark (`packages/web/public/favicon.svg`) as an
  adaptive icon: the flag's white and orange as the background layer, the
  compass rose as the foreground, both vector drawables.
- **Navigation:** pages of other sites open outside the app, except the
  sign-in pages. Plain http is allowed for venue boxes.

## Stopping

The first field test's GPS ran 12 h in the background (2026-12-12): the page
kept Place picked, the app was left with Home, and nothing stopped it. The
GPS service now stops:

- when the page asks (`gps.stop`: Check picked, Field mode left, the editor
  closed) or the notification's Stop is pressed;
- when the app is swiped away from the recent apps (`onTaskRemoved`) or
  closed with Back;
- 30 minutes after the app went out of sight **with the screen on and
  unlocked** (another app, Home): the notification says "Stops at 14:20
  unless you come back"; coming back cancels it, and each GPS mark starts
  the count over (app 0.1.5; 10 minutes in 0.1.4). A screen going off, or
  the lock screen, is not leaving (checked 2 s after `onStop`,
  `PowerManager.isInteractive`, `KeyguardManager.isKeyguardLocked`);
- 30 minutes after the last `gps.alive` / `gps.note` from a page that has
  sent one (a page that stopped taking fixes). A page without heartbeats
  (before PR 348) is never stopped this way.

The page then gets `gps.state {running: false}`; picking Place or Collect
again starts it.

## Track

Each run of the GPS service (app 0.1.5) writes a GPX track of its fixes,
with their accuracy, to the app's own files:
`Android/data/org.open_orienteering.oxygen/files/tracks/oxygen-<UTC
start>.gpx` (`TrackWriter.kt`), appended and flushed per fix, closed when
the service stops. It stays on the phone for now (`adb pull`); where tracks
are stored in Oxygen is still open (the user, 2026-12-13).

## Back

The phone's Back button asks the page first. The app leaves the page's
fullscreen if one is open; otherwise it calls `window.oxygenBack()`
(`evaluateJavascript`), which runs the page's handlers newest first
(`onAppBack` in `lib/native-bridge.ts`). When one uses the press (the
course editor clears a selection, a phantom or a tool, like Escape) the
app does nothing more; otherwise it goes back in the WebView's history,
and from the first page back to the instance picker.

## Open points

- Whether the WebView keeps running JavaScript with the screen off on real
  phones (vendor battery savers) is unproven until the forest test; the
  drain fills gaps but marks then come late.
- After the page reloads, fixes taken before the reload are not replayed,
  nor fixes lost before the first one the page received.
- Sign-in behind Google IAP needs a policy-compliant way before Play.
- Play Store: signing, the foreground-service declaration, a disclosure
  before the location prompt, the then-current target SDK.

## Tests

The web side's tests are listed in [course-editor.md](../course-editor.md)
"Tests" (§9 "In the Oxygen app"): unit tests of the protocol and the watch
with a fake channel, and an E2E test with a fake `window.oxygenNative` that
marks a control while the page is hidden.

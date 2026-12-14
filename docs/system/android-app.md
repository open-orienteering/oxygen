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
| Where the marking rule runs | In the app's GPS service from app 0.2 (a Kotlin port of `lib/editor/auto-mark.ts`, held to it by shared test vectors), fed the task's controls by the page; the app beeps and sends its marks itself. The page's own rule stays for browsers and older apps. Changed after the race-day test (2026-12-13, see "Marking in the app"). |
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
| page → app | `gps.start {resume?}` | Start the GPS service (a foreground service with a notification); a running one is taken up, never started twice. `resume: true` only takes up a running one and never starts it (app 0.1.6; older apps start it). |
| page → app | `gps.stop` | Stop it. |
| page → app | `gps.drain {after}` | Send again every buffered fix with `seq` greater than `after`. |
| page → app | `signal.mark {label?}` | A GPS mark was made: buzz and beep; `label` (the control's code) goes into the track (app 0.1.6). |
| page → app | `gps.note {text}` | One line for the GPS notification (app 0.1.3; older apps ignore it). |
| page → app | `gps.alive` | The page still takes the fixes: sent from the fixes it handles, at most every 30 s of fix time (app 0.1.4), and every 60 s by the clock while the watch is wanted, fixes or not. |
| page → app | `file.save {name, mime, base64}` | A file the page made (an export): `saveBlob` sends its bytes instead of a `blob:` link the WebView cannot fetch; the app saves it in Downloads (app 0.1.6; older apps save nothing). |
| app → page | `gps.fix {fix}` | A fix: `seq` (one up per fix since the service started), `lat`, `lng`, `accuracy` (m), `timestamp` (ms), `speed` (m/s or null). |
| app → page | `gps.fixes {after, fixes}` | The answer to `gps.drain`, oldest first, possibly empty. |
| app → page | `gps.error {error}` | `denied` (no permission; the page's watch ends) or `unavailable` (no fix for now: location switched off, the start refused). |
| app → page | `gps.state {running}` | `running: false`: the service stopped on its own (the notification's Stop, a timeout, the system), or a start found it stopped (`resume`) or could not start it (location off). `running: true`: the answer to a start (app 0.1.6). |
| page → app | `mark.targets {rev, event, task, scope, seen, controls}` | The controls the app marks by itself (app 0.2): `task` `out` / `collected` (null takes them away), `controls` `[{id, code, lat, lng, done}]` (controls only, with a position), `seen` the highest app mark `n` the page has taken in. Sent when they change, when the watch starts or the GPS (re)starts, and when the page is shown again. Older apps ignore it. |
| app → page | `mark.state {rev, deciding, auth, marks}` | The answer to `mark.targets`, and sent on every change (app 0.2). `deciding`: the app marks, the page does not. `auth`: `ok`, `expired` (its own send hit the sign-in) or null. `marks`: `[{n, opId, event, controlId, mark, at, fix, status, error}]`, `status` `pending` / `sent` / `failed`. |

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
- **On start** the watch asks for every fix the app holds (`gps.drain`
  after 0) and holds live fixes until the answer, so a page that reloaded
  while the GPS ran judges the fixes taken before it came back (a fresh
  service holds none). Only fixes newer than the newest an earlier page of
  the same tab passed on are judged (`sessionStorage`
  `oxygen.gps.passedOn`), so an undone mark is not marked again and a
  placing fix is not judged under Collect. `useAutoMark` keeps fixes
  waiting until the map's georeference, the marks, the controls and the
  picked setter map have loaded, and `takeFixes` holds up to 7 200 of them
  (two hours, as the app's buffer).
- **A stop waits 1.5 s** (`STOP_GRACE_MS`) and is dropped when a watch
  starts meanwhile: a page that remounts while it loads must not stop the
  app's GPS between its two watches (found by the reload E2E test).
- **Only a tap starts the app's GPS.** A page that opens or reloads with
  Place or Collect kept sends `gps.start {resume: true}`: a running GPS is
  taken up, a stopped one is not started; the card then shows "GPS off"
  with **Start GPS** (`editor-field-gps-off`, `editor-field-gps-start`).
  A tap on Place or Collect, also on the task already picked, starts it
  again after the app stopped it (`useFieldFix`'s `tap` / `restart`).
- When the app stops its GPS by itself (`gps.state`), the watch ends and
  the fix line shows no fix; Start GPS or a tap on Place or Collect starts
  it again.
- **The page stops the app's GPS itself** (`useFieldGpsStop`): one minute
  after every control in scope is done for the task ("All placed: GPS
  stopped"), and after 30 minutes with no GPS mark, no touch on the page,
  no control at hand and no move of more than 50 m ("No mark or touch for
  30 min: GPS stopped"). Leaving Field mode and coming back counts as
  opening the page: a running GPS is taken up, a stopped one needs a tap.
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
  120°" or "All placed", followed by "GPS too weak to mark" and "2 marks
  not sent" when so. A change of control or state goes at once; the
  metres counting, at most every 3 s; the same line again every 5 s.
- **Back:** with nothing to dismiss and the app's GPS running, the first
  Back only says "Back again to leave: the GPS stops"
  (`editor-field-back-hint`); a second within 3 s leaves the editor.
- **Marks that may get through later are kept.** A GPS mark answered with a
  server error that is not a refusal (a 500, an expired sign-in, a venue
  box without its cloud) is queued like an offline one and stays shown
  (`worthRetrying`); before, it was rolled back and then read as an undo.
  The outbox retries every 10 s while marks wait, whatever
  `navigator.onLine` says (the flag may lag in the app with the screen
  off).
- No screen wake lock in the app; the fix line reads "GPS on with the
  screen off" (`data-screen="app"`).

### The app's side

- **GPS service:** a `location` foreground service on the fused location
  provider at high accuracy, a fix every 1–2 s, started only from
  `gps.start` while the app is in front (the tap on Place or Collect; a
  start that comes while the app is not in front waits for it), so
  while-in-use location access holds with the screen off and the app does
  not ask for background location. It holds a partial wake lock, keeps the
  recent fixes in a ring buffer for `gps.drain` (cleared when the service
  ends, so no run's fixes reach a later page), and has Stop on its
  notification. A running service is never started a second time (Android
  14 may refuse a location service started from the background, which
  crashed the app): a second `gps.start` takes it up. A refused start ends
  the service and the page hears `gps.state {running: false}`. Stops use
  `stopSelf(startId)`, so a stop followed at once by a start leaves it
  running. Only the screen that started the GPS stops it when it closes
  (a late close of an older screen does not), and a second tap on Open
  within a second opens nothing more.
- **Location switched off** (quick settings): checked at the start (a toast,
  nothing started) and watched while the GPS runs: the page gets
  `gps.error unavailable` and the notification says "Location is off"; the
  fixes come back when it is turned on.
- **Beeps:** a short beep and buzz when the GPS starts (the beep works and
  how loud it is); a long buzz and a low tone when it stops by itself. A
  beep player that died is made again. Starting the GPS with the alarm
  volume at 0 says so in a toast. The beep's loudness is the alarm volume
  at the moment it plays, so a change applies to the next beep.
- **Permissions:** the location permission and (Android 13+) the
  notification one are asked together at the first GPS start, one request
  at a time (two prompts at once drop one), after a short note on why
  (once). The page's own geolocation is allowed only for the instance's
  exact origin.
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
  first test on app 0.1.2, is muted then).
- **Icon:** the Oxygen mark (`packages/web/public/favicon.svg`) as an
  adaptive icon: the flag's white and orange as the background layer, the
  compass rose as the foreground, both vector drawables.
- **Navigation:** pages of other sites open outside the app, except the
  sign-in pages; `mailto:`, `tel:` and `intent:` links go to the phone's
  apps; a frame's own navigation stays in its frame.
- **Downloads:** a link download goes through Android's download manager
  (with the sign-in cookie); a page-made file (the exports) comes over the
  bridge (`file.save`) and is saved in Downloads.
- **A page that keeps crashing** (its process died three times within a
  minute) goes back to the instance picker instead of reloading forever.
- **Edge to edge:** targets Android 15 (API 35); the page sits inside the
  system bars, the cut-out and the keyboard.
- **Security:** plain http is allowed for venue boxes on a LAN. Anyone on
  that Wi-Fi could change the page there and with it use the bridge (read
  fixes, start the GPS, beep); acceptable for a venue LAN. Cookies are
  flushed when the app goes out of sight, so a sign-in survives the app
  being killed. Page audio needs a tap.

## Marking in the app

**Why.** On race day (2026-12-13, Samsung Galaxy S25 Ultra, Android 17, app
0.1.6) the app's GPS ran for 97 minutes without a gap, but the phone's own
freezer (Samsung's, on top of Android's) froze the WebView about 30 s after
the screen went off. The page's rule, beep and send only ran in the eight
short spells the screen was on: beeps came on unlock for controls already
left, and controls placed while the screen was off went unmarked. Stock
Android keeps the WebView's renderer at the app's priority, so this is the
vendor's freezer; its settings ("Never sleeping apps") are not relied on.

**How (app 0.2).**

- The page hands the app the task's controls (`mark.targets`, from
  `useNativeMarks`, `lib/native-marks.ts`): WGS 84 positions, codes, which
  are done. The app projects them to local metres around their centre and
  runs the same rule (`AutoMark.kt`, a line-for-line port of `autoStep`
  with `mapScale` 1000) on each fix in its GPS service, which the freezer
  does not stop.
- On a mark the app plays the punch sound and buzzes at once, lights the
  screen for 10 s (the user's pick, 2026-12-14; a switch on the first screen
  turns it off) with the page shown over the lock screen for as long, so the
  control's card is there without unlocking (`TURN_SCREEN_ON`; the page
  leaves the lock screen when the screen goes off or after the 10 s), writes the mark to its journal
  (`marks.json`, kept until the server has it and the page has seen it) and
  sends it itself: a plain tRPC POST `{origin}/trpc/fieldMark.set` with
  `x-competition-id`, the WebView's cookies (`CookieManager`) and user
  agent, and the mark's own id minted at the decision (a replay inserts
  nothing). Answers are read as the page's outbox reads them
  (`worthRetrying`): refused → `failed`; the API's own error for one mark
  (JSON 5xx) → kept, the next marks go on; no network or a gateway's error
  page → kept, that server's later marks wait, tried again every 15 s; a
  redirect or an HTML answer (the sign-in ran out) → `auth: expired`, kept
  and tried after 1, 2, 4, then every 5 minutes, and at once when the page
  runs (signed in again; the user's pick, 2026-12-14). A redirect's cookies
  are not kept.
- While the app decides, the page still runs its own rule for the card's
  "too weak" and "two controls this close", but marks and signals nothing
  (`useAutoMark` `decide: false`). The app's pending and sent marks show
  through the outbox's overlay (`appMarkEntries`), under the page's own
  entries; one older than the page's own latest write of that control's mark
  (an undo by hand) is left out, so the undo holds. A mark turned `sent`
  makes the page read the marks again. The notification line counts the
  pending ones ("1 mark not sent", and "Sign in again to send 1 mark" while
  the sign-in has run out); refused ones are not counted.
- `seen`: a frozen page's stale `done: false` is not an undo of an app mark
  it never saw (the app counts its own marks above `seen` as done, and below
  it believes the page). So `seen` moves past a mark only once the page's
  rows have shown it (or it was refused, or its control is not in the list),
  in order (`seenOf`); the journal drops a sent mark at or below `seen`.
  Undo of an app mark is the row's toggle, with no Undo-stack entry (the
  user's pick, 2026-12-14).
- Who decides: the page hands the app the targets only once the list and its
  marks are loaded, and lets the app decide only after an answer to targets
  of this run (`mark.state` with the targets' `rev`); a state left over from
  another event or an earlier GPS run does not count.
- Mixed versions: a page that gets no such answer within 2 s
  (`NATIVE_ACK_MS`; an app before 0.2) marks as before, and its GPS fixes
  wait for that answer; an older page never sends targets, so a new app
  never marks by itself.
- **Shared vectors.** [`android-app/auto-mark-vectors.json`](android-app/auto-mark-vectors.json)
  is written from `autoStep` by
  `lib/editor/__tests__/auto-mark.vectors.test.ts` (`UPDATE_VECTORS=1`
  after a change of the rule) and replayed by the app's
  `AutoMarkVectorsTest`: a change of the rule needs the port changed too.

## Stopping

The first field test's GPS ran 12 h in the background (2026-12-12): the page
kept Place picked, the app was left with Home, and nothing stopped it. The
GPS service now stops:

- when the page asks (`gps.stop`: Check picked, Field mode left, the editor
  closed) or the notification's Stop is pressed;
- when the app is swiped away from the recent apps (`onTaskRemoved`);
- six hours after it started (the wake lock's limit);
- 30 minutes after the app went out of sight **with the screen on and
  unlocked** (another app, Home): the notification says "Stops at 14:20
  unless you come back"; coming back cancels it, and each GPS mark starts
  the count over (app 0.1.5; 10 minutes in 0.1.4). From app 0.2 the count
  runs only while the screen is on and unlocked: on race day Home →
  WhatsApp → screen off stopped the GPS 30 minutes later, which a screen
  going off no longer does (the count pauses and goes on after unlocking);
- 30 minutes without activity: a page heartbeat (`gps.alive`, `gps.note`),
  an app mark, a fix counting toward one, or a move of more than 50 m
  measured with fixes of 25 m accuracy or better (app 0.2; before, only the page's heartbeat counted, which a frozen page
  cannot send);
- 10 minutes after the app has marked every control of its targets (app
  0.2; the user's pick, 2026-12-14: they may still be out); only after a
  mark of its own in this run, so a list that was done already when the GPS
  started does not stop it.

Back on the first page with the GPS running only sends the app to the
background (app 0.1.6). The page also stops it (see "The page's side").
The page then gets `gps.state {running: false}`, the phone gives a long buzz
and a low tone; Start GPS, or a tap on Place or Collect, starts it again.

## Track

Each run of the GPS service (app 0.1.5) writes a GPX track of its fixes,
with their accuracy, to the app's own files:
`Android/data/org.open_orienteering.oxygen/files/tracks/oxygen-<UTC
start>.gpx` (`TrackWriter.kt`), appended and flushed per fix (synced to
storage every 30 s), closed when the service stops. Accuracy and GPS marks
are GPX extensions in the namespace
`https://open-orienteering.org/oxygen/gpx/1` (`oxy:accuracy`, and
`oxy:mark` with the control's code on the point after a mark; app 0.1.6).
The first screen lists the ten newest under "GPS tracks"; a tap shares one
(mail, Drive). The newest 50, at most 60 days old, are kept. Where tracks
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

- The WebView does not run with the screen off on the test phone (race day,
  2026-12-13): marking moved into the app (app 0.2, "Marking in the app").
- While the page is frozen, the app does not see another setter's marks and
  may mark a control a second time (a second row with the same state).
- If the sign-in runs out while the page sleeps, the app's marks beep and
  are kept but are sent only once the page has run again.
- Sign-in behind Google IAP needs a policy-compliant way before Play: the
  test version strips WebView's marks from the user agent, which Google can
  block at any time. A Custom Tab does not share its cookies with the
  WebView, so IAP needs another route (for example a token the page gets
  once signed in).
- Play Store: signing, the foreground-service and battery-optimisation
  declarations (the in-app note before the location prompt is there).
- Two controls within the marking radius are never marked by GPS; the fix
  line says "Two controls this close: mark by hand".
- Without a reported speed, a slow walk (under about 1.2 m/s) through a
  control's circle can still mark it (only the 6 m spread rule applies
  then). The forest test tunes the numbers.
- A stop sent by a page that is closing for good can be lost in its 1.5 s
  grace; the app's own away and idle stops end the GPS then.

## Tests

The web side's tests are listed in [course-editor.md](../course-editor.md)
"Tests" (§9 "In the Oxygen app"): unit tests of the protocol and the watch
with a fake channel, and an E2E test with a fake `window.oxygenNative` that
marks a control while the page is hidden, and one with a fake app 0.2
that marks by itself (the page sends the targets, shows the app's mark,
sends nothing; the app's own request is made the same way, a plain tRPC
POST). The arrival rule's vectors are shared with the app
(`android-app/auto-mark-vectors.json`).

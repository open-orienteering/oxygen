# Oxygen app: the GPS could stop, not restart, or miss visits (review 2026-12-13)

**What happened.** A full review of the Android app and the page side of its
GPS bridge (two independent reviews, 2026-12-13, before Lusseloppet) found
ways the app's GPS could stop without the setter noticing, fail to start
again, or skip visits. Two more turned up while writing the reload test.

**Page side (this PR):**

- After the app stopped its GPS by itself (30 min away or idle), tapping
  Place or Collect again did nothing: `useFieldFix`'s effect only reacted to
  a change of task. Now a tap restarts it, and the card offers **Start GPS**.
- A page opened with Place kept from before started the app's GPS with no
  tap, so it could run from the end of placing to collecting. Now such a
  page only takes up a running GPS (`gps.start {resume}`); the page also
  stops the GPS a minute after all is done, and after 30 minutes without a
  mark, a touch or a control at hand.
- One Back with nothing selected left the editor and stopped the GPS. Now
  the first Back only warns.
- A reload while placing lost the visits made before it: the fixes the app
  took were never asked for. Now every start drains from 0.
- Found by the new E2E test: a page that remounts while loading ended its
  first watch with `gps.stop`, which in the app would stop the GPS on every
  reload. A stop now waits 1.5 s and is dropped when a watch starts.
- Found by the new E2E test: fixes that arrived before the map's
  georeference loaded were taken and dropped. They now wait for it.
- At most 300 fixes waited for the marking step (the app keeps 7 200), so a
  stall over five minutes dropped the oldest.
- A GPS mark answered with a server error was rolled back, then read as an
  undo and suppressed. It is now queued.
- The outbox waited for `navigator.onLine`, which may lag with the screen
  off in the app; it now retries while marks wait.
- No heartbeat without fixes: indoors the app's idle stop fired. The page
  now sends `gps.alive` every minute.
- Walking through a control's circle at 1.5 m/s could mark it. Marking now
  needs standing (10 m spread, 1 m/s).

**App side (app 0.1.6-test, outside this repository):** a second
foreground start from the background could crash the app; stop-then-start
could leave the GPS off; a late close of an old screen stopped a newer
screen's GPS; Back on the first page ended the GPS; location switched off
was never reported; a malformed drain crashed the app; the wake lock ran out
at 6 h; a dead beep player stayed silent; overlapping permission prompts;
a prefix origin check; plus downloads, links, crash loops, track sharing
and pruning. See [system/android-app.md](../system/android-app.md).

**Tests.** Unit: `native-geo-watch.test.ts`, `auto-mark.test.ts`,
`control-outbox.test.ts` (`worthRetrying`). E2E: `e2e/field-mode.spec.ts`
"in the Oxygen app: a reload takes up the running GPS only…".

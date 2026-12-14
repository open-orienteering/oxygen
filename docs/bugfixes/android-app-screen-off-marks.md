# GPS marks only on unlock in the Oxygen app (race day, 2026-12-13)

## What happened

Placing controls before Lusseloppet with the Oxygen Android app (0.1.6,
Samsung Galaxy S25 Ultra, Android 17, prod v0.13.1): many controls were not
marked as placed, and the beep often came when the phone was unlocked,
after the setter had already left the control.

The phone's records (usagestats, batterystats, the app's GPX track) showed:

- the app's GPS service ran 12:47–14:24 at 1 Hz with no gap over 30 s;
- the page (WebView) was on screen only in eight short spells; Samsung's
  freezer froze the WebView's renderer about 30 s after it left the screen.
  The arrival rule, the beep and the send all lived in the page, so they ran
  only on unlock, on the backlog of fixes;
- at 13:54 the setter pressed Home and opened another app, then the screen
  went off; the app's 30-minute "away" rule counted that as leaving and
  stopped the GPS at 14:24, and the stop threw away the fixes the page had
  not read.

## Fix

The decision moved into the app (docs/system/android-app.md "Marking in the
app"): the page sends the app the task's controls (`mark.targets`); the app
runs a Kotlin port of `autoStep` in its GPS service, beeps and lights the
screen at once, keeps the mark on disk and sends it itself with the
WebView's sign-in; the page shows those marks and does not mark itself
while the app does (`useNativeMarks`, `useAutoMark` `decide: false`). A
shared vector file keeps the two rules equal. In the app (0.2) the away
count runs only with the screen on and the idle stop counts the app's own
activity. Fixes a stop throws away no longer matter for marks: the app has
judged each one as it came.

# Bugfix: map fullscreen blinks and drops out in a narrower window

**Date:** 2026-12-30 · **Issue:** [#375](https://github.com/open-orienteering/oxygen/issues/375)

## What happened

On a large screen, with the browser window narrower than the two-pane
breakpoint (2200 px), the map sits inline in the page. Pressing its
fullscreen button made the screen blink black and fall straight back to the
page. In a window wide enough for the map pane the same button worked.

## Why

Fullscreen makes the viewport as wide as the screen. On a screen at or above
the breakpoint, `useIsWideViewport()` then turned true, `MapSlot` handed the
map to the shell's pane and rendered nothing, and the inline `MapPanel` was
unmounted. That panel was the fullscreen element, and a browser leaves
fullscreen when its element is removed. The viewport shrank again, the inline
panel was mounted anew, and its canvas was black until the map had loaded: the
blink.

## Fix

`packages/web/src/components/wide-layout-hold.ts` holds the layout while a map
panel is fullscreen. `MapPanel` asks for fullscreen through
`requestMapFullscreen()`, and `useIsWideViewport()` (the slot, the panel and
the shell) keeps its answer from that moment. The hold starts at the request
and ends a second after fullscreen does, because the viewport change and
`fullscreenchange` arrive in no order the page can rely on. A refused request
releases it at once. The map is not reloaded on the way in or out.

## Tests

- `e2e/wide-screen-map-pane.spec.ts`: fullscreen from a narrow window, the
  viewport widened past the breakpoint: still fullscreen, same canvas, and
  after leaving a window that really is wide gets the pane. (Playwright pins
  the viewport, so the test sets the width over CDP.)
- `packages/web/src/components/__tests__/wide-layout-hold.test.ts`: the hold
  before `fullscreenchange`, its end, a refused request, a double click and a
  second request.

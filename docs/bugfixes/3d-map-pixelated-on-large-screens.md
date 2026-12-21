# The 3D map was pixelated on large screens

GitHub issue [#363](https://github.com/open-orienteering/oxygen/issues/363), fixed 2026-12-21.

## What happened

In 3D, an event's map looked sharp in a small window but blurry and blocky
full screen on a large monitor (3439 × 1439): "as if the small view's
resolution was enlarged". Maps from the club library were fine on the same
screen.

## Why

In 3D the map is first rendered into one or two textures (the *drape*,
`docs/map-rendering.md` §5.6), which are then laid over the terrain. The
drape's texel allowance was a third of the map's residency budget (§5.6
decision 5 as first written). That budget is chosen by where the map came
from (01 §9): 30 MB for an event's own upload, 150 MB for a club-library
map. It sizes the map's own geometry, not the screen.

For an event map the third came to 1.97 M texels. A 3439 × 1439 canvas
at pitch 0 needs about 6 M (the screen plus the drape's 5 % margin each
side), so the engine lowered the drape's density to 0.57 of what the
screen needed. Each map texel covered about 1.75 screen pixels. The
897 × 1146 window needed only 1.24 M and fitted. Tilted, it was worse:
the near and far layers together need 2.5–6 × the canvas's pixels.

The GPS track is not in the drape (it is drawn as lines at the screen's
resolution, §5.6 "Lines"); it looked rough only on the soft map under it.

## How it was fixed

- `MapGlEngine.drapeLimits(camera)` now sizes the allowance from the
  canvas: 3 texels per device pixel (`DRAPE_SCREEN_FACTOR`), at most
  16 M texels (`DRAPE_MAX_TEXELS`, ≈ 85 MB with mips), never less than
  the budget's third as before.
- `DRAPE_MAX_SIDE` went from 4096 to 8192 (lowered to the GPU's
  `MAX_TEXTURE_SIZE`): a 3439-px screen at 2× is 6878 device px across.
  The height field keeps its own 4096 cap (`FIELD_MAX_SIDE` in
  `lib/map-3d-field.ts`).
- The residency budget counts the drape only up to its third. The rest is
  the screen's memory, like the canvas's own buffers, so a big screen does
  not evict the map detail the drape is drawn from.
- A GPU that runs out of memory for the bigger drape (`OUT_OF_MEMORY`
  after `texStorage2D`) makes the engine halve the allowance, down to the
  old third at worst, instead of showing a black map. Old drape layers
  are freed before new ones of another size are made, so the peak stays
  at one allowance.
- Marcus chose the numbers (2026-12-21): sharp when tilted too, the same
  rule on phones, the 16 M ceiling, and a longer drape redraw on large
  screens accepted.

Tests: `footprint.test.ts` (a layer wider than 4096 at its need),
`engine.test.ts` (the allowance's floor, factor and ceiling; the
reporter's screen at ratio 1; the budget counts only the drape's third),
`e2e/map-terrain.spec.ts` (3439 × 1439 at an event budget: the 3D frame
equals the 2D frame).

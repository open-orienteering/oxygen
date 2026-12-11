/**
 * Golden-image tests of the WebGL2 map backend (docs/map-rendering.md §6.2).
 *
 * Each golden scene is drawn by `/dev/map-gl?fixture=<name>` into a canvas
 * sized exactly like the reference raster, read back as PNG, and compared
 * with `e2e/__golden__/map-gl/<name>.png` using the contract's metric:
 * pixels whose largest channel difference exceeds 16 must be at most
 * 0.5 % of the image. The goldens are written by the reference raster
 * (`pnpm --filter @oxygen/api golden:render`), never by this test.
 *
 * On failure the actual image and a diff (differing pixels in red) are
 * attached to the report.
 *
 * MSDF text tier (§6.2): the text scenes are also drawn through the arena
 * path (`&path=arena`: inline worker, text from the MSDF atlas, MSAA
 * only) against the same goldens, at the wider `TEXT_TIER_MAX_RATIO`.
 *
 * Filter regions (D3, §4.11): the `filter-*` scenes are also drawn through
 * the arena path — the static buckets with the stream's masks as the
 * visible set's per-(colour, mask) draws under the stencil region bit.
 * That path has MSAA only (no 2× supersample), so its hairline edges
 * (0.14 mm contours, 0.12 mm hatch lines) step in quarter coverage and the
 * whole-image budget is `ARENA_FILTER_MAX_RATIO`; pixel probes on either
 * side of each region then check what the masks decide.
 */

import { test, expect } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { PNG } from "pngjs";

/** Playwright runs with the repo root as cwd (see other specs' `e2e/test.ocd`). */
const GOLDEN_DIR = "e2e/__golden__/map-gl/";
const CHANNEL_TOLERANCE = 16;
const MAX_DIFF_RATIO = 0.005;
/**
 * MSDF text tier budget (map-rendering.md §6.2): pixels beyond the channel tolerance, arena path vs
 * golden. Measured at introduction (B3): text-with-halo 0.364 %, lib-text 0.688 %, lib-halos 0.236 %;
 * lib-text-layout (B8) 0.286 %.
 */
const TEXT_TIER_MAX_RATIO = 0.01;
const TEXT_TIER_SCENES = ["text-with-halo", "lib-text", "lib-halos", "lib-text-layout"] as const;
const FILTER_SCENES = ["filter-clip-brown", "filter-hide-505", "filter-moved", "filter-show-only"] as const;
/**
 * Arena path vs golden on the filter scenes (map-rendering.md §6.2), measured at introduction (D3,
 * headless Chromium): clip-brown 0.885 %, hide-505 0.891 %, moved 0.720 %, show-only 1.046 % —
 * MSAA coverage steps on hairlines, the same on hide-505, which has no mask.
 */
const ARENA_FILTER_MAX_RATIO = 0.015;

/**
 * Alpha arena tier (J3, map-rendering.md §6.2; planner answer 18): J1's alpha scenes through the
 * arena path (the per-pass path draws no alpha), MSAA only, held to the contract's 0.5 % (measured at
 * introduction, J3: alpha-passes 0.242 %, alpha-text 0.111 %, blend-multiply 0.224 %).
 */
const ALPHA_SCENES = ["alpha-passes", "alpha-text", "blend-multiply"] as const;
const ALPHA_TIER_MAX_RATIO = 0.005;

type Probe = { at: [number, number] | [number, number, number, number]; colour: string; drawn: boolean };
const BROWN = "#bf4000", GREEN = "#33ff00", BLACK = "#000000";
/** The straight 101 contour (2, 6) → (58, 30) mm at x mm. */
const contour = (x: number): [number, number] => [x, 6 + ((x - 2) * 24) / 56];
/**
 * What each filter scene's masks decide (scene module `__fixtures__/filter/index.ts`), paper mm: a
 * point, or a segment sampled every 0.5 mm. The pentagon (radius 10 mm round (24, 20), turned 12°)
 * spans x 14.1–32.7, y 10.9–29.8; moved, x 24.1–42.7.
 */
const FILTER_PROBES: Record<(typeof FILTER_SCENES)[number], Probe[]> = {
  "filter-clip-brown": [
    { at: contour(24), colour: BROWN, drawn: false },
    { at: contour(50), colour: BROWN, drawn: true },
    { at: [18, 4, 22, 36], colour: BLACK, drawn: true },
  ],
  "filter-hide-505": [
    { at: [18, 4, 22, 36], colour: BLACK, drawn: false },
    { at: [41, 6, 43, 34], colour: BLACK, drawn: true },
    { at: contour(24), colour: BROWN, drawn: true },
  ],
  "filter-moved": [
    { at: [41, 6, 43, 34], colour: BLACK, drawn: false },
    { at: [18, 4, 22, 36], colour: BLACK, drawn: true },
    { at: contour(36), colour: BROWN, drawn: false },
    { at: contour(20), colour: BROWN, drawn: true },
  ],
  "filter-show-only": [
    { at: [16, 22, 20, 22], colour: GREEN, drawn: false },
    { at: [46, 22, 50, 22], colour: GREEN, drawn: true },
    { at: contour(24), colour: BROWN, drawn: true },
  ],
};

/** Does any pixel in a 5 × 5 window round each probed point show the colour (Σ|Δ| ≤ 90)? Frame: the 407 area (0–60 × 0–40 mm) plus 1 mm, 10 px/mm. */
function probeDrawn(img: PNG, probe: Probe): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(probe.colour.slice(i, i + 2), 16));
  const pts: [number, number][] = [];
  if (probe.at.length === 2) pts.push(probe.at);
  else {
    const [x0, y0, x1, y1] = probe.at;
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.5);
    for (let k = 0; k <= n; k++) pts.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
  }
  for (const [x, y] of pts) {
    const px = Math.round(10 * x + 10), py = Math.round(410 - 10 * y);
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const o = ((py + dy) * img.width + (px + dx)) * 4;
      if (Math.abs(img.data[o] - r) + Math.abs(img.data[o + 1] - g) + Math.abs(img.data[o + 2] - b) <= 90) return true;
    }
  }
  return false;
}

const scenes = [
  "fill-with-holes",
  "dashed-bezier-stroke",
  "glyph-instances",
  "hatch-area",
  "colour-order",
  "text-with-halo",
  "pilot-scene",
  // Library fixtures, research 04 §8 rows 1–9 + colour order + precision (B1).
  "lib-dash-ocad",
  "lib-dash-omap",
  "lib-line-glyphs",
  "lib-pattern",
  "lib-hatch",
  "lib-borders",
  "lib-holes",
  "lib-text",
  "lib-halos",
  "lib-text-layout",
  "lib-colour-order",
  "lib-precision",
  // Course layer (C0): courseLayer() merged with a library base map in one stream.
  "course-legs",
  "course-cuts",
  "course-objects",
  "course-sprint",
  "course-all-controls",
  // Leg styles and bends (F1): bent 705, bent 707 marked route, a none leg.
  "course-leg-styles",
  // Corridors (F2): the band a clip region over the map, joined corridors, a lower-purple edge.
  "course-corridor",
  // Map exchange (F5): part 2 alone — the exchange numbered, numbering continued, no start.
  "course-exchange",
  // Curved bends (F13): legs flattened at 5 µm along their Bézier bends, a curved 707, a crossing on a curve.
  "course-legs-curved",
  // Moved numbers (K12): no course, two numbers at their stored offsets.
  "course-moved-numbers",
  // Filter regions (D3): clip by colour, hide by symbol, the moved polygon, "show only" (invert).
  ...FILTER_SCENES,
] as const;

function diffPng(actual: PNG, golden: PNG): { differing: number; total: number; diff: PNG } {
  const diff = new PNG({ width: golden.width, height: golden.height });
  let differing = 0;
  for (let i = 0; i < golden.width * golden.height; i++) {
    const o = i * 4;
    let m = 0;
    for (let c = 0; c < 3; c++) m = Math.max(m, Math.abs(actual.data[o + c] - golden.data[o + c]));
    const bad = m > CHANNEL_TOLERANCE;
    if (bad) differing++;
    const g = Math.round(((golden.data[o] + golden.data[o + 1] + golden.data[o + 2]) / 3) * 0.3 + 178);
    diff.data[o] = bad ? 255 : g;
    diff.data[o + 1] = bad ? 0 : g;
    diff.data[o + 2] = bad ? 0 : g;
    diff.data[o + 3] = 255;
  }
  return { differing, total: golden.width * golden.height, diff };
}

async function compareScene(page: import("@playwright/test").Page, testInfo: import("@playwright/test").TestInfo, name: string, path: "pass" | "arena", maxRatio: number): Promise<{ actual: PNG; golden: PNG }> {
  const goldenPath = `${GOLDEN_DIR}${name}.png`;
  expect(existsSync(goldenPath), `missing golden ${name}.png — run pnpm --filter @oxygen/api golden:render`).toBe(true);
  const golden = PNG.sync.read(readFileSync(goldenPath));

  await page.goto(`/dev/map-gl?fixture=${name}${path === "arena" ? "&path=arena" : ""}`);
  const canvas = page.getByTestId("map-gl-canvas");
  await expect(canvas).toHaveAttribute("data-ready", "true");
  const stats = await page.getByTestId("map-gl-stats").textContent();
  testInfo.annotations.push({ type: "map-gl", description: stats ?? "" });

  const dataUrl = await canvas.evaluate((c) => (c as HTMLCanvasElement).toDataURL("image/png"));
  const actual = PNG.sync.read(Buffer.from(dataUrl.split(",")[1], "base64"));
  await testInfo.attach(`${name}-${path}-actual.png`, { body: PNG.sync.write(actual), contentType: "image/png" });

  expect({ width: actual.width, height: actual.height }).toEqual({ width: golden.width, height: golden.height });

  const { differing, total, diff } = diffPng(actual, golden);
  const ratio = differing / total;
  testInfo.annotations.push({ type: "map-gl-diff", description: `${path}: ${differing}/${total} = ${(ratio * 100).toFixed(3)} %` });
  if (ratio > maxRatio) {
    await testInfo.attach(`${name}-${path}-diff.png`, { body: PNG.sync.write(diff), contentType: "image/png" });
  }
  expect(ratio, `${differing} of ${total} pixels differ by more than ${CHANNEL_TOLERANCE} levels`).toBeLessThanOrEqual(maxRatio);
  return { actual, golden };
}

test.describe("WebGL2 map backend — golden images", () => {
  for (const name of scenes) {
    test(`${name} matches the reference raster`, async ({ page }, testInfo) => {
      await compareScene(page, testInfo, name, "pass", MAX_DIFF_RATIO);
    });
  }
});

test.describe("WebGL2 map backend — MSDF text tier (arena path)", () => {
  for (const name of TEXT_TIER_SCENES) {
    test(`${name} through the arena path matches the reference raster within the text tier`, async ({ page }, testInfo) => {
      await compareScene(page, testInfo, name, "arena", TEXT_TIER_MAX_RATIO);
    });
  }
});

test.describe("WebGL2 map backend — filter regions (arena path)", () => {
  for (const name of FILTER_SCENES) {
    test(`${name} through the arena path matches the reference raster and its probes`, async ({ page }, testInfo) => {
      const { actual, golden } = await compareScene(page, testInfo, name, "arena", ARENA_FILTER_MAX_RATIO);
      for (const probe of FILTER_PROBES[name]) {
        const where = `${probe.colour} ${probe.drawn ? "drawn" : "absent"} at ${probe.at.join(", ")} mm`;
        expect(probeDrawn(golden, probe), `golden: ${where}`).toBe(probe.drawn);
        expect(probeDrawn(actual, probe), `arena: ${where}`).toBe(probe.drawn);
      }
    });
  }
});

/**
 * Image tier (J6, map-rendering.md §5.2 "Images", §6.2): `course-graphics` through the arena path
 * (the per-pass path draws no images), MSAA only, held to the arena filter tier's 1.5 %: measured
 * at introduction 0.974 %, the same MSAA coverage steps on hairlines as the filter scenes — the
 * images' insides agree (textures sampled nearest when enlarged, as the oracle and the PDF sample). Probes, paper mm (scene y-up,
 * frame origin at the stream's bounds): the lucka around 31 shows its opaque red band and the
 * map's green through its transparent middle; the control circle draws over it.
 */
const IMAGE_TIER_MAX_RATIO = ARENA_FILTER_MAX_RATIO;

test.describe("WebGL2 map backend — images (arena path)", () => {
  test("course-graphics through the arena path matches the reference raster within the image tier", async ({ page }, testInfo) => {
    const { actual, golden } = await compareScene(page, testInfo, "course-graphics", "arena", IMAGE_TIER_MAX_RATIO);
    await expect(page.getByTestId("map-gl-canvas")).toHaveAttribute("data-path", "arena");
    // Same pixels as the golden (the oracle's) at lucka 31's red band, its half-opaque gold band and
    // its transparent middle, inside the cropped, turned stripes and inside the Multiply lucka 32.
    const px = (img: PNG, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 8);
    // The golden frame: 10 px/mm; the lucka's box is 16 mm square round control 31.
    for (const [x, y] of [[140, 280], [210, 262], [240, 178], [110, 130], [330, 130]] as const) expect(near(px(actual, x, y), px(golden, x, y)), `pixel ${x},${y}`).toBe(true);
    // The opaque band hides the map: red; the transparent middle shows the map's light green.
    const [r, g] = px(actual, 140, 280);
    expect(r > 150 && g < 80, "opaque red band").toBe(true);
    expect(near(px(actual, 240, 178), [194, 255, 179]), "map through the middle").toBe(true);
  });
});

/**
 * Knockout images (J15, map-rendering.md §4.11 "Knockout footprints"): `course-knockout` through the arena path, held
 * to the image tier. An opaque overlay over the whole map; lucka 31 cuts it out ("Cut out graphics below"), lucka 32
 * does not. Probes, golden frame px: lucka 31's transparent middle shows the map's light green (the overlay is cut
 * there), lucka 32's middle shows the overlay's orange band, outside both the overlay's blue band.
 */
test.describe("WebGL2 map backend — knockout images (arena path)", () => {
  test("course-knockout through the arena path matches the reference raster; the overlay is cut under lucka 31 only", async ({ page }, testInfo) => {
    const { actual, golden } = await compareScene(page, testInfo, "course-knockout", "arena", IMAGE_TIER_MAX_RATIO);
    await expect(page.getByTestId("map-gl-canvas")).toHaveAttribute("data-path", "arena");
    const px = (img: PNG, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 8);
    for (const [x, y] of [[180, 178], [372, 140], [60, 150], [140, 280]] as const) expect(near(px(actual, x, y), px(golden, x, y)), `pixel ${x},${y}`).toBe(true);
    expect(near(px(actual, 180, 178), [194, 255, 179]), "the map through lucka 31").toBe(true);
    expect(near(px(actual, 372, 140), [240, 140, 0]), "the overlay through lucka 32").toBe(true);
  });
});

/**
 * Keep clear of cut-outs (J21, J22; map-rendering.md §4.11): `course-knockout-veil` through the arena path, held to the
 * image tier. A whole-sheet "show only the 505" region and a 68 % white-out veil, both keeping clear of lucka 31's
 * footprint, under the overlay on Multiply. Probes, golden frame px: lucka 31's middle shows the map's light green at
 * full strength (neither filtered nor veiled), lucka 32's middle the overlay's orange.
 */
test.describe("WebGL2 map backend — keep clear of cut-outs (arena path)", () => {
  test("course-knockout-veil through the arena path matches the reference raster; the map is whole in lucka 31 only", async ({ page }, testInfo) => {
    const { actual, golden } = await compareScene(page, testInfo, "course-knockout-veil", "arena", IMAGE_TIER_MAX_RATIO);
    await expect(page.getByTestId("map-gl-canvas")).toHaveAttribute("data-path", "arena");
    const px = (img: PNG, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 8);
    for (const [x, y] of [[230, 200], [372, 140], [60, 150], [140, 280]] as const) expect(near(px(actual, x, y), px(golden, x, y)), `pixel ${x},${y}`).toBe(true);
    expect(near(px(actual, 230, 200), [194, 255, 179]), "the whole map through lucka 31").toBe(true);
    expect(near(px(actual, 372, 140), [240, 140, 0]), "the overlay through lucka 32").toBe(true);
  });
});

/**
 * Translucent corridor band (J13, course-layer.md §10.2): `course-corridor-translucent` through the arena path (its
 * band is an alpha pass), held to the arena tier's 1.5 % as `course-graphics` is — a course scene with hairline legs.
 */
test.describe("WebGL2 map backend — translucent corridor band (arena path)", () => {
  test("course-corridor-translucent through the arena path matches the reference raster", async ({ page }, testInfo) => {
    await compareScene(page, testInfo, "course-corridor-translucent", "arena", ARENA_FILTER_MAX_RATIO);
    await expect(page.getByTestId("map-gl-canvas")).toHaveAttribute("data-path", "arena");
  });
});

test.describe("WebGL2 map backend — alpha and Multiply (arena path)", () => {
  for (const name of ALPHA_SCENES) {
    test(`${name} through the arena path matches the reference raster within the alpha tier`, async ({ page }, testInfo) => {
      await compareScene(page, testInfo, name, "arena", ALPHA_TIER_MAX_RATIO);
      // The page sends an alpha scene to the arena path even without `path=arena`.
      await page.goto(`/dev/map-gl?fixture=${name}`);
      await expect(page.getByTestId("map-gl-canvas")).toHaveAttribute("data-path", "arena");
      await expect(page.getByTestId("map-gl-stats")).toContainText(/[1-9]\d* alpha layers/);
    });
  }
});

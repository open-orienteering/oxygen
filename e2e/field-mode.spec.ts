// Field mode and the phone chrome of the course editor
// (docs/course-editor.md §9, §10). Runs in the `mobile` project
// (`devices["Pixel 7"]`; `MOBILE_SPECS` with the touch describe of
// `course-editor.spec.ts`); the fix is Playwright's
// `context.setGeolocation` — only a phone in a forest proves the mode
// (D-mobile, §10 "On a real phone"). The fixture (courses and the map from
// `e2e/test.ocd`) is set up once from a desktop context
// (`ensureFixtureFromDesktop`, shared with the editor spec).
import { devices, expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import { reseed } from "./helpers/reseed";
import { canvasInCircle, cleanup, editorReady, ensureFixtureFromDesktop, nextFrames, site, sites, toPage, toPaper, trpcCall } from "./helpers/editor";
import { insertOldSetterRow } from "./helpers/old-setter-row";
import { touchDrag, touchEnd, touchMove, touchStart, touchTap } from "./helpers/touch";

type Pt = { x: number; y: number };

let nameId = "";

test.setTimeout(120_000);

test.beforeAll(async ({ browser }) => {
  // The upload pins the event's document; the editor draws it.
  await reseed();
  nameId = await ensureFixtureFromDesktop(browser, test.info());
});

async function openEditor(page: Page, query = "") {
  await page.goto(`/${nameId}/course-editor${query}`);
  await editorReady(page);
}

/** The first course in the picker; returns its name. */
async function pickCourse(page: Page): Promise<string> {
  const picker = page.getByTestId("editor-course-picker");
  const value = await picker.locator("option").nth(1).getAttribute("value");
  await picker.selectOption(value!);
  const name = (await picker.locator("option:checked").textContent())!;
  await expect(page.getByTestId("editor-field-row").first()).toBeAttached({ timeout: 15000 });
  return name;
}

/** Put the fix at the view centre (WGS 84 from the viewer) — what Field mode then measures from, in paper mm. */
async function fixAtCentre(page: Page, context: BrowserContext, accuracy = 6): Promise<Pt> {
  const viewer = page.getByTestId("map-viewer");
  const lat = Number(await viewer.getAttribute("data-center-lat"));
  const lng = Number(await viewer.getAttribute("data-center-lng"));
  const mm = { x: Number(await viewer.getAttribute("data-centre-x")) / 1000, y: Number(await viewer.getAttribute("data-centre-y")) / 1000 };
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: lat, longitude: lng, accuracy });
  // The watch started before the permission and stopped on its denial: a reload starts it granted.
  await page.reload();
  await editorReady(page);
  return mm;
}

/** A control site whose page point is in the band above the sheet and clear of the chrome. */
async function visibleControl(page: Page, exclude: string[] = []): Promise<{ code: string; id: string; mm: Pt; at: Pt }> {
  const viewer = (await page.getByTestId("map-viewer").boundingBox())!;
  const sheet = (await page.getByTestId("editor-sheet").boundingBox())!;
  const all = await sites(page);
  for (const s of all) {
    if (s.type !== "Control" || !/^\d+$/.test(s.code) || exclude.includes(s.code)) continue;
    const at = await toPage(page, s.mm);
    if (at.x < viewer.x + 60 || at.x > viewer.x + viewer.width - 60 || at.y < viewer.y + 90 || at.y > sheet.y - 90) continue;
    const others = await Promise.all(all.filter((o) => o.id !== s.id).map((o) => toPage(page, o.mm)));
    if (others.some((o) => Math.hypot(o.x - at.x, o.y - at.y) < 50)) continue;
    return { code: s.code, id: s.id, mm: s.mm, at };
  }
  throw new Error("no clear control in view");
}

const sheet = (page: Page) => page.getByTestId("editor-sheet");

/** The tRPC procedures a request names (a batch is comma-separated): matched exactly, never by substring. */
function procedures(url: string): string[] {
  const path = new URL(url).pathname.split("/trpc/")[1];
  return path ? decodeURIComponent(path).split(",") : [];
}

type Stored = { x: number; y: number; description: unknown; notes: string | null; checked: boolean };

/** A control as the server has it: paper position, description, notes, check-off. */
async function storedControl(id: number): Promise<Stored> {
  const at = (await trpcCall<{ id: number; mapX: number; mapY: number }[]>("course.controlCoordinates", undefined, false)).find((c) => c.id === id)!;
  const d = await trpcCall<{ description: unknown; notes?: string | null; checkedAt: string | null }>("control.getById", { id }, false);
  return { x: at.mapX, y: at.mapY, description: d.description, notes: d.notes ?? null, checked: !!d.checkedAt };
}

/** Puts a control back as `storedControl` read it (best effort: the next `reseed()` drops the rows anyway). */
async function writeBack(id: number, was: Stored): Promise<void> {
  const now = await storedControl(id).catch(() => null);
  await cleanup("control.update", { id, xpos: was.x, ypos: was.y, description: was.description, ...(now && now.notes !== was.notes ? { notes: was.notes ?? "" } : {}) });
  if (now && now.checked !== was.checked) await cleanup("control.check", { controlId: id, checked: was.checked });
}

test.describe("Field mode on a phone (docs/course-editor.md §9, §10)", () => {
  test("opens in Field mode, full-bleed, with the compact chrome and the sheet at peek", async ({ page }) => {
    await openEditor(page);
    await expect(page.getByTestId("editor-page")).toHaveAttribute("data-layout", "phone");
    await expect(page.getByTestId("editor-mode-field")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("editor-field-top-bar")).toBeVisible();
    await expect(sheet(page)).toHaveAttribute("data-detent", "peek");
    for (const id of ["editor-tool-rail", "editor-inspector", "editor-top-bar", "editor-stats"]) await expect(page.getByTestId(id)).toHaveCount(0);
    // The phone keeps its peek line (P2 moved only the desktop status bar into the top bar): KPIs and the save state.
    await expect(sheet(page).getByTestId("editor-status")).toBeVisible();
    await expect(sheet(page).getByTestId("editor-save-state")).toHaveAttribute("data-state", "saved", { timeout: 15000 });
    // Full-bleed: the editor covers the screen, the app's header is under it.
    const box = (await page.getByTestId("editor-page").boundingBox())!;
    const vp = page.viewportSize()!;
    expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, vp.width, vp.height]);
    // The overflow holds what the desktop top bar has beside the mode switch.
    await page.getByTestId("editor-overflow").click();
    for (const id of ["editor-undo", "editor-redo", "editor-view-course", "editor-view-all", "editor-hide-others", "editor-toggle-cuts"]) {
      await expect(page.getByTestId("editor-overflow-menu").getByTestId(id)).toBeVisible();
    }
    await page.getByTestId("editor-overflow").click();
    // Every target in the peek row is at least 44 px tall (08 §5.5).
    await expect(page.getByTestId("editor-field-add")).toBeVisible();
    expect((await page.getByTestId("editor-field-add").boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test("the fix and its accuracy ring; the control list with distance and bearing from it", async ({ page, context }) => {
    await openEditor(page);
    const fix = await fixAtCentre(page, context, 8);
    await pickCourse(page);
    const marker = page.getByTestId("my-location-marker");
    await expect(marker).toBeVisible({ timeout: 15000 });
    await expect(marker).toHaveAttribute("data-accuracy-m", "8");
    await expect(page.getByTestId("editor-field-fix")).toHaveAttribute("data-state", "fix");
    await page.getByTestId("editor-sheet-handle").click();
    await expect(sheet(page)).toHaveAttribute("data-detent", "half");
    const rows = page.locator('[data-testid="editor-field-row"][data-kind="control"]');
    await expect(rows.first()).not.toHaveAttribute("data-distance-m", "", { timeout: 15000 });
    // Distance and bearing are the paper geometry at the map's scale, one scale for every row.
    let scale: number | null = null;
    for (const row of (await rows.all()).slice(0, 5)) {
      const id = (await row.getAttribute("data-control-id"))!;
      const s = (await sites(page)).find((x) => x.id === id);
      if (!s) continue;
      const mm = Math.hypot(s.mm.x - fix.x, s.mm.y - fix.y);
      const d = Number(await row.getAttribute("data-distance-m"));
      if (mm < 5) continue;
      scale ??= (d * 1000) / mm;
      expect(Math.abs(d - (mm * scale) / 1000)).toBeLessThanOrEqual(1.5);
      const bearing = ((Math.round((Math.atan2(s.mm.x - fix.x, s.mm.y - fix.y) * 180) / Math.PI) % 360) + 360) % 360;
      expect(Number(await row.getAttribute("data-bearing-deg"))).toBe(bearing);
    }
    expect(scale).not.toBeNull();
    expect(scale!).toBeGreaterThan(4000);
    expect(scale!).toBeLessThan(20000);
  });

  test("standing at a control: the sheet's top part names it large with its distance, the peek row stays (§9 \"At a control\")", async ({ page, context }) => {
    // The control's WGS 84 from a wide window of the same browser (Field mode there centres the selection exactly).
    const wide = await context.newPage();
    await wide.setViewportSize({ width: 1280, height: 800 });
    await openEditor(wide);
    await wide.getByTestId("editor-mode-field").click();
    await pickCourse(wide);
    const wideRow = wide.locator('[data-testid="editor-field-row"][data-kind="control"]').nth(1);
    const id = (await wideRow.getAttribute("data-control-id"))!;
    const s = (await sites(wide)).find((x) => x.id === id)!;
    await wideRow.locator("button").first().click();
    const wv = wide.getByTestId("map-viewer");
    await expect.poll(async () => Math.hypot(Number(await wv.getAttribute("data-centre-x")) / 1000 - s.mm.x, Number(await wv.getAttribute("data-centre-y")) / 1000 - s.mm.y), { timeout: 15000 }).toBeLessThan(0.05);
    const at = { latitude: Number(await wv.getAttribute("data-center-lat")), longitude: Number(await wv.getAttribute("data-center-lng")), accuracy: 5 };
    await wide.close();
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation(at);
    await openEditor(page);
    await pickCourse(page);
    const here = sheet(page).getByTestId("editor-field-here");
    await expect(here).toHaveAttribute("data-control-id", id, { timeout: 15000 });
    await expect(here.getByTestId("editor-field-here-code")).toHaveText(s.code);
    await expect(here.getByTestId("editor-field-here-distance")).toHaveText("0 m");
    await expect(here).toHaveAttribute("data-done", "false");
    // At peek, with the peek row's targets still on screen.
    await expect(sheet(page)).toHaveAttribute("data-detent", "peek");
    await expect(here).toBeInViewport();
    await expect(page.getByTestId("editor-field-add")).toBeInViewport();
    if (process.env.FIELD_HERE_SHOT) await page.screenshot({ path: process.env.FIELD_HERE_SHOT });
  });

  test("detents; selecting from the list keeps the control above the sheet", async ({ page }) => {
    await openEditor(page);
    await pickCourse(page);
    await page.getByTestId("editor-sheet-handle").click();
    await expect(sheet(page)).toHaveAttribute("data-detent", "half");
    const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').nth(1);
    const id = (await row.getAttribute("data-control-id"))!;
    await row.locator("button").first().click();
    await expect(page.getByTestId("editor-sheet-selection")).toBeVisible();
    // The view centres the selection in the band above the sheet.
    await expect.poll(async () => {
      const s = (await sites(page)).find((x) => x.id === id)!;
      const at = await toPage(page, s.mm);
      const top = (await sheet(page).boundingBox())!.y;
      return at.y < top - 20 && at.y > 60;
    }, { timeout: 10000 }).toBe(true);
    // Dragging the handle up settles at full; a tap goes back to peek.
    const h = (await page.getByTestId("editor-sheet-handle").boundingBox())!;
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2, 80, { steps: 6 });
    await page.mouse.up();
    await expect(sheet(page)).toHaveAttribute("data-detent", "full");
    await page.getByTestId("editor-sheet-handle").click();
    await expect(sheet(page)).toHaveAttribute("data-detent", "peek");
  });

  test("a drag on an unselected control pans; a long press moves it, drawn above the finger", async ({ page }) => {
    await openEditor(page);
    const c = await visibleControl(page);
    const viewer = page.getByTestId("map-viewer");
    // Quick drag: the map pans, the control stays put and is not selected.
    const before = Number(await viewer.getAttribute("data-centre-x"));
    await touchDrag(page, c.at, { x: c.at.x + 40, y: c.at.y });
    await expect.poll(async () => Number(await viewer.getAttribute("data-centre-x"))).not.toBe(before);
    expect((await site(page, c.code)).mm).toEqual(c.mm);
    await expect(page.getByTestId("editor-sheet-selection")).toHaveCount(0);

    // Long press then drag: selected, lifted above the finger, dropped where drawn.
    const again = await visibleControl(page);
    const to = { x: again.at.x + 30, y: again.at.y + 20 };
    await touchStart(page, [again.at]);
    await page.waitForTimeout(650);
    for (let i = 1; i <= 6; i++) await touchMove(page, [{ x: again.at.x + (30 * i) / 6, y: again.at.y + (20 * i) / 6 }]);
    await expect(page.getByTestId("editor-touch-handle")).toBeVisible();
    // The loupe (§10 "Loupe"): 120 px, above the handle. The GL canvas inside it is the map
    // magnified — the same circle of the canvas captured again after release (the 1× map; no
    // course, so no legs, and the control dropped below it) differs in most pixels, and the
    // magnified view has the map's purple in it.
    const loupe = page.getByTestId("editor-loupe");
    await expect(loupe).toBeVisible();
    const lb = (await loupe.boundingBox())!;
    expect(Math.abs(lb.width - 120)).toBeLessThanOrEqual(1);
    expect(Math.abs(lb.height - 120)).toBeLessThanOrEqual(1);
    // Its bottom 16 px above the handle (48 px above the finger).
    expect(Math.abs(lb.y + lb.height - (to.y - 48 - 16))).toBeLessThanOrEqual(1);
    expect(Math.abs(lb.x + lb.width / 2 - to.x)).toBeLessThanOrEqual(1);
    await nextFrames(page);
    const magnified = await canvasInCircle(page, lb);
    expect(magnified.purple).toBeGreaterThan(0);
    const drawnAt = await toPaper(page, { x: to.x, y: to.y - 48 });
    await touchEnd(page, [to]);
    await expect(loupe).toHaveCount(0);
    await expect(page.getByTestId("editor-touch-handle")).toHaveCount(0);
    await nextFrames(page);
    const plain = await canvasInCircle(page, lb);
    expect(plain.rgb.length).toBe(magnified.rgb.length);
    let differing = 0;
    for (let i = 0; i < plain.rgb.length; i += 3) {
      if (Math.abs(plain.rgb[i] - magnified.rgb[i]) + Math.abs(plain.rgb[i + 1] - magnified.rgb[i + 1]) + Math.abs(plain.rgb[i + 2] - magnified.rgb[i + 2]) > 60) differing++;
    }
    expect(differing / (plain.rgb.length / 3)).toBeGreaterThan(0.1);
    await expect(page.getByTestId("editor-sheet-selection")).toContainText(again.code);
    await expect(page.getByTestId("editor-save-state")).toHaveAttribute("data-state", "saved", { timeout: 15000 });
    await page.reload();
    await editorReady(page);
    const moved = (await site(page, again.code)).mm;
    expect(Math.hypot(moved.x - drawnAt.x, moved.y - drawnAt.y)).toBeLessThan(0.5);
  });

  test("two fingers cancel a pending press and pinch the map", async ({ page }) => {
    await openEditor(page);
    const c = await visibleControl(page);
    const viewer = page.getByTestId("map-viewer");
    const zoom = Number(await viewer.getAttribute("data-px-per-um"));
    await touchStart(page, [c.at]);
    await touchStart(page, [c.at, { x: c.at.x + 60, y: c.at.y + 60 }]);
    await page.waitForTimeout(650);
    for (let i = 1; i <= 5; i++) await touchMove(page, [{ x: c.at.x - 10 * i, y: c.at.y - 10 * i }, { x: c.at.x + 60 + 10 * i, y: c.at.y + 60 + 10 * i }]);
    await touchEnd(page, [c.at]);
    await expect.poll(async () => Number(await viewer.getAttribute("data-px-per-um"))).toBeGreaterThan(zoom);
    await expect(page.getByTestId("editor-sheet-selection")).toHaveCount(0);
    expect((await site(page, c.code)).mm).toEqual(c.mm);
  });

  test("nudge pad: 0.1 mm and 1 m steps, numeric fields, undo", async ({ page }) => {
    await openEditor(page);
    const c = await visibleControl(page);
    await touchTap(page, c.at);
    await expect(page.getByTestId("editor-sheet-selection")).toContainText(c.code);
    await page.getByTestId("editor-sheet-handle").click();
    await expect(sheet(page)).toHaveAttribute("data-detent", "half");
    const y0 = c.mm.y, x0 = c.mm.x;
    await page.getByTestId("editor-nudge-up-mm").click();
    await page.getByTestId("editor-nudge-up-mm").click();
    await expect.poll(async () => (await site(page, c.code)).mm.y, { timeout: 15000 }).toBeCloseTo(y0 + 0.2, 3);
    await page.getByTestId("editor-nudge-unit").click();
    await page.getByTestId("editor-nudge-right-m").click();
    await expect.poll(async () => (await site(page, c.code)).mm.x - x0, { timeout: 15000 }).toBeGreaterThan(0.05);
    const metreMm = (await site(page, c.code)).mm.x - x0;
    expect(metreMm).toBeLessThan(0.2); // 1 m at 1:5 000 … 1:20 000
    await page.getByTestId("editor-nudge-x").fill((x0 + 1).toFixed(2));
    await page.getByTestId("editor-nudge-x").press("Enter");
    await expect.poll(async () => (await site(page, c.code)).mm.x, { timeout: 15000 }).toBeCloseTo(x0 + 1, 2);
    await expect(page.getByTestId("editor-save-state")).toHaveAttribute("data-state", "saved", { timeout: 15000 });
    // Each press was one undo entry: four undos put it back.
    for (let i = 0; i < 4; i++) {
      await page.getByTestId("editor-overflow").click();
      await page.getByTestId("editor-overflow-menu").getByTestId("editor-undo").click();
      await expect(page.getByTestId("editor-save-state")).toHaveAttribute("data-state", "saved", { timeout: 15000 });
    }
    await expect.poll(async () => (await site(page, c.code)).mm, { timeout: 15000 }).toEqual(c.mm);
  });

  test("+ arms a tool in the pin-drop flow: Place above the sheet, Done", async ({ page }) => {
    await openEditor(page);
    const count = (await sites(page)).length;
    await page.getByTestId("editor-field-add").click();
    for (const id of ["editor-add-K", "editor-add-S", "editor-add-M", "editor-add-T", "editor-area-oob_area"]) await expect(page.getByTestId(id)).toBeVisible();
    await page.getByTestId("editor-add-K").click();
    const bar = page.getByTestId("editor-touch-bar");
    await expect(bar).toBeVisible();
    await expect(page.getByTestId("editor-field-add")).toHaveCount(0);
    // Place / Done sit above the sheet, every target ≥ 44 px.
    const barBox = (await bar.boundingBox())!, sheetBox = (await sheet(page).boundingBox())!;
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(sheetBox.y + 1);
    expect((await page.getByTestId("editor-touch-place").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.getByTestId("editor-touch-place").click();
    await expect.poll(async () => (await sites(page)).length, { timeout: 15000 }).toBe(count + 1);
    await page.getByTestId("editor-touch-done").click();
    await expect(bar).toHaveCount(0);
    await expect(page.getByTestId("editor-field-add")).toBeVisible();
  });

  // F27 (§10 "Loupe"; user 2026-11-11): the placement loupe toggle in the overflow — on, the pin-drop flow shows the loupe
  // 16 px above the centre crosshair, magnifying the point Place would drop; off or Done → none.
  test("the placement loupe above the pin-drop crosshair: overflow toggle on → loupe, off → none, Done → none", async ({ page }) => {
    await openEditor(page);
    const toggleOn = async (on: boolean) => {
      await page.getByTestId("editor-overflow").click();
      const item = page.getByTestId("editor-overflow-menu").getByTestId("editor-placement-loupe");
      await expect(item).toHaveAttribute("aria-pressed", String(!on));
      await item.click();
      await expect(page.getByTestId("editor-overflow-menu")).toHaveCount(0);
    };
    await toggleOn(true);
    expect(await page.evaluate(() => localStorage.getItem("oxygen.editor.placementLoupe"))).toBe("true");
    const loupe = page.getByTestId("editor-loupe");
    // No placing tool armed: none.
    await expect(loupe).toHaveCount(0);
    await page.getByTestId("editor-field-add").click();
    await page.getByTestId("editor-add-K").click();
    const crosshair = page.getByTestId("editor-touch-crosshair");
    await expect(crosshair).toBeVisible();
    await expect(loupe).toBeVisible();
    await expect(loupe).toHaveAttribute("data-pointer", "touch");
    await expect(loupe).toHaveAttribute("data-mode", "hover");
    const lb = (await loupe.boundingBox())!;
    const xb = (await crosshair.boundingBox())!;
    const c = { x: xb.x + xb.width / 2, y: xb.y + xb.height / 2 };
    expect(Math.abs(lb.width - 120)).toBeLessThanOrEqual(1);
    expect(Math.abs(lb.y + lb.height - (c.y - 16))).toBeLessThanOrEqual(1);
    expect(Math.abs(lb.x + lb.width / 2 - c.x)).toBeLessThanOrEqual(1);
    // Centred on the point Place drops: the crosshair's paper point (snapped, so within a snap reach of it).
    const at = await toPaper(page, c);
    const shown = { x: Number(await loupe.getAttribute("data-x")), y: Number(await loupe.getAttribute("data-y")) };
    expect(Math.hypot(shown.x - at.x, shown.y - at.y)).toBeLessThan(3);
    await nextFrames(page);
    const magnified = await canvasInCircle(page, lb);
    // Off → none; the same circle at 1× differs from the magnified one.
    await toggleOn(false);
    await expect(loupe).toHaveCount(0);
    await expect(crosshair).toBeVisible();
    await nextFrames(page);
    const plain = await canvasInCircle(page, lb);
    expect(plain.rgb.length).toBe(magnified.rgb.length);
    let differing = 0;
    for (let i = 0; i < plain.rgb.length; i += 3) {
      if (Math.abs(plain.rgb[i] - magnified.rgb[i]) + Math.abs(plain.rgb[i + 1] - magnified.rgb[i + 1]) + Math.abs(plain.rgb[i + 2] - magnified.rgb[i + 2]) > 60) differing++;
    }
    expect(differing / (plain.rgb.length / 3)).toBeGreaterThan(0.1);
    // On again → back; Done (the tool disarmed) → none.
    await toggleOn(true);
    await expect(loupe).toBeVisible();
    await page.getByTestId("editor-touch-done").click();
    await expect(crosshair).toHaveCount(0);
    await expect(loupe).toHaveCount(0);
  });

  test("a tap on its outline selects an area object; two fingers on its handle ring scale it", async ({ page }) => {
    await openEditor(page);
    // A square of 100 px in the empty paper above the drawn map (clear of every control).
    const viewer = page.getByTestId("map-viewer");
    const box = (await viewer.boundingBox())!;
    const mid = { x: box.x + box.width / 2, y: box.y + 140 };
    const geometry = await Promise.all([[-50, -50], [50, -50], [50, 50], [-50, 50]].map(([dx, dy]) => toPaper(page, { x: mid.x + dx, y: mid.y + dy })));
    const diag = (g: Pt[]) => Math.hypot(g[2].x - g[0].x, g[2].y - g[0].y);
    const made = await page.request.post("/trpc/courseObject.create", {
      headers: { "x-competition-id": nameId },
      data: { kind: "oob_area", geometry, props: {}, scope: { all: true } },
    });
    expect(made.ok(), await made.text()).toBe(true);
    const id = ((await made.json()) as { result: { data: { id: number } } }).result.data.id;
    await page.reload();
    await editorReady(page);
    const row = page.locator(`[data-testid="editor-object-row"][data-object-id="${id}"]`);
    await expect(row).toBeAttached();
    // A tap on its outline selects it (its handles drawn); a tap inside is a map tap, which deselects it — an
    // area is hit by its outline (docs/course-editor.md §10).
    const zoom = Number(await viewer.getAttribute("data-px-per-um"));
    const inside = await toPage(page, { x: (geometry[0].x + geometry[2].x) / 2, y: (geometry[0].y + geometry[2].y) / 2 });
    const edge = await toPage(page, { x: (geometry[0].x + geometry[1].x) / 2, y: (geometry[0].y + geometry[1].y) / 2 });
    await touchTap(page, edge);
    await expect(page.getByTestId("editor-object-handle").first()).toBeAttached({ timeout: 10000 });
    await touchTap(page, inside);
    await expect(page.getByTestId("editor-object-handle")).toHaveCount(0, { timeout: 10000 });
    await touchTap(page, edge);
    await expect(page.getByTestId("editor-object-handle").first()).toBeAttached({ timeout: 10000 });
    // Two fingers: one on a corner handle, one on the opposite corner; spread them.
    const a = await toPage(page, geometry[2]), b = await toPage(page, geometry[0]);
    const ux = (a.x - b.x) / Math.hypot(a.x - b.x, a.y - b.y), uy = (a.y - b.y) / Math.hypot(a.x - b.x, a.y - b.y);
    const d0 = Math.hypot(a.x - b.x, a.y - b.y);
    await touchStart(page, [a]);
    await touchStart(page, [a, b]);
    for (let i = 1; i <= 5; i++) await touchMove(page, [{ x: a.x + ux * 6 * i, y: a.y + uy * 6 * i }, { x: b.x - ux * 6 * i, y: b.y - uy * 6 * i }]);
    await touchEnd(page, [{ x: a.x + ux * 30, y: a.y + uy * 30 }, { x: b.x - ux * 30, y: b.y - uy * 30 }]);
    const k = (d0 + 60) / d0;
    await expect.poll(async () => {
      const pts = ((await row.getAttribute("data-geometry")) ?? "").split(" ").map((q) => ({ x: Number(q.split(",")[0]), y: Number(q.split(",")[1]) }));
      return diag(pts) / diag(geometry);
    }, { timeout: 15000 }).toBeCloseTo(k, 1);
    // The map did not pinch with it.
    expect(Number(await viewer.getAttribute("data-px-per-um"))).toBe(zoom);
  });

  test("check-off is one undoable write and persists over a reload", async ({ page }) => {
    await openEditor(page);
    await pickCourse(page);
    await page.getByTestId("editor-sheet-handle").click();
    const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').first();
    const id = (await row.getAttribute("data-control-id"))!;
    const was = (await row.getAttribute("data-checked")) === "true";
    await row.getByTestId("editor-field-check").click();
    const rowById = () => page.locator(`[data-testid="editor-field-row"][data-control-id="${id}"]`).first();
    await expect(rowById()).toHaveAttribute("data-checked", String(!was), { timeout: 15000 });
    await page.reload();
    await editorReady(page);
    await pickCourse(page);
    await expect(rowById()).toHaveAttribute("data-checked", String(!was), { timeout: 15000 });
    // Put it back (a reload cleared the undo stack): the toggle again.
    await page.getByTestId("editor-sheet-handle").click();
    await rowById().getByTestId("editor-field-check").click();
    await expect(rowById()).toHaveAttribute("data-checked", String(was), { timeout: 15000 });
  });

  // ─── Offline (§9 "Offline", row D9c): Field mode's outbox ───────────────
  // Each test writes the touched control back in `finally` (position, description, notes, check), so the
  // seed is as `reseed()` left it; a fresh context per test means a fresh IndexedDB, so no queue leaks.

  test("offline: moves and check-offs are kept, shown at once and sent in order on reconnect", async ({ page, context }) => {
    await openEditor(page);
    const c = await visibleControl(page);
    const restore = await storedControl(Number(c.id));
    const sent: string[] = [];
    page.on("request", (r) => { for (const p of procedures(r.url())) if (p === "control.update" || p === "control.check") sent.push(p); });
    try {
      await context.setOffline(true);
      const notice = page.getByTestId("editor-field-offline");
      await expect(notice).toBeVisible();
      await expect(notice).toHaveAttribute("data-pending", "0");
      await expect(page.getByTestId("editor-field-add")).toBeDisabled();
      await touchTap(page, c.at);
      await expect(page.getByTestId("editor-sheet-selection")).toContainText(c.code);
      await page.getByTestId("editor-sheet-handle").click();
      // Two nudges: one entry for the control, at the newest position, drawn there at once.
      await page.getByTestId("editor-nudge-up-mm").click();
      await page.getByTestId("editor-nudge-up-mm").click();
      await expect.poll(async () => (await site(page, c.code)).mm.y, { timeout: 10000 }).toBeCloseTo(c.mm.y + 0.2, 3);
      await expect(notice).toHaveAttribute("data-pending", "1");
      // A check-off: shown at once, a second entry; the save indicator waits, never "Saved".
      const toggle = page.getByTestId("editor-field-selection-check");
      const was = (await toggle.getAttribute("aria-pressed")) === "true";
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", String(!was));
      await expect(notice).toHaveAttribute("data-pending", "2");
      await expect(page.getByTestId("editor-save-state")).toHaveAttribute("data-state", "queued");
      // Undo offline undoes the check-off: the toggled-back entry drops out.
      await page.getByTestId("editor-overflow").click();
      await page.getByTestId("editor-overflow-menu").getByTestId("editor-undo").click();
      await expect(toggle).toHaveAttribute("aria-pressed", String(was));
      await expect(notice).toHaveAttribute("data-pending", "1");
      // Checked off again: a new entry, after the move's.
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", String(!was));
      await expect(notice).toHaveAttribute("data-pending", "2");
      expect(sent).toEqual([]);

      await context.setOffline(false);
      await expect(notice).toHaveCount(0, { timeout: 20000 });
      await expect(page.getByTestId("editor-save-state")).toHaveAttribute("data-state", "saved", { timeout: 15000 });
      // In enqueue order, one write each; the check-off still shown.
      expect(sent).toEqual(["control.update", "control.check"]);
      await expect(toggle).toHaveAttribute("aria-pressed", String(!was));
      const stored = await storedControl(Number(c.id));
      expect(stored.y).toBeCloseTo(c.mm.y + 0.2, 3);
      expect(stored.checked).toBe(!restore.checked);
      await page.reload();
      await editorReady(page);
      expect((await site(page, c.code)).mm.y).toBeCloseTo(c.mm.y + 0.2, 3);
    } finally {
      await context.setOffline(false);
      await writeBack(Number(c.id), restore);
    }
  });

  test("after offline, the tab catches up on what others changed meanwhile", async ({ page, context }) => {
    await openEditor(page);
    const c = await visibleControl(page);
    let id: number | null = null;
    try {
      await context.setOffline(true);
      await expect(page.getByTestId("editor-field-offline")).toBeVisible();
      id = (await trpcCall<{ id: number }>("courseObject.create", { kind: "text", geometry: [c.mm], props: { text: "Outside", fontSizeMm: 4 }, scope: { all: true } })).id;
      const row = page.locator(`[data-testid="editor-object-row"][data-object-id="${id}"]`);
      await expect(row).toHaveCount(0);
      await context.setOffline(false);
      await expect(row).toHaveCount(1, { timeout: 15_000 });
      await expect(page.getByTestId("editor-conflict")).toHaveCount(0);
    } finally {
      await context.setOffline(false);
      if (id !== null) await cleanup("courseObject.delete", { id });
    }
  });

  test("offline: a move replays over a change elsewhere that leaves the position alone (rebase, no notice)", async ({ page, context }) => {
    await openEditor(page);
    const c = await visibleControl(page);
    const restore = await storedControl(Number(c.id));
    try {
      await context.setOffline(true);
      await expect(page.getByTestId("editor-field-offline")).toBeVisible();
      const to = { x: c.at.x + 30, y: c.at.y + 20 };
      await touchDrag(page, c.at, to, { holdMs: 650, steps: 6 });
      await expect(page.getByTestId("editor-field-offline")).toHaveAttribute("data-pending", "1");
      const queued = (await site(page, c.code)).mm;
      expect(Math.hypot(queued.x - c.mm.x, queued.y - c.mm.y)).toBeGreaterThan(0.5);
      // The other side writes the setter's notes meanwhile.
      await trpcCall("control.update", { id: Number(c.id), notes: "D9c rebase" });

      await context.setOffline(false);
      await expect(page.getByTestId("editor-field-offline")).toHaveCount(0, { timeout: 20000 });
      await expect(page.getByTestId("editor-conflict")).toHaveCount(0);
      const stored = await storedControl(Number(c.id));
      expect(stored.x).toBeCloseTo(queued.x, 3);
      expect(stored.y).toBeCloseTo(queued.y, 3);
      expect(stored.notes).toBe("D9c rebase");
    } finally {
      await context.setOffline(false);
      await writeBack(Number(c.id), restore);
    }
  });

  test("offline: a move replayed over a move elsewhere asks the setter (Moved by … / Keep mine)", async ({ page, context }) => {
    await openEditor(page);
    const c = await visibleControl(page);
    const restore = await storedControl(Number(c.id));
    try {
      await context.setOffline(true);
      await touchTap(page, c.at);
      await expect(page.getByTestId("editor-sheet-selection")).toContainText(c.code);
      await page.getByTestId("editor-sheet-handle").click();
      await page.getByTestId("editor-nudge-up-mm").click();
      await expect(page.getByTestId("editor-field-offline")).toHaveAttribute("data-pending", "1");
      // The other side moves it 3 mm right.
      await trpcCall("control.update", { id: Number(c.id), xpos: c.mm.x + 3, ypos: c.mm.y });

      await context.setOffline(false);
      const conflict = page.getByTestId("editor-conflict");
      await expect(conflict).toHaveAttribute("data-kind", "moved", { timeout: 20000 });
      await expect(conflict).toContainText((c.mm.x + 3).toFixed(1));
      // The entry waits for the setter's choice.
      await expect(page.getByTestId("editor-field-offline")).toHaveAttribute("data-pending", "1");
      await page.getByTestId("editor-conflict-keep-mine").click();
      await expect(page.getByTestId("editor-field-offline")).toHaveCount(0, { timeout: 20000 });
      await expect(conflict).toHaveCount(0);
      const stored = await storedControl(Number(c.id));
      expect(stored.x).toBeCloseTo(c.mm.x, 3);
      expect(stored.y).toBeCloseTo(c.mm.y + 0.1, 3);
    } finally {
      await context.setOffline(false);
      await writeBack(Number(c.id), restore);
    }
  });

  test("a queued write the server refuses is kept as failed, says Not saved, and goes out on Retry", async ({ page, context }) => {
    await openEditor(page);
    const c = await visibleControl(page);
    const restore = await storedControl(Number(c.id));
    // The server's refusal (a leased event's "checked out to venue"), as tRPC answers the request: a batch an
    // array, a single call (the editor's client pinned to its event, docs/course-editor.md §3 "One event per editor") one object.
    const refuse = (route: Route) => {
      if (route.request().method() !== "POST" || !procedures(route.request().url()).includes("control.update")) return route.continue();
      const error = { error: { message: "Event is checked out to venue", code: -32003, data: { code: "FORBIDDEN", httpStatus: 403, path: "control.update" } } };
      const batch = new URL(route.request().url()).searchParams.has("batch");
      return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify(batch ? [error] : error) });
    };
    try {
      await context.setOffline(true);
      await touchTap(page, c.at);
      await expect(page.getByTestId("editor-sheet-selection")).toContainText(c.code);
      await page.getByTestId("editor-sheet-handle").click();
      await page.getByTestId("editor-nudge-up-mm").click();
      const notice = page.getByTestId("editor-field-offline");
      await expect(notice).toHaveAttribute("data-pending", "1");
      await page.route("**/trpc/**", refuse);
      await context.setOffline(false);
      await expect(notice).toHaveAttribute("data-failed", "1", { timeout: 20000 });
      await expect(notice).toHaveAttribute("data-pending", "0");
      await expect(page.getByTestId("editor-field-queue-failed")).toContainText("checked out to venue");
      await expect(page.getByTestId("editor-save-state")).toHaveAttribute("data-state", "error");
      // Still shown where the setter put it; the server unchanged.
      expect((await site(page, c.code)).mm.y).toBeCloseTo(c.mm.y + 0.1, 3);
      expect((await storedControl(Number(c.id))).y).toBeCloseTo(restore.y, 3);
      await page.unroute("**/trpc/**", refuse);
      await page.getByTestId("editor-field-queue-retry").click();
      await expect(notice).toHaveCount(0, { timeout: 20000 });
      expect((await storedControl(Number(c.id))).y).toBeCloseTo(c.mm.y + 0.1, 3);
    } finally {
      await context.setOffline(false);
      await page.unroute("**/trpc/**", refuse).catch(() => undefined);
      await writeBack(Number(c.id), restore);
    }
  });

  test("a write with no answer is queued while online, survives a reload and is sent when the server answers", async ({ page }) => {
    await openEditor(page);
    const c = await visibleControl(page);
    const restore = await storedControl(Number(c.id));
    // The server never answers a control.update (an exact procedure, AGENTS.md §12); the browser stays online.
    const block = (route: Route) => (route.request().method() === "POST" && procedures(route.request().url()).includes("control.update") ? route.abort() : route.continue());
    await page.route("**/trpc/**", block);
    try {
      await touchTap(page, c.at);
      await expect(page.getByTestId("editor-sheet-selection")).toContainText(c.code);
      await page.getByTestId("editor-sheet-handle").click();
      await page.getByTestId("editor-nudge-up-mm").click();
      const notice = page.getByTestId("editor-field-offline");
      await expect(notice).toHaveAttribute("data-pending", "1", { timeout: 15000 });
      await expect(notice).toHaveAttribute("data-online", "true");
      await page.reload();
      await editorReady(page);
      await expect(notice).toHaveAttribute("data-pending", "1");
      await expect.poll(async () => (await site(page, c.code)).mm.y, { timeout: 10000 }).toBeCloseTo(c.mm.y + 0.1, 3);
      await page.unroute("**/trpc/**", block);
      // The retry timer (10 s) sends it.
      await expect(notice).toHaveCount(0, { timeout: 30000 });
      expect((await storedControl(Number(c.id))).y).toBeCloseTo(c.mm.y + 0.1, 3);
    } finally {
      await page.unroute("**/trpc/**", block).catch(() => undefined);
      await writeBack(Number(c.id), restore);
    }
  });
});

test.describe("Field mode on a desktop (docs/course-editor.md §9)", () => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the browser type is the project's
  const { defaultBrowserType: _, ...desktop } = devices["Desktop Chrome"];
  test.use(desktop);

  test("the mode switch enters Field mode: the list with distances, check-off, no tool rail", async ({ page, context }) => {
    await openEditor(page);
    await expect(page.getByTestId("editor-page")).toHaveAttribute("data-layout", "desktop");
    await expect(page.getByTestId("editor-mode-course")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("editor-mode-field").click();
    await expect(page.getByTestId("editor-mode-field")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("editor-tool-rail")).toHaveCount(0);
    await expect(page.getByTestId("editor-inspector-field")).toBeVisible();
    await fixAtCentre(page, context);
    await page.getByTestId("editor-mode-field").click();
    await pickCourse(page);
    await expect(page.getByTestId("my-location-marker")).toBeVisible({ timeout: 15000 });
    const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').first();
    await expect(row).not.toHaveAttribute("data-distance-m", "", { timeout: 15000 });
    const was = (await row.getAttribute("data-checked")) === "true";
    await row.getByTestId("editor-field-check").click();
    await expect(row).toHaveAttribute("data-checked", String(!was), { timeout: 15000 });
    await page.keyboard.press("Control+z");
    await expect(row).toHaveAttribute("data-checked", String(was), { timeout: 15000 });
    // Back to Course mode: the selection model and the rail are back.
    await page.getByTestId("editor-mode-course").click();
    await expect(page.getByTestId("editor-tool-rail")).toBeVisible();
    await expect(page.getByTestId("my-location-marker")).toHaveCount(0);
  });

  // F10 (docs/course-editor.md §9; 08 §5.5 "the selected course or setter map").
  test("the setter-map picker lists the event's setter maps, not an old one of a course (K11); picked, the list is the setter's controls in code order", async ({ page }) => {
    type Listed = { seq: number; name: string; kind: string; courseId: number | null; setter: { index: number; controls: number[] } | null };
    await trpcCall("layout.setterMaps", { groups: 2 });
    try {
      const setters = (await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((s) => s.kind === "setter").sort((a, b) => a.setter!.index - b.setter!.index);
      expect(setters).toHaveLength(2);
      await openEditor(page);
      // An old setter map of one course (written: nothing makes one): listed by the API, not offered here.
      const [course] = await trpcCall<{ id: number }[]>("course.list", undefined, false);
      const old = await insertOldSetterRow(nameId, setters[0].seq, course.id);
      expect((await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((s) => s.kind === "setter")).toHaveLength(3);
      await page.reload();
      await editorReady(page);
      await page.getByTestId("editor-mode-field").click();
      const picker = page.getByTestId("editor-field-setter-picker");
      // None and the event's two.
      await expect(picker.locator("option")).toHaveCount(3, { timeout: 15000 });
      expect(await picker.locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value))).toEqual(["", String(setters[0].seq), String(setters[1].seq)]);
      expect(old.seq).not.toBe(setters[0].seq);
      await picker.selectOption(String(setters[0].seq));
      const list = page.getByTestId("editor-field-list");
      await expect(list).toHaveAttribute("data-setter", String(setters[0].seq));
      const rows = list.getByTestId("editor-field-row");
      await expect(rows).toHaveCount(setters[0].setter!.controls.length, { timeout: 15000 });
      expect((await rows.evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-control-id")))))).toEqual(setters[0].setter!.controls);
      await expect(page.getByTestId("editor-field-setter-kpi")).toContainText("Setter 1");
      // A control created after generation is in no setter map: the picked setter's line names it (CRS-002).
      const added = await trpcCall<{ id: number }>("control.create", { codes: "978", xpos: 41, ypos: 31 });
      try {
        await page.reload();
        await page.getByTestId("editor-mode-field").click();
        await page.getByTestId("editor-field-setter-picker").selectOption(String(setters[0].seq));
        await expect(page.getByTestId("editor-field-setter-unassigned")).toContainText("978", { timeout: 15000 });
      } finally {
        await trpcCall("control.delete", { id: added.id });
      }
      await page.reload();
      await page.getByTestId("editor-mode-field").click();
      await page.getByTestId("editor-field-setter-picker").selectOption(String(setters[0].seq));
      // None: the course's list again (or the "pick a course" line without one).
      await picker.selectOption("");
      await expect(page.locator('[data-testid="editor-field-list"]:not([data-setter=""])')).toHaveCount(0);
    } finally {
      for (const s of (await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((m) => m.kind === "setter")) await trpcCall("courseMap.delete", { id: s.seq });
    }
  });

  test("a setter map picked: the map draws only its controls by default, with no course line; the toggle shows all again (§9 \"Setter map on the map\")", async ({ page }) => {
    type Listed = { seq: number; kind: string; setter: { index: number; controls: number[] } | null };
    await trpcCall("layout.setterMaps", { groups: 2 });
    try {
      const setters = (await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((s) => s.kind === "setter").sort((a, b) => a.setter!.index - b.setter!.index);
      await openEditor(page);
      await page.getByTestId("editor-mode-field").click();
      const course = await pickCourse(page);
      const panel = page.getByTestId("map-panel");
      await expect(panel).toHaveAttribute("data-highlight-course", course);
      const drawnControls = async () => (await sites(page)).filter((x) => x.type === "Control").map((x) => Number(x.id)).sort((a, b) => a - b);
      await expect.poll(async () => (await drawnControls()).length, { timeout: 15000 }).toBeGreaterThan(0);
      const all = await drawnControls();
      await page.getByTestId("editor-field-setter-picker").selectOption(String(setters[0].seq));
      const only = page.getByTestId("editor-field-setter-only");
      await expect(only).toHaveAttribute("aria-pressed", "true");
      const mine = all.filter((id) => setters[0].setter!.controls.includes(id));
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.length).toBeLessThan(all.length);
      await expect.poll(drawnControls, { timeout: 15000 }).toEqual(mine);
      // The setter sheet's view: the course is not highlighted (no line, no leg taps).
      await expect(panel).not.toHaveAttribute("data-highlight-course", course);
      // Off: every control and the course again; kept over a reload.
      await only.click();
      await expect(only).toHaveAttribute("aria-pressed", "false");
      await expect.poll(drawnControls, { timeout: 15000 }).toEqual(all);
      await expect(panel).toHaveAttribute("data-highlight-course", course);
      await page.reload();
      await editorReady(page);
      await page.getByTestId("editor-mode-field").click();
      await page.getByTestId("editor-field-setter-picker").selectOption(String(setters[0].seq));
      await expect(page.getByTestId("editor-field-setter-only")).toHaveAttribute("aria-pressed", "false");
      await expect.poll(drawnControls, { timeout: 15000 }).toEqual(all);
      // None picked: no toggle.
      await page.getByTestId("editor-field-setter-picker").selectOption("");
      await expect(page.getByTestId("editor-field-setter-only")).toHaveCount(0);
    } finally {
      await page.evaluate(() => localStorage.removeItem("oxygen.editor.fieldSetterOnly")).catch(() => undefined);
      for (const s of (await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((m) => m.kind === "setter")) await trpcCall("courseMap.delete", { id: s.seq });
    }
  });

  test("a selected control: ✕ clears it; the app's Back clears it first, then lets the app go back", async ({ page }) => {
    await openEditor(page);
    await page.getByTestId("editor-mode-field").click();
    const course = await pickCourse(page);
    const back = () => page.evaluate(() => (window as unknown as { oxygenBack: () => boolean }).oxygenBack());
    const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').first();
    await row.locator("button").first().click();
    await expect(page.getByTestId("editor-field-selection")).toBeVisible({ timeout: 15000 });
    await page.getByTestId("editor-field-selection-close").click();
    await expect(page.getByTestId("editor-field-selection")).toHaveCount(0);
    // The app calls window.oxygenBack() on its Back button: true while there is a selection to clear.
    await row.locator("button").first().click();
    await expect(page.getByTestId("editor-field-selection")).toBeVisible();
    expect(await back()).toBe(true);
    await expect(page.getByTestId("editor-field-selection")).toHaveCount(0);
    // Two presses before a render: the second takes nothing more, the course stays.
    await row.locator("button").first().click();
    await expect(page.getByTestId("editor-field-selection")).toBeVisible();
    expect(await page.evaluate(() => { const w = window as unknown as { oxygenBack: () => boolean }; return [w.oxygenBack(), w.oxygenBack()]; })).toEqual([true, true]);
    await expect(page.getByTestId("editor-field-selection")).toHaveCount(0);
    expect(await back()).toBe(false);
    await expect(page.getByTestId("editor-course-picker").locator("option:checked")).toHaveText(course);
  });
});

// Field tasks (docs/course-editor.md §9 "Field tasks"; slice L): putting controls out and collecting them, by
// tap and by GPS, online and offline.
test.describe("Field tasks: Place and Collect (docs/course-editor.md §9 \"Field tasks\")", () => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the browser type is the project's
  const { defaultBrowserType: _, ...desktop } = devices["Desktop Chrome"];
  test.use(desktop);

  type MarkState = { controlId: number; out: unknown; collected: unknown };
  const marksOf = async () => (await trpcCall<{ controls: MarkState[] }>("fieldMark.list", undefined, false)).controls;
  /** Clears every mark the event has (the next test starts from none). */
  async function clearMarks() {
    for (const m of await marksOf()) {
      for (const mark of ["out", "collected"] as const) {
        if (m[mark]) await cleanup("fieldMark.set", { id: crypto.randomUUID(), controlId: m.controlId, mark, on: false, at: new Date().toISOString(), via: "tap" });
      }
    }
  }

  /** A fake GPS: a fix every second, at a fresh time, from where `window.__fakeFix` puts it (Playwright's does not repeat). */
  async function fakeGps(page: Page) {
    await page.addInitScript(() => {
      type Fix = { lat: number; lng: number; accuracy: number } | null;
      const watchers = new Map<number, PositionCallback>();
      let next = 1;
      let fix: Fix = null;
      const emit = () => {
        if (!fix) return;
        const pos = { coords: { latitude: fix.lat, longitude: fix.lng, accuracy: fix.accuracy, speed: 0, altitude: null, altitudeAccuracy: null, heading: null }, timestamp: Date.now() } as unknown as GeolocationPosition;
        for (const ok of watchers.values()) ok(pos);
      };
      setInterval(emit, 1000);
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: {
          watchPosition: (ok: PositionCallback) => { const id = next++; watchers.set(id, ok); setTimeout(emit, 50); return id; },
          clearWatch: (id: number) => { watchers.delete(id); },
          getCurrentPosition: (ok: PositionCallback) => { if (fix) setTimeout(emit, 0); watchers.set(-1, (p) => { watchers.delete(-1); ok(p); }); },
        },
      });
      (window as unknown as { __fakeFix: (f: Fix) => void }).__fakeFix = (f) => { fix = f; emit(); };
    });
  }

  /** The WGS 84 of a control: select its row (the view centres on it) and read the viewer's centre. */
  async function latLngOf(page: Page, id: number): Promise<{ lat: number; lng: number }> {
    const s = (await sites(page)).find((x) => Number(x.id) === id)!;
    await page.locator(`[data-testid="editor-field-row"][data-control-id="${id}"] button`).first().click();
    const viewer = page.getByTestId("map-viewer");
    await expect.poll(async () => Math.hypot(Number(await viewer.getAttribute("data-centre-x")) / 1000 - s.mm.x, Number(await viewer.getAttribute("data-centre-y")) / 1000 - s.mm.y), { timeout: 15000 }).toBeLessThan(0.05);
    return { lat: Number(await viewer.getAttribute("data-center-lat")), lng: Number(await viewer.getAttribute("data-center-lng")) };
  }

  test("Place and Collect by tap: the toggle, the count and the Next line follow the task; one undo; kept over a reload", async ({ page }) => {
    await clearMarks();
    try {
      await openEditor(page);
      await page.getByTestId("editor-mode-field").click();
      await pickCourse(page);
      await expect(page.getByTestId("editor-field-task")).toHaveAttribute("data-task", "check");
      await page.getByTestId("editor-field-task-out").click();
      await expect(page.getByTestId("editor-field-task")).toHaveAttribute("data-task", "out");
      const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').first();
      const id = Number(await row.getAttribute("data-control-id"));
      const count = await page.locator('[data-testid="editor-field-row"][data-kind="control"]').count();
      // Nothing out yet: Next names the first control (no fix: list order).
      await expect(page.getByTestId("editor-field-next")).toHaveAttribute("data-control-id", String(id));
      await row.getByTestId("editor-field-check").click();
      await expect(row).toHaveAttribute("data-out", "true", { timeout: 15000 });
      await expect(row).toHaveAttribute("data-checked", "false");
      await expect(page.getByTestId("editor-field-next")).not.toHaveAttribute("data-control-id", String(id));
      await expect(page.getByTestId("editor-field-list-kpi")).toHaveText(`1/${count} placed`);
      await expect.poll(async () => (await marksOf()).find((m) => m.controlId === id)?.out ?? null, { timeout: 15000 }).not.toBeNull();
      // One undo entry: back to not out, on the server too.
      await page.keyboard.press("Control+z");
      await expect(row).toHaveAttribute("data-out", "false", { timeout: 15000 });
      await expect.poll(async () => (await marksOf()).find((m) => m.controlId === id)?.out ?? null, { timeout: 15000 }).toBeNull();
      await row.getByTestId("editor-field-check").click();
      await expect(row).toHaveAttribute("data-out", "true", { timeout: 15000 });
      // Collect: the toggle is the collected state; the put-out shows as a sign.
      await page.getByTestId("editor-field-task-collected").click();
      await expect(row.getByTestId("editor-field-check")).toHaveAttribute("aria-pressed", "false");
      await expect(row.getByTestId("editor-field-row-marks")).toBeVisible();
      await row.getByTestId("editor-field-check").click();
      await expect(row).toHaveAttribute("data-collected", "true", { timeout: 15000 });
      // The task (this browser's) and the marks (the server's) survive a reload.
      await page.reload();
      await editorReady(page);
      await page.getByTestId("editor-mode-field").click();
      await pickCourse(page);
      await expect(page.getByTestId("editor-field-task")).toHaveAttribute("data-task", "collected");
      const again = page.locator(`[data-testid="editor-field-row"][data-control-id="${id}"]`).first();
      await expect(again).toHaveAttribute("data-out", "true", { timeout: 15000 });
      await expect(again).toHaveAttribute("data-collected", "true");
    } finally {
      await clearMarks();
      await page.evaluate(() => localStorage.removeItem("oxygen.editor.fieldTask")).catch(() => undefined);
    }
  });

  test("Place by GPS: standing at a control marks it out at once; undone, it is not marked again while standing there", async ({ page }) => {
    await clearMarks();
    await fakeGps(page);
    try {
      await openEditor(page);
      await page.getByTestId("editor-mode-field").click();
      await pickCourse(page);
      const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').nth(1);
      const id = Number(await row.getAttribute("data-control-id"));
      const at = await latLngOf(page, id);
      await page.getByTestId("editor-field-task-out").click();
      await page.evaluate((f) => (window as unknown as { __fakeFix: (x: unknown) => void }).__fakeFix(f), { ...at, accuracy: 4 });
      await expect(page.getByTestId("editor-field-fix")).toHaveAttribute("data-state", "fix", { timeout: 15000 });
      await expect(row).toHaveAttribute("data-distance-m", "0", { timeout: 15000 });
      // Standing at it, the card names it large with its distance (§9 "At a control").
      const here = page.getByTestId("editor-field-here");
      await expect(here).toHaveAttribute("data-control-id", String(id), { timeout: 15000 });
      await expect(here.getByTestId("editor-field-here-distance")).toHaveText("0 m");
      // Three fixes over five seconds at the control.
      await expect(row).toHaveAttribute("data-out", "true", { timeout: 20000 });
      // Marked, it is still named, now as placed.
      await expect(here).toHaveAttribute("data-done", "true", { timeout: 15000 });
      await expect(here).toContainText("Placed ✓");
      const stored = await marksOf();
      expect(stored.find((m) => m.controlId === id)?.out).toMatchObject({ via: "gps" });
      // Undone while standing there: it stays not out.
      await row.getByTestId("editor-field-check").click();
      await expect(row).toHaveAttribute("data-out", "false", { timeout: 15000 });
      await page.waitForTimeout(7000);
      await expect(row).toHaveAttribute("data-out", "false");
      // A weak fix is said so, and marks nothing.
      await page.evaluate((f) => (window as unknown as { __fakeFix: (x: unknown) => void }).__fakeFix(f), { ...at, accuracy: 40 });
      await expect(page.getByTestId("editor-field-fix")).toHaveAttribute("data-auto", "weak", { timeout: 15000 });
      // Walking out of its circle (≈ 110 m north): the card lets go of it.
      await page.evaluate((f) => (window as unknown as { __fakeFix: (x: unknown) => void }).__fakeFix(f), { lat: at.lat + 0.001, lng: at.lng, accuracy: 4 });
      await expect(page.getByTestId("editor-field-here")).toHaveCount(0, { timeout: 15000 });
    } finally {
      await clearMarks();
      await page.evaluate(() => localStorage.removeItem("oxygen.editor.fieldTask")).catch(() => undefined);
    }
  });

  test("in the Oxygen app: placing takes the app's GPS, marks with the page hidden, fills a gap from the app's buffer (docs/system/android-app.md)", async ({ page }) => {
    await clearMarks();
    // A fake app bridge: records what the page posts, answers a drain from `__appBuffer`.
    await page.addInitScript(() => {
      type Msg = Record<string, unknown>;
      const listeners = new Set<(e: { data: unknown }) => void>();
      const w = window as unknown as { __appPosted: Msg[]; __appBuffer: Msg[]; __appSend: (m: Msg) => void; oxygenNative: unknown };
      w.__appPosted = [];
      w.__appBuffer = [];
      w.__appSend = (m) => listeners.forEach((f) => f({ data: JSON.stringify({ v: 1, ...m }) }));
      w.oxygenNative = {
        postMessage: (d: string) => {
          const m = JSON.parse(d) as Msg;
          w.__appPosted.push(m);
          if (m.type === "gps.drain") {
            const fixes = w.__appBuffer.filter((f) => (f.seq as number) > (m.after as number));
            setTimeout(() => w.__appSend({ type: "gps.fixes", after: m.after, fixes }), 20);
          }
        },
        addEventListener: (_t: string, f: (e: { data: unknown }) => void) => listeners.add(f),
        removeEventListener: (_t: string, f: (e: { data: unknown }) => void) => listeners.delete(f),
      };
    });
    const posted = () => page.evaluate(() => (window as unknown as { __appPosted: { type: string; after?: number }[] }).__appPosted);
    try {
      await openEditor(page);
      await page.getByTestId("editor-mode-field").click();
      await pickCourse(page);
      const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').nth(1);
      const id = Number(await row.getAttribute("data-control-id"));
      const at = await latLngOf(page, id);
      // Checking stays on the page's GPS; placing starts the app's.
      expect((await posted()).some((m) => m.type === "gps.start")).toBe(false);
      await expect(page.getByTestId("editor-field-fix")).not.toHaveAttribute("data-screen", "app");
      await page.getByTestId("editor-field-task-out").click();
      await expect.poll(async () => (await posted()).some((m) => m.type === "gps.start"), { timeout: 15000 }).toBe(true);
      await expect(page.getByTestId("editor-field-fix")).toHaveAttribute("data-screen", "app");
      // The screen goes off.
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      // Five fixes at the control over eight seconds; the page gets the first and the last, the rest by a drain.
      const t0 = Date.now() - 10_000;
      const fixes = [1, 2, 3, 4, 5].map((seq) => ({ seq, lat: at.lat, lng: at.lng, accuracy: 4, timestamp: t0 + (seq - 1) * 2_000, speed: 0 }));
      await page.evaluate((all) => {
        const w = window as unknown as { __appBuffer: unknown[]; __appSend: (m: unknown) => void };
        w.__appBuffer = all;
        w.__appSend({ type: "gps.fix", fix: all[0] });
        w.__appSend({ type: "gps.fix", fix: all[4] });
      }, fixes);
      // The start's own drain (after 0, every fix the app holds), then the gap's (after 1).
      await expect.poll(async () => (await posted()).filter((m) => m.type === "gps.drain").map((m) => m.after), { timeout: 15000 }).toContain(1);
      await expect(row).toHaveAttribute("data-out", "true", { timeout: 15000 });
      // Marked by the fourth fix (three in a row over at least five seconds), at that fix's own time.
      await expect.poll(async () => (await marksOf()).find((m) => m.controlId === id)?.out ?? null, { timeout: 15000 }).toMatchObject({ via: "gps", at: new Date(fixes[3].timestamp).toISOString() });
      // The app buzzes and beeps; its notification names the control at hand (`gps.note`).
      expect((await posted()).some((m) => m.type === "signal.mark")).toBe(true);
      await expect.poll(async () => (await posted() as { type: string; text?: string }[]).filter((m) => m.type === "gps.note").map((m) => m.text).pop(), { timeout: 15000 }).toMatch(/^At \S+ · 0 m · Placed ✓$/);
      // Back to checking: the app's GPS is stopped.
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.getByTestId("editor-field-task-check").click();
      await expect.poll(async () => (await posted()).some((m) => m.type === "gps.stop"), { timeout: 15000 }).toBe(true);
    } finally {
      await clearMarks();
      await page.evaluate(() => localStorage.removeItem("oxygen.editor.fieldTask")).catch(() => undefined);
    }
  });

  test("in the Oxygen app: a reload takes up the running GPS only, Start GPS and Place start it, Back asks twice (review 2026-12-13)", async ({ page }) => {
    await clearMarks();
    // A fake app: answers a start (`resume` only while its GPS runs) and a drain from `__appBuffer`.
    await page.addInitScript(() => {
      type Msg = Record<string, unknown>;
      const listeners = new Set<(e: { data: unknown }) => void>();
      const w = window as unknown as { __appPosted: Msg[]; __appBuffer: Msg[]; __appRunning: boolean; __appSend: (m: Msg) => void; oxygenNative: unknown };
      w.__appPosted = [];
      w.__appBuffer = [];
      w.__appRunning = sessionStorage.getItem("fakeAppRunning") === "1";
      w.__appSend = (m) => listeners.forEach((f) => f({ data: JSON.stringify({ v: 1, ...m }) }));
      w.oxygenNative = {
        postMessage: (d: string) => {
          const m = JSON.parse(d) as Msg;
          w.__appPosted.push(m);
          if (m.type === "gps.start") {
            if (!m.resume) w.__appRunning = true;
            setTimeout(() => w.__appSend({ type: "gps.state", running: w.__appRunning }), 10);
          }
          if (m.type === "gps.stop") w.__appRunning = false;
          if (m.type === "gps.drain") {
            const fixes = w.__appBuffer.filter((f) => (f.seq as number) > (m.after as number));
            setTimeout(() => w.__appSend({ type: "gps.fixes", after: m.after, fixes }), 20);
          }
        },
        addEventListener: (_t: string, f: (e: { data: unknown }) => void) => listeners.add(f),
        removeEventListener: (_t: string, f: (e: { data: unknown }) => void) => listeners.delete(f),
      };
    });
    type Posted = { type: string; resume?: boolean; after?: number };
    const posted = () => page.evaluate(() => (window as unknown as { __appPosted: Posted[] }).__appPosted);
    const starts = async () => (await posted()).filter((m) => m.type === "gps.start");
    try {
      await openEditor(page);
      await page.getByTestId("editor-mode-field").click();
      await pickCourse(page);
      await page.getByTestId("editor-field-task-out").click();
      await expect.poll(async () => (await starts()).at(-1), { timeout: 15000 }).toEqual({ type: "gps.start", v: 1 });
      await expect(page.getByTestId("editor-field-fix")).toHaveAttribute("data-screen", "app");

      // The app stops its GPS by itself (a timeout): Start GPS shows; a tap on Place, the task already picked, starts it.
      await page.evaluate(() => { const w = window as unknown as { __appRunning: boolean; __appSend: (m: unknown) => void }; w.__appRunning = false; w.__appSend({ type: "gps.state", running: false }); });
      await expect(page.getByTestId("editor-field-gps-off").first()).toBeVisible({ timeout: 15000 });
      const before = (await starts()).length;
      await page.getByTestId("editor-field-task-out").click();
      await expect.poll(async () => (await starts()).length, { timeout: 15000 }).toBe(before + 1);
      await expect(page.getByTestId("editor-field-gps-off")).toHaveCount(0, { timeout: 15000 });

      // Back with nothing selected: the first only warns (the GPS runs), the second within 3 s leaves.
      expect(await page.evaluate(() => (window as unknown as { oxygenBack: () => boolean }).oxygenBack())).toBe(true);
      await expect(page.getByTestId("editor-field-back-hint").first()).toBeVisible();
      expect(await page.evaluate(() => (window as unknown as { oxygenBack: () => boolean }).oxygenBack())).toBe(false);

      // A reload with Place kept and the app's GPS stopped: the page only asks to take it up, and offers Start GPS.
      await page.evaluate(() => sessionStorage.setItem("fakeAppRunning", "0"));
      await page.reload();
      await expect.poll(async () => (await starts()).at(0), { timeout: 20000 }).toMatchObject({ type: "gps.start", resume: true });
      await expect(page.getByTestId("editor-field-gps-off").first()).toBeVisible({ timeout: 15000 });
      await page.getByTestId("editor-field-gps-start").first().click();
      await expect.poll(async () => (await starts()).at(-1), { timeout: 15000 }).toEqual({ type: "gps.start", v: 1 });

      // A reload while the app's GPS runs: taken up, and the fixes the app took meanwhile are judged (drain from 0).
      const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').nth(1);
      const id = Number(await row.getAttribute("data-control-id"));
      const at = await latLngOf(page, id);
      await page.evaluate(() => sessionStorage.setItem("fakeAppRunning", "1"));
      // Fixes taken after the previous test's clean-up (a mark is resolved by its time: an older one loses to it).
      const t0 = Date.now() - 12_000;
      await page.addInitScript((all) => { (window as unknown as { __appBuffer: unknown[] }).__appBuffer = all; },
        [1, 2, 3, 4, 5].map((seq) => ({ seq, lat: at.lat, lng: at.lng, accuracy: 4, timestamp: t0 + (seq - 1) * 2_000, speed: 0 })));
      await page.reload();
      await expect.poll(async () => (await starts()).at(0), { timeout: 20000 }).toMatchObject({ type: "gps.start", resume: true });
      await expect.poll(async () => (await posted()).some((m) => m.type === "gps.drain" && m.after === 0), { timeout: 15000 }).toBe(true);
      await expect(page.locator(`[data-testid="editor-field-row"][data-control-id="${id}"]`).first()).toHaveAttribute("data-out", "true", { timeout: 20000 });
      await expect(page.getByTestId("editor-field-gps-off")).toHaveCount(0);
    } finally {
      await clearMarks();
      await page.evaluate(() => { localStorage.removeItem("oxygen.editor.fieldTask"); sessionStorage.removeItem("fakeAppRunning"); }).catch(() => undefined);
    }
  });

  test("in the Oxygen app 0.2: the app marks by itself; the page hands it the controls, shows its marks and sends none (docs/system/android-app.md \"Marking in the app\")", async ({ page }) => {
    await clearMarks();
    // A fake app 0.2: runs its GPS on a start, answers the targets with its state (`__appMarks`, deciding).
    await page.addInitScript(() => {
      type Msg = Record<string, unknown>;
      const listeners = new Set<(e: { data: unknown }) => void>();
      const w = window as unknown as { __appPosted: Msg[]; __appMarks: Msg[]; __appAuth: string | null; __appSend: (m: Msg) => void; __appState: () => void; oxygenNative: unknown };
      w.__appPosted = [];
      w.__appMarks = [];
      w.__appAuth = null;
      let rev = 0;
      let task: unknown = null;
      w.__appSend = (m) => listeners.forEach((f) => f({ data: JSON.stringify({ v: 1, ...m }) }));
      w.__appState = () => w.__appSend({ type: "mark.state", rev, deciding: task !== null, auth: w.__appAuth, marks: w.__appMarks });
      w.oxygenNative = {
        postMessage: (d: string) => {
          const m = JSON.parse(d) as Msg;
          w.__appPosted.push(m);
          if (m.type === "gps.start") setTimeout(() => w.__appSend({ type: "gps.state", running: true }), 10);
          if (m.type === "gps.drain") setTimeout(() => w.__appSend({ type: "gps.fixes", after: m.after, fixes: [] }), 20);
          if (m.type === "mark.targets") { rev = m.rev as number; task = m.task; setTimeout(w.__appState, 10); }
        },
        addEventListener: (_t: string, f: (e: { data: unknown }) => void) => listeners.add(f),
        removeEventListener: (_t: string, f: (e: { data: unknown }) => void) => listeners.delete(f),
      };
    });
    type Target = { id: number; code: string; lat: number; lng: number; done: boolean };
    type Posted = { type: string; task?: string | null; seen?: number; controls?: Target[] };
    const posted = () => page.evaluate(() => (window as unknown as { __appPosted: Posted[] }).__appPosted);
    const lastTargets = async () => (await posted()).filter((m) => m.type === "mark.targets").at(-1) ?? null;
    const pageSets: string[] = [];
    page.on("request", (r) => { if (r.url().includes("fieldMark.set")) pageSets.push(r.url()); });
    try {
      await openEditor(page);
      await page.getByTestId("editor-mode-field").click();
      await pickCourse(page);
      const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').nth(1);
      const id = Number(await row.getAttribute("data-control-id"));
      const at = await latLngOf(page, id);
      await page.getByTestId("editor-field-task-out").click();
      // The app gets the task's controls, with their places and whether they are out.
      await expect.poll(async () => (await lastTargets())?.task ?? null, { timeout: 15000 }).toBe("out");
      const target = (await lastTargets())!.controls!.find((c) => c.id === id)!;
      expect(target.done).toBe(false);
      expect(Math.abs(target.lat - at.lat)).toBeLessThan(1e-5);
      expect(Math.abs(target.lng - at.lng)).toBeLessThan(1e-5);

      // Standing at the control with the app deciding: the page marks nothing and signals nothing.
      const t0 = Date.now() - 10_000;
      await page.evaluate((all) => { const w = window as unknown as { __appSend: (m: unknown) => void }; for (const fix of all) w.__appSend({ type: "gps.fix", fix }); },
        [1, 2, 3, 4, 5].map((seq) => ({ seq, lat: at.lat, lng: at.lng, accuracy: 4, timestamp: t0 + (seq - 1) * 2_000, speed: 0 })));
      await expect(row).toHaveAttribute("data-distance-m", "0", { timeout: 15000 });
      await page.waitForTimeout(3000);
      await expect(row).toHaveAttribute("data-out", "false");
      expect((await posted()).some((m) => m.type === "signal.mark")).toBe(false);
      expect(pageSets).toEqual([]);

      // The app marks it: shown at once (pending), with a "not sent" note for the app's notification.
      const opId = crypto.randomUUID();
      const markAt = t0 + 6_000;
      const mark = { n: 1, opId, event: nameId, controlId: id, mark: "out", at: markAt, fix: { lat: at.lat, lng: at.lng, accuracyM: 4, distanceM: 0 }, status: "pending", error: null };
      await page.evaluate((m) => { const w = window as unknown as { __appMarks: unknown[]; __appState: () => void }; w.__appMarks = [m]; w.__appState(); }, mark);
      await expect(row).toHaveAttribute("data-out", "true", { timeout: 15000 });
      // The page tells the app it has seen mark 1, and the control is done.
      await expect.poll(async () => { const t = await lastTargets(); return [t?.seen, t?.controls?.find((c) => c.id === id)?.done]; }, { timeout: 15000 }).toEqual([1, true]);
      await expect.poll(async () => (await posted() as { type: string; text?: string }[]).filter((m) => m.type === "gps.note").map((m) => m.text).pop(), { timeout: 15000 }).toMatch(/1 mark not sent/);

      // The app sends it itself: the same request the app makes (a plain tRPC POST with the event header), then says so.
      await trpcCall("fieldMark.set", { id: opId, controlId: id, mark: "out", on: true, at: new Date(markAt).toISOString(), via: "gps", fix: mark.fix });
      await page.evaluate((m) => { const w = window as unknown as { __appMarks: unknown[]; __appState: () => void }; w.__appMarks = [{ ...m, status: "sent" }]; w.__appState(); }, mark);
      await expect.poll(async () => (await marksOf()).find((m) => m.controlId === id)?.out ?? null, { timeout: 15000 }).toMatchObject({ via: "gps", at: new Date(markAt).toISOString() });
      await expect(row).toHaveAttribute("data-out", "true");
      // The page never told the app it had seen mark 1 while its rows did not show the control placed (the app would
      // then trust the page's "not done" and could mark it again).
      await page.waitForTimeout(1000);
      expect((await posted()).filter((m) => m.type === "mark.targets" && (m.seen ?? 0) >= 1 && m.controls?.find((c) => c.id === id)?.done === false)).toEqual([]);
      // An undo by hand holds, though the app still lists its mark.
      await row.getByTestId("editor-field-check").click();
      await expect(row).toHaveAttribute("data-out", "false", { timeout: 15000 });
      await page.evaluate(() => (window as unknown as { __appState: () => void }).__appState());
      await page.waitForTimeout(2000);
      await expect(row).toHaveAttribute("data-out", "false");
      await expect.poll(async () => (await marksOf()).find((m) => m.controlId === id)?.out ?? null, { timeout: 15000 }).toBeNull();
      expect(pageSets).toHaveLength(1); // the undo, the page's own write
      pageSets.length = 0;
      // A replay of the app's send inserts nothing new (its id).
      await trpcCall("fieldMark.set", { id: opId, controlId: id, mark: "out", on: true, at: new Date(markAt).toISOString(), via: "gps", fix: mark.fix });
      expect(pageSets).toEqual([]);

      // The sign-in ran out for the app with a mark waiting: the page says to sign in again.
      await page.evaluate((m) => { const w = window as unknown as { __appMarks: unknown[]; __appAuth: string; __appState: () => void }; w.__appAuth = "expired"; w.__appMarks = [{ ...m, n: 2, opId: crypto.randomUUID(), controlId: m.controlId }]; w.__appState(); }, mark);
      await expect.poll(async () => (await posted() as { type: string; text?: string }[]).filter((m) => m.type === "gps.note").map((m) => m.text).pop(), { timeout: 15000 }).toMatch(/Sign in again to send 1 mark/);

      // Back to checking: the app's targets are taken away.
      await page.getByTestId("editor-field-task-check").click();
      await expect.poll(async () => { const t = await lastTargets(); return t ? t.task : "none"; }, { timeout: 15000 }).toBeNull();
    } finally {
      await clearMarks();
      await page.evaluate(() => localStorage.removeItem("oxygen.editor.fieldTask")).catch(() => undefined);
    }
  });

  test("a setter map's list: Place counts its controls; a refused tap is taken back", async ({ page }) => {
    type Listed = { seq: number; kind: string; setter: { index: number; controls: number[] } | null };
    await clearMarks();
    await trpcCall("layout.setterMaps", { groups: 2 });
    try {
      const [first] = (await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((s) => s.kind === "setter").sort((a, b) => a.setter!.index - b.setter!.index);
      await openEditor(page);
      await page.getByTestId("editor-mode-field").click();
      await page.getByTestId("editor-field-task-out").click();
      await page.getByTestId("editor-field-setter-picker").selectOption(String(first.seq));
      // The setter's sites (start and finish among them); the count is of its controls.
      await expect(page.getByTestId("editor-field-list").getByTestId("editor-field-row")).toHaveCount(first.setter!.controls.length, { timeout: 15000 });
      const rows = page.getByTestId("editor-field-list").locator('[data-testid="editor-field-row"][data-kind="control"]');
      const n = await rows.count();
      const kpi = page.getByTestId("editor-field-setter-kpi");
      await expect(kpi).toHaveText(`Setter 1 · 0/${n} placed`);
      await expect(kpi).toHaveAttribute("data-task", "out");
      await rows.first().getByTestId("editor-field-check").click();
      await expect(kpi).toHaveText(`Setter 1 · 1/${n} placed`, { timeout: 15000 });
      // The server refuses the next tap: shown at once, then taken back (only that control).
      const refuse = (route: Route) => {
        if (route.request().method() !== "POST" || !procedures(route.request().url()).includes("fieldMark.set")) return route.continue();
        const error = { error: { message: "Missing capability courses.review", code: -32003, data: { code: "FORBIDDEN", httpStatus: 403, path: "fieldMark.set" } } };
        const batch = new URL(route.request().url()).searchParams.has("batch");
        return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify(batch ? [error] : error) });
      };
      await page.route("**/trpc/**", refuse);
      const second = rows.nth(1);
      await second.getByTestId("editor-field-check").click();
      await expect(second).toHaveAttribute("data-out", "false", { timeout: 15000 });
      await expect(rows.first()).toHaveAttribute("data-out", "true");
      await expect(kpi).toHaveText(`Setter 1 · 1/${n} placed`);
      await page.unroute("**/trpc/**", refuse);
    } finally {
      await clearMarks();
      for (const s of (await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((m) => m.kind === "setter")) await trpcCall("courseMap.delete", { id: s.seq });
      await page.evaluate(() => localStorage.removeItem("oxygen.editor.fieldTask")).catch(() => undefined);
    }
  });

  test("offline: a mark is kept, shown at once and sent on reconnect", async ({ page, context }) => {
    await clearMarks();
    try {
      await openEditor(page);
      await page.getByTestId("editor-mode-field").click();
      await pickCourse(page);
      await page.getByTestId("editor-field-task-out").click();
      const row = page.locator('[data-testid="editor-field-row"][data-kind="control"]').first();
      const id = Number(await row.getAttribute("data-control-id"));
      await context.setOffline(true);
      const notice = page.getByTestId("editor-field-offline");
      await expect(notice).toBeVisible();
      await row.getByTestId("editor-field-check").click();
      await expect(row).toHaveAttribute("data-out", "true");
      await expect(notice).toHaveAttribute("data-pending", "1");
      expect((await marksOf()).find((m) => m.controlId === id)).toBeUndefined();
      await context.setOffline(false);
      await expect(notice).toHaveCount(0, { timeout: 30000 });
      await expect.poll(async () => (await marksOf()).find((m) => m.controlId === id)?.out ?? null, { timeout: 15000 }).not.toBeNull();
      await expect(row).toHaveAttribute("data-out", "true");
    } finally {
      await context.setOffline(false);
      await clearMarks();
      await page.evaluate(() => localStorage.removeItem("oxygen.editor.fieldTask")).catch(() => undefined);
    }
  });
});

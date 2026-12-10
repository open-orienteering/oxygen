/**
 * Field mode on a phone: the course setter in the forest with a GPS fix.
 */
import { expect, test, type Request } from "@playwright/test";
import { paperToPageOf, sites } from "../helpers/editor";
import { EVENT, mapDrawn, pickCourse, selectEvent, shot, showcaseGuards } from "./shot";

showcaseGuards();

test("field mode", async ({ page, context }) => {
  await selectEvent(page);
  await page.goto(`/${EVENT}/course-editor?mode=field`);
  await expect(page.getByTestId("editor-page")).toBeVisible({ timeout: 30_000 });
  await mapDrawn(page);
  await pickCourse(page);
  await expect(page.getByTestId("editor-field-row").first()).toBeAttached({ timeout: 30_000 });
  const viewer = page.getByTestId("map-viewer");
  const lat = Number(await viewer.getAttribute("data-center-lat"));
  const lng = Number(await viewer.getAttribute("data-center-lng"));
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: lat, longitude: lng, accuracy: 6 });
  await page.reload();
  await expect(page.getByTestId("editor-field-row").first()).toBeAttached({ timeout: 30_000 });
  await mapDrawn(page);
  await page.getByTestId("editor-sheet-handle").click();
  await page.waitForTimeout(800);
  // The open sheet covers the lower half of the map, where the demo's Showcase course lies: pan the map up with a
  // finger (a touch drag through the browser's own input, as on a phone), so the course is in the part left free.
  // A one-finger drag pans, but a touch that rests on a control or starts on a selected one moves it, and one that
  // starts on a leg does not pan (docs/course-editor.md §10): the drag starts clear of every control, and the shot
  // fails if the view did not move or if the drag sent a write.
  const box = (await viewer.boundingBox())!;
  const toPx = await paperToPageOf(page);
  const taken = (await sites(page)).map((s) => toPx(s.mm));
  // The point of the map's free part that is farthest from every control.
  let start = { x: 0, y: 0, d: 0 };
  for (let fx = 0.15; fx <= 0.75; fx += 0.05) {
    // The lower part of what the sheet leaves free, so the finger has room to travel up inside the page.
    for (let fy = 0.4; fy <= 0.54; fy += 0.02) {
      const at = { x: box.x + box.width * fx, y: box.y + box.height * fy };
      const d = Math.min(...taken.map((p) => Math.hypot(p.x - at.x, p.y - at.y)));
      if (d > start.d) start = { ...at, d };
    }
  }
  if (start.d < 30) throw new Error("no place clear of every control to start the pan from");
  const { x, y: y0 } = start;
  const writes: string[] = [];
  const onRequest = (req: Request) => {
    const procs = decodeURIComponent(new URL(req.url()).pathname.split("/trpc/")[1] ?? "");
    if (req.method() !== "GET" && procs && !procs.split(",").every((p) => p === "course.presence")) writes.push(procs);
  };
  page.on("request", onRequest);
  const cdp = await context.newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const centreBefore = await viewer.getAttribute("data-centre-y");
  const travel = Math.min(280, y0 - 10);
  await touch("touchStart", y0);
  for (let i = 1; i <= 14; i++) {
    await touch("touchMove", y0 - (travel * i) / 14);
    await page.waitForTimeout(30);
  }
  await touch("touchEnd", 0);
  await page.waitForTimeout(1500);
  page.off("request", onRequest);
  expect(writes, "the pan wrote nothing to the event").toEqual([]);
  expect(await viewer.getAttribute("data-centre-y"), "the drag panned the map (it did not start on a leg)").not.toBe(centreBefore);
  await mapDrawn(page);
  await page.waitForTimeout(500);
  await shot(page, "field-mode");
});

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
  // A drag that starts on a control would move the control, so it starts clear of every one, and the shot fails
  // if the drag sent a write.
  const box = (await viewer.boundingBox())!;
  const toPx = await paperToPageOf(page);
  const taken = (await sites(page)).map((s) => toPx(s.mm));
  // The point of the map's free part that is farthest from every control.
  let start = { x: 0, y: 0, d: 0 };
  for (let fx = 0.15; fx <= 0.75; fx += 0.05) {
    for (let fy = 0.2; fy <= 0.5; fy += 0.03) {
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
  await touch("touchStart", y0);
  for (let i = 1; i <= 14; i++) {
    await touch("touchMove", y0 - i * 20);
    await page.waitForTimeout(30);
  }
  await touch("touchEnd", 0);
  await page.waitForTimeout(1500);
  page.off("request", onRequest);
  expect(writes, "the pan wrote nothing to the event").toEqual([]);
  await mapDrawn(page);
  await page.waitForTimeout(500);
  await shot(page, "field-mode");
});

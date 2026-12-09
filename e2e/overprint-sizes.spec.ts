/**
 * The event's overprint sizes (slice K, K13; docs/course-layout.md §10): one setting in the event's settings,
 * drawn by Course mode's canvas, Layout mode and print alike; Layout mode has no size fields of its own, and a
 * map on a template with sizes of its own keeps them.
 *
 * The competition is reseeded once per file; each test puts the setting back to the IOF sizes in `finally`.
 */
import { expect, test, type Page, type Route } from "@playwright/test";
import { reseed } from "./helpers/reseed";
import { cleanup, editorReady, nameIdOf, openEditor, select, toolShapes, trpcCall } from "./helpers/editor";
import { desktopOnly, entryOfSheet, rootCourses, twoControlCourse } from "./helpers/course-editor-spec";
import { trpcProcedures, waitForTrpc } from "./helpers/trpc";

test.beforeAll(reseed);

const IOF = { circle: 1, line: 1, number: 1 };
const frame = { x: 8, y: 8, width: 194, height: 281 };
const settingsOf = (circleRadiusMm: number) => ({
  printMarginMm: 3, mapFrame: frame, description: { visible: false, x: 150, y: 12, cellSizeMm: 6 },
  appearance: { purple: "#a626ff", circleRadiusMm, lineWidthMm: 0.35, numberHeightMm: 4 },
});
const templateOf = (name: string, circleRadiusMm: number) =>
  trpcCall<{ seq: number }>("mapTemplate.create", { name: `${name} ${Date.now() % 100000}`, paper: "A4", orientation: "portrait", printScale: 10000, objects: [], settings: settingsOf(circleRadiusMm) });

/** The sizes the sheet's print job says (`maps=<seq>`). */
async function printedSizes(page: Page, nameId: string, sheet: number): Promise<unknown> {
  const res = await page.request.get(`/api/maps/${nameId}/print-job?maps=${sheet}`);
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { sheets: { course: { appearance: unknown } }[] }).sheets[0].course.appearance;
}

/** The sizes Layout mode draws for the shown map (the server's answer, mirrored on the hidden state span). */
const layoutSizes = async (page: Page) => JSON.parse((await page.getByTestId("editor-layout-state").getAttribute("data-overprint")) ?? "null") as unknown;

/** The control circle's radius in Course mode, paper mm: the gap tool's target on a control of the course. */
async function circleRadius(page: Page, code: string): Promise<number> {
  await select(page, code);
  await page.keyboard.press("g");
  await expect(page.getByTestId("editor-tool-layer").getByTestId("editor-gap-target")).toHaveAttribute("data-kind", "circle");
  const [target] = await toolShapes(page, "editor-gap-target");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  return Number(target.data.r);
}

async function openSetting(page: Page, nameId: string): Promise<void> {
  await page.goto(`/${nameId}/event`);
  await expect(page.getByTestId("event-map-print")).toBeVisible({ timeout: 30_000 });
}

test.describe("K13: the event's overprint sizes", () => {
  desktopOnly();

  test("set once for the event: closed and at IOF first; a value is saved, survives a reload, and is what Course mode, Layout mode and print draw; back to IOF", async ({ page }) => {
    test.setTimeout(180_000);
    const { name, a } = await twoControlCourse(page, "K13");
    const nameId = nameIdOf(page);
    const course = (await rootCourses()).find((c) => c.name === name)!;
    const template = await templateOf("K13 plain", 2.5);
    const sheet = (await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: template.seq, overrides: {}, objects: [], name: "K13 sheet" })).seq;
    try {
      const before = await circleRadius(page, a.code);
      expect(await printedSizes(page, nameId, sheet)).toEqual(IOF);

      // The setting: one section, closed, saying IOF; its explanation behind the info button.
      await openSetting(page, nameId);
      await expect(page.getByTestId("event-overprint-summary")).toHaveText("IOF standard");
      await expect(page.getByTestId("event-overprint-toggle")).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByTestId("event-overprint")).toHaveCount(0);
      await expect(page.getByTestId("event-overprint-info")).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByTestId("event-overprint-info-text")).toHaveCount(0);
      await page.getByTestId("event-overprint-toggle").click();
      await expect(page.getByTestId("event-overprint-circle")).toHaveValue("100");
      await expect(page.getByTestId("event-overprint-save")).toBeDisabled();
      await expect(page.getByTestId("event-overprint-reset")).toBeDisabled();

      // Out of bounds is not saved.
      await page.getByTestId("event-overprint-circle").fill("1000");
      await expect(page.getByTestId("event-overprint-invalid")).toBeVisible();
      await expect(page.getByTestId("event-overprint-save")).toBeDisabled();

      // 120 %: saved, shown in the closed line, kept over a reload.
      await page.getByTestId("event-overprint-circle").fill("120");
      const saved = waitForTrpc(page, "course.setOverprint");
      await page.getByTestId("event-overprint-save").click();
      await saved;
      await expect(page.getByTestId("event-overprint-summary")).toHaveText("Circle 120 %");
      expect((await trpcCall<{ overprint: unknown }>("course.getOverprint", undefined, false)).overprint).toEqual({ circle: 1.2 });
      await page.reload();
      await expect(page.getByTestId("event-overprint-summary")).toHaveText("Circle 120 %", { timeout: 30_000 });
      await page.getByTestId("event-overprint-toggle").click();
      await expect(page.getByTestId("event-overprint-circle")).toHaveValue("120");
      await expect(page.getByTestId("event-overprint-line")).toHaveValue("100");

      // Print, Layout mode and Course mode draw it.
      const want = { circle: 1.2, line: 1, number: 1 };
      expect(await printedSizes(page, nameId, sheet)).toEqual(want);
      await page.goto(`/${nameId}/course-editor?course=${course.id}&mode=layout&sheet=${sheet}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet), { timeout: 30_000 });
      expect(await layoutSizes(page)).toEqual(want);
      await expect(page.getByTestId("editor-layout-own-sizes")).toHaveCount(0);
      await page.goto(`/${nameId}/course-editor?course=${course.id}`);
      await editorReady(page);
      await expect.poll(() => circleRadius(page, a.code), { timeout: 30_000 }).toBeCloseTo(before * 1.2, 3);

      // Back to IOF from the setting.
      await openSetting(page, nameId);
      await page.getByTestId("event-overprint-toggle").click();
      const reset = waitForTrpc(page, "course.setOverprint");
      await page.getByTestId("event-overprint-reset").click();
      await reset;
      await expect(page.getByTestId("event-overprint-summary")).toHaveText("IOF standard");
      await expect(page.getByTestId("event-overprint-circle")).toHaveValue("100");
      expect(await printedSizes(page, nameId, sheet)).toEqual(IOF);
    } finally {
      await cleanup("course.setOverprint", { overprint: {} });
      await cleanup("courseMap.delete", { id: sheet });
      await cleanup("mapTemplate.delete", { id: template.seq });
    }
  });

  test("Layout mode has no size fields, on a map or in a template; Paper's info leads to the setting; a map on a template with sizes of its own says so and keeps them", async ({ page }) => {
    test.setTimeout(180_000);
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course] = await rootCourses();
    const plain = await templateOf("K13 plain", 2.5);
    const own = await templateOf("K13 own", 3);
    const made: number[] = [];
    try {
      const sheetOn = async (templateId: number, title: string) => {
        const row = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId, overrides: {}, objects: [], name: title });
        made.push(row.seq);
        return row.seq;
      };
      const plainSheet = await sheetOn(plain.seq, "K13 plain sheet");
      const ownSheet = await sheetOn(own.seq, "K13 own sheet");
      await trpcCall("course.setOverprint", { overprint: { circle: 2, line: 1.5 } });
      const FIELDS = ["editor-layout-circle", "editor-layout-line", "editor-layout-number", "editor-layout-purple"];
      const open = async (sheet: number) => {
        await page.goto(`/${nameId}/course-editor?course=${course.id}&mode=layout&sheet=${sheet}`);
        await editorReady(page);
        await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet), { timeout: 30_000 });
      };

      // A map on a plain template: the event's sizes, no field, no own-sizes line.
      await open(plainSheet);
      expect(await layoutSizes(page)).toEqual({ circle: 2, line: 1.5, number: 1 });
      for (const id of FIELDS) await expect(page.getByTestId(id), id).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-own-sizes")).toHaveCount(0);
      // Its template's view: none either.
      await page.getByTestId("editor-layout-edit-template").click();
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "template", { timeout: 30_000 });
      await expect(page.getByTestId("editor-layout-margin")).toHaveCount(1);
      for (const id of FIELDS) await expect(page.getByTestId(id), id).toHaveCount(0);

      // A map on a template with a 3 mm circle radius (120 %): it keeps its own sizes whole, on screen and in print.
      await open(ownSheet);
      await expect(page.getByTestId("editor-layout-own-sizes")).toContainText("circle 120 %");
      const kept = (await layoutSizes(page)) as { circle: number; line: number; number: number };
      expect(kept.circle).toBeCloseTo(1.2, 9);
      expect(kept).toMatchObject({ line: 1, number: 1 });
      expect(await printedSizes(page, nameId, ownSheet)).toEqual(kept);
      expect(await printedSizes(page, nameId, plainSheet)).toEqual({ circle: 2, line: 1.5, number: 1 });

      // Paper's info button leads to the setting, which opens.
      await expect(entryOfSheet(page, ownSheet)).toHaveAttribute("aria-current", "true");
      await page.getByTestId("editor-layout-sheet-info").click();
      await page.getByTestId("editor-layout-overprint-link").click();
      await expect(page).toHaveURL(new RegExp(`/${nameId}/event#map-print$`));
      await expect(page.getByTestId("event-overprint")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("event-overprint-circle")).toHaveValue("200");
      await expect(page.getByTestId("event-overprint-line")).toHaveValue("150");
    } finally {
      await cleanup("course.setOverprint", { overprint: {} });
      for (const seq of made) await cleanup("courseMap.delete", { id: seq });
      await cleanup("mapTemplate.delete", { id: plain.seq });
      await cleanup("mapTemplate.delete", { id: own.seq });
    }
  });

  test("a save refused because the cloud cannot be reached (a venue box offline) shows the error and changes nothing", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const SET = /\/trpc\/[^?]*course\.setOverprint(?![A-Za-z])/;
    try {
      await openSetting(page, nameId);
      await page.getByTestId("event-overprint-toggle").click();
      await page.route(SET, async (route: Route) => {
        const error = { message: "This action requires connectivity to the cloud.", code: -32603, data: { code: "PRECONDITION_FAILED", httpStatus: 412, path: "course.setOverprint", reason: "CLOUD_UNREACHABLE" } };
        const calls = trpcProcedures(route.request().url()).length;
        await route.fulfill({ status: 412, contentType: "application/json", body: JSON.stringify(route.request().url().includes("batch=1") ? Array.from({ length: calls }, () => ({ error })) : { error }) });
      });
      await page.getByTestId("event-overprint-number").fill("150");
      await page.getByTestId("event-overprint-save").click();
      await expect(page.getByTestId("event-overprint-error")).toContainText("connectivity to the cloud", { timeout: 15_000 });
      await expect(page.getByTestId("event-overprint-summary")).toHaveText("IOF standard");
      await page.unroute(SET);
      expect((await trpcCall<{ overprint: unknown }>("course.getOverprint", undefined, false)).overprint).toEqual({});
    } finally {
      await cleanup("course.setOverprint", { overprint: {} });
    }
  });
});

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
import { refuseAsOfflineBox, trpcProcedures, waitForTrpc } from "./helpers/trpc";
import { insertLegacySheet, insertTemplate, dropTemplate } from "./helpers/legacy-map";

test.beforeAll(reseed);

const IOF = { circle: 1, line: 1, number: 1 };
const frame = { x: 8, y: 8, width: 194, height: 281 };
const settingsOf = (circleRadiusMm: number) => ({
  printMarginMm: 3, mapFrame: frame, description: { visible: false, x: 150, y: 12, cellSizeMm: 6 },
  appearance: { purple: "#a626ff", circleRadiusMm, lineWidthMm: 0.35, numberHeightMm: 4 },
});
const templateOf = (name: string, circleRadiusMm: number) =>
  insertTemplate({ name: `${name} ${Date.now() % 100000}`, paper: "A4", orientation: "portrait", printScale: 10000, objects: [], settings: settingsOf(circleRadiusMm) });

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
      await dropTemplate(template.seq);
    }
  });

  test("Layout mode has no size fields; Paper's info leads to the setting; a map on a template with sizes of its own says so and keeps them", async ({ page }) => {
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
      // The map's paper fields are here (K7a: there is no template view), the sizes are not.
      await expect(page.getByTestId("editor-layout-margin")).toHaveCount(1);
      await expect(page.getByTestId("editor-layout-edit-template")).toHaveCount(0);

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
      await dropTemplate(plain.seq);
      await dropTemplate(own.seq);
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

  // K7c (docs/course-layout.md §10 "Which sizes a map draws", "Where it is set").
  test("Use the event's sizes: after a confirm a map with its own layout and an older map drop their own sizes, on screen and in print; it is not an undo step", async ({ page }) => {
    test.setTimeout(180_000);
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course] = await rootCourses();
    const own = await templateOf("K7c own", 3);
    const made: number[] = [];
    const EVENT = { circle: 2, line: 1.5, number: 1 };
    type Row = { seq: number; layout: { appearance?: unknown } | null; templateId: string | null; overrides: unknown; objects: unknown };
    const rowOf = async (seq: number) => (await trpcCall<Row[]>("courseMap.list", undefined, false)).find((m) => m.seq === seq)!;
    const open = async (sheet: number) => {
      await page.goto(`/${nameId}/course-editor?course=${course.id}&mode=layout&sheet=${sheet}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet), { timeout: 30_000 });
    };
    const line = page.getByTestId("editor-layout-own-sizes");
    const button = page.getByTestId("editor-layout-use-event-sizes");
    try {
      const flat = (await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: own.seq, overrides: {}, objects: [], name: "K7c own layout" })).seq;
      made.push(flat);
      const older = (await insertLegacySheet({ courseId: course.id, templateId: own.seq, name: "K7c older map" })).seq;
      made.push(older);
      await trpcCall("course.setOverprint", { overprint: { circle: 2, line: 1.5 } });

      // A map with its own layout: the line, the button under it, and what it means behind Paper's info.
      await open(flat);
      await expect(line).toContainText("circle 120 %");
      await expect(button).toBeVisible();
      await expect(page.getByTestId("editor-layout-own-sizes-info")).toHaveCount(0);
      await page.getByTestId("editor-layout-sheet-info").click();
      await expect(page.getByTestId("editor-layout-own-sizes-info")).toBeVisible();
      await page.getByTestId("editor-layout-sheet-info").click();

      // An earlier step of the map, to be undone after the action: the margin from 3 to 7 mm.
      const margin = page.getByTestId("editor-layout-margin");
      await expect(margin).toHaveValue("3");
      const widened = waitForTrpc(page, "courseMap.saveLayout");
      await margin.fill("7");
      await margin.press("Enter");
      await widened;

      // It asks first: dismissed, nothing is sent and nothing changes.
      const sent: string[] = [];
      page.on("request", (r) => { if (r.method() === "POST") sent.push(...trpcProcedures(r.url())); });
      page.once("dialog", (d) => void d.dismiss());
      await button.click();
      await expect(line).toContainText("circle 120 %");
      expect(sent).not.toContain("courseMap.useEventSizes");
      expect((await rowOf(flat)).layout?.appearance).toBeDefined();

      // Confirmed: one write; the line and the button go, and the page and the print draw the event's sizes.
      page.once("dialog", (d) => void d.accept());
      await Promise.all([waitForTrpc(page, "courseMap.useEventSizes"), button.click()]);
      await expect(line).toHaveCount(0, { timeout: 15_000 });
      await expect(button).toHaveCount(0);
      await expect.poll(() => layoutSizes(page), { timeout: 15_000 }).toEqual(EVENT);
      expect(await printedSizes(page, nameId, flat)).toEqual(EVENT);
      expect((await rowOf(flat)).layout).not.toHaveProperty("appearance");
      expect(sent.filter((p) => p === "courseMap.useEventSizes")).toHaveLength(1);

      // Not an undo step, and the step before it still goes through: Ctrl+Z undoes the margin, on the token the
      // action answered, and the sizes stay the event's (a layout save does not write them).
      const before = sent.length;
      await page.getByTestId("editor-layout-scope").click();
      const narrowed = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await narrowed;
      await expect(margin).toHaveValue("3");
      expect(sent.slice(before).filter((p) => p.startsWith("courseMap.") && p !== "courseMap.resolveSheet" && p !== "courseMap.list")).toEqual(["courseMap.saveLayout"]);
      await expect(page.getByTestId("editor-error")).toHaveCount(0);
      const after = await rowOf(flat);
      expect(after.layout).not.toHaveProperty("appearance");
      expect((after.layout as { printMarginMm?: number }).printMarginMm).toBe(3);
      expect(await printedSizes(page, nameId, flat)).toEqual(EVENT);
      await expect(line).toHaveCount(0);

      // An older map: the same button makes it the map's own layout without the sizes; its older columns stay.
      await open(older);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-own", "false");
      await expect(line).toContainText("circle 120 %");
      const was = await rowOf(older);
      expect(was.layout).toBeNull();
      page.once("dialog", (d) => void d.accept());
      await Promise.all([waitForTrpc(page, "courseMap.useEventSizes"), button.click()]);
      await expect(line).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-own", "true", { timeout: 15_000 });
      await expect.poll(() => layoutSizes(page), { timeout: 15_000 }).toEqual(EVENT);
      expect(await printedSizes(page, nameId, older)).toEqual(EVENT);
      const now = await rowOf(older);
      expect(now.layout).not.toBeNull();
      expect(now.layout).not.toHaveProperty("appearance");
      expect([now.templateId, now.overrides, now.objects]).toEqual([was.templateId, was.overrides, was.objects]);
    } finally {
      await cleanup("course.setOverprint", { overprint: {} });
      for (const seq of made) await cleanup("courseMap.delete", { id: seq });
      await dropTemplate(own.seq);
    }
  });

  test("Use the event's sizes refused because the cloud cannot be reached shows the error and changes nothing", async ({ page }) => {
    test.setTimeout(120_000);
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course] = await rootCourses();
    const own = await templateOf("K7c offline", 3);
    let sheet: number | null = null;
    try {
      sheet = (await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: own.seq, overrides: {}, objects: [], name: "K7c offline" })).seq;
      await page.goto(`/${nameId}/course-editor?course=${course.id}&mode=layout&sheet=${sheet}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-own-sizes")).toContainText("circle 120 %", { timeout: 30_000 });
      const pattern = await refuseAsOfflineBox(page, "courseMap.useEventSizes");
      page.once("dialog", (d) => void d.accept());
      await page.getByTestId("editor-layout-use-event-sizes").click();
      await expect(page.getByTestId("editor-error")).toContainText("connectivity to the cloud", { timeout: 15_000 });
      await expect(page.getByTestId("editor-layout-own-sizes")).toContainText("circle 120 %");
      await expect(page.getByTestId("editor-layout-use-event-sizes")).toBeVisible();
      await page.unroute(pattern);
      const kept = (await printedSizes(page, nameId, sheet)) as { circle: number };
      expect(kept.circle).toBeCloseTo(1.2, 9);
    } finally {
      if (sheet !== null) await cleanup("courseMap.delete", { id: sheet });
      await dropTemplate(own.seq);
    }
  });
});

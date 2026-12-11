// Layout mode (docs/course-layout.md): sheets, auto templates, setter maps (F10), description sheets (F11), and the
// white-outs (P7, F12).
// Split from the editor's one spec file along its describes (docs/dev/e2e-sharding.md "CI"); the
// helpers they share are `helpers/course-editor-spec.ts`. It runs under the `chromium` project (desktop) only.
//
// Hygiene (AGENTS §12): `reseed()` once in `beforeAll`, the fixture import idempotent per test
// (`openEditor` → `ensureCoursesAndMap`), courses a test creates carry a prefix and go with the
// next reseed, controls / objects / sheets it creates are deleted in `finally` (`cleanup`).

import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { expect, test, type Locator, type Page, type Response } from "@playwright/test";
import { reseed } from "./helpers/reseed";
import { analysePdf, canvasColourAt, cleanup, clickMap, coveredBy, drag, dragHold, editorReady, geometryOf, inkIn, nameIdOf, openEditor, ownObjectsOf, pageToPaperOf, paperToPageOf, printed, probeTemplate, toPage, toPaper, trpcCall, viewCentre, viewSettled, statsRow, type Frame } from "./helpers/editor";
import { migrateLegacySheetObjects } from "./helpers/legacy-objects";
import { clearSheetTemplate, markOldClassRow } from "./helpers/old-class-row";
import { insertOldSetterRow } from "./helpers/old-setter-row";
import { refuseAsOfflineBox, trpcProcedures, waitForTrpc } from "./helpers/trpc";
import { type Pt, desktopOnly, courseIdByName, entry, entryOfSheet, listRows, rootCourses } from "./helpers/course-editor-spec";
import { insertTemplate, insertLegacySheet, dropTemplate, readTemplate, readTemplates } from "./helpers/legacy-map";
import { blobHasQuery, savedAnswers, savedByAnOlderBuild } from "./helpers/query-blob";

test.beforeAll(async () => {
  await reseed();
});

test.setTimeout(120_000);

test.describe("Course editor layout (docs/course-layout.md)", () => {
  desktopOnly();
  const frame: Frame = { x: 10, y: 40, width: 190, height: 247 };

  /**
   * A template with `frame` and a map on its page for the first imported course. `older`: the map is an older
   * one, read from the template (a row as they were made before K7b), written as a row since no procedure makes one.
   */
  async function sheetFixture(name: string, older = false): Promise<{ template: { seq: number }; sheet: { seq: number }; drop: () => Promise<void> }> {
    const courses = await trpcCall<{ id: number }[]>("course.list", undefined, false);
    expect(courses.length).toBeGreaterThan(0);
    const template = await probeTemplate(name, frame, 5);
    const sheet = older
      ? await insertLegacySheet({ courseId: courses[0].id, templateId: template.seq })
      : await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: courses[0].id, templateId: template.seq, overrides: {}, objects: [] });
    return {
      template, sheet,
      drop: async () => {
        await cleanup("courseMap.delete", { id: sheet.seq });
        await dropTemplate(template.seq);
      },
    };
  }

  test("a sheet from the Courses page: page text drawn as printed, align map saves the window centre, undo, one A4 page", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const { template, sheet, drop } = await sheetFixture("Layout", true);
    try {
      // The Courses page's Edit layout opens the course's first sheet in Layout mode (E-pages); the /maps link redirects there.
      const courseId = (await trpcCall<{ courseId: number | null; seq: number }[]>("courseMap.list", undefined, false)).find((m) => m.seq === sheet.seq)!.courseId!;
      await page.goto(`/${nameId}/maps?course=${courseId}`);
      await expect(page).toHaveURL(new RegExp(`/courses\\?course=${courseId}$`));
      const edit = page.locator("tbody tr").filter({ has: page.getByTestId(`course-layout-${courseId}`) }).locator("[data-testid^='edit-course-map-']");
      await expect(edit).toHaveAttribute("href", new RegExp(`course-editor\\?course=${courseId}&mode=layout&sheet=\\d+$`));
      // The course may hold earlier sheets; this one opens by its own link.
      await page.goto(`/${nameId}/course-editor?mode=layout&sheet=${sheet.seq}&course=${courseId}`);
      // F31: the editor writes its canonical form (docs/course-editor.md §1 "URL").
      await expect(page).toHaveURL(new RegExp(`course-editor\\?course=${courseId}&mode=layout&sheet=${sheet.seq}$`));
      await editorReady(page);
      await expect(page.getByTestId("editor-mode-layout")).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq));
      for (const id of ["editor-layout-paper", "editor-layout-printable", "editor-layout-frame"]) {
        await expect(page.getByTestId("editor-tool-layer").getByTestId(id)).toBeAttached();
      }
      // Course mode's tools are not here: Layout's rail replaces the rail. No ellipse tool (D16: `O` dropped).
      await expect(page.getByTestId("editor-tool-rail")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-rail")).toBeVisible();
      await expect(page.getByTestId("editor-layout-tool-P")).toBeVisible();
      await expect(page.getByTestId("editor-layout-tool-O")).toHaveCount(0);

      // An older map (made on a template, not written since): the page is the layout it resolves to (K7a).
      const scope = page.getByTestId("editor-layout-scope");
      await expect(scope).toHaveAttribute("data-own", "false");
      const columns = async () => (({ templateId, overrides, objects }) => ({ templateId, overrides, objects }))(
        await trpcCall<{ templateId: number | null; overrides: unknown; objects: unknown; layout: unknown }>("courseMap.get", { seq: sheet.seq }, false));
      const frozen = await columns();
      expect((await trpcCall<{ layout: unknown }>("courseMap.get", { seq: sheet.seq }, false)).layout).toBeNull();

      // H: a header text at page (20, 20) mm, above the frame: ink where the page layer draws it.
      const toPaperMm = await pageToPaperOf(page, frame);
      const textRect = (() => {
        const a = toPaperMm({ x: 22, y: 12 }), b = toPaperMm({ x: 110, y: 21 });
        return { minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) };
      })();
      const inkBefore = await inkIn(page, textRect);
      await page.getByTestId("editor-layout-tool-H").click();
      const placed = waitForTrpc(page, "courseMap.saveLayout");
      await clickMap(page, await toPage(page, toPaperMm({ x: 20, y: 20 })));
      await placed;
      await expect(page.getByTestId("editor-layout-object-row")).toHaveCount(1);
      // The first write stored the whole layout on the map: its frame and scale are its own, and the columns it was
      // read from before are as they were.
      await expect(scope).toHaveAttribute("data-own", "true");
      const own = await trpcCall<{ layout: { mapFrame: Frame; printScale: number; paper: string; objects: unknown[] } | null }>("courseMap.get", { seq: sheet.seq }, false);
      expect(own.layout).toMatchObject({ paper: "A4", orientation: "portrait", printScale: 10000, printMarginMm: 5, mapFrame: frame });
      expect(own.layout!.objects).toHaveLength(1);
      expect(await columns()).toEqual(frozen);
      // A long text, large: what the inspector writes, drawn by the page layer.
      for (const [id, value] of [["editor-layout-text", "LAYOUT PAGE TEXT"], ["editor-layout-font-size", "10"]] as const) {
        const saved = waitForTrpc(page, "courseMap.saveLayout");
        await page.getByTestId(id).fill(value);
        await page.getByTestId(id).press("Enter");
        await saved;
      }
      await expect.poll(() => inkIn(page, textRect), { timeout: 15_000 }).toBeGreaterThan(inkBefore + 20);

      // Select the frame (a click inside it on nothing), then drag it: align map.
      const inside = await toPage(page, toPaperMm({ x: 105, y: 160 }));
      await page.keyboard.press("Escape");
      await clickMap(page, inside);
      await expect(page.getByTestId("editor-layout-selected")).toHaveAttribute("data-kind", "frame");
      const state = page.getByTestId("editor-layout-state");
      const [cx, cy] = (await state.getAttribute("data-centre"))!.split(",").map(Number);
      const to = { x: inside.x + 60, y: inside.y + 40 };
      const [a, b] = [await toPaper(page, inside), await toPaper(page, to)];
      const saved = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, inside, to);
      await saved;
      const stored = await trpcCall<{ windowCenter: Pt }>("courseMap.get", { seq: sheet.seq }, false);
      expect(stored.windowCenter.x).toBeCloseTo(cx + (b.x - a.x), 0);
      expect(stored.windowCenter.y).toBeCloseTo(cy + (b.y - a.y), 0);
      expect(Math.hypot(stored.windowCenter.x - cx, stored.windowCenter.y - cy)).toBeGreaterThan(2);

      // Undo writes the previous centre back.
      const undone = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await undone;
      await expect.poll(async () => (await trpcCall<{ windowCenter: Pt }>("courseMap.get", { seq: sheet.seq }, false)).windowCenter.x).toBeCloseTo(cx, 3);

      // The sheet prints as one page of its paper.
      const pdf = await printed(page, nameId, `maps=${sheet.seq}`);
      expect(pdf.pages).toBe(1);
      expect(pdf.sizeMm).toEqual([210, 297]);

      // The paper is the map's own (K7a): turning the page is one write of the map, nothing of a template. The frame
      // is then the standard one inside the margin and the block is on the standard spot; the text stays where it was.
      await expect(page.getByTestId("editor-layout-edit-template")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-paper-size")).toHaveValue("A4");
      const textBefore = JSON.parse((await page.getByTestId("editor-layout-object-row").getAttribute("data-geometry"))!) as { x: number; y: number };
      const before = (await readTemplate(template.seq)).version;
      const turned = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-orientation").selectOption("landscape");
      await turned;
      await expect(state).toHaveAttribute("data-paper", "A4-landscape");
      await expect(state).toHaveAttribute("data-frame", JSON.stringify({ x: 5, y: 5, width: 287, height: 200 }));
      expect(JSON.parse((await state.getAttribute("data-description"))!)).toMatchObject({ x: 297 - 5 - 48, y: 9 });
      expect(JSON.parse((await page.getByTestId("editor-layout-object-row").getAttribute("data-geometry"))!)).toMatchObject(textBefore);
      const landscape = await trpcCall<{ layout: { orientation: string; mapFrame: Frame } }>("courseMap.get", { seq: sheet.seq }, false);
      expect(landscape.layout).toMatchObject({ orientation: "landscape", mapFrame: { x: 5, y: 5, width: 287, height: 200 } });
      expect((await printed(page, nameId, `maps=${sheet.seq}`)).sizeMm).toEqual([297, 210]);
      // The template the map was made on is not written and not followed.
      expect(await readTemplate(template.seq)).toMatchObject({ version: before, orientation: "portrait" });
      expect(await columns()).toEqual(frozen);
      // One undo entry: the page as it was, frame and block included.
      const back = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await back;
      await expect(state).toHaveAttribute("data-paper", "A4-portrait");
      await expect(state).toHaveAttribute("data-frame", JSON.stringify(frame));
      // The margin: the frame keeps its distance to it.
      const margin = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-margin").fill("8");
      await page.getByTestId("editor-layout-margin").press("Enter");
      await margin;
      await expect(state).toHaveAttribute("data-margin", "8");
      await expect(state).toHaveAttribute("data-frame", JSON.stringify({ x: frame.x + 3, y: frame.y + 3, width: frame.width - 6, height: frame.height - 6 }));

      // An old Map templates link opens Layout mode as it is; a template is no longer opened there (K7a), and the
      // param leaves the URL.
      await page.goto(`/${nameId}/map-templates?template=${template.seq}`);
      await expect(page).toHaveURL(/course-editor\?(course=\d+&)?mode=layout(&sheet=\d+)?$/, { timeout: 30_000 });
      await editorReady(page);
      await expect(page.getByTestId("editor-map-name")).toHaveAttribute("data-kind", /^(map|none)$/, { timeout: 30_000 });
      await expect(page.getByTestId("editor-layout-template-back")).toHaveCount(0);
      await page.goto(`/${nameId}/course-editor?course=${courseId}&mode=layout&template=${template.seq}`);
      await expect(page).toHaveURL(new RegExp(`course-editor\\?course=${courseId}&mode=layout(&sheet=\\d+)?$`), { timeout: 30_000 });
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "sheet", { timeout: 30_000 });
    } finally {
      await drop();
    }
  });

  // K7a (docs/course-layout.md §2, §3, §6): the map owns its layout. An older map's page is what it resolves to until
  // Layout mode's first write, which stores the whole layout on the map; nothing on the page is locked after.
  // docs/bugfixes/saved-layout-answers-of-an-older-build.md: Layout mode threw on a `courseMap.resolveSheet` answer a
  // build from before `sharedObjects` had saved in the browser, at every try, since the page that threw never fetched
  // the fresh one.
  test("a sheet answer saved by an older build is not read: Layout opens from Course mode and the fresh answer is saved under this build", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const { sheet, drop } = await sheetFixture("Saved answers");
    try {
      const courseId = (await trpcCall<{ courseId: number | null; seq: number }[]>("courseMap.list", undefined, false)).find((m) => m.seq === sheet.seq)!.courseId!;
      const layoutUrl = `/${nameId}/course-editor?course=${courseId}&mode=layout&sheet=${sheet.seq}`;
      // This build saves the sheet's answer, stamped with its name.
      await page.goto(layoutUrl);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq));
      await expect.poll(() => blobHasQuery(page, nameId, "courseMap.resolveSheet"), { timeout: 15_000 }).toBe(true);
      await expect.poll(async () => (await savedAnswers(page, nameId, "courseMap.resolveSheet", "sharedObjects")).build, { timeout: 15_000 }).not.toBeNull();
      // From a page of this origin that does not run the app (an open tab would write its cache back): the blob as
      // a build from before `sharedObjects` left it.
      await page.goto("/api/version");
      expect(await savedByAnOlderBuild(page, nameId, "courseMap.resolveSheet", "sharedObjects")).toBeGreaterThan(0);
      const before = await savedAnswers(page, nameId, "courseMap.resolveSheet", "sharedObjects");
      expect(before.build).toBeNull();
      expect(before.has.every((h) => !h)).toBe(true);
      // Course mode, then the mode switch, as the report had it.
      await page.goto(`/${nameId}/course-editor?course=${courseId}`);
      await editorReady(page);
      await page.getByTestId("editor-mode-layout").click();
      await expect(page.getByTestId("editor-mode-layout")).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("editor-layout-rail")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("error-boundary")).toHaveCount(0);
      // And the direct link.
      await page.goto(layoutUrl);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq));
      await expect(page.getByTestId("error-boundary")).toHaveCount(0);
      // What is saved now is this build's: stamped, and every sheet answer whole.
      await expect.poll(async () => {
        const now = await savedAnswers(page, nameId, "courseMap.resolveSheet", "sharedObjects");
        return now.build !== null && now.has.length > 0 && now.has.every((h) => h);
      }, { timeout: 15_000 }).toBe(true);
    } finally {
      await drop();
    }
  });

  test("K7a: an older map's template object can be selected, moved and deleted, undo restores it, the older columns and the template are never written; a shared object left on another paper is counted under Paper", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course] = await rootCourses();
    type Rect = { id: string; anchor: "page"; kind: "rectangle"; x: number; y: number; width: number; height: number; fillMode: string; fill?: string };
    const furniture: Rect = { id: "k7-furniture", anchor: "page", kind: "rectangle", x: 30, y: 12, width: 40, height: 16, fillMode: "solid", fill: "#00a000" };
    const common: Rect = { id: "k7-shared", anchor: "page", kind: "rectangle", x: 120, y: 12, width: 30, height: 16, fillMode: "none" };
    const template = await insertTemplate({
      name: `K7a ${Date.now() % 100000}`, paper: "A4", orientation: "portrait", printScale: 10000, objects: [furniture],
      settings: { printMarginMm: 5, mapFrame: frame, description: { visible: false, x: 150, y: 12, cellSizeMm: 6 }, appearance: { purple: "#a626ff", circleRadiusMm: 2.5, lineWidthMm: 0.35, numberHeightMm: 4 } },
    });
    const sheet = await insertLegacySheet({ courseId: course.id, templateId: template.seq, name: "K7a older map" });
    const shared = await trpcCall<{ id: number }>("pageObject.create", { map: sheet.seq, object: common, scope: { courses: [course.id] } });
    type Row = { templateId: number | null; overrides: unknown; objects: unknown; layout: { objects: Rect[]; orientation: string } | null };
    const row = () => trpcCall<Row>("courseMap.get", { seq: sheet.seq }, false);
    const frozenOf = (r: Row) => JSON.stringify([r.templateId, r.overrides, r.objects]);
    const templateVersion = async () => (await readTemplate(template.seq)).version;
    type Job = { sheets: { objects: { id: string; x?: number }[] }[] };
    const drawn = async () => {
      const res = await page.request.get(`/api/maps/${nameId}/print-job?maps=${sheet.seq}`);
      expect(res.ok(), await res.text()).toBe(true);
      return ((await res.json()) as Job).sheets[0].objects.map((o) => ({ id: o.id, x: o.x }));
    };
    const ownRow = (id: string) => page.locator(`[data-testid="editor-layout-object-row"][data-object-id="${id}"]:not([data-shared])`);
    const sharedRow = page.locator(`[data-testid="editor-layout-object-row"][data-shared="${shared.id}"]`);
    const selected = page.getByTestId("editor-layout-selected");
    const scope = page.getByTestId("editor-layout-scope");
    try {
      const before = await row();
      const version = await templateVersion();
      expect(before.layout).toBeNull();
      // As it prints: the template's object under the shared one.
      expect(await drawn()).toEqual([{ id: furniture.id, x: 30 }, { id: common.id, x: 120 }]);

      await page.goto(`/${nameId}/course-editor?course=${course.id}&mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await expect(scope).toHaveAttribute("data-sheet", String(sheet.seq), { timeout: 30_000 });
      await expect(scope).toHaveAttribute("data-own", "false");
      await viewSettled(page);
      // Listed as the map's own, beside the shared one; opening wrote nothing.
      await expect(ownRow(furniture.id)).toHaveCount(1);
      await expect(sharedRow).toHaveCount(1);
      expect((await row()).layout).toBeNull();

      // A click on it selects it (nothing is locked), a drag moves it: the first write stores the whole layout.
      const toPaperMm = await pageToPaperOf(page, frame);
      const at = (x: number, y: number) => toPage(page, toPaperMm({ x, y }));
      await clickMap(page, await at(50, 20));
      await expect(selected).toHaveAttribute("data-kind", "object");
      await expect(selected).toHaveAttribute("data-object-id", furniture.id);
      const moved = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, await at(50, 20), await at(70, 20));
      await moved;
      await expect(scope).toHaveAttribute("data-own", "true");
      const after = await row();
      expect(after.layout!.objects.map((o) => o.id)).toEqual([furniture.id]);
      expect(after.layout!.objects[0].x).toBeCloseTo(50, 0);
      expect(after.layout!.objects[0].y).toBeCloseTo(12, 0);
      expect(frozenOf(after)).toBe(frozenOf(before));
      expect(await templateVersion()).toBe(version);
      // The print follows; the map's own objects are drawn above the shared ones from now on (the recorded order change).
      const job = await drawn();
      expect(job.map((o) => o.id)).toEqual([common.id, furniture.id]);
      expect(job[1].x).toBeCloseTo(50, 0);

      // Undo: where the template had it, and the map keeps its own layout.
      const undone = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await undone;
      await expect.poll(async () => (await row()).layout?.objects[0]?.x).toBe(30);
      await expect(scope).toHaveAttribute("data-own", "true");
      expect(frozenOf(await row())).toBe(frozenOf(before));

      // Deleted from this map only: the template still holds it.
      await ownRow(furniture.id).click();
      const removed = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Delete");
      await removed;
      await expect(ownRow(furniture.id)).toHaveCount(0);
      expect((await row()).layout!.objects).toEqual([]);
      expect(await templateVersion()).toBe(version);
      const restored = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await restored;
      await expect(ownRow(furniture.id)).toHaveCount(1);

      // Q12: on another paper the shared object is not drawn; the Paper section says how many, and it is back with the paper.
      const line = page.getByTestId("editor-layout-other-paper");
      await expect(line).toHaveCount(0);
      const turned = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-orientation").selectOption("landscape");
      await turned;
      await expect(line).toHaveAttribute("data-count", "1", { timeout: 15_000 });
      await expect(line).toHaveText("1 shared object is on another paper and is not drawn on A4 · Landscape.");
      await expect(sharedRow).toHaveCount(0);
      await expect(ownRow(furniture.id)).toHaveCount(1);
      expect((await drawn()).map((o) => o.id)).toEqual([furniture.id]);
      const back = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await back;
      await expect(line).toHaveCount(0);
      await expect(sharedRow).toHaveCount(1);
      expect(frozenOf(await row())).toBe(frozenOf(before));
    } finally {
      await cleanup("pageObject.remove", { id: shared.id });
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });

  // K7c (docs/course-layout.md §3 "Left on another paper"; research 11 §7 Q12): after a paper change the shared
  // objects no map draws any more are offered to be moved along. One write, one undo entry of its own.
  test("K7c: shared objects left on another paper are moved to the map's paper with one click; Ctrl+Z moves them back, a second undoes the paper change; one another map still draws is not offered; refused without the cloud", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course, other] = await rootCourses();
    type Rect = { id: string; anchor: "page"; kind: "rectangle"; x: number; y: number; width: number; height: number; fillMode: string };
    const rect = (id: string, x: number): Rect => ({ id, anchor: "page", kind: "rectangle", x, y: 12, width: 30, height: 16, fillMode: "none" });
    const template = await probeTemplate("K7c", frame, 5);
    const make = (courseId: number) => trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId, templateId: template.seq, overrides: {}, objects: [] });
    const sheet = await make(course.id);
    const second = await make(other.id);
    // `left`: only this map draws it. `held`: the other course's map draws it too, and stays on the old paper.
    const left = await trpcCall<{ id: number }>("pageObject.create", { map: sheet.seq, object: rect("k7c-left", 30), scope: { courses: [course.id] } });
    const held = await trpcCall<{ id: number }>("pageObject.create", { map: sheet.seq, object: rect("k7c-held", 120), scope: { courses: [course.id, other.id] } });
    type Shared = { id: number; paper: string; object: Rect; z: number };
    const papers = async () => {
      const rows = await trpcCall<Shared[]>("pageObject.list", undefined, false);
      return [left.id, held.id].map((id) => rows.find((r) => r.id === id)?.paper);
    };
    const mapVersion = async () => (await trpcCall<{ version: string }>("courseMap.get", { seq: sheet.seq }, false)).version;
    const drawn = async (seq: number) => {
      const res = await page.request.get(`/api/maps/${nameId}/print-job?maps=${seq}`);
      expect(res.ok(), await res.text()).toBe(true);
      return ((await res.json()) as { sheets: { objects: { id: string; x?: number }[] }[] }).sheets[0].objects.map((o) => [o.id, o.x]);
    };
    const sharedRow = (id: number) => page.locator(`[data-testid="editor-layout-object-row"][data-shared="${id}"]`);
    const line = page.getByTestId("editor-layout-other-paper");
    const move = page.getByTestId("editor-layout-move-shared");
    const sent: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST") sent.push(...trpcProcedures(r.url())); });
    try {
      await page.goto(`/${nameId}/course-editor?course=${course.id}&mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq), { timeout: 30_000 });
      await viewSettled(page);
      await expect(sharedRow(left.id)).toHaveCount(1);
      await expect(sharedRow(held.id)).toHaveCount(1);
      await expect(line).toHaveCount(0);
      await expect(move).toHaveCount(0);

      // The map is turned: neither object is drawn on it; one of the two is nobody's any more.
      const turned = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-orientation").selectOption("landscape");
      await turned;
      await expect(line).toHaveAttribute("data-count", "2", { timeout: 15_000 });
      await expect(move).toHaveAttribute("data-count", "1");
      await expect(move).toHaveText("Move 1 object to this paper");
      await expect(sharedRow(left.id)).toHaveCount(0);
      await expect(sharedRow(held.id)).toHaveCount(0);
      expect(await drawn(sheet.seq)).toEqual([]);
      const turnedVersion = await mapVersion();

      // Without the cloud (a venue box): refused, said, nothing moved, still offered.
      const pattern = await refuseAsOfflineBox(page, "pageObject.moveToPaper");
      await move.click();
      await expect(page.getByTestId("editor-error")).toContainText("connectivity to the cloud", { timeout: 15_000 });
      await page.unroute(pattern);
      await expect(move).toHaveAttribute("data-count", "1");
      await expect(move).toBeEnabled();
      expect(await papers()).toEqual(["A4-portrait", "A4-portrait"]);

      // One click: one write of the object's row, none of the map's. It is on this page at once, where it was on the old one.
      sent.length = 0;
      const movedTo = waitForTrpc(page, "pageObject.moveToPaper");
      await move.click();
      await movedTo;
      await expect(sharedRow(left.id)).toHaveCount(1);
      await expect(line).toHaveAttribute("data-count", "1");
      await expect(line).toHaveText("1 shared object is on another paper and is not drawn on A4 · Landscape.");
      // The other course's map still draws the second one on the old paper: it is not offered.
      await expect(move).toHaveCount(0);
      expect(await papers()).toEqual(["A4-landscape", "A4-portrait"]);
      expect(await drawn(sheet.seq)).toEqual([["k7c-left", 30]]);
      expect(await drawn(second.seq)).toEqual([["k7c-held", 120]]);
      expect(await mapVersion()).toBe(turnedVersion);
      expect(sent.filter((p) => p === "pageObject.moveToPaper")).toHaveLength(1);
      expect(sent).not.toContain("courseMap.saveLayout");

      // Ctrl+Z: the move alone, one write; the offer is back.
      sent.length = 0;
      const movedBack = waitForTrpc(page, "pageObject.moveBack");
      await page.keyboard.press("Control+z");
      await movedBack;
      await expect(line).toHaveAttribute("data-count", "2");
      await expect(move).toHaveAttribute("data-count", "1");
      await expect(sharedRow(left.id)).toHaveCount(0);
      expect(await papers()).toEqual(["A4-portrait", "A4-portrait"]);
      expect(sent.filter((p) => p === "pageObject.moveBack")).toHaveLength(1);
      expect(sent).not.toContain("courseMap.saveLayout");

      // A second Ctrl+Z: the paper change; both objects are drawn again.
      const unturned = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await unturned;
      await expect(line).toHaveCount(0);
      await expect(move).toHaveCount(0);
      await expect(sharedRow(left.id)).toHaveCount(1);
      await expect(sharedRow(held.id)).toHaveCount(1);
      expect(await drawn(sheet.seq)).toEqual([["k7c-left", 30], ["k7c-held", 120]]);

      // Redo, twice: the paper, then the move.
      const returned = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+y");
      await returned;
      await expect(move).toHaveAttribute("data-count", "1", { timeout: 15_000 });
      const again = waitForTrpc(page, "pageObject.moveToPaper");
      await page.keyboard.press("Control+y");
      await again;
      await expect(sharedRow(left.id)).toHaveCount(1);
      await expect(line).toHaveAttribute("data-count", "1");
      await expect(move).toHaveCount(0);
      expect(await papers()).toEqual(["A4-landscape", "A4-portrait"]);
      expect(await drawn(sheet.seq)).toEqual([["k7c-left", 30]]);
    } finally {
      await cleanup("pageObject.remove", { id: left.id });
      await cleanup("pageObject.remove", { id: held.id });
      await cleanup("courseMap.delete", { id: second.seq });
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });

  test("graphics: upload an SVG, its thumbnail and size show, place it, save it to the club, delete both", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const { sheet, drop } = await sheetFixture("Layout graphic");
    const images = async () =>
      (await ownObjectsOf<{ kind: string; graphicId?: number }>(sheet.seq)).filter((o) => o.kind === "image");
    // A unique name: the club copy is global, and a failed run must not break the next one.
    const logoName = `e2e-logo-${Date.now()}.svg`;
    try {
      await page.goto(`/${nameId}/course-editor?mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq));

      // J8, K3: `I` opens the graphics library in the panel; upload there; a tile's Place button arms the click.
      await page.getByTestId("editor-layout-tool-I").click();
      await expect(page.getByTestId("editor-layout-image-hint")).toBeVisible();
      const uploaded = waitForTrpc(page, "graphics.upload");
      await page.getByTestId("editor-layout-graphic-upload").setInputFiles({
        name: logoName,
        mimeType: "image/svg+xml",
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#336699"/></svg>'),
      });
      await uploaded;
      // J2: the picker's tile shows the thumbnail and the SVG's size at 4096 px.
      const tile = page.getByTestId("editor-layout-graphic-event").getByTestId("editor-layout-graphic-tile").filter({ hasText: logoName }).last();
      await expect(tile).toHaveAttribute("data-club", "false");
      const graphicId = Number(await tile.getAttribute("data-graphic-id"));
      await expect(tile).toContainText("4096 × 4096 px");
      await expect.poll(() => tile.getByTestId("editor-layout-graphic-thumb").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(256);
      const placeButton = page.getByTestId(`editor-layout-graphic-place-${graphicId}`);
      await expect(placeButton).toBeVisible();
      await placeButton.click();
      await expect(placeButton).toHaveAttribute("aria-pressed", "true");

      // A click on the page above the frame places it: one write, listed as an image row.
      const toPaperMm = await pageToPaperOf(page, frame);
      const placed = waitForTrpc(page, "courseMap.saveLayout");
      await clickMap(page, await toPage(page, toPaperMm({ x: 150, y: 20 })));
      await placed;
      const row = page.locator('[data-testid="editor-layout-object-row"][data-kind="image"]');
      await expect(row).toHaveCount(1);
      expect(await images()).toHaveLength(1);

      // J6: drawn by the map engine with the page layer (no UI-layer image): the SVG's disc at the box centre,
      // its transparent corner shows the sheet under it.
      await expect(page.locator('[data-testid="editor-layout-image"]')).toHaveCount(0);
      await expect(page.getByTestId("map-vector-layer")).toHaveAttribute("data-graphics", "ready");
      const box = (await images())[0] as unknown as { x: number; y: number; width: number; height: number };
      const centre = toPaperMm({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
      await expect.poll(async () => {
        const c = await canvasColourAt(page, centre);
        return c !== null && Math.abs(c[0] - 0x33) <= 12 && Math.abs(c[1] - 0x66) <= 12 && Math.abs(c[2] - 0x99) <= 12;
      }).toBe(true);
      const corner = await canvasColourAt(page, toPaperMm({ x: box.x + box.width * 0.04, y: box.y + box.height * 0.04 }));
      expect(corner && Math.abs(corner[2] - 0x99) + Math.abs(corner[0] - 0x33) > 40, `corner ${corner}`).toBe(true);

      // Selected from the list and deleted: gone from the list and from the sheet.
      await row.click();
      await expect(page.getByTestId("editor-layout-selected")).toHaveAttribute("data-kind", "object");
      const deleted = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-delete").click();
      await deleted;
      await expect(row).toHaveCount(0);
      await expect.poll(async () => (await images()).length).toBe(0);

      // Saved to the club library: a club tile; deleted there with a second, confirming click (the picker again).
      await page.getByTestId("editor-layout-tool-I").click();
      const saved = waitForTrpc(page, "graphics.saveToClub");
      await page.getByTestId(`editor-layout-graphic-save-club-${graphicId}`).click();
      await saved;
      const clubTile = page.getByTestId("editor-layout-graphic-club").getByTestId("editor-layout-graphic-tile").filter({ hasText: logoName });
      await expect(clubTile).toHaveCount(1);
      const clubId = Number(await clubTile.getAttribute("data-graphic-id"));
      const del = page.getByTestId(`editor-layout-graphic-delete-${clubId}`);
      await del.click();
      await expect(clubTile).toHaveCount(1);
      const removed = waitForTrpc(page, "graphics.delete");
      await del.click();
      await removed;
      await expect(clubTile).toHaveCount(0);
      const ownDelete = page.getByTestId(`editor-layout-graphic-delete-${graphicId}`);
      await ownDelete.click();
      const removedOwn = waitForTrpc(page, "graphics.delete");
      await ownDelete.click();
      await removedOwn;
      await expect(page.locator(`[data-testid="editor-layout-graphic-tile"][data-graphic-id="${graphicId}"]`)).toHaveCount(0);
    } finally {
      const left = await trpcCall<{ id: number; name: string }[]>("graphics.list", undefined, false).catch(() => []);
      for (const g of left.filter((x) => x.name === logoName)) await cleanup("graphics.delete", { id: g.id });
      await drop();
    }
  });

  test("J20: several files picked at once upload one after another; a bad one is named and the rest still upload", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const { sheet, drop } = await sheetFixture("Layout multi upload");
    const stamp = Date.now();
    const names = [`e2e-multi-a-${stamp}.svg`, `e2e-multi-b-${stamp}.svg`];
    const svg = (fill: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="${fill}"/></svg>`);
    try {
      await page.goto(`/${nameId}/course-editor?mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await page.getByTestId("editor-layout-tool-I").click();
      await page.getByTestId("editor-layout-graphic-upload").setInputFiles([
        { name: names[0], mimeType: "image/svg+xml", buffer: svg("#336699") },
        { name: `e2e-multi-notes-${stamp}.txt`, mimeType: "text/plain", buffer: Buffer.from("not a graphic") },
        { name: names[1], mimeType: "image/svg+xml", buffer: svg("#993366") },
      ]);
      const tiles = page.getByTestId("editor-layout-graphic-event").getByTestId("editor-layout-graphic-tile");
      for (const n of names) await expect(tiles.filter({ hasText: n })).toHaveCount(1);
      const error = page.getByTestId("editor-layout-graphic-error");
      await expect(error).toContainText(`e2e-multi-notes-${stamp}.txt`);
      await expect(error).not.toContainText(names[0]);
      const listed = await trpcCall<{ name: string }[]>("graphics.list", undefined, false);
      expect(listed.filter((g) => g.name.includes(`-${stamp}.`)).map((g) => g.name).sort()).toEqual([...names].sort());
    } finally {
      const left = await trpcCall<{ id: number; name: string }[]>("graphics.list", undefined, false).catch(() => []);
      for (const g of left.filter((x) => x.name.includes(`-${stamp}.`))) await cleanup("graphics.delete", { id: g.id });
      await drop();
    }
  });

  test("J8: style fields on page objects — an image at its aspect, opacity, Multiply, rotation, size with the lock, flip, crop, undo; a white-out without blend or lock; a text's rotation", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const { sheet, drop } = await sheetFixture("Layout style");
    const objects = () => ownObjectsOf<Record<string, unknown>>(sheet.seq);
    const png = new PNG({ width: 16, height: 8 });
    for (let i = 0; i < 128; i++) png.data.set([250, 210, 0, 255], i * 4);
    const { id: graphicId } = await trpcCall<{ id: number }>("graphics.upload", { name: `e2e-j8-${Date.now()}.png`, scope: "event", fileDataBase64: PNG.sync.write(png).toString("base64") });
    try {
      await page.goto(`/${nameId}/course-editor?mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq));
      const toPaperMm = await pageToPaperOf(page, frame);

      // I without a graphic: a click places nothing and the tool stays.
      await page.keyboard.press("i");
      await expect(page.getByTestId("editor-layout-tool-I")).toHaveAttribute("aria-pressed", "true");
      await clickMap(page, await toPage(page, toPaperMm({ x: 150, y: 20 })));
      await expect(page.getByTestId("editor-layout-tool-I")).toHaveAttribute("aria-pressed", "true");
      expect((await objects()).filter((o) => o.kind === "image")).toHaveLength(0);
      await page.getByTestId(`editor-layout-graphic-place-${graphicId}`).click();
      const placed = waitForTrpc(page, "courseMap.saveLayout");
      await clickMap(page, await toPage(page, toPaperMm({ x: 150, y: 20 })));
      await placed;
      const image = async () => (await objects()).find((o) => o.kind === "image") as Record<string, number | string | undefined>;
      await expect.poll(async () => (await image())?.width).toBe(30);
      expect((await image()).height).toBe(15);
      await expect(page.getByTestId("editor-layout-selected")).toHaveAttribute("data-kind", "object");
      await expect(page.getByTestId("editor-layout-style-blend")).toBeVisible();

      // Drawn yellow; opacity 0 shows the page under it; 100 removes the key.
      const centre = toPaperMm({ x: 150, y: 20 });
      await expect.poll(async () => { const c = await canvasColourAt(page, centre); return !!c && c[0] > 220 && c[1] > 180 && c[2] < 60; }, { timeout: 30000 }).toBe(true);
      const commit = async (testId: string, value: string) => {
        const w = waitForTrpc(page, "courseMap.saveLayout");
        await page.getByTestId(testId).fill(value);
        await page.getByTestId(testId).press("Enter");
        await w;
      };
      await commit("editor-layout-style-opacity", "0");
      await expect.poll(async () => (await image()).opacity).toBe(0);
      await expect.poll(async () => { const c = await canvasColourAt(page, centre); return !!c && c[2] > 200; }, { timeout: 30000 }).toBe(true);
      await commit("editor-layout-style-opacity", "100");
      await expect.poll(async () => "opacity" in (await image())).toBe(false);

      // Multiply and Normal; rotation 30; width 20 with the lock → height 10; one Ctrl+Z restores the width.
      const blended = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-style-blend").selectOption("multiply");
      await blended;
      await expect.poll(async () => (await image()).blend).toBe("multiply");
      const normal = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-style-blend").selectOption("normal");
      await normal;
      await expect.poll(async () => "blend" in (await image())).toBe(false);
      await commit("editor-layout-style-rotation", "30");
      await expect.poll(async () => (await image()).rotationDeg).toBe(30);
      await commit("editor-layout-style-width", "20");
      await expect.poll(async () => (await image()).width).toBe(20);
      expect((await image()).height).toBeCloseTo(10, 6);
      await page.getByTestId("editor-layout-style-width").blur();
      await page.keyboard.press("Control+z");
      await expect.poll(async () => (await image()).width).toBe(30);

      // Flip H; a crop to the left half halves the box in one write, and one Ctrl+Z restores box and crop.
      const flipped = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-style-flip-h").check();
      await flipped;
      await expect.poll(async () => (await image()).flipH).toBe(true);
      // J15: "Cut out graphics below" on the page image.
      const knocked = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-style-knockout").check();
      await knocked;
      await expect.poll(async () => (await image()).knockout).toBe(true);
      await commit("editor-layout-style-crop-w", "50");
      await expect.poll(async () => (await image()).width).toBeCloseTo(15, 6);
      expect((await image()).crop).toEqual({ x: 0, y: 0, width: 0.5, height: 1 });
      await page.getByTestId("editor-layout-style-crop-w").blur();
      await page.keyboard.press("Control+z");
      await expect.poll(async () => (await image()).width).toBe(30);
      expect("crop" in (await image())).toBe(false);

      // A white-out: opacity, no blend; its width without a lock.
      await page.keyboard.press("w");
      const white = waitForTrpc(page, "courseMap.saveLayout");
      await clickMap(page, await toPage(page, toPaperMm({ x: 60, y: 20 })));
      await white;
      await expect(page.getByTestId("editor-layout-style-opacity")).toBeVisible();
      await expect(page.getByTestId("editor-layout-style-blend")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-style-lock")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-style-knockout")).toHaveCount(0);
      const rectangle = async () => (await objects()).find((o) => o.kind === "rectangle") as Record<string, number | undefined>;
      const rectHeight = (await rectangle()).height;
      await commit("editor-layout-style-width", "40");
      await expect.poll(async () => (await rectangle()).width).toBe(40);
      expect((await rectangle()).height).toBe(rectHeight);

      // A text turns by its rotation field.
      await page.getByTestId("editor-layout-style-width").blur();
      await page.keyboard.press("t");
      const texted = waitForTrpc(page, "courseMap.saveLayout");
      await clickMap(page, await toPage(page, toPaperMm({ x: 100, y: 120 })));
      await texted;
      await expect(page.getByTestId("editor-layout-style-flip-h")).toHaveCount(0);
      await commit("editor-layout-style-rotation", "15");
      await expect.poll(async () => ((await objects()).find((o) => o.kind === "text") as { rotationDeg?: number }).rotationDeg).toBe(15);
    } finally {
      await drop();
      await cleanup("graphics.delete", { id: graphicId });
    }
  });

  test("J9: transform handles on page objects — the knob turns (Shift in 15° steps, Escape cancels), crop mode crops by an edge, a line turns and flips", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const { sheet, drop } = await sheetFixture("Layout transform");
    const objects = () => ownObjectsOf<Record<string, unknown>>(sheet.seq);
    const png = new PNG({ width: 16, height: 8 });
    for (let i = 0; i < 128; i++) png.data.set([250, 210, 0, 255], i * 4);
    const { id: graphicId } = await trpcCall<{ id: number }>("graphics.upload", { name: `e2e-j9-${Date.now()}.png`, scope: "event", fileDataBase64: PNG.sync.write(png).toString("base64") });
    let saves = 0;
    page.on("request", (r) => { if (r.url().includes("courseMap.saveLayout")) saves++; });
    try {
      await page.goto(`/${nameId}/course-editor?mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq));
      const toPaperMm = await pageToPaperOf(page, frame);
      const screen = async (x: number, y: number) => toPage(page, toPaperMm({ x, y }));

      await page.keyboard.press("i");
      await page.getByTestId(`editor-layout-graphic-place-${graphicId}`).click();
      const placed = waitForTrpc(page, "courseMap.saveLayout");
      await clickMap(page, await screen(100, 120));
      await placed;
      const image = async () => (await objects()).find((o) => o.kind === "image") as Record<string, unknown> & { width: number; height: number; rotationDeg?: number; crop?: { width: number } };
      await expect.poll(async () => (await image())?.width).toBe(30);
      const layer = page.getByTestId("editor-tool-layer");
      const centreOf = async (id: string, n = 0) => { const b = (await layer.getByTestId(id).nth(n).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
      const centre = await screen(100, 120);

      // The knob dragged from above the centre to its right: a quarter turn clockwise, one write; undo restores.
      await expect(layer.getByTestId("editor-layout-rotate")).toHaveCount(1);
      let knob = await centreOf("editor-layout-rotate");
      const r = Math.hypot(knob.x - centre.x, knob.y - centre.y);
      let before = saves;
      const turned = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, knob, { x: centre.x + r, y: centre.y });
      await turned;
      // Within a few degrees: the press lands on the knob's pixel, not its exact centre.
      await expect.poll(async () => Math.abs(((await image()).rotationDeg ?? 0) - 90)).toBeLessThan(3);
      expect(saves - before).toBe(1);
      await page.keyboard.press("Control+z");
      await expect.poll(async () => "rotationDeg" in (await image())).toBe(false);

      // Shift snaps to 15°.
      knob = await centreOf("editor-layout-rotate");
      const snapped = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.down("Shift");
      await drag(page, knob, { x: centre.x + r * Math.sin(0.65), y: centre.y - r * Math.cos(0.65) });
      await page.keyboard.up("Shift");
      await snapped;
      await expect.poll(async () => (await image()).rotationDeg).toBeDefined();
      expect(((await image()).rotationDeg as number) % 15).toBe(0);
      await page.keyboard.press("Control+z");
      await expect.poll(async () => "rotationDeg" in (await image())).toBe(false);

      // Escape mid-drag: nothing written, the image still unturned and selected.
      knob = await centreOf("editor-layout-rotate");
      before = saves;
      await dragHold(page, knob, { x: centre.x + r, y: centre.y });
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.waitForTimeout(300);
      expect(saves).toBe(before);
      expect("rotationDeg" in (await image())).toBe(false);

      // Crop mode: a double-click shows the four edges; the right edge dragged a quarter in crops and shrinks the box in one write.
      await page.mouse.dblclick(centre.x, centre.y);
      await expect(layer.getByTestId("editor-layout-crop-edge")).toHaveCount(4);
      await expect(layer.getByTestId("editor-layout-rotate")).toHaveCount(0);
      const right = await centreOf("editor-layout-crop-edge", 1);
      const left = await centreOf("editor-layout-crop-edge", 0);
      before = saves;
      const cropped = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, right, { x: right.x - (right.x - left.x) / 4, y: right.y });
      await cropped;
      await expect.poll(async () => (await image()).crop?.width).toBeCloseTo(0.75, 1);
      expect((await image()).width).toBeCloseTo(30 * (await image()).crop!.width, 6);
      expect(saves - before).toBe(1);
      await page.keyboard.press("Control+z");
      await expect.poll(async () => "crop" in (await image())).toBe(false);
      expect((await image()).width).toBe(30);
      // Escape leaves crop mode; the image stays selected.
      await page.keyboard.press("Escape");
      await expect(layer.getByTestId("editor-layout-crop-edge")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-selected")).toHaveAttribute("data-kind", "object");
      // Another selection leaves crop mode for good: reselected, the image shows its corners and knob, no edges.
      await page.mouse.dblclick(centre.x, centre.y);
      await expect(layer.getByTestId("editor-layout-crop-edge")).toHaveCount(4);
      await clickMap(page, await screen(150, 200));
      await expect(page.getByTestId("editor-layout-selected")).not.toHaveAttribute("data-object-id", String((await image()).id));
      await clickMap(page, centre);
      await expect(layer.getByTestId("editor-layout-handle")).toHaveCount(4);
      await expect(layer.getByTestId("editor-layout-crop-edge")).toHaveCount(0);

      // A line: Turn 90° and Flip ↔ each one write, baked into its points.
      await page.keyboard.press("Escape");
      await page.keyboard.press("l");
      const lined = waitForTrpc(page, "courseMap.saveLayout");
      await clickMap(page, await screen(60, 200));
      await lined;
      const line = async () => (await objects()).find((o) => o.kind === "path" || o.kind === "line") as Record<string, unknown>;
      await expect.poll(async () => (await line()) !== undefined).toBe(true);
      await expect(page.getByTestId("editor-layout-transform-rotate90")).toBeVisible();
      const shape0 = JSON.stringify(await line());
      const rot = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-transform-rotate90").click();
      await rot;
      await expect.poll(async () => JSON.stringify(await line())).not.toBe(shape0);
      const shape1 = JSON.stringify(await line());
      const flip = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-transform-flip-h").click();
      await flip;
      await expect.poll(async () => JSON.stringify(await line())).not.toBe(shape1);
    } finally {
      await drop();
      await cleanup("graphics.delete", { id: graphicId });
    }
  });

  test("J12: Ctrl+D duplicates a page object 3 mm down-right; copy, paste at the pointer, cut; a course object's entry is refused", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const courses = await trpcCall<{ id: number }[]>("course.list", undefined, false);
    const template = await probeTemplate("Layout clipboard", frame, 5);
    const sheet = await trpcCall<{ seq: number }>("courseMap.create", {
      kind: "course", courseId: courses[0].id, templateId: template.seq, overrides: {},
      objects: [{ id: "j12-r", anchor: "page", kind: "rectangle", x: 120, y: 10, width: 20, height: 10, fillMode: "whiteout" }],
    });
    const drop = async () => { await cleanup("courseMap.delete", { id: sheet.seq }); await dropTemplate(template.seq); };
    const objects = () => ownObjectsOf<Record<string, number | string>>(sheet.seq);
    try {
      await page.goto(`/${nameId}/course-editor?mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq));
      const toPaperMm = await pageToPaperOf(page, frame);
      await expect.poll(async () => (await objects()).length).toBe(1);
      await clickMap(page, await toPage(page, toPaperMm({ x: 130, y: 15 })));
      await expect(page.getByTestId("editor-layout-selected")).toHaveAttribute("data-kind", "object");

      // Ctrl+D: one write, a copy 3 mm right and down on the page with its own id.
      const dup = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+d");
      await dup;
      await expect.poll(async () => (await objects()).length).toBe(2);
      const copy = (await objects()).find((o) => o.id !== "j12-r")!;
      expect(copy.x).toBeCloseTo(123, 6);
      expect(copy.y).toBeCloseTo(13, 6);
      expect(copy.width).toBe(20);

      // Ctrl+C, the pointer at (60, 20) on the page, Ctrl+V: a third, centred there; Ctrl+X takes it out again.
      await page.keyboard.press("Control+c");
      // A whole pixel: the mouse reports no fractions, and half a pixel is 0.3 mm on this page.
      const at = await toPage(page, toPaperMm({ x: 60, y: 20 }));
      const there = { x: Math.round(at.x), y: Math.round(at.y) };
      await page.mouse.move(there.x - 1, there.y);
      await page.mouse.move(there.x, there.y);
      const pasted = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+v");
      await pasted;
      await expect.poll(async () => (await objects()).length).toBe(3);
      const third = (await objects()).find((o) => o.id !== "j12-r" && o.id !== copy.id)!;
      expect(Math.abs(Number(third.x) + 10 - 60)).toBeLessThan(0.5);
      expect(Math.abs(Number(third.y) + 5 - 20)).toBeLessThan(0.5);
      const cut = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+x");
      await cut;
      await expect.poll(async () => (await objects()).map((o) => o.id).sort()).toEqual([copy.id, "j12-r"].sort());

      // A course object on the clipboard does not paste in Layout mode: the reason shows, nothing is written.
      await page.evaluate(() => localStorage.setItem("oxygen.editor.clipboard", JSON.stringify({
        v: 1, type: "course", event: "x", object: { kind: "oob_area", geometry: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }], props: {}, scope: { all: true }, inCourses: null },
      })));
      await page.keyboard.press("Control+v");
      await expect(page.getByTestId("editor-error")).toBeVisible({ timeout: 10000 });
      // K3: the error line is the docked panel's, not a line over the page.
      await expect(page.getByTestId("editor-layout-panel").getByTestId("editor-error")).toBeVisible();
      expect((await objects()).length).toBe(2);
      // A page image whose graphic is neither the event's nor the club's is refused too.
      await page.evaluate(() => localStorage.setItem("oxygen.editor.clipboard", JSON.stringify({
        v: 1, type: "page", event: "x", object: { id: "img", anchor: "page", kind: "image", graphicId: 987654321, x: 20, y: 20, width: 10, height: 10 },
      })));
      await page.keyboard.press("Control+v");
      await expect(page.getByTestId("editor-error")).toContainText(/graphic/i, { timeout: 10000 });
      expect((await objects()).length).toBe(2);
    } finally {
      await drop();
    }
  });

  test("P draws a polygon in clicks and a click-drag; its edge takes a vertex by double-click, Delete takes it out; the print has its curve", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const { sheet, drop } = await sheetFixture("Layout polygon");
    type Stored = { objects: { kind: string; closed?: boolean; points?: { x: number; y: number; hIn?: Pt; hOut?: Pt }[] }[] };
    const stored = () => ownObjectsOf<Stored["objects"][number]>(sheet.seq);
    try {
      const curvesBefore = (await printed(page, nameId, `maps=${sheet.seq}`)).curves;

      await page.goto(`/${nameId}/course-editor?mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq));
      const toPaperMm = await pageToPaperOf(page, frame);
      const at = async (x: number, y: number) => toPage(page, toPaperMm({ x, y }));

      // P: corners by Alt-clicks, a curve vertex by a click-drag, a smooth one by a plain click (F18), closed by a click
      // on the first vertex — one write.
      await page.getByTestId("editor-layout-tool-P").click();
      await expect(page.getByTestId("editor-layout-tool-P")).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.down("Alt");
      await clickMap(page, await at(40, 60));
      await clickMap(page, await at(90, 60));
      await page.keyboard.up("Alt");
      await drag(page, await at(90, 110), await at(100, 120));
      await clickMap(page, await at(40, 110));
      await expect(page.getByTestId("editor-tool-layer").getByTestId("editor-polygon-vertex")).toHaveCount(4);
      const drawn = waitForTrpc(page, "courseMap.saveLayout");
      await clickMap(page, await at(40, 60));
      await drawn;
      const [path] = await stored();
      expect(path).toMatchObject({ kind: "path", closed: true });
      expect(path.points).toHaveLength(4);
      expect(Math.abs(path.points![0].x - 40) + Math.abs(path.points![0].y - 60)).toBeLessThan(2);
      // The pull's handle on the page: down and to the right, as dragged.
      expect(path.points![2].hOut!.x).toBeGreaterThan(5);
      expect(path.points![2].hOut!.y).toBeGreaterThan(5);
      expect(path.points![2].hIn!.x).toBeLessThan(-5);
      // The plain click's vertex is smooth; the Alt-clicks' are corners.
      expect(path.points![3].hIn && path.points![3].hOut).toBeTruthy();
      expect(path.points!.slice(0, 2).every((v) => !v.hIn && !v.hOut)).toBe(true);
      // Selected, back in V, with the course editor's handles and grips.
      await expect(page.getByTestId("editor-layout-selected")).toHaveAttribute("data-kind", "object");
      await expect(page.getByTestId("editor-layout-tool-V")).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("editor-tool-layer").getByTestId("editor-layout-handle")).toHaveCount(4);
      await expect(page.getByTestId("editor-tool-layer").getByTestId("editor-layout-grip")).toHaveCount(4);

      // A double-click on the straight top edge: a vertex there, focused; Delete removes it again.
      const mid = await at(65, 60);
      const inserted = waitForTrpc(page, "courseMap.saveLayout");
      await page.mouse.dblclick(mid.x, mid.y);
      await inserted;
      await expect.poll(async () => (await stored())[0].points?.length).toBe(5);
      await expect(page.getByTestId("editor-tool-layer").locator('[data-testid="editor-layout-handle"][data-focused="true"]')).toHaveCount(1);
      const removed = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Delete");
      await removed;
      await expect.poll(async () => (await stored())[0].points?.length).toBe(4);
      await expect(page.getByTestId("editor-layout-object-row")).toHaveCount(1);

      // Escape discards a polygon being drawn (no write); Enter closes one from three vertices.
      await page.getByTestId("editor-layout-tool-P").click();
      await clickMap(page, await at(120, 60));
      await clickMap(page, await at(160, 60));
      await expect(page.getByTestId("editor-tool-layer").getByTestId("editor-polygon-vertex")).toHaveCount(2);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("editor-layout-tool-V")).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("editor-tool-layer").getByTestId("editor-polygon-vertex")).toHaveCount(0);
      await page.getByTestId("editor-layout-tool-P").click();
      for (const [x, y] of [[120, 60], [160, 60], [140, 100]]) await clickMap(page, await at(x, y));
      const entered = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Enter");
      await entered;
      await expect.poll(async () => (await stored()).map((o) => o.points?.length)).toEqual([4, 3]);

      // The curve prints as a Bézier (`c`) on the sheet's page.
      expect((await printed(page, nameId, `maps=${sheet.seq}`)).curves).toBeGreaterThan(curvesBefore);
    } finally {
      await drop();
    }
  });
});

test.describe("Course editor auto templates (docs/course-layout.md §5–§7)", () => {
  desktopOnly();

  test("Export ▾ makes a course's first sheet and lists the course's classes; no class scale, class sheet or Class view (K14); no template key in Layout mode (K7a)", async ({ page }) => {
    await openEditor(page);
    // A course with classes and no sheet yet.
    const courses = await trpcCall<{ id: number; name: string }[]>("course.list", undefined, false);
    const sheets = await trpcCall<{ courseId: number | null }[]>("courseMap.list", undefined, false);
    let course: { id: number; name: string } | null = null;
    let cls: { seq: number; name: string } | null = null;
    for (const c of courses) {
      if (sheets.some((s) => s.courseId === c.id)) continue;
      const classes = await trpcCall<{ seq: number; name: string }[]>("layout.classOverrides", { courseId: c.id }, false);
      if (classes.length) { course = c; cls = classes[0]; break; }
    }
    expect(course, "a course with classes and no sheet").not.toBeNull();
    await page.getByTestId("editor-course-picker").selectOption(String(course!.id));

    // Export ▾ → this course: the sheet is created first, then one page prints.
    await page.getByTestId("editor-export").click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("editor-export-course").click()]);
    expect((await analysePdf(await readFile((await download.path())!))).pages).toBe(1);
    const own = (await trpcCall<{ seq: number; courseId: number | null; class: unknown }[]>("courseMap.list", undefined, false))
      .filter((s) => s.courseId === course!.id && s.class === null);
    expect(own).toHaveLength(1);

    // Layout mode: the sheet is shown with its own page; nothing there names or moves a template (K7a).
    await page.getByTestId("editor-mode-layout").click();
    await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(own[0].seq), { timeout: 30_000 });
    for (const gone of ["editor-layout-template-badge", "editor-layout-template-key", "editor-layout-create-extra", "editor-layout-club", "editor-layout-edit-template"]) {
      await expect(page.getByTestId(gone)).toHaveCount(0);
    }
    await expect(page.getByTestId("editor-layout-paper-size")).toHaveValue("A4");
    expect(await statsRow(page, "sheet", "key")).toMatch(/^1:\d+ A4 /);

    // K14: no Classes section, so no class scale and no class sheet.
    await expect(page.getByTestId("editor-layout-classes")).toHaveCount(0);
    await expect(page.getByTestId(`editor-layout-class-scale-${cls!.seq}`)).toHaveCount(0);

    // Course mode has no Class view; Export ▾ lists the course's classes instead, and a class prints its course's map
    // with the class named (one page, the course's sheet; no class row is made for it).
    await page.getByTestId("editor-mode-course").click();
    await expect(page.getByTestId("editor-view-course")).toBeVisible();
    await expect(page.getByTestId("editor-view-class")).toHaveCount(0);
    await page.getByTestId("editor-export").click();
    await expect(page.getByTestId("editor-export-class")).toHaveCount(0);
    const classEntry = page.getByTestId(`editor-export-class-${cls!.seq}`);
    await expect(classEntry).toHaveText(`Class ${cls!.name} (PDF)`);
    const [classDownload] = await Promise.all([page.waitForEvent("download"), classEntry.click()]);
    expect(classDownload.suggestedFilename()).toMatch(/\.pdf$/);
    expect((await analysePdf(await readFile((await classDownload.path())!))).pages).toBe(1);
    expect((await trpcCall<{ courseId: number | null; class: unknown }[]>("courseMap.list", undefined, false)).filter((r) => r.courseId === course!.id && r.class !== null)).toEqual([]);

  });
});

// P7 (user 2026-11-07): a white-out outside whose shape crossed the frame turned the whole frame white (first vertex
// left of the frame) or left a white slash (crossing the bottom, first vertex inside) — the GL fill's even-odd
// triangulation (docs/bugfixes/whiteout-layout.md). Its own describe, so the parallel rows' edits above merge cleanly.
test.describe("P7: a white-out outside crossing the frame hides only what is outside its shape", () => {
  desktopOnly();
  const frame: Frame = { x: 10, y: 40, width: 190, height: 247 };

  test("Layout mode: toner savers across the left and bottom edges; a page white-out outside dragged across both", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const courses = await trpcCall<{ id: number }[]>("course.list", undefined, false);
    const template = await probeTemplate("P7 whiteout", frame, 5);
    const sheet = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: courses[0].id, templateId: template.seq, overrides: {}, objects: [] });
    // The page white-out outside: tall enough that the inside square stays in it after the drag down (page mm).
    const rect = { id: "p7-wo", kind: "rectangle", anchor: "page", x: 30, y: 150, width: 100, height: 120, fillMode: "whiteoutInverted" };
    const sheet2 = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: courses[0].id, templateId: template.seq, overrides: {}, objects: [rect] });
    const ids: number[] = [];
    try {
      const open = async (seq: number) => {
        await page.goto(`/${nameId}/course-editor?mode=layout&sheet=${seq}`);
        await editorReady(page);
        await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(seq));
        await viewSettled(page);
      };
      await open(sheet.seq);
      const toPaperMm = await pageToPaperOf(page, frame);
      const pagePt = async (x: number, y: number) => toPage(page, toPaperMm({ x, y }));
      // Two 709 squares on the map (page mm): `inside` lies in every white-out shape below, `outside` in none.
      const squareAt = (x: number, y: number) => [{ x, y }, { x: x + 20, y }, { x: x + 20, y: y + 15 }, { x, y: y + 15 }].map(toPaperMm);
      const inner = (sq: Pt[]) => ({
        minX: Math.min(...sq.map((p) => p.x)) + 2, maxX: Math.max(...sq.map((p) => p.x)) - 2,
        minY: Math.min(...sq.map((p) => p.y)) + 2, maxY: Math.max(...sq.map((p) => p.y)) - 2,
      });
      const inside = squareAt(60, 200), outside = squareAt(150, 200);
      for (const sq of [inside, outside]) {
        ids.push((await trpcCall<{ id: number }>("courseObject.create", { kind: "oob_area", geometry: sq, props: {}, scope: { all: true } })).id);
      }
      /** Purple in a square's interior, zoomed in on it (the hatch resolves into purple lines), then back out. */
      const purpleIn = async (sq: Pt[]) => {
        const r = inner(sq);
        const c = await toPage(page, { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 });
        await page.mouse.move(c.x, c.y);
        for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -200);
        await viewSettled(page);
        const ink = await inkIn(page, r, "purple");
        for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 200);
        await viewSettled(page);
        return ink;
      };
      /** Reloaded (the editor caches the objects): `inside` keeps its purple, `outside` loses it. */
      const hidesOnlyOutside = async () => {
        await expect.poll(() => purpleIn(inside), { timeout: 30000 }).toBeGreaterThan(5);
        await expect.poll(() => purpleIn(outside), { timeout: 30000 }).toBe(0);
      };
      await page.reload();
      await editorReady(page);
      await viewSettled(page);
      await expect.poll(() => purpleIn(outside), { timeout: 30000 }).toBeGreaterThan(5);

      // A toner saver whose first (leftmost) vertex is left of the frame: the whole frame went white.
      const left = [{ x: 0, y: 190 }, { x: 130, y: 190 }, { x: 130, y: 230 }, { x: 0, y: 230 }].map(toPaperMm);
      let saver = (await trpcCall<{ id: number }>("courseObject.create", { kind: "toner_saver", geometry: left, props: {}, scope: { all: true } })).id;
      ids.push(saver);
      await page.reload();
      await editorReady(page);
      await viewSettled(page);
      await hidesOnlyOutside();

      // One crossing the frame's bottom (page y 287) with its first vertex inside: a white slash.
      await cleanup("courseObject.delete", { id: saver });
      ids.splice(ids.indexOf(saver), 1);
      const below = [{ x: 40, y: 190 }, { x: 130, y: 190 }, { x: 130, y: 297 }, { x: 40, y: 297 }].map(toPaperMm);
      saver = (await trpcCall<{ id: number }>("courseObject.create", { kind: "toner_saver", geometry: below, props: {}, scope: { all: true } })).id;
      ids.push(saver);
      await page.reload();
      await editorReady(page);
      await viewSettled(page);
      await hidesOnlyOutside();
      await cleanup("courseObject.delete", { id: saver });
      ids.splice(ids.indexOf(saver), 1);

      // The page white-out outside, dragged with V past the frame's bottom, then past its left edge.
      await open(sheet2.seq);
      await hidesOnlyOutside();
      type Stored = { objects: { id: string; x: number; y: number; width: number; height: number }[] };
      const stored = async () => (await ownObjectsOf<Stored["objects"][number]>(sheet2.seq)).find((o) => o.id === rect.id)!;
      let saved = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, await pagePt(100, 240), await pagePt(100, 270));
      await saved;
      await expect.poll(async () => { const o = await stored(); return o.y + o.height; }).toBeGreaterThan(frame.y + frame.height);
      await hidesOnlyOutside();
      saved = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, await pagePt(100, 240), await pagePt(70, 240));
      await saved;
      await expect.poll(async () => (await stored()).x).toBeLessThan(frame.x);
      expect((await stored()).y).toBeLessThan(200);
      await hidesOnlyOutside();
    } finally {
      for (const id of ids) await cleanup("courseObject.delete", { id });
      await cleanup("courseMap.delete", { id: sheet.seq });
      await cleanup("courseMap.delete", { id: sheet2.seq });
      await dropTemplate(template.seq);
    }
  });
});

test.describe("F11: description sheets (docs/course-print.md §6.4)", () => {
  desktopOnly();

  test("Export ▾ → Description sheets… → two classes, two copies each: one A4 page per class", async ({ page }) => {
    await openEditor(page);
    const classes = (await trpcCall<{ id: number; name: string; courseIds: number[] }[]>("class.list", undefined, false)).filter((c) => c.courseIds.length > 0);
    expect(classes.length, "classes with a course").toBeGreaterThanOrEqual(2);
    const [a, b] = classes;

    await page.getByTestId("editor-export").click();
    await page.getByTestId("editor-export-descriptions").click();
    const dialog = page.getByTestId("editor-descriptions-dialog");
    await expect(dialog).toBeVisible();
    // Focus starts inside the dialog, and Tab keeps it there.
    await expect(dialog.locator(":focus")).toHaveCount(1);
    for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
    await expect(dialog.locator(":focus")).toHaveCount(1);
    // Every class with a course is checked by default.
    for (const c of classes) await expect(dialog.getByTestId(`editor-descriptions-class-${c.id}`)).toBeChecked();
    await dialog.getByTestId("editor-descriptions-none").click();
    await expect(dialog.getByTestId("editor-descriptions-download")).toBeDisabled();
    await dialog.getByTestId(`editor-descriptions-class-${a.id}`).check();
    await dialog.getByTestId(`editor-descriptions-class-${b.id}`).check();
    await dialog.getByTestId("editor-descriptions-copies-value").fill("2");
    await expect(dialog.getByTestId("editor-descriptions-copies-n")).toBeChecked();
    // A tool's key typed in the dialog arms no tool (the editor's single keys are inert while it is open).
    await dialog.getByTestId("editor-descriptions-copies-value").press("k");
    await expect(page.getByTestId("editor-tool-K")).not.toHaveAttribute("aria-pressed", "true");
    await dialog.getByTestId("editor-descriptions-cell").selectOption("5");

    const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByTestId("editor-descriptions-download").click()]);
    expect(download.suggestedFilename()).toMatch(/_descriptions\.pdf$/);
    const pdf = await analysePdf(await readFile((await download.path())!));
    expect(pdf.pages).toBe(2);
    expect(pdf.sizeMm).toEqual([210, 297]);
    await expect(dialog).toHaveCount(0);

    // Escape closes the dialog and nothing else.
    await page.getByTestId("editor-export").click();
    await page.getByTestId("editor-export-descriptions").click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("editor-page")).toBeVisible();
  });
});

// F10, K11 (docs/course-layout.md §8 "In the Maps list"): the Maps list's Setter maps group makes setter maps for the
// whole event; Move to next setter, Recalculate, Export ▾ Setter maps. Its own describe at the end of the file, so
// the parallel rows' edits above merge cleanly.
test.describe("F10: setter maps (docs/course-layout.md §8)", () => {
  desktopOnly();

  type Listed = { seq: number; kind: string; courseId: number | null; windowCenter: Pt | null; template: { autoKey: string | null } | null; setter: { index: number; controls: number[] } | null };
  const setterSheets = async () =>
    (await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((s) => s.kind === "setter" && s.courseId === null).sort((a, b) => a.setter!.index - b.setter!.index);
  /** What a call sent: its input, by its place in the batch. */
  const inputOf = (resp: Response, procedure: string): unknown => {
    const body = resp.request().postDataJSON() as Record<string, unknown>;
    return body[String(trpcProcedures(resp.url()).indexOf(procedure))];
  };

  test.afterEach(async () => {
    for (const s of await setterSheets()) await trpcCall("courseMap.delete", { id: s.seq });
  });

  test("the Maps list's Setter maps group, with a course's map shown: Generate 2 for the whole event, the shown setter map's controls behind a disclosure, a control moved to the next setter and back, Recalculate, Regenerate asks, two pages", async ({ page }) => {
    await openEditor(page);
    for (const s of await setterSheets()) await trpcCall("courseMap.delete", { id: s.seq });
    // A course's own map is shown: setter maps are the event's, whatever map that is (until K11 this made the
    // course's setter maps).
    const [a] = await rootCourses();
    if (!(await listRows()).some((r) => r.kind === "course" && r.courseId === a.id)) await trpcCall("layout.autoSheets", { courseId: a.id });
    await page.goto(`/${nameIdOf(page)}/course-editor?course=${a.id}&mode=layout`);
    await editorReady(page);
    const courseEntry = entry(page, `course:${a.id}`);
    await expect(courseEntry).toHaveAttribute("aria-current", "true", { timeout: 30_000 });
    let dialogs = 0;
    page.on("dialog", (d) => { dialogs += 1; void d.accept(); });

    // The group is there without a setter map: it is where they are made. The panel has no Setter maps section.
    const group = page.getByTestId("editor-maps-group-setter");
    const rows = group.getByTestId("editor-maps-entry");
    await expect(group).toBeVisible();
    await expect(rows).toHaveCount(0);
    await expect(page.getByTestId("editor-layout-panel").getByTestId("editor-layout-setter-generate")).toHaveCount(0);
    for (const gone of ["editor-layout-setter", "editor-layout-setter-scope", "editor-layout-setter-count", "editor-layout-setter-none"]) await expect(page.getByTestId(gone), gone).toHaveCount(0);

    // The number field keeps its own keys: an arrow steps the number and moves no entry; Enter picks nothing.
    const field = group.getByTestId("editor-layout-setter-groups");
    const generate = group.getByTestId("editor-layout-setter-generate");
    await expect(field).toHaveValue("2");
    await expect(generate).toHaveText("Generate");
    // Distribute controls (K19b) is in place before there is a setter map: disabled, its title says why.
    const distribute = page.getByTestId("editor-layout-setter-distribute");
    await expect(distribute).toBeDisabled();
    await expect(distribute).toHaveAttribute("title", "Generate setter maps first");
    await field.focus();
    await page.keyboard.press("ArrowUp");
    await expect(field).toHaveValue("3");
    await expect(field).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(field).toHaveValue("2");
    await expect(courseEntry).toHaveAttribute("aria-current", "true");

    // Held while the template gallery is open, as the page's other writes are.
    await page.getByTestId("editor-layout-load-template").click();
    await expect(generate).toBeDisabled();
    await expect(field).toBeDisabled();
    await page.getByTestId("editor-layout-templates-close").click();
    await expect(generate).toBeEnabled();

    // Generate: one call that names no course, no question the first time, the first new map opens. By a held
    // Enter: the key's repeats press nothing, so one call goes out.
    let generates = 0;
    page.on("request", (r) => { generates += trpcProcedures(r.url()).filter((p) => p === "layout.setterMaps").length; });
    const generated = waitForTrpc(page, "layout.setterMaps");
    await generate.focus();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    expect(inputOf(await generated, "layout.setterMaps")).toEqual({ groups: 2 });
    await expect(rows).toHaveCount(2, { timeout: 30_000 });
    expect(dialogs).toBe(0);
    expect(generates).toBe(1);
    const [s1, s2] = await setterSheets();
    expect((await listRows()).filter((r) => r.kind === "setter").map((r) => r.courseId)).toEqual([null, null]);
    await expect(rows.nth(0)).toHaveAttribute("data-sheet", String(s1.seq));
    await expect(rows.nth(0)).toHaveText("Setter 1");
    expect(s1.setter!.controls.length + s2.setter!.controls.length).toBeGreaterThan(2);
    for (const s of [s1, s2]) expect(s.template?.autoKey).toMatch(/^A4-(portrait|landscape)-(4000|5000|7500|10000|15000)$/);
    // The first opens: the list, the inspector and the top bar name the same map. An event's setter map has the
    // five sections and Show names in Paper.
    const scope = page.getByTestId("editor-layout-scope");
    await expect(scope).toHaveAttribute("data-sheet", String(s1.seq), { timeout: 30_000 });
    await expect(rows.nth(0)).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("editor-map-name")).toHaveText("Setter 1");
    await expect(generate).toHaveText("Regenerate");
    await expect(page.getByTestId("editor-layout-sheet").getByTestId("editor-layout-control-names")).toHaveCount(1);

    // Its controls are under its entry, behind one disclosure that is closed at first.
    const controls = group.getByTestId("editor-layout-setter-controls");
    await expect(controls).toHaveAttribute("data-sheet", String(s1.seq));
    await expect(controls).toHaveAttribute("data-open", "false");
    await expect(page.getByTestId("editor-layout-setter-control")).toHaveCount(0);
    const toggle = controls.getByTestId("editor-layout-setter-controls-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // It names the list it opens only while there is one.
    expect(await toggle.getAttribute("aria-controls")).toBeNull();
    await toggle.click();
    await expect(controls.getByTestId("editor-layout-setter-control")).toHaveCount(s1.setter!.controls.length);
    await expect(controls.locator(`#${await toggle.getAttribute("aria-controls")}`)).toHaveCount(1);

    // Setter 2: its controls, the disclosure still open; Move to next setter wraps to setter 1; undo moves it back.
    await rows.nth(1).click();
    await expect(scope).toHaveAttribute("data-sheet", String(s2.seq), { timeout: 30_000 });
    await expect(controls).toHaveAttribute("data-sheet", String(s2.seq));
    await expect(controls).toHaveAttribute("data-open", "true");
    const control = controls.getByTestId("editor-layout-setter-control").first();
    await expect(control).toBeVisible();
    const id = Number(await control.getAttribute("data-control-id"));
    // By the keyboard: the pressed button leaves with its control, and the disclosure takes the focus.
    const moved = waitForTrpc(page, "layout.moveToSetter");
    await control.getByTestId("editor-layout-setter-move").focus();
    await page.keyboard.press("Enter");
    await moved;
    await expect.poll(async () => (await setterSheets())[0].setter!.controls.includes(id), { timeout: 15000 }).toBe(true);
    expect((await setterSheets())[1].setter!.controls).not.toContain(id);
    await expect(page.locator(`[data-testid="editor-layout-setter-control"][data-control-id="${id}"]`)).toHaveCount(0, { timeout: 15000 });
    await expect(toggle).toBeFocused();
    const back = waitForTrpc(page, "layout.moveToSetter");
    await page.getByTestId("editor-undo").click();
    await back;
    await expect.poll(async () => (await setterSheets())[1].setter!.controls.includes(id), { timeout: 15000 }).toBe(true);

    // Recalculate: a moved window comes back to the group's centre (window centre NULL).
    await trpcCall("courseMap.update", { id: s2.seq, windowCenter: { x: 1, y: 1 } });
    const recalculated = waitForTrpc(page, "layout.recalculateSheet");
    await page.getByTestId("editor-layout-recalculate").click();
    await recalculated;
    expect((await setterSheets())[1].windowCenter).toBeNull();

    // Export ▾ Setter maps: one A4 page per setter sheet.
    await page.getByTestId("editor-export").click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("editor-export-setter").click()]);
    const pdf = await analysePdf(await readFile((await download.path())!));
    expect(pdf.pages).toBe(2);
    expect([...pdf.sizeMm].sort((a, b) => a - b)).toEqual([210, 297]);

    // Regenerate replaces them, after a question.
    const again = waitForTrpc(page, "layout.setterMaps");
    await generate.click();
    await again;
    expect(dialogs).toBe(1);
    await expect.poll(async () => (await setterSheets()).map((s) => s.seq).some((seq) => seq === s1.seq || seq === s2.seq), { timeout: 15_000 }).toBe(false);
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute("aria-current", "true", { timeout: 30_000 });
  });

  test("Show names on a setter sheet (course-layout.md §8): the sheet's checkbox labels \"<code> - <name>\", is stored on the sheet and kept by Generate", async ({ page }) => {
    // The editor first: it seeds the courses and the map the sheets group.
    await openEditor(page);
    await trpcCall("layout.setterMaps", { groups: 2 });
    const [s1] = await setterSheets();
    const id = s1.setter!.controls.find((c) => c >= 31)!;
    await trpcCall("control.update", { id, name: "K" });
    try {
      await page.reload();
      await editorReady(page);
      await page.getByTestId("editor-mode-layout").click();
      const rows = page.getByTestId("editor-maps-group-setter").getByTestId("editor-maps-entry");
      await expect(rows).toHaveCount(2, { timeout: 30_000 });
      await rows.nth(0).click();
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(s1.seq), { timeout: 30_000 });
      const box = page.getByTestId("editor-layout-control-names");
      const label = page.locator(`[data-testid="course-label"][data-site-id="${id}"]`);
      await expect(box).not.toBeChecked();
      await expect(label).toHaveAttribute("data-text", String(id), { timeout: 15000 });
      const saved = waitForTrpc(page, "courseMap.saveLayout");
      await box.check();
      await saved;
      await expect(label).toHaveAttribute("data-text", `${id} - K`, { timeout: 15000 });
      type Resolved = { sheet: { controlNames: boolean } | null };
      expect((await trpcCall<Resolved>("courseMap.resolveSheet", { seq: s1.seq }, false)).sheet?.controlNames).toBe(true);
      // Undo: one Layout gesture.
      const undone = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-undo").click();
      await undone;
      await expect(box).not.toBeChecked({ timeout: 15000 });
      await expect(label).toHaveAttribute("data-text", String(id), { timeout: 15000 });
      // Generate again keeps the option.
      // (Set from the page: the map stores its own layout since the first write, K7a, so the fields form is refused.)
      const again = waitForTrpc(page, "courseMap.saveLayout");
      await box.check();
      await again;
      await trpcCall("layout.setterMaps", { groups: 2 });
      for (const s of await setterSheets()) {
        expect((await trpcCall<Resolved>("courseMap.resolveSheet", { seq: s.seq }, false)).sheet?.controlNames).toBe(true);
      }
    } finally {
      await cleanup("control.update", { id, name: "" });
    }
  });

  // CRS-002: a control placed after Generate is in no setter map; the Maps list's group says so, whatever map is
  // shown, and one click adds it.
  test("a control added after generation is flagged in the Maps list and added to the nearest setter map", async ({ page }) => {
    await trpcCall("layout.setterMaps", { groups: 2 });
    const before = (await setterSheets()).reduce((n, s) => n + s.setter!.controls.length, 0);
    const added = await trpcCall<{ id: number }>("control.create", { codes: "977", xpos: 40, ypos: 30 });
    try {
      await openEditor(page);
      // A course's map is shown, not a setter map: the warning is the event's.
      const [a] = await rootCourses();
      await page.goto(`/${nameIdOf(page)}/course-editor?course=${a.id}&mode=layout`);
      await editorReady(page);
      await expect(entry(page, `course:${a.id}`)).toHaveAttribute("aria-current", "true", { timeout: 30_000 });
      const warning = page.getByTestId("editor-maps-group-setter").getByTestId("editor-layout-setter-unassigned");
      await expect(warning).toBeVisible({ timeout: 30_000 });
      await expect(warning).toContainText("977");
      // By the keyboard: the warning leaves with its button, and Generate takes the focus.
      const adopted = waitForTrpc(page, "layout.adoptToSetters");
      await page.getByTestId("editor-layout-setter-adopt").focus();
      await page.keyboard.press("Enter");
      expect(inputOf(await adopted, "layout.adoptToSetters")).toEqual({});
      await expect(warning).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId("editor-layout-setter-generate")).toBeFocused();
      const after = await setterSheets();
      expect(after.reduce((n, s) => n + s.setter!.controls.length, 0)).toBe(before + 1);
      expect(after.some((s) => s.setter!.controls.includes(added.id))).toBe(true);
    } finally {
      await trpcCall("control.delete", { id: added.id });
    }
  });
});

test.describe("F12: a legacy map-anchored white-out is a course object (docs/course-layer.md §3.6, §8)", () => {
  desktopOnly();

  test("seeded on a sheet and migrated: listed in Course mode scoped to the sheet's course, white on the canvas, printed; the sheet keeps its page objects", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const courses = await trpcCall<{ id: number; name: string }[]>("course.list", undefined, false);
    const course = courses[0];
    await page.getByTestId("editor-course-picker").selectOption(await courseIdByName(page, course.name));
    await viewSettled(page);
    const template = await probeTemplate("F12 legacy");
    const sheet = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: template.seq, overrides: {}, objects: [] });
    const moved: number[] = [];
    try {
      const before = await printed(page, nameId, `maps=${sheet.seq}`);
      // A white-out and a 709 area beside it, near the view's centre (paper mm), where the map has ink.
      const c = await viewCentre(page);
      const x = c.x / 1000 - 30, y = c.y / 1000 - 8;
      const inner = { minX: x + 2, maxX: x + 18, minY: y + 2, maxY: y + 13 };
      await expect.poll(() => inkIn(page, inner, "map"), { timeout: 30000 }).toBeGreaterThan(20);
      const inkBefore = await inkIn(page, inner, "map");
      const pageText = { id: "f12-page", anchor: "page", kind: "text", x: 12, y: 20, text: "{course}", fontSizeMm: 4, color: "#000000" };
      const kept = await migrateLegacySheetObjects(nameId, sheet.seq, [
        { id: "f12-wo", anchor: "map", kind: "rectangle", x, y, width: 20, height: 15, fillMode: "whiteout" },
        { id: "f12-oob", anchor: "map", kind: "rectangle", x: x + 40, y, width: 20, height: 15, fillMode: "outOfBounds" },
        pageText,
      ]);
      expect(kept).toEqual([pageText]);

      // The editor caches the objects: reloaded, it holds them as course objects scoped to the course.
      await page.reload();
      await editorReady(page);
      const rows = page.locator('[data-testid="editor-object-row"]');
      /** The migrated object of `kind` whose first vertex is `at`: its public id and wire scope. */
      const find = async (kind: string, at: Pt) => {
        for (const r of await rows.all()) {
          const g = await geometryOf(r);
          if ((await r.getAttribute("data-object-kind")) === kind && g.length === 4 && Math.abs(g[0].x - at.x) < 1e-6 && Math.abs(g[0].y - at.y) < 1e-6) {
            return { id: Number(await r.getAttribute("data-object-id")), scope: await r.getAttribute("data-scope") };
          }
        }
        return null;
      };
      const scope = JSON.stringify({ courses: [course.id], classes: [] });
      await expect.poll(async () => (await find("whiteout", { x, y }))?.scope, { timeout: 15000 }).toBe(scope);
      for (const [kind, at] of [["whiteout", { x, y }], ["oob_area", { x: x + 40, y }]] as const) {
        const o = await find(kind, at);
        expect(o?.scope, kind).toBe(scope);
        moved.push(o!.id);
      }
      // Drawn with the course: the white-out covers the map's ink under it (a course leg across it may leave an
      // anti-aliased pixel that is not purple enough to count as overprint).
      await page.getByTestId("editor-course-picker").selectOption(await courseIdByName(page, course.name));
      await viewSettled(page);
      await expect.poll(() => inkIn(page, inner, "map"), { timeout: 30000 }).toBeLessThanOrEqual(Math.min(3, inkBefore / 10));

      // Printed from course_objects: the course's sheet gains the 709 hatch; one page.
      const after = await printed(page, nameId, `maps=${sheet.seq}`);
      expect(after.pages).toBe(1);
      expect(after.hatches).toBeGreaterThan(before.hatches);
    } finally {
      for (const id of moved) await cleanup("courseObject.delete", { id });
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });
});

// K1 (docs/course-layout.md §2 "The Maps list", "What is shown"; research 11-layout-model §1 issues 1, 2, 4): one docked
// list is the only chooser of what Layout shows. Its own describe at the end of the file.
// ─── K1, K2: the Maps list and what its maps draw ────────────────────────────


/** Two courses with a sheet each on one template, the event's two setter maps, the all-controls sheet. */
async function fixture() {
  const [a, b] = await rootCourses();
  const template = await probeTemplate("K1");
  const made: number[] = [];
  const sheet = async (input: Record<string, unknown>) => {
    const row = await trpcCall<{ seq: number }>("courseMap.create", { templateId: template.seq, overrides: {}, objects: [], ...input });
    made.push(row.seq);
    return row.seq;
  };
  for (const c of [a, b]) {
    if (!(await listRows()).some((r) => r.kind === "course" && r.courseId === c.id && r.class === null && r.templateId !== null)) await sheet({ kind: "course", courseId: c.id });
  }
  if (!(await listRows()).some((r) => r.kind === "all_controls")) await sheet({ kind: "all_controls" });
  await trpcCall("layout.setterMaps", { groups: 2 });
  const setters = (await listRows()).filter((r) => r.kind === "setter" && r.courseId === null).sort((x, y) => x.setter!.index - y.setter!.index);
  return {
    a, b, template, setters, sheet,
    drop: async () => {
      for (const r of await listRows()) if (r.kind === "setter") await cleanup("courseMap.delete", { id: r.seq });
      for (const seq of made) await cleanup("courseMap.delete", { id: seq });
      await dropTemplate(template.seq);
    },
  };
}

test.describe("K1: the Maps list", () => {
  desktopOnly();

  const entries = (page: Page): Locator => page.getByTestId("editor-maps-entry");
  const paperLine = (page: Page): Locator => page.getByTestId("editor-tool-layer").getByTestId("editor-layout-paper-line");
  /**
   * Give the event's map a meridian tilt of `tiltDeg` as the page sees it: `course.mapMetadata` answers a paper-north
   * part `tiltDeg` short of its north offset, and every sheet `courseMap.resolveSheet` answers has its window turned
   * by `-tiltDeg` (resolve-layout.ts). Call it before the page opens the editor.
   */
  async function tiltedMap(page: Page, tiltDeg: number): Promise<void> {
    type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
    const tilt = (v: Json): Json => {
      if (Array.isArray(v)) return v.map(tilt);
      if (v === null || typeof v !== "object") return v;
      const o: { [k: string]: Json } = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tilt(x)]));
      if ("cutRotationDeg" in o) {
        const north = typeof o.northOffset === "number" ? o.northOffset : 7;
        return { ...o, northOffset: north, cutRotationDeg: north - tiltDeg };
      }
      const w = o.window;
      if (w !== null && typeof w === "object" && !Array.isArray(w) && typeof w.minX === "number") return { ...o, window: { ...w, rotationDeg: -tiltDeg } };
      return o;
    };
    await page.route((url) => trpcProcedures(url.href).some((p) => p === "course.mapMetadata" || p === "courseMap.resolveSheet"), async (route) => {
      const res = await route.fetch();
      const body = (await res.json().catch(() => undefined)) as Json | undefined;
      if (body === undefined) return route.fulfill({ response: res });
      await route.fulfill({ response: res, json: tilt(body) });
    });
  }

  /**
   * The paper line against the paper's top edge on the screen: `lean` is the angle between the two in degrees, `edge`
   * the top edge's own angle (0 = level), `view` the viewer's turn (the map's meridian tilt undone), and `along` /
   * `above` where the text starts from the paper's top-left corner, in px along the edge and square to it (away
   * from the paper). Null until both are drawn.
   */
  const paperLineOnScreen = (page: Page): Promise<{ lean: number; edge: number; view: number; along: number; above: number } | null> => page.evaluate(() => {
    const layer = document.querySelector('[data-testid="editor-tool-layer"]');
    const text = layer?.querySelector<SVGTextElement>('[data-testid="editor-layout-paper-line"]');
    const paper = layer?.querySelector<SVGPathElement>('[data-testid="editor-layout-paper"]');
    const tm = text?.getScreenCTM(), pm = paper?.getScreenCTM();
    const corners = paper?.getAttribute("d")?.match(/-?\d+(\.\d+)?,-?\d+(\.\d+)?/g);
    if (!text || !tm || !pm || !corners || corners.length < 2) return null;
    const deg = (y: number, x: number) => (Math.atan2(y, x) * 180) / Math.PI;
    // The paper's path starts at the page's top-left corner and goes to its top-right one.
    const [a, b] = corners.slice(0, 2).map((q) => {
      const [x, y] = q.split(",").map(Number);
      return new DOMPoint(x, y).matrixTransform(pm);
    });
    const start = new DOMPoint(Number(text.getAttribute("x")), Number(text.getAttribute("y"))).matrixTransform(tm);
    const len = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    const dx = start.x - a.x, dy = start.y - a.y;
    return {
      lean: deg(tm.b, tm.a) - deg(uy, ux), edge: deg(uy, ux), view: Number(document.querySelector('[data-testid="map-viewer"]')!.getAttribute("data-rotation")),
      along: dx * ux + dy * uy, above: dx * uy - dy * ux,
    };
  });
  /** The angle on the screen of the first setter number's digits, degrees (0 = level); null while none is drawn. */
  const setterNumberOnScreen = (page: Page): Promise<number | null> => page.evaluate(() => {
    const m = document.querySelector<SVGTextElement>('[data-testid="editor-layout-setter-number"] text')?.getScreenCTM();
    return m ? (Math.atan2(m.b, m.a) * 180) / Math.PI : null;
  });

  /** `entry` is the one shown map: the list's current entry, the inspector's sheet and the top bar's name agree. */
  async function expectShown(page: Page, shown: Locator): Promise<void> {
    await expect(shown).toHaveAttribute("aria-current", "true", { timeout: 30_000 });
    await expect(page.locator('[data-testid="editor-maps-entry"][aria-current="true"]')).toHaveCount(1);
    const seq = (await shown.getAttribute("data-sheet"))!;
    expect(seq).toMatch(/^\d+$/);
    await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", seq, { timeout: 30_000 });
    await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "sheet");
    await expect(page.getByTestId("editor-map-name")).toHaveText((await shown.locator("span").first().innerText()).trim());
    await expect(page.getByTestId("editor-map-name")).toHaveAttribute("data-kind", "map");
    await expect.poll(() => new URL(page.url()).searchParams.get("sheet")).toBe(seq);
  }

  test("issue 1, the stuck sheet: a setter map, All controls and a class map each give way to the next pick, and to a course picked in Course mode", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    // An old class row (docs/course-layout.md §6 "Old class rows", K14), of a course that has a sheet of its own too.
    let withClass: { id: number } | null = null;
    let cls: { seq: number } | null = null;
    try {
      for (const c of await rootCourses()) {
        const classes = await trpcCall<{ seq: number }[]>("layout.classOverrides", { courseId: c.id }, false);
        if (classes.length) { withClass = c; cls = classes[0]; break; }
      }
      expect(cls, "a fixture course with a class").not.toBeNull();
      if (!(await listRows()).some((r) => r.kind === "course" && r.courseId === withClass!.id && r.class === null)) await f.sheet({ kind: "course", courseId: withClass!.id });
      await markOldClassRow(nameId, await f.sheet({ kind: "course", courseId: withClass!.id, name: "Old class layout" }), cls!.seq);
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout`);
      await editorReady(page);
      await expectShown(page, entry(page, `course:${f.a.id}`));

      // A setter map, then a course, then the other setter map: each pick is one click.
      await entryOfSheet(page, f.setters[1].seq).click();
      await expectShown(page, entryOfSheet(page, f.setters[1].seq));
      await expect(page.getByTestId("editor-map-name")).toHaveText("Setter 2");
      // An event map leaves the course alone.
      expect(new URL(page.url()).searchParams.get("course")).toBe(String(f.a.id));
      await entry(page, `course:${f.b.id}`).click();
      await expectShown(page, entry(page, `course:${f.b.id}`));
      await expect.poll(() => new URL(page.url()).searchParams.get("course")).toBe(String(f.b.id));
      await entryOfSheet(page, f.setters[0].seq).click();
      await expectShown(page, entryOfSheet(page, f.setters[0].seq));

      // With the setter map shown: Course mode, another course, Layout again — that course's map, not the setter map.
      await page.getByTestId("editor-mode-course").click();
      // The entry picked in Layout selected its course for the other modes.
      await expect(page.getByTestId("editor-course-picker")).toHaveValue(String(f.b.id));
      await page.getByTestId("editor-course-picker").selectOption(String(f.a.id));
      await page.getByTestId("editor-mode-layout").click();
      await expectShown(page, entry(page, `course:${f.a.id}`));

      // All controls gives way the same: to a course picked in Course mode, and the pick does not come back with
      // the course it was made under (A, then B, then A again shows A's map)…
      await entry(page, "all-controls").click();
      await expectShown(page, entry(page, "all-controls"));
      await expect(page.getByTestId("editor-map-name")).toHaveText("All controls");
      await page.getByTestId("editor-mode-course").click();
      await page.getByTestId("editor-course-picker").selectOption(String(f.b.id));
      await page.getByTestId("editor-course-picker").selectOption(String(f.a.id));
      await page.getByTestId("editor-mode-layout").click();
      await expectShown(page, entry(page, `course:${f.a.id}`));
      // …and to a list entry.
      await entry(page, "all-controls").click();
      await expectShown(page, entry(page, "all-controls"));
      await entry(page, `course:${f.b.id}`).click();
      await expectShown(page, entry(page, `course:${f.b.id}`));

      // An old class row is indented under its course, tagged as one, and gives way too.
      const classEntry = page.locator(`[data-testid="editor-maps-entry"][data-kind="class"][data-course="${withClass!.id}"]`).first();
      await classEntry.click();
      await expectShown(page, classEntry);
      await expect.poll(() => new URL(page.url()).searchParams.get("course")).toBe(String(withClass!.id));
      await expect(classEntry.getByTestId("editor-maps-entry-tag")).toHaveText("old class layout");
      await page.getByTestId("editor-mode-course").click();
      await page.getByTestId("editor-course-picker").selectOption(String(f.b.id));
      await page.getByTestId("editor-mode-layout").click();
      await expectShown(page, entry(page, `course:${f.b.id}`));
      await classEntry.click();
      await expectShown(page, classEntry);
      await entry(page, `course:${f.a.id}`).click();
      await expectShown(page, entry(page, `course:${f.a.id}`));
    } finally {
      for (const r of await listRows()) if (r.class !== null && r.courseId === withClass!.id) await cleanup("courseMap.delete", { id: r.seq });
      await f.drop();
    }
  });

  test("issue 2, no template view (K7a): a map is the only thing Layout mode shows; an old template link opens the course's map and loses its param", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const second = await f.sheet({ kind: "course", courseId: f.a.id, name: "K1 second" });
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout`);
      await editorReady(page);
      for (const seq of [second, f.setters[1].seq]) {
        await entryOfSheet(page, seq).click();
        await expectShown(page, entryOfSheet(page, seq));
        await expect(paperLine(page)).toHaveText(/^A4 · (Portrait|Landscape) · 1:[\d\s]+$/);
        // Nothing leads into a template, and the top bar names the map.
        await expect(page.getByTestId("editor-layout-edit-template")).toHaveCount(0);
        await expect(page.getByTestId("editor-layout-template-back")).toHaveCount(0);
        await expect(page.getByTestId("editor-map-name")).toHaveAttribute("data-kind", "map");
      }
      // An old link to a template: the selected course's map is shown, as with no param, and `template` is not written back.
      const template = (await readTemplates())[0]!;
      await page.goto(`/${nameId}/course-editor?course=${f.b.id}&mode=layout&template=${template.seq}`);
      await editorReady(page);
      await expectShown(page, entry(page, `course:${f.b.id}`));
      await expect(page.getByTestId("editor-map-name")).toHaveAttribute("data-kind", "map");
      await expect.poll(() => new URL(page.url()).searchParams.get("template")).toBeNull();
      await expect(paperLine(page)).not.toHaveText(/^Template /);
    } finally {
      await f.drop();
    }
  });

  for (const TILT of [3, -3]) {
    test(`the paper line on a map with a meridian tilt of ${TILT}°: on the paper's top edge from its top-left corner, not leaning with the map; a setter number reads level`, async ({ page }) => {
      // The test map has no meridian tilt, so the answers that carry one are given one on their way to the page: the
      // viewer turns by it (`course.mapMetadata`) and the page's window is turned back (`courseMap.resolveSheet`),
      // which leaves the paper level on the screen, as on a real tilted map (docs/bugfixes/layout-paper-line-leans.md).
      await tiltedMap(page, TILT);
      await openEditor(page);
      const nameId = nameIdOf(page);
      const f = await fixture();
      try {
        await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout`);
        await editorReady(page);
        for (const seq of [undefined, f.setters[1].seq]) {
          if (seq !== undefined) {
            await entryOfSheet(page, seq).click();
            await expectShown(page, entryOfSheet(page, seq));
          }
          await expect(paperLine(page)).toHaveText(/^A4 · (Portrait|Landscape) · 1:[\d\s]+$/);
          await expect(async () => {
            const at = (await paperLineOnScreen(page))!;
            // The mock reached the viewer and the sheet: the view is turned and the paper is level.
            expect(Math.abs(at.view)).toBeCloseTo(Math.abs(TILT), 6);
            expect(Math.abs(at.edge)).toBeLessThan(0.2);
            // The line: along the edge, starting at the paper's top-left corner, 6 px above it.
            expect(Math.abs(at.lean)).toBeLessThan(0.2);
            expect(Math.abs(at.along)).toBeLessThan(1.5);
            expect(Math.abs(at.above - 6)).toBeLessThan(1.5);
          }).toPass({ timeout: 10_000 });
        }
        // The setter number on its disc (K19b) is a text of the same layer: its digits read level too.
        await page.getByTestId("editor-layout-setter-distribute").click();
        await expect.poll(async () => { const deg = await setterNumberOnScreen(page); return deg === null ? null : Math.abs(deg) < 0.2; }).toBe(true);
      } finally {
        await f.drop();
      }
    });
  }

  test("issue 4, one list of everything: every sheet exactly once, the course's other sheets nested, a course without a sheet and a sheet without a layout tagged", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    // A course without any sheet; one whose only sheet has no template (both go with the next reseed).
    const stamp = Date.now() % 100000;
    const noRows = { name: `K1 none ${stamp}`, id: (await trpcCall<{ id: number }>("course.create", { name: `K1 none ${stamp}` })).id };
    const bareCourse = { name: `K1 bare ${stamp}`, id: (await trpcCall<{ id: number }>("course.create", { name: `K1 bare ${stamp}` })).id };
    const courses = await rootCourses();
    let bare: number | null = null;
    try {
      const second = await f.sheet({ kind: "course", courseId: f.a.id, name: "K1 second" });
      // An old setter map of one course (K11): nothing makes one any more, so the row is written.
      await insertOldSetterRow(nameId, f.setters[0].seq, f.b.id);
      // An older map without a template: no procedure makes one (K7b), so the row is written.
      bare = (await insertLegacySheet({ courseId: bareCourse.id, templateId: null })).seq;

      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout`);
      await editorReady(page);
      await expectShown(page, entry(page, `course:${f.a.id}`));
      const list = page.getByTestId("map-panel").getByTestId("editor-maps-list");
      await expect(list).toBeVisible();

      // Every row of courseMap.list is an entry, once.
      const rows = await listRows();
      await expect(entries(page).first()).toBeVisible();
      const shownSeqs = (await entries(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-sheet") ?? ""))).filter((s) => s !== "").map(Number);
      expect([...shownSeqs].sort((x, y) => x - y)).toEqual(rows.map((r) => r.seq).sort((x, y) => x - y));
      // Every root course is an entry, in the course list's order, with or without a sheet.
      const courseKeys = await page.getByTestId("editor-maps-group-courses").locator('[data-testid="editor-maps-entry"][data-kind="course"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-key")));
      expect(courseKeys).toEqual(courses.map((c) => `course:${c.id}`));
      // The groups: Courses, Whole event (All controls, always), Setter maps; nothing left over.
      await expect(page.getByTestId("editor-maps-group-event").getByTestId("editor-maps-entry")).toHaveCount(1);
      await expect(page.getByTestId("editor-maps-group-other")).toHaveCount(0);
      const setterEntries = page.getByTestId("editor-maps-group-setter").getByTestId("editor-maps-entry");
      await expect(setterEntries).toHaveCount(3);
      // The event's first (Setter 1, Setter 2), then the course's under its stored name.
      await expect(setterEntries.nth(0)).toHaveText("Setter 1");
      await expect(setterEntries.nth(2)).toHaveAttribute("data-course", String(f.b.id));

      // The second sheet is nested in its course's item.
      const courseItem = page.locator("li").filter({ has: page.locator(`> [data-key="course:${f.a.id}"]`) });
      await expect(courseItem.locator(`ul [data-testid="editor-maps-entry"][data-sheet="${second}"]`)).toHaveAttribute("data-kind", "sheet");
      await expect(entryOfSheet(page, second)).toHaveText("K1 second");

      // A course without a sheet: tagged, and picking it offers Create sheet.
      const none = entry(page, `course:${noRows.id}`);
      await expect(none).toHaveAttribute("data-sheet", "");
      await expect(none.getByTestId("editor-maps-entry-tag")).toHaveText("no map yet");
      await none.click();
      await expect(none).toHaveAttribute("aria-current", "true");
      await expect(page.getByTestId("editor-layout-no-sheet")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("editor-layout-create-sheet")).toBeVisible();
      await expect(page.getByTestId("editor-map-name")).toHaveText(noRows.name);
      await expect.poll(() => new URL(page.url()).searchParams.get("sheet")).toBeNull();
      // A sheet without a template is its course's entry when it has no other: tagged no layout, nothing resolved.
      const noLayout = entry(page, `course:${bareCourse.id}`);
      await expect(noLayout).toHaveAttribute("data-sheet", String(bare));
      await expect(noLayout.getByTestId("editor-maps-entry-tag")).toHaveText("no layout");
      await noLayout.click();
      await expect(noLayout).toHaveAttribute("aria-current", "true");
      await expect(page.getByTestId("editor-layout-no-sheet")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("editor-layout-scope")).toHaveCount(0);
    } finally {
      if (bare !== null) await cleanup("courseMap.delete", { id: bare });
      for (const c of [noRows, bareCourse]) await cleanup("course.delete", { id: c.id });
      await f.drop();
    }
  });

  test("the top bar and the keys: the name in place of the course picker, the Maps toggle hides the list and is remembered, arrows move and Enter picks, Tab leaves", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout`);
      await editorReady(page);
      await expectShown(page, entry(page, `course:${f.a.id}`));

      // The course picker and the view group are Course mode's; Layout has the toggle and the name.
      for (const id of ["editor-course-picker", "editor-view-course", "editor-view-all", "editor-view-class"]) await expect(page.getByTestId(id)).toHaveCount(0);
      const toggle = page.getByTestId("editor-maps-toggle");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(toggle).toHaveAttribute("aria-controls", "editor-maps-list");
      await expect(page.getByTestId("editor-map-name")).toHaveText(f.a.name);
      await expect(page.getByTestId("editor-maps-info")).not.toHaveAttribute("open", /.*/);

      // Arrow keys move the focus through the entries, Enter picks; Tab leaves the list and selects no page object.
      const keyOfFocus = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.key ?? null);
      const keys = await entries(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-key")));
      const at = keys.indexOf(`course:${f.a.id}`);
      await entry(page, `course:${f.a.id}`).focus();
      await page.keyboard.press("ArrowDown");
      expect(await keyOfFocus()).toBe(keys[at + 1]);
      await page.keyboard.press("End");
      expect(await keyOfFocus()).toBe(keys[keys.length - 1]);
      await page.keyboard.press("Home");
      expect(await keyOfFocus()).toBe(keys[0]);
      await entry(page, "all-controls").focus();
      await page.keyboard.press("Enter");
      await expectShown(page, entry(page, "all-controls"));
      // One entry is in the tab order.
      expect(await entries(page).evaluateAll((els) => els.filter((e) => (e as HTMLElement).tabIndex === 0).length)).toBe(1);
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest("[data-maps-list]") && document.activeElement?.tagName === "BUTTON")).toBe(false);
      await expect(page.getByTestId("editor-layout-selected")).toHaveAttribute("data-kind", "");
      // Layout's tool keys still work with the focus on an entry.
      await entry(page, "all-controls").focus();
      await page.keyboard.press("h");
      await expect(page.getByTestId("editor-layout-tool-H")).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("editor-layout-tool-H")).toHaveAttribute("aria-pressed", "false");

      // The toggle: the list leaves the DOM, the map takes its width, the name stays; a reload remembers it.
      const viewer = page.getByTestId("map-viewer");
      const wide = (await viewer.boundingBox())!.width;
      await toggle.click();
      await expect(page.getByTestId("editor-maps-list")).toHaveCount(0);
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByTestId("editor-map-name")).toHaveText("All controls");
      await expect.poll(async () => (await viewer.boundingBox())!.width).toBeGreaterThan(wide + 150);
      expect(new URL(page.url()).search).not.toContain("maps");
      await page.reload();
      await editorReady(page);
      // The URL's sheet is the all-controls sheet: still shown, the list still hidden.
      await expect(page.getByTestId("editor-map-name")).toHaveText("All controls", { timeout: 30_000 });
      await expect(page.getByTestId("editor-maps-list")).toHaveCount(0);
      await page.getByTestId("editor-maps-toggle").click();
      await expect(page.getByTestId("editor-maps-list")).toBeVisible();
      await expectShown(page, entry(page, "all-controls"));
    } finally {
      await f.drop();
    }
  });
});

// K2 (docs/course-layout.md §1 "What the canvas draws", §8; 11-layout-model §1 item 5): a map that prints no course is
// drawn from its own group, whatever course the editor has selected.
test.describe("K2: a setter or all-controls map draws what prints", () => {
  desktopOnly();

  type MirrorSite = { id: string; role: string; x: number; y: number; label: string | null; labelAt: Pt | null };
  /** The GL course layer's sites as the canvas draws them (the hidden DOM mirror). */
  const mirrorSites = (page: Page): Promise<MirrorSite[]> =>
    page.locator('[data-testid="course-layer"] [data-testid="course-site"]').evaluateAll((els) => els.map((el) => ({
      id: el.getAttribute("data-site-id")!, role: el.getAttribute("data-role")!,
      x: Number(el.getAttribute("data-x")), y: Number(el.getAttribute("data-y")),
      label: el.querySelector('[data-testid="course-label"]')?.getAttribute("data-text") ?? null,
      labelAt: el.querySelector('[data-testid="course-label"]')
        ? { x: Number(el.querySelector('[data-testid="course-label"]')!.getAttribute("data-x")), y: Number(el.querySelector('[data-testid="course-label"]')!.getAttribute("data-y")) }
        : null,
    })));
  const legs = (page: Page): Locator => page.locator('[data-testid="course-layer"] [data-testid="course-leg"]');
  type PrintSite = { id: string; code: string; kind: string };
  type PrintJob = { sheets: { course: { structure: unknown; sites: PrintSite[]; viewOptions: Record<string, unknown> } }[] };
  const printJob = async (page: Page, nameId: string, query: string): Promise<PrintJob["sheets"][number]["course"]> => {
    const res = await page.request.get(`/api/maps/${nameId}/print-job?${query}`);
    expect(res.ok(), `print-job?${query}`).toBe(true);
    return ((await res.json()) as PrintJob).sheets[0].course;
  };
  const sorted = (xs: readonly (string | number)[]) => xs.map(String).sort();
  const shown = async (page: Page, seq: number) => {
    await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(seq), { timeout: 30_000 });
    await viewSettled(page);
  };

  test("the event's setter maps, All controls and a course's setter map: the sites, labels and legs of the print job, not the selected course's", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    let otherStart: number | null = null;
    try {
      const [s1, s2] = f.setters;
      expect(s1.setter!.controls.length).toBeGreaterThan(0);
      expect(s2.setter!.controls.length).toBeGreaterThan(0);
      const allSeq = (await listRows()).find((r) => r.kind === "all_controls")!.seq;

      // All controls, with course A selected: every site of the print job, no leg of A.
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${allSeq}`);
      await editorReady(page);
      await shown(page, allSeq);
      const printAll = await printJob(page, nameId, "allControls=1");
      expect(printAll.structure).toBeNull();
      await expect.poll(async () => (await mirrorSites(page)).length, { timeout: 30_000 }).toBe(printAll.sites.length);
      await expect(legs(page)).toHaveCount(0);
      const all = await mirrorSites(page);

      // X: the control of setter 2's group that stands most alone, so the place of its code holds no other control's ink.
      const group2 = new Set(s2.setter!.controls.map(String));
      const alone = (s: MirrorSite) => Math.min(...all.filter((o) => o.id !== s.id).map((o) => Math.hypot(o.x - s.x, o.y - s.y)));
      const candidates = all.filter((s) => group2.has(s.id) && s.role === "control");
      expect(candidates.length).toBeGreaterThan(0);
      const X = candidates.reduce((best, s) => (alone(s) > alone(best) ? s : best));
      expect(alone(X), "the fixture has a control far enough from its neighbours").toBeGreaterThan(10);
      // Both setter maps look at X (a window without a stored centre follows its group and could leave X off the page).
      for (const s of [s1, s2]) await trpcCall("courseMap.update", { id: s.seq, windowCenter: { x: X.x, y: X.y } });
      const zoomOnX = async () => {
        const c = await toPage(page, X);
        await page.mouse.move(c.x, c.y);
        for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -200);
        await viewSettled(page);
      };

      // Setter 2 holds X: it is a site and its code is purple ink on the canvas.
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${s2.seq}`);
      await editorReady(page);
      await shown(page, s2.seq);
      await expect.poll(async () => sorted((await mirrorSites(page)).map((s) => s.id)), { timeout: 30_000 }).toEqual(sorted(s2.setter!.controls));
      // The probe is the place of X's code: the fixture map has control rings of its own, so a circle proves nothing.
      const at = (await mirrorSites(page)).find((s) => s.id === X.id)!.labelAt!;
      expect(Math.hypot(at.x - X.x, at.y - X.y)).toBeLessThan(alone(X) / 2);
      const box = { minX: at.x - 1.5, maxX: at.x + 1.5, minY: at.y - 1.5, maxY: at.y + 1.5 };
      await zoomOnX();
      await expect.poll(() => inkIn(page, box, "purple"), { timeout: 30_000 }).toBeGreaterThan(5);

      // Setter 1 does not: its sites are its own group's, labelled by code as the print job's, with no leg of course A —
      // and nothing is drawn at X (before K2 every control of the event was).
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${s1.seq}`);
      await editorReady(page);
      await shown(page, s1.seq);
      await expect.poll(async () => sorted((await mirrorSites(page)).map((s) => s.id)), { timeout: 30_000 }).toEqual(sorted(s1.setter!.controls));
      const print1 = await printJob(page, nameId, `maps=${s1.seq}`);
      expect(print1.structure).toBeNull();
      expect(print1.viewOptions).toMatchObject({ allControls: true, setterMarks: true, labelMode: "code" });
      const codes1 = new Set(print1.sites.map((s) => s.code));
      const labels1 = (await mirrorSites(page)).filter((s) => s.label !== null).map((s) => s.label!);
      expect(labels1.length).toBeGreaterThan(0);
      for (const text of labels1) expect(codes1.has(text), `label ${text} is a code of the print job's sites`).toBe(true);
      expect((await mirrorSites(page)).length).toBe(print1.sites.length);
      await expect(legs(page)).toHaveCount(0);
      await expect(page.locator(`[data-testid="course-label"][data-site-id="${X.id}"]`)).toHaveCount(0);
      await zoomOnX();
      await expect.poll(() => inkIn(page, box, "purple"), { timeout: 30_000 }).toBe(0);
      // The selected course is still A for the other modes.
      expect(new URL(page.url()).searchParams.get("course")).toBe(String(f.a.id));
      // K3: Layout mode has no on-map description sheet and no switch for it (the page's own block is the
      // description there); the switch's state is kept for the other modes.
      await expect(page.getByTestId("description-sheet")).toHaveCount(0);
      await expect(page.getByTestId("map-toggle-descriptions")).toHaveCount(0);
      await page.getByTestId("editor-mode-course").click();
      const toggle = page.getByTestId("map-toggle-descriptions");
      await expect(toggle).toBeVisible();
      if ((await page.getByTestId("description-sheet").count()) === 0) await toggle.click();
      await expect(page.getByTestId("description-sheet")).toBeVisible({ timeout: 15_000 });
      await page.getByTestId("editor-mode-layout").click();
      await shown(page, f.setters[0].seq);
      await expect(page.getByTestId("description-sheet")).toHaveCount(0);
      await page.getByTestId("editor-mode-course").click();
      await expect(page.getByTestId("description-sheet")).toBeVisible({ timeout: 15_000 });
      await page.getByTestId("editor-mode-layout").click();
      await shown(page, f.setters[0].seq);

      // An old setter map of one course (K11; written, since nothing makes one) prints no course either: its
      // group by code, no legs, no sequence numbers.
      await insertOldSetterRow(nameId, f.setters[0].seq, f.a.id);
      const own = (await listRows()).find((r) => r.kind === "setter" && r.courseId === f.a.id)!;
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${own.seq}`);
      await editorReady(page);
      await shown(page, own.seq);
      await expect.poll(async () => sorted((await mirrorSites(page)).map((s) => s.id)), { timeout: 30_000 }).toEqual(sorted(own.setter!.controls));
      await expect(legs(page)).toHaveCount(0);
      const printOwn = await printJob(page, nameId, `maps=${own.seq}`);
      const codesOwn = new Set(printOwn.sites.map((s) => s.code));
      const labelsOwn = (await mirrorSites(page)).filter((s) => s.label !== null).map((s) => s.label!);
      expect(labelsOwn.length).toBeGreaterThan(0);
      for (const text of labelsOwn) expect(codesOwn.has(text), `label ${text} is a code, not a sequence number`).toBe(true);

      // A course's own sheet draws that course only: its start and finish as its print job has, and not a start
      // of the event that the course does not visit (before K2 every start and finish was drawn).
      otherStart = (await trpcCall<{ id: number }>("control.create", { status: 4, xpos: X.x + 8, ypos: X.y + 8 })).id;
      const sheetA = (await listRows()).find((r) => r.kind === "course" && r.courseId === f.a.id && r.class === null && r.templateId !== null)!;
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${sheetA.seq}`);
      await editorReady(page);
      await shown(page, sheetA.seq);
      const printA = await printJob(page, nameId, `maps=${sheetA.seq}`);
      const kinds = (sites: readonly { kind: string }[]) => ["start", "finish", "control"].map((kind) => sites.filter((s) => s.kind === kind).length);
      await expect.poll(async () => kinds((await mirrorSites(page)).map((s) => ({ kind: s.role }))), { timeout: 30_000, message: "starts, finishes and controls on course A's sheet" })
        .toEqual(kinds(printA.sites));
      expect((await mirrorSites(page)).some((s) => s.id === String(otherStart))).toBe(false);
      await expect(legs(page)).not.toHaveCount(0);
      // The same start is a site of the all-controls map.
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${allSeq}`);
      await editorReady(page);
      await shown(page, allSeq);
      await expect.poll(async () => (await mirrorSites(page)).some((s) => s.id === String(otherStart)), { timeout: 30_000 }).toBe(true);
    } finally {
      if (otherStart !== null) await cleanup("control.delete", { id: otherStart });
      await f.drop();
    }
  });
});

// K3 (docs/course-layout.md §2 "The rail and the panel"; 11-layout-model §1 item 6): in Layout mode the Maps list, the
// tool rail and the panel are docked beside the canvas — nothing of the editor's chrome lies over the page.
test.describe("K3: docked rail and panel", () => {
  desktopOnly();

  type Box = { x: number; y: number; width: number; height: number };
  const boxOf = async (page: Page, testId: string): Promise<Box> => (await page.getByTestId(testId).boundingBox())!;
  const DOCKS = ["editor-maps-list", "editor-layout-rail", "map-viewer", "editor-layout-panel"];

  /** The docks stand side by side in order, without a gap or an overlap, on one top and bottom. */
  async function expectDocked(page: Page, ids: readonly string[] = DOCKS): Promise<void> {
    await expect.poll(async () => {
      const read = await Promise.all(ids.map((id) => page.getByTestId(id).boundingBox()));
      // A dock that is being laid out again has no box for a moment.
      if (read.some((b) => b === null)) return Infinity;
      const boxes = read as Box[];
      const edges = boxes.map((b, i) => (i === 0 ? 0 : Math.abs(b.x - (boxes[i - 1].x + boxes[i - 1].width))));
      const tops = boxes.map((b) => Math.abs(b.y - boxes[0].y));
      const bottoms = boxes.map((b) => Math.abs(b.y + b.height - (boxes[0].y + boxes[0].height)));
      return Math.max(...edges, ...tops, ...bottoms);
    }, { message: `${ids.join(", ")} side by side` }).toBeLessThan(1.5);
  }

  test("nothing overlaps the page: list, rail, canvas and panel side by side; the notices and the inspector in the panel; Course mode as before", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "sheet", { timeout: 30_000 });
      await expectDocked(page);
      // The row fills the editor: the list starts at the map panel's left edge, the panel ends at its right.
      const row = await boxOf(page, "editor-page");
      const [first, last] = [await boxOf(page, DOCKS[0]), await boxOf(page, DOCKS[3])];
      expect(first.x - row.x).toBeLessThan(3);
      expect(row.x + row.width - (last.x + last.width)).toBeLessThan(3);
      // The inspector is the panel's, docked; nothing of the editor's chrome is inside the map box.
      const panel = page.getByTestId("editor-layout-panel");
      await expect(panel.getByTestId("editor-inspector")).toHaveAttribute("data-docked", "true");
      await expect(page.getByTestId("map-viewer").locator("xpath=..").getByTestId("editor-inspector")).toHaveCount(0);
      await expect(page.getByTestId("map-viewer").locator("xpath=..").getByTestId("editor-layout-rail")).toHaveCount(0);
      // The Maps toggle leaves the rail and the panel docked.
      await page.getByTestId("editor-maps-toggle").click();
      await expect(page.getByTestId("editor-maps-list")).toHaveCount(0);
      await expectDocked(page, DOCKS.slice(1));
      await page.getByTestId("editor-maps-toggle").click();
      await expectDocked(page);

      // Course mode is unchanged: no panel, and its inspector lies over the viewer as before.
      await page.getByTestId("editor-mode-course").click();
      await expect(page.getByTestId("editor-layout-panel")).toHaveCount(0);
      await expect(page.getByTestId("editor-inspector")).not.toHaveAttribute("data-docked", "true");
      const [viewer, inspector] = [await boxOf(page, "map-viewer"), await boxOf(page, "editor-inspector")];
      expect(inspector.x).toBeGreaterThan(viewer.x);
      expect(inspector.x + inspector.width).toBeLessThan(viewer.x + viewer.width);
    } finally {
      await f.drop();
    }
  });

  /** The paper's box and the canvas's, both in page px. */
  async function paperOnScreen(page: Page): Promise<{ paper: Box; canvas: Box }> {
    const pts = (await page.getByTestId("editor-tool-layer").getByTestId("editor-layout-paper").getAttribute("data-points"))!
      .split(" ").map((p) => { const [x, y] = p.split(",").map(Number); return { x, y }; });
    const to = await paperToPageOf(page);
    const on = pts.map(to);
    const [xs, ys] = [on.map((p) => p.x), on.map((p) => p.y)];
    const paper = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
    return { paper, canvas: await boxOf(page, "map-viewer") };
  }

  /** The whole paper is inside the canvas, centred, and as large as the fit's padding allows on one axis. */
  async function expectFitted(page: Page, message: string): Promise<void> {
    await expect.poll(async () => {
      const { paper, canvas } = await paperOnScreen(page);
      const inside = paper.x >= canvas.x && paper.y >= canvas.y && paper.x + paper.width <= canvas.x + canvas.width && paper.y + paper.height <= canvas.y + canvas.height;
      const off = Math.max(Math.abs(paper.x + paper.width / 2 - (canvas.x + canvas.width / 2)), Math.abs(paper.y + paper.height / 2 - (canvas.y + canvas.height / 2)));
      const fill = Math.max(paper.width / canvas.width, paper.height / canvas.height);
      return inside && off < 2 && fill > 0.88 ? "fitted" : JSON.stringify({ paper, canvas });
    }, { message, timeout: 15_000 }).toBe("fitted");
  }

  test("the view after docking: a landscape page opens whole and centred, follows the canvas while fitted, and a moved view is left alone", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [a] = await rootCourses();
    const template = await insertTemplate({
      name: `K3 landscape ${Date.now() % 100000}`, paper: "A4", orientation: "landscape", printScale: 10000, objects: [],
      settings: {
        printMarginMm: 5, mapFrame: { x: 8, y: 8, width: 281, height: 194 }, description: { visible: false, x: 150, y: 12, cellSizeMm: 6 },
        appearance: { purple: "#a626ff", circleRadiusMm: 2.5, lineWidthMm: 0.35, numberHeightMm: 4 },
      },
    });
    const sheet = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: a.id, templateId: template.seq, overrides: {}, objects: [] });
    const viewer = page.getByTestId("map-viewer");
    const view = async () => [await viewer.getAttribute("data-px-per-um"), await viewer.getAttribute("data-centre-x"), await viewer.getAttribute("data-centre-y")];
    try {
      await page.goto(`/${nameId}/course-editor?mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq), { timeout: 30_000 });
      await expectDocked(page);
      await expectFitted(page, "opened in Layout mode");
      const handle = (await viewer.elementHandle())!;

      // Entered a second time, from Course mode (where the canvas is wider: the docks mount after the fit was asked).
      await page.getByTestId("editor-mode-course").click();
      await expect(page.getByTestId("editor-layout-panel")).toHaveCount(0);
      await page.getByTestId("editor-mode-layout").click();
      await expectDocked(page);
      await expectFitted(page, "entered a second time");

      // Fitted, the page follows the canvas: the list hidden gives it room, the list back takes it again.
      const [narrow] = await view();
      await page.getByTestId("editor-maps-toggle").click();
      await expect(page.getByTestId("editor-maps-list")).toHaveCount(0);
      await expectFitted(page, "the Maps list hidden");
      expect(Number((await view())[0])).toBeGreaterThan(Number(narrow));
      await page.getByTestId("editor-maps-toggle").click();
      await expectDocked(page);
      await expectFitted(page, "the Maps list back");
      await expect.poll(async () => (await view())[0]).toBe(narrow);

      // A view the user moved is theirs: the same centre and zoom whatever the canvas does.
      const c = await boxOf(page, "map-viewer");
      await page.mouse.move(c.x + c.width / 2 + 40, c.y + c.height / 2 + 30);
      await page.mouse.wheel(0, -300);
      await expect.poll(async () => Number((await view())[0])).toBeGreaterThan(Number(narrow));
      await viewSettled(page);
      const moved = await view();
      await page.getByTestId("editor-maps-toggle").click();
      await expect(page.getByTestId("editor-maps-list")).toHaveCount(0);
      await expectDocked(page, DOCKS.slice(1));
      // Settled first: a refit that fired wrongly would land one effect after the resize.
      await viewSettled(page);
      expect(await view()).toEqual(moved);
      await page.getByTestId("editor-maps-toggle").click();
      await expectDocked(page);
      await viewSettled(page);
      expect(await view()).toEqual(moved);

      // None of it remounted the viewer.
      expect(await handle.evaluate((el) => el.isConnected)).toBe(true);
    } finally {
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });

  /** A fixture course some class runs, with a sheet (made on the fixture's template when it has none). Its map has no *Classes* section since K14. */
  async function classCourse(f: { sheet: (input: Record<string, unknown>) => Promise<number> }): Promise<{ id: number }> {
    for (const c of await rootCourses()) {
      const classes = await trpcCall<{ seq: number }[]>("layout.classOverrides", { courseId: c.id }, false);
      if (classes.length === 0) continue;
      if (!(await listRows()).some((r) => r.kind === "course" && r.courseId === c.id && r.class === null && r.templateId !== null)) await f.sheet({ kind: "course", courseId: c.id });
      return c;
    }
    throw new Error("no fixture course with a class");
  }

  /** A map's sections but Template (K9a's, the second: `TEMPLATE`), which a map without a layout and an old class row do not have. */
  const FOUR = ["editor-layout-sheet", "editor-layout-block", "editor-layout-selection-panel", "editor-layout-objects"];
  const TEMPLATE = "editor-layout-template";
  /** The panel's sections from the top: those of the inspector that are inside no other section. */
  const sections = (page: Page): Promise<string[]> => page.getByTestId("editor-layout-panel").getByTestId("editor-inspector")
    .evaluate((el) => [...el.querySelectorAll("section[data-testid]")].filter((s) => !s.parentElement?.closest("section")).map((s) => s.getAttribute("data-testid")!));
  const title = (page: Page, id: string): Locator => page.getByTestId(`${id}-toggle`);
  /** Each of `ids` is inside the section `section`. */
  async function expectIn(page: Page, section: string, ids: readonly string[]): Promise<void> {
    for (const id of ids) await expect(page.getByTestId(section).getByTestId(id), `${id} in ${section}`).toHaveCount(1);
  }

  test("the panel's sections: Paper, Template, Control description, Selection, On this page, each field in its own; the page's paper, orientation, scale and margin under Paper; no map, Paper alone", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const shown = await classCourse(f);
      await page.goto(`/${nameId}/course-editor?course=${shown.id}&mode=layout`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "sheet", { timeout: 30_000 });
      // A course's map: the five (Template the second, K9a) and no sixth: Setter maps is the Maps list's group
      // (K11). No Classes section, also for a course with classes (K14).
      await expect.poll(() => sections(page)).toEqual([FOUR[0], TEMPLATE, ...FOUR.slice(1)]);
      await expect(page.getByTestId("editor-layout-setter")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-classes")).toHaveCount(0);
      await expectIn(page, TEMPLATE, ["editor-layout-load-template"]);
      for (const [id, text] of [[FOUR[0], "Paper"], [TEMPLATE, "Template"], [FOUR[1], "Control description"], [FOUR[2], "Selection"], [FOUR[3], "On this page"]] as const) {
        await expect(title(page, id)).toContainText(text);
      }
      // The page is the map's own: its name and actions, then paper, orientation, scale and margin (no size fields since K13).
      await expectIn(page, FOUR[0], ["editor-layout-scope", "editor-layout-sheet-actions", "editor-layout-sheet-name", "editor-layout-add-layout",
        "editor-layout-paper-size", "editor-layout-orientation", "editor-layout-print-scale", "editor-layout-margin"]);
      await expect(page.getByTestId("editor-layout-circle")).toHaveCount(0);
      for (const gone of ["editor-layout-edit-template", "editor-layout-template-key", "editor-layout-club", "editor-layout-template-name", "editor-layout-template-actions", "editor-layout-locked", "editor-layout-add-sheet"]) {
        await expect(page.getByTestId(gone), gone).toHaveCount(0);
      }
      await expectIn(page, FOUR[1], ["editor-layout-description-visible", "editor-layout-cell-size"]);
      await expectIn(page, FOUR[2], ["editor-layout-selected"]);
      await expectIn(page, FOUR[3], ["editor-layout-issues"]);
      // The paper is read in the Paper header too.
      await expect(title(page, FOUR[0])).toContainText("A4");
      await expect(title(page, FOUR[0])).toContainText("Portrait");
      await expect(page.getByTestId("editor-layout-paper-size")).toHaveValue("A4");
      await expect(page.getByTestId("editor-layout-orientation")).toHaveValue("portrait");
      // The block's switch is the Control description section's own.
      await page.getByTestId("editor-layout-description-visible").check();
      await expect(page.getByTestId("editor-layout-state")).toHaveAttribute("data-description", /"visible":true/);

      // A course with no map: Paper alone says so and offers to make one.
      const rows = await listRows();
      const bare = (await rootCourses()).find((c) => !rows.some((r) => r.kind === "course" && r.courseId === c.id));
      expect(bare, "a fixture course without a map").toBeTruthy();
      await page.goto(`/${nameId}/course-editor?course=${bare!.id}&mode=layout`);
      await editorReady(page);
      await expect(page.getByTestId(FOUR[0]).getByTestId("editor-layout-no-sheet")).toBeVisible({ timeout: 30_000 });
      await expect(title(page, FOUR[0])).toContainText("Paper");
      for (const id of [TEMPLATE, ...FOUR.slice(1)]) await expect(page.getByTestId(id)).toHaveCount(0);
    } finally {
      await f.drop();
    }
  });

  test("explanations under info buttons: closed on load and after a reload, one per section; a click opens the text, and a collapsed section with it", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    const panel = page.getByTestId("editor-layout-panel");
    const texts = panel.locator('[data-testid$="-info-text"]');
    const closed = async (ids: readonly string[]) => {
      for (const id of ids) await expect(page.getByTestId(`${id}-info`), `${id}-info`).toHaveAttribute("aria-expanded", "false");
      await expect(texts).toHaveCount(0);
    };
    try {
      const shown = await classCourse(f);
      await page.goto(`/${nameId}/course-editor?course=${shown.id}&mode=layout`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "sheet", { timeout: 30_000 });
      await closed([...FOUR, TEMPLATE]);
      // No sentence of explanation stands in the panel: the frame's hint is under Selection's button even with the frame selected.
      const frame = await pageToPaperOf(page, { x: 8, y: 8, width: 194, height: 281 });
      await clickMap(page, await toPage(page, frame({ x: 100, y: 150 })));
      await expect(page.getByTestId("editor-layout-selected")).toHaveAttribute("data-kind", "frame");
      await expect(page.getByTestId("editor-layout-selected")).toContainText("Map frame");
      await expect(panel).not.toContainText("drag it");

      // A click opens the text under the header; the button names what it opens.
      const info = page.getByTestId("editor-layout-selection-panel-info");
      await info.click();
      await expect(info).toHaveAttribute("aria-expanded", "true");
      const text = page.getByTestId("editor-layout-selection-panel-info-text");
      await expect(text).toContainText("drag it to align the map");
      expect(await info.getAttribute("aria-controls")).toBe(await text.getAttribute("id"));
      await info.click();
      await expect(text).toHaveCount(0);

      // On a collapsed section the button opens the section too.
      await title(page, FOUR[1]).click();
      await expect(page.getByTestId(FOUR[1])).toHaveAttribute("data-open", "false");
      await page.getByTestId(`${FOUR[1]}-info`).click();
      await expect(page.getByTestId(FOUR[1])).toHaveAttribute("data-open", "true");
      await expect(page.getByTestId(`${FOUR[1]}-info-text`)).toBeVisible();
      await expect(page.getByTestId("editor-layout-cell-size")).toBeVisible();

      // Not remembered: a reload shows them closed again.
      await page.reload();
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "sheet", { timeout: 30_000 });
      await closed([...FOUR, TEMPLATE]);

      // What a change of paper does is under Paper's button, not a sentence in the panel.
      await expect(panel).not.toContainText("standard spots");
      await page.getByTestId(`${FOUR[0]}-info`).click();
      await expect(page.getByTestId(`${FOUR[0]}-info-text`)).toContainText("standard spots");
    } finally {
      await f.drop();
    }
  });

  test("a narrow window: under 900 px the open Maps list takes the panel's place, the canvas keeps 288 px, and a notice stands under the list", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    const canvasWidth = async () => (await boxOf(page, "map-viewer")).width;
    try {
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "sheet", { timeout: 30_000 });
      await expectDocked(page);
      for (const width of [800, 660]) {
        await page.setViewportSize({ width, height: 720 });
        // The list open: no panel.
        await expect(page.getByTestId("editor-layout-panel"), `${width}: no panel beside the list`).toHaveCount(0);
        await expectDocked(page, DOCKS.slice(0, 3));
        expect(await canvasWidth(), `${width}: canvas beside the list`).toBeGreaterThanOrEqual(288);
        // The list hidden: the panel is back.
        await page.getByTestId("editor-maps-toggle").click();
        await expect(page.getByTestId("editor-maps-list")).toHaveCount(0);
        await expectDocked(page, DOCKS.slice(1));
        expect(await canvasWidth(), `${width}: canvas beside the panel`).toBeGreaterThanOrEqual(288);
        await page.getByTestId("editor-maps-toggle").click();
        await expect(page.getByTestId("editor-maps-list")).toBeVisible();
      }
      // A refused paste while the panel is away: its line stands under the list, off the page.
      const c = await boxOf(page, "map-viewer");
      await clickMap(page, { x: c.x + c.width / 2, y: c.y + c.height / 2 });
      await page.evaluate(() => localStorage.setItem("oxygen.editor.clipboard", JSON.stringify({
        v: 1, type: "course", event: "x", object: { kind: "oob_area", geometry: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }], props: {}, scope: { all: true }, inCourses: null },
      })));
      await page.keyboard.press("Control+v");
      const error = page.getByTestId("editor-layout-notices").getByTestId("editor-error");
      await expect(error).toBeVisible({ timeout: 10_000 });
      const [e, list, viewer] = [(await error.boundingBox())!, await boxOf(page, "editor-maps-list"), await boxOf(page, "map-viewer")];
      expect(e.y).toBeGreaterThanOrEqual(list.y + list.height - 1);
      expect(e.x + e.width).toBeLessThanOrEqual(viewer.x + 1);
      // Wide again: all four.
      await page.setViewportSize({ width: 1280, height: 720 });
      await expectDocked(page);
      await expect(page.getByTestId("editor-layout-panel").getByTestId("editor-error")).toBeVisible();
    } finally {
      await page.evaluate(() => localStorage.removeItem("oxygen.editor.clipboard"));
      await f.drop();
    }
  });

  test("fullscreen keeps the docks: the list, the rail and the panel are inside the fullscreen element, side by side", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "sheet", { timeout: 30_000 });
      const handle = (await page.getByTestId("map-viewer").elementHandle())!;
      await page.getByTestId("map-panel").getByRole("button", { name: /^(enter )?fullscreen$/i }).first().click();
      await expect.poll(() => page.evaluate(() => !!document.fullscreenElement), { timeout: 10_000 }).toBe(true);
      for (const id of DOCKS) {
        expect(await page.getByTestId(id).evaluate((el) => !!document.fullscreenElement?.contains(el)), `${id} in fullscreen`).toBe(true);
      }
      await expectDocked(page);
      await expectFitted(page, "in fullscreen");
      expect(await handle.evaluate((el) => el.isConnected)).toBe(true);
      await page.evaluate(() => document.exitFullscreen());
      await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
      await expectDocked(page);
      await expectFitted(page, "out of fullscreen");
    } finally {
      await f.drop();
    }
  });

  test("the graphics library is a panel section while I is armed: first in the panel, clear of the page, there in fullscreen; under the list in a narrow window", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    const library = page.getByTestId("editor-layout-graphics");
    const clearOfPage = async () => {
      const [g, v] = [(await library.boundingBox())!, await boxOf(page, "map-viewer")];
      expect(g.x >= v.x + v.width - 1 || g.x + g.width <= v.x + 1, "the library beside the canvas, not over it").toBe(true);
    };
    try {
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-scope", "sheet", { timeout: 30_000 });
      await expect(library).toHaveCount(0);

      // `I`: one library, a section of the panel, first in it; the upload and the hint are its own.
      await page.getByTestId("editor-layout-tool-I").click();
      await expect(page.getByTestId("editor-layout-panel").locator('section[data-testid="editor-layout-graphics"]')).toBeVisible();
      await expect(library).toHaveCount(1);
      expect((await sections(page))[0]).toBe("editor-layout-graphics");
      await expect(title(page, "editor-layout-graphics")).toContainText("Graphics");
      await expect(library.getByTestId("editor-layout-image-hint")).toBeVisible();
      await expect(library.getByTestId("editor-layout-graphic-upload")).toHaveCount(1);
      await clearOfPage();
      await expectDocked(page);
      // Another tool: the section is gone.
      await page.getByTestId("editor-layout-tool-V").click();
      await expect(library).toHaveCount(0);

      // In fullscreen it is inside the fullscreen element (a popover on the body was not).
      await page.getByTestId("map-panel").getByRole("button", { name: /^(enter )?fullscreen$/i }).first().click();
      await expect.poll(() => page.evaluate(() => !!document.fullscreenElement), { timeout: 10_000 }).toBe(true);
      await page.getByTestId("editor-layout-tool-I").click();
      await expect(library).toBeVisible();
      expect(await library.evaluate((el) => !!document.fullscreenElement?.contains(el))).toBe(true);
      await clearOfPage();
      await page.evaluate(() => document.exitFullscreen());
      await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);

      // A narrow window with the list open has no panel: the library stands under the list.
      await page.setViewportSize({ width: 800, height: 720 });
      await expect(page.getByTestId("editor-layout-panel")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-notices").locator('section[data-testid="editor-layout-graphics"]')).toBeVisible();
      await clearOfPage();
      expect((await boxOf(page, "map-viewer")).width).toBeGreaterThanOrEqual(288);
    } finally {
      await f.drop();
    }
  });
});

test.describe("K14: old class rows (docs/course-layout.md §6)", () => {
  desktopOnly();

  /** The layout writes a page could ask for. */
  const WRITES = /^(courseMap\.(saveLayout|update|create|reorder)|pageObject\.(create|update|remove|share|unshare))$/;

  /** A fixture course some class runs, with a sheet of its own (made through `f`, so `f.drop()` removes it). */
  async function courseWithClass(f: Awaited<ReturnType<typeof fixture>>): Promise<{ course: { id: number }; cls: { seq: number; name: string } }> {
    for (const course of await rootCourses()) {
      const classes = await trpcCall<{ seq: number; name: string }[]>("layout.classOverrides", { courseId: course.id }, false);
      if (!classes.length) continue;
      if (!(await listRows()).some((r) => r.kind === "course" && r.courseId === course.id && r.class === null && r.templateId !== null)) await f.sheet({ kind: "course", courseId: course.id });
      return { course, cls: classes[0] };
    }
    throw new Error("no fixture course with a class");
  }

  test("an old class row is tagged in the Maps list, shown read-only with Paper alone, prints for its class, and is deleted", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      // A course some class runs, with a sheet of its own, and a second sheet that is the class's old row.
      const { course, cls } = await courseWithClass(f);
      const text = { id: "k14-text", kind: "text", anchor: "page", x: 60, y: 120, text: "Old class text", fontSizeMm: 8, color: "#000000" };
      const old = await f.sheet({ kind: "course", courseId: course.id, name: "Old class layout", objects: [text] });
      await markOldClassRow(nameId, old, cls.seq);
      const stored = async () => JSON.stringify(await trpcCall("courseMap.get", { seq: old }, false));
      const before = await stored();
      // What the page asks the API to change, every procedure of a batch counted.
      const writes: string[] = [];
      page.on("request", (r) => { if (r.method() === "POST") writes.push(...trpcProcedures(r.url()).filter((name) => WRITES.test(name))); });
      await page.goto(`/${nameId}/course-editor?course=${course.id}&mode=layout&sheet=${old}`);
      await editorReady(page);
      const scope = page.getByTestId("editor-layout-scope");
      await expect(scope).toHaveAttribute("data-sheet", String(old), { timeout: 30_000 });
      await expect(scope).toHaveAttribute("data-frozen", "true");

      // The list: under its course, tagged; the course's own entry has no tag.
      const row = entryOfSheet(page, old);
      await expect(row).toHaveAttribute("data-kind", "class");
      await expect(row).toHaveAttribute("aria-current", "true");
      await expect(row.getByTestId("editor-maps-entry-tag")).toHaveText("old class layout");
      await expect(entry(page, `course:${course.id}`).getByTestId("editor-maps-entry-tag")).toHaveCount(0);

      // The panel: Paper alone, saying what the row is; no name, scale, template, block, selection or setter section.
      const sections = await page.getByTestId("editor-layout-panel").getByTestId("editor-inspector")
        .evaluate((el) => [...el.querySelectorAll("section[data-testid]")].filter((x) => !x.parentElement?.closest("section")).map((x) => x.getAttribute("data-testid")));
      expect(sections).toEqual(["editor-layout-sheet"]);
      await expect(page.getByTestId("editor-layout-frozen")).toContainText("Old class layout");
      await expect(page.getByTestId("editor-layout-sheet-toggle")).toContainText("A4");
      for (const id of ["editor-layout-sheet-name", "editor-layout-print-scale", "editor-layout-add-layout", "editor-layout-paper-size", "editor-layout-margin", "editor-layout-classes", "editor-layout-template"]) {
        await expect(page.getByTestId(id), id).toHaveCount(0);
      }
      // The explanation is behind the section's info button, not in the panel.
      await expect(page.getByTestId("editor-layout-sheet-info")).toHaveAttribute("aria-expanded", "false");

      // The rail: every tool and the grid are off; the keys arm nothing.
      for (const key of ["V", "T", "I", "R", "P"]) await expect(page.getByTestId(`editor-layout-tool-${key}`)).toBeDisabled();
      await expect(page.getByTestId("editor-snapping")).toBeDisabled();
      await page.keyboard.press("t");
      await expect(page.getByTestId("editor-layout-tool-T")).toHaveAttribute("aria-pressed", "false");

      // The page: a click places nothing, a drag on the row's text moves nothing, Delete removes nothing.
      const paper = await pageToPaperOf(page, { x: 8, y: 8, width: 194, height: 281 });
      const at = await toPage(page, paper({ x: 62, y: 118 }));
      await clickMap(page, at);
      await drag(page, at, { x: at.x + 60, y: at.y + 40 });
      await page.keyboard.press("Delete");
      // A page object on the app clipboard, as a copy on another map left it: Ctrl+V pastes nothing here.
      await page.evaluate(([key, entry]) => localStorage.setItem(key, entry),
        ["oxygen.editor.clipboard", JSON.stringify({ v: 1, type: "page", event: nameId, object: { ...text, id: "k14-pasted", text: "Pasted" } })]);
      await page.keyboard.press("Control+v");
      await page.keyboard.press("Control+d");
      await viewSettled(page);
      // The page asked for no write (the web's own guards); the stored row is as it was (the API's).
      expect(writes).toEqual([]);
      expect(await stored()).toBe(before);

      // It prints: *This sheet*, and its class's entry (the class runs this course, so its old row is its map).
      for (const id of ["editor-export-sheet", `editor-export-class-${cls.seq}`]) {
        await page.getByTestId("editor-export").click();
        const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId(id).click()]);
        expect((await analysePdf(await readFile((await download.path())!))).pages, id).toBe(1);
      }
      const job = await page.request.get(`/api/maps/${nameId}/print-job?classes=${cls.seq}`);
      expect(job.ok()).toBe(true);
      expect(await job.text()).toContain("Old class text");

      // Delete: the row goes, Layout shows the course's own map, and the class prints its course's map again.
      page.once("dialog", (d) => void d.accept());
      const deleted = waitForTrpc(page, "courseMap.delete");
      await page.getByTestId("editor-layout-delete-sheet").click();
      await deleted;
      await expect(entryOfSheet(page, old)).toHaveCount(0);
      await expect(entry(page, `course:${course.id}`)).toHaveAttribute("aria-current", "true");
      await expect(scope).not.toHaveAttribute("data-frozen", "true");
      await expect(page.getByTestId("editor-layout-sheet-name")).toHaveCount(1);
      expect((await listRows()).some((r) => r.class !== null && r.courseId === course.id)).toBe(false);
    } finally {
      await f.drop();
    }
  });

  test("an old class row whose template was deleted is named as one and can only be deleted; its class prints the course's map", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const { course, cls } = await courseWithClass(f);
      // An old class row is an older map (read from its template): no procedure makes one (K7b), so the row is
      // written. Without its template it has nothing to be read from. (A made map has its own layout and would
      // still print.)
      const old = (await insertLegacySheet({ courseId: course.id, templateId: f.template.seq, name: "Old class layout" })).seq;
      await markOldClassRow(nameId, old, cls.seq);
      await clearSheetTemplate(nameId, old);
      await page.goto(`/${nameId}/course-editor?course=${course.id}&mode=layout&sheet=${old}`);
      await editorReady(page);

      // Named as what it is, not as a map without a layout; nothing offers to create a sheet for it.
      const row = entryOfSheet(page, old);
      await expect(row).toHaveAttribute("aria-current", "true", { timeout: 30_000 });
      await expect(row.getByTestId("editor-maps-entry-tag")).toHaveText("old class layout");
      await expect(page.getByTestId("editor-layout-frozen")).toContainText("without a template");
      await expect(page.getByTestId("editor-layout-create-sheet")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-tool-T")).toBeDisabled();

      // Its class prints the course's own map (the row itself cannot print).
      const job = await page.request.get(`/api/maps/${nameId}/print-job?classes=${cls.seq}`);
      expect(job.ok()).toBe(true);
      expect((await page.request.get(`/api/maps/${nameId}/print-job?maps=${old}`)).ok()).toBe(false);

      // Delete is offered and works: the course's own map is shown.
      page.once("dialog", (d) => void d.accept());
      const deleted = waitForTrpc(page, "courseMap.delete");
      await page.getByTestId("editor-layout-delete-sheet").click();
      await deleted;
      await expect(entryOfSheet(page, old)).toHaveCount(0);
      await expect(entry(page, `course:${course.id}`)).toHaveAttribute("aria-current", "true");
      await expect(page.getByTestId("editor-layout-sheet-name")).toHaveCount(1);
    } finally {
      await f.drop();
    }
  });
});

// K11 (docs/course-layout.md §8 "Old setter maps of one course", §2 "An old setter map of one course"): a setter map
// made for one course before setter maps became the event's only. Nothing makes one any more, so the rows are written.
test.describe("K11: an old setter map of one course (docs/course-layout.md §8)", () => {
  desktopOnly();

  /** The writes a page could ask for on a map. */
  const WRITES = /^(courseMap\.(saveLayout|update|create|reorder|addLayout|useEventSizes)|pageObject\.(create|update|remove|share|unshare|moveToPaper)|layout\.(recalculateSheet|moveToSetter|loadTemplate|setterMaps|adoptToSetters))$/;

  test("tagged in the Setter maps group after the event's, shown read-only with Paper alone, no controls under its entry, prints, and is deleted; one without a template can only be deleted", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const old = await insertOldSetterRow(nameId, f.setters[0].seq, f.a.id);
      // An older one (read from its template) whose template is gone: nothing to show or print.
      const bare = await insertOldSetterRow(nameId, f.setters[1].seq, f.a.id, { legacy: true, name: `${f.a.name} · Setter 2` });
      await clearSheetTemplate(nameId, bare.seq);
      const stored = async () => JSON.stringify(await trpcCall("courseMap.get", { seq: old.seq }, false));
      const before = await stored();
      const writes: string[] = [];
      page.on("request", (r) => { if (r.method() === "POST") writes.push(...trpcProcedures(r.url()).filter((name) => WRITES.test(name))); });
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${old.seq}`);
      await editorReady(page);
      const scope = page.getByTestId("editor-layout-scope");
      await expect(scope).toHaveAttribute("data-sheet", String(old.seq), { timeout: 30_000 });
      await expect(scope).toHaveAttribute("data-frozen", "true");

      // The list: the event's two first, in the list's own words; then the old ones under their stored names, tagged.
      const group = page.getByTestId("editor-maps-group-setter");
      const rows = group.getByTestId("editor-maps-entry");
      await expect(rows).toHaveCount(4);
      await expect(rows.nth(0)).toHaveText("Setter 1");
      await expect(rows.nth(1)).toHaveText("Setter 2");
      for (const i of [0, 1]) {
        await expect(rows.nth(i).getByTestId("editor-maps-entry-tag")).toHaveCount(0);
        await expect(rows.nth(i)).not.toHaveAttribute("data-frozen", "true");
      }
      const row = entryOfSheet(page, old.seq);
      await expect(row).toHaveAttribute("aria-current", "true");
      await expect(row).toHaveAttribute("data-kind", "setter");
      await expect(row).toHaveAttribute("data-frozen", "true");
      await expect(row).toContainText(old.name);
      await expect(row.getByTestId("editor-maps-entry-tag")).toHaveText("old setter map");
      await expect(entryOfSheet(page, bare.seq).getByTestId("editor-maps-entry-tag")).toHaveText("old setter map");
      await expect(page.getByTestId("editor-map-name")).toHaveText(old.name);
      // No controls and no Move under its entry; Generate above is the event's and stays.
      await expect(group.getByTestId("editor-layout-setter-controls")).toHaveCount(0);
      await expect(group.getByTestId("editor-layout-setter-generate")).toBeEnabled();
      await expect(group.getByTestId("editor-layout-setter-unassigned")).toHaveCount(0);

      // The panel: Paper alone, saying what the row is; the reason behind the info button.
      const sections = await page.getByTestId("editor-layout-panel").getByTestId("editor-inspector")
        .evaluate((el) => [...el.querySelectorAll("section[data-testid]")].filter((x) => !x.parentElement?.closest("section")).map((x) => x.getAttribute("data-testid")));
      expect(sections).toEqual(["editor-layout-sheet"]);
      await expect(page.getByTestId("editor-layout-frozen")).toContainText("Old setter map of one course");
      for (const id of ["editor-layout-sheet-name", "editor-layout-print-scale", "editor-layout-paper-size", "editor-layout-margin", "editor-layout-control-names", "editor-layout-recalculate",
        "editor-layout-use-event-sizes", "editor-layout-template", "editor-layout-load-template", "editor-layout-template-use-all"]) {
        await expect(page.getByTestId(id), id).toHaveCount(0);
      }
      await expect(page.getByTestId("editor-layout-sheet-info")).toHaveAttribute("aria-expanded", "false");
      await page.getByTestId("editor-layout-sheet-info").click();
      await expect(page.getByTestId("editor-layout-sheet-info-text")).toContainText("whole event");

      // The rail and its keys are off; the page is drawn as it prints (its group, no legs) and nothing on it moves.
      for (const key of ["V", "T", "I", "R", "P"]) await expect(page.getByTestId(`editor-layout-tool-${key}`)).toBeDisabled();
      await expect(page.getByTestId("editor-snapping")).toBeDisabled();
      await page.keyboard.press("t");
      await expect(page.getByTestId("editor-layout-tool-T")).toHaveAttribute("aria-pressed", "false");
      const paper = await pageToPaperOf(page, { x: 8, y: 8, width: 194, height: 281 });
      const at = await toPage(page, paper({ x: 60, y: 120 }));
      await clickMap(page, at);
      await drag(page, at, { x: at.x + 60, y: at.y + 40 });
      await page.keyboard.press("Delete");
      await page.keyboard.press("Control+d");
      await viewSettled(page);
      expect(writes).toEqual([]);
      expect(await stored()).toBe(before);

      // It prints: Export ▾ This sheet.
      await page.getByTestId("editor-export").click();
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("editor-export-sheet").click()]);
      expect((await analysePdf(await readFile((await download.path())!))).pages).toBe(1);

      // The one without a template: named as what it is, not as a map without a layout; Delete alone.
      await entryOfSheet(page, bare.seq).click();
      await expect(entryOfSheet(page, bare.seq)).toHaveAttribute("aria-current", "true", { timeout: 30_000 });
      await expect(page.getByTestId("editor-layout-frozen")).toContainText("without a template");
      await expect(page.getByTestId("editor-layout-create-sheet")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-tool-T")).toBeDisabled();
      page.once("dialog", (d) => void d.accept());
      const gone = waitForTrpc(page, "courseMap.delete");
      await page.getByTestId("editor-layout-delete-sheet").click();
      await gone;
      await expect(entryOfSheet(page, bare.seq)).toHaveCount(0);
      await expect(entry(page, `course:${f.a.id}`)).toHaveAttribute("aria-current", "true");

      // Delete: the row goes and the course's own map is shown, editable as ever.
      await row.click();
      await expect(scope).toHaveAttribute("data-sheet", String(old.seq), { timeout: 30_000 });
      page.once("dialog", (d) => void d.accept());
      const deleted = waitForTrpc(page, "courseMap.delete");
      await page.getByTestId("editor-layout-delete-sheet").click();
      await deleted;
      await expect(entryOfSheet(page, old.seq)).toHaveCount(0);
      await expect(entry(page, `course:${f.a.id}`)).toHaveAttribute("aria-current", "true");
      await expect(scope).not.toHaveAttribute("data-frozen", "true");
      await expect(page.getByTestId("editor-layout-sheet-name")).toHaveCount(1);
      await expect(rows).toHaveCount(2);
      expect(writes).toEqual([]);
    } finally {
      await f.drop();
    }
  });
});

// K12 (docs/course-layout.md §8 "Moved numbers"; 11-layout-model §2 item 8): on All controls and an event's setter
// map a control's number is dragged to its place, per map; a course's map takes none.
test.describe("K12: moved control numbers (docs/course-layout.md §8)", () => {
  desktopOnly();

  type Offsets = Record<string, { dx: number; dy: number }>;
  type Site = { id: string; role: string; x: number; y: number; labelAt: Pt | null };
  const sites = (page: Page): Promise<Site[]> =>
    page.locator('[data-testid="course-layer"] [data-testid="course-site"]').evaluateAll((els) => els.map((el) => {
      const l = el.querySelector('[data-testid="course-label"]');
      return {
        id: el.getAttribute("data-site-id")!, role: el.getAttribute("data-role")!,
        x: Number(el.getAttribute("data-x")), y: Number(el.getAttribute("data-y")),
        labelAt: l ? { x: Number(l.getAttribute("data-x")), y: Number(l.getAttribute("data-y")) } : null,
      };
    }));
  const labelAt = async (page: Page, id: string) => (await sites(page)).find((s) => s.id === id)?.labelAt ?? null;
  /** The map's record as the editor's read answers it (public control ids). */
  const stored = async (seq: number) => (await trpcCall<{ sheet: { labelOffsets: Offsets } }>("courseMap.resolveSheet", { seq }, false)).sheet.labelOffsets;
  /** The moved numbers on the printed sheet (control uuids; no key = none). */
  const inJob = async (page: Page, nameId: string, seq: number): Promise<Offsets> => {
    const res = await page.request.get(`/api/maps/${nameId}/print-job?maps=${seq}`);
    expect(res.ok()).toBe(true);
    return ((await res.json()) as { sheets: { course: { viewOptions: { labelOffsets?: Offsets } } }[] }).sheets[0].course.viewOptions.labelOffsets ?? {};
  };
  const selected = (page: Page) => page.getByTestId("editor-layout-selected");
  const shown = async (page: Page, seq: number) => {
    await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(seq), { timeout: 30_000 });
    await viewSettled(page);
  };
  const open = async (page: Page, nameId: string, course: number, seq: number, count?: number) => {
    await page.goto(`/${nameId}/course-editor?course=${course}&mode=layout&sheet=${seq}`);
    await editorReady(page);
    await shown(page, seq);
    await expect.poll(async () => (await sites(page)).filter((s) => s.labelAt).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(count ?? 1);
  };
  const near = (a: { dx: number; dy: number } | undefined, b: { dx: number; dy: number }) => !!a && Math.abs(a.dx - b.dx) < 0.5 && Math.abs(a.dy - b.dy) < 0.5;
  /** Controls with a number, the one that stands most alone first: its number has no other ink or page object near it. */
  const byRoom = (all: readonly Site[], among: (s: Site) => boolean = () => true) => {
    const alone = (s: Site) => Math.min(...all.filter((o) => o.id !== s.id).map((o) => Math.hypot(o.x - s.x, o.y - s.y)));
    return all.filter((s) => s.role === "control" && s.labelAt && among(s)).sort((a, b) => alone(b) - alone(a));
  };
  /** A click on a control's number selects it: the first of `candidates` whose number takes the press (none lies under a page object or the block). */
  const pick = async (page: Page, candidates: readonly Site[]): Promise<Site> => {
    for (const s of candidates.slice(0, 6)) {
      const at = await toPage(page, s.labelAt!);
      if (await coveredBy(page, at)) continue;
      await page.mouse.click(at.x, at.y);
      if ((await selected(page).getAttribute("data-kind")) === "number") return s;
    }
    throw new Error("no number of the map took a click");
  };

  test("All controls: a number is dragged to its place in one write, drawn and printed there; Ctrl+Z, redo, Reset position; Delete leaves it; a course's map takes no number", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const allSeq = (await listRows()).find((r) => r.kind === "all_controls")!.seq;
      await open(page, nameId, f.a.id, allSeq, 3);
      expect(await stored(allSeq)).toEqual({});
      const saves: string[] = [];
      page.on("request", (r) => { if (r.method() === "POST" && trpcProcedures(r.url()).includes("courseMap.saveLayout")) saves.push(r.url()); });
      // A click selects the number and writes nothing.
      const X = await pick(page, byRoom(await sites(page)));
      await viewSettled(page);
      expect(saves).toHaveLength(0);
      const was = X.labelAt!;
      await expect(selected(page)).toHaveAttribute("data-kind", "number");
      await expect(page.getByTestId("editor-layout-number-name")).toHaveAttribute("data-number-id", X.id);
      await expect(page.getByTestId("editor-layout-number-name")).toHaveAttribute("data-moved", "false");
      const reset = page.getByTestId("editor-layout-number-reset");
      await expect(reset).toBeDisabled();
      const resetBox = await reset.boundingBox();
      // The mark on the canvas is the UI layer's; nothing of the editor's chrome floats over the page for it.
      await expect(page.locator('[data-testid="editor-layout-number"]')).toHaveCount(1);

      // The drag: 7 mm right and 6 mm down on the map, one write.
      const want = { dx: was.x + 7 - X.x, dy: was.y - 6 - X.y };
      const wrote = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, await toPage(page, was), await toPage(page, { x: was.x + 7, y: was.y - 6 }));
      await wrote;
      await expect.poll(async () => near((await stored(allSeq))[X.id], want), { timeout: 15_000 }).toBe(true);
      expect(Object.keys(await stored(allSeq))).toEqual([X.id]);
      expect(saves).toHaveLength(1);
      const moved = (await stored(allSeq))[X.id];
      // The canvas draws it there.
      await expect.poll(async () => { const at = await labelAt(page, X.id); return !!at && Math.abs(at.x - (X.x + moved.dx)) < 0.01 && Math.abs(at.y - (X.y + moved.dy)) < 0.01; }, { timeout: 15_000 }).toBe(true);
      // The print job carries the one entry, with the same offset.
      const job = Object.values(await inJob(page, nameId, allSeq));
      expect(job).toEqual([moved]);
      await expect(page.getByTestId("editor-layout-number-name")).toHaveAttribute("data-moved", "true");
      await expect(reset).toBeEnabled();
      expect(await reset.boundingBox()).toEqual(resetBox);

      // Ctrl+Z takes it back to automatic placement, redo moves it again: one undo entry.
      await page.keyboard.press("Control+z");
      await expect.poll(() => stored(allSeq), { timeout: 15_000 }).toEqual({});
      await expect.poll(async () => { const at = await labelAt(page, X.id); return !!at && Math.abs(at.x - was.x) < 0.01 && Math.abs(at.y - was.y) < 0.01; }, { timeout: 15_000 }).toBe(true);
      expect(await inJob(page, nameId, allSeq)).toEqual({});
      await page.keyboard.press("Control+y");
      await expect.poll(() => stored(allSeq), { timeout: 15_000 }).toEqual({ [X.id]: moved });

      // Delete does nothing to a number: it stays selected and where it is.
      const at = await toPage(page, { x: X.x + moved.dx, y: X.y + moved.dy });
      await page.mouse.click(at.x, at.y);
      await expect(selected(page)).toHaveAttribute("data-kind", "number");
      await page.keyboard.press("Delete");
      await expect(selected(page)).toHaveAttribute("data-kind", "number");
      expect(await stored(allSeq)).toEqual({ [X.id]: moved });

      // Reset position: back to automatic placement, the button in place and disabled; one undo entry of its own.
      await expect(reset).toBeEnabled();
      const cleared = waitForTrpc(page, "courseMap.saveLayout");
      await reset.click();
      await cleared;
      await expect.poll(() => stored(allSeq), { timeout: 15_000 }).toEqual({});
      await expect(reset).toBeDisabled();
      expect(await reset.boundingBox()).toEqual(resetBox);
      await page.keyboard.press("Control+z");
      await expect.poll(() => stored(allSeq), { timeout: 15_000 }).toEqual({ [X.id]: moved });
      await page.keyboard.press("Control+z");
      await expect.poll(() => stored(allSeq), { timeout: 15_000 }).toEqual({});

      // A course's map: its numbers are the course's, so a drag from one pans (nothing is written) and a click on one
      // selects no number.
      const courseSeq = (await listRows()).find((r) => r.kind === "course" && r.courseId === f.a.id && r.class === null)!.seq;
      await open(page, nameId, f.a.id, courseSeq);
      const before = saves.length;
      const numbered = (await sites(page)).filter((s) => s.role === "control" && s.labelAt);
      expect(numbered.length).toBeGreaterThan(0);
      const p = await toPage(page, numbered[0].labelAt!);
      await drag(page, p, { x: p.x + 40, y: p.y + 30 });
      await viewSettled(page);
      expect(saves.length).toBe(before);
      const q = await toPage(page, numbered[0].labelAt!);
      await page.mouse.click(q.x, q.y);
      await expect(selected(page)).not.toHaveAttribute("data-kind", "number");
      expect(await stored(courseSeq)).toEqual({});
      await expect(page.getByTestId("editor-layout-number-reset")).toHaveCount(0);
    } finally {
      await f.drop();
    }
  });

  test("a setter map: its own record, kept whole by a later drag when a control has gone to another setter map and come back", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const [s1, s2] = f.setters;
      expect(s1.setter!.controls.length).toBeGreaterThan(2);
      await open(page, nameId, f.a.id, s1.seq, 2);
      const group = new Set(s1.setter!.controls.map(String));
      const Y = await pick(page, byRoom(await sites(page), (s) => group.has(s.id)));
      const was = Y.labelAt!;
      const wrote = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, await toPage(page, was), await toPage(page, { x: was.x - 6, y: was.y + 5 }));
      await wrote;
      await expect.poll(async () => near((await stored(s1.seq))[Y.id], { dx: was.x - 6 - Y.x, dy: was.y + 5 - Y.y }), { timeout: 15_000 }).toBe(true);
      const y = (await stored(s1.seq))[Y.id];
      // The other setter map and All controls have no record: a number is moved per map.
      expect(await stored(s2.seq)).toEqual({});
      expect(Object.values(await inJob(page, nameId, s1.seq))).toEqual([y]);

      // Y goes to the other setter map by the list's *Move to next setter*, while its number is selected: the number
      // is no longer drawn here, so the selection and its outline go; its entry stays in this map's record.
      await expect(selected(page)).toHaveAttribute("data-kind", "number");
      await expect(page.getByTestId("editor-layout-number-name")).toHaveAttribute("data-number-id", Y.id);
      await expect(page.locator('[data-testid="editor-layout-number"]')).toHaveCount(1);
      const list = page.getByTestId("editor-maps-group-setter").getByTestId("editor-layout-setter-controls");
      await list.getByTestId("editor-layout-setter-controls-toggle").click();
      const row = list.locator(`[data-testid="editor-layout-setter-control"][data-control-id="${Y.id}"]`);
      await expect(row).toBeVisible();
      const went = waitForTrpc(page, "layout.moveToSetter");
      await row.getByTestId("editor-layout-setter-move").click();
      await went;
      await expect.poll(async () => (await sites(page)).some((s) => s.id === Y.id), { timeout: 15_000 }).toBe(false);
      await expect(selected(page)).not.toHaveAttribute("data-kind", "number");
      await expect(page.locator('[data-testid="editor-layout-number"]')).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-number-reset")).toHaveCount(0);
      await shown(page, s1.seq);
      expect(await stored(s1.seq)).toEqual({ [Y.id]: y });
      expect(await inJob(page, nameId, s1.seq)).toEqual({});
      // Another number is dragged meanwhile: the save sends the whole record, Y's entry with it.
      const Z = await pick(page, byRoom(await sites(page), (s) => group.has(s.id) && s.id !== Y.id));
      const zWas = Z.labelAt!;
      const again = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, await toPage(page, zWas), await toPage(page, { x: zWas.x + 5, y: zWas.y + 5 }));
      await again;
      await expect.poll(async () => Object.keys(await stored(s1.seq)).sort(), { timeout: 15_000 }).toEqual([Y.id, Z.id].sort());
      expect((await stored(s1.seq))[Y.id]).toEqual(y);

      // Y comes back: its number is where it was put.
      await trpcCall("layout.moveToSetter", { controlId: Number(Y.id), sheet: s1.seq });
      await open(page, nameId, f.a.id, s1.seq);
      await expect.poll(async () => { const at = await labelAt(page, Y.id); return !!at && Math.abs(at.x - (Y.x + y.dx)) < 0.01 && Math.abs(at.y - (Y.y + y.dy)) < 0.01; }, { timeout: 15_000 }).toBe(true);
      expect(Object.values(await inJob(page, nameId, s1.seq))).toHaveLength(2);
    } finally {
      await f.drop();
    }
  });
});

// K19b (docs/course-layout.md §8 "Distributing controls"): on All controls every control is ringed in its setter
// map's colour with the setter number; controls are picked by a click and sent to a setter map in one write.
test.describe("K19b: distributing controls between setter maps (docs/course-layout.md §8)", () => {
  desktopOnly();

  type Ring = { id: string; setter: string; x: number; y: number };
  const rings = (page: Page): Promise<Ring[]> =>
    page.locator('[data-testid="editor-layout-setter-ring"]').evaluateAll((els) => els.map((el) => ({
      id: el.getAttribute("data-id")!, setter: el.getAttribute("data-setter")!, x: Number(el.getAttribute("data-x")), y: Number(el.getAttribute("data-y")),
    })));
  const selected = (page: Page) => page.getByTestId("editor-layout-selected");
  const toggle = (page: Page) => page.getByTestId("editor-layout-setter-distribute");
  const row = (page: Page, seq: number) => page.locator(`[data-testid="editor-layout-distribute-row"][data-sheet="${seq}"]`);
  const moveHere = (page: Page, seq: number) => row(page, seq).getByTestId("editor-layout-distribute-assign");
  const groups = async () => new Map((await listRows()).filter((r) => r.kind === "setter" && r.courseId === null).map((r) => [r.seq, new Set(r.setter!.controls)]));
  /** Controls of `group` that stand most alone, so a click on one is on nothing else. */
  const alone = (all: readonly Ring[], group: ReadonlySet<number>) => {
    const room = (s: Ring) => Math.min(...all.filter((o) => o.id !== s.id).map((o) => Math.hypot(o.x - s.x, o.y - s.y)));
    return all.filter((s) => group.has(Number(s.id))).sort((a, b) => room(b) - room(a));
  };
  /** A click on the map, with Shift held or not. */
  const click = async (page: Page, at: Pt, shift = false) => {
    if (shift) await page.keyboard.down("Shift");
    await page.mouse.click(at.x, at.y);
    if (shift) await page.keyboard.up("Shift");
  };
  /** Clicks controls of `candidates` (Shift held: adds) until `want` are picked; a control under a page object or the block is passed over. */
  const pick = async (page: Page, candidates: readonly Ring[], want: number, shift = false): Promise<Ring[]> => {
    const got: Ring[] = [];
    const before = shift ? Number((await selected(page).getAttribute("data-count")) || 0) : 0;
    for (const s of candidates) {
      if (got.length === want) break;
      const at = await toPage(page, { x: s.x, y: s.y });
      if (await coveredBy(page, at)) continue;
      await click(page, at, shift || got.length > 0);
      const count = before + got.length + 1;
      const took = await expect.poll(() => selected(page).getAttribute("data-count"), { timeout: 2_000 }).toBe(String(count)).then(() => true, () => false);
      if (took) got.push(s);
    }
    expect(got).toHaveLength(want);
    return got;
  };

  test("the view on All controls: rings in the setter maps' colours with the setter number, a click and Shift-click pick controls, Move here sends them in one write with one undo entry; Escape and another map leave the view", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const [s1, s2] = f.setters;
      const allSeq = (await listRows()).find((r) => r.kind === "all_controls")!.seq;
      const was = await groups();
      expect(was.get(s1.seq)!.size).toBeGreaterThan(2);
      // A course's map is shown: the button is in the Setter maps group, not pressed, and nothing is ringed.
      const courseSeq = (await listRows()).find((r) => r.kind === "course" && r.courseId === f.a.id && r.class === null)!.seq;
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${courseSeq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(courseSeq), { timeout: 30_000 });
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
      await expect(page.getByTestId("editor-layout-setter-ring")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-distribute")).toHaveCount(0);
      await expect(page.getByTestId("editor-maps-entry-swatch")).toHaveCount(0);

      // Pressed: All controls is shown with the view on.
      const sent: string[] = [];
      page.on("request", (r) => { if (r.method() === "POST") sent.push(...trpcProcedures(r.url()).filter((p) => /^layout\.(assignToSetters|moveToSetter)$|^courseMap\.saveLayout$/.test(p))); });
      await toggle(page).click();
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(allSeq), { timeout: 30_000 });
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
      await viewSettled(page);
      const placed = [...was.get(s1.seq)!, ...was.get(s2.seq)!].length;
      await expect.poll(async () => (await rings(page)).length, { timeout: 30_000 }).toBe(placed);
      const all = await rings(page);
      // Every control wears its setter map's number; the number disc and the list entry carry the same colour.
      for (const r of all) expect([r.id, r.setter]).toEqual([r.id, was.get(s1.seq)!.has(Number(r.id)) ? "1" : "2"]);
      await expect(page.getByTestId("editor-layout-setter-number")).toHaveCount(placed);
      await expect(page.locator(`[data-testid="editor-layout-setter-number"][data-id="${all[0].id}"]`)).toHaveAttribute("data-text", all[0].setter);
      const swatches = page.getByTestId("editor-maps-group-setter").getByTestId("editor-maps-entry-swatch");
      await expect(swatches).toHaveCount(2);
      const colours = await swatches.evaluateAll((els) => els.map((el) => el.getAttribute("data-colour")));
      expect(new Set(colours).size).toBe(2);
      expect(await page.getByTestId("editor-layout-distribute-swatch").evaluateAll((els) => els.map((el) => el.getAttribute("data-colour")))).toEqual(colours);
      const ringColour = (id: string) => page.locator(`[data-testid="editor-layout-setter-ring"][data-id="${id}"]`).getAttribute("stroke");
      expect(await ringColour(String([...was.get(s1.seq)!][0]))).toBe(colours[0]);
      expect(await ringColour(String([...was.get(s2.seq)!][0]))).toBe(colours[1]);

      // The panel's section, first in the panel: a row a setter map with its count, Move here in place and disabled.
      const section = page.getByTestId("editor-layout-distribute");
      await expect(section).toBeVisible();
      expect(await section.evaluate((el) => el.parentElement?.firstElementChild === el)).toBe(true);
      await expect(row(page, s1.seq)).toHaveAttribute("data-count", String(was.get(s1.seq)!.size));
      await expect(row(page, s2.seq)).toHaveAttribute("data-count", String(was.get(s2.seq)!.size));
      for (const s of [s1, s2]) {
        await expect(moveHere(page, s.seq)).toBeDisabled();
        await expect(moveHere(page, s.seq)).toHaveAttribute("title", "Select controls on the map first");
      }
      const box = await moveHere(page, s2.seq).boundingBox();

      // A click picks a control, Shift-click adds one and takes one out again.
      const [A, B] = await pick(page, alone(all, was.get(s1.seq)!), 2);
      await expect(selected(page)).toHaveAttribute("data-count", "2");
      await expect(page.getByTestId("editor-layout-control-selected")).toHaveCount(2);
      const atB = await toPage(page, { x: B.x, y: B.y });
      await click(page, atB, true);
      await expect(selected(page)).toHaveAttribute("data-count", "1");
      await click(page, atB, true);
      await expect(selected(page)).toHaveAttribute("data-count", "2");
      await expect(page.getByTestId("editor-layout-distribute-rows")).toHaveAttribute("data-selected", `${A.id},${B.id}`);
      // Their own map's button says they are there already; the other's is ready, in the same place.
      await expect(moveHere(page, s1.seq)).toBeDisabled();
      await expect(moveHere(page, s1.seq)).toHaveAttribute("title", "The selected controls are in this setter map already");
      await expect(moveHere(page, s2.seq)).toBeEnabled();
      expect(await moveHere(page, s2.seq).boundingBox()).toEqual(box);
      expect(sent).toEqual([]);

      // Move here: one write for both controls.
      const wrote = waitForTrpc(page, "layout.assignToSetters");
      await moveHere(page, s2.seq).click();
      await wrote;
      const ids = [Number(A.id), Number(B.id)];
      const inSecond = async () => { const g = await groups(); return ids.every((id) => g.get(s2.seq)!.has(id) && !g.get(s1.seq)!.has(id)); };
      await expect.poll(inSecond, { timeout: 15_000 }).toBe(true);
      expect(sent).toEqual(["layout.assignToSetters"]);
      await expect(row(page, s1.seq)).toHaveAttribute("data-count", String(was.get(s1.seq)!.size - 2));
      await expect(row(page, s2.seq)).toHaveAttribute("data-count", String(was.get(s2.seq)!.size + 2));
      for (const id of [A.id, B.id]) await expect(page.locator(`[data-testid="editor-layout-setter-ring"][data-id="${id}"]`)).toHaveAttribute("data-setter", "2");
      // The controls stay picked, and are now in the map they were sent to.
      await expect(selected(page)).toHaveAttribute("data-count", "2");
      await expect(moveHere(page, s2.seq)).toBeDisabled();
      await expect(moveHere(page, s1.seq)).toBeEnabled();

      // One undo entry: Ctrl+Z puts both back, redo sends them again.
      await page.keyboard.press("Control+z");
      await expect.poll(groups, { timeout: 15_000 }).toEqual(was);
      await expect(page.locator(`[data-testid="editor-layout-setter-ring"][data-id="${A.id}"]`)).toHaveAttribute("data-setter", "1");
      await page.keyboard.press("Control+y");
      await expect.poll(inSecond, { timeout: 15_000 }).toBe(true);
      await page.keyboard.press("Control+z");
      await expect.poll(groups, { timeout: 15_000 }).toEqual(was);
      expect(sent).toEqual(["layout.assignToSetters", "layout.assignToSetters", "layout.assignToSetters", "layout.assignToSetters"]);

      // Delete takes no control away; Escape drops the picked controls, and then leaves the view.
      await page.keyboard.press("Delete");
      await expect(selected(page)).toHaveAttribute("data-count", "2");
      await page.keyboard.press("Escape");
      await expect(selected(page)).not.toHaveAttribute("data-kind", "controls");
      await expect(page.getByTestId("editor-layout-control-selected")).toHaveCount(0);
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
      await expect(page.getByTestId("editor-layout-setter-ring")).toHaveCount(0);
      await expect(section).toHaveCount(0);
      await expect(page.getByTestId("editor-maps-entry-swatch")).toHaveCount(0);

      // On again; a visit to Course mode leaves the view.
      await toggle(page).click();
      await expect.poll(async () => (await rings(page)).length, { timeout: 30_000 }).toBe(placed);
      await page.getByTestId("editor-mode-course").click();
      await expect(page.getByTestId("editor-mode-course")).toHaveAttribute("aria-pressed", "true");
      await page.getByTestId("editor-mode-layout").click();
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "false", { timeout: 30_000 });
      await expect(page.getByTestId("editor-layout-setter-ring")).toHaveCount(0);

      // On again; another map picked in the list leaves the view.
      await toggle(page).click();
      await expect.poll(async () => (await rings(page)).length, { timeout: 30_000 }).toBe(placed);
      await entryOfSheet(page, s1.seq).click();
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(s1.seq), { timeout: 30_000 });
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
      await expect(page.getByTestId("editor-layout-setter-ring")).toHaveCount(0);
      expect(await groups()).toEqual(was);
      expect(sent.filter((p) => p !== "layout.assignToSetters")).toEqual([]);
    } finally {
      await f.drop();
    }
  });

  test("a click on a control's number picks the control (no number is dragged in the view); a control in no setter map has a dashed ring, a dash and its line, and Move here takes it in", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const [s1, s2] = f.setters;
      const allSeq = (await listRows()).find((r) => r.kind === "all_controls")!.seq;
      const was = await groups();
      // One control out of every setter map, as an undo of a move from none leaves it.
      const out = [...was.get(s2.seq)!][0];
      await trpcCall("layout.assignToSetters", { moves: [{ sheet: null, controls: [out] }] });
      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${allSeq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(allSeq), { timeout: 30_000 });
      await toggle(page).click();
      await viewSettled(page);
      await expect.poll(async () => (await rings(page)).length, { timeout: 30_000 }).toBeGreaterThan(2);
      const ring = page.locator(`[data-testid="editor-layout-setter-ring"][data-id="${out}"]`);
      await expect(ring).toHaveAttribute("data-setter", "");
      await expect(ring).toHaveAttribute("stroke-dasharray", /\d/);
      await expect(page.locator(`[data-testid="editor-layout-setter-number"][data-id="${out}"]`)).toHaveAttribute("data-text", "–");
      await expect(page.getByTestId("editor-layout-distribute-unassigned")).toHaveAttribute("data-count", "1");

      // The number of a control of the first map: a click on it picks the control, and a drag from it writes nothing.
      const saves: string[] = [];
      page.on("request", (r) => { if (r.method() === "POST" && trpcProcedures(r.url()).includes("courseMap.saveLayout")) saves.push(r.url()); });
      const labels = await page.locator('[data-testid="course-layer"] [data-testid="course-site"]').evaluateAll((els) => els.flatMap((el) => {
        const l = el.querySelector('[data-testid="course-label"]');
        return l ? [{ id: el.getAttribute("data-site-id")!, x: Number(l.getAttribute("data-x")), y: Number(l.getAttribute("data-y")) }] : [];
      }));
      let picked: string | null = null;
      for (const l of labels.filter((x) => was.get(s1.seq)!.has(Number(x.id)))) {
        const at = await toPage(page, { x: l.x, y: l.y });
        if (await coveredBy(page, at)) continue;
        await page.mouse.click(at.x, at.y);
        if ((await selected(page).getAttribute("data-kind")) === "controls") { picked = l.id; break; }
      }
      expect(picked).not.toBeNull();
      await expect(page.getByTestId("editor-layout-distribute-rows")).toHaveAttribute("data-selected", picked!);
      await expect(page.getByTestId("editor-layout-number")).toHaveCount(0);
      const l = labels.find((x) => x.id === picked)!;
      const from = await toPage(page, { x: l.x, y: l.y });
      await drag(page, from, { x: from.x + 40, y: from.y + 30 });
      await viewSettled(page);
      expect(saves).toEqual([]);

      // The control in no setter map is picked by its ring and sent to the first map: its line goes.
      const at = await toPage(page, { x: Number(await ring.getAttribute("data-x")), y: Number(await ring.getAttribute("data-y")) });
      expect(await coveredBy(page, at), "the control in no setter map is under a page object or the block").toBeFalsy();
      await page.mouse.click(at.x, at.y);
      await expect(page.getByTestId("editor-layout-distribute-rows")).toHaveAttribute("data-selected", String(out));
      const wrote = waitForTrpc(page, "layout.assignToSetters");
      await moveHere(page, s1.seq).click();
      await wrote;
      await expect.poll(async () => (await groups()).get(s1.seq)!.has(out), { timeout: 15_000 }).toBe(true);
      await expect(ring).toHaveAttribute("data-setter", "1");
      await expect(page.getByTestId("editor-layout-distribute-unassigned")).toHaveCount(0);
      // Undone, it is in no setter map again (the server's `sheet: null`).
      await page.keyboard.press("Control+z");
      await expect.poll(async () => [...(await groups()).values()].some((g) => g.has(out)), { timeout: 15_000 }).toBe(false);
      await expect(ring).toHaveAttribute("data-setter", "");
    } finally {
      await f.drop();
    }
  });

  // ─── K19c: the lasso, one map emphasised, a map that no longer fits, the result line ───
  type Box = { x0: number; y0: number; x1: number; y1: number };
  /**
   * Shift-drags a lasso round the screen rectangle `r`, from its corner farthest from every point of `avoid` (the
   * controls and their numbers: a Shift-press on one is a Shift-click, not a lasso) and round the other three.
   * `end: "escape"` presses Escape before the release. False when the press started no lasso (the drag is
   * cancelled with Escape and released).
   */
  const lassoRound = async (page: Page, r: Box, avoid: readonly Pt[], end: "release" | "escape" = "release"): Promise<boolean> => {
    const corners = [{ x: r.x0, y: r.y0 }, { x: r.x1, y: r.y0 }, { x: r.x1, y: r.y1 }, { x: r.x0, y: r.y1 }];
    const clear = (c: Pt) => Math.min(...avoid.map((a) => Math.hypot(a.x - c.x, a.y - c.y)));
    let i = -1;
    for (let k = 0; k < 4; k++) if (!(await coveredBy(page, corners[k])) && (i < 0 || clear(corners[k]) > clear(corners[i]))) i = k;
    if (i < 0) return false;
    const path = [...corners.slice(i), ...corners.slice(0, i)];
    await page.keyboard.down("Shift");
    await page.mouse.move(path[0].x, path[0].y);
    await page.mouse.down();
    await page.mouse.move(path[0].x + (path[1].x - path[0].x) / 3, path[0].y + (path[1].y - path[0].y) / 3, { steps: 3 });
    const started = await expect(page.getByTestId("editor-layout-lasso")).toHaveCount(1, { timeout: 2_000 }).then(() => true, () => false);
    if (started) for (const q of path.slice(1)) await page.mouse.move(q.x, q.y, { steps: 6 });
    if (!started || end === "escape") await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.keyboard.up("Shift");
    return started;
  };
  const outsideOf = async (seq: number) =>
    (await trpcCall<Array<{ seq: number; validation: { issues: Array<{ code: string }> } }>>("courseMap.list", undefined, false))
      .find((r) => r.seq === seq)!.validation.issues.filter((i) => i.code === "control_outside_frame").length;

  test("K19c: a Shift-drag lassoes controls and adds them to the picked ones; a row's name emphasises its map; a setter map with controls outside its frame offers Recalculate by a second click; a line says what a move did", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const [s1, s2] = f.setters;
      const allSeq = (await listRows()).find((r) => r.kind === "all_controls")!.seq;
      const was = await groups();
      // The second setter map looks far away from its controls: every one of them is outside its frame.
      await trpcCall("courseMap.update", { id: s2.seq, windowCenter: { x: 5000, y: 5000 } });
      const outsideWas = await outsideOf(s2.seq);
      expect(outsideWas, "the list reports the second map's controls outside its frame").toBeGreaterThan(0);
      expect(await outsideOf(s1.seq)).toBe(0);

      await page.goto(`/${nameId}/course-editor?course=${f.a.id}&mode=layout&sheet=${allSeq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(allSeq), { timeout: 30_000 });
      const sent: string[] = [];
      page.on("request", (r) => { if (r.method() === "POST") sent.push(...trpcProcedures(r.url()).filter((p) => /^layout\.|^courseMap\.(saveLayout|update)$/.test(p))); });
      await toggle(page).click();
      await viewSettled(page);
      const placed = [...was.get(s1.seq)!, ...was.get(s2.seq)!].length;
      await expect.poll(async () => (await rings(page)).length, { timeout: 30_000 }).toBe(placed);
      const all = await rings(page);

      // The rows: the first map fits, the second says how many of its controls are outside its frame and offers Recalculate.
      const outside = (seq: number) => row(page, seq).getByTestId("editor-layout-distribute-outside");
      const recalc = (seq: number) => row(page, seq).getByTestId("editor-layout-distribute-recalculate");
      const name = (seq: number) => row(page, seq).getByTestId("editor-layout-distribute-name");
      await expect(row(page, s1.seq)).toHaveAttribute("data-outside", "0");
      await expect(outside(s1.seq)).toHaveCount(0);
      await expect(recalc(s1.seq)).toHaveCount(0);
      await expect(row(page, s2.seq)).toHaveAttribute("data-outside", String(outsideWas));
      await expect(outside(s2.seq)).toHaveAttribute("data-count", String(outsideWas));
      await expect(outside(s2.seq)).toContainText(`${outsideWas} control`);
      await expect(recalc(s2.seq)).toHaveAttribute("data-armed", "false");
      await expect(page.getByTestId("editor-layout-distribute-result")).toHaveCount(0);

      // A row's name emphasises its map: its rings are marked on, every other off; again, none. Nothing is sent.
      const ringOf = (id: string) => page.locator(`[data-testid="editor-layout-setter-ring"][data-id="${id}"]`);
      const of1 = all.find((x) => x.setter === "1")!, of2 = all.find((x) => x.setter === "2")!;
      await expect(name(s1.seq)).toHaveAttribute("aria-pressed", "false");
      await expect(ringOf(of1.id)).not.toHaveAttribute("data-emphasis", /./);
      await name(s1.seq).click();
      await expect(name(s1.seq)).toHaveAttribute("aria-pressed", "true");
      await expect(ringOf(of1.id)).toHaveAttribute("data-emphasis", "on");
      await expect(ringOf(of2.id)).toHaveAttribute("data-emphasis", "off");
      await expect(page.locator('[data-testid="editor-layout-setter-ring"][data-emphasis="on"]')).toHaveCount(was.get(s1.seq)!.size);
      await name(s2.seq).click();
      await expect(name(s1.seq)).toHaveAttribute("aria-pressed", "false");
      await expect(ringOf(of2.id)).toHaveAttribute("data-emphasis", "on");
      await name(s2.seq).click();
      await expect(name(s2.seq)).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator('[data-testid="editor-layout-setter-ring"][data-emphasis]')).toHaveCount(0);
      expect(sent).toEqual([]);

      // The lasso: a rectangle round one control, small enough to hold no other. Zoomed in on A, the control of
      // the first map that stands most alone, until there is room to draw round it.
      const [A] = alone(all, was.get(s1.seq)!);
      const viewer = (await page.getByTestId("map-viewer").boundingBox())!;
      const labelsOf = () => page.locator('[data-testid="course-layer"] [data-testid="course-label"]').evaluateAll((els) => els.map((el) => ({ x: Number(el.getAttribute("data-x")), y: Number(el.getAttribute("data-y")) })));
      const laidOut = async () => {
        const onPage = await paperToPageOf(page);
        const px = all.map((s) => ({ ...s, at: onPage({ x: s.x, y: s.y }) }));
        const room = (id: string) => { const me = px.find((s) => s.id === id)!; return Math.min(...px.filter((o) => o.id !== id).map((o) => Math.hypot(o.at.x - me.at.x, o.at.y - me.at.y))); };
        const round = (id: string): Box => { const me = px.find((s) => s.id === id)!; const h = Math.min(70, room(id) * 0.45); return { x0: me.at.x - h, y0: me.at.y - h, x1: me.at.x + h, y1: me.at.y + h }; };
        const seen = (s: { at: Pt }) => s.at.x > viewer.x + 100 && s.at.x < viewer.x + viewer.width - 100 && s.at.y > viewer.y + 100 && s.at.y < viewer.y + viewer.height - 100;
        return { px, room, round, seen, avoid: [...px.map((s) => s.at), ...(await labelsOf()).map(onPage)] };
      };
      let v = await laidOut();
      for (let i = 0; i < 12 && v.room(A.id) < 90; i++) {
        const at = v.px.find((s) => s.id === A.id)!.at;
        await page.mouse.move(at.x, at.y);
        await page.mouse.wheel(0, -300);
        await viewSettled(page);
        v = await laidOut();
      }
      expect(v.room(A.id), "room round A after zooming in").toBeGreaterThanOrEqual(60);
      expect(v.seen(v.px.find((s) => s.id === A.id)!)).toBe(true);
      // C: another control in view with room round it.
      const C = v.px.filter((s) => s.id !== A.id && v.seen(s)).sort((x, y) => v.room(y.id) - v.room(x.id))[0];
      expect(C, "a second control in view").toBeTruthy();
      expect(v.room(C.id)).toBeGreaterThanOrEqual(40);
      expect(await lassoRound(page, v.round(A.id), v.avoid), "a lasso starts round A").toBe(true);
      await expect(page.getByTestId("editor-layout-lasso")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-distribute-rows")).toHaveAttribute("data-selected", A.id);
      // A second lasso adds to what is picked.
      expect(await lassoRound(page, v.round(C.id), v.avoid), "a lasso starts round C").toBe(true);
      await expect(page.getByTestId("editor-layout-distribute-rows")).toHaveAttribute("data-selected", `${A.id},${C.id}`);
      await expect(page.getByTestId("editor-layout-control-selected")).toHaveCount(2);
      // Escape in the middle of a lasso ends it with nothing added; the same key then drops the picked controls
      // (the viewer's rule for a drag in flight), and the view stays on.
      expect(await lassoRound(page, v.round(A.id), v.avoid, "escape")).toBe(true);
      await expect(page.getByTestId("editor-layout-lasso")).toHaveCount(0);
      await expect(selected(page)).not.toHaveAttribute("data-kind", "controls");
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
      expect(sent).toEqual([]);

      // Both picked again and sent to the second map: the result line says what the server moved (the controls
      // of the two that were not in that map already).
      expect(await lassoRound(page, v.round(A.id), v.avoid)).toBe(true);
      expect(await lassoRound(page, v.round(C.id), v.avoid)).toBe(true);
      await expect(selected(page)).toHaveAttribute("data-count", "2");
      const moving = [A.id, C.id].filter((id) => !was.get(s2.seq)!.has(Number(id))).length;
      const wrote = waitForTrpc(page, "layout.assignToSetters");
      await moveHere(page, s2.seq).click();
      await wrote;
      const result = page.getByTestId("editor-layout-distribute-result");
      await expect(result).toHaveAttribute("data-moved", String(moving), { timeout: 15_000 });
      await expect(result).toHaveAttribute("data-sheet", String(s2.seq));
      await expect(result).toHaveAttribute("data-skipped", "0");
      await expect(result).toContainText(`${moving} control`);
      // The second map now holds more controls outside its frame: the row follows the list.
      await expect.poll(() => outsideOf(s2.seq), { timeout: 15_000 }).toBe(outsideWas + moving);
      await expect(row(page, s2.seq)).toHaveAttribute("data-outside", String(outsideWas + moving));
      expect(sent).toEqual(["layout.assignToSetters"]);

      // Recalculate asks by a second click: a double-click only arms it, the button keeps its box, nothing is sent.
      const box = await recalc(s2.seq).boundingBox();
      const moveBox = await moveHere(page, s2.seq).boundingBox();
      await recalc(s2.seq).dblclick();
      await expect(recalc(s2.seq)).toHaveAttribute("data-armed", "true");
      await expect(recalc(s2.seq)).toHaveText(/Click again/);
      expect(await recalc(s2.seq).boundingBox()).toEqual(box);
      expect(await moveHere(page, s2.seq).boundingBox()).toEqual(moveBox);
      expect(sent).toEqual(["layout.assignToSetters"]);
      // It was armed on the groups as they were: an undo of the move disarms it, and so does the redo.
      await page.keyboard.press("Control+z");
      await expect.poll(groups, { timeout: 15_000 }).toEqual(was);
      await expect(row(page, s2.seq)).toHaveAttribute("data-outside", String(outsideWas), { timeout: 15_000 });
      await expect(recalc(s2.seq)).toHaveAttribute("data-armed", "false");
      await recalc(s2.seq).click();
      await expect(recalc(s2.seq)).toHaveAttribute("data-armed", "true");
      await page.keyboard.press("Control+y");
      await expect(row(page, s2.seq)).toHaveAttribute("data-outside", String(outsideWas + moving), { timeout: 15_000 });
      await expect(recalc(s2.seq)).toHaveAttribute("data-armed", "false");
      await recalc(s2.seq).click();
      await expect(recalc(s2.seq)).toHaveAttribute("data-armed", "true");
      const moves = ["layout.assignToSetters", "layout.assignToSetters", "layout.assignToSetters"];
      expect(sent).toEqual(moves);
      // The next click sends one refit of that map; its line and button go, and the focus is on the row's name.
      const refit = waitForTrpc(page, "layout.recalculateSheet");
      await recalc(s2.seq).click();
      await refit;
      await expect(row(page, s2.seq)).toHaveAttribute("data-outside", "0", { timeout: 15_000 });
      await expect(outside(s2.seq)).toHaveCount(0);
      await expect(recalc(s2.seq)).toHaveCount(0);
      await expect(name(s2.seq)).toBeFocused();
      expect(await outsideOf(s2.seq)).toBe(0);
      expect(sent).toEqual([...moves, "layout.recalculateSheet"]);
      // The refit is no undo entry: Ctrl+Z takes the move back (one assignToSetters), and the result line goes.
      await page.keyboard.press("Control+z");
      await expect.poll(groups, { timeout: 15_000 }).toEqual(was);
      await expect(result).toHaveCount(0);
      expect(sent).toEqual([...moves, "layout.recalculateSheet", "layout.assignToSetters"]);
      await expect(row(page, s2.seq)).toHaveAttribute("data-outside", String(await outsideOf(s2.seq)));
      // Redo shows the line again.
      await page.keyboard.press("Control+y");
      await expect(result).toHaveAttribute("data-moved", String(moving), { timeout: 15_000 });
      // With nothing picked, Escape in the middle of a lasso ends it and the same key then leaves the view (the
      // page's own Escape step after a cancelled drag). The emphasis and the result line go with the view.
      await name(s1.seq).click();
      await expect(name(s1.seq)).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
      await expect(selected(page)).not.toHaveAttribute("data-kind", "controls");
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
      expect(await lassoRound(page, v.round(A.id), v.avoid, "escape")).toBe(true);
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
      await expect(page.getByTestId("editor-layout-setter-ring")).toHaveCount(0);
      await expect(result).toHaveCount(0);
      await toggle(page).click();
      await expect.poll(async () => (await rings(page)).length, { timeout: 30_000 }).toBe(placed);
      await expect(name(s1.seq)).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator('[data-testid="editor-layout-setter-ring"][data-emphasis]')).toHaveCount(0);
      await expect(result).toHaveCount(0);
      await page.keyboard.press("Control+z");
      await expect.poll(groups, { timeout: 15_000 }).toEqual(was);
    } finally {
      await f.drop();
    }
  });
});

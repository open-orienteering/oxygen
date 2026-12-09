// Shared page objects in Layout mode (slice K row K6a; docs/course-layout.md §3 "In Layout mode"): a map draws
// the shared objects in its scope and on its paper, lists them, and edits each as a row of its own.
// It runs under the `chromium` project (desktop) only.
//
// Hygiene (AGENTS §12): `reseed()` once in `beforeAll`; the sheets, templates and page objects a test creates are
// deleted in `finally` (`cleanup`).

import { expect, test, type Page } from "@playwright/test";
import { reseed } from "./helpers/reseed";
import { canvasColourAt, cleanup, clickMap, drag, editorReady, nameIdOf, openEditor, pageToPaperOf, toPage, trpcCall, viewSettled, type Frame } from "./helpers/editor";
import { trpcProcedures, waitForTrpc } from "./helpers/trpc";
import { type Pt, desktopOnly, entryOfSheet, listRows, rootCourses } from "./helpers/course-editor-spec";

test.beforeAll(async () => {
  await reseed();
});

test.setTimeout(120_000);

type Rect = { id: string; anchor: "page"; kind: "rectangle"; x: number; y: number; width: number; height: number; fillMode: string; fill?: string };
type Shared = { id: number; object: Rect; scope: { courses: "all" | number[]; allControls?: boolean; setter?: boolean }; paper: string; z: number; version: string };
type Job = { sheets: { objects: { id: string; x?: number }[] }[] };

const frame: Frame = { x: 10, y: 40, width: 190, height: 247 };
/** A green box in the page's head, above the frame: nothing of the map or the course is drawn there. */
const stamp: Rect = { id: "k6-stamp", anchor: "page", kind: "rectangle", x: 30, y: 12, width: 40, height: 16, fillMode: "solid", fill: "#00a000" };
const GREEN = [0, 160, 0];

const sharedList = () => trpcCall<Shared[]>("pageObject.list", undefined, false);
const ownObjects = async (seq: number) => (await trpcCall<{ objects: Rect[] }>("courseMap.get", { seq }, false)).objects;
const rows = (page: Page) => page.getByTestId("editor-layout-object-row");
const sharedRow = (page: Page, id: number) => page.locator(`[data-testid="editor-layout-object-row"][data-shared="${id}"]`);
const selected = (page: Page) => page.getByTestId("editor-layout-selected");
const shownSheet = (page: Page, seq: number) => expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(seq), { timeout: 15_000 });
const bodyOf = async (page: Page, id: number) => JSON.parse((await sharedRow(page, id).getAttribute("data-geometry"))!) as Rect;
const near = (rgb: [number, number, number] | null, want: number[]) => !!rgb && rgb.every((v, i) => Math.abs(v - want[i]) <= 40);

/** The mutations the page sends from now on, by procedure name. */
function mutations(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST") seen.push(...trpcProcedures(r.url())); });
  return seen;
}

/** Three courses: A and B with a map on one A4 template, C with a map on A3. */
async function fixture() {
  const courses = await rootCourses();
  expect(courses.length, "three courses in the fixture event").toBeGreaterThanOrEqual(3);
  const [a, b, c] = courses;
  const stampName = `K6a ${Date.now() % 100000}`;
  const a4 = await trpcCall<{ seq: number }>("mapTemplate.create", {
    name: `${stampName} A4`, paper: "A4", orientation: "portrait", printScale: 10000, objects: [],
    settings: { printMarginMm: 5, mapFrame: frame, description: { visible: false, x: 150, y: 12, cellSizeMm: 6 }, appearance: { purple: "#a626ff", circleRadiusMm: 2.5, lineWidthMm: 0.35, numberHeightMm: 4 } },
  });
  const a3 = await trpcCall<{ seq: number }>("mapTemplate.create", {
    name: `${stampName} A3`, paper: "A3", orientation: "portrait", printScale: 10000, objects: [],
    settings: { printMarginMm: 5, mapFrame: { x: 10, y: 40, width: 277, height: 370 }, description: { visible: false, x: 150, y: 12, cellSizeMm: 6 }, appearance: { purple: "#a626ff", circleRadiusMm: 2.5, lineWidthMm: 0.35, numberHeightMm: 4 } },
  });
  const map = async (courseId: number, templateId: number, name: string) =>
    (await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId, templateId, name, overrides: {}, objects: [] })).seq;
  const sheet = { a: await map(a.id, a4.seq, `${stampName} A`), b: await map(b.id, a4.seq, `${stampName} B`), c: await map(c.id, a3.seq, `${stampName} C`) };
  const scope = { courses: [a.id, b.id, c.id] };
  return {
    a, b, c, sheet, scope, names: { c: `${stampName} C` },
    drop: async () => {
      for (const o of await sharedList().catch(() => [])) await cleanup("pageObject.remove", { id: o.id });
      for (const seq of Object.values(sheet)) await cleanup("courseMap.delete", { id: seq });
      await cleanup("mapTemplate.delete", { id: a4.seq });
      await cleanup("mapTemplate.delete", { id: a3.seq });
    },
  };
}

async function openMap(page: Page, courseId: number, seq: number) {
  await page.goto(`/${nameIdOf(page)}/course-editor?course=${courseId}&mode=layout&sheet=${seq}`);
  await editorReady(page);
  await shownSheet(page, seq);
  await viewSettled(page);
}

/** A page point (page mm on the A4 template's frame) on the screen. */
async function onScreen(page: Page, p: Pt): Promise<Pt> {
  const toPaperMm = await pageToPaperOf(page, frame);
  return toPage(page, toPaperMm(p));
}

test.describe("K6a: shared page objects on the page", () => {
  desktopOnly();

  test("drawn and listed on every map in scope on the same paper, not on another paper; the line names the skipped map; off the page is an issue", async ({ page }) => {
    await openEditor(page);
    const f = await fixture();
    try {
      const made = await trpcCall<Shared>("pageObject.create", { map: f.sheet.a, object: stamp, scope: f.scope });
      await openMap(page, f.a.id, f.sheet.a);

      // Listed as shared, after the map's own objects (none here), and drawn on the canvas.
      await expect(rows(page)).toHaveCount(1);
      await expect(sharedRow(page, made.id)).toHaveAttribute("data-object-id", stamp.id);
      await expect(sharedRow(page, made.id)).toContainText(/shared/);
      const centre = { x: stamp.x + stamp.width / 2, y: stamp.y + stamp.height / 2 };
      const toPaperMm = await pageToPaperOf(page, frame);
      await expect.poll(async () => near(await canvasColourAt(page, toPaperMm(centre)), GREEN), { timeout: 15_000 }).toBe(true);
      // Never part of the map's own objects.
      expect(await ownObjects(f.sheet.a)).toEqual([]);

      // Selected from the list: the Selection section says where it is drawn, and which map the paper rule skips.
      await sharedRow(page, made.id).click();
      await expect(selected(page)).toHaveAttribute("data-kind", "shared");
      await expect(selected(page)).toHaveAttribute("data-shared", String(made.id));
      const inScope = (await listRows()).filter((r) => r.kind === "course" && r.class === null && [f.a.id, f.b.id, f.c.id].includes(r.courseId!));
      const onPaper = inScope.filter((r) => r.resolved?.document.paper === "A4" && r.resolved.document.orientation === "portrait");
      expect(onPaper.length).toBeGreaterThanOrEqual(2);
      expect(inScope.length).toBeGreaterThan(onPaper.length);
      const line = page.getByTestId("editor-layout-drawn-on");
      await expect(line).toHaveAttribute("data-drawn", String(onPaper.length));
      await expect(line).toHaveAttribute("data-total", String(inScope.length));
      await expect(line).toContainText(`Drawn on ${onPaper.length} of ${inScope.length} maps`);
      await expect(page.getByTestId("editor-layout-drawn-on-skipped")).toContainText(`${f.names.c} (A3 · Portrait)`);
      await expect(page.getByTestId("editor-layout-delete")).toHaveText("Delete on all maps");
      // Tab steps through the page's objects, the shared one among them.
      await page.keyboard.press("Escape");
      await expect(selected(page)).toHaveAttribute("data-kind", "");
      await page.keyboard.press("Tab");
      await expect(selected(page)).toHaveAttribute("data-shared", String(made.id));

      // B draws it too; C, on A3, does not.
      await entryOfSheet(page, f.sheet.b).click();
      await shownSheet(page, f.sheet.b);
      await expect(sharedRow(page, made.id)).toHaveCount(1);
      await entryOfSheet(page, f.sheet.c).click();
      await shownSheet(page, f.sheet.c);
      await expect(page.getByTestId("editor-layout-objects")).toBeVisible();
      await expect(rows(page)).toHaveCount(0);

      // A shared object off the page is the map's own issue in Layout mode, as in the Maps list.
      await entryOfSheet(page, f.sheet.a).click();
      await shownSheet(page, f.sheet.a);
      const issue = page.locator('[data-testid="editor-layout-issue"][data-code="object_outside_page"]');
      await expect(issue).toHaveCount(0);
      const off = await trpcCall<Shared>("pageObject.create", { map: f.sheet.a, object: { ...stamp, id: "k6-off", x: 500 }, scope: f.scope });
      await page.reload();
      await editorReady(page);
      await shownSheet(page, f.sheet.a);
      await expect(sharedRow(page, off.id)).toHaveCount(1);
      await expect(issue).toHaveCount(1);
    } finally {
      await f.drop();
    }
  });

  test("a drag on a shared object is one write of its own row, shows on the other map and in its print job, and is one undo step; a stale token is the refresh notice", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const made = await trpcCall<Shared>("pageObject.create", { map: f.sheet.a, object: stamp, scope: f.scope });
      await openMap(page, f.a.id, f.sheet.a);
      await expect(sharedRow(page, made.id)).toHaveCount(1);
      const sent = mutations(page);

      // A press on it selects it by its row; the drag moves it 20 mm right, 4 mm down.
      const from = await onScreen(page, { x: 50, y: 20 });
      const to = await onScreen(page, { x: 70, y: 24 });
      const wrote = waitForTrpc(page, "pageObject.update");
      await drag(page, from, to);
      await wrote;
      await expect(selected(page)).toHaveAttribute("data-shared", String(made.id));
      await expect.poll(async () => (await sharedList())[0].object.x).toBeGreaterThan(45);
      const moved = (await sharedList())[0];
      expect(Math.abs(moved.object.x - 50)).toBeLessThan(1);
      expect(Math.abs(moved.object.y - 16)).toBeLessThan(1);
      expect(moved.id).toBe(made.id);
      expect(moved.version).not.toBe(made.version);
      expect(sent.filter((p) => p === "pageObject.update")).toHaveLength(1);
      expect(sent).not.toContain("courseMap.saveLayout");
      expect(await ownObjects(f.sheet.a)).toEqual([]);
      // The page shows the stored body.
      await expect.poll(async () => (await bodyOf(page, made.id)).x).toBeCloseTo(moved.object.x, 3);

      // The other map in scope draws it where it is now, on screen and in its print job.
      await entryOfSheet(page, f.sheet.b).click();
      await shownSheet(page, f.sheet.b);
      await expect.poll(async () => (await bodyOf(page, made.id)).x).toBeCloseTo(moved.object.x, 3);
      const job = (await (await page.request.get(`/api/maps/${nameId}/print-job?maps=${f.sheet.b}`)).json()) as Job;
      expect(job.sheets[0].objects.find((o) => o.id === stamp.id)?.x).toBeCloseTo(moved.object.x, 3);

      // Ctrl+Z, on the other map: one write of the row back to where it was.
      const undone = waitForTrpc(page, "pageObject.update");
      await page.keyboard.press("Control+z");
      await undone;
      await expect.poll(async () => (await sharedList())[0].object.x).toBeCloseTo(stamp.x, 6);
      expect(sent.filter((p) => p === "pageObject.update")).toHaveLength(2);
      await expect.poll(async () => (await bodyOf(page, made.id)).x).toBeCloseTo(stamp.x, 3);

      // Changed elsewhere since this page read it: the drag is refused, nothing is merged, the page reloads the row.
      await viewSettled(page);
      const theirs = await trpcCall<Shared>("pageObject.update", { id: made.id, object: { ...stamp, y: 14 } });
      const refused = page.waitForResponse((r) => trpcProcedures(r.url()).includes("pageObject.update") && r.request().method() === "POST");
      await drag(page, await onScreen(page, { x: 50, y: 20 }), await onScreen(page, { x: 60, y: 20 }));
      await refused;
      await expect(page.getByTestId("editor-conflict")).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      const now = (await sharedList())[0];
      expect(now.version).toBe(theirs.version);
      expect(now.object).toMatchObject({ x: stamp.x, y: 14 });
      await expect.poll(async () => (await bodyOf(page, made.id)).y).toBe(14);
    } finally {
      await f.drop();
    }
  });

  test("copy, paste and duplicate give the map's own copy; Delete removes the object on every map, and undo makes it again", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const f = await fixture();
    try {
      const made = await trpcCall<Shared>("pageObject.create", { map: f.sheet.a, object: stamp, scope: f.scope, z: 4 });
      await openMap(page, f.a.id, f.sheet.a);
      const sent = mutations(page);

      // Ctrl+C on the shared object, Ctrl+V with the pointer lower on the page: an own object, one map write.
      await sharedRow(page, made.id).click();
      await expect(selected(page)).toHaveAttribute("data-kind", "shared");
      await page.keyboard.press("Control+c");
      const at = await onScreen(page, { x: 100, y: 150 });
      await page.mouse.move(Math.round(at.x) - 1, Math.round(at.y));
      await page.mouse.move(Math.round(at.x), Math.round(at.y));
      const pasted = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+v");
      await pasted;
      await expect.poll(async () => (await ownObjects(f.sheet.a)).length).toBe(1);
      const copy = (await ownObjects(f.sheet.a))[0];
      expect(copy.id).not.toBe(stamp.id);
      expect(copy).toMatchObject({ kind: "rectangle", width: stamp.width, height: stamp.height, fill: stamp.fill });
      await expect(selected(page)).toHaveAttribute("data-kind", "object");
      // Ctrl+D on the shared object: an own copy too, 3 mm down-right.
      await sharedRow(page, made.id).click();
      const duplicated = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+d");
      await duplicated;
      await expect.poll(async () => (await ownObjects(f.sheet.a)).length).toBe(2);
      const second = (await ownObjects(f.sheet.a)).find((o) => o.id !== copy.id)!;
      expect(second.x).toBeCloseTo(stamp.x + 3, 6);
      expect(second.y).toBeCloseTo(stamp.y + 3, 6);
      // The shared row itself is as it was.
      expect(await sharedList()).toEqual([made]);
      expect(sent.filter((p) => p.startsWith("pageObject."))).toEqual([]);

      // Delete on the shared object: one `pageObject.remove`; B no longer prints it.
      await sharedRow(page, made.id).click();
      await expect(selected(page)).toHaveAttribute("data-shared", String(made.id));
      const removed = waitForTrpc(page, "pageObject.remove");
      await page.keyboard.press("Delete");
      await removed;
      await expect.poll(async () => (await sharedList()).length).toBe(0);
      await expect(sharedRow(page, made.id)).toHaveCount(0);
      await expect(rows(page)).toHaveCount(2);
      const printsStamp = async () => ((await (await page.request.get(`/api/maps/${nameId}/print-job?maps=${f.sheet.b}`)).json()) as Job).sheets[0].objects.some((o) => o.id === stamp.id);
      expect(await printsStamp()).toBe(false);
      expect(sent.filter((p) => p === "pageObject.remove")).toHaveLength(1);
      expect((await ownObjects(f.sheet.a)).length).toBe(2);

      // Ctrl+Z: the object again, as a new row with the same body, scope and place in the order; redo and undo follow the new row.
      const remade = waitForTrpc(page, "pageObject.create");
      await page.keyboard.press("Control+z");
      await remade;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      const again = (await sharedList())[0];
      expect(again.id).not.toBe(made.id);
      expect({ object: again.object, scope: again.scope, z: again.z, paper: again.paper }).toEqual({ object: made.object, scope: made.scope, z: made.z, paper: made.paper });
      await expect(sharedRow(page, again.id)).toHaveCount(1);
      expect(await printsStamp()).toBe(true);
      const redone = waitForTrpc(page, "pageObject.remove");
      await page.keyboard.press("Control+y");
      await redone;
      await expect.poll(async () => (await sharedList()).length).toBe(0);
      const undone = waitForTrpc(page, "pageObject.create");
      await page.keyboard.press("Control+z");
      await undone;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      await expect(rows(page)).toHaveCount(3);
    } finally {
      await f.drop();
    }
  });

  test("a panel field writes the shared row; undo follows a row made again and is skipped once another setter changed it; Ctrl+X; a row deleted elsewhere leaves the page", async ({ page }) => {
    await openEditor(page);
    const f = await fixture();
    try {
      const made = await trpcCall<Shared>("pageObject.create", { map: f.sheet.a, object: stamp, scope: f.scope });
      await openMap(page, f.a.id, f.sheet.a);
      const sent = mutations(page);
      const strokeOf = async () => ((await sharedList())[0].object as Rect & { strokeWidthMm?: number }).strokeWidthMm;

      // A field of the Selection section on a shared object: one write of its row, never the map's layout.
      await sharedRow(page, made.id).click();
      await expect(selected(page)).toHaveAttribute("data-shared", String(made.id));
      const wrote = waitForTrpc(page, "pageObject.update");
      await page.getByTestId("editor-layout-stroke-width").fill("1.5");
      await page.getByTestId("editor-layout-stroke-width").press("Enter");
      await wrote;
      await expect.poll(strokeOf).toBe(1.5);
      expect(sent.filter((p) => p === "pageObject.update")).toHaveLength(1);
      expect(sent).not.toContain("courseMap.saveLayout");
      expect(await ownObjects(f.sheet.a)).toEqual([]);

      // Delete, Ctrl+Z: a new row. Ctrl+Z again: the field's edit is undone on the new row.
      await sharedRow(page, made.id).click();
      const removed = waitForTrpc(page, "pageObject.remove");
      await page.keyboard.press("Delete");
      await removed;
      const remade = waitForTrpc(page, "pageObject.create");
      await page.keyboard.press("Control+z");
      await remade;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      const again = (await sharedList())[0];
      expect(again.id).not.toBe(made.id);
      expect(await strokeOf()).toBe(1.5);
      const undone = waitForTrpc(page, "pageObject.update");
      await page.keyboard.press("Control+z");
      await undone;
      await expect.poll(strokeOf).toBeUndefined();
      expect((await sharedList())[0].id).toBe(again.id);
      const redone = waitForTrpc(page, "pageObject.update");
      await page.keyboard.press("Control+y");
      await redone;
      await expect.poll(strokeOf).toBe(1.5);

      // Another setter changes the new row: the earlier step's undo is skipped (D6), their body stays.
      await viewSettled(page);
      const theirs = await trpcCall<Shared>("pageObject.update", { id: again.id, object: { ...stamp, strokeWidthMm: 1.5, y: 14 } });
      await page.keyboard.press("Control+z");
      await expect(page.getByTestId("editor-conflict")).toHaveAttribute("data-kind", "undoSkipped", { timeout: 15_000 });
      const now = (await sharedList())[0];
      expect(now.version).toBe(theirs.version);
      expect(now.object).toMatchObject({ y: 14, strokeWidthMm: 1.5 });
      await expect.poll(async () => (await bodyOf(page, again.id)).y).toBe(14);

      // Ctrl+X on a shared object: the copy, then the delete on all maps; Ctrl+V pastes an own object.
      await sharedRow(page, again.id).click();
      await expect(selected(page)).toHaveAttribute("data-shared", String(again.id));
      const cut = waitForTrpc(page, "pageObject.remove");
      await page.keyboard.press("Control+x");
      await cut;
      await expect.poll(async () => (await sharedList()).length).toBe(0);
      await expect(rows(page)).toHaveCount(0);
      const at = await onScreen(page, { x: 100, y: 150 });
      await page.mouse.move(Math.round(at.x) - 1, Math.round(at.y));
      await page.mouse.move(Math.round(at.x), Math.round(at.y));
      const pasted = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+v");
      await pasted;
      await expect.poll(async () => (await ownObjects(f.sheet.a)).length).toBe(1);
      expect(await sharedList()).toEqual([]);

      // A row another setter deleted: the write is refused, and the page reads again and drops the row.
      const other = await trpcCall<Shared>("pageObject.create", { map: f.sheet.a, object: { ...stamp, id: "k6-other" }, scope: f.scope });
      await openMap(page, f.a.id, f.sheet.a);
      await expect(sharedRow(page, other.id)).toHaveCount(1);
      await trpcCall("pageObject.remove", { id: other.id });
      const refused = page.waitForResponse((r) => trpcProcedures(r.url()).includes("pageObject.update") && r.request().method() === "POST");
      await drag(page, await onScreen(page, { x: 50, y: 20 }), await onScreen(page, { x: 60, y: 20 }));
      expect((await refused).ok()).toBe(false);
      await expect(sharedRow(page, other.id)).toHaveCount(0, { timeout: 15_000 });
    } finally {
      await f.drop();
    }
  });
});

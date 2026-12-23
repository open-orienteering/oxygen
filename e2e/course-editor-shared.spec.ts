// Shared page objects in Layout mode (slice K row K6a; docs/course-layout.md §3 "In Layout mode"): a map draws
// the shared objects in its scope and on its paper, lists them, and edits each as a row of its own.
// It runs under the `chromium` project (desktop) only.
//
// Hygiene (AGENTS §12): `reseed()` once in `beforeAll`; the sheets, templates and page objects a test creates are
// deleted in `finally` (`cleanup`).

import { expect, test, type Page } from "@playwright/test";
import { reseed } from "./helpers/reseed";
import { canvasColourAt, cleanup, clickMap, drag, editorReady, freezeExternalPoll, nameIdOf, openEditor, pageToPaperOf, toPage, trpcCall, viewSettled, type Frame } from "./helpers/editor";
import { trpcProcedures, waitForTrpc } from "./helpers/trpc";
import { type Pt, desktopOnly, entryOfSheet, listRows, rootCourses } from "./helpers/course-editor-spec";
import { insertTemplate, insertLegacySheet, dropTemplate } from "./helpers/legacy-map";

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
/** The map's own objects: its layout's once it stores one (K7a: Layout mode's first write), the older row's own before. */
const ownObjects = async (seq: number) => {
  const row = await trpcCall<{ objects: Rect[]; layout: { objects: Rect[] } | null }>("courseMap.get", { seq }, false);
  return row.layout?.objects ?? row.objects;
};
/** What the older columns of a map hold; Layout mode never writes them (K7a). */
const frozenOf = async (seq: number) => {
  const row = await trpcCall<{ templateId: number | null; overrides: unknown; objects: unknown }>("courseMap.get", { seq }, false);
  return JSON.stringify([row.templateId, row.overrides, row.objects]);
};
const storesLayout = async (seq: number) => (await trpcCall<{ layout: unknown }>("courseMap.get", { seq }, false)).layout !== null;
/**
 * Stores the map's layout on the map, as Layout mode's first write of an older map does (K7a): what the map
 * resolves to, whole. A test that counts the writes of a share runs on such a map; on an older one a share is
 * preceded by this save ("an older map's template object…" below).
 */
async function storeLayout(seq: number) {
  const read = await trpcCall<{ document: Record<string, unknown> }>("courseMap.resolveSheet", { seq }, false);
  const { appearance: _sizes, ...layout } = read.document;
  await trpcCall("courseMap.saveLayout", { id: seq, layout, windowCenter: null });
  expect(await storesLayout(seq)).toBe(true);
}
const rows = (page: Page) => page.getByTestId("editor-layout-object-row");
const sharedRow = (page: Page, id: number) => page.locator(`[data-testid="editor-layout-object-row"][data-shared="${id}"]`);
const selected = (page: Page) => page.getByTestId("editor-layout-selected");
const shownSheet = (page: Page, seq: number) => expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(seq), { timeout: 15_000 });
const bodyOf = async (page: Page, id: number) => JSON.parse((await sharedRow(page, id).getAttribute("data-geometry"))!) as Rect;
const near = (rgb: [number, number, number] | null, want: number[]) => !!rgb && rgb.every((v, i) => Math.abs(v - want[i]) <= 40);

/**
 * A venue box without its cloud, for one procedure: the box's forwarder answers a cloud-owned write with its typed
 * refusal (venueForwarder.ts); a stand-in here, since this suite runs one server on one database. The call may
 * travel in a batch: every call of that request gets the answer. The refusal is held until `refuse()`, so a test
 * can see the box as asked before the answer puts it back (`uncheck` fails when the box is already back).
 */
async function cloudUnreachable(page: Page, procedure: string): Promise<{ pattern: RegExp; refuse: () => void }> {
  const pattern = new RegExp(`/trpc/[^?]*${procedure.replace(".", "\\.")}`);
  let refuse!: () => void;
  const seen = new Promise<void>((r) => { refuse = r; });
  await page.route(pattern, async (route) => {
    const error = {
      message: "This action requires connectivity to the cloud (cloud-owned data is not editable at an offline venue).",
      code: -32603,
      data: { code: "PRECONDITION_FAILED", httpStatus: 412, path: procedure, reason: "CLOUD_UNREACHABLE" },
    };
    const calls = trpcProcedures(route.request().url()).length;
    await seen;
    await route.fulfill({ status: 412, contentType: "application/json", body: JSON.stringify(route.request().url().includes("batch=1") ? Array.from({ length: calls }, () => ({ error })) : { error }) });
  });
  return { pattern, refuse };
}

/** The mutations the page sends from now on, by procedure name. */
function mutations(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST") seen.push(...trpcProcedures(r.url())); });
  return seen;
}

/** Three courses: A and B with a map on one A4 template, C with a map on A3. */
async function fixture(ownOnA: Rect[] = [], onA4Template: Rect[] = []) {
  const courses = await rootCourses();
  expect(courses.length, "three courses in the fixture event").toBeGreaterThanOrEqual(3);
  const [a, b, c] = courses;
  const stampName = `K6a ${Date.now() % 100000}`;
  const a4 = await insertTemplate({
    name: `${stampName} A4`, paper: "A4", orientation: "portrait", printScale: 10000, objects: onA4Template,
    settings: { printMarginMm: 5, mapFrame: frame, description: { visible: false, x: 150, y: 12, cellSizeMm: 6 }, appearance: { purple: "#a626ff", circleRadiusMm: 2.5, lineWidthMm: 0.35, numberHeightMm: 4 } },
  });
  const a3 = await insertTemplate({
    name: `${stampName} A3`, paper: "A3", orientation: "portrait", printScale: 10000, objects: [],
    settings: { printMarginMm: 5, mapFrame: { x: 10, y: 40, width: 277, height: 370 }, description: { visible: false, x: 150, y: 12, cellSizeMm: 6 }, appearance: { purple: "#a626ff", circleRadiusMm: 2.5, lineWidthMm: 0.35, numberHeightMm: 4 } },
  });
  // Older maps, read from their template (rows as they were made before K7b), written as rows: the tests that
  // need a map with its own layout store it first (`storeLayout`), as Layout mode's first write does.
  const map = async (courseId: number, templateId: number, name: string, objects: Rect[] = []) =>
    (await insertLegacySheet({ courseId, templateId, name, objects })).seq;
  const sheet = { a: await map(a.id, a4.seq, `${stampName} A`, ownOnA), b: await map(b.id, a4.seq, `${stampName} B`), c: await map(c.id, a3.seq, `${stampName} C`) };
  const scope = { courses: [a.id, b.id, c.id] };
  return {
    a, b, c, sheet, scope, names: { c: `${stampName} C` }, templates: { a4: a4.seq, a3: a3.seq },
    drop: async () => {
      for (const o of await sharedList().catch(() => [])) await cleanup("pageObject.remove", { id: o.id });
      for (const seq of Object.values(sheet)) await cleanup("courseMap.delete", { id: seq });
      await dropTemplate(a4.seq);
      await dropTemplate(a3.seq);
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
      await freezeExternalPoll(page);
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
      await freezeExternalPoll(page);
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

test.describe("K6b: Drawn with on a page object", () => {
  desktopOnly();

  /** Under the stamp in the map's own list, so the stamp is not the bottom object. */
  const other: Rect = { id: "k6-other", anchor: "page", kind: "rectangle", x: 120, y: 12, width: 30, height: 16, fillMode: "none" };
  const ownRow = (page: Page, id: string) => page.locator(`[data-testid="editor-layout-object-row"][data-object-id="${id}"]:not([data-shared])`);
  const box = (page: Page, name: string) => page.getByTestId(`editor-layout-drawn-with-${name}`);
  const printJobOf = async (page: Page, seq: number) => ((await (await page.request.get(`/api/maps/${nameIdOf(page)}/print-job?maps=${seq}`)).json()) as Job).sheets[0].objects.map((o) => o.id);
  const ids = async (seq: number) => (await ownObjects(seq)).map((o) => o.id);

  test("This map only cleared shares with every course; the boxes narrow the scope; set again, the object is the map's own; each is one undo step", async ({ page }) => {
    await openEditor(page);
    const f = await fixture([other, stamp]);
    try {
      await storeLayout(f.sheet.a);
      await openMap(page, f.a.id, f.sheet.a);
      const sent = mutations(page);
      await ownRow(page, stamp.id).click();
      await expect(selected(page)).toHaveAttribute("data-kind", "object");
      await expect(page.getByTestId("editor-layout-drawn-with")).toBeVisible();
      await expect(box(page, "this")).toBeChecked();
      await expect(box(page, "all")).toHaveCount(0);

      // Cleared: one `pageObject.share`, every course; the object leaves the map's own and stays selected, as a row.
      let wrote = waitForTrpc(page, "pageObject.share");
      await box(page, "this").uncheck();
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      const row = (await sharedList())[0];
      expect(row.scope).toEqual({ courses: "all" });
      expect(row.object).toMatchObject({ id: stamp.id, x: stamp.x });
      expect(await ids(f.sheet.a)).toEqual([other.id]);
      await expect(selected(page)).toHaveAttribute("data-shared", String(row.id));
      await expect(box(page, "this")).not.toBeChecked();
      await expect(box(page, "all")).toBeChecked();
      await expect(page.getByTestId("editor-layout-drawn-on")).toHaveAttribute("data-drawn", "2");
      expect(await printJobOf(page, f.sheet.b)).toContain(stamp.id);
      expect(sent).not.toContain("courseMap.saveLayout");

      // All courses off: the list starts from this map's course, whose box cannot be cleared while it is the only one.
      const scopeOf = async () => (await sharedList())[0]?.scope;
      wrote = waitForTrpc(page, "pageObject.update");
      await box(page, "all").uncheck();
      await wrote;
      await expect.poll(scopeOf).toEqual({ courses: [f.a.id] });
      await expect(box(page, `course-${f.a.id}`)).toBeChecked();
      await expect(box(page, `course-${f.a.id}`)).toBeDisabled();
      await expect(box(page, `course-${f.b.id}`)).not.toBeChecked();
      expect(await printJobOf(page, f.sheet.b)).not.toContain(stamp.id);
      wrote = waitForTrpc(page, "pageObject.update");
      await box(page, `course-${f.b.id}`).check();
      await wrote;
      await expect.poll(scopeOf).toEqual({ courses: [f.a.id, f.b.id] });
      await expect(box(page, `course-${f.a.id}`)).toBeEnabled();
      // All controls and Setter maps are flags of their own (Q6).
      wrote = waitForTrpc(page, "pageObject.update");
      await box(page, "all-controls").check();
      await wrote;
      await expect.poll(scopeOf).toEqual({ courses: [f.a.id, f.b.id], allControls: true });
      // Ctrl+Z: the scope as it was, one write.
      await sharedRow(page, row.id).click();
      wrote = waitForTrpc(page, "pageObject.update");
      await page.keyboard.press("Control+z");
      await wrote;
      await expect.poll(scopeOf).toEqual({ courses: [f.a.id, f.b.id] });
      await expect(box(page, "all-controls")).not.toBeChecked();

      // This map's own course cleared: the object leaves this page and stays on the other map; undo brings it back.
      wrote = waitForTrpc(page, "pageObject.update");
      await box(page, `course-${f.a.id}`).uncheck();
      await wrote;
      await expect.poll(scopeOf).toEqual({ courses: [f.b.id] });
      await expect(sharedRow(page, row.id)).toHaveCount(0);
      await expect(selected(page)).toHaveAttribute("data-object-id", "");
      expect(await printJobOf(page, f.sheet.a)).not.toContain(stamp.id);
      expect(await printJobOf(page, f.sheet.b)).toContain(stamp.id);
      await ownRow(page, other.id).click();
      wrote = waitForTrpc(page, "pageObject.update");
      await page.keyboard.press("Control+z");
      await wrote;
      await expect.poll(scopeOf).toEqual({ courses: [f.a.id, f.b.id] });
      await expect(sharedRow(page, row.id)).toHaveCount(1);

      // This map only set: one `pageObject.unshare`; the body is the first of the map's own, the other map loses it.
      await sharedRow(page, row.id).click();
      wrote = waitForTrpc(page, "pageObject.unshare");
      await box(page, "this").check();
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(0);
      expect(await ids(f.sheet.a)).toEqual([stamp.id, other.id]);
      await expect(selected(page)).toHaveAttribute("data-kind", "object");
      await expect(selected(page)).toHaveAttribute("data-object-id", stamp.id);
      await expect(box(page, "this")).toBeChecked();
      expect(await printJobOf(page, f.sheet.b)).not.toContain(stamp.id);

      // Ctrl+Z: shared again from this map, the scope and the place in the order it had, as a new row; Ctrl+Y takes it back.
      await ownRow(page, other.id).click();
      wrote = waitForTrpc(page, "pageObject.share");
      await page.keyboard.press("Control+z");
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      await expect.poll(async () => (await sharedList())[0].z).toBe(row.z);
      const again = (await sharedList())[0];
      expect(again.id).not.toBe(row.id);
      expect(again.scope).toEqual({ courses: [f.a.id, f.b.id] });
      expect(await ids(f.sheet.a)).toEqual([other.id]);
      await expect(sharedRow(page, again.id)).toHaveCount(1);
      wrote = waitForTrpc(page, "pageObject.unshare");
      await page.keyboard.press("Control+y");
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(0);
      expect(await ids(f.sheet.a)).toEqual([stamp.id, other.id]);
    } finally {
      await f.drop();
    }
  });

  test("undo of a share puts the object back where it was among the map's own; a skipped undo takes the map's older steps with it", async ({ page }) => {
    await openEditor(page);
    const f = await fixture([other, stamp]);
    try {
      await openMap(page, f.a.id, f.sheet.a);
      const sent = mutations(page);
      // An older layout step that holds the stamp as the map's own.
      await ownRow(page, stamp.id).click();
      let wrote = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-stroke-width").fill("1.5");
      await page.getByTestId("editor-layout-stroke-width").press("Enter");
      await wrote;
      await ownRow(page, stamp.id).click();
      wrote = waitForTrpc(page, "pageObject.share");
      await box(page, "this").uncheck();
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      const first = (await sharedList())[0];
      expect(await ids(f.sheet.a)).toEqual([other.id]);

      // Ctrl+Z: unshared, and the layout written as it was: the stamp second again.
      await sharedRow(page, first.id).click();
      let saved = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await saved;
      expect(await sharedList()).toEqual([]);
      expect(await ids(f.sheet.a)).toEqual([other.id, stamp.id]);
      await expect(ownRow(page, stamp.id)).toHaveCount(1);
      // Ctrl+Y: shared again, a new row.
      wrote = waitForTrpc(page, "pageObject.share");
      await page.keyboard.press("Control+y");
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      const second = (await sharedList())[0];
      expect(second.id).not.toBe(first.id);
      expect(await ids(f.sheet.a)).toEqual([other.id]);

      // Another setter moves the shared object: the share's undo is skipped, and the stroke step before it goes too.
      // Left on the stack, that step would write the stamp back as the map's own, beside the shared row.
      await viewSettled(page);
      await freezeExternalPoll(page);
      const theirs = await trpcCall<Shared>("pageObject.update", { id: second.id, object: { ...second.object, y: 14 } });
      const before = sent.filter((p) => p === "courseMap.saveLayout").length;
      await page.keyboard.press("Control+z");
      await expect(page.getByTestId("editor-conflict")).toHaveAttribute("data-kind", "undoSkipped", { timeout: 15_000 });
      await expect.poll(async () => (await bodyOf(page, second.id)).y).toBe(14);
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(1500);
      expect(sent.filter((p) => p === "courseMap.saveLayout")).toHaveLength(before);
      expect(await ids(f.sheet.a)).toEqual([other.id]);
      expect((await sharedList()).map((r) => [r.id, r.version])).toEqual([[second.id, theirs.version]]);
    } finally {
      await f.drop();
    }
  });

  test("an undo of a share or an unshare that fails takes the older steps of the map with it: nothing is written back beside the shared row, and no body is lost", async ({ page }) => {
    await openEditor(page);
    const f = await fixture([other, stamp]);
    const refuse = (proc: string) => async (route: import("@playwright/test").Route) => {
      const error = { message: "This action requires connectivity to the cloud.", code: -32603, data: { code: "PRECONDITION_FAILED", httpStatus: 412, path: proc, reason: "CLOUD_UNREACHABLE" } };
      const calls = trpcProcedures(route.request().url()).length;
      await route.fulfill({ status: 412, contentType: "application/json", body: JSON.stringify(route.request().url().includes("batch=1") ? Array.from({ length: calls }, () => ({ error })) : { error }) });
    };
    const UNSHARE = /\/trpc\/[^?]*pageObject\.unshare/, SHARE = /\/trpc\/[^?]*pageObject\.share/;
    try {
      await openMap(page, f.a.id, f.sheet.a);
      const sent = mutations(page);
      const count = (proc: string) => sent.filter((p) => p === proc).length;
      // An older layout step that holds the stamp as the map's own, then the share.
      await ownRow(page, stamp.id).click();
      let wrote = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-stroke-width").fill("1.5");
      await page.getByTestId("editor-layout-stroke-width").press("Enter");
      await wrote;
      await ownRow(page, stamp.id).click();
      wrote = waitForTrpc(page, "pageObject.share");
      await box(page, "this").uncheck();
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      const row = (await sharedList())[0];
      await expect(page.getByTestId("editor-undo")).toBeEnabled();

      // Ctrl+Z straight from the box (a tick box holds no text), refused without the cloud: the step is gone from
      // the stack, and the stroke step goes with it. Left there, the next Ctrl+Z would write the stamp back as the
      // map's own beside its shared row.
      await page.route(UNSHARE, refuse("pageObject.unshare"));
      await box(page, "all-controls").focus();
      const refused = page.waitForResponse((r) => trpcProcedures(r.url()).includes("pageObject.unshare"));
      await page.keyboard.press("Control+z");
      await refused;
      await expect(page.getByTestId("editor-error")).toBeVisible({ timeout: 15_000 });
      await page.unroute(UNSHARE);
      await expect(page.getByTestId("editor-undo")).toBeDisabled();
      const saves = count("courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await expect(page.getByTestId("editor-undo")).toBeDisabled();
      expect(count("courseMap.saveLayout")).toBe(saves);
      expect(await ids(f.sheet.a)).toEqual([other.id]);
      expect((await sharedList()).map((r) => [r.id, r.version])).toEqual([[row.id, row.version]]);

      // The other way: a step on the map's own object, the shared one taken back, and its undo refused. The older
      // step holds a layout without the stamp's body, and the row is gone: left there, it would lose the stamp.
      await viewSettled(page);
      const from = { x: other.x + 2, y: other.y + other.height / 2 };
      wrote = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, await onScreen(page, from), await onScreen(page, { x: from.x + 20, y: from.y }));
      await wrote;
      await sharedRow(page, row.id).click();
      wrote = waitForTrpc(page, "pageObject.unshare");
      await box(page, "this").check();
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(0);
      expect(await ids(f.sheet.a)).toEqual([stamp.id, other.id]);
      await page.route(SHARE, refuse("pageObject.share"));
      const again = page.waitForResponse((r) => trpcProcedures(r.url()).includes("pageObject.share"));
      await page.keyboard.press("Control+z");
      await again;
      await expect(page.getByTestId("editor-error")).toBeVisible({ timeout: 15_000 });
      await page.unroute(SHARE);
      await expect(page.getByTestId("editor-undo")).toBeDisabled();
      const after = count("courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await expect(page.getByTestId("editor-undo")).toBeDisabled();
      expect(count("courseMap.saveLayout")).toBe(after);
      expect(await ids(f.sheet.a)).toEqual([stamp.id, other.id]);
      expect(await sharedList()).toEqual([]);
    } finally {
      await f.drop();
    }
  });

  test("asked while an undo of a share is on its way, a gesture and another share are not sent; an undo of an unshare whose second write fails leaves the object shared, once", async ({ page }) => {
    await openEditor(page);
    const f = await fixture([other, stamp]);
    const UNSHARE = /\/trpc\/[^?]*pageObject\.unshare/, UPDATE = /\/trpc\/[^?]*pageObject\.update/;
    try {
      await storeLayout(f.sheet.a);
      await openMap(page, f.a.id, f.sheet.a);
      const sent = mutations(page);
      const count = (proc: string) => sent.filter((p) => p === proc).length;
      await ownRow(page, stamp.id).click();
      let wrote = waitForTrpc(page, "pageObject.share");
      await box(page, "this").uncheck();
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      const first = (await sharedList())[0];
      await viewSettled(page);

      // The undo's unshare held. A drag of the other object and a share of it, both built on the page before the undo:
      // sent after it, the drag would store a layout without the stamp, and the share's own undo would too.
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      await page.route(UNSHARE, async (route) => { await held; await route.continue(); });
      await sharedRow(page, first.id).click();
      const asked = page.waitForRequest((r) => trpcProcedures(r.url()).includes("pageObject.unshare"));
      await page.keyboard.press("Control+z");
      await asked;
      const from = { x: other.x + 2, y: other.y + other.height / 2 };
      await drag(page, await onScreen(page, from), await onScreen(page, { x: from.x + 20, y: from.y }));
      await ownRow(page, other.id).click();
      await box(page, "this").uncheck();
      // The undo ends with its own `saveLayout` (the stamp back in its place): the one write of the layout.
      const undone = waitForTrpc(page, "courseMap.saveLayout");
      release();
      await undone;
      await page.unroute(UNSHARE);
      await expect(box(page, "this")).toBeChecked({ timeout: 15_000 });
      await expect(box(page, "this")).toBeEnabled();
      expect(count("pageObject.share")).toBe(1);
      expect(count("courseMap.saveLayout")).toBe(1);
      expect(await sharedList()).toEqual([]);
      expect(await ownObjects(f.sheet.a)).toEqual([other, stamp]);
      await expect(ownRow(page, stamp.id)).toHaveCount(1);

      // Shared again (redo), and a second shared object above it, so an unshare's undo has a place to put it back to.
      wrote = waitForTrpc(page, "pageObject.share");
      await page.keyboard.press("Control+y");
      await wrote;
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      const again = (await sharedList())[0];
      const above = await trpcCall<Shared>("pageObject.create", { map: f.sheet.a, object: { ...other, id: "k6-above", x: 160 }, scope: { courses: "all" } });
      expect(above.z).toBeGreaterThan(again.z);
      // Made by another setter: this page reads it when it opens the map again.
      await openMap(page, f.a.id, f.sheet.a);
      await expect(sharedRow(page, above.id)).toHaveCount(1, { timeout: 15_000 });
      await sharedRow(page, again.id).click();
      wrote = waitForTrpc(page, "pageObject.unshare");
      await box(page, "this").check();
      await wrote;
      await expect.poll(async () => (await sharedList()).map((r) => r.id)).toEqual([above.id]);

      // Its undo: the share goes through, the write of its place is refused. The object is a shared row (on top),
      // the page shows it so at once, and the next gesture stores a layout without it.
      await page.route(UPDATE, async (route) => {
        const error = { message: "This action requires connectivity to the cloud.", code: -32603, data: { code: "PRECONDITION_FAILED", httpStatus: 412, path: "pageObject.update", reason: "CLOUD_UNREACHABLE" } };
        const calls = trpcProcedures(route.request().url()).length;
        await route.fulfill({ status: 412, contentType: "application/json", body: JSON.stringify(route.request().url().includes("batch=1") ? Array.from({ length: calls }, () => ({ error })) : { error }) });
      });
      const refused = page.waitForResponse((r) => trpcProcedures(r.url()).includes("pageObject.update"));
      await page.keyboard.press("Control+z");
      await refused;
      await expect(page.getByTestId("editor-error")).toBeVisible({ timeout: 15_000 });
      await page.unroute(UPDATE);
      await expect(page.getByTestId("editor-undo")).toBeDisabled();
      const rows = await sharedList();
      expect(rows.map((r) => r.object.id).sort()).toEqual(["k6-above", stamp.id]);
      const now = rows.find((r) => r.object.id === stamp.id)!;
      expect(now.z).toBeGreaterThan(above.z);
      await expect(sharedRow(page, now.id)).toHaveCount(1);
      await expect(ownRow(page, stamp.id)).toHaveCount(0);
      await viewSettled(page);
      const saved = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, await onScreen(page, from), await onScreen(page, { x: from.x + 20, y: from.y }));
      await saved;
      await expect(page.getByTestId("editor-conflict")).toHaveCount(0);
      expect(await ids(f.sheet.a)).toEqual([other.id]);
      expect((await sharedList()).map((r) => r.object.id).sort()).toEqual(["k6-above", stamp.id]);
    } finally {
      await f.drop();
    }
  });

  test("an older map's template object is the map's own: sharing it stores the map's layout first; a first share from All controls keeps that map; a share behind another setter's change is refused and read again", async ({ page }) => {
    await openEditor(page);
    const onTemplate: Rect = { ...other, id: "k6-template", x: 160 };
    const onAll: Rect = { ...stamp, id: "k6-all" };
    const f = await fixture([stamp], [onTemplate]);
    const all = await insertLegacySheet({ kind: "all_controls", templateId: f.templates.a4, objects: [onAll] });
    try {
      // K7a: no template view. On an older map the template's object is listed as the map's own, with the boxes.
      // Sharing it stores the map's whole layout first (the older columns are never written), then shares on
      // this page's own token; the other map on that template keeps its copy.
      await openMap(page, f.a.id, f.sheet.a);
      await expect(page.getByTestId("editor-layout-edit-template")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-own", "false");
      expect(await storesLayout(f.sheet.a)).toBe(false);
      const frozen = await frozenOf(f.sheet.a);
      await ownRow(page, onTemplate.id).click();
      await expect(selected(page)).toHaveAttribute("data-kind", "object");
      await expect(page.getByTestId("editor-layout-drawn-with")).toBeVisible();
      await expect(box(page, "this")).toBeChecked();
      await viewSettled(page);
      const sent = mutations(page);
      let first = waitForTrpc(page, "pageObject.share");
      await box(page, "this").uncheck();
      await first;
      expect(sent.filter((m) => m === "courseMap.saveLayout" || m === "pageObject.share")).toEqual(["courseMap.saveLayout", "pageObject.share"]);
      await expect(page.getByTestId("editor-conflict")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-own", "true");
      expect(await frozenOf(f.sheet.a)).toBe(frozen);
      expect(await ids(f.sheet.a)).toEqual([stamp.id]);
      await expect.poll(async () => (await sharedList()).map((r) => r.object.id)).toEqual([onTemplate.id]);
      await expect(sharedRow(page, (await sharedList())[0].id)).toHaveCount(1);
      // Its undo takes it back as the map's own (unshare), on the same chain of tokens: no refresh notice.
      first = waitForTrpc(page, "pageObject.unshare");
      await page.keyboard.press("Control+z");
      await first;
      await expect(page.getByTestId("editor-conflict")).toHaveCount(0);
      await expect.poll(async () => (await sharedList()).length).toBe(0);
      expect((await ids(f.sheet.a)).sort()).toEqual([onTemplate.id, stamp.id].sort());
      expect(await frozenOf(f.sheet.a)).toBe(frozen);
      // Map B, still on the template, draws the template's object as before.
      await openMap(page, f.b.id, f.sheet.b);
      await expect(ownRow(page, onTemplate.id)).toHaveCount(1);
      expect(await storesLayout(f.sheet.b)).toBe(false);

      // A share on an older map that is refused (§3 "Drawn with", "On an older map"). The save goes first:
      // behind another setter's change it is the save that is refused, so nothing is stored and no share is sent.
      const frozenB = await frozenOf(f.sheet.b);
      await ownRow(page, onTemplate.id).click();
      await expect(box(page, "this")).toBeChecked();
      await viewSettled(page);
      await freezeExternalPoll(page);
      await trpcCall("courseMap.update", { id: f.sheet.b, name: "B renamed elsewhere" });
      const before = sent.length;
      const stale = page.waitForResponse((r) => trpcProcedures(r.url()).includes("courseMap.saveLayout") && r.request().method() === "POST");
      await box(page, "this").uncheck();
      await stale;
      await expect(page.getByTestId("editor-conflict")).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      await expect(box(page, "this")).toBeChecked();
      expect(sent.slice(before)).not.toContain("pageObject.share");
      expect(await storesLayout(f.sheet.b)).toBe(false);
      expect(await frozenOf(f.sheet.b)).toBe(frozenB);
      expect(await sharedList()).toEqual([]);
      // The save lands and the share is refused (a box without its cloud): the map now stores its layout, which
      // draws what it drew; the object is still the map's own and nothing is shared.
      await openMap(page, f.b.id, f.sheet.b);
      const offline = await cloudUnreachable(page, "pageObject.share");
      await ownRow(page, onTemplate.id).click();
      await expect(box(page, "this")).toBeChecked();
      await viewSettled(page);
      const refusedShare = page.waitForResponse((r) => trpcProcedures(r.url()).includes("pageObject.share") && r.request().method() === "POST");
      await box(page, "this").uncheck();
      await expect(box(page, "this")).not.toBeChecked();
      offline.refuse();
      await refusedShare;
      await expect(page.getByTestId("editor-error")).toBeVisible({ timeout: 15_000 });
      await expect(box(page, "this")).toBeChecked();
      await page.unroute(offline.pattern);
      expect(await storesLayout(f.sheet.b)).toBe(true);
      expect(await frozenOf(f.sheet.b)).toBe(frozenB);
      expect(await ids(f.sheet.b)).toContain(onTemplate.id);
      expect(await sharedList()).toEqual([]);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-own", "true");

      // All controls: the first share is every course and All controls (`firstShareScope`), so this map keeps it.
      await openMap(page, f.a.id, all.seq);
      await ownRow(page, onAll.id).click();
      await expect(box(page, "this")).toBeChecked();
      let wrote = waitForTrpc(page, "pageObject.share");
      await box(page, "this").uncheck();
      await wrote;
      await expect.poll(async () => (await sharedList()).map((r) => r.scope)).toEqual([{ courses: "all", allControls: true }]);
      await expect(box(page, "all-controls")).toBeChecked();
      await expect(box(page, "setter")).not.toBeChecked();
      await expect(page.getByTestId("editor-layout-drawn-on")).toHaveAttribute("data-drawn", "3");
      wrote = waitForTrpc(page, "pageObject.update");
      await box(page, "setter").check();
      await wrote;
      await expect.poll(async () => (await sharedList())[0].scope).toEqual({ courses: "all", allControls: true, setter: true });

      // Another setter changed map A since this page read it: the share is refused, nothing moves, the page reads again.
      await openMap(page, f.a.id, f.sheet.a);
      await ownRow(page, stamp.id).click();
      await expect(box(page, "this")).toBeChecked();
      await viewSettled(page);
      const held = await ids(f.sheet.a);
      await freezeExternalPoll(page);
      await trpcCall("courseMap.update", { id: f.sheet.a, name: "Renamed elsewhere" });
      const refused = page.waitForResponse((r) => trpcProcedures(r.url()).includes("pageObject.share") && r.request().method() === "POST");
      await box(page, "this").uncheck();
      await refused;
      await expect(page.getByTestId("editor-conflict")).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      await expect(box(page, "this")).toBeChecked();
      expect(await ids(f.sheet.a)).toEqual(held);
      expect((await sharedList()).map((r) => r.object.id)).toEqual([onAll.id]);
    } finally {
      for (const o of await sharedList().catch(() => [])) await cleanup("pageObject.remove", { id: o.id });
      await cleanup("courseMap.delete", { id: all.seq });
      await f.drop();
    }
  });

  test("a venue box without the cloud: a share changes nothing; while a share is on its way the page takes no gesture, and the next one writes on its token", async ({ page }) => {
    await openEditor(page);
    const f = await fixture([other, stamp]);
    try {
      await storeLayout(f.sheet.a);
      await openMap(page, f.a.id, f.sheet.a);
      const sent = mutations(page);
      const offline = await cloudUnreachable(page, "pageObject.share");
      const SHARE = offline.pattern;
      await ownRow(page, stamp.id).click();
      await box(page, "this").uncheck();
      await expect(box(page, "this")).not.toBeChecked();
      offline.refuse();
      await expect(page.getByTestId("editor-error")).toBeVisible({ timeout: 15_000 });
      await expect(box(page, "this")).toBeChecked();
      await expect(selected(page)).toHaveAttribute("data-kind", "object");
      expect(await sharedList()).toEqual([]);
      expect(await ids(f.sheet.a)).toEqual([other.id, stamp.id]);
      await page.unroute(SHARE);

      // The share held for a second and a half: a drag on the other object meanwhile is not taken.
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      await page.route(SHARE, async (route) => { await held; await route.continue(); });
      const asked = page.waitForRequest((r) => trpcProcedures(r.url()).includes("pageObject.share"));
      await box(page, "this").uncheck();
      await asked;
      await expect(box(page, "this")).toBeDisabled();
      const from = { x: other.x + 2, y: other.y + other.height / 2 };
      await drag(page, await onScreen(page, from), await onScreen(page, { x: from.x + 20, y: from.y }));
      await page.waitForTimeout(1500);
      expect(sent).not.toContain("courseMap.saveLayout");
      const answered = waitForTrpc(page, "pageObject.share");
      release();
      await answered;
      await page.unroute(SHARE);
      await expect.poll(async () => (await sharedList()).length).toBe(1);
      expect(await ownObjects(f.sheet.a)).toEqual([other]);

      // Now the drag is one `saveLayout` on the share's token: accepted, the shared object neither back nor gone.
      await expect(box(page, "this")).toBeEnabled();
      await viewSettled(page);
      const saved = waitForTrpc(page, "courseMap.saveLayout");
      await drag(page, await onScreen(page, from), await onScreen(page, { x: from.x + 20, y: from.y }));
      await saved;
      await expect(page.getByTestId("editor-conflict")).toHaveCount(0);
      const own = await ownObjects(f.sheet.a);
      expect(own.map((o) => o.id)).toEqual([other.id]);
      expect(Math.abs(own[0].x - (other.x + 20))).toBeLessThan(1);
      expect((await sharedList()).map((r) => r.object.id)).toEqual([stamp.id]);

      // A scope change without the cloud: the box goes back, the scope is as it was.
      const row = (await sharedList())[0];
      const noUpdate = await cloudUnreachable(page, "pageObject.update");
      await sharedRow(page, row.id).click();
      await expect(box(page, "all")).toBeChecked();
      await box(page, "all").uncheck();
      await expect(box(page, "all")).not.toBeChecked();
      noUpdate.refuse();
      await expect(page.getByTestId("editor-error")).toBeVisible({ timeout: 15_000 });
      await expect(box(page, "all")).toBeChecked();
      expect((await sharedList())[0]).toMatchObject({ id: row.id, version: row.version, scope: { courses: "all" } });
    } finally {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await f.drop();
    }
  });
});

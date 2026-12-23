// Open tabs follow what others change (docs/course-layer.md §7 "Presence and live refresh"; docs/course-editor.md
// §11): another person, another tab or Claude writes, and an open editor shows it within one poll, without a
// notice and without touching what is being edited. The outside write is a plain call to the server (`trpcCall`).
// It runs under the `chromium` project (desktop) only.
//
// Hygiene (AGENTS §12): `reseed()` once in `beforeAll`; what a test creates is deleted in its `finally`.

import { expect, test, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import { reseed } from "./helpers/reseed";
import { cleanup, clickMap, clickTab, drag, dragHold, ensureCoursesAndMap, editorReady, emptyPoint, geometryOf, nameIdOf, objectRow, openEditor, pageToPaperOf, pressOnEdge, probeTemplate, selectCompetition, toPage, toPaper, trpcCall, viewSettled, type Frame } from "./helpers/editor";
import { trpcProcedures, waitForTrpc } from "./helpers/trpc";
import { type Pt, desktopOnly, dropSelection, rootCourses } from "./helpers/course-editor-spec";

test.beforeAll(async () => {
  await reseed();
});

test.setTimeout(120_000);

/** One poll (5 s) and the reads it starts, with room for a loaded machine. */
const ONE_POLL = { timeout: 15_000 };

type CourseObject = { id: number; version: string; geometry: Pt[]; props: Record<string, unknown> };
type Rect = { id: string; anchor: "page"; kind: "rectangle"; x: number; y: number; width: number; height: number; fillMode: string; fill?: string };
type Layout = { objects: Rect[]; [key: string]: unknown };

const objectOf = async (id: number) => (await trpcCall<CourseObject[]>("courseObject.list", undefined, false)).find((o) => o.id === id);
const layoutOf = async (seq: number) => (await trpcCall<{ layout: Layout }>("courseMap.get", { seq }, false)).layout;
const moved = (g: Pt[], dx: number, dy: number) => g.map((p) => ({ x: p.x + dx, y: p.y + dy }));
const near = (a: Pt[], b: Pt[]) => a.length === b.length && a.every((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y) < 0.01);
const conflict = (page: Page) => page.getByTestId("editor-conflict");

/** The mutations the page sends from now on, by procedure name (the presence heartbeat and the event's selection apart). */
function mutations(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST") seen.push(...trpcProcedures(r.url()).filter((p) => p !== "course.presence" && p !== "competition.select")); });
  return seen;
}

/** The next poll that is sent after now has been answered: the page knows what moved. */
async function polled(page: Page): Promise<void> {
  const poll = await page.waitForRequest((r) => trpcProcedures(r.url()).includes("competition.counterState"), { timeout: 15_000 });
  await poll.response();
  await page.waitForTimeout(300);
}

/** Holds the page's next answer to `procedure` back after the server has handled it; `release` lets it through. */
async function delayAnswer(page: Page, procedure: string): Promise<{ handled: Promise<void>; release: () => void }> {
  let release!: () => void, done!: () => void;
  const until = new Promise<void>((r) => { release = r; });
  const handled = new Promise<void>((r) => { done = r; });
  let first = true;
  await page.route((url) => trpcProcedures(url.href).includes(procedure), async (route) => {
    if (!first) return route.fallback();
    first = false;
    const response = await route.fetch();
    done();
    await until;
    await route.fulfill({ response });
  });
  return { handled, release };
}

/** The control descriptions cover the view's edge: hidden (view state, not saved). */
async function hideDescriptions(page: Page): Promise<void> {
  const toggle = page.getByTestId("map-toggle-descriptions");
  if (/hide/i.test((await toggle.textContent()) ?? "")) await toggle.click();
}

/** An out-of-bounds square of 70 px on a clear spot, made outside; returns it once the page has it. */
async function squareOn(page: Page, avoid: Pt[] = []): Promise<{ id: number; geometry: Pt[]; at: Pt }> {
  const at = await emptyPoint(page, 60, avoid);
  const geometry = await Promise.all([[-35, -35], [35, -35], [35, 35], [-35, 35]].map(([dx, dy]) => toPaper(page, { x: at.x + dx, y: at.y + dy })));
  const { id } = await trpcCall<{ id: number }>("courseObject.create", { kind: "oob_area", geometry, props: {}, scope: { all: true } });
  await expect(objectRow(page, id)).toBeAttached(ONE_POLL);
  return { id, geometry, at };
}

/** Selects an area by its outline (drawn first, so the hit index has it); returns the point on the outline. */
async function selectArea(page: Page, id: number): Promise<Pt> {
  await expect(async () => {
    await dropSelection(page);
    await clickMap(page, await pressOnEdge(page, await geometryOf(objectRow(page, id))));
    await expect(page.getByTestId("editor-object")).toHaveAttribute("data-object-id", String(id), { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  return pressOnEdge(page, await geometryOf(objectRow(page, id)));
}

test.describe("Course mode follows others' changes", () => {
  desktopOnly();

  test("an object made, moved and deleted outside is followed, with no notice; a reload shows an outside change", async ({ page }) => {
    await openEditor(page);
    await hideDescriptions(page);
    const sent = mutations(page);
    const { id, geometry } = await squareOn(page);
    try {
      const there = moved(geometry, 3, 2);
      await trpcCall("courseObject.update", { id, geometry: there });
      await expect.poll(async () => near(await geometryOf(objectRow(page, id)), there), ONE_POLL).toBe(true);

      // Changed, then reloaded at once: what the reload shows is the server's, not the cache's.
      const later = moved(geometry, -2, 4);
      await trpcCall("courseObject.update", { id, geometry: later });
      await page.reload();
      await editorReady(page);
      await expect.poll(async () => near(await geometryOf(objectRow(page, id)), later), { timeout: 4_000 }).toBe(true);

      await trpcCall("courseObject.delete", { id });
      await expect(objectRow(page, id)).toHaveCount(0, ONE_POLL);
      await expect(conflict(page)).toHaveCount(0);
      expect(sent).toEqual([]);
    } finally {
      await cleanup("courseObject.delete", { id });
    }
  });

  test("an outside change during a drag is applied after the release", async ({ page }) => {
    await openEditor(page);
    await hideDescriptions(page);
    const mine = await squareOn(page);
    const theirs = await squareOn(page, [mine.at]);
    try {
      const edge = await selectArea(page, mine.id);
      await dragHold(page, edge, { x: edge.x, y: edge.y + 25 });
      const there = moved(theirs.geometry, 3, 0);
      await trpcCall("courseObject.update", { id: theirs.id, geometry: there });
      await polled(page);
      await polled(page);
      expect(near(await geometryOf(objectRow(page, theirs.id)), theirs.geometry), "nothing is read in while the pointer is down").toBe(true);
      const wrote = waitForTrpc(page, "courseObject.update");
      await page.mouse.up();
      await wrote;
      await expect.poll(async () => near(await geometryOf(objectRow(page, theirs.id)), there), ONE_POLL).toBe(true);
      // The drag landed too: one write, no notice.
      expect(near((await objectOf(mine.id))!.geometry, mine.geometry)).toBe(false);
      await expect(conflict(page)).toHaveCount(0);
    } finally {
      await cleanup("courseObject.delete", { id: mine.id });
      await cleanup("courseObject.delete", { id: theirs.id });
    }
  });

  test("a drag of an object changed outside is refused with the refresh notice and theirs stays", async ({ page }) => {
    await openEditor(page);
    await hideDescriptions(page);
    const { id, geometry } = await squareOn(page);
    try {
      const edge = await selectArea(page, id);
      await dragHold(page, edge, { x: edge.x, y: edge.y + 25 });
      const there = moved(geometry, 4, 0);
      const theirs = await trpcCall<CourseObject>("courseObject.update", { id, geometry: there });
      await polled(page);
      const refused = page.waitForResponse((r) => trpcProcedures(r.url()).includes("courseObject.update") && r.request().method() === "POST");
      await page.mouse.up();
      expect((await refused).ok()).toBe(false);
      await expect(conflict(page)).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      expect((await objectOf(id))!.version).toBe(theirs.version);
      await expect.poll(async () => near(await geometryOf(objectRow(page, id)), there), ONE_POLL).toBe(true);
    } finally {
      await cleanup("courseObject.delete", { id });
    }
  });

  test("their change that reaches the list during a drag still refuses the drag", async ({ page }) => {
    // An own write's answer reads the list again whatever is held, so their row can arrive under a drag: the drag is
    // sent on the version it began on, not on the newest the page has seen.
    await openEditor(page);
    await hideDescriptions(page);
    const first = await squareOn(page);
    const second = await squareOn(page, [first.at]);
    try {
      const own = await selectArea(page, first.id);
      const { handled, release } = await delayAnswer(page, "courseObject.update");
      await drag(page, own, { x: own.x, y: own.y + 20 });
      await handled;
      const edge = await selectArea(page, second.id);
      await dragHold(page, edge, { x: edge.x, y: edge.y + 25 });
      const there = moved(second.geometry, 4, 0);
      const theirs = await trpcCall<CourseObject>("courseObject.update", { id: second.id, geometry: there });
      release();
      await expect.poll(async () => near(await geometryOf(objectRow(page, second.id)), there), ONE_POLL).toBe(true);
      const refused = page.waitForResponse((r) => trpcProcedures(r.url()).includes("courseObject.update") && r.request().method() === "POST");
      await page.mouse.up();
      expect((await refused).ok()).toBe(false);
      await expect(conflict(page)).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      expect((await objectOf(second.id))!.version).toBe(theirs.version);
    } finally {
      await cleanup("courseObject.delete", { id: first.id });
      await cleanup("courseObject.delete", { id: second.id });
    }
  });

  test("the image picker follows an image added and removed outside", async ({ page }) => {
    await openEditor(page);
    await page.getByTestId("editor-tool-I").click();
    await expect(page.getByTestId("editor-image-picker")).toBeVisible();
    const png = new PNG({ width: 4, height: 4 });
    const { id } = await trpcCall<{ id: number }>("graphics.upload", { name: `e2e-live-${Date.now()}.png`, scope: "event", fileDataBase64: PNG.sync.write(png).toString("base64") });
    try {
      const tile = page.locator(`[data-testid="editor-graphic-tile"][data-graphic-id="${id}"]`);
      await expect(tile).toHaveCount(1, ONE_POLL);
      await trpcCall("graphics.delete", { id });
      await expect(tile).toHaveCount(0, ONE_POLL);
    } finally {
      await cleanup("graphics.delete", { id });
    }
  });

  test("typed text survives an outside change of another object; a field commit on an object changed outside is the refresh notice", async ({ page }) => {
    await openEditor(page);
    await hideDescriptions(page);
    const theirs = await squareOn(page);
    let textId: number | null = null;
    try {
      // The page makes the text itself: it is selected, and its fields are in the inspector.
      await page.getByTestId("editor-tool-T").click();
      const made = waitForTrpc(page, "courseObject.create");
      await clickMap(page, await emptyPoint(page, 60, [theirs.at]));
      await made;
      const section = page.getByTestId("editor-object");
      await expect(section).toHaveAttribute("data-object-kind", "text", { timeout: 15_000 });
      textId = Number(await section.getAttribute("data-object-id"));
      const field = page.getByTestId("editor-prop-text");
      await field.click();
      await field.press("Control+a");
      await field.pressSequentially("Half a wo");
      const there = moved(theirs.geometry, 0, 3);
      await trpcCall("courseObject.update", { id: theirs.id, geometry: there });
      await polled(page);
      await polled(page);
      await expect(field).toHaveValue("Half a wo");
      await expect(field).toBeFocused();
      const wrote = waitForTrpc(page, "courseObject.update");
      await field.pressSequentially("rd");
      await field.press("Tab");
      await wrote;
      await expect.poll(async () => (await objectOf(textId!))!.props.text).toBe("Half a word");
      await expect.poll(async () => near(await geometryOf(objectRow(page, theirs.id)), there), ONE_POLL).toBe(true);
      await expect(conflict(page)).toHaveCount(0);

      // The same field, on an object somebody else writes meanwhile: refused, and theirs is shown.
      await field.click();
      await field.press("End");
      await field.pressSequentially(" of mine");
      const before = (await objectOf(textId))!;
      await trpcCall("courseObject.update", { id: textId, props: { ...before.props, text: "Theirs" } });
      await polled(page);
      await expect(field).toHaveValue("Half a word of mine");
      await field.press("Tab");
      await expect(conflict(page)).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      await expect(field).toHaveValue("Theirs", ONE_POLL);
      expect((await objectOf(textId))!.props.text).toBe("Theirs");
    } finally {
      await cleanup("courseObject.delete", { id: theirs.id });
      if (textId !== null) await cleanup("courseObject.delete", { id: textId });
    }
  });

  test("an undo of an object changed outside is skipped and sends nothing; the selected object deleted outside leaves the selection", async ({ page }) => {
    await openEditor(page);
    await hideDescriptions(page);
    const { id, geometry } = await squareOn(page);
    try {
      const edge = await selectArea(page, id);
      const wrote = waitForTrpc(page, "courseObject.update");
      await dragHold(page, edge, { x: edge.x, y: edge.y + 20 });
      await page.mouse.up();
      await wrote;
      const there = moved(geometry, 5, 0);
      await trpcCall("courseObject.update", { id, geometry: there });
      await expect.poll(async () => near(await geometryOf(objectRow(page, id)), there), ONE_POLL).toBe(true);
      await expect(page.getByTestId("editor-object")).toHaveAttribute("data-object-id", String(id));
      const sent = mutations(page);
      await page.keyboard.press("Control+z");
      await expect(conflict(page)).toHaveAttribute("data-kind", "undoSkipped", { timeout: 15_000 });
      expect(sent).toEqual([]);
      expect(near((await objectOf(id))!.geometry, there)).toBe(true);

      await trpcCall("courseObject.delete", { id });
      await expect(objectRow(page, id)).toHaveCount(0, ONE_POLL);
      await expect(page.getByTestId("editor-object")).toHaveCount(0);
    } finally {
      await cleanup("courseObject.delete", { id });
    }
  });
});

test.describe("Layout mode follows others' changes", () => {
  desktopOnly();

  const frame: Frame = { x: 10, y: 40, width: 190, height: 247 };
  const own: Rect = { id: "live-own", anchor: "page", kind: "rectangle", x: 30, y: 12, width: 40, height: 16, fillMode: "solid", fill: "#00a000" };
  const shared: Rect = { ...own, id: "live-shared", x: 110 };
  const ownRow = (page: Page, id: string) => page.locator(`[data-testid="editor-layout-object-row"][data-object-id="${id}"]:not([data-shared])`);
  const sharedRow = (page: Page, id: number) => page.locator(`[data-testid="editor-layout-object-row"][data-shared="${id}"]`);
  const bodyOf = async (row: ReturnType<typeof ownRow>) => JSON.parse((await row.getAttribute("data-geometry"))!) as Rect;
  const entry = (page: Page, seq: number) => page.locator(`[data-testid="editor-maps-entry"][data-sheet="${seq}"]`);
  const shown = (page: Page, seq: number) => expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(seq), { timeout: 30_000 });

  /** A map of the first course with `own` on it, open in Layout mode. */
  async function openMap(page: Page) {
    await openEditor(page);
    const [course] = await rootCourses();
    const template = await probeTemplate("Live", frame, 5);
    const { seq } = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: template.seq, overrides: {}, objects: [], name: "Live A" });
    const layout = { ...(await layoutOf(seq)), objects: [own] };
    await trpcCall("courseMap.saveLayout", { id: seq, layout, windowCenter: null });
    await page.goto(`/${nameIdOf(page)}/course-editor?course=${course.id}&mode=layout&sheet=${seq}`);
    await editorReady(page);
    await shown(page, seq);
    await expect(ownRow(page, own.id)).toHaveCount(1);
    await viewSettled(page);
    return { seq, course };
  }
  const put = async (seq: number, o: Rect) => trpcCall("courseMap.saveLayout", { id: seq, layout: { ...(await layoutOf(seq)), objects: [o] }, windowCenter: null });
  /** A page point (page mm) on the screen. */
  const onScreen = async (page: Page, p: Pt) => toPage(page, (await pageToPaperOf(page, frame))(p));
  const refusedOf = (page: Page, procedure: string) => page.waitForResponse((r) => trpcProcedures(r.url()).includes(procedure) && r.request().method() === "POST");

  test("the shown map, a shared object and the Maps list follow; the shown map deleted outside leaves the course without one", async ({ page }) => {
    const { seq, course } = await openMap(page);
    const made: number[] = [];
    let sharedId: number | null = null;
    try {
      await put(seq, { ...own, x: 45 });
      await expect.poll(async () => (await bodyOf(ownRow(page, own.id))).x, ONE_POLL).toBe(45);

      sharedId = (await trpcCall<{ id: number }>("pageObject.create", { map: seq, object: shared, scope: { courses: "all" } })).id;
      await expect(sharedRow(page, sharedId)).toHaveCount(1, ONE_POLL);
      await trpcCall("pageObject.update", { id: sharedId, object: { ...shared, y: 20 } });
      await expect.poll(async () => (await bodyOf(sharedRow(page, sharedId!))).y, ONE_POLL).toBe(20);

      const second = (await trpcCall<{ seq: number }>("courseMap.create", { kind: "all_controls", overrides: {}, objects: [], name: "Live all" })).seq;
      made.push(second);
      await expect(entry(page, second)).toHaveCount(1, ONE_POLL);
      await trpcCall("course.update", { id: course.id, name: "Live renamed" });
      await expect(entry(page, seq)).toContainText("Live renamed", ONE_POLL);
      await expect(conflict(page)).toHaveCount(0);

      await trpcCall("courseMap.delete", { id: seq });
      await expect(entry(page, seq)).toHaveCount(0, ONE_POLL);
      // The course's only map is gone: Layout says so and offers to make one.
      await expect(page.getByTestId("editor-layout-scope")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-no-sheet")).toBeVisible();
    } finally {
      await cleanup("course.update", { id: course.id, name: course.name });
      if (sharedId !== null) await cleanup("pageObject.remove", { id: sharedId });
      for (const id of [seq, ...made]) await cleanup("courseMap.delete", { id });
    }
  });

  test("an outside change of the shown map during a drag: the release is refused and their layout stays", async ({ page }) => {
    const { seq } = await openMap(page);
    try {
      const from = await onScreen(page, { x: 50, y: 20 });
      await dragHold(page, from, { x: from.x + 40, y: from.y + 10 });
      await put(seq, { ...own, x: 60 });
      await polled(page);
      expect((await bodyOf(ownRow(page, own.id))).x, "the page being dragged is not read again").not.toBe(60);
      const refused = refusedOf(page, "courseMap.saveLayout");
      await page.mouse.up();
      expect((await refused).ok()).toBe(false);
      await expect(conflict(page)).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      expect((await layoutOf(seq)).objects).toMatchObject([{ id: own.id, x: 60, y: own.y }]);
      await expect.poll(async () => (await bodyOf(ownRow(page, own.id))).x, ONE_POLL).toBe(60);
    } finally {
      await cleanup("courseMap.delete", { id: seq });
    }
  });

  test("their change of the map, or of a shared object, that reaches the page during a drag still refuses the drag", async ({ page }) => {
    // As in Course mode: the answer of the page's own earlier write reads the page again under the drag.
    const { seq } = await openMap(page);
    const { id } = await trpcCall<{ id: number }>("pageObject.create", { map: seq, object: shared, scope: { courses: "all" } });
    try {
      await expect(sharedRow(page, id)).toHaveCount(1, ONE_POLL);
      const reread = () => page.waitForResponse((r) => trpcProcedures(r.url()).includes("courseMap.resolveSheet"), { timeout: 15_000 });

      // A shared object: theirs moves it while it is dragged, and the map's own write answers.
      let at = await onScreen(page, { x: 50, y: 20 });
      let answer = await delayAnswer(page, "courseMap.saveLayout");
      await drag(page, at, { x: at.x, y: at.y + 8 });
      await answer.handled;
      const from = await onScreen(page, { x: 130, y: 20 });
      await dragHold(page, from, { x: from.x + 30, y: from.y });
      const theirs = await trpcCall<{ version: string }>("pageObject.update", { id, object: { ...shared, y: 14 } });
      let read = reread();
      answer.release();
      await read;
      await page.waitForTimeout(300);
      let refused = refusedOf(page, "pageObject.update");
      await page.mouse.up();
      expect((await refused).ok()).toBe(false);
      await expect(conflict(page)).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      expect((await trpcCall<{ id: number; version: string }[]>("pageObject.list", undefined, false)).find((o) => o.id === id)!.version).toBe(theirs.version);
      await expect.poll(async () => (await bodyOf(sharedRow(page, id))).y, ONE_POLL).toBe(14);
      await page.getByTestId("editor-conflict-dismiss").click();

      // The map: theirs writes it while its own object is dragged, and the shared object's write answers.
      await page.unrouteAll({ behavior: "wait" });
      answer = await delayAnswer(page, "pageObject.update");
      const again = await onScreen(page, { x: 130, y: 22 });
      await drag(page, again, { x: again.x + 12, y: again.y });
      await answer.handled;
      const now = await bodyOf(ownRow(page, own.id));
      at = await onScreen(page, { x: now.x + 20, y: now.y + 8 });
      await dragHold(page, at, { x: at.x + 30, y: at.y });
      await put(seq, { ...own, x: 60 });
      read = reread();
      answer.release();
      await read;
      await page.waitForTimeout(300);
      refused = refusedOf(page, "courseMap.saveLayout");
      await page.mouse.up();
      expect((await refused).ok()).toBe(false);
      await expect(conflict(page)).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      expect((await layoutOf(seq)).objects).toMatchObject([{ id: own.id, x: 60, y: own.y }]);
    } finally {
      await cleanup("pageObject.remove", { id });
      await cleanup("courseMap.delete", { id: seq });
    }
  });
});

test.describe("Pages outside the editor follow others' changes", () => {
  desktopOnly();

  test("the map on the Courses page reads the objects again; the Event page shows the event's overprint sizes", async ({ page }) => {
    await selectCompetition(page);
    await ensureCoursesAndMap(page);
    await clickTab(page, "Courses");
    await expect(page.getByTestId("map-vector-layer")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
    let id: number | null = null;
    try {
      const read = page.waitForRequest((r) => trpcProcedures(r.url()).includes("courseObject.list"), { timeout: 15_000 });
      id = (await trpcCall<{ id: number }>("courseObject.create", { kind: "text", geometry: [{ x: 0, y: 0 }], props: { text: "Outside", fontSizeMm: 4 }, scope: { all: true } })).id;
      await read;

      await page.goto(`/${nameIdOf(page)}/event`);
      const sizes = page.getByTestId("event-overprint-summary");
      await expect(sizes).toHaveText("IOF standard", { timeout: 15_000 });
      await trpcCall("course.setOverprint", { overprint: { circle: 1.3 } });
      await expect(sizes).toHaveText("Circle 130 %", ONE_POLL);
    } finally {
      await cleanup("course.setOverprint", { overprint: {} });
      if (id !== null) await cleanup("courseObject.delete", { id });
    }
  });
});

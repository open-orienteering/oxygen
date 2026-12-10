// Layout mode's Template section and its gallery (docs/course-layout.md §9 "In Layout mode"; slice K row K9a):
// the club's templates as cards in the panel, a picked one previewed on the page with nothing written, and
// *Use on <map>*: Add or Replace, a template of another paper, the parts of a course, undo and redo.
//
// Hygiene (AGENTS §12): `reseed()` once in `beforeAll`; the maps, the event's templates and the club's templates a
// test makes are deleted in its `finally` (the club's library is not an event's: a reseed does not clear it).

import { expect, test, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import { reseed } from "./helpers/reseed";
import { canvasColourAt, cleanup, editorReady, nameIdOf, openEditor, pageToPaperOf, probeTemplate, trpcCall, viewSettled, type Frame } from "./helpers/editor";
import { refuseAsOfflineBox, trpcProcedures, waitForTrpc } from "./helpers/trpc";
import { desktopOnly, rootCourses } from "./helpers/course-editor-spec";
import { dropTemplate, insertLegacySheet, setMapPart } from "./helpers/legacy-map";

/** The club's templates and graphics this file made and a failed run left: a reseed clears an event, not the club's library. */
async function sweepClubTemplates(): Promise<void> {
  const items = await trpcCall<{ ref: { source: string; id: string }; name: string }[]>("clubTemplate.list", undefined, false);
  for (const item of items) if (item.ref.source === "club" && /^K9[ab] /.test(item.name)) await cleanup("clubTemplate.remove", { ref: item.ref });
  const graphics = await trpcCall<{ id: number; name: string }[]>("graphics.list", undefined, false);
  for (const g of graphics) if (g.name.startsWith("e2e-k9b-")) await cleanup("graphics.delete", { id: g.id });
}

test.beforeAll(async () => {
  await reseed();
  await sweepClubTemplates();
});
test.afterAll(sweepClubTemplates);

test.setTimeout(120_000);

type Obj = { id: string; anchor: "page"; kind: string; [key: string]: unknown };
type Stored = { version: string; layout: { paper: string; orientation: string; printScale: number; mapFrame: Frame; objects: Obj[] } | null };
type Item = { ref: { source: "club"; id: string }; name: string; paper: string };

test.describe("Course editor: the template gallery (docs/course-layout.md §9)", () => {
  desktopOnly();
  const frame: Frame = { x: 10, y: 40, width: 190, height: 247 };
  /** A red box above the map frame, on the white of the page. */
  const box = (id: string, x = 20): Obj => ({ id, anchor: "page", kind: "rectangle", x, y: 10, width: 40, height: 16, fillMode: "solid", fill: "#ff0000" });
  const line = (id: string): Obj => ({ id, anchor: "page", kind: "line", x1: 10, y1: 34, x2: 200, y2: 34, stroke: "#000000", strokeWidthMm: 0.5 });
  const own = (id: string): Obj => ({ id, anchor: "page", kind: "rectangle", x: 120, y: 12, width: 30, height: 12, fillMode: "none", stroke: "#000000", strokeWidthMm: 0.4 });

  const stamp = () => `${Date.now() % 1_000_000}`;
  async function clubTemplate(name: string, template: object): Promise<Item> {
    return (await trpcCall<{ template: Item }>("clubTemplate.create", { name: `${name} ${stamp()}`, template })).template;
  }
  const refOf = (item: Item) => `club:${item.ref.id}`;
  const stored = (seq: number) => trpcCall<Stored>("courseMap.get", { seq }, false);
  const ids = async (seq: number) => (await stored(seq)).layout?.objects.map((o) => o.id) ?? null;
  const card = (page: Page, ref: string) => page.locator(`[data-testid="editor-layout-template-card"][data-ref="${ref}"]`);
  const state = (page: Page) => page.getByTestId("editor-layout-state");
  /** The panel's top-level sections, from the top. */
  const sections = (page: Page): Promise<string[]> => page.getByTestId("editor-layout-panel").getByTestId("editor-inspector")
    .evaluate((el) => [...el.querySelectorAll("section[data-testid]")].filter((s) => !s.parentElement?.closest("section")).map((s) => s.getAttribute("data-testid")!));
  async function open(page: Page, nameId: string, courseId: number, seq: number): Promise<void> {
    await page.goto(`/${nameId}/course-editor?course=${courseId}&mode=layout&sheet=${seq}`);
    await editorReady(page);
    await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(seq), { timeout: 30_000 });
    await viewSettled(page);
  }
  /** The page's writes of maps, page objects and templates (its presence and session calls are not the test's). */
  const posts = (page: Page): string[] => {
    const sent: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST") sent.push(...trpcProcedures(r.url()).filter((p) => /^(layout|courseMap|pageObject|clubTemplate|mapTemplate)\./.test(p))); });
    return sent;
  };

  test("the Template section is the panel's second; the gallery takes the panel: this paper's templates first, the built-ins under Oxygen, the other papers behind one disclosure", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course] = await rootCourses();
    const template = await probeTemplate("K9a list", frame, 5);
    const sheet = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: template.seq, overrides: {}, objects: [] });
    const here = await clubTemplate("K9a portrait", { paper: "A4", orientation: "portrait", objects: [box("t-box")] });
    const turned = await clubTemplate("K9a landscape", { paper: "A4", orientation: "landscape", objects: [box("t-box")] });
    const sent = posts(page);
    try {
      await open(page, nameId, course.id, sheet.seq);
      // Paper, Template, then the rest (K3's order with K9a's section in it).
      await expect.poll(() => sections(page)).toEqual(["editor-layout-sheet", "editor-layout-template", "editor-layout-block", "editor-layout-selection-panel", "editor-layout-objects", "editor-layout-setter"]);
      await expect(page.getByTestId("editor-layout-template-toggle")).toContainText("Template");
      await expect(page.getByTestId("editor-layout-template-info-text")).toHaveCount(0);
      await page.getByTestId("editor-layout-template-info").click();
      await expect(page.getByTestId("editor-layout-template-info-text")).toContainText("does not follow the template");

      // The list is read when the gallery opens, not before.
      const listed = waitForTrpc(page, "clubTemplate.list");
      await page.getByTestId("editor-layout-load-template").click();
      await listed;
      // The keyboard goes with it: the opener is gone from the panel, the gallery's close button has the focus.
      await expect(page.getByTestId("editor-layout-templates-close")).toBeFocused();
      // Tab is the panel's while the gallery is open (it walks the cards), not the page's objects'.
      await page.keyboard.press("Tab");
      await expect(page.getByTestId("editor-layout-templates").locator(":focus")).toHaveCount(1);
      await expect(page.getByTestId("editor-layout-templates-close")).not.toBeFocused();
      // The gallery stands in the sections' place, inside the panel: nothing floats over the page.
      await expect.poll(() => sections(page)).toEqual(["editor-layout-templates"]);
      await expect(page.getByTestId("editor-layout-panel").getByTestId("editor-layout-templates")).toBeVisible();
      await expect(page.locator("[role='dialog']")).toHaveCount(0);
      const hereList = page.getByTestId("editor-layout-templates-here");
      await expect(hereList).toHaveAttribute("data-paper", "A4-portrait");
      await expect(hereList.locator(card(page, refOf(here)))).toBeVisible();
      await expect(hereList.locator(card(page, refOf(here)))).toContainText(here.name);
      // The built-in of this paper under "Oxygen", by its translated name; a card is a drawing of the template.
      const builtin = page.getByTestId("editor-layout-templates-builtin").locator(card(page, "builtin:a4-portrait"));
      await expect(builtin).toContainText("A4 portrait");
      await expect(builtin.locator("svg [data-shape='frame']")).toHaveCount(1);
      await expect(builtin.locator("svg [data-shape='block']")).toHaveCount(1);
      await expect(builtin.locator("svg [data-shape='text']")).toHaveCount(3);
      await expect(card(page, refOf(here)).locator("svg [data-shape='rect']")).toHaveCount(1);
      // The other papers: one closed disclosure with a count; open, each card names its paper.
      const other = page.getByTestId("editor-layout-templates-other");
      await expect(other).toHaveAttribute("aria-expanded", "false");
      await expect(card(page, refOf(turned))).toHaveCount(0);
      expect(Number(await other.getAttribute("data-count"))).toBeGreaterThanOrEqual(4);
      await other.click();
      await expect(other).toHaveAttribute("aria-expanded", "true");
      await expect(card(page, refOf(turned))).toHaveAttribute("data-paper", "A4-landscape");
      await expect(card(page, refOf(turned))).toContainText("A4 · Landscape");
      await expect(card(page, "builtin:a3-landscape")).toContainText("A3 landscape");
      // Not a venue box: no line about the built-ins.
      await expect(page.getByTestId("editor-layout-templates-venue")).toHaveCount(0);

      // Closed again: the sections are back, and nothing was written.
      await page.getByTestId("editor-layout-templates-close").click();
      await expect.poll(() => sections(page)).toContain("editor-layout-template");
      await expect(page.getByTestId("editor-layout-load-template")).toBeFocused();
      expect(sent).toEqual([]);
    } finally {
      await cleanup("clubTemplate.remove", { ref: here.ref });
      await cleanup("clubTemplate.remove", { ref: turned.ref });
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });

  test("a picked card is previewed on the page: drawn as a load would leave it, nothing written, the page not edited; Escape, a second click and another map drop it", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course, otherCourse] = await rootCourses();
    const template = await probeTemplate("K9a preview", frame, 5);
    const make = (courseId: number, objects: Obj[]) => trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId, templateId: template.seq, overrides: {}, objects });
    const sheet = await make(course.id, [own("own-1")]);
    const second = await make(otherCourse.id, []);
    const item = await clubTemplate("K9a red", { paper: "A4", orientation: "portrait", objects: [box("t-box"), line("t-line")] });
    const sent = posts(page);
    try {
      await open(page, nameId, course.id, sheet.seq);
      const before = await stored(sheet.seq);
      const toPaper = await pageToPaperOf(page, frame);
      const at = toPaper({ x: 40, y: 18 });
      const white = await canvasColourAt(page, at);
      expect(white).not.toBeNull();
      expect(white![1]).toBeGreaterThan(200);
      await expect(state(page)).toHaveAttribute("data-objects", "1");

      await page.getByTestId("editor-layout-load-template").click();
      await card(page, refOf(item)).click();
      await expect(card(page, refOf(item))).toHaveAttribute("aria-pressed", "true");
      // The page is what the load would store: the template's two objects with the map's own.
      await expect(state(page)).toHaveAttribute("data-preview", refOf(item));
      await expect(state(page)).toHaveAttribute("data-objects", "3");
      await expect.poll(async () => (await canvasColourAt(page, at))?.join(","), { timeout: 15_000 }).toBe("255,0,0");
      await expect(page.getByTestId("editor-layout-template-summary")).toHaveAttribute("data-writes", String(sheet.seq));
      await expect(page.getByTestId("editor-layout-template-summary")).toHaveAttribute("data-changes-paper", "false");
      await expect(page.getByTestId("editor-layout-template-use-map")).toContainText("Use on");
      // The page is looked at, not edited: no tool, and a key that would place or delete does nothing.
      await expect(page.getByTestId("editor-layout-tool-T")).toBeDisabled();
      await page.keyboard.press("t");
      await expect(page.getByTestId("editor-layout-tool-T")).toHaveAttribute("aria-pressed", "false");
      // Nothing was written.
      expect(sent).toEqual([]);
      expect((await stored(sheet.seq)).version).toBe(before.version);

      // Escape drops the preview and keeps the gallery; the page is the stored one again.
      await page.keyboard.press("Escape");
      await expect(state(page)).toHaveAttribute("data-preview", "");
      await expect(state(page)).toHaveAttribute("data-objects", "1");
      await expect(card(page, refOf(item))).toHaveAttribute("aria-pressed", "false");
      await expect.poll(async () => (await canvasColourAt(page, at))?.[1] ?? 0, { timeout: 15_000 }).toBeGreaterThan(200);
      // A second click on the picked card lets go of it too.
      await card(page, refOf(item)).click();
      await expect(state(page)).toHaveAttribute("data-preview", refOf(item));
      await card(page, refOf(item)).click();
      await expect(state(page)).toHaveAttribute("data-preview", "");
      // Escape again closes the gallery.
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("editor-layout-templates")).toHaveCount(0);
      await expect(page.getByTestId("editor-layout-template")).toBeVisible();

      // Another map picked while a card is previewed: the gallery is that map's no more, and stays closed on the way back.
      await page.getByTestId("editor-layout-load-template").click();
      await card(page, refOf(item)).click();
      await expect(state(page)).toHaveAttribute("data-preview", refOf(item));
      await open(page, nameId, otherCourse.id, second.seq);
      await expect(page.getByTestId("editor-layout-templates")).toHaveCount(0);
      await expect(state(page)).toHaveAttribute("data-preview", "");
      await open(page, nameId, course.id, sheet.seq);
      await expect(page.getByTestId("editor-layout-templates")).toHaveCount(0);
      await expect(state(page)).toHaveAttribute("data-objects", "1");
      expect(sent).toEqual([]);
      expect((await stored(sheet.seq)).version).toBe(before.version);
    } finally {
      await cleanup("clubTemplate.remove", { ref: item.ref });
      await cleanup("courseMap.delete", { id: second.seq });
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });

  test("Use on a map: asked Add or Replace only when the map holds objects; one write; the template's objects under the map's own; the next gesture saves; Ctrl+Z and Ctrl+Y", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course] = await rootCourses();
    const template = await probeTemplate("K9a use", frame, 5);
    const sheet = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: template.seq, overrides: {}, objects: [own("own-1")] });
    const item = await clubTemplate("K9a furniture", { paper: "A4", orientation: "portrait", objects: [box("t-box"), line("t-line")] });
    const printed = async () => {
      const res = await page.request.get(`/api/maps/${nameId}/print-job?maps=${sheet.seq}`);
      expect(res.ok(), await res.text()).toBe(true);
      return ((await res.json()) as { sheets: { objects: { id: string; kind: string }[] }[] }).sheets[0].objects.map((o) => o.kind);
    };
    const sent = posts(page);
    try {
      await open(page, nameId, course.id, sheet.seq);
      const before = await stored(sheet.seq);
      expect(await ids(sheet.seq)).toEqual(["own-1"]);

      await page.getByTestId("editor-layout-load-template").click();
      await card(page, refOf(item)).click();
      const use = page.getByTestId("editor-layout-template-use-map");
      // The map holds an object of its own: the first click asks, and writes nothing.
      await use.click();
      const ask = page.getByTestId("editor-layout-template-ask");
      await expect(ask).toBeVisible();
      await expect(ask.locator("p")).toHaveText("Already there: 1 own object.");
      expect(sent).toEqual([]);
      // The page shows Add; Replace while the pointer is on that button.
      await expect(state(page)).toHaveAttribute("data-objects", "3");
      await page.getByTestId("editor-layout-template-replace").hover();
      await expect(state(page)).toHaveAttribute("data-objects", "2");
      await page.getByTestId("editor-layout-template-add").hover();
      await expect(state(page)).toHaveAttribute("data-objects", "3");

      // Add: one write, no paper change asked for.
      const loadedRequest = page.waitForRequest((r) => r.method() === "POST" && trpcProcedures(r.url()).includes("layout.loadTemplate"));
      const loaded = waitForTrpc(page, "layout.loadTemplate");
      await page.getByTestId("editor-layout-template-add").click();
      const body = JSON.stringify((await loadedRequest).postDataJSON());
      await loaded;
      expect(body).toContain('"mode":"add"');
      expect(body).toContain(`"mapBaseVersion":"${before.version}"`);
      expect(body).not.toContain("changePaper");
      // The gallery closes, the section says what happened, and the page is the stored one.
      await expect(page.getByTestId("editor-layout-templates")).toHaveCount(0);
      const result = page.getByTestId("editor-layout-template-result");
      await expect(result).toHaveAttribute("data-maps", "1");
      // The keyboard is back on the button that opened the gallery.
      await expect(page.getByTestId("editor-layout-load-template")).toBeFocused();
      await expect(result).toContainText(item.name);
      await expect(state(page)).toHaveAttribute("data-preview", "");
      await expect(state(page)).toHaveAttribute("data-objects", "3");
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-own", "true");
      const after = await stored(sheet.seq);
      // The template's objects, with ids of their own, under the map's own (which is drawn last, on top).
      expect(after.layout!.objects.map((o) => o.kind)).toEqual(["rectangle", "line", "rectangle"]);
      expect(after.layout!.objects[2].id).toBe("own-1");
      expect(after.layout!.objects.slice(0, 2).map((o) => o.id)).not.toContain("t-box");
      // The frame, the scale and the paper are the map's still (the template gives none).
      expect(after.layout!.mapFrame).toEqual(before.layout!.mapFrame);
      expect(after.layout!.printScale).toBe(before.layout!.printScale);
      expect(await printed()).toEqual(["rectangle", "line", "rectangle"]);
      expect(sent.filter((p) => p === "layout.loadTemplate")).toHaveLength(1);
      expect(sent).not.toContain("courseMap.saveLayout");
      const loadedIds = after.layout!.objects.map((o) => o.id);
      // The page lists the stored objects (the server's ids), not the preview's.
      for (const id of loadedIds) await expect(page.locator(`[data-testid="editor-layout-object-row"][data-object-id="${id}"]`)).toHaveCount(1);

      // The next gesture is one accepted save, on the load's token.
      const saved = waitForTrpc(page, "courseMap.saveLayout");
      await page.getByTestId("editor-layout-margin").fill("7");
      await page.getByTestId("editor-layout-margin").blur();
      await saved;
      await expect(page.getByTestId("editor-conflict")).toHaveCount(0);
      expect(await ids(sheet.seq)).toEqual(loadedIds);

      // Ctrl+Z: the margin; again: the load, by one whole-layout save. The map has what it had.
      const unmargin = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await unmargin;
      expect(await ids(sheet.seq)).toEqual(loadedIds);
      sent.length = 0;
      await expect(result).toHaveCount(1);
      const unloaded = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+z");
      await unloaded;
      await expect(state(page)).toHaveAttribute("data-objects", "1");
      expect(await ids(sheet.seq)).toEqual(["own-1"]);
      // The line that told of the load goes with it.
      await expect(page.getByTestId("editor-layout-template-result")).toHaveCount(0);
      expect(sent.filter((p) => p === "courseMap.saveLayout")).toHaveLength(1);
      expect(sent).not.toContain("layout.loadTemplate");
      // Ctrl+Y: the layout the load left, the same objects.
      const reloaded = waitForTrpc(page, "courseMap.saveLayout");
      await page.keyboard.press("Control+y");
      await reloaded;
      await expect(state(page)).toHaveAttribute("data-objects", "3");
      expect(await ids(sheet.seq)).toEqual(loadedIds);
      expect(sent).not.toContain("layout.loadTemplate");

      // Replace: the map's own objects go, the template's stand alone.
      await page.getByTestId("editor-layout-load-template").click();
      await expect(page.getByTestId("editor-layout-template-result")).toHaveCount(0);
      await card(page, refOf(item)).click();
      // While a card is picked the page's undo and redo are held like every other edit: nothing is sent.
      await expect(state(page)).toHaveAttribute("data-preview", refOf(item));
      await expect(page.getByTestId("editor-undo")).toBeDisabled();
      sent.length = 0;
      await page.keyboard.press("Control+z");
      await page.getByTestId("editor-layout-template-use-map").click();
      // The line counts the objects of every map to be written, whatever their number.
      await expect(page.getByTestId("editor-layout-template-ask").locator("p")).toHaveText("Already there: 3 own objects.");
      expect(sent).toEqual([]);
      expect(await ids(sheet.seq)).toEqual(loadedIds);
      await page.keyboard.press("Control+y");
      await expect(page.getByTestId("editor-layout-template-replace")).toBeVisible();
      expect(sent).toEqual([]);
      const replaced = waitForTrpc(page, "layout.loadTemplate");
      await page.getByTestId("editor-layout-template-replace").click();
      await replaced;
      await expect(page.getByTestId("editor-layout-templates")).toHaveCount(0);
      await expect(state(page)).toHaveAttribute("data-objects", "2");
      const alone = (await stored(sheet.seq)).layout!.objects;
      expect(alone.map((o) => o.kind)).toEqual(["rectangle", "line"]);
      expect(alone.map((o) => o.id).some((id) => loadedIds.includes(id))).toBe(false);
    } finally {
      await cleanup("clubTemplate.remove", { ref: item.ref });
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });

  test("a template of another paper goes on the second click and turns every written map; the same layout of another part is written too; refused on a stale token and without the cloud; an older map becomes its own", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course] = await rootCourses();
    const template = await probeTemplate("K9a paper", frame, 5);
    // An older map (read from its template until its first write) and a second map of the course, made its part 2.
    const sheet = await insertLegacySheet({ courseId: course.id, templateId: template.seq });
    const part = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: template.seq, overrides: {}, objects: [] });
    await setMapPart(part.seq, 1);
    const turned = await clubTemplate("K9a turned", { paper: "A4", orientation: "landscape", objects: [box("t-box")], printMarginMm: 8 });
    const paperOf = async (seq: number) => { const l = (await stored(seq)).layout; return l ? `${l.paper}-${l.orientation}` : null; };
    const sent = posts(page);
    try {
      await open(page, nameId, course.id, sheet.seq);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-own", "false");
      expect((await stored(sheet.seq)).layout).toBeNull();
      const partBefore = await stored(part.seq);

      await page.getByTestId("editor-layout-load-template").click();
      await page.getByTestId("editor-layout-templates-other").click();
      await card(page, refOf(turned)).click();
      // The page is turned in the preview; the summary names both maps and the paper they leave.
      await expect(state(page)).toHaveAttribute("data-paper", "A4-landscape");
      await expect(state(page)).toHaveAttribute("data-margin", "8");
      const summary = page.getByTestId("editor-layout-template-summary");
      await expect(summary).toHaveAttribute("data-writes", `${sheet.seq},${part.seq}`);
      await expect(summary).toHaveAttribute("data-changes-paper", "true");
      await expect(page.getByTestId("editor-layout-template-paper-change")).toContainText("A4 · Landscape");
      await expect(page.getByTestId("editor-layout-template-paper-change")).toContainText("A4 · Portrait");

      // The first click arms the button and writes nothing; Escape takes the confirm back.
      const use = page.getByTestId("editor-layout-template-use-map");
      await use.click();
      await expect(use).toHaveAttribute("data-armed", "true");
      await expect(use).toHaveText("Change the paper and use");
      await page.keyboard.press("Escape");
      await expect(use).toHaveAttribute("data-armed", "false");
      await expect(state(page)).toHaveAttribute("data-preview", refOf(turned));
      expect(sent).toEqual([]);
      // A double-click is not the confirm: its first click arms, its second is not the answer.
      await use.dblclick();
      await expect(use).toHaveAttribute("data-armed", "true");
      expect(sent).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(use).toHaveAttribute("data-armed", "false");

      // Without the cloud (a venue box): refused, said on the error line, nothing changed, the preview stays.
      await use.click();
      const pattern = await refuseAsOfflineBox(page, "layout.loadTemplate");
      await use.click();
      await expect(page.getByTestId("editor-error")).toContainText("connectivity to the cloud", { timeout: 15_000 });
      await page.unroute(pattern);
      await expect(state(page)).toHaveAttribute("data-preview", refOf(turned));
      await expect(use).toHaveAttribute("data-armed", "false");
      expect(await paperOf(part.seq)).toBe("A4-portrait");
      expect((await stored(sheet.seq)).layout).toBeNull();

      // Another setter wrote the map since the page read it: the load is refused with the refresh notice.
      await trpcCall("courseMap.update", { id: sheet.seq, name: `K9a renamed ${stamp()}` });
      await use.click();
      // The refusal makes the page read the map again; the next load goes on that read's token.
      const reread = waitForTrpc(page, "courseMap.resolveSheet");
      await use.click();
      await expect(page.getByTestId("editor-conflict")).toHaveAttribute("data-kind", "refresh", { timeout: 15_000 });
      expect((await stored(sheet.seq)).layout).toBeNull();
      expect(await paperOf(part.seq)).toBe("A4-portrait");
      await page.getByTestId("editor-conflict-dismiss").click();
      await reread;

      // Read again, the second click loads: one write with the paper change, both maps turned, the older map its own.
      await expect(use).toBeEnabled();
      sent.length = 0;
      await use.click();
      await expect(use).toHaveAttribute("data-armed", "true");
      const loadedRequest = page.waitForRequest((r) => r.method() === "POST" && trpcProcedures(r.url()).includes("layout.loadTemplate"));
      const loaded = waitForTrpc(page, "layout.loadTemplate");
      await use.click();
      expect(JSON.stringify((await loadedRequest).postDataJSON())).toContain('"changePaper":true');
      await loaded;
      await expect(page.getByTestId("editor-layout-template-result")).toHaveAttribute("data-maps", "2");
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-own", "true");
      await expect(state(page)).toHaveAttribute("data-paper", "A4-landscape");
      expect(await paperOf(sheet.seq)).toBe("A4-landscape");
      expect(await paperOf(part.seq)).toBe("A4-landscape");
      expect((await stored(part.seq)).layout!.objects.map((o) => o.kind)).toEqual(["rectangle"]);
      expect(sent.filter((p) => p === "layout.loadTemplate")).toHaveLength(1);

      // Ctrl+Z: each written map gets back the layout it had, by one save each. Ctrl+Y: what the load left.
      sent.length = 0;
      await page.keyboard.press("Control+z");
      await expect.poll(() => paperOf(part.seq), { timeout: 15_000 }).toBe("A4-portrait");
      await expect.poll(() => paperOf(sheet.seq), { timeout: 15_000 }).toBe("A4-portrait");
      await expect(state(page)).toHaveAttribute("data-paper", "A4-portrait");
      expect((await stored(part.seq)).layout!.objects).toEqual(partBefore.layout!.objects);
      expect(sent.filter((p) => p === "courseMap.saveLayout")).toHaveLength(2);
      await page.keyboard.press("Control+y");
      await expect.poll(() => paperOf(part.seq), { timeout: 15_000 }).toBe("A4-landscape");
      await expect.poll(() => paperOf(sheet.seq), { timeout: 15_000 }).toBe("A4-landscape");
      await expect(state(page)).toHaveAttribute("data-paper", "A4-landscape");
    } finally {
      await cleanup("clubTemplate.remove", { ref: turned.ref });
      await cleanup("courseMap.delete", { id: part.seq });
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });

  test("Save as template: a name in the section, one write, the page's furniture with the shared objects first and an event's picture copied to the club; a taken name is refused at the field; refused without the cloud", async ({ page }) => {
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course] = await rootCourses();
    const template = await probeTemplate("K9b save", frame, 5);
    // A picture of the event with bytes of its own (a club graphic with the same bytes would be reused, not copied).
    const png = new PNG({ width: 8, height: 8 });
    const tint = Date.now() % 250;
    for (let i = 0; i < 64; i++) png.data.set([tint, (tint * 7) % 250, 40, 255], i * 4);
    const graphicName = `e2e-k9b-${stamp()}.png`;
    const { id: graphicId } = await trpcCall<{ id: number }>("graphics.upload", { name: graphicName, scope: "event", fileDataBase64: PNG.sync.write(png).toString("base64") });
    const image: Obj = { id: "own-image", anchor: "page", kind: "image", graphicId, x: 150, y: 10, width: 16, height: 16 };
    const sheet = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: template.seq, overrides: {}, objects: [own("own-1"), image] });
    const shared = await trpcCall<{ id: number }>("pageObject.create", { map: sheet.seq, object: box("shared-box", 60), scope: { courses: "all" } });
    const name = `K9b saved ${stamp()}`;
    const sent = posts(page);
    type Listed = { ref: { source: string; id: string }; name: string; paper: string; template: { objects: { id: string; kind: string; graphicId?: number }[] } };
    const library = async () => (await trpcCall<Listed[]>("clubTemplate.list", undefined, false)).filter((i) => i.name.startsWith(name));
    const clubCopies = async () => (await trpcCall<{ id: number; name: string; club: boolean }[]>("graphics.list", undefined, false)).filter((g) => g.club && g.name === graphicName);
    try {
      await open(page, nameId, course.id, sheet.seq);
      const before = await stored(sheet.seq);
      // The button is in the section, under Load template; the form opens in its place, in the panel.
      const opener = page.getByTestId("editor-layout-save-template");
      await expect(page.getByTestId("editor-layout-template").getByTestId("editor-layout-save-template")).toBeVisible();
      await opener.click();
      const field = page.getByTestId("editor-layout-save-template-name");
      await expect(page.getByTestId("editor-layout-template").getByTestId("editor-layout-save-template-form")).toBeVisible();
      await expect(page.locator("[role='dialog']")).toHaveCount(0);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("");
      const save = page.getByTestId("editor-layout-save-template-save");
      await expect(save).toBeDisabled();
      // Escape in the field closes the form and nothing was sent; the keyboard is back on the opener.
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("editor-layout-save-template-form")).toHaveCount(0);
      await expect(opener).toBeFocused();
      expect(sent).toEqual([]);

      // A name, then Tab walks the form (Save, Cancel), not the page's objects.
      await opener.click();
      await field.fill(`  ${name}  `);
      await expect(save).toBeEnabled();
      await page.keyboard.press("Tab");
      await expect(save).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByTestId("editor-layout-save-template-cancel")).toBeFocused();
      await expect(page.getByTestId("editor-layout-selection-panel")).toContainText("Nothing selected");

      // Save: one write that names the map and the trimmed name, and no template to replace.
      const savedRequest = page.waitForRequest((r) => r.method() === "POST" && trpcProcedures(r.url()).includes("layout.saveAsTemplate"));
      const saved = waitForTrpc(page, "layout.saveAsTemplate");
      await save.click();
      const body = (await savedRequest).postDataJSON() as Record<string, unknown>;
      await saved;
      expect(JSON.stringify(body)).toContain(`"map":${sheet.seq}`);
      expect(JSON.stringify(body)).toContain(`"name":"${name}"`);
      expect(JSON.stringify(body)).not.toContain("replace");
      // The form closes and the section says what was stored: the name, and the picture copied to the club's graphics.
      await expect(page.getByTestId("editor-layout-save-template-form")).toHaveCount(0);
      const line = page.getByTestId("editor-layout-template-saved");
      await expect(line).toContainText(name);
      await expect(line).toHaveAttribute("data-promoted", "1");
      await expect(line).toHaveAttribute("data-skipped-images", "0");
      expect(sent.filter((p) => p === "layout.saveAsTemplate")).toHaveLength(1);
      expect(sent).not.toContain("courseMap.saveLayout");
      // The map was read, not written.
      expect((await stored(sheet.seq)).version).toBe(before.version);
      // In the library: the shared object first, then the map's own; the picture names the club's copy.
      const [made] = await library();
      expect(made.name).toBe(name);
      expect(made.paper).toBe("A4-portrait");
      expect(made.template.objects.map((o) => o.kind)).toEqual(["rectangle", "rectangle", "image"]);
      const copies = await clubCopies();
      expect(copies).toHaveLength(1);
      expect(made.template.objects[2].graphicId).toBe(copies[0].id);
      // The gallery reads the list when it opens: the new template is a card for this paper.
      await page.getByTestId("editor-layout-load-template").click();
      await expect(page.getByTestId("editor-layout-templates-here").locator(card(page, `club:${made.ref.id}`))).toContainText(name);
      await page.getByTestId("editor-layout-templates-close").click();
      await expect(page.getByTestId("editor-layout-template-saved")).toHaveCount(0);

      // The same name again: refused at the field, the form stays with the name, nothing more is stored.
      await opener.click();
      await field.fill(name);
      await field.press("Enter");
      const taken = page.getByTestId("editor-layout-save-template-taken");
      await expect(taken).toContainText(name, { timeout: 15_000 });
      await expect(field).toBeFocused();
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field).toHaveValue(name);
      await expect(page.getByTestId("editor-error")).toHaveCount(0);
      expect(await library()).toHaveLength(1);
      expect(await clubCopies()).toHaveLength(1);
      // Typing takes the refusal away; another name saves, and the picture is the club's already.
      await field.fill(`${name} two`);
      await expect(taken).toHaveCount(0);
      const again = waitForTrpc(page, "layout.saveAsTemplate");
      await field.press("Enter");
      await again;
      await expect(line).toContainText(`${name} two`);
      await expect(line).toHaveAttribute("data-promoted", "0");
      expect(await library()).toHaveLength(2);
      expect(await clubCopies()).toHaveLength(1);

      // Without the cloud (a venue box): the refusal is on the error line and the form keeps the name.
      await opener.click();
      await field.fill(`${name} three`);
      const pattern = await refuseAsOfflineBox(page, "layout.saveAsTemplate");
      await field.press("Enter");
      await expect(page.getByTestId("editor-error")).toContainText("connectivity to the cloud", { timeout: 15_000 });
      await page.unroute(pattern);
      await expect(field).toHaveValue(`${name} three`);
      await expect(taken).toHaveCount(0);
      expect(await library()).toHaveLength(2);
    } finally {
      for (const item of await library().catch(() => [])) await cleanup("clubTemplate.remove", { ref: item.ref });
      for (const g of await clubCopies().catch(() => [])) await cleanup("graphics.delete", { id: g.id });
      await cleanup("graphics.delete", { id: graphicId });
      await cleanup("pageObject.remove", { id: shared.id });
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });
});

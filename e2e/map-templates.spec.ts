// The club's Map templates page (docs/course-layout.md §9 "The club's page"; slice K row K10a): the Settings tab
// that lists the club's page templates as cards by paper, shows a picked one in a docked panel, and renames,
// duplicates and deletes there. No event is named and no map is shown.
//
// Hygiene (AGENTS §12): `reseed()` once in `beforeAll`. The club's library is not an event's, so a reseed does
// not clear it: every template and graphic here is named `K10 …` / `e2e-k10-…` and swept before and after.

import { expect, test, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import { reseed } from "./helpers/reseed";
import { cleanup, editorReady, nameIdOf, openEditor, probeTemplate, trpcCall, viewSettled } from "./helpers/editor";
import { refuseAsOfflineBox, trpcProcedures, waitForTrpc } from "./helpers/trpc";
import { rootCourses } from "./helpers/course-editor-spec";
import { dropOldClubTemplates, dropTemplate, insertOldClubTemplate } from "./helpers/legacy-map";

type Ref = { source: "club" | "legacy" | "builtin"; id: string };
type Obj = { id: string; anchor: "page"; kind: string; [key: string]: unknown };
type Item = { ref: Ref; name: string; paper: string; template: { objects: Obj[] } };

const library = () => trpcCall<Item[]>("clubTemplate.list", undefined, false);

/** The club's templates and graphics this file made and a failed run left. */
async function sweep(): Promise<void> {
  for (const item of await library()) if (item.ref.source === "club" && item.name.startsWith("K10 ")) await cleanup("clubTemplate.remove", { ref: item.ref });
  await dropOldClubTemplates("K10 ");
  const graphics = await trpcCall<{ id: number; name: string }[]>("graphics.list", undefined, false);
  for (const g of graphics) if (g.name.startsWith("e2e-k10-")) await cleanup("graphics.delete", { id: g.id });
}

test.beforeAll(async () => {
  await reseed();
  await sweep();
});
test.afterAll(sweep);

test.setTimeout(120_000);

test.describe("Settings: the club's Map templates (docs/course-layout.md §9)", () => {
  const stamp = () => `${Date.now() % 1_000_000}`;
  const box = (id: string): Obj => ({ id, anchor: "page", kind: "rectangle", x: 20, y: 10, width: 40, height: 16, fillMode: "solid", fill: "#ff0000" });
  const image = (id: string, graphicId: number, y = 40): Obj => ({ id, anchor: "page", kind: "image", graphicId, x: 20, y, width: 40, height: 20 });
  const portrait = (objects: Obj[]) => ({ paper: "A4", orientation: "portrait", objects });
  /** An old club template's payload, as `mapTemplate.saveToClub` wrote it. */
  const oldPayload = {
    paper: "A4", paperWidthMm: null, paperHeightMm: null, orientation: "landscape", printScale: 7500,
    settings: {
      printMarginMm: 4, mapFrame: { x: 4, y: 4, width: 289, height: 202 },
      description: { visible: false, x: 200, y: 10, cellSizeMm: 7 },
      appearance: { purple: "#a626ff", circleRadiusMm: 3, lineWidthMm: 0.35, numberHeightMm: 4 },
    },
    objects: [box("old-box")],
  };

  async function clubTemplate(name: string, template: object): Promise<Item> {
    return (await trpcCall<{ template: Item }>("clubTemplate.create", { name: `K10 ${name} ${stamp()}`, template })).template;
  }
  /** A club graphic with bytes of its own. */
  async function clubGraphic(shade: number): Promise<number> {
    const png = new PNG({ width: 8, height: 8 });
    for (let i = 0; i < png.data.length; i += 4) png.data.set([shade, Date.now() % 256, 40, 255], i);
    return (await trpcCall<{ id: number }>("graphics.upload", { name: `e2e-k10-${stamp()}-${shade}.png`, scope: "club", fileDataBase64: PNG.sync.write(png).toString("base64") })).id;
  }
  const key = (ref: Ref) => `${ref.source}:${ref.id}`;
  const tab = (page: Page) => page.getByTestId("library-templates-tab");
  const card = (page: Page, ref: string) => page.locator(`[data-testid="library-template-card"][data-ref="${ref}"]`);
  const group = (page: Page, paper: string) => page.locator(`[data-testid="library-templates-group"][data-paper="${paper}"]`);
  const panel = (page: Page) => page.getByTestId("library-template-panel");
  async function open(page: Page): Promise<void> {
    await page.goto("/settings?tab=templates");
    await expect(tab(page)).toHaveAttribute("data-reading", "false", { timeout: 30_000 });
    await expect(tab(page)).not.toHaveAttribute("data-count", "");
  }
  /** The page's writes of the library, with what each sent. */
  const posts = (page: Page): { procedure: string; body: unknown }[] => {
    const sent: { procedure: string; body: unknown }[] = [];
    page.on("request", (r) => {
      if (r.method() !== "POST") return;
      // A call may travel in a batch: its input is then under its position in the request.
      const batched = r.url().includes("batch=1");
      trpcProcedures(r.url()).forEach((procedure, at) => {
        if (procedure.startsWith("clubTemplate.")) sent.push({ procedure, body: batched ? (r.postDataJSON() as Record<string, unknown>)[String(at)] : (r.postDataJSON() as unknown) });
      });
    });
    return sent;
  };
  const named = (sent: { procedure: string }[], procedure: string) => sent.filter((s) => s.procedure === procedure);
  /** The page's reads of the list held until `release()`: what the page allows between a write's reply and the read after it. */
  async function holdList(page: Page): Promise<{ release: () => Promise<void> }> {
    const pattern = /\/trpc\/[^?]*clubTemplate\.list/;
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const held: Promise<void>[] = [];
    await page.route(pattern, (route) => {
      const sent = gate.then(() => route.continue());
      held.push(sent);
      return sent;
    });
    return { release: async () => { open(); await Promise.all(held); await page.unroute(pattern); } };
  }
  /** The window gets the focus again (react-query listens to the page becoming visible). */
  const refocus = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event("visibilitychange")); document.dispatchEvent(new Event("visibilitychange")); });

  test("the tab lists the templates as cards by paper, the built-ins under Oxygen and an old one tagged; a picked card is shown in the docked panel with what it holds; nothing floats and nothing is written", async ({ page }) => {
    const kept = await clubGraphic(10);
    const gone = await clubGraphic(20);
    const tall = await clubTemplate("portrait", portrait([box("a"), image("b", kept), image("c", gone, 70)]));
    const wide = await clubTemplate("wide", { paper: "A3", orientation: "landscape", objects: [box("a")] });
    const oldName = `K10 old ${stamp()}`;
    const old = await insertOldClubTemplate(oldName, oldPayload);
    // A club graphic a template uses can be deleted: the template keeps naming it.
    await trpcCall("graphics.delete", { id: gone });
    const sent = posts(page);

    await page.goto("/settings");
    await page.getByTestId("library-tab-templates").click();
    await expect(page).toHaveURL(/\/settings\?tab=templates$/);
    await expect(page.getByTestId("library-tab-templates")).toHaveText("Map templates");
    await expect(tab(page)).toHaveAttribute("data-reading", "false", { timeout: 30_000 });

    // One group per paper, A4 before A3, portrait before landscape.
    const papers = await page.getByTestId("library-templates-group").evaluateAll((els) => els.map((el) => el.getAttribute("data-paper")!));
    expect(papers.filter((p) => ["A4-portrait", "A4-landscape", "A3-portrait", "A3-landscape"].includes(p))).toEqual(["A4-portrait", "A4-landscape", "A3-portrait", "A3-landscape"]);
    await expect(group(page, "A4-portrait").locator("h2")).toHaveText("A4 · Portrait");
    // The club's rows, then the built-ins under "Oxygen" by their translated names; a card is a drawing.
    await expect(group(page, "A4-portrait").getByTestId("library-templates-club").locator(card(page, key(tall.ref)))).toContainText(tall.name);
    const builtin = group(page, "A4-portrait").getByTestId("library-templates-builtin").locator(card(page, "builtin:a4-portrait"));
    await expect(builtin).toContainText("A4 portrait");
    await expect(builtin.locator("svg [data-shape='frame']")).toHaveCount(1);
    await expect(builtin.locator("svg [data-shape='block']")).toHaveCount(1);
    await expect(builtin.locator("svg [data-shape='text']")).toHaveCount(3);
    await expect(group(page, "A3-landscape").locator(card(page, key(wide.ref)))).toBeVisible();
    // An old club template is in its paper's group, tagged.
    const oldCard = group(page, "A4-landscape").locator(card(page, `legacy:${old.id}`));
    await expect(oldCard).toContainText(oldName);
    await expect(oldCard.getByTestId("library-template-old")).toHaveText("old");
    await expect(card(page, key(tall.ref)).getByTestId("library-template-old")).toHaveCount(0);

    // A picture is the club graphic's thumbnail, asked without an event; a graphic that is gone is a crossed box.
    const pictures = card(page, key(tall.ref)).locator("svg [data-shape='image']");
    await expect(pictures).toHaveCount(2);
    const href = await card(page, key(tall.ref)).locator("svg image[data-shape='image']").getAttribute("href");
    expect(href).toMatch(new RegExp(`^/api/club/graphics/${kept}/thumb\\.png\\?v=`));
    const thumb = await page.request.get(href!);
    expect(thumb.status()).toBe(200);
    expect(thumb.headers()["content-type"]).toBe("image/png");
    await expect(card(page, key(tall.ref)).locator("svg g[data-shape='image']")).toHaveCount(1);

    // Nothing is picked: the panel says so. It is part of the page, not over it.
    await expect(page.getByTestId("library-template-panel-empty")).toBeVisible();
    await expect(page.locator("[role='dialog']")).toHaveCount(0);

    // A picked card: larger in the panel, with its name, paper and what it holds; the missing picture is counted.
    await card(page, key(tall.ref)).click();
    await expect(card(page, key(tall.ref))).toHaveAttribute("aria-pressed", "true");
    await expect(panel(page)).toHaveAttribute("data-ref", key(tall.ref));
    await expect(page.getByTestId("library-template-panel-name")).toHaveText(tall.name);
    await expect(page.getByTestId("library-template-panel-paper")).toHaveText("A4 · Portrait");
    await expect(page.getByTestId("library-template-panel-objects")).toHaveText("3");
    await expect(page.getByTestId("library-template-panel-pictures")).toHaveText("2");
    await expect(page.getByTestId("library-template-panel-places")).toHaveText("objects only");
    await expect(panel(page)).toHaveAttribute("data-missing", "1");
    await expect(page.getByTestId("library-template-panel-missing")).toContainText("1 picture is missing");
    await expect(panel(page).locator("svg [data-shape='rect']")).toHaveCount(1);
    await expect(panel(page).getByTestId("library-template-rename")).toBeVisible();
    await expect(panel(page).getByTestId("library-template-duplicate")).toBeVisible();
    await expect(panel(page).getByTestId("library-template-delete")).toBeVisible();
    await expect(page.locator("[role='dialog']")).toHaveCount(0);

    // A built-in: duplicated only. An old template: duplicated or deleted, not renamed.
    await card(page, "builtin:a4-portrait").click();
    await expect(card(page, key(tall.ref))).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("library-template-panel-name")).toHaveText("A4 portrait");
    await expect(page.getByTestId("library-template-panel-changed")).toHaveText("Comes with Oxygen");
    await expect(page.getByTestId("library-template-panel-places")).toHaveText("control description, map frame, margin 5 mm");
    await expect(panel(page)).toHaveAttribute("data-missing", "0");
    await expect(panel(page).getByTestId("library-template-duplicate")).toBeVisible();
    await expect(panel(page).getByTestId("library-template-rename")).toHaveCount(0);
    await expect(panel(page).getByTestId("library-template-delete")).toHaveCount(0);
    await oldCard.click();
    await expect(panel(page)).toHaveAttribute("data-ref", `legacy:${old.id}`);
    await expect(panel(page).getByTestId("library-template-rename")).toHaveCount(0);
    await expect(panel(page).getByTestId("library-template-duplicate")).toBeVisible();
    await expect(panel(page).getByTestId("library-template-delete")).toBeVisible();
    // A second click on the picked card drops it.
    await oldCard.click();
    await expect(page.getByTestId("library-template-panel-empty")).toBeVisible();

    // The explanations are behind the info button.
    await expect(page.getByTestId("library-templates-info-text")).toHaveCount(0);
    await page.getByTestId("library-templates-info").click();
    await expect(page.getByTestId("library-templates-info-text")).toContainText("does not follow the template");

    // The list is read again when the window gets the focus: a template made elsewhere is there.
    const later = await clubTemplate("later", portrait([box("a")]));
    const read = waitForTrpc(page, "clubTemplate.list");
    await refocus(page);
    await read;
    await expect(card(page, key(later.ref))).toBeVisible();
    expect(sent).toEqual([]);
  });

  test("Rename sends the name only and says a taken name at the field; Duplicate copies any card under a new name and picks the copy; a refused write and a row that is gone are said on the page", async ({ page, isMobile }) => {
    test.skip(!!isMobile, "a desktop flow: the same panel and writes on a phone");
    const gone = await clubGraphic(30);
    const first = await clubTemplate("first", portrait([box("a"), image("b", gone)]));
    const taken = await clubTemplate("taken", portrait([box("a")]));
    await trpcCall("graphics.delete", { id: gone });
    const sent = posts(page);
    await open(page);

    // Rename: the name becomes a field in the panel, with the keyboard in it.
    await card(page, key(first.ref)).click();
    await page.getByTestId("library-template-rename").click();
    const field = page.getByTestId("library-template-form-name");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(first.name);
    await expect(page.getByTestId("library-template-form")).toHaveAttribute("data-kind", "rename");
    await expect(page.locator("[role='dialog']")).toHaveCount(0);
    // A taken name is said at the field; the form stays with the name and the keyboard.
    await field.fill(taken.name);
    await page.getByTestId("library-template-form-submit").click();
    await expect(page.getByTestId("library-template-form-taken")).toContainText(taken.name);
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAttribute("aria-describedby", "library-template-form-taken");
    await expect(page.getByTestId("library-template-form-taken")).toHaveAttribute("role", "alert");
    await expect(field).toBeFocused();
    await expect(page.getByTestId("library-templates-error")).toHaveCount(0);
    expect(named(sent, "clubTemplate.update")).toHaveLength(1);
    // Typing takes the line away; Enter sends.
    const renamed = `K10 renamed ${stamp()}`;
    await field.fill(renamed);
    await expect(page.getByTestId("library-template-form-taken")).toHaveCount(0);
    // From the send until the list has been read again the page is held: the cards and the form's buttons are
    // off and the field is read-only, so a second Enter or Escape does nothing and no other card can be picked.
    const reads = await holdList(page);
    const updated = waitForTrpc(page, "clubTemplate.update");
    await field.press("Enter");
    await updated;
    await expect(card(page, key(taken.ref))).toBeDisabled();
    await expect(field).toHaveAttribute("readonly", "");
    await expect(page.getByTestId("library-template-form-submit")).toBeDisabled();
    await field.press("Enter");
    await field.press("Escape");
    await expect(page.getByTestId("library-template-form")).toBeVisible();
    await reads.release();
    await expect(page.getByTestId("library-template-panel-name")).toHaveText(renamed);
    await expect(card(page, key(first.ref))).toContainText(renamed);
    await expect(page.getByTestId("library-template-rename")).toBeFocused();
    // The name only, never the template: a rename cannot store over the template.
    const updates = named(sent, "clubTemplate.update");
    expect(updates).toHaveLength(2);
    expect(updates[1].body).toEqual({ id: first.ref.id, name: renamed });
    const stored = (await library()).find((i) => key(i.ref) === key(first.ref))!;
    expect(stored.name).toBe(renamed);
    expect(stored.template.objects.map((o) => o.id)).toEqual(["a", "b"]);
    // The same name again sends nothing; Escape leaves the form.
    await page.getByTestId("library-template-rename").click();
    await field.press("Enter");
    await expect(page.getByTestId("library-template-panel-name")).toHaveText(renamed);
    await page.getByTestId("library-template-rename").click();
    await field.fill("K10 never");
    await field.press("Escape");
    await expect(page.getByTestId("library-template-panel-name")).toHaveText(renamed);
    expect(named(sent, "clubTemplate.update")).toHaveLength(2);
    // Spaces around a name are not part of it: the same name with them sends nothing.
    const rename = page.getByTestId("library-template-rename");
    await rename.click();
    await field.fill(`  ${renamed}  `);
    await field.press("Enter");
    await expect(page.getByTestId("library-template-panel-name")).toHaveText(renamed);
    expect(named(sent, "clubTemplate.update")).toHaveLength(2);
    // A held Enter is one press: it opens the form, and its repeats in the field send nothing. Escape puts the
    // keyboard back on the button.
    await rename.focus();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(field).toBeFocused();
    await field.press("Escape");
    await expect(rename).toBeFocused();
    expect(named(sent, "clubTemplate.update")).toHaveLength(2);
    // The same on Duplicate, whose field starts with a name: held, it makes no copy.
    const dup = page.getByTestId("library-template-duplicate");
    await dup.focus();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(`${renamed} copy`);
    await field.press("Escape");
    await expect(dup).toBeFocused();
    expect(named(sent, "clubTemplate.duplicate")).toEqual([]);
    expect((await library()).some((i) => i.name === `${renamed} copy`)).toBe(false);

    // Duplicate: a name is asked, starting as the name with "copy"; the copy is the picked card after. A
    // picture whose club graphic is gone is left out of the copy, and said.
    await page.getByTestId("library-template-duplicate").click();
    await expect(page.getByTestId("library-template-form")).toHaveAttribute("data-kind", "duplicate");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(`${renamed} copy`);
    const copied = waitForTrpc(page, "clubTemplate.duplicate");
    await page.getByTestId("library-template-form-submit").click();
    await copied;
    const copy = (await library()).find((i) => i.name === `${renamed} copy`)!;
    expect(copy.ref.source).toBe("club");
    expect(copy.template.objects.map((o) => o.id)).toEqual(["a"]);
    await expect(panel(page)).toHaveAttribute("data-ref", key(copy.ref));
    await expect(card(page, key(copy.ref))).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("library-template-panel-name")).toHaveText(`${renamed} copy`);
    await expect(page.getByTestId("library-template-copy-skipped")).toHaveAttribute("data-count", "1");
    await expect(card(page, key(first.ref))).toBeVisible();
    expect(named(sent, "clubTemplate.duplicate")).toHaveLength(1);
    // A second copy of the same template starts at the next free name.
    await card(page, key(first.ref)).click();
    await page.getByTestId("library-template-duplicate").click();
    await expect(field).toHaveValue(`${renamed} copy 2`);
    await page.getByTestId("library-template-form-cancel").click();
    await expect(page.getByTestId("library-template-duplicate")).toBeFocused();

    // A built-in is copied into the club's rows.
    await card(page, "builtin:a4-portrait").click();
    await page.getByTestId("library-template-duplicate").click();
    await expect(field).toHaveValue("A4 portrait copy");
    const fromBuiltin = `K10 from builtin ${stamp()}`;
    await field.fill(fromBuiltin);
    const made = waitForTrpc(page, "clubTemplate.duplicate");
    await field.press("Enter");
    await made;
    const builtinCopy = (await library()).find((i) => i.name === fromBuiltin)!;
    await expect(group(page, "A4-portrait").getByTestId("library-templates-club").locator(card(page, key(builtinCopy.ref)))).toHaveAttribute("aria-pressed", "true");
    await expect(panel(page).getByTestId("library-template-rename")).toBeVisible();

    // A venue box without its cloud: the write is refused in the server's words and nothing on the page changes.
    const before = (await library()).length;
    const offline = await refuseAsOfflineBox(page, "clubTemplate.duplicate");
    await page.getByTestId("library-template-duplicate").click();
    await field.fill(`K10 refused ${stamp()}`);
    await page.getByTestId("library-template-form-submit").click();
    await expect(page.getByTestId("library-templates-error")).toContainText("requires connectivity to the cloud");
    await expect(page.getByTestId("library-template-form")).toBeVisible();
    await expect(panel(page)).toHaveAttribute("data-ref", key(builtinCopy.ref));
    await page.unroute(offline);
    expect((await library()).length).toBe(before);
    await page.getByTestId("library-template-form-cancel").click();

    // A row deleted elsewhere under the page: the rename is refused, said, and the list is read again.
    await card(page, key(taken.ref)).click();
    await expect(page.getByTestId("library-templates-error")).toHaveCount(0);
    await trpcCall("clubTemplate.remove", { ref: taken.ref });
    await page.getByTestId("library-template-rename").click();
    await field.fill(`K10 too late ${stamp()}`);
    await field.press("Enter");
    await expect(page.getByTestId("library-templates-error")).toContainText("no longer in the library");
    await expect(card(page, key(taken.ref))).toHaveCount(0);
    await expect(page.getByTestId("library-template-panel-empty")).toBeVisible();
  });

  // K10b (docs/course-layout.md §9 "The club's page", "Editing a template on a map"): the page has no map, so
  // *New* and *Edit on a map* ask the event in the docked panel and open Layout mode there with the edit session.
  test("New asks the name, the paper and the event in the panel, says a taken name at the field and a refused write on the page, stores one blank template and opens the editor's edit session on the event", async ({ page, isMobile }) => {
    test.skip(!!isMobile, "Layout mode is not on a phone: the page offers neither button there (its own test)");
    await openEditor(page);
    const nameId = nameIdOf(page);
    const taken = await clubTemplate("taken by new", portrait([box("a")]));
    const sent = posts(page);
    await open(page);
    const fresh = page.getByTestId("library-template-new");
    const form = page.getByTestId("library-template-form");
    const field = page.getByTestId("library-template-form-name");
    const event = page.getByTestId("library-template-form-event");

    // The form is the panel's, no card stays picked, the keyboard is in the name field and nothing floats.
    await card(page, key(taken.ref)).click();
    await fresh.click();
    await expect(form).toHaveAttribute("data-kind", "new");
    await expect(panel(page).getByTestId("library-template-form")).toBeVisible();
    await expect(card(page, key(taken.ref))).toHaveAttribute("aria-pressed", "false");
    await expect(field).toBeFocused();
    await expect(page.locator("[role='dialog']")).toHaveCount(0);
    await expect(page.getByTestId("library-template-form-paper").locator("option")).toHaveText(["A4", "A3", "A5"]);
    // Every event is offered and one is picked from the start (the next to come, else the latest).
    await expect(event).not.toHaveAttribute("data-count", "");
    await expect(event.locator(`option[value="${nameId}"]`)).toHaveCount(1);
    await expect(event).not.toHaveValue("");
    // No name, no write.
    await expect(page.getByTestId("library-template-form-submit")).toBeDisabled();
    // Escape closes it and the keyboard is back on the button.
    await field.press("Escape");
    await expect(form).toHaveCount(0);
    await expect(fresh).toBeFocused();
    expect(sent).toEqual([]);

    // A name the club has: said at the field, the page stays.
    await fresh.click();
    await field.fill(taken.name);
    let refusedCall = page.waitForResponse((r) => trpcProcedures(r.url()).includes("clubTemplate.create"));
    await page.getByTestId("library-template-form-submit").click();
    await refusedCall;
    await expect(page.getByTestId("library-template-form-taken")).toContainText(taken.name);
    await expect(field).toBeFocused();
    await expect(page.getByTestId("library-templates-error")).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe("/settings");

    // A venue box without its cloud: refused in the server's words on the page, the form stays as filled.
    const name = `K10 new ${stamp()}`;
    await field.fill(name);
    await page.getByTestId("library-template-form-paper").selectOption("A3");
    await page.getByTestId("library-template-form-orientation").selectOption("landscape");
    await event.selectOption(nameId);
    const offline = await refuseAsOfflineBox(page, "clubTemplate.create");
    await page.getByTestId("library-template-form-submit").click();
    await expect(page.getByTestId("library-templates-error")).toContainText("requires connectivity to the cloud");
    await expect(field).toHaveValue(name);
    await expect(page.getByTestId("library-template-form-paper")).toHaveValue("A3");
    await page.unroute(offline);
    expect((await library()).some((i) => i.name === name)).toBe(false);

    // Sent: one write, a blank template of that paper, and the editor opens on the event with the session.
    sent.length = 0;
    await page.getByTestId("library-template-form-submit").click();
    await page.waitForURL(new RegExp(`/${nameId}/course-editor\\?.*editTemplate=`), { timeout: 30_000 });
    expect(named(sent, "clubTemplate.create").map((s) => s.body)).toEqual([{ name, template: { paper: "A3", orientation: "landscape", objects: [] } }]);
    expect(sent).toHaveLength(1);
    const made = (await library()).find((i) => i.name === name)!;
    expect(made.paper).toBe("A3-landscape");
    expect(made.template.objects).toEqual([]);
    const url = new URL(page.url());
    expect(url.searchParams.get("mode")).toBe("layout");
    expect(url.searchParams.get("editTemplate")).toBe(made.ref.id);
    await editorReady(page);
    await expect(page.getByTestId("editor-template-session-name")).toHaveText(name, { timeout: 30_000 });
  });

  test("Edit on a map is offered for a club row only, asks the event, writes nothing and opens the editor's edit session; at a phone's width neither button is offered", async ({ page, isMobile }) => {
    test.skip(!!isMobile, "a desktop flow; the phone's width is tried here by the window's size");
    await openEditor(page);
    const nameId = nameIdOf(page);
    const mine = await clubTemplate("edited", portrait([box("a")]));
    const oldName = `K10 old not edited ${stamp()}`;
    const old = await insertOldClubTemplate(oldName, oldPayload);
    const sent = posts(page);
    await open(page);
    const edit = page.getByTestId("library-template-edit");
    // At a phone's width Layout mode is not offered by the editor, so the page does not send anyone there.
    const desk = page.viewportSize()!;
    await card(page, key(mine.ref)).click();
    await expect(edit).toBeVisible();
    await expect(page.getByTestId("library-template-new")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(page.getByTestId("library-template-rename")).toBeVisible();
    await expect(edit).toHaveCount(0);
    await expect(page.getByTestId("library-template-new")).toHaveCount(0);
    await page.setViewportSize(desk);
    await expect(edit).toBeVisible();
    // Not a built-in and not an old template: those are duplicated first.
    await card(page, "builtin:a4-portrait").click();
    await expect(page.getByTestId("library-template-duplicate")).toBeVisible();
    await expect(edit).toHaveCount(0);
    await card(page, `legacy:${old.id}`).click();
    await expect(page.getByTestId("library-template-delete")).toBeVisible();
    await expect(edit).toHaveCount(0);

    await card(page, key(mine.ref)).click();
    await edit.click();
    const form = page.getByTestId("library-template-form");
    const event = page.getByTestId("library-template-form-event");
    await expect(form).toHaveAttribute("data-kind", "edit");
    await expect(event).toBeFocused();
    await expect(page.getByTestId("library-template-panel-name")).toHaveText(mine.name);
    await expect(page.getByTestId("library-template-form-name")).toHaveCount(0);
    await expect(event.locator(`option[value="${nameId}"]`)).toHaveCount(1);
    // Cancel: back to the buttons, the keyboard on the one that opened the form.
    await page.getByTestId("library-template-form-cancel").click();
    await expect(form).toHaveCount(0);
    await expect(edit).toBeFocused();

    await edit.click();
    await event.selectOption(nameId);
    await page.getByTestId("library-template-form-submit").click();
    await page.waitForURL(new RegExp(`/${nameId}/course-editor\\?.*editTemplate=${mine.ref.id}`), { timeout: 30_000 });
    expect(new URL(page.url()).searchParams.get("mode")).toBe("layout");
    await editorReady(page);
    await expect(page.getByTestId("editor-template-session-name")).toHaveText(mine.name, { timeout: 30_000 });
    // The page wrote nothing: the template is as it was.
    expect(sent).toEqual([]);
    expect((await library()).find((i) => key(i.ref) === key(mine.ref))!.template.objects).toHaveLength(1);
  });

  test("Delete arms on the first click and sends on a second, separate one; never for a built-in; an old template and a row already gone are deleted too; Layout mode's gallery lists what the page left", async ({ page, isMobile }) => {
    test.skip(!!isMobile, "a desktop flow: the same panel and writes on a phone");
    const doomed = await clubTemplate("doomed", portrait([box("a")]));
    const spared = await clubTemplate("spared", portrait([box("a")]));
    const racing = await clubTemplate("racing", portrait([box("a")]));
    const oldName = `K10 old doomed ${stamp()}`;
    const old = await insertOldClubTemplate(oldName, oldPayload);
    const sent = posts(page);
    await open(page);
    const del = page.getByTestId("library-template-delete");
    const exists = async (ref: Ref) => (await library()).some((i) => key(i.ref) === key(ref));

    // A double-click arms and does not send: the second click of it is not the confirm.
    await card(page, key(doomed.ref)).click();
    await expect(del).toHaveAttribute("data-armed", "false");
    await expect(del).toHaveText("Delete");
    await del.dblclick();
    await expect(del).toHaveAttribute("data-armed", "true");
    await expect(del).toContainText("Delete for good");
    expect(named(sent, "clubTemplate.remove")).toEqual([]);
    expect(await exists(doomed.ref)).toBe(true);
    await expect(page.locator("[role='dialog']")).toHaveCount(0);
    // Another card disarms; so does Escape.
    await card(page, key(spared.ref)).click();
    await card(page, key(doomed.ref)).click();
    await expect(del).toHaveAttribute("data-armed", "false");
    await del.click();
    await expect(del).toHaveAttribute("data-armed", "true");
    await del.press("Escape");
    await expect(del).toHaveAttribute("data-armed", "false");
    // So does a form: Delete is plain again when the form is left.
    await del.click();
    await expect(del).toHaveAttribute("data-armed", "true");
    // (The click is sent to the button itself, so that Delete keeps the focus: the form disarms, not the blur.)
    await page.getByTestId("library-template-duplicate").dispatchEvent("click");
    await expect(page.getByTestId("library-template-form")).toBeVisible();
    await page.getByTestId("library-template-form-cancel").click();
    await expect(del).toHaveAttribute("data-armed", "false");
    // A held Enter is one press: it arms, and its repeats are not the confirm.
    await del.focus();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(del).toHaveAttribute("data-armed", "true");
    expect(named(sent, "clubTemplate.remove")).toEqual([]);
    // A second, separate click sends one remove: the card is gone and nothing is picked.
    const removed = waitForTrpc(page, "clubTemplate.remove");
    await del.click();
    await removed;
    await expect(card(page, key(doomed.ref))).toHaveCount(0);
    await expect(page.getByTestId("library-template-panel-empty")).toBeVisible();
    expect(await exists(doomed.ref)).toBe(false);
    expect(named(sent, "clubTemplate.remove")).toHaveLength(1);
    expect(named(sent, "clubTemplate.remove")[0].body).toEqual({ ref: doomed.ref });

    // An old template is deleted the same way.
    await card(page, `legacy:${old.id}`).click();
    await del.click();
    const oldRemoved = waitForTrpc(page, "clubTemplate.remove");
    await del.click();
    await oldRemoved;
    await expect(card(page, `legacy:${old.id}`)).toHaveCount(0);
    expect((await library()).some((i) => i.name === oldName)).toBe(false);

    // A row someone else deleted first: already gone is what was asked for, and no error is said.
    await card(page, key(racing.ref)).click();
    await trpcCall("clubTemplate.remove", { ref: racing.ref });
    await del.click();
    await del.click();
    await expect(card(page, key(racing.ref))).toHaveCount(0);
    await expect(page.getByTestId("library-templates-error")).toHaveCount(0);
    await expect(card(page, key(spared.ref))).toBeVisible();

    // What the page left is what Layout mode's gallery lists: the renamed row by its new name, the deleted one gone.
    await card(page, key(spared.ref)).click();
    await page.getByTestId("library-template-rename").click();
    const renamed = `K10 seen in the gallery ${stamp()}`;
    await page.getByTestId("library-template-form-name").fill(renamed);
    const updated = waitForTrpc(page, "clubTemplate.update");
    await page.getByTestId("library-template-form-name").press("Enter");
    await updated;
    await openEditor(page);
    const nameId = nameIdOf(page);
    const [course] = await rootCourses();
    const template = await probeTemplate("K10 gallery", { x: 10, y: 40, width: 190, height: 247 }, 5);
    const sheet = await trpcCall<{ seq: number }>("courseMap.create", { kind: "course", courseId: course.id, templateId: template.seq, overrides: {}, objects: [] });
    try {
      await page.goto(`/${nameId}/course-editor?course=${course.id}&mode=layout&sheet=${sheet.seq}`);
      await editorReady(page);
      await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", String(sheet.seq), { timeout: 30_000 });
      await viewSettled(page);
      const listed = waitForTrpc(page, "clubTemplate.list");
      await page.getByTestId("editor-layout-load-template").click();
      await listed;
      const inGallery = (ref: Ref) => page.locator(`[data-testid="editor-layout-template-card"][data-ref="${key(ref)}"]`);
      await expect(inGallery(spared.ref)).toContainText(renamed);
      await expect(inGallery(doomed.ref)).toHaveCount(0);
    } finally {
      await cleanup("courseMap.delete", { id: sheet.seq });
      await dropTemplate(template.seq);
    }
  });
});

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, type Download, type Page } from "@playwright/test";
import { API_BASE } from "./helpers/api-base";
import { reseed } from "./helpers/reseed";
import { waitForTrpc } from "./helpers/trpc";

// pdf-lib is the API's dependency; load it from there.
type PdfObject = { toString(): string; dict?: { lookup(key: unknown): unknown; toString(): string }; contents?: Uint8Array };
type LoadedPdf = {
  getPageCount(): number;
  getPages(): { getSize(): { width: number; height: number } }[];
  context: { trailerInfo: { Info?: { toString(): string } }; enumerateIndirectObjects(): [{ toString(): string }, PdfObject][] };
};
const { PDFDocument, PDFName, PDFRawStream } = createRequire(resolve(process.cwd(), "packages/api/package.json"))("pdf-lib") as {
  PDFDocument: { load(bytes: Uint8Array): Promise<LoadedPdf> };
  PDFName: { of(name: string): unknown };
  PDFRawStream: new (...args: never[]) => PdfObject;
};

/**
 * Every indirect object of a PDF as text (a stream: its dictionary and its
 * raw bytes in hex), but the `Info` dictionary and the cross-reference and
 * object streams that hold the offsets — what two prints of one job may
 * differ in without `deterministic` (`CreationDate`, `/ID`; course-print.md
 * §3.2, §8.5).
 */
async function pdfObjects(bytes: Uint8Array): Promise<{ pages: number; objects: Map<string, string> }> {
  const pdf = await PDFDocument.load(bytes);
  const info = pdf.context.trailerInfo.Info?.toString();
  const objects = new Map<string, string>();
  for (const [ref, obj] of pdf.context.enumerateIndirectObjects()) {
    if (ref.toString() === info) continue;
    if (obj instanceof PDFRawStream) {
      const type = obj.dict!.lookup(PDFName.of("Type"));
      if (type === PDFName.of("XRef") || type === PDFName.of("ObjStm")) continue;
      objects.set(ref.toString(), `${obj.dict!.toString()}\n${Buffer.from(obj.contents!).toString("hex")}`);
    } else objects.set(ref.toString(), obj.toString());
  }
  return { pages: pdf.getPageCount(), objects };
}

/**
 * The device's PDF is the server's (course-print.md §8.6; slice G answer 3):
 * the same pages, labels, fonts, images and content streams, object for
 * object — in this browser's engine, through the app's bundle — but the
 * creation date and `/ID` each print has of its own (§3.2).
 */
async function expectSamePdf(device: Download, server: Uint8Array) {
  const a = await pdfObjects(await readFile((await device.path())!));
  const b = await pdfObjects(server);
  expect(a.pages).toBe(b.pages);
  expect([...a.objects.keys()]).toEqual([...b.objects.keys()]);
  for (const [ref, text] of b.objects) expect(a.objects.get(ref), `object ${ref}`).toBe(text);
}

/** The `/api/…` requests the page makes (path and query), from now on. */
function apiRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith("/api/")) seen.push(url.pathname + url.search);
  });
  return seen;
}

/**
 * Where sheets and templates are managed since E-pages (docs/course-maps.md
 * "Where sheets and templates are managed"): the Courses page's print
 * overview (template picker with the club library and New template…, auto /
 * extra badge, print status, Edit layout, the course's and the event's PDFs,
 * bulk apply) and Layout mode's sheet, template and club actions; the
 * retired /maps and /map-templates links redirect. Layout mode's drawing is
 * the Layout describes of `course-editor-layout.spec.ts`.
 *
 * The event map goes through the chunked upload and
 * `course.applyUploadedMap`, as the map panel uploads it: the file is
 * stored and its document pinned, so every print goes through the
 * composer (docs/course-print.md §8.1).
 */
async function seedBaseMap() {
  await reseed();
  const bytes = await readFile("e2e/test.ocd");
  const headers = { "x-competition-id": "itest", "x-forwarded-email": "e2e-admin@oxygen.test" };
  const init = await fetch(`${API_BASE}/api/map-uploads`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ fileName: "test.ocd", bytes: bytes.byteLength, chunkBytes: bytes.byteLength }),
  });
  expect(init.status, await init.clone().text()).toBe(201);
  const { uploadId } = (await init.json()) as { uploadId: string };
  const chunk = await fetch(`${API_BASE}/api/map-uploads/${uploadId}/chunks/0`, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/octet-stream" },
    body: bytes,
  });
  expect(chunk.status, await chunk.clone().text()).toBe(204);
  const fin = await fetch(`${API_BASE}/api/map-uploads/${uploadId}/finalise`, { method: "POST", headers });
  expect(fin.status, await fin.clone().text()).toBe(200);
  const { fileHash } = (await fin.json()) as { fileHash: string };
  const res = await fetch(`${API_BASE}/trpc/course.applyUploadedMap`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ fileHash, fileName: "test.ocd" }),
  });
  expect(res.ok, await res.text()).toBe(true);
}

/** A downloaded maps.pdf: its page count (exact, or at least `{ min }`) and every page A4 (05 §7). */
async function expectA4Pages(download: Download, pages: number | { min: number }) {
  const pdf = await PDFDocument.load(await readFile((await download.path())!));
  if (typeof pages === "number") expect(pdf.getPageCount()).toBe(pages);
  else expect(pdf.getPageCount()).toBeGreaterThanOrEqual(pages.min);
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    const mm = [width, height].map((pt) => Math.round((pt * 25.4) / 72)).sort((a, b) => a - b);
    expect(mm).toEqual([210, 297]);
  }
}

async function selectEvent(page: Page) {
  await page.goto("/");
  await page.getByText("My example tävling").click();
  await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible({
    timeout: 10_000,
  });
}

async function openTab(page: Page, name: string) {
  const primary = page
    .locator("nav[aria-label='Tabs']")
    .getByRole("link", { name, exact: true });
  if (await primary.isVisible()) {
    await primary.click();
  } else {
    await page.getByTestId("more-menu-button").click();
    await page
      .getByTestId("more-menu-content")
      .getByRole("link", { name, exact: true })
      .click();
  }
}

/** Layout mode is up: the editor mounted, the map drawn, the sheet or template read (Course mode's site mirrors are off here). */
async function layoutReady(page: Page) {
  await expect(page.getByTestId("editor-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("editor-mode-layout")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("map-vector-layer")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
  await expect(page.getByTestId("editor-layout-scope")).toBeVisible({ timeout: 30_000 });
}

/** The Courses page's template pickers, one per course row (the badges share the prefix). */
const pickers = (page: Page) => page.locator("select[data-testid^='course-template-']");

/** The course ids of the Courses page's rows, in table order. */
async function courseIds(page: Page): Promise<number[]> {
  await expect(pickers(page).first()).toBeVisible();
  const ids = await pickers(page).evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-testid")!.replace("course-template-", ""))));
  return ids;
}

/** The row of a course on the Courses page. */
const rowOf = (page: Page, courseId: number) => page.locator("tbody tr").filter({ has: page.getByTestId(`course-template-${courseId}`) });

async function download(page: Page, click: () => Promise<void>): Promise<Download> {
  const [file] = await Promise.all([page.waitForEvent("download"), click()]);
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  return file;
}

test.describe("the Courses page and Layout mode (E-pages)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(seedBaseMap);
  let templateSeq = 0;

  test("a template from the Courses page; sheets, templates and the club library in Layout mode; this sheet's PDF", async ({ page }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(15_000);
    await selectEvent(page);
    await openTab(page, "Courses");
    const [courseId] = await courseIds(page);
    await expect(page.getByTestId(`course-print-status-${courseId}`)).toHaveAttribute("data-status", "noMap");
    await expect(page.getByTestId(`course-template-badge-${courseId}`)).toHaveCount(0);

    // New template… in the course's picker: the dialog creates the template and applies it.
    await page.getByTestId(`course-template-${courseId}`).selectOption("new");
    const dialog = page.getByTestId("new-template-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("new-template-name").fill("E2E A4 1:7500");
    await dialog.getByTestId("new-template-paper").selectOption("A4");
    await dialog.getByTestId("new-template-scale").fill("7500");
    const applied = waitForTrpc(page, "mapTemplate.applyToCourses");
    await dialog.getByTestId("new-template-submit").click();
    await applied;
    await expect(dialog).toHaveCount(0);
    const picker = page.getByTestId(`course-template-${courseId}`);
    await expect(picker.locator("option:checked")).toHaveText("E2E A4 1:7500");
    templateSeq = Number(await picker.inputValue());
    // The first template of its key is the key's auto template (docs/course-layout.md §5).
    await expect(page.getByTestId(`course-template-badge-${courseId}`)).toHaveAttribute("data-extra", "false");
    await expect(page.getByTestId(`course-print-status-${courseId}`)).toHaveAttribute("data-status", /^(ready|issues)$/);

    // Edit layout: the course's sheet in Layout mode.
    const edit = rowOf(page, courseId).locator("[data-testid^='edit-course-map-']");
    const sheetSeq = Number((await edit.getAttribute("data-testid"))!.replace("edit-course-map-", ""));
    await edit.click();
    await expect(page).toHaveURL(new RegExp(`course-editor\\?course=${courseId}&mode=layout&sheet=${sheetSeq}$`));
    await layoutReady(page);
    const scope = page.getByTestId("editor-layout-scope");
    await expect(scope).toHaveAttribute("data-sheet", String(sheetSeq), { timeout: 30_000 });

    // Rename the sheet: one courseMap.update with the sheet's token.
    const renamed = waitForTrpc(page, "courseMap.update");
    await page.getByTestId("editor-layout-sheet-name").fill("E2E sheet");
    await page.getByTestId("editor-layout-sheet-name").press("Enter");
    await renamed;
    await expect(page.getByTestId("editor-layout-sheet").getByTestId("editor-layout-sheet-name")).toHaveValue("E2E sheet");

    // Add a second sheet on the same template: it opens; the Maps list has it indented under its course (K1), shown.
    const courseEntry = page.locator(`[data-testid="editor-maps-entry"][data-key="course:${courseId}"]`);
    const nested = page.locator(`[data-testid="editor-maps-entry"][data-kind="sheet"][data-course="${courseId}"]`);
    await expect(courseEntry).toHaveAttribute("aria-current", "true");
    await expect(courseEntry).toHaveAttribute("data-sheet", String(sheetSeq));
    await expect(nested).toHaveCount(0);
    const added = waitForTrpc(page, "courseMap.create");
    await page.getByTestId("editor-layout-add-sheet").click();
    await added;
    await expect(scope).not.toHaveAttribute("data-sheet", String(sheetSeq));
    await expect(nested).toHaveCount(1);
    await expect(nested).toHaveAttribute("aria-current", "true");
    await expect(nested).toHaveAttribute("data-sheet", (await scope.getAttribute("data-sheet"))!);
    await expect(page.getByTestId("editor-layout-sheet-picker")).toHaveCount(0);
    await expect(scope).toHaveAttribute("data-template", String(templateSeq));

    // Export ▾ This sheet: one A4 page.
    await page.getByTestId("editor-export").click();
    await expectA4Pages(await download(page, () => page.getByTestId("editor-export-sheet").click()), 1);

    // Delete the second sheet: back on the course's first.
    page.once("dialog", (d) => void d.accept());
    const deleted = waitForTrpc(page, "courseMap.delete");
    await page.getByTestId("editor-layout-delete-sheet").click();
    await deleted;
    await expect(scope).toHaveAttribute("data-sheet", String(sheetSeq));
    await expect(nested).toHaveCount(0);
    await expect(courseEntry).toHaveAttribute("aria-current", "true");

    // The template: its name is part of the snapshot (mapTemplate.update).
    await page.getByTestId("editor-layout-edit-template").click();
    await expect(scope).toHaveAttribute("data-scope", "template");
    const named = waitForTrpc(page, "mapTemplate.update");
    await page.getByTestId("editor-layout-template-name").fill("E2E A4 renamed");
    await page.getByTestId("editor-layout-template-name").press("Enter");
    await named;
    const back = waitForTrpc(page, "mapTemplate.update");
    await page.getByTestId("editor-layout-template-name").fill("E2E A4 1:7500");
    await page.getByTestId("editor-layout-template-name").press("Enter");
    await back;

    // The club library: save this template, bring it back in as a new event template.
    await page.getByTestId("editor-layout-club-toggle").click();
    page.once("dialog", (d) => void d.accept("E2E shared map template"));
    const saved = waitForTrpc(page, "mapTemplate.saveToClub");
    await page.getByTestId("editor-layout-save-to-club").click();
    await saved;
    const clubRow = page.locator("[data-testid^='editor-layout-club-row-']").filter({ hasText: "E2E shared map template" });
    await expect(clubRow).toBeVisible();
    const clubId = (await clubRow.getAttribute("data-testid"))!.replace("editor-layout-club-row-", "");
    const loaded = waitForTrpc(page, "mapTemplate.loadFromClub");
    await page.getByTestId(`editor-layout-club-import-${clubId}`).click();
    await loaded;
    await expect(scope).toHaveAttribute("data-scope", "template");
    await expect(scope).not.toHaveAttribute("data-template", String(templateSeq));
    // A club template loads whole: every layout object is page-anchored (F12), so there is no notice.
    await expect(page.getByTestId("editor-layout-club-notice")).toHaveCount(0);

    // New template from Layout mode opens it; Delete this template returns to the course's sheet.
    await page.getByTestId("editor-layout-new-template").click();
    await page.getByTestId("new-template-paper").selectOption("A5");
    const createdTpl = waitForTrpc(page, "mapTemplate.create");
    await page.getByTestId("new-template-submit").click();
    await createdTpl;
    await expect(page.getByTestId("editor-layout-template-name")).toHaveValue(/^A5 portrait 1:7500$/);
    page.once("dialog", (d) => void d.accept());
    const removed = waitForTrpc(page, "mapTemplate.delete");
    await page.getByTestId("editor-layout-delete-template").click();
    await removed;
    await expect(scope).toHaveAttribute("data-sheet", String(sheetSeq));

    // All controls without its sheet (the Maps list's entry, K1): Create the all-controls sheet.
    const allControls = page.locator('[data-testid="editor-maps-entry"][data-key="all-controls"]');
    await expect(allControls).toHaveAttribute("data-sheet", "");
    await allControls.click();
    await expect(allControls).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("editor-layout-no-all-controls")).toBeVisible();
    const ensured = waitForTrpc(page, "layout.autoSheets");
    await page.getByTestId("editor-layout-create-all-controls").click();
    await ensured;
    await expect(scope).toHaveAttribute("data-sheet", /^\d+$/);
    const sheets = (await (await page.request.get("/trpc/courseMap.list", { headers: { "x-competition-id": "itest" } })).json()) as { result: { data: { kind: string; seq: number }[] } };
    const all = sheets.result.data.filter((m) => m.kind === "all_controls");
    expect(all).toHaveLength(1);
    await expect(scope).toHaveAttribute("data-sheet", String(all[0].seq));
    await expect(allControls).toHaveAttribute("data-sheet", String(all[0].seq));
    await expect(allControls).toHaveAttribute("aria-current", "true");
  });

  test("the Courses page's overview: bulk apply, the club library in the picker, status, the PDFs", async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    expect(templateSeq).toBeGreaterThan(0);
    await selectEvent(page);
    await openTab(page, "Courses");
    const ids = await courseIds(page);
    expect(ids.length).toBeGreaterThanOrEqual(3);
    const [, second, third] = ids;

    // Bulk: the template field's value is the same picker.
    for (const id of [second, third]) await rowOf(page, id).locator("td").first().locator("input[type=checkbox]").check();
    await page.getByTestId("bulk-field-select").selectOption("template");
    await page.getByTestId("bulk-value-input").selectOption(String(templateSeq));
    const applied = waitForTrpc(page, "mapTemplate.applyToCourses");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await applied;
    for (const id of [second, third]) {
      await expect(page.getByTestId(`course-template-${id}`)).toHaveValue(String(templateSeq));
      await expect(page.getByTestId(`course-template-badge-${id}`)).toHaveAttribute("data-extra", "false");
    }

    // The club library in a course's picker: brought into the event under a free name, then applied.
    const clubOption = page.getByTestId(`course-template-${third}`).locator("optgroup option").filter({ hasText: "E2E shared map template" });
    const clubValue = await clubOption.getAttribute("value");
    expect(clubValue).toMatch(/^club:\d+$/);
    const fromClub = waitForTrpc(page, "mapTemplate.applyToCourses");
    await page.getByTestId(`course-template-${third}`).selectOption(clubValue!);
    await fromClub;
    await expect(page.getByTestId(`course-template-${third}`).locator("option:checked")).toHaveText(/^E2E shared map template( \(\d+\))?$/);

    // The course's PDF, the all-controls PDF, every map.
    await expectA4Pages(await download(page, () => page.getByTestId(`export-course-${second}`).click()), 1);
    await page.getByTestId("course-export-menu").click();
    await expectA4Pages(await download(page, () => page.getByTestId("course-export-all-controls").click()), 1);
    await page.getByTestId("course-export-menu").click();
    await expectA4Pages(await download(page, () => page.getByTestId("course-export-all-maps").click()), { min: 3 });
    // Every course has a sheet now (the export ensured them).
    for (const id of ids) await expect(page.getByTestId(`course-print-status-${id}`)).not.toHaveAttribute("data-status", "noMap");
    // The composer drew it (the map is pinned); no pipeline header since E3.
    const all = await page.request.get("/api/maps/itest/maps.pdf");
    expect(all.ok()).toBe(true);
    expect(all.headers()["content-type"]).toContain("application/pdf");
    expect(all.headers()["x-print-pipeline"]).toBeUndefined();

    // Tables use the standard horizontal-scroll wrapper for narrow screens.
    await expect(page.locator("div.overflow-x-auto table")).toBeVisible();

    // Layout mode's club section deletes a club template (confirmed); the row goes.
    await rowOf(page, ids[0]).locator("[data-testid^='edit-course-map-']").click();
    await layoutReady(page);
    await page.getByTestId("editor-layout-club-toggle").click();
    const clubRow = page.locator("[data-testid^='editor-layout-club-row-']").filter({ hasText: "E2E shared map template" });
    await expect(clubRow).toHaveCount(1);
    const clubId = (await clubRow.getAttribute("data-testid"))!.replace("editor-layout-club-row-", "");
    page.once("dialog", (d) => void d.accept());
    const deletedClub = waitForTrpc(page, "mapTemplate.deleteClub");
    await page.getByTestId(`editor-layout-club-delete-${clubId}`).click();
    await deletedClub;
    await expect(page.getByTestId(`editor-layout-club-row-${clubId}`)).toHaveCount(0);
  });
});

test.describe("auto templates (docs/course-layout.md §5–§7)", () => {
  test.beforeAll(seedBaseMap);

  test("export a course that has no template yet", async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    await selectEvent(page);
    await openTab(page, "Courses");
    const [courseId, other] = await courseIds(page);
    await expect(page.getByTestId(`course-template-badge-${courseId}`)).toHaveCount(0);

    // The course has no sheet: the export creates its first one on the auto template of its key.
    // G16: composed on the device (course-print.md §8.6) — the print job asked, maps.pdf not.
    const requests = apiRequests(page);
    const exported = await download(page, () => page.getByTestId(`export-course-${courseId}`).click());
    await expectA4Pages(exported, 1);
    expect(requests).toContain(`/api/maps/itest/print-job?courses=${courseId}`);
    expect(requests.filter((r) => r.includes("/maps.pdf"))).toEqual([]);
    const badge = page.getByTestId(`course-template-badge-${courseId}`);
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute("data-extra", "false");
    await expect(badge).toHaveAttribute("title", /^A4-(portrait|landscape)-\d+$/);
    const printed = await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}`);
    expect(printed.ok()).toBe(true);
    expect(printed.headers()["content-type"]).toContain("application/pdf");
    // G15: the print job of the same query (course-print.md §8.5) — a sheet per page, the pinned document by hash, maps.pdf's file name.
    const jobRes = await page.request.get(`/api/maps/itest/print-job?courses=${courseId}`);
    expect(jobRes.ok()).toBe(true);
    type Job = { version: number; document: { hash: string; patch: { version: string; patch: { ops: Record<string, unknown> } } | null }; sheets: { copies?: number }[]; mode: string; filename: string };
    const job = (await jobRes.json()) as Job;
    expect(job.version).toBe(10);
    expect(job.mode).toBe("cmyk");
    expect(job.document.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(job.document.patch).toBeNull();
    expect(job.sheets.reduce((n, s) => n + (s.copies ?? 1), 0)).toBe((await PDFDocument.load(await printed.body())).getPageCount());
    expect(printed.headers()["content-disposition"]).toContain(`filename="${job.filename}"`);
    // G16: the device's PDF is maps.pdf, object for object, under maps.pdf's file name.
    expect(exported.suggestedFilename()).toBe(job.filename);
    await expectSamePdf(exported, await printed.body());

    // G16, graphics (§8.5 print.png): a PNG and an SVG on the course's sheet; the SVG is asked at the composer's box.
    const headers = { "x-competition-id": "itest", "x-forwarded-email": "e2e-admin@oxygen.test", "content-type": "application/json" };
    const trpc = async <T,>(path: string, input: unknown): Promise<T> => {
      const res = await fetch(`${API_BASE}/trpc/${path}`, { method: "POST", headers, body: JSON.stringify(input) });
      expect(res.ok, await res.clone().text()).toBe(true);
      return ((await res.json()) as { result: { data: T } }).result.data;
    };
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#c00"/><circle cx="10" cy="5" r="3" fill="#fff"/></svg>';
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const svgId = (await trpc<{ id: number }>("graphics.upload", { name: "g16-logo.svg", fileDataBase64: Buffer.from(svg).toString("base64") })).id;
    const pngId = (await trpc<{ id: number }>("graphics.upload", { name: "g16-logo.png", fileDataBase64: png })).id;
    const sheets = (await (await page.request.get("/trpc/courseMap.list", { headers: { "x-competition-id": "itest" } })).json()) as { result: { data: { seq: number; courseId: number | null; kind: string }[] } };
    const sheetSeq = sheets.result.data.find((m) => m.kind === "course" && m.courseId === courseId)!.seq;
    await trpc("courseMap.update", {
      id: sheetSeq,
      objects: [
        { id: "g16-svg", anchor: "page", kind: "image", graphicId: svgId, x: 12, y: 12, width: 30, height: 15 },
        { id: "g16-png", anchor: "page", kind: "image", graphicId: pngId, x: 50, y: 12, width: 10, height: 10 },
      ],
    });
    requests.length = 0;
    const withLogos = await download(page, () => page.getByTestId(`export-course-${courseId}`).click());
    expect(requests).toContain(`/api/maps/itest/graphics/${pngId}/print.png`);
    expect(requests.some((r) => new RegExp(`^/api/maps/itest/graphics/${svgId}/print\\.png\\?w=\\d+&h=\\d+$`).test(r))).toBe(true);
    expect(requests.filter((r) => r.includes("/maps.pdf"))).toEqual([]);
    const printedLogos = await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}`);
    expect(printedLogos.ok()).toBe(true);
    await expectSamePdf(withLogos, await printedLogos.body());
    // G14: the event's patch travels in the job at its version, the device composes it to maps.pdf's PDF; an op-less patch is none again.
    const trpcHeaders = { "x-competition-id": "itest", "x-forwarded-email": "e2e-admin@oxygen.test" };
    const hide = await page.request.post("/trpc/mapPatch.applyChange", { headers: trpcHeaders, data: { documentHash: job.document.hash, put: [{ op: "hide", sourceIndex: 0 }] } });
    expect(hide.ok(), await hide.text()).toBe(true);
    const written = (await hide.json()).result.data as { version: string };
    const patchedJob = (await (await page.request.get(`/api/maps/itest/print-job?courses=${courseId}`)).json()) as Job;
    expect(patchedJob.document.patch?.version).toBe(written.version);
    expect(Object.keys(patchedJob.document.patch!.patch.ops)).toEqual(["hide:0"]);
    requests.length = 0;
    const patchedExport = await download(page, () => page.getByTestId(`export-course-${courseId}`).click());
    expect(requests.filter((r) => r.includes("/maps.pdf"))).toEqual([]);
    const patchedPdf = await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}`);
    expect(patchedPdf.ok()).toBe(true);
    await expectSamePdf(patchedExport, await patchedPdf.body());
    const undo = await page.request.post("/trpc/mapPatch.applyChange", { headers: trpcHeaders, data: { documentHash: job.document.hash, remove: ["hide:0"] } });
    expect(undo.ok(), await undo.text()).toBe(true);
    expect(((await (await page.request.get(`/api/maps/itest/print-job?courses=${courseId}`)).json()) as Job).document.patch).toBeNull();

    // The template is named after its key and shows the key as a badge in Layout mode.
    await rowOf(page, courseId).locator("[data-testid^='edit-course-map-']").click();
    await layoutReady(page);
    await expect(page.getByTestId("editor-layout-template-badge")).toHaveAttribute("data-auto-key", /^A4-(portrait|landscape)-\d+$/, { timeout: 30_000 });
    await page.getByTestId("editor-layout-edit-template").click();
    await expect(page.getByTestId("editor-layout-template-name")).toHaveValue(/^A4 (portrait|landscape) 1:\d+$/);

    // A course without a sheet in Layout mode: Create sheet makes its first one (autoSheets { courseId }) and shows it.
    await page.goto(`/itest/course-editor?mode=layout&course=${other}`);
    await expect(page.getByTestId("editor-layout-no-sheet")).toBeVisible({ timeout: 30_000 });
    const created = waitForTrpc(page, "layout.autoSheets");
    await page.getByTestId("editor-layout-create-sheet").click();
    await created;
    await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", /^\d+$/, { timeout: 30_000 });
    await expect(page.getByTestId("editor-layout-template-badge")).toHaveAttribute("data-extra", "false");
  });

  test("the server prints when the device cannot (course-print.md §8.6)", async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    // Under 2 GiB: deviceLimit is 0, so the export asks maps.pdf and never the job.
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "deviceMemory", { get: () => 0.5, configurable: true }));
    await selectEvent(page);
    await openTab(page, "Courses");
    const [courseId] = await courseIds(page);
    const requests = apiRequests(page);
    const file = await download(page, () => page.getByTestId(`export-course-${courseId}`).click());
    expect(requests).toContain(`/api/maps/itest/maps.pdf?courses=${courseId}`);
    expect(requests.filter((r) => r.includes("/print-job"))).toEqual([]);
    // The fallback still delivers the server's PDF under its name.
    await expectA4Pages(file, 1);
    expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  });
});

test.describe("export on a venue box whose cloud is unreachable (G18, course-print.md §8.7)", () => {
  test.beforeAll(seedBaseMap);

  test("the sheet-ensuring step is skipped: a course with a sheet prints, one without says so", async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    await selectEvent(page);
    await openTab(page, "Courses");
    const [withSheet, without] = await courseIds(page);
    // Online: the export makes the course's sheet.
    await expectA4Pages(await download(page, () => page.getByTestId(`export-course-${withSheet}`).click()), 1);

    // The box's forwarder answers a cloud-owned write with its typed refusal (venueForwarder.ts).
    let refused = 0;
    await page.route("**/trpc/layout.autoSheets*", async (route) => {
      refused++;
      const error = {
        message: "This action requires connectivity to the cloud (cloud-owned data is not editable at an offline venue).",
        code: -32603,
        data: { code: "PRECONDITION_FAILED", httpStatus: 412, path: "layout.autoSheets", reason: "CLOUD_UNREACHABLE" },
      };
      await route.fulfill({ status: 412, contentType: "application/json", body: JSON.stringify(route.request().url().includes("batch=1") ? [{ error }] : { error }) });
    });
    await expectA4Pages(await download(page, () => page.getByTestId(`export-course-${withSheet}`).click()), 1);
    expect(refused).toBe(1);
    await expect(page.getByTestId("course-maps-error")).toHaveCount(0);

    // No sheet on the copy: maps.pdf's own answer, not the connectivity error.
    await page.getByTestId(`export-course-${without}`).click();
    await expect(page.getByTestId("course-maps-error")).toContainText("No requested maps found");
    expect(refused).toBe(2);
  });
});

/** The paths Cache Storage `name` holds on the page. */
async function cachedPaths(page: Page, name: string): Promise<string[]> {
  return page.evaluate(async (n) => {
    const c = await caches.open(n);
    return (await c.keys()).map((r) => {
      const u = new URL(r.url);
      return u.pathname + u.search;
    });
  }, name);
}

test.describe("offline print: the job kept on the device (G17, course-print.md §8.6 \"Offline\")", () => {
  test.beforeAll(seedBaseMap);

  test("store, go offline, export a PDF: the notice shows the stored time", async ({ page, context }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(15_000);
    await selectEvent(page);
    await openTab(page, "Courses");
    const [courseId] = await courseIds(page);

    // map-storage.md §7.1 "Prefetch": opening the event stored its document before any map was shown.
    const meta = (await (await page.request.get("/trpc/course.mapMetadata", { headers: { "x-competition-id": "itest" } })).json()) as { result: { data: { documentHash: string } } };
    const hash = meta.result.data.documentHash;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    await expect.poll(() => cachedPaths(page, "map-documents"), { timeout: 30_000 }).toContain(`/api/map-documents/${hash}`);

    // An SVG and a PNG on the course's sheet, so the store learns an SVG box by composing (§8.6 "Offline" step 6).
    const headers = { "x-competition-id": "itest", "x-forwarded-email": "e2e-admin@oxygen.test", "content-type": "application/json" };
    const trpc = async <T,>(path: string, input: unknown): Promise<T> => {
      const res = await fetch(`${API_BASE}/trpc/${path}`, { method: "POST", headers, body: JSON.stringify(input) });
      expect(res.ok, await res.clone().text()).toBe(true);
      return ((await res.json()) as { result: { data: T } }).result.data;
    };
    await trpc("layout.autoSheets", { courseId });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#06c"/></svg>';
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const svgId = (await trpc<{ id: number }>("graphics.upload", { name: "g17-logo.svg", fileDataBase64: Buffer.from(svg).toString("base64") })).id;
    const pngId = (await trpc<{ id: number }>("graphics.upload", { name: "g17-logo.png", fileDataBase64: png })).id;
    const sheets = (await (await page.request.get("/trpc/courseMap.list", { headers: { "x-competition-id": "itest" } })).json()) as { result: { data: { seq: number; courseId: number | null; kind: string }[] } };
    const sheetSeq = sheets.result.data.find((m) => m.kind === "course" && m.courseId === courseId)!.seq;
    await trpc("courseMap.update", {
      id: sheetSeq,
      objects: [
        { id: "g17-svg", anchor: "page", kind: "image", graphicId: svgId, x: 12, y: 12, width: 30, height: 15 },
        { id: "g17-png", anchor: "page", kind: "image", graphicId: pngId, x: 50, y: 12, width: 10, height: 10 },
      ],
    });

    // Make maps available offline (the Courses page's export menu): every export's job, its graphics, the document.
    await page.getByTestId("course-export-menu").click();
    await page.getByTestId("course-export-offline").click();
    await expect(page.getByTestId("course-maps-notice")).toContainText("Maps stored on this device", { timeout: 90_000 });
    const stored = await cachedPaths(page, "offline-print");
    expect(stored).toContain(`/api/maps/itest/print-job?courses=${courseId}`);
    expect(stored).toContain("/api/maps/itest/print-job");
    expect(stored).toContain("/api/maps/itest/print-job?allControls=1");
    expect(stored).toContain(`/api/maps/itest/print-job?maps=${sheetSeq}`);
    expect(stored).toContain(`/api/maps/itest/graphics/${pngId}/print.png`);
    expect(stored.some((p) => new RegExp(`^/api/maps/itest/graphics/${svgId}/print\\.png\\?w=\\d+&h=\\d+$`).test(p))).toBe(true);
    expect(stored).toContain("/offline-print/itest");

    // The sync panel's Maps block (map-storage.md §7.1 "Offline ready").
    await page.getByTestId("sync-status-button").click();
    await expect(page.getByTestId("offline-maps-document")).toHaveAttribute("data-stored", "true");
    const storedAt = await page.getByTestId("offline-maps-print").getAttribute("data-stored-at");
    expect(storedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    await expect(page.getByTestId("offline-maps-print")).toContainText("Print stored");
    await expect(page.getByTestId("offline-maps-persisted")).toHaveAttribute("data-persisted", /^(true|false)$/);
    await page.keyboard.press("Escape");
    await page.mouse.click(5, 5);

    // No network: the course's export composes the stored job (2a); maps.pdf is not asked; the notice says when.
    const requests = apiRequests(page);
    await context.setOffline(true);
    let offline: Download;
    try {
      offline = await download(page, () => page.getByTestId(`export-course-${courseId}`).click());
      await expect(page.getByTestId("course-maps-notice")).toContainText("Printed offline from the maps stored on");
      await expect(page.getByTestId("course-maps-notice")).toHaveAttribute("data-stored-at", storedAt!);
      await expect(page.getByTestId("course-maps-error")).toHaveCount(0);
      // An export whose job is not on the device says so (2a, `notStored`), still without asking maps.pdf.
      await page.evaluate(async (key) => (await caches.open("offline-print")).delete(key), `/api/maps/itest/print-job?courses=${courseId}`);
      await page.getByTestId(`export-course-${courseId}`).click();
      await expect(page.getByTestId("course-maps-error")).toContainText("not stored on this device");
      expect(requests.filter((r) => r.includes("/maps.pdf"))).toEqual([]);
    } finally {
      await context.setOffline(false);
    }
    // What was printed offline is maps.pdf of the stored event, object for object (§8.6 "What identity rests on").
    await expectA4Pages(offline, 1);
    const printed = await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}`);
    expect(printed.ok()).toBe(true);
    expect(offline.suggestedFilename()).toBe(/filename="([^"]+)"/.exec(printed.headers()["content-disposition"] ?? "")![1]);
    await expectSamePdf(offline, await printed.body());
  });
});

test("the retired Maps and Map templates pages redirect, their query kept", async ({ page }) => {
  await selectEvent(page);
  await page.goto("/itest/maps?course=1");
  await expect(page).toHaveURL(/\/itest\/courses\?course=1$/);
  await page.goto("/itest/map-templates");
  await expect(page).toHaveURL(/\/itest\/course-editor\?mode=layout/);
  expect(page.url()).not.toContain("template=");
  // No tab for either.
  await expect(page.locator("nav[aria-label='Tabs']").getByRole("link", { name: "Maps", exact: true })).toHaveCount(0);
  await expect(page.locator("nav[aria-label='Tabs']").getByRole("link", { name: "Map templates", exact: true })).toHaveCount(0);
});

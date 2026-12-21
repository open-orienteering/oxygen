import { readFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, type Download, type Page } from "@playwright/test";
import { API_BASE } from "./helpers/api-base";
import { reseed } from "./helpers/reseed";
import { cleanup, trpcCall } from "./helpers/editor";
import { refuseAsOfflineBox, trpcProcedures, waitForTrpc } from "./helpers/trpc";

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

/** A `w × h` RGBA PNG of one colour (M2's large graphic), built with `node:zlib`. */
function solidPng(w: number, h: number, rgba: [number, number, number, number]): Buffer {
  return rgbaPng(w, h, () => rgba);
}

/** A seeded photo-like RGBA PNG (M3): gradients and noise, half-transparent on its left tenth. */
function photoPng(w: number, h: number): Buffer {
  let seed = 9;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 31;
  return rgbaPng(w, h, (x, y) => [Math.floor((x * 255) / w) ^ rnd(), Math.floor((y * 255) / h) ^ rnd(), 90 + rnd() * 3, x < w / 10 ? 128 : 255]);
}

/** A `w × h` RGBA PNG from a pixel function, built with `node:zlib`. */
function rgbaPng(w: number, h: number, pixel: (x: number, y: number) => [number, number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc(h * (1 + 4 * w));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(pixel(x, y), y * (1 + 4 * w) + 1 + 4 * x);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** The pixel sizes of a PDF's image XObjects (`/Width` × `/Height`), soft masks left out. */
async function imageSizes(bytes: Uint8Array): Promise<string[]> {
  const pdf = await PDFDocument.load(bytes);
  const out: string[] = [];
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    const dict = obj.dict?.toString() ?? "";
    if (!/\/Subtype \/Image/.test(dict) || /\/ColorSpace \/DeviceGray/.test(dict)) continue;
    out.push(`${/\/Width (\d+)/.exec(dict)?.[1]}x${/\/Height (\d+)/.exec(dict)?.[1]}`);
  }
  return out.sort();
}

/** Each colour image XObject as `WxH /Filter[ /SMask]` (M3). */
async function imageFilters(bytes: Uint8Array): Promise<string[]> {
  const pdf = await PDFDocument.load(bytes);
  const out: string[] = [];
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    const dict = obj.dict?.toString() ?? "";
    if (!/\/Subtype \/Image/.test(dict) || /\/ColorSpace \/DeviceGray/.test(dict)) continue;
    out.push(`${/\/Width (\d+)/.exec(dict)?.[1]}x${/\/Height (\d+)/.exec(dict)?.[1]} ${/\/Filter (\/\w+)/.exec(dict)?.[1]}${/\/SMask/.test(dict) ? " /SMask" : ""}`);
  }
  return out.sort();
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
 * Where a course's maps are managed (docs/course-maps.md "Where sheets and
 * templates are managed"): the Courses page's print overview (each course's
 * layout as text, print status, Edit layout, the course's and the event's
 * PDFs) and Layout mode's map actions (rename, *Add a second layout*,
 * delete, the all-controls map). A map's layout is its own (K7a): the
 * Courses page has no template picker and Layout mode no template or club
 * section. The retired /maps and /map-templates links redirect. Layout
 * mode's drawing is the Layout describes of `course-editor-layout.spec.ts`.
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

/** Layout mode is up: the editor mounted, the map drawn, the map's layout read (Course mode's site mirrors are off here). */
async function layoutReady(page: Page) {
  await expect(page.getByTestId("editor-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("editor-mode-layout")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("map-vector-layer")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
  await expect(page.getByTestId("editor-layout-scope")).toBeVisible({ timeout: 30_000 });
}

/** The Courses page's layout cells, one per course row. */
const layoutCells = (page: Page) => page.locator("[data-testid^='course-layout-']");

/** The course ids of the Courses page's rows, in table order. */
async function courseIds(page: Page): Promise<number[]> {
  await expect(layoutCells(page).first()).toBeVisible();
  const ids = await layoutCells(page).evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-testid")!.replace("course-layout-", ""))));
  return ids;
}

/** The row of a course on the Courses page. */
const rowOf = (page: Page, courseId: number) => page.locator("tbody tr").filter({ has: page.getByTestId(`course-layout-${courseId}`) });

async function download(page: Page, click: () => Promise<void>): Promise<Download> {
  const [file] = await Promise.all([page.waitForEvent("download"), click()]);
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  return file;
}

test.describe("the Courses page and Layout mode (E-pages)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(seedBaseMap);

  test("a course's map from Layout mode; its layout on the Courses page; a second layout; this sheet's PDF", async ({ page }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(15_000);
    await selectEvent(page);
    await openTab(page, "Courses");
    const [courseId] = await courseIds(page);
    await expect(page.getByTestId(`course-print-status-${courseId}`)).toHaveAttribute("data-status", "noMap");
    await expect(page.getByTestId(`course-layout-${courseId}`)).toHaveAttribute("data-layouts", "0");
    // No template picker, no New template dialog (K7a): a map's layout is edited in Layout mode.
    await expect(page.locator("[data-testid^='course-template-']")).toHaveCount(0);
    await expect(rowOf(page, courseId).locator("[data-testid^='edit-course-map-']")).toHaveCount(0);

    // The course has no map: Layout mode's Create sheet gives it one.
    await page.goto(`/itest/course-editor?course=${courseId}&mode=layout`);
    await expect(page.getByTestId("editor-page")).toBeVisible({ timeout: 15_000 });
    const made = waitForTrpc(page, "layout.autoSheets");
    await page.getByTestId("editor-layout-create-sheet").click();
    await made;
    await layoutReady(page);

    // Back on the Courses page the course's layout is text: paper, orientation and scale.
    await openTab(page, "Courses");
    const cell = page.getByTestId(`course-layout-${courseId}`);
    await expect(cell).toHaveAttribute("data-layouts", "1");
    await expect(cell).toHaveText(/^A4 · (Portrait|Landscape) · 1:\d+$/);
    await expect(page.getByTestId(`course-print-status-${courseId}`)).toHaveAttribute("data-status", /^(ready|issues)$/);

    // Edit layout: the course's sheet in Layout mode.
    const edit = rowOf(page, courseId).locator("[data-testid^='edit-course-map-']");
    const sheetSeq = Number((await edit.getAttribute("data-testid"))!.replace("edit-course-map-", ""));
    await edit.click();
    await expect(page).toHaveURL(new RegExp(`course-editor\\?course=${courseId}&mode=layout&sheet=${sheetSeq}$`));
    await layoutReady(page);
    const scope = page.getByTestId("editor-layout-scope");
    await expect(scope).toHaveAttribute("data-sheet", String(sheetSeq), { timeout: 30_000 });
    // K7b: the map *Create sheet* made is the map's own layout from its first row, not read from a template.
    await expect(scope).toHaveAttribute("data-own", "true");

    // Rename the sheet: one courseMap.update with the sheet's token.
    const renamed = waitForTrpc(page, "courseMap.update");
    await page.getByTestId("editor-layout-sheet-name").fill("E2E sheet");
    await page.getByTestId("editor-layout-sheet-name").press("Enter");
    await renamed;
    await expect(page.getByTestId("editor-layout-sheet").getByTestId("editor-layout-sheet-name")).toHaveValue("E2E sheet");

    // Add a second layout (K7a): a copy of this map's layout for the same course; it opens, indented under its course in the Maps list (K1).
    const courseEntry = page.locator(`[data-testid="editor-maps-entry"][data-key="course:${courseId}"]`);
    const nested = page.locator(`[data-testid="editor-maps-entry"][data-kind="sheet"][data-course="${courseId}"]`);
    await expect(courseEntry).toHaveAttribute("aria-current", "true");
    await expect(courseEntry).toHaveAttribute("data-sheet", String(sheetSeq));
    await expect(nested).toHaveCount(0);
    const state = page.getByTestId("editor-layout-state");
    const firstPaper = await state.getAttribute("data-paper");
    const added = waitForTrpc(page, "courseMap.addLayout");
    await page.getByTestId("editor-layout-add-layout").click();
    await added;
    await expect(scope).not.toHaveAttribute("data-sheet", String(sheetSeq));
    await expect(scope).toHaveAttribute("data-own", "true");
    await expect(nested).toHaveCount(1);
    await expect(nested).toHaveAttribute("aria-current", "true");
    const secondSeq = Number(await scope.getAttribute("data-sheet"));
    await expect(nested).toHaveAttribute("data-sheet", String(secondSeq));
    await expect(page.getByTestId("editor-layout-sheet-name")).toHaveValue(/ 2$/);
    await expect(state).toHaveAttribute("data-paper", firstPaper!);
    // No template or club section, no template name (K7a).
    for (const id of ["editor-layout-edit-template", "editor-layout-template-name", "editor-layout-club-toggle", "editor-layout-new-template", "editor-layout-add-sheet"]) {
      await expect(page.getByTestId(id)).toHaveCount(0);
    }

    // The second layout on another paper: its own write, the first map's paper unchanged.
    const turned = waitForTrpc(page, "courseMap.saveLayout");
    await page.getByTestId("editor-layout-paper-size").selectOption("A5");
    await turned;
    await expect(state).toHaveAttribute("data-paper", /^A5-/);

    // Export ▾ This sheet: one page, A5.
    await page.getByTestId("editor-export").click();
    const one = await PDFDocument.load(await readFile((await (await download(page, () => page.getByTestId("editor-export-sheet").click())).path())!));
    expect(one.getPageCount()).toBe(1);
    const size = one.getPages()[0].getSize();
    expect([size.width, size.height].map((pt) => Math.round((pt * 25.4) / 72)).sort((x, y) => x - y)).toEqual([148, 210]);

    // The Courses page lists both layouts of the course.
    await openTab(page, "Courses");
    await expect(cell).toHaveAttribute("data-layouts", "2");
    await expect(cell).toContainText("A5 · ");
    await expect(cell).toContainText("A4 · ");
    await page.goto(`/itest/course-editor?course=${courseId}&mode=layout&sheet=${secondSeq}`);
    await layoutReady(page);
    await expect(scope).toHaveAttribute("data-sheet", String(secondSeq));

    // Delete the second layout: back on the course's first, on its own paper.
    page.once("dialog", (d) => void d.accept());
    const deleted = waitForTrpc(page, "courseMap.delete");
    await page.getByTestId("editor-layout-delete-sheet").click();
    await deleted;
    await expect(scope).toHaveAttribute("data-sheet", String(sheetSeq));
    await expect(nested).toHaveCount(0);
    await expect(courseEntry).toHaveAttribute("aria-current", "true");
    await expect(state).toHaveAttribute("data-paper", firstPaper!);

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

  test("the Courses page's overview: no template field, the layouts, status, the PDFs", async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    await selectEvent(page);
    await openTab(page, "Courses");
    const ids = await courseIds(page);
    expect(ids.length).toBeGreaterThanOrEqual(3);
    const [, second, third] = ids;

    // Bulk edit has no Template field (K7a): a layout is not applied from here.
    for (const id of [second, third]) await rowOf(page, id).locator("td").first().locator("input[type=checkbox]").check();
    await expect(page.getByTestId("bulk-field-select")).toBeVisible();
    await expect(page.getByTestId("bulk-field-select").locator("option[value='template']")).toHaveCount(0);
    for (const id of [second, third]) await rowOf(page, id).locator("td").first().locator("input[type=checkbox]").uncheck();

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
    // Every course's layout is text (the export gave each its map).
    for (const id of ids) await expect(page.getByTestId(`course-layout-${id}`)).toHaveText(/^A\d · (Portrait|Landscape) · 1:\d+/);
  });

  // docs/course-layout.md §9 "On the Courses page" (slice K row K15a). Every course has a map (the test above).
  test("Load template…: a block in the page; what a load will write is said first; a second click sends one load onto the maps of all courses; a refusal; Add, then Replace", async ({ page }) => {
    test.setTimeout(240_000);
    page.setDefaultTimeout(15_000);
    type Obj = { id: string; kind: string };
    type Listed = { seq: number; name: string; kind: string; courseId: number | null; resolved: { document: { paper: string; orientation: string } } | null };
    type Shared = { id: number; scope: { courses: "all" | number[]; allControls?: true }; object: Obj };
    type Item = { ref: { source: "club" | "builtin"; id: string }; name: string; paper: string };
    const listed = async () => (await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((m) => m.kind === "course");
    const ownIds = async (seq: number) => (await trpcCall<{ layout: { objects: Obj[] } | null }>("courseMap.get", { seq }, false)).layout?.objects.map((o) => o.id) ?? null;
    const sharedList = () => trpcCall<Shared[]>("pageObject.list", undefined, false);
    const sweep = async () => {
      for (const item of await trpcCall<Item[]>("clubTemplate.list", undefined, false)) if (item.ref.source === "club" && item.name.startsWith("K15 ")) await cleanup("clubTemplate.remove", { ref: item.ref });
    };
    await sweep();
    try {
      // Every course map on A4 portrait but the last, which is on A4 landscape: the one a portrait template leaves
      // out. Each gets the built-in's objects as its own, so Replace has something to remove on every map.
      const before = await listed();
      expect(before.length).toBeGreaterThanOrEqual(3);
      const last = before[before.length - 1];
      for (const m of before) {
        await trpcCall("layout.loadTemplate", { template: { source: "builtin", id: `a4-${m === last ? "landscape" : "portrait"}` }, target: { map: m.seq }, mode: "add", changePaper: true });
      }
      const written = before.filter((m) => m !== last);
      const names = new Map((await listed()).map((m) => [m.seq, m.name]));
      const box = (id: string, x: number) => ({ id, anchor: "page", kind: "rectangle", x, y: 10, width: 40, height: 16, fillMode: "solid", fill: "#ff0000" });
      // A shared object of all courses from before the load: Add keeps it, Replace takes it off.
      const old = await trpcCall<Shared>("pageObject.create", { map: written[0].seq, object: box("k15-old", 20), scope: { courses: "all" } });
      const item = (await trpcCall<{ template: Item }>("clubTemplate.create", {
        name: `K15 load ${Date.now() % 1_000_000}`,
        template: { paper: "A4", orientation: "portrait", objects: [box("k15-box", 120), { id: "k15-line", anchor: "page", kind: "line", x1: 10, y1: 34, x2: 200, y2: 34, stroke: "#000000", strokeWidthMm: 0.5 }] },
      })).template;
      const ref = `club:${item.ref.id}`;
      const ownBefore = new Map<number, string[] | null>();
      for (const m of before) ownBefore.set(m.seq, await ownIds(m.seq));
      for (const m of before) expect(ownBefore.get(m.seq)!.length, `map ${m.seq} has objects of its own`).toBeGreaterThan(0);
      const ownCount = written.reduce((n, m) => n + ownBefore.get(m.seq)!.length, 0);

      const loads: unknown[] = [];
      page.on("request", (r) => {
        if (r.method() !== "POST" || !trpcProcedures(r.url()).includes("layout.loadTemplate")) return;
        const body = r.postDataJSON() as Record<string, unknown>;
        loads.push("0" in body ? body["0"] : body);
      });
      const listReads: string[] = [];
      page.on("request", (r) => { if (trpcProcedures(r.url()).includes("clubTemplate.list")) listReads.push(r.url()); });
      /** The reads of the lists the summary is made from, by procedure. */
      const summaryReads = { "courseMap.list": 0, "pageObject.list": 0, "course.list": 0 };
      page.on("request", (r) => {
        if (r.method() !== "GET") return;
        for (const proc of trpcProcedures(r.url())) if (proc in summaryReads) summaryReads[proc as keyof typeof summaryReads]++;
      });
      /** The reads of a map's page held until `release()`; `asked()`: how many are waiting. */
      const holdSheetReads = async () => {
        const pattern = /\/trpc\/[^?]*courseMap\.resolveSheet/;
        let letGo!: () => void;
        const gate = new Promise<void>((r) => { letGo = r; });
        const held: Promise<void>[] = [];
        await page.route(pattern, (route) => {
          const sent = gate.then(() => route.continue());
          held.push(sent);
          return sent;
        });
        return { asked: () => held.length, release: async () => { letGo(); await Promise.all(held); await page.unroute(pattern); } };
      };
      /**
       * *Edit layout* on a map this session has read before, with its read held: no page at all until the read (the
       * cached one was dropped), then the rows now stored. Back on the Courses page afterwards.
       */
      const readsAnew = async (open: () => Promise<void>, rows: () => Promise<number[]>, want: number[]) => {
        const reading = await holdSheetReads();
        await open();
        await expect(page.getByTestId("editor-page")).toBeVisible();
        await expect.poll(() => reading.asked()).toBeGreaterThan(0);
        await expect(page.getByTestId("editor-layout-state")).toHaveCount(0);
        await reading.release();
        await layoutReady(page);
        await expect.poll(rows, { timeout: 30_000 }).toEqual(want);
        await openTab(page, "Courses");
      };

      await selectEvent(page);
      await openTab(page, "Courses");
      // A map the load will write, read in Layout mode in this session before it: its page from before the load is cached.
      const edit = page.getByTestId(`edit-course-map-${written[0].seq}`);
      await edit.click();
      await layoutReady(page);
      const state = page.getByTestId("editor-layout-state");
      const rowsOnPage = async () => ((await state.getAttribute("data-shared-rows")) ?? "").split(",").filter(Boolean).map(Number).sort((x, y) => x - y);
      await expect.poll(rowsOnPage, { timeout: 30_000 }).toEqual([old.id]);
      await openTab(page, "Courses");

      const opener = page.getByTestId("courses-load-template");
      const block = page.getByTestId("courses-template-load");
      await expect(opener).toBeEnabled();
      await expect(opener).toHaveAttribute("aria-expanded", "false");
      await expect(block).toHaveCount(0);
      expect(listReads).toEqual([]);
      await opener.click();
      await expect(block).toBeVisible();
      await expect(opener).toHaveAttribute("aria-expanded", "true");
      // The keyboard goes into the block.
      await expect(page.getByTestId("courses-template-load-close")).toBeFocused();
      // In the page's flow, above the table: no dialog, nothing fixed or absolute over the page.
      await expect(page.locator("[role='dialog']")).toHaveCount(0);
      expect(await block.evaluate((el) => {
        const found: string[] = [];
        for (let at: Element | null = el; at && at !== document.body; at = at.parentElement) found.push(getComputedStyle(at).position);
        return found.filter((v) => v === "fixed" || v === "absolute");
      })).toEqual([]);
      expect((await block.boundingBox())!.y).toBeLessThan((await page.locator("div.overflow-x-auto table").boundingBox())!.y);

      // The papers the courses' maps are on first (the club's, then the built-ins); every other paper behind one closed disclosure.
      const card = (r: string) => page.locator(`[data-testid="courses-template-card"][data-ref="${r}"]`);
      const here = page.getByTestId("courses-templates-here");
      await expect(here.locator(card(ref))).toBeVisible();
      await expect(here.locator(card("builtin:a4-portrait"))).toBeVisible();
      await expect(here.locator(card("builtin:a4-landscape"))).toBeVisible();
      const other = page.getByTestId("courses-templates-other");
      await expect(other).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByTestId("courses-templates-other-list")).toHaveCount(0);
      expect(listReads.length).toBeGreaterThan(0);

      // Nothing is said and nothing can be sent before a card is picked.
      const picked = page.getByTestId("courses-template-picked");
      const all = page.getByTestId("courses-template-all");
      await expect(picked).toHaveAttribute("data-ref", "");
      await expect(all).toHaveCount(0);

      // The explanation is behind the info button.
      const info = page.getByTestId("courses-template-load-info");
      await expect(page.getByTestId("courses-template-load-info-text")).toHaveCount(0);
      await info.click();
      await expect(info).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByTestId("courses-template-load-info-text")).toContainText("cannot be undone");
      await info.click();
      await expect(page.getByTestId("courses-template-load-info-text")).toHaveCount(0);

      // A card of a paper no course map is on: it would write nothing, and its buttons are off.
      await other.click();
      const elsewhere = page.getByTestId("courses-templates-other-list").getByTestId("courses-template-card").first();
      await elsewhere.click();
      await expect(elsewhere).toHaveAttribute("aria-pressed", "true");
      await expect(all).toHaveAttribute("data-reading", "false");
      await expect(all).toHaveAttribute("data-writes", "");
      for (const b of await all.locator("button[data-armed]").all()) await expect(b).toBeDisabled();
      // The disclosure closed over the picked card: Escape unpicks and the keyboard goes to the close button.
      await other.click();
      await expect(page.getByTestId("courses-templates-other-list")).toHaveCount(0);
      await expect(picked).not.toHaveAttribute("data-ref", "");
      await page.keyboard.press("Escape");
      await expect(picked).toHaveAttribute("data-ref", "");
      await expect(page.getByTestId("courses-template-load-close")).toBeFocused();
      await expect(block).toBeVisible();

      // The club's card: the maps written (a count, the names behind a closed disclosure), the map left out by name
      // with its paper, what becomes shared, what Replace removes, and that it cannot be undone.
      // A second click on a picked card unpicks it.
      await card(ref).click();
      await expect(picked).toHaveAttribute("data-ref", ref);
      await card(ref).click();
      await expect(picked).toHaveAttribute("data-ref", "");
      await expect(all).toHaveCount(0);
      // As a card is picked the lists the summary is made from are read again.
      await expect(page.getByTestId("courses-template-pick-hint")).toBeVisible();
      const readsBefore = { ...summaryReads };
      await card(ref).click();
      await expect(card(ref)).toHaveAttribute("aria-pressed", "true");
      await expect(picked).toHaveAttribute("data-ref", ref);
      await expect(all).toHaveAttribute("data-reading", "false");
      for (const proc of Object.keys(summaryReads) as (keyof typeof summaryReads)[]) expect(summaryReads[proc], proc).toBeGreaterThan(readsBefore[proc]);
      await expect(all).toHaveAttribute("data-own", String(ownCount));
      await expect(page.getByTestId("courses-template-all-own")).toBeVisible();
      expect(((await all.getAttribute("data-writes")) ?? "").split(",").map(Number).sort((x, y) => x - y)).toEqual(written.map((m) => m.seq).sort((x, y) => x - y));
      await expect(all).toHaveAttribute("data-left", `${last.seq}:A4-landscape`);
      await expect(all).toHaveAttribute("data-makes", "2");
      await expect(all).toHaveAttribute("data-shared-deleted", "1");
      const maps = page.getByTestId("courses-template-all-maps");
      await expect(maps).toHaveText(new RegExp(`Loads onto ${written.length} course maps\\.`));
      await expect(maps).toHaveAttribute("aria-expanded", "false");
      await maps.click();
      await expect(page.getByTestId("courses-template-all-map-names").locator("li")).toHaveCount(written.length);
      await maps.click();
      await expect(page.getByTestId("courses-template-all-left")).toHaveText(`${names.get(last.seq)} is left out: it is on A4 · Landscape.`);
      await expect(all).toContainText("2 objects become shared by all courses.");
      await expect(page.getByTestId("courses-template-all-shared")).toContainText("Replace takes 1 shared object off the courses.");
      await expect(all).toContainText("This cannot be undone.");

      // The confirm is a second click on the same button, which keeps its box: a double-click arms and is not the
      // confirm, and nothing beside the button moves.
      const add = page.getByTestId("courses-template-all-add");
      const replace = page.getByTestId("courses-template-all-replace");
      await expect(page.getByTestId("courses-template-all-use")).toHaveCount(0);
      await expect(page.getByTestId("courses-template-all-back")).toHaveCount(0);
      const boxes = async () => [await add.boundingBox(), await replace.boundingBox()];
      const plain = await boxes();
      await add.dblclick();
      await expect(add).toHaveAttribute("data-armed", "true");
      // Both texts are laid out in the button; only the confirm's is shown now.
      await expect(add.getByText("Confirm: add")).toBeVisible();
      await expect(add.getByText("Add", { exact: true })).toBeHidden();
      await expect(replace.getByText("Replace", { exact: true })).toBeVisible();
      await expect(replace.getByText("Confirm: replace")).toBeHidden();
      expect(await boxes()).toEqual(plain);
      expect(loads).toEqual([]);
      // Escape takes back one thing at a time: the confirm, the card, the block. The keyboard goes back to the opener.
      await page.keyboard.press("Escape");
      await expect(add).toHaveAttribute("data-armed", "false");
      await expect(add.getByText("Add", { exact: true })).toBeVisible();
      await expect(add.getByText("Confirm: add")).toBeHidden();
      await expect(picked).toHaveAttribute("data-ref", ref);
      // A held Enter is one press: it arms, and its repeats are not the confirm.
      await add.focus();
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      await expect(add).toHaveAttribute("data-armed", "true");
      expect(loads).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(add).toHaveAttribute("data-armed", "false");
      await page.keyboard.press("Escape");
      await expect(picked).toHaveAttribute("data-ref", "");
      await expect(block).toBeVisible();
      // The card's buttons went with the pick: the keyboard is back on the card.
      await expect(card(ref)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(block).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect(opener).toHaveAttribute("aria-expanded", "false");
      expect(loads).toEqual([]);

      // Opened again: the club's library is read again.
      const reads = listReads.length;
      await opener.click();
      await expect(block).toBeVisible();
      await card(ref).click();
      await expect(all).toHaveAttribute("data-reading", "false");
      expect(listReads.length).toBeGreaterThan(reads);

      // Without the cloud (a venue box): refused in the server's words on the page's error line; the block and the
      // card stay, the confirm starts over, nothing is stored.
      const offline = await refuseAsOfflineBox(page, "layout.loadTemplate");
      const readsAtRefusal = listReads.length;
      await add.click();
      await add.click();
      await expect(page.getByTestId("course-maps-error")).toContainText("connectivity to the cloud");
      await page.unroute(offline);
      // The library is read again after a refusal: the template may be the thing that changed.
      await expect.poll(() => listReads.length).toBeGreaterThan(readsAtRefusal);
      await expect(block).toBeVisible();
      await expect(picked).toHaveAttribute("data-ref", ref);
      await expect(add).toHaveAttribute("data-armed", "false");
      await expect(all).toHaveAttribute("data-reading", "false");
      expect((await sharedList()).map((r) => r.id)).toEqual([old.id]);
      expect(loads).toHaveLength(1);
      // A refusal can stand for a load that went through (a timeout, a lost reply): the page read before it is not
      // shown again either. The visit also reads the map anew, so the load below starts with a cached page.
      await readsAnew(() => edit.click(), rowsOnPage, [old.id]);
      await opener.click();
      await card(ref).click();
      await expect(all).toHaveAttribute("data-reading", "false");
      loads.length = 0;

      // Add: one write, for all courses. The block closes; the page says what was done; the keyboard is on the opener.
      const loaded = waitForTrpc(page, "layout.loadTemplate");
      await add.click();
      await expect(add).toHaveAttribute("data-armed", "true");
      expect(loads).toEqual([]);
      await add.click();
      await loaded;
      const result = page.getByTestId("courses-template-result");
      await expect(result).toBeVisible();
      await expect(block).toHaveCount(0);
      await expect(opener).toBeFocused();
      expect(loads).toEqual([{ template: { source: "club", id: item.ref.id }, target: { courses: "all" }, mode: "add" }]);
      await expect(result).toHaveAttribute("data-maps", String(written.length));
      await expect(result).toHaveAttribute("data-skipped", `${last.seq}:paper`);
      await expect(result).toHaveAttribute("data-shared-made", "2");
      await expect(result).toHaveAttribute("data-shared-removed", "0");
      await expect(result).toContainText(item.name);
      await expect(result).toContainText(names.get(last.seq)!);
      await expect(page.getByTestId("course-maps-error")).toHaveCount(0);
      // Stored: the template's two objects are shared rows of all courses; every map's own objects are as they were.
      const afterAdd = await sharedList();
      expect(afterAdd.map((r) => r.id)).toContain(old.id);
      const made = afterAdd.filter((r) => r.id !== old.id);
      // The template's two objects, each with an id of its own.
      expect(made.map((r) => r.object.kind).sort()).toEqual(["line", "rectangle"]);
      for (const r of made) expect(r.scope).toEqual({ courses: "all" });
      for (const m of before) expect(await ownIds(m.seq), `map ${m.seq}`).toEqual(ownBefore.get(m.seq));

      // The line is the answer to one load: it goes when the block is opened again.
      await opener.click();
      await expect(block).toBeVisible();
      await expect(result).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(block).toHaveCount(0);
      await expect(result).toHaveCount(0);

      // The map read before the load is read anew in Layout mode, never shown as it was: with its read held there
      // is no page at all (the cached one from before the load was dropped), and then it draws the load's rows.
      await readsAnew(() => edit.click(), rowsOnPage, [old.id, ...made.map((r) => r.id)].sort((x, y) => x - y));

      // Replace: the written maps' own objects and the courses' shared objects on this paper go; the map on the
      // other paper keeps everything.
      loads.length = 0;
      await opener.click();
      await card(ref).click();
      await expect(all).toHaveAttribute("data-reading", "false");
      await expect(all).toHaveAttribute("data-shared-deleted", "3");
      const replaced = waitForTrpc(page, "layout.loadTemplate");
      await replace.click();
      await expect(replace).toHaveAttribute("data-armed", "true");
      await expect(replace.getByText("Confirm: replace")).toBeVisible();
      await replace.click();
      await replaced;
      await expect(result).toBeVisible();
      expect(loads).toEqual([{ template: { source: "club", id: item.ref.id }, target: { courses: "all" }, mode: "replace" }]);
      await expect(result).toHaveAttribute("data-shared-made", "2");
      await expect(result).toHaveAttribute("data-shared-removed", "3");
      const afterReplace = await sharedList();
      expect(afterReplace.map((r) => r.object.kind).sort()).toEqual(["line", "rectangle"]);
      expect(afterReplace.some((r) => afterAdd.some((o) => o.id === r.id))).toBe(false);
      for (const m of written) expect(await ownIds(m.seq), `map ${m.seq}`).toEqual([]);
      expect(await ownIds(last.seq)).toEqual(ownBefore.get(last.seq));
      // The line can be put away.
      await result.getByRole("button").click();
      await expect(result).toHaveCount(0);
    } finally {
      for (const row of await sharedList().catch(() => [])) await cleanup("pageObject.remove", { id: row.id });
      await sweep();
    }
  });

  // docs/course-layout.md §9 "On the Courses page" (slice K row K15b). After the test above every course map but
  // the last is on A4 portrait with no objects of its own, the last is on A4 landscape, and nothing is shared.
  test("Load template… onto the ticked courses: the switch, what the load will narrow, a tick changed takes the confirm back, one load with the ticked ids, the ticks cleared", async ({ page }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(15_000);
    type Obj = { id: string; kind: string };
    type Listed = { seq: number; name: string; kind: string; courseId: number | null; resolved: { document: { paper: string; orientation: string } } | null };
    type Shared = { id: number; scope: { courses: "all" | number[]; allControls?: true }; object: Obj };
    type Item = { ref: { source: "club" | "builtin"; id: string }; name: string; paper: string };
    const listed = async () => (await trpcCall<Listed[]>("courseMap.list", undefined, false)).filter((m) => m.kind === "course");
    const sharedList = () => trpcCall<Shared[]>("pageObject.list", undefined, false);
    const sweep = async () => {
      for (const item of await trpcCall<Item[]>("clubTemplate.list", undefined, false)) if (item.ref.source === "club" && item.name.startsWith("K15b ")) await cleanup("clubTemplate.remove", { ref: item.ref });
    };
    await sweep();
    try {
      const maps = await listed();
      const portrait = maps.filter((m) => m.resolved?.document.paper === "A4" && m.resolved.document.orientation === "portrait");
      const landscape = maps.filter((m) => m.resolved?.document.orientation === "landscape");
      expect(portrait.length).toBeGreaterThanOrEqual(2);
      expect(landscape).toHaveLength(1);
      const roots = (await trpcCall<{ id: number; parentCourseId: number | null }[]>("course.list", undefined, false)).filter((c) => c.parentCourseId === null).map((c) => c.id).sort((x, y) => x - y);
      // The course the load is for, one on the other paper, and the others, which keep what they draw.
      const mine = portrait[0].courseId!;
      const wide = landscape[0].courseId!;
      expect(mine).not.toBe(wide);
      const mineMaps = portrait.filter((m) => m.courseId === mine).map((m) => m.seq).sort((x, y) => x - y);
      const box = (id: string, x: number) => ({ id, anchor: "page", kind: "rectangle", x, y: 10, width: 40, height: 16, fillMode: "solid", fill: "#ff0000" });
      // Shared before the load: one object of all courses (Replace narrows it), one of this course alone (Replace deletes it).
      const forAll = await trpcCall<Shared>("pageObject.create", { map: portrait[0].seq, object: box("k15b-all", 20), scope: { courses: "all" } });
      const forMine = await trpcCall<Shared>("pageObject.create", { map: portrait[0].seq, object: box("k15b-mine", 70), scope: { courses: [mine] } });
      const item = (await trpcCall<{ template: Item }>("clubTemplate.create", {
        name: `K15b ticked ${Date.now() % 1_000_000}`,
        template: { paper: "A4", orientation: "portrait", objects: [box("k15b-box", 120), { id: "k15b-line", anchor: "page", kind: "line", x1: 10, y1: 34, x2: 200, y2: 34, stroke: "#000000", strokeWidthMm: 0.5 }] },
      })).template;
      const ref = `club:${item.ref.id}`;
      const loads: unknown[] = [];
      page.on("request", (r) => {
        if (r.method() !== "POST" || !trpcProcedures(r.url()).includes("layout.loadTemplate")) return;
        const body = r.postDataJSON() as Record<string, unknown>;
        loads.push("0" in body ? body["0"] : body);
      });

      await selectEvent(page);
      await openTab(page, "Courses");
      const tick = (id: number) => rowOf(page, id).locator("td").first().locator("input[type=checkbox]");
      const opener = page.getByTestId("courses-load-template");
      const block = page.getByTestId("courses-template-load");
      const onAll = page.getByTestId("courses-template-target-all");
      const onTicked = page.getByTestId("courses-template-target-ticked");
      const none = page.getByTestId("courses-template-target-none");
      const all = page.getByTestId("courses-template-all");
      const card = page.locator(`[data-testid="courses-template-card"][data-ref="${ref}"]`);
      const add = page.getByTestId("courses-template-all-add");
      const replace = page.getByTestId("courses-template-all-replace");

      // No course ticked: the block opens on all courses, and the ticked target is in place, off, with its reason.
      await opener.click();
      await expect(block).toBeVisible();
      await expect(page.getByTestId("courses-template-target")).toHaveAttribute("data-target", "all");
      await expect(onAll).toHaveAttribute("aria-checked", "true");
      await expect(onTicked).toHaveAttribute("aria-checked", "false");
      await expect(onTicked).toHaveAttribute("data-count", "0");
      await expect(onTicked).toBeDisabled();
      await expect(onTicked).toHaveAttribute("title", /Select courses/);
      await expect(onTicked).toHaveText("Selected courses (0)");
      await page.keyboard.press("Escape");
      await expect(block).toHaveCount(0);

      // Two courses ticked: the block opens on them.
      await tick(mine).check();
      await tick(wide).check();
      await opener.click();
      await expect(onTicked).toHaveAttribute("aria-checked", "true");
      await expect(onTicked).toHaveAttribute("data-count", "2");
      await expect(onAll).toHaveAttribute("aria-checked", "false");
      await expect(none).toHaveCount(0);
      await card.click();
      await expect(all).toHaveAttribute("data-reading", "false");
      // What the load will do: this course's maps, the other ticked course's map left out by its paper, a set for
      // the ticked courses, and under Replace one object narrowed (it was for all courses) and one removed.
      await expect(all).toHaveAttribute("data-target", [mine, wide].sort((x, y) => x - y).join(","));
      await expect(all).toHaveAttribute("data-writes", mineMaps.join(","));
      await expect(all).toHaveAttribute("data-left", `${landscape[0].seq}:A4-landscape`);
      await expect(all).toHaveAttribute("data-no-map", "");
      await expect(all).toHaveAttribute("data-makes", "2");
      await expect(all).toContainText("2 objects become shared by the selected courses.");
      await expect(all).toHaveAttribute("data-shared-narrowed", "1");
      await expect(all).toHaveAttribute("data-shared-from-all", "1");
      await expect(all).toHaveAttribute("data-shared-deleted", "1");
      await expect(page.getByTestId("courses-template-all-narrowed")).toHaveText(
        "Replace takes 1 shared object off the selected courses; the other courses keep it. 1 of them was for all courses: it will not reach a course added later.",
      );
      await expect(page.getByTestId("courses-template-all-shared")).toHaveText("Replace takes 1 shared object off the courses: no other course has it.");
      await expect(all).toContainText("This cannot be undone.");

      // A tick taken off while a button is armed takes the confirm back at once: the words it was for are gone.
      await replace.click();
      await expect(replace).toHaveAttribute("data-armed", "true");
      await tick(wide).uncheck();
      await expect(replace).toHaveAttribute("data-armed", "false");
      await expect(onTicked).toHaveAttribute("data-count", "1");
      await expect(all).toHaveAttribute("data-target", String(mine));
      await expect(all).toHaveAttribute("data-left", "");
      expect(loads).toEqual([]);

      // The switch takes the confirm back too, keeps the card, and the summary is the other load's.
      await add.click();
      await expect(add).toHaveAttribute("data-armed", "true");
      await onAll.click();
      await expect(add).toHaveAttribute("data-armed", "false");
      await expect(card).toHaveAttribute("aria-pressed", "true");
      await expect(all).toHaveAttribute("data-target", "all");
      await expect(all).toHaveAttribute("data-shared-narrowed", "0");
      await expect(all).toHaveAttribute("data-shared-deleted", "2");
      await expect(page.getByTestId("courses-template-all-narrowed")).toHaveCount(0);
      await expect(all).toContainText("2 objects become shared by all courses.");
      await onTicked.click();
      await expect(all).toHaveAttribute("data-target", String(mine));

      // The last tick taken off: the target stays, says that no course is ticked, and nothing can be sent.
      await tick(mine).uncheck();
      await expect(onTicked).toHaveAttribute("aria-checked", "true");
      await expect(onTicked).toHaveAttribute("data-count", "0");
      await expect(none).toBeVisible();
      await expect(all).toHaveAttribute("data-writes", "");
      await expect(add).toHaveCount(0);
      for (const b of await all.locator("button[data-armed]").all()) await expect(b).toBeDisabled();
      await tick(mine).check();
      await expect(none).toHaveCount(0);
      await expect(all).toHaveAttribute("data-writes", mineMaps.join(","));
      expect(loads).toEqual([]);

      // Replace, by a second click: one write with the ticked course's id. The block closes, the page says what
      // was done, and the ticks are taken off.
      const loaded = waitForTrpc(page, "layout.loadTemplate");
      await replace.click();
      await expect(replace).toHaveAttribute("data-armed", "true");
      await replace.click();
      await loaded;
      const result = page.getByTestId("courses-template-result");
      await expect(result).toBeVisible();
      await expect(block).toHaveCount(0);
      expect(loads).toEqual([{ template: { source: "club", id: item.ref.id }, target: { courses: [mine] }, mode: "replace" }]);
      await expect(result).toHaveAttribute("data-target", "ticked");
      await expect(result).toHaveAttribute("data-maps", String(mineMaps.length));
      await expect(result).toHaveAttribute("data-skipped", "");
      await expect(result).toHaveAttribute("data-shared-made", "2");
      await expect(result).toHaveAttribute("data-shared-narrowed", "1");
      await expect(result).toHaveAttribute("data-shared-removed", "1");
      await expect(result).toContainText("1 shared object was taken off the selected courses and stays on the others.");
      await expect(result).toContainText("1 shared object that no other course had was taken off the courses.");
      await expect(tick(mine)).not.toBeChecked();
      await expect(page.getByTestId("course-maps-error")).toHaveCount(0);

      // Stored: the object of all courses is for every other course now, the course's own shared object is gone,
      // and the template's two objects are shared by the ticked course alone.
      const after = await sharedList();
      expect(after.find((r) => r.id === forAll.id)?.scope).toEqual({ courses: roots.filter((id) => id !== mine) });
      expect(after.some((r) => r.id === forMine.id)).toBe(false);
      const made = after.filter((r) => r.id !== forAll.id);
      expect(made.map((r) => r.object.kind).sort()).toEqual(["line", "rectangle"]);
      for (const r of made) expect(r.scope).toEqual({ courses: [mine] });

      // Opened again with no tick: on all courses.
      await opener.click();
      await expect(onAll).toHaveAttribute("aria-checked", "true");
      await expect(onTicked).toBeDisabled();
      await page.keyboard.press("Escape");
    } finally {
      for (const row of await sharedList().catch(() => [])) await cleanup("pageObject.remove", { id: row.id });
      await sweep();
    }
  });
});

test.describe("auto templates (docs/course-layout.md §5–§7)", () => {
  test.beforeAll(seedBaseMap);
  // M5a stores Draft on the shared event mid-test: put High back even when an assertion failed in between.
  test.afterEach(async () => {
    const res = await fetch(`${API_BASE}/trpc/course.setPrintQuality`, {
      method: "POST",
      headers: { "x-competition-id": "itest", "x-forwarded-email": "e2e-admin@oxygen.test", "content-type": "application/json" },
      body: JSON.stringify({ quality: "high" }),
    });
    expect(res.ok, await res.clone().text()).toBe(true);
  });

  test("export a course that has no map yet", async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    await selectEvent(page);
    await openTab(page, "Courses");
    const [courseId, other] = await courseIds(page);
    await expect(page.getByTestId(`course-layout-${courseId}`)).toHaveAttribute("data-layouts", "0");

    // The course has no sheet: the export creates its first one.
    // G16: composed on the device (course-print.md §8.6) — the print job asked, maps.pdf not.
    const requests = apiRequests(page);
    const exported = await download(page, () => page.getByTestId(`export-course-${courseId}`).click());
    await expectA4Pages(exported, 1);
    expect(requests).toContain(`/api/maps/itest/print-job?courses=${courseId}`);
    expect(requests.filter((r) => r.includes("/maps.pdf"))).toEqual([]);
    const cell = page.getByTestId(`course-layout-${courseId}`);
    await expect(cell).toHaveAttribute("data-layouts", "1");
    await expect(cell).toHaveText(/^A4 · (Portrait|Landscape) · 1:\d+$/);
    const printed = await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}`);
    expect(printed.ok()).toBe(true);
    expect(printed.headers()["content-type"]).toContain("application/pdf");
    // G15: the print job of the same query (course-print.md §8.5) — a sheet per page, the pinned document by hash, maps.pdf's file name.
    const jobRes = await page.request.get(`/api/maps/itest/print-job?courses=${courseId}`);
    expect(jobRes.ok()).toBe(true);
    type Job = { version: number; document: { hash: string; patch: { version: string; patch: { ops: Record<string, unknown> } } | null }; sheets: { copies?: number }[]; mode: string; filename: string };
    const job = (await jobRes.json()) as Job;
    expect(job.version).toBe(14);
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
    // M2: a 1200 × 600 PNG placed at 25.4 × 12.7 mm (1200 dpi) prints at High's 600 dpi: 600 × 300.
    const bigId = (await trpc<{ id: number }>("graphics.upload", { name: "m2-big.png", fileDataBase64: solidPng(1200, 600, [0, 120, 200, 255]).toString("base64") })).id;
    // M3: a 900 × 600 photo with alpha placed at 100 × 66.7 mm (under 600 dpi, no box) prints as a JPEG with an /SMask at High.
    const photoId = (await trpc<{ id: number }>("graphics.upload", { name: "m3-photo.png", fileDataBase64: photoPng(900, 600).toString("base64") })).id;
    const sheets = (await (await page.request.get("/trpc/courseMap.list", { headers: { "x-competition-id": "itest" } })).json()) as { result: { data: { seq: number; courseId: number | null; kind: string; layout: Record<string, unknown> | null }[] } };
    const sheet = sheets.result.data.find((m) => m.kind === "course" && m.courseId === courseId)!;
    const sheetSeq = sheet.seq;
    // A made map has its own layout (K7b): its objects are saved with the whole layout.
    expect(sheet.layout).not.toBeNull();
    await trpc("courseMap.saveLayout", {
      id: sheetSeq,
      windowCenter: null,
      layout: {
        ...sheet.layout,
        objects: [
          { id: "g16-svg", anchor: "page", kind: "image", graphicId: svgId, x: 12, y: 12, width: 30, height: 15 },
          { id: "g16-png", anchor: "page", kind: "image", graphicId: pngId, x: 50, y: 12, width: 10, height: 10 },
          { id: "m2-big", anchor: "page", kind: "image", graphicId: bigId, x: 70, y: 12, width: 25.4, height: 12.7 },
          { id: "m3-photo", anchor: "page", kind: "image", graphicId: photoId, x: 12, y: 40, width: 100, height: 66.7 },
        ],
      },
    });
    requests.length = 0;
    const withLogos = await download(page, () => page.getByTestId(`export-course-${courseId}`).click());
    // M3: PNGs are asked at the job's quality; only the photo becomes a JPEG, so only its alpha is asked.
    expect(requests).toContain(`/api/maps/itest/graphics/${pngId}/print.png?quality=high`);
    expect(requests).toContain(`/api/maps/itest/graphics/${bigId}/print.png?w=600&h=300&quality=high`);
    expect(requests).toContain(`/api/maps/itest/graphics/${photoId}/print.png?quality=high`);
    expect(requests).toContain(`/api/maps/itest/graphics/${photoId}/print.png?alpha=1`);
    expect(requests.filter((r) => r.includes("alpha=1"))).toHaveLength(1);
    expect(requests.some((r) => new RegExp(`^/api/maps/itest/graphics/${svgId}/print\\.png\\?w=\\d+&h=\\d+$`).test(r))).toBe(true);
    expect(requests.filter((r) => r.includes("/maps.pdf"))).toEqual([]);
    const printedLogos = await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}`);
    expect(printedLogos.ok()).toBe(true);
    await expectSamePdf(withLogos, await printedLogos.body());
    expect(await imageSizes(await printedLogos.body())).toContain("600x300");
    expect(await imageSizes(await printedLogos.body())).not.toContain("1200x600");
    expect(await imageFilters(await printedLogos.body())).toContain("900x600 /DCTDecode /SMask");
    // M5a: the Courses page's export menu shows the event's quality (High by default); Draft is stored for the
    // event, survives a reload, and the device's next export follows it: the job carries it, no `quality=` asked.
    const menu = async () => {
      await page.getByTestId("course-export-menu").click();
      await expect(page.getByTestId("course-export-settings")).toBeVisible();
    };
    await menu();
    await expect(page.getByTestId("course-export-quality-high")).toBeChecked();
    await expect(page.getByTestId("course-export-flatten")).not.toBeChecked();
    const draftSaved = waitForTrpc(page, "course.setPrintQuality");
    await page.getByTestId("course-export-quality-draft").check();
    await draftSaved;
    await expect(page.getByTestId("course-export-quality-draft")).toBeChecked();
    await page.reload();
    await menu();
    await expect(page.getByTestId("course-export-quality-draft")).toBeChecked();
    await page.keyboard.press("Escape");
    expect(((await (await page.request.get(`/api/maps/itest/print-job?courses=${courseId}`)).json()) as { quality: string }).quality).toBe("draft");
    requests.length = 0;
    const drafted = await download(page, () => page.getByTestId(`export-course-${courseId}`).click());
    expect(requests).toContain(`/api/maps/itest/print-job?courses=${courseId}`);
    expect(requests.filter((r) => r.includes("/maps.pdf") || r.startsWith("/api/maps/itest/print-job?") && r.includes("quality"))).toEqual([]);
    expect(requests).toContain(`/api/maps/itest/graphics/${bigId}/print.png?w=300&h=150&quality=draft`);
    expect(await imageSizes(await readFile((await drafted.path())!))).toContain("300x150");
    await menu();
    const highSaved = waitForTrpc(page, "course.setPrintQuality");
    await page.getByTestId("course-export-quality-high").check();
    await highSaved;
    await page.keyboard.press("Escape");
    const original = await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}&quality=original`);
    expect(original.ok()).toBe(true);
    expect(await imageSizes(await original.body())).toContain("1200x600");
    expect((await imageFilters(await original.body())).some((f) => f.includes("/DCTDecode"))).toBe(false);
    // M4: the photo on Multiply over the whole sheet; `flatten=1` prints the page as one JPEG of the whole page
    // (A4 at High's 600 dpi), unflagged it stays the photo with its alpha over the vector map.
    const size = (await PDFDocument.load(await original.body())).getPage(0).getSize();
    const [pw, ph] = [(size.width * 25.4) / 72, (size.height * 25.4) / 72];
    const saveObjects = (objects: unknown[]) => trpc("courseMap.saveLayout", { id: sheetSeq, windowCenter: null, layout: { ...sheet.layout, objects } });
    await saveObjects([{ id: "m4-art", anchor: "page", kind: "image", graphicId: photoId, x: 0, y: 0, width: pw, height: ph, blend: "multiply" }]);
    const flat = await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}&flatten=1`);
    expect(flat.ok(), await flat.text().catch(() => "")).toBe(true);
    expect(await imageFilters(await flat.body())).toEqual([`${Math.round((pw / 25.4) * 600)}x${Math.round((ph / 25.4) * 600)} /DCTDecode`]);
    expect(await imageFilters(await (await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}`)).body())).toEqual(["900x600 /DCTDecode /SMask"]);
    const badFlatten = await page.request.get(`/api/maps/itest/maps.pdf?courses=${courseId}&flatten=yes`);
    expect(badFlatten.status()).toBe(400);
    // M5a: *Flatten transparency* ticked in the Courses page's menu: the course's row button asks the server's
    // maps.pdf with `flatten=1` (no print job: only the server flattens) and gets the one page-size JPEG.
    await menu();
    await page.getByTestId("course-export-flatten").check();
    await page.keyboard.press("Escape");
    requests.length = 0;
    const flatExport = await download(page, () => page.getByTestId(`export-course-${courseId}`).click());
    expect(requests).toContain(`/api/maps/itest/maps.pdf?courses=${courseId}&flatten=1`);
    expect(requests.filter((r) => r.includes("/print-job"))).toEqual([]);
    expect(await imageFilters(await readFile((await flatExport.path())!))).toEqual([`${Math.round((pw / 25.4) * 600)}x${Math.round((ph / 25.4) * 600)} /DCTDecode`]);
    // The tick is the page's only: a reload starts without it.
    await page.reload();
    await menu();
    await expect(page.getByTestId("course-export-flatten")).not.toBeChecked();
    await page.keyboard.press("Escape");
    await saveObjects([
      { id: "g16-svg", anchor: "page", kind: "image", graphicId: svgId, x: 12, y: 12, width: 30, height: 15 },
      { id: "g16-png", anchor: "page", kind: "image", graphicId: pngId, x: 50, y: 12, width: 10, height: 10 },
      { id: "m2-big", anchor: "page", kind: "image", graphicId: bigId, x: 70, y: 12, width: 25.4, height: 12.7 },
      { id: "m3-photo", anchor: "page", kind: "image", graphicId: photoId, x: 12, y: 40, width: 100, height: 66.7 },
    ]);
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

    // Layout mode shows the map's own paper and scale; no template badge or name (K7a).
    await rowOf(page, courseId).locator("[data-testid^='edit-course-map-']").click();
    await layoutReady(page);
    await expect(page.getByTestId("editor-layout-state")).toHaveAttribute("data-paper", /^A4-(portrait|landscape)$/, { timeout: 30_000 });
    await expect(page.getByTestId("editor-layout-paper-size")).toHaveValue("A4");
    await expect(page.getByTestId("editor-layout-template-badge")).toHaveCount(0);
    await expect(page.getByTestId("editor-layout-edit-template")).toHaveCount(0);
    // M5a: Export ▾ carries the same settings: the event's quality, and a Flatten tick that sends the menu's
    // map exports to the server's maps.pdf with `flatten=1`.
    await page.getByTestId("editor-export").click();
    await expect(page.getByTestId("editor-export-quality-high")).toBeChecked();
    await page.getByTestId("editor-export-flatten").check();
    await expect(page.getByTestId("editor-export-course")).toBeVisible();
    requests.length = 0;
    await download(page, () => page.getByTestId("editor-export-course").click());
    expect(requests).toContain(`/api/maps/itest/maps.pdf?courses=${courseId}&flatten=1`);
    expect(requests.filter((r) => r.includes("/print-job"))).toEqual([]);

    // A course without a sheet in Layout mode: Create sheet makes its first one (autoSheets { courseId }) and shows it.
    await page.goto(`/itest/course-editor?mode=layout&course=${other}`);
    await expect(page.getByTestId("editor-layout-no-sheet")).toBeVisible({ timeout: 30_000 });
    const created = waitForTrpc(page, "layout.autoSheets");
    await page.getByTestId("editor-layout-create-sheet").click();
    await created;
    await expect(page.getByTestId("editor-layout-scope")).toHaveAttribute("data-sheet", /^\d+$/, { timeout: 30_000 });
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
    const sheets = (await (await page.request.get("/trpc/courseMap.list", { headers: { "x-competition-id": "itest" } })).json()) as { result: { data: { seq: number; courseId: number | null; kind: string; layout: Record<string, unknown> | null }[] } };
    const sheet = sheets.result.data.find((m) => m.kind === "course" && m.courseId === courseId)!;
    const sheetSeq = sheet.seq;
    // A made map has its own layout (K7b): its objects are saved with the whole layout.
    expect(sheet.layout).not.toBeNull();
    await trpc("courseMap.saveLayout", {
      id: sheetSeq,
      windowCenter: null,
      layout: {
        ...sheet.layout,
        objects: [
          { id: "g17-svg", anchor: "page", kind: "image", graphicId: svgId, x: 12, y: 12, width: 30, height: 15 },
          { id: "g17-png", anchor: "page", kind: "image", graphicId: pngId, x: 50, y: 12, width: 10, height: 10 },
        ],
      },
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
    // The PNG once, as the event's quality asks it; not again unboxed (the canvas reads any stored copy, user 2026-12-16).
    expect(stored).toContain(`/api/maps/itest/graphics/${pngId}/print.png?quality=high`);
    expect(stored).not.toContain(`/api/maps/itest/graphics/${pngId}/print.png`);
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

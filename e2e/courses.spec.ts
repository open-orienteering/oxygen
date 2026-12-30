import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { reseed } from "./helpers/reseed";
import { uploadEventMap } from "./helpers/map-upload";
import { analysePdf } from "./helpers/editor";
import { waitForTrpc } from "./helpers/trpc";

test.beforeAll(reseed);

async function selectCompetition(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByText("My example tävling").click();
  await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible({
    timeout: 10000,
  });
}

async function clickTab(page: import("@playwright/test").Page, name: string) {
  const mainTab = page.locator("nav[aria-label='Tabs']").getByRole("link", { name, exact: true });
  if (await mainTab.isVisible()) {
    await mainTab.click();
  } else {
    await page.getByTestId("more-menu-button").click();
    await page.getByTestId("more-menu-content").getByRole("link", { name, exact: true }).click();
  }
}

test.describe("Courses Page", () => {
  // docs/course-layout.md §9 "On the Courses page" (K15a): the seeded event has no map, so no course map has a layout.
  test("Load template… is in the toolbar and off, with the reason, while no course has a map with a layout", async ({ page }) => {
    await selectCompetition(page);
    // The maps are read before the opener is looked at: the reason is not the one of a list still on its way.
    const mapsRead = waitForTrpc(page, "courseMap.list");
    await clickTab(page, "Courses");
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });
    await mapsRead;
    await expect(page.locator("[data-testid^='course-print-status-'][data-status='noMap']")).toHaveCount(3);
    const opener = page.getByTestId("courses-load-template");
    await expect(opener).toBeVisible();
    await expect(opener).toBeDisabled();
    await expect(opener).toHaveAttribute("title", "No course has a map with a layout yet. Make one with an export, or with Create sheet in Layout mode.");
    await expect(opener).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("courses-template-load")).toHaveCount(0);
  });

  test("lists courses, expands details, and deep-links", async ({ page }) => {
    await selectCompetition(page);
    await clickTab(page, "Courses");
    expect(page.url()).toContain("/courses");

    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole("cell", { name: "Bana 1" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Bana 2" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Bana 3" })).toBeVisible();

    await page.getByRole("cell", { name: "Bana 2" }).click();

    await expect(page.getByText("Used by Classes")).toBeVisible({ timeout: 5000 });
    await expect(page.getByText("Öppen 2")).toBeVisible();
    await expect(page.locator("label", { hasText: "Name" })).toBeVisible();
    await expect(page.locator("label", { hasText: "Controls" })).toBeVisible();
    await expect(page.getByText("Control Sequence")).toBeVisible();
    expect(page.url()).toContain("course=2");

    await page.goto("/itest/courses?course=2");
    await expect(page.getByText("Used by Classes")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("Öppen 2")).toBeVisible();
  });

  test("should create and then delete a course", async ({ page }) => {
    await selectCompetition(page);
    await clickTab(page, "Courses");
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });

    await page.getByRole("button", { name: "New Course" }).click();
    await expect(
      page.getByRole("heading", { name: "New Course" }),
    ).toBeVisible({ timeout: 3000 });

    await page.getByPlaceholder("e.g. Bana 4").fill("Test Bana");
    await page.getByPlaceholder("e.g. 5200").fill("4500");
    await page.getByPlaceholder("e.g. 67;39;78;53;44;50;").fill("34;50;67;");
    await page.getByRole("button", { name: "Create" }).click();

    await expect(page.getByRole("cell", { name: "Test Bana" })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText("4 courses")).toBeVisible({ timeout: 5000 });

    const search = page.getByPlaceholder("Search name, control code...");
    await search.fill("Test Bana");
    await search.press("Enter");
    await expect(page.getByText("1 course")).toBeVisible({ timeout: 5000 });
    page.on("dialog", (dialog) => dialog.accept());
    await page.getByTitle("Remove course").click();

    await expect(page.getByText("No courses found")).toBeVisible({ timeout: 5000 });
    await page.getByLabel("Clear all filters").click();
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 5000 });
  });

  test("an edit from a stale copy is refused, reloaded and named (version conflict)", async ({ page }) => {
    // docs/course-layer.md §7 "Legacy editor": the page sends the course's
    // version token; another client wrote first, so the server answers
    // CONFLICT and the page reloads the course and says so.
    const headers = { "x-competition-id": "itest" };
    const mine = `E2E Conflict ${Date.now()}`;
    const created = await page.request.post("/trpc/course.create", { headers, data: { name: mine } });
    expect(created.ok()).toBe(true);
    const courseId = (await created.json()).result.data.id as number;

    await selectCompetition(page);
    await clickTab(page, "Courses");
    const row = page.getByRole("row").filter({ hasText: mine });
    await expect(row).toBeVisible({ timeout: 10000 });
    await row.getByRole("cell", { name: mine }).click();
    const nameInput = page.getByTestId("course-detail-name");
    await expect(nameInput).toHaveValue(mine, { timeout: 5000 });

    // Hold this page's 5 s change poll, so the other client's write stays
    // unseen until this page edits (otherwise the poll may refresh the token
    // first and there is nothing to conflict with).
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const isPoll = (url: URL) => url.pathname.includes("competition.counterState");
    await page.route(isPoll, async (route) => {
      await held;
      await route.continue();
    });

    const theirs = `${mine} (theirs)`;
    const other = await page.request.post("/trpc/course.update", { headers, data: { id: courseId, name: theirs } });
    expect(other.ok()).toBe(true);

    await nameInput.fill(`${mine} (mine)`);
    await nameInput.press("Tab");
    await expect(page.getByTestId("course-changed-elsewhere")).toHaveText("Changed elsewhere — reloaded", {
      timeout: 10000,
    });
    release();
    await page.unroute(isPoll);

    // The server kept the other write; the page shows it.
    await expect(nameInput).toHaveValue(theirs, { timeout: 10000 });
    await expect(page.getByRole("cell", { name: theirs, exact: true })).toBeVisible();

    const removed = await page.request.post("/trpc/course.delete", { headers, data: { id: courseId } });
    expect(removed.ok()).toBe(true);
  });

  test("the overview follows a course and its map made outside (course-layer.md §7 \"Presence and live refresh\")", async ({ page }) => {
    const headers = { "x-competition-id": "itest" };
    const post = async (path: string, data: unknown) => {
      const res = await page.request.post(`/trpc/${path}`, { headers, data });
      expect(res.ok(), await res.text()).toBe(true);
      return (await res.json()).result.data as Record<string, number>;
    };
    await selectCompetition(page);
    await clickTab(page, "Courses");
    await expect(page.getByRole("table").first()).toBeVisible({ timeout: 10000 });
    const name = `E2E Outside ${Date.now()}`;
    const { id } = await post("course.create", { name });
    let seq: number | null = null;
    try {
      await expect(page.getByRole("cell", { name, exact: true })).toBeVisible({ timeout: 15000 });
      const layout = page.getByTestId(`course-layout-${id}`);
      await expect(layout).not.toHaveText(/1:\d+/);
      seq = (await post("courseMap.create", { kind: "course", courseId: id, overrides: {}, objects: [], name: "Outside" })).seq;
      await expect(layout).toHaveText(/^A\d · (Portrait|Landscape) · 1:\d+/, { timeout: 15000 });
      await post("courseMap.delete", { id: seq });
      seq = null;
      await expect(layout).not.toHaveText(/1:\d+/, { timeout: 15000 });
    } finally {
      if (seq !== null) await page.request.post("/trpc/courseMap.delete", { headers, data: { id: seq } });
      await page.request.post("/trpc/course.delete", { headers, data: { id } });
    }
  });

  test("climb: a typed climb is the course's and says so; emptying the field hands it back (course-elevation.md §6)", async ({ page }) => {
    const headers = { "x-competition-id": "itest" };
    const mine = `E2E Climb ${Date.now()}`;
    const created = await page.request.post("/trpc/course.create", { headers, data: { name: mine } });
    expect(created.ok()).toBe(true);
    const courseId = (await created.json()).result.data.id as number;
    const stored = async () => {
      const res = await page.request.get(`/trpc/course.detail?input=${encodeURIComponent(JSON.stringify({ id: courseId }))}`, { headers });
      const d = (await res.json()).result.data as { climb: number; climbSource: string | null };
      return `${d.climb}/${d.climbSource}`;
    };
    try {
      await selectCompetition(page);
      await clickTab(page, "Courses");
      const row = page.getByRole("row").filter({ hasText: mine });
      await expect(row).toBeVisible({ timeout: 10000 });
      await row.getByRole("cell", { name: mine }).click();
      const climb = page.getByTestId("course-detail-climb");
      // No climb yet: an empty field, no line about it.
      await expect(climb).toHaveValue("", { timeout: 5000 });
      await expect(page.getByTestId("course-detail-climb-hint")).toHaveCount(0);

      await climb.fill("85");
      await climb.blur();
      await expect.poll(stored, { timeout: 10000 }).toBe("85/manual");
      await expect(climb).toHaveValue("85");
      await expect(climb).toHaveAttribute("data-source", "manual");
      await expect(page.getByTestId("course-detail-climb-hint")).toContainText("Clear the field");

      await climb.fill("");
      await climb.blur();
      await expect.poll(stored, { timeout: 10000 }).toBe("0/null");
      await expect(climb).toHaveValue("");
      await expect(page.getByTestId("course-detail-climb-hint")).toHaveCount(0);
    } finally {
      await page.request.post("/trpc/course.delete", { headers, data: { id: courseId } });
    }
  });

  test("climb: a computed climb is shown as the field's placeholder with its origin (course-elevation.md §6)", async ({ page }) => {
    const headers = { "x-competition-id": "itest" };
    const mine = `E2E Computed climb ${Date.now()}`;
    const created = await page.request.post("/trpc/course.create", { headers, data: { name: mine } });
    expect(created.ok()).toBe(true);
    const courseId = (await created.json()).result.data.id as number;
    // The itest map stores no height field: the detail is answered as the server states a computed climb.
    await page.route(/\/trpc\/[^?]*course\.detail/, async (route) => {
      const res = await route.fetch();
      const procs = decodeURIComponent(new URL(route.request().url()).pathname.replace(/^.*\/trpc\//, "")).split(",");
      const body = (await res.json()) as unknown;
      const arr = (Array.isArray(body) ? body : [body]) as { result?: { data?: { id?: number; climb?: number; climbSource?: string | null } } }[];
      procs.forEach((proc, i) => {
        const d = arr[i]?.result?.data;
        if (proc === "course.detail" && d && d.id === courseId && !d.climb) Object.assign(d, { climb: 95, climbSource: "computed" });
      });
      await route.fulfill({ response: res, json: Array.isArray(body) ? arr : arr[0] });
    });
    try {
      await selectCompetition(page);
      await clickTab(page, "Courses");
      const row = page.getByRole("row").filter({ hasText: mine });
      await expect(row).toBeVisible({ timeout: 10000 });
      await row.getByRole("cell", { name: mine }).click();
      const climb = page.getByTestId("course-detail-climb");
      await expect(climb).toHaveAttribute("data-source", "computed", { timeout: 5000 });
      await expect(climb).toHaveValue("");
      await expect(climb).toHaveAttribute("placeholder", "95");
      await expect(page.getByTestId("course-detail-climb-hint")).toContainText("Climb 95 m, computed");
      // Typing a value states another: it is stored as the course's typed climb.
      await climb.fill("120");
      await climb.blur();
      await expect(climb).toHaveAttribute("data-source", "manual", { timeout: 10000 });
      await expect(climb).toHaveValue("120");
    } finally {
      await page.request.post("/trpc/course.delete", { headers, data: { id: courseId } });
    }
  });

  test("a course with variations lists its variants under it, read-only (course-layer.md §12)", async ({ page }) => {
    const headers = { "x-competition-id": "itest" };
    const post = async (path: string, data: unknown) => {
      const res = await page.request.post(`/trpc/${path}`, { headers, data });
      expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
      return (await res.json()).result.data;
    };
    const codes = [181, 182, 183, 184];
    const controls: number[] = [];
    for (const [i, code] of codes.entries()) {
      controls.push((await post("control.create", { codes: String(code), xpos: 20 + i * 10, ypos: 20 })).id as number);
    }
    const name = `E2E Fork ${Date.now()}`;
    const root = (await post("course.create", { name })).id as number;
    await post("course.setStructure", {
      courseId: root,
      structure: {
        version: 1,
        id: "fork",
        orderMode: "ordered",
        items: [
          { siteId: 181 },
          { kind: "variation", id: "g", alternatives: [{ label: "A", items: [{ siteId: 182 }] }, { label: "B", items: [{ siteId: 183 }] }] },
          { siteId: 184 },
        ],
      },
    });

    try {
      await selectCompetition(page);
      await clickTab(page, "Courses");
      // The heading counts roots only: the seed's three and this one.
      await expect(page.getByText("4 courses")).toBeVisible({ timeout: 10000 });
      await expect(page.getByTestId(`course-variant-count-${root}`)).toHaveText("2 variants");
      const variantRows = page.locator('[data-testid^="course-variant-row-"]');
      await expect(variantRows).toHaveCount(2);
      await expect(variantRows.nth(0)).toContainText(`${name} A`);
      await expect(variantRows.nth(1)).toContainText(`${name} B`);
      await expect(variantRows.nth(1).getByTestId("course-variant-key")).toHaveText("B");
      // Nested right under the root's row, with no checkbox and no actions.
      const rootRow = page.getByRole("row").filter({ hasText: name }).first();
      await expect(rootRow.locator("xpath=following-sibling::tr[1]")).toHaveAttribute("data-testid", /course-variant-row-/);
      // One action, its map on the root's sheet (F8); the root row prints all variations.
      await expect(variantRows.nth(0).locator("input, button, a")).toHaveCount(1);
      const variantB = variantRows.nth(1).locator('[data-testid^="export-variant-"]');
      await expect(variantB).toHaveAttribute("title", "Variant B map (PDF)");
      // G16: the device asks the print job of maps.pdf's query (course-print.md §8.6); either route carries the selection.
      const printB = page.waitForRequest((r) => /\/(maps\.pdf|print-job)\?/.test(r.url()) && decodeURIComponent(r.url()).includes(`?variants=${root}:B`));
      await variantB.click();
      await printB;
      const printAll = page.waitForRequest((r) => /\/(maps\.pdf|print-job)\?/.test(r.url()) && r.url().includes(`?allVariations=${root}`));
      await page.getByTestId(`export-all-variations-${root}`).click();
      await printAll;
      // The seed has no base map: the route's answer shows on the error line.
      await expect(page.getByTestId("course-maps-error")).toBeVisible({ timeout: 15000 });
      // The root's own sequence is its structure's: read-only here.
      await rootRow.getByRole("cell", { name }).click();
      await expect(page.getByTestId("course-variations-hint")).toBeVisible({ timeout: 5000 });
      await expect(page.getByTestId("course-detail-controls")).toBeDisabled();
      await expect(page.getByTestId("course-order-mode")).toBeDisabled();
      await expect(rootRow).toHaveAttribute("aria-expanded", "true");

      // A variant's row expands like the root's (F17): same ?course= param, one open
      // row, its own sequence read-only; the root's detail closes.
      const variantSeq = Number((await variantRows.nth(1).getAttribute("data-testid"))!.replace("course-variant-row-", ""));
      await variantRows.nth(1).getByText(`${name} B`).click();
      await expect(page).toHaveURL(new RegExp(`course=${variantSeq}(&|$)`));
      await expect(variantRows.nth(1)).toHaveAttribute("aria-expanded", "true");
      await expect(rootRow).toHaveAttribute("aria-expanded", "false");
      await expect(variantRows.nth(0)).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByTestId("course-detail-controls")).toHaveValue("181;183;184");
      await expect(page.getByTestId("course-detail-controls")).toBeDisabled();
      await expect(page.getByTestId("course-detail-name")).toBeDisabled();
      await expect(page.getByTestId("course-variant-hint")).toBeVisible();
      await expect(page.getByTestId("course-variations-hint")).toHaveCount(0);
      await expect(page.getByTestId("course-order-mode")).toHaveCount(0);
      await expect(variantRows.nth(1).locator("input, button, a")).toHaveCount(1);
      // Deep link: the variant's detail reopens from the URL.
      await page.goto(`/itest/courses?course=${variantSeq}`);
      await expect(page.getByTestId("course-detail-controls")).toHaveValue("181;183;184", { timeout: 10000 });
      await expect(variantRows.nth(1)).toHaveAttribute("aria-expanded", "true");
      // Clicking it again closes it.
      await variantRows.nth(1).getByText(`${name} B`).click();
      await expect(page.getByTestId("course-detail-controls")).toHaveCount(0);
    } finally {
      await post("course.delete", { id: root });
      for (const id of controls) await post("control.delete", { id });
    }
    await page.reload();
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid^="course-variant-row-"]')).toHaveCount(0);
  });

  test("should create a free-order course with badge and persisted mode", async ({
    page,
  }) => {
    // Seed itest controls are unplaced (0,0), so IOF export drops
    // CourseControl rows (and thus randomOrder). XML randomOrder is covered
    // by unit + integration tests against placed controls.
    await selectCompetition(page);
    await clickTab(page, "Courses");
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });

    await page.getByRole("button", { name: "New Course" }).click();
    await page.getByPlaceholder("e.g. Bana 4").fill("E2E Free Order");
    await page.getByTestId("create-order-mode").selectOption("free_order");
    await page.getByPlaceholder("e.g. 67;39;78;53;44;50;").fill("34;50;");
    await page.getByRole("button", { name: "Create" }).click();

    const freeRow = page.getByRole("row").filter({ hasText: "E2E Free Order" });
    await expect(freeRow).toBeVisible({ timeout: 5000 });
    await expect(freeRow.getByTestId("course-free-order-badge")).toBeVisible();

    await freeRow.getByRole("cell", { name: "E2E Free Order" }).click();
    await expect(page.getByTestId("course-order-mode")).toHaveValue(
      "free_order",
      { timeout: 5000 },
    );

    page.on("dialog", (dialog) => dialog.accept());
    await freeRow.getByTitle("Remove course").click();
    await expect(page.getByRole("cell", { name: "E2E Free Order" })).toHaveCount(
      0,
      { timeout: 5000 },
    );
  });

  test("should bulk-update maps across many selected courses", async ({ page }) => {
    await selectCompetition(page);
    await clickTab(page, "Courses");
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });

    // Select two rows by their row checkboxes. The checkboxes themselves are
    // unlabeled (by design — see controls.spec.ts for the same pattern), so
    // we find them via the row they live in.
    const bana1Row = page.getByRole("row").filter({ hasText: "Bana 1" });
    const bana2Row = page.getByRole("row").filter({ hasText: "Bana 2" });
    const bana3Row = page.getByRole("row").filter({ hasText: "Bana 3" });
    await bana1Row.getByRole("checkbox").check();
    await bana2Row.getByRole("checkbox").check();

    // Floating bulk bar appears with the right count ("2 selected")
    await expect(page.getByText("selected").first()).toBeVisible();
    await expect(page.getByText("2", { exact: true })).toBeVisible();

    // Field is already "Maps" by default — type a new value and apply
    page.on("dialog", (d) => d.accept()); // confirm() popup
    await page.getByTestId("bulk-value-input").fill("7");
    await page.getByRole("button", { name: "Apply" }).click();

    // The two edited rows reflect the new value; the untouched row does not
    await expect(bana1Row.getByRole("cell", { name: "7", exact: true })).toBeVisible({ timeout: 5000 });
    await expect(bana2Row.getByRole("cell", { name: "7", exact: true })).toBeVisible({ timeout: 5000 });
    await expect(bana3Row.getByRole("cell", { name: "7", exact: true })).not.toBeVisible();

    // Applying clears the selection, which hides the bar again
    await expect(page.getByRole("button", { name: "Apply" })).not.toBeVisible();

    // Revert to 1 map so later tests / screenshots aren't polluted by this run
    await bana1Row.getByRole("checkbox").check();
    await bana2Row.getByRole("checkbox").check();
    await page.getByTestId("bulk-value-input").fill("1");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(bana1Row.getByRole("cell", { name: "1", exact: true })).toBeVisible({ timeout: 5000 });
  });

  test("should export all courses as IOF 3.0 CourseData XML", async ({ page }) => {
    await selectCompetition(page);
    await clickTab(page, "Courses");
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });

    await page.getByTestId("course-export-menu").click();
    const link = page.getByTestId("course-export-link");
    await expect(link).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      link.click(),
    ]);
    expect(download.suggestedFilename()).toBe("itest-courses.xml");

    const path = await download.path();
    expect(path).toBeTruthy();
    const xml = readFileSync(path!, "utf-8");
    expect(xml).toContain("<CourseData");
    expect(xml).toContain('iofVersion="3.0"');
    expect(xml).toContain("<Name>Bana 1</Name>");
    // The seed assigns classes to courses, so assignments come along.
    expect(xml).toContain("<ClassCourseAssignment>");
    expect(xml).toContain("<CourseName>Bana 2</CourseName>");
  });

  test("Export → Description sheets…: the dialog with every class that has a course, one page per class (course-print.md §6.4)", async ({ page }) => {
    await selectCompetition(page);
    await clickTab(page, "Courses");
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });

    await page.getByTestId("course-export-menu").click();
    await page.getByTestId("course-export-descriptions").click();
    const dialog = page.getByTestId("editor-descriptions-dialog");
    await expect(dialog).toBeVisible();
    const boxes = dialog.locator('input[type="checkbox"]');
    await expect(boxes.first()).toBeChecked();
    const classes = await boxes.count();
    expect(classes).toBeGreaterThan(0);
    await dialog.getByTestId("editor-descriptions-copies-fill").check();

    const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByTestId("editor-descriptions-download").click()]);
    expect(download.suggestedFilename()).toBe("itest_descriptions.pdf");
    const pdf = await analysePdf(readFileSync((await download.path())!));
    expect(pdf.pages).toBe(classes);
    await expect(dialog).toHaveCount(0);
  });

  test("should export all courses as Purple Pen .ppen", async ({ page }) => {
    await selectCompetition(page);
    await clickTab(page, "Courses");
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });

    await page.getByTestId("course-export-menu").click();
    const link = page.getByTestId("course-export-ppen");
    await expect(link).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      link.click(),
    ]);
    expect(download.suggestedFilename()).toBe("itest-courses.ppen");

    const path = await download.path();
    expect(path).toBeTruthy();
    const xml = readFileSync(path!, "utf-8");
    expect(xml).toContain("<course-scribe-event>");
    expect(xml).toContain("<title>My example tävling</title>");
    // Seed controls may be unplaced (0,0); courses with no placed
    // sites are omitted. Placement + sequences are covered by the
    // API integration suite.
    expect(xml).toContain('scale="');
  });

  test("should import courses from OCAD OCD file (Replace-all default; toggle off to append)", async ({ page }) => {
    await selectCompetition(page);
    await clickTab(page, "Courses");
    await expect(page.getByText("3 courses")).toBeVisible({ timeout: 10000 });

    await page.getByRole("button", { name: "Import courses" }).click();
    await expect(page.getByText("Import Courses (IOF XML, Purple Pen, or OCAD)")).toBeVisible();

    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Browse files" }).click();
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles("e2e/test.ocd");

    const errorMsg = page.locator(".text-red-700");
    await Promise.race([
      expect(page.getByText("Courses and Class Assignments")).toBeVisible({ timeout: 20000 }),
      expect(errorMsg).toBeVisible({ timeout: 20000 }).then(async () => {
        throw new Error("Preview failed: " + (await errorMsg.innerText()));
      }),
    ]);

    // test.ocd has no class-assignment records, so the preview falls
    // back to suggesting classes from course names: the banner explains
    // this, and every course row gets a mapping dropdown (course name
    // appears in both the Name and XML Class columns).
    await expect(page.getByTestId("course-import-fallback-banner")).toBeVisible();
    await expect(page.getByRole("cell", { name: "A", exact: true })).toHaveCount(2);
    // Unmatched fallback rows get a usable dropdown defaulting to Skip
    // (before the fallback these courses had no dropdown at all).
    await expect(page.getByRole("button", { name: "— Skip —" }).first()).toBeVisible();
    // Course "E" substring-matches the seed class "Öppen 1" (normalized
    // "öppen1" contains "e"): the guess is marked but never pre-selected,
    // so the seed class keeps Bana 1 (course-layer.md §6.4).
    await expect(page.getByRole("row", { name: /^E / }).getByRole("button", { name: "— Skip —", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Öppen 1" })).not.toBeVisible();

    // Merge is the default, so this import adds to the seed data (3 + 5 = 8)
    // and the consequence list says nothing is removed. Wiping the seed
    // courses here would break later spec files that depend on Bana 2 —
    // the destructive path is covered in course-import-safety.spec.ts.
    await expect(page.getByTestId("course-import-mode-merge")).toBeChecked();
    await expect(page.getByTestId("course-import-consequence-coursesAdded")).toContainText("Adds 5 courses");
    await expect(page.getByTestId("course-import-consequence-coursesRemoved")).toHaveCount(0);

    await page.getByRole("button", { name: "Import 5 courses" }).click();
    await expect(page.getByText("Import Complete")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("5 courses created")).toBeVisible();

    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByText("8 courses")).toBeVisible({ timeout: 5000 });
  });

  test("should import courses from a Purple Pen .ppen file", async ({ page }) => {
    await selectCompetition(page);
    await clickTab(page, "Courses");
    // Runs after the OCD append import in this suite (3 seed + 5 OCD).
    await expect(page.getByText("8 courses")).toBeVisible({ timeout: 10000 });

    await page.getByRole("button", { name: "Import courses" }).click();
    await expect(
      page.getByText("Import Courses (IOF XML, Purple Pen, or OCAD)"),
    ).toBeVisible();

    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Browse files" }).click();
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles("e2e/fixtures/ppen-import.ppen");

    const errorMsg = page.locator(".text-red-700");
    await Promise.race([
      expect(page.getByText("Courses and Class Assignments")).toBeVisible({
        timeout: 20000,
      }),
      expect(errorMsg)
        .toBeVisible({ timeout: 20000 })
        .then(async () => {
          throw new Error("Preview failed: " + (await errorMsg.innerText()));
        }),
    ]);

    await expect(page.getByRole("cell", { name: "E2E Ppen", exact: true }).first()).toBeVisible();

    await expect(page.getByTestId("course-import-mode-merge")).toBeChecked();
    await page.getByRole("button", { name: "Import 1 course" }).click();
    await expect(page.getByText("Import Complete")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("1 courses created")).toBeVisible();

    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByText("9 courses")).toBeVisible({ timeout: 5000 });
    await expect(page.getByText("E2E Ppen")).toBeVisible();
  });

  test("should warn and skip positions when a .ppen belongs to another map", async ({
    page,
  }) => {
    // The map upload waits for the map's import, so this one needs room.
    test.setTimeout(120_000);
    await selectCompetition(page);
    await clickTab(page, "Courses");
    await expect(page.getByText("9 courses")).toBeVisible({ timeout: 10000 });

    // Purple Pen coordinates only mean something against a map, so the
    // event needs one before the alignment check can say anything.
    await uploadEventMap(page);
    await expect(page.getByTestId("map-viewer")).toBeVisible({ timeout: 60000 });

    await page.getByRole("button", { name: "Import courses" }).click();
    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Browse files" }).click();
    await (await fileChooserPromise).setFiles("e2e/fixtures/ppen-other-map.ppen");

    await expect(page.getByTestId("course-import-map-mismatch-banner")).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByTestId("course-import-map-mismatch-banner")).toContainText(
      "annan-karta.ocd",
    );
    // Dropping the unusable positions is the default for a mismatch.
    await expect(page.getByTestId("course-import-skip-positions")).toBeChecked();

    await page.getByRole("button", { name: "Import 1 course" }).click();
    await expect(page.getByText("Import Complete")).toBeVisible({ timeout: 15000 });
    await expect(
      page.getByTestId("course-import-skipped-positions-note"),
    ).toBeVisible();

    await page.getByRole("button", { name: "Done" }).click();
    // The count needs a course.list refetch after the import. With the map
    // just uploaded, a loaded run answers queries in 3–5 s, and the
    // counter poll (useExternalChanges, every 5 s) can cancel and restart
    // that refetch once — 5 s was not enough (docs/bugfixes/e2e-kiosk-and-editor-flakes.md).
    await expect(page.getByText("10 courses")).toBeVisible({ timeout: 15000 });
  });
});

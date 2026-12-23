/**
 * Restore points on the Event page (docs/system/restore-points.md §6): made by hand, compared, gone back to; another
 * open tab says so and shows it; refused once a card has been read. What a point holds is tested in the API.
 */
import { expect, test, type Page } from "@playwright/test";
import { reseed } from "./helpers/reseed";
import { nameIdOf, selectCompetition, trpcCall } from "./helpers/editor";
import { desktopOnly, rootCourses } from "./helpers/course-editor-spec";

test.beforeAll(reseed);

const points = (page: Page) => page.getByTestId("restore-point");

async function openSection(page: Page): Promise<void> {
  await page.goto(`/${nameIdOf(page)}/event`);
  await expect(page.getByTestId("restore-points")).toBeVisible({ timeout: 30_000 });
}

test.describe("Restore points", () => {
  desktopOnly();

  test("made by hand, compared and gone back to; another tab says so and shows it; the state before it is there to go back to", async ({ page, context }) => {
    await selectCompetition(page);
    await openSection(page);
    await page.getByRole("textbox", { name: "Name (optional)" }).fill("Before Sunday");
    await page.getByRole("button", { name: "Make a restore point" }).click();
    await expect(points(page)).toHaveCount(1);
    await expect(points(page)).toContainText("Before Sunday");
    await expect(points(page)).toContainText("Made by hand");

    const other = await context.newPage();
    await other.goto(`/${nameIdOf(page)}/courses`);
    const [course] = await rootCourses();
    const row = other.getByRole("row").filter({ hasText: course.name });
    await expect(row.first()).toBeVisible({ timeout: 30_000 });
    await trpcCall("course.delete", { id: course.id });
    await expect(row).toHaveCount(0, { timeout: 15_000 });

    await page.getByRole("button", { name: "Compare…" }).click();
    const comparison = page.getByTestId("restore-point-comparison");
    await expect(comparison.locator('[data-kind="courses"] [data-way="back"]')).toContainText(course.name);
    // Somebody changes something more while the comparison is open.
    await trpcCall("course.create", { name: "Late course", controlIds: [] });
    await comparison.getByRole("button", { name: /^Go back to/ }).click();
    await expect(comparison.getByRole("alert")).toContainText("changed while you were looking");
    await expect(comparison.locator('[data-kind="courses"] [data-way="away"]')).toContainText("Late course");
    await comparison.getByRole("button", { name: /^Go back to/ }).click();

    await expect(points(page)).toHaveCount(2);
    await expect(points(page).first()).toContainText("Before going back");
    await expect(page.getByTestId("restored-banner")).toBeVisible({ timeout: 15_000 });
    await expect(other.getByTestId("restored-banner")).toBeVisible({ timeout: 15_000 });
    await expect(row.first()).toBeVisible({ timeout: 15_000 });
    await other.getByTestId("restored-banner").getByRole("button", { name: "OK" }).click();
    await expect(other.getByTestId("restored-banner")).toHaveCount(0);
    // It is said once, not to who opens the event afterwards.
    await other.reload();
    await expect(row.first()).toBeVisible({ timeout: 30_000 });
    await expect(other.getByTestId("restored-banner")).toHaveCount(0);
    await other.close();

    await points(page).last().getByRole("button", { name: "Compare…" }).click();
    await expect(comparison).toContainText("Nothing has changed since this point.");
    await expect(comparison.getByRole("button")).toHaveCount(0);
  });

  test("says why it cannot be gone back to once a card has been read, in Swedish too", async ({ page }) => {
    await selectCompetition(page);
    await trpcCall("restorePoint.create", { label: "Before the race" });
    await trpcCall("course.create", { name: "Another late course", controlIds: [] });
    await trpcCall("cardReadout.storeReadout", { cardNo: 7_654_321, punches: [] });
    await openSection(page);
    await points(page).filter({ hasText: "Before the race" }).getByRole("button", { name: "Compare…" }).click();
    const blocked = page.getByTestId("restore-point-blocked");
    await expect(blocked).toHaveAttribute("data-reason", "race");
    await expect(blocked).toContainText("cards have been read");
    await expect(page.getByRole("button", { name: /^Go back to/ })).toHaveCount(0);

    await page.evaluate(() => localStorage.setItem("oxygen-lang", "sv"));
    await page.reload();
    await expect(page.getByRole("heading", { name: "Återställningspunkter" })).toBeVisible({ timeout: 30_000 });
  });
});

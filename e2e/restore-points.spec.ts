/**
 * Restore points on the Event page (docs/system/restore-points.md §6): made by hand, compared, gone back to; another
 * open tab says so and shows it; refused once a card has been read. What a point holds is tested in the API.
 */
import { expect, test, type Page } from "@playwright/test";
import { reseed } from "./helpers/reseed";
import { cleanup, nameIdOf, selectCompetition, trpcCall } from "./helpers/editor";
import { desktopOnly, rootCourses } from "./helpers/course-editor-spec";
import { waitForTrpc } from "./helpers/trpc";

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
    // It is for who had the event open, not for who opens it afterwards, whatever this browser kept from the last visit.
    await other.goto("/");
    const [undo] = await trpcCall<{ id: string }[]>("restorePoint.list", undefined, false);
    await trpcCall("restorePoint.restore", { id: undo.id });
    const polled = waitForTrpc(other, "competition.counterState");
    await other.goto(`/${nameIdOf(page)}/courses`);
    await polled;
    await expect(other.getByRole("row").filter({ hasText: "Late course" }).first()).toBeVisible({ timeout: 30_000 });
    await expect(row).toHaveCount(0);
    await expect(other.getByTestId("restored-banner")).toHaveCount(0);
    await other.close();

    await expect(points(page)).toHaveCount(3, { timeout: 15_000 });
    await points(page).nth(1).getByRole("button", { name: "Compare…" }).click();
    await expect(comparison).toContainText("Nothing has changed since this point.");
    await expect(comparison.getByRole("button")).toHaveCount(0);
  });

  test("a course setter compares, but only an event admin goes back; it fits a phone", async ({ page }) => {
    await selectCompetition(page);
    await trpcCall("restorePoint.create", { label: "Setter" });
    await trpcCall("course.create", { name: "A course with a rather long name for a phone", controlIds: [] });
    const setter = "restore-points-setter@oxygen.test";
    await cleanup("users.invite", { email: setter }); // it may be there from an earlier run
    const roles = await trpcCall<{ id: string; capabilities: string[] }[]>("permission.groups", undefined, false);
    const role = roles.find((g) => g.capabilities.includes("courses.edit") && !g.capabilities.includes("event.manage"))!;
    await trpcCall("permission.grant", { groupId: role.id, userEmail: setter });
    await page.setExtraHTTPHeaders({ "x-forwarded-email": setter });
    await page.setViewportSize({ width: 390, height: 844 });
    await openSection(page);
    await points(page).filter({ hasText: "Setter" }).getByRole("button", { name: "Compare…" }).click();
    const comparison = page.getByTestId("restore-point-comparison");
    await expect(comparison).toContainText("Only an event admin can go back");
    await expect(comparison.getByRole("button")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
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

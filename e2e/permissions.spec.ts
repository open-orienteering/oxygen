import { test, expect, type Browser, type Page } from "@playwright/test";
import { uploadEventMap } from "./helpers/map-upload";
import { trpcProcedures } from "./helpers/trpc";

async function inviteUser(page: Page, email: string) {
  await page.goto("/settings?tab=users");
  await expect(page.getByTestId("users-admin-panel")).toBeVisible({ timeout: 15000 });
  const emailInput = page.getByTestId("invite-email");
  await emailInput.fill(email);
  await page.getByTestId("invite-submit").click();
  // onSuccess clears the controlled input before invalidating the user list.
  // Waiting for that explicit mutation-complete signal avoids racing the
  // list refresh on busy full-suite shards.
  await expect(emailInput).toHaveValue("", { timeout: 15000 });
  await expect(page.getByText(email)).toBeVisible({ timeout: 20000 });
}

async function grantRole(page: Page, email: string, roleName: string) {
  await expect(page.getByTestId("permissions-panel")).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("grant-role").locator("option", { hasText: roleName })).toHaveCount(1, {
    timeout: 15000,
  });
  await page.getByTestId("grant-subject-user").click();
  await page.getByTestId("grant-email").fill(email);
  await page.getByTestId("grant-role").selectOption({ label: roleName });
  await page.getByTestId("grant-submit").click();
  await expect(page.getByTestId(`revoke-${email}`)).toBeVisible({ timeout: 10000 });
}

test.describe("event permissions", () => {
  const stamp = Date.now();
  const setterEmail = `setter-${stamp}@oxygen.test`;
  const memberEmail = `member-${stamp}@oxygen.test`;
  const eventName = `E2E Perm ${stamp}`;
  let nameId = "";
  let kioskHref = "";

  test.beforeAll(async ({ browser }: { browser: Browser }) => {
    // The map upload below waits for the document import.
    test.setTimeout(120_000);
    const page = await browser.newPage();
    await inviteUser(page, setterEmail);
    await inviteUser(page, memberEmail);

    await page.goto("/");
    await page.getByRole("button", { name: /New Event/ }).click();
    await page.getByPlaceholder(/Klubbmästerskap/).fill(eventName);
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible({
      timeout: 15000,
    });
    nameId = new URL(page.url()).pathname.split("/").filter(Boolean)[0];
    // A map, so the course editor draws a pinned document
    // (docs/course-editor.md §1).
    await uploadEventMap(page);
    await expect(page.getByTestId("map-viewer").first()).toBeVisible({ timeout: 60000 });

    await page.goto(`/${nameId}/event`);
    await grantRole(page, setterEmail, "Course setter");
    await grantRole(page, memberEmail, "Member");

    await page.goto("/itest/event");
    await grantRole(page, setterEmail, "Course setter");
    await expect(page.getByTestId("permissions-panel")).toBeVisible({ timeout: 15000 });
    await page.getByTestId("regenerate-kiosk-key").click();
    await expect(page.getByTestId("kiosk-url")).toBeVisible({ timeout: 10000 });
    kioskHref = (await page.getByTestId("kiosk-url").innerText()).trim();
    await page.close();
  });

  test("member pre-race sees the course embargo, not the courses; classes stay available", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-email": memberEmail },
    });
    const page = await ctx.newPage();
    await page.goto(`/${nameId}`);
    await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible({
      timeout: 15000,
    });
    const tabNav = page.locator("nav[aria-label='Tabs']");
    await expect(tabNav.getByRole("link", { name: "Classes" })).toBeVisible();
    // The Courses tab stays: it lists the course names and says when the
    // layout opens (the day after the race). Layout tabs stay hidden.
    await expect(tabNav.getByRole("link", { name: "Course Editor" })).toHaveCount(0);
    await expect(tabNav.getByRole("link", { name: "Controls" })).toHaveCount(0);

    await page.goto(`/${nameId}/courses`);
    await expect(page.getByTestId("courses-embargo-pane")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("courses-embargo-date")).toContainText("day after the race");
    // A member does not manage the event, so no self-grant.
    await expect(page.getByTestId("courses-self-grant")).toHaveCount(0);
    await ctx.close();
  });

  test("course setter can open the course editor", async ({ browser }) => {
    const ctx = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-email": setterEmail },
    });
    const page = await ctx.newPage();
    await page.goto(`/${nameId}/course-editor`);
    await expect(page.getByTestId("editor-page")).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByTestId("editor-tool-rail")).toBeVisible();
    await ctx.close();
  });

  test("member sees courses on a completed event", async ({ browser }) => {
    const ctx = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-email": memberEmail },
    });
    const page = await ctx.newPage();
    await page.goto("/itest");
    await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible({
      timeout: 15000,
    });
    await expect(
      page.locator("nav[aria-label='Tabs']").getByRole("link", { name: "Courses" }),
    ).toBeVisible();
    await ctx.close();
  });

  test("kiosk without a key shows an error; with ?k= it idles", async ({
    browser,
  }) => {
    const anon = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-email": "" },
    });
    const denied = await anon.newPage();
    await denied.goto("/itest/kiosk");
    await expect(denied.getByTestId("kiosk-key-required")).toBeVisible({
      timeout: 15000,
    });
    await denied.close();

    const path = new URL(kioskHref).pathname + new URL(kioskHref).search;
    const kiosk = await anon.newPage();
    const requested = new Set<string>();
    kiosk.on("request", (req) => {
      for (const procedure of trpcProcedures(req.url())) requested.add(procedure);
    });
    await kiosk.goto(path);
    await expect(kiosk.getByText("Insert your SI card")).toBeVisible({
      timeout: 15000,
    });
    // The station prefetch ran (it asks for the control list) but not for the
    // runner directory dump: that needs race.operate, which a kiosk key lacks.
    await expect.poll(() => requested.has("control.list"), { timeout: 15000 }).toBe(true);
    expect(requested.has("eventor.runnerDbDump")).toBe(false);
    await anon.close();
  });

  test("selector shows a manager badge on events the admin can manage", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByText(eventName)).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("event-manager-badge").first()).toBeVisible();
  });

  test("delete button only appears on events the user can manage", async ({
    browser,
    page,
  }) => {
    await page.goto("/");
    const adminRow = page.locator("li", { hasText: eventName });
    await expect(adminRow).toBeVisible({ timeout: 15000 });
    await expect(adminRow.getByTestId("event-delete")).toHaveCount(1);

    const ctx = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-email": memberEmail },
    });
    const memberPage = await ctx.newPage();
    await memberPage.goto("/");
    const memberRow = memberPage.locator("li", { hasText: eventName });
    await expect(memberRow).toBeVisible({ timeout: 15000 });
    await expect(memberRow.getByTestId("event-delete")).toHaveCount(0);
    await ctx.close();
  });

  test("settings hub: admin-only tabs are hidden from members", async ({
    browser,
    page,
  }) => {
    await page.goto("/settings");
    await expect(page.getByTestId("library-tab-users")).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByTestId("library-tab-maintenance")).toBeVisible();

    const ctx = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-email": memberEmail },
    });
    const memberPage = await ctx.newPage();
    await memberPage.goto("/settings?tab=users");
    await expect(memberPage.getByTestId("library-tab-maps")).toBeVisible({
      timeout: 15000,
    });
    await expect(memberPage.getByTestId("library-tab-users")).toHaveCount(0);
    await expect(memberPage.getByTestId("library-tab-maintenance")).toHaveCount(0);
    // A deep link to an admin tab falls back to Maps rather than 404-ing.
    await expect(memberPage.getByTestId("library-dropzone")).toBeVisible();
    await ctx.close();
  });

  test("settings hub: legacy library and users URLs redirect", async ({ page }) => {
    await page.goto("/library");
    await expect(page).toHaveURL(/\/settings$/, { timeout: 15000 });
    await page.goto("/admin/users");
    await expect(page).toHaveURL(/\/settings\?tab=users$/, { timeout: 15000 });
    await expect(page.getByTestId("users-admin-panel")).toBeVisible();
  });

  test("club group can invite and add an unknown email inline", async ({ page }) => {
    const email = `inline-group-${stamp}@oxygen.test`;
    const groupName = `E2E Inline ${stamp}`;

    await page.goto("/settings");
    await page.getByTestId("library-tab-groups").click();
    await page.getByTestId("group-create-name").fill(groupName);
    await page.getByTestId("group-create-submit").click();
    await page.getByTestId(`group-expand-${groupName}`).click();
    await expect(page.getByText(/Members must be invited users/)).toBeVisible();

    await page.getByTestId("group-member-email").fill(email);
    await page.getByTestId("group-member-add").click();
    const inviteAndAdd = page.getByTestId("group-invite-and-add");
    await expect(inviteAndAdd).toBeVisible({ timeout: 10000 });
    await inviteAndAdd.click();
    await expect(page.getByTestId(`group-member-remove-${email}`)).toBeVisible({
      timeout: 10000,
    });
  });

  test("club group: define in library, grant a role, member gets access", async ({
    page,
    browser,
  }) => {
    const groupUserEmail = `grouped-${stamp}@oxygen.test`;
    const groupName = `E2E Crew ${stamp}`;
    await inviteUser(page, groupUserEmail);

    // Define the group in the club library and add the member.
    await page.goto("/settings");
    await page.getByTestId("library-tab-groups").click();
    await expect(page.getByTestId("group-create-form")).toBeVisible({
      timeout: 15000,
    });
    await page.getByTestId("group-create-name").fill(groupName);
    await page.getByTestId("group-create-submit").click();
    await expect(page.getByTestId(`group-card-${groupName}`)).toBeVisible({
      timeout: 10000,
    });
    await page.getByTestId(`group-expand-${groupName}`).click();
    await page.getByTestId("group-member-email").fill(groupUserEmail);
    await page.getByTestId("group-member-add").click();
    await expect(
      page.getByTestId(`group-member-remove-${groupUserEmail}`),
    ).toBeVisible({ timeout: 10000 });

    // Grant the group a role on the event.
    await page.goto(`/${nameId}/event`);
    await expect(page.getByTestId("permissions-panel")).toBeVisible({
      timeout: 15000,
    });
    await page.getByTestId("grant-subject-group").click();
    await page
      .getByTestId("grant-club-group")
      .selectOption({ label: `${groupName} (1)` });
    await page.getByTestId("grant-role").selectOption({ label: "Course setter" });
    await page.getByTestId("grant-submit").click();
    await expect(page.getByTestId(`revoke-${groupName}`)).toBeVisible({
      timeout: 10000,
    });

    // The member gets the role through the group.
    const ctx = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-email": groupUserEmail },
    });
    const memberPage = await ctx.newPage();
    await memberPage.goto(`/${nameId}/course-editor`);
    await expect(memberPage.getByTestId("editor-page")).toBeVisible({
      timeout: 15000,
    });
    await ctx.close();
  });
});

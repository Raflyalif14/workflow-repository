import { expect, test } from "@playwright/test";

test.describe("WorkflowHub core navigation smoke flow", () => {
  test("signs in and verifies Dashboard, Projects, Project Detail, Documents, and Calendar", async ({ page }) => {
    const email = process.env.E2E_EMAIL?.trim();
    const password = process.env.E2E_PASSWORD;

    test.skip(
      !email || !password,
      "Set E2E_EMAIL and E2E_PASSWORD environment variables to run the authenticated E2E smoke test."
    );

    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];

    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text());
      }
    });

    // 1. Sign in at /login
    await page.goto("/login");
    await expect(page.getByLabel(/^Email$/i)).toBeVisible();
    await page.getByLabel(/^Email$/i).fill(email!);
    await page.getByLabel(/^(Password|Kata sandi)$/i).fill(password!);
    await page.getByRole("button", { name: /^(Sign in|Masuk)$/i }).click();

    // 2. Verify Dashboard (/) loads cleanly
    await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
    await expect(page.locator("main h1")).toBeVisible();
    await expect(page.locator("#next-task-heading")).toBeVisible();
    await expect(page.locator("#project-delivery-heading")).toBeVisible();
    await expect(page.locator("#delivery-health-heading")).toBeVisible();
    await expect(page.locator("#recent-activity-heading")).toBeVisible();

    // 3. Navigate to /projects and open the first project detail page
    await page.locator('aside nav a[href="/projects"]:visible').click();
    await expect(page).toHaveURL(/\/projects$/, { timeout: 20_000 });
    await expect(page.locator("main h1")).toBeVisible();

    const firstProjectLink = page
      .locator('main a[href^="/projects/"]:not([href="/projects/new"])')
      .first();
    await expect(firstProjectLink).toBeVisible();
    await firstProjectLink.click();

    // 4. Verify Project Detail (/projects/[id]) key sections render
    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]+$/i, { timeout: 20_000 });
    await expect(page.locator("main h1")).toBeVisible();
    await expect(page.locator("#project-phase-panel")).toBeVisible();
    await expect(page.getByRole("tablist", { name: "Project Sections" })).toBeVisible();
    await expect(page.locator("#tab-stages")).toBeVisible();
    await expect(page.locator("#tabpanel-stages")).toBeVisible();

    // 5. Navigate to /documents and verify clean render
    await page.locator('aside nav a[href="/documents"]:visible').click();
    await expect(page).toHaveURL(/\/documents$/, { timeout: 20_000 });
    await expect(page.locator("main h1")).toBeVisible();
    await expect(page.locator("#repository-tab-ALL")).toBeVisible();
    await expect(page.locator('main [role="alert"]')).toHaveCount(0);

    // 6. Navigate to /calendar and verify clean render
    await page.locator('aside nav a[href="/calendar"]:visible').click();
    await expect(page).toHaveURL(/\/calendar$/, { timeout: 20_000 });
    await expect(page.locator("main h1")).toContainText(/Calendar|Kalender/i);
    await expect(page.getByTestId("calendar-agenda")).toBeVisible();
    await expect(page.locator('main [role="alert"]')).toHaveCount(0);

    expect(pageErrors, "Uncaught page errors during core E2E flow").toEqual([]);
    expect(consoleErrors, "Console errors during core E2E flow").toEqual([]);
  });
});

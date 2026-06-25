import { test, expect } from "@playwright/test";

test.describe("dashboard end-to-end", () => {
  test("empty state shows hero, clicking opens modal", async ({ page }) => {
    await page.goto("/");

    // Empty state hero is visible
    await expect(page.locator(".empty-state h2")).toHaveText("Add your first widget");

    // Click the hero icon → modal opens
    await page.locator(".hero-icon").click();
    await expect(page.locator(".modal")).toBeVisible();
    await expect(page.locator(".modal textarea")).toBeVisible();
  });

  test("submitting a prompt creates a widget in the grid", async ({ page }) => {
    await page.goto("/");

    // Open modal via hero
    await page.locator(".hero-icon").click();

    // Type a prompt and submit
    await page.locator(".modal textarea").fill("Show me the weather in Berlin");
    await page.locator(".modal .btn-primary").click();

    // Modal closes
    await expect(page.locator(".modal")).toHaveCount(0);

    // Header appears (we're no longer in empty state)
    await expect(page.locator(".header h1")).toHaveText("My Dashboard");

    // A widget card with an <ai-widget-*> appears in the grid
    const widget = page.locator(".widget-card > *").first();
    await expect(widget).toBeAttached({ timeout: 10_000 });

    // The widget's shadow DOM renders non-empty content
    const cardVisible = await widget.evaluate((el) => {
      const root = (el as Element).shadowRoot;
      return root !== null && root.children.length > 0;
    });
    expect(cardVisible).toBe(true);
  });

  test("adding a second widget shows both in the grid", async ({ page }) => {
    await page.goto("/");

    // Count existing widgets before starting
    const initialCount = await page.locator(".widget-card > *").count();

    // Open the modal via whichever trigger is available (hero when empty, header button otherwise)
    const heroIcon = page.locator(".hero-icon");
    const headerBtn = page.locator(".header .btn-primary");
    if (await heroIcon.isVisible()) {
      await heroIcon.click();
    } else {
      await headerBtn.click();
    }
    await page.locator(".modal textarea").fill("Weather widget");
    await page.locator(".modal .btn-primary").click();
    await expect(page.locator(".widget-card > *")).toHaveCount(initialCount + 1);

    // Second widget via header button
    await page.locator(".header .btn-primary").click();
    await page.locator(".modal textarea").fill("Stocks widget");
    await page.locator(".modal .btn-primary").click();

    await expect(page.locator(".widget-card > *")).toHaveCount(initialCount + 2);
  });

  test("empty prompt does not submit (button disabled)", async ({ page }) => {
    await page.goto("/");
    // Open the modal via whichever trigger is available
    const heroIcon = page.locator(".hero-icon");
    const headerBtn = page.locator(".header .btn-primary");
    if (await heroIcon.isVisible()) {
      await heroIcon.click();
    } else {
      await headerBtn.click();
    }
    await expect(page.locator(".modal .btn-primary")).toBeDisabled();
  });
});

import { test, expect } from "@playwright/test";

test.describe("weather widget runtime", () => {
  const consoleErrors: string[] = [];

  test.beforeEach(async ({ page }) => {
    consoleErrors.length = 0;
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(err.message));
    await page.goto("/e2e/harness.html");
  });

  test("renders the card with mock weather data", async ({ page }) => {
    const host = page.locator("ai-widget");
    await expect(host.locator('[data-testid="card"]')).toBeVisible();
    await expect(host.locator('[data-testid="weather-temp"]')).toHaveText("21°C");
  });

  test("applies Tailwind styles inside the shadow root", async ({ page }) => {
    const host = page.locator("ai-widget");
    const card = host.locator('[data-testid="card"]');
    await expect(card).toBeVisible();
    const bg = await card.evaluate(
      (el) => getComputedStyle(el as HTMLElement).backgroundColor
    );
    expect(bg).toBe("rgb(255, 255, 255)"); // bg-card → hsl(0 0% 100%)
  });

  test("opens overlay in-shadow without leaking to body, Esc closes", async ({
    page,
  }) => {
    const host = page.locator("ai-widget");
    await host.locator('[data-testid="open-dialog"]').click();
    await expect(host.locator('[role="dialog"]')).toBeVisible();
    await expect(page.locator("body > [role=dialog]")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(host.locator('[role="dialog"]')).toBeHidden();
  });

  test("produces no console errors or uncaught exceptions", async ({ page }) => {
    const host = page.locator("ai-widget");
    await host.locator('[data-testid="open-dialog"]').click();
    await expect(host.locator('[role="dialog"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(host.locator('[role="dialog"]')).toBeHidden();
    expect(consoleErrors).toEqual([]);
  });
});

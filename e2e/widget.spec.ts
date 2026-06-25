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
    expect(bg).toBe("rgb(20, 31, 56)"); // bg-card → dark theme hsl(222 47% 15%)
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

  test("does not leak Radix side effects into light DOM", async ({ page }) => {
    const host = page.locator("ai-widget");
    await host.locator('[data-testid="open-dialog"]').click();
    await expect(host.locator('[role="dialog"]')).toBeVisible();

    // No aria-hidden on body siblings (aria-hidden package: hideOthers)
    await expect(page.locator("body > h1[aria-hidden='true']")).toHaveCount(0);

    // No scroll-lock style injected into <head> (react-remove-scroll-bar)
    await expect(
      page.locator('head > style:has-text("with-scroll-bars-hidden")')
    ).toHaveCount(0);

    // No body[data-scroll-locked] attribute (react-remove-scroll)
    await expect(page.locator("body[data-scroll-locked]")).toHaveCount(0);

    // No body pointer-events: none (DismissableLayer disableOutsidePointerEvents)
    const bodyPointerEvents = await page.evaluate(() =>
      getComputedStyle(document.body).pointerEvents
    );
    expect(bodyPointerEvents).not.toBe("none");

    // No focus guards injected into body (@radix-ui/react-focus-guards)
    await expect(
      page.locator("body > [data-radix-focus-guard]")
    ).toHaveCount(0);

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

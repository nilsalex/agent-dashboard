import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  use: {
    baseURL: "http://localhost:5180",
    ...devices["Desktop Chrome"],
  },
  webServer: {
    command: "pnpm exec vite --config vite.harness.config.ts",
    url: "http://localhost:5180/e2e/harness.html",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});

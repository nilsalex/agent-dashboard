import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  workers: process.env.CI ? 1 : "75%",
  use: {
    ...devices["Desktop Chrome"],
  },
  webServer: [
    {
      command: "pnpm exec vite --config vite.harness.config.ts",
      url: "http://localhost:5180/e2e/harness.html",
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: "pnpm build:widget && pnpm build:all && pnpm --filter @agent-dashboard/backend start",
      url: "http://localhost:3001/api/widgets",
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
  projects: [
    {
      name: "harness",
      testMatch: "widget.spec.ts",
      use: { baseURL: "http://localhost:5180" },
    },
    {
      name: "dashboard",
      testMatch: "dashboard.spec.ts",
      use: { baseURL: "http://localhost:3001" },
    },
    {
      name: "pipeline",
      testMatch: "pipeline.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        baseURL: "http://localhost:3001",
      },
      timeout: 900_000,
    },
  ],
});

# E2E Pipeline Tests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add automated e2e tests that drive the full Argo Workflow pipeline (5 steps + retry recursion) against a real kind cluster, asserting on widget readiness, progress feedback, retry behavior, and delete cleanup.

**Architecture:** A new `e2e/pipeline.spec.ts` Playwright test file with 4 tests, driven through the backend's HTTP API + a Playwright browser for rendering assertions. The tests assume `cluster:up` + `cluster:forward` have been run (cluster running, Argo installed, images loaded, secrets applied, backend port-forwarded to localhost:3001). A `beforeAll` cluster readiness check skips the suite if the cluster isn't reachable. Each test tracks its own widget IDs and cleans up via `afterAll`.

**Tech Stack:** Playwright (existing dep), the backend HTTP API, `kubectl` (for cluster state assertions), kind cluster with Argo Workflows

---

## Prerequisites

Before running these tests:
1. `pnpm cluster:up` — spin up the kind cluster with Argo + all images loaded
2. `pnpm cluster:forward` — port-forward the in-cluster backend to localhost:3001
3. LLM credentials applied to the cluster (`k8s/agent-llm-credentials.secret.yaml` with real values)

The Playwright `webServer` config uses `reuseExistingServer: true`, so it won't start a local backend if the port-forward is already running on 3001.

---

## File Structure

- Create: `e2e/pipeline.spec.ts` — the 4 tests + helpers (cluster check, polling, widget harness)
- Modify: `playwright.config.ts` — add a `pipeline` project with 15-min timeout
- Modify: `package.json` — add `test:e2e:pipeline` script

---

## Task 1: Add the pipeline Playwright project + package.json script

**Files:**
- Modify: `playwright.config.ts`
- Modify: `package.json`

Add a third Playwright project (`pipeline`) for the new test file, with a 15-minute timeout to accommodate the slow pipeline (LLM calls, builds, browser tests in the cluster). Add a script to run just the pipeline tests.

- [ ] **Step 1: Add the pipeline project to playwright.config.ts**

In `playwright.config.ts`, add a third entry to the `projects` array after the `dashboard` project:

```ts
    {
      name: "pipeline",
      testMatch: "pipeline.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        baseURL: "http://localhost:3001",
      },
      timeout: 900_000,
    },
```

The full `projects` array should look like:

```ts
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
```

- [ ] **Step 2: Add the test:e2e:pipeline script to package.json**

In `package.json`, in the `"scripts"` section, add after `"test:e2e": "playwright test"`:

```json
    "test:e2e:pipeline": "playwright test --project=pipeline",
```

The scripts section should include:

```json
    "test:e2e": "playwright test",
    "test:e2e:pipeline": "playwright test --project=pipeline",
    "test": "pnpm test:qc && pnpm test:e2e",
```

- [ ] **Step 3: Verify the config is valid**

Run: `npx playwright test --list 2>&1 | head -20`
Expected: lists tests from harness + dashboard projects (pipeline.spec.ts doesn't exist yet, so no pipeline tests listed — that's fine)

- [ ] **Step 4: Commit**

```bash
git add playwright.config.ts package.json
git commit -m "chore(e2e): add pipeline Playwright project + test:e2e:pipeline script"
```

---

## Task 2: Write the test helpers + cluster readiness check + happy path test

**Files:**
- Create: `e2e/pipeline.spec.ts`

This task creates the test file with shared helpers (API client, status polling, progress polling, cluster check, widget harness loader) and the first test: the happy path (prompt → ready widget that renders in a browser).

The helpers are used by all 4 tests, so they're defined once at the top of the file.

- [ ] **Step 1: Create e2e/pipeline.spec.ts with helpers + happy path test**

Create `e2e/pipeline.spec.ts`:

```ts
import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";

const API_BASE = "http://localhost:3001/api";

interface WidgetRecord {
  id: string;
  prompt: string;
  status: "pending" | "running" | "ready" | "failed";
  artifactKey?: string;
  createdAt: string;
  error?: string;
}

interface ProgressEvent {
  step: string;
  message: string;
  ts: string;
}

const createdWidgetIds: string[] = [];

async function createWidget(prompt: string): Promise<WidgetRecord> {
  const res = await fetch(`${API_BASE}/widgets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  if (!res.ok) throw new Error(`createWidget: ${res.status}`);
  const widget = await res.json() as WidgetRecord;
  createdWidgetIds.push(widget.id);
  return widget;
}

async function getWidget(id: string): Promise<WidgetRecord> {
  const res = await fetch(`${API_BASE}/widgets/${id}`);
  if (!res.ok) throw new Error(`getWidget: ${res.status}`);
  return res.json() as Promise<WidgetRecord>;
}

async function getWidgetProgress(id: string): Promise<ProgressEvent[]> {
  const res = await fetch(`${API_BASE}/widgets/${id}/progress`);
  if (!res.ok) throw new Error(`getWidgetProgress: ${res.status}`);
  return res.json() as Promise<ProgressEvent[]>;
}

async function deleteWidget(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/widgets/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`deleteWidget: ${res.status}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForStatus(
  id: string,
  target: WidgetRecord["status"],
  timeoutMs: number,
): Promise<WidgetRecord> {
  const deadline = Date.now() + timeoutMs;
  let delay = 500;
  while (Date.now() < deadline) {
    const widget = await getWidget(id);
    if (widget.status === target) return widget;
    if (widget.status === "failed" && target !== "failed") {
      throw new Error(
        `Widget ${id} failed before reaching ${target}: ${widget.error ?? "no error"}`,
      );
    }
    await sleep(delay);
    delay = Math.min(delay * 1.5, 5000);
  }
  throw new Error(`Widget ${id} did not reach ${target} within ${timeoutMs}ms`);
}

async function waitForProgress(
  id: string,
  step: string,
  timeoutMs: number,
): Promise<ProgressEvent> {
  const deadline = Date.now() + timeoutMs;
  let delay = 500;
  while (Date.now() < deadline) {
    const events = await getWidgetProgress(id);
    const found = events.find((e) => e.step === step);
    if (found) return found;
    await sleep(delay);
    delay = Math.min(delay * 1.5, 5000);
  }
  throw new Error(`Widget ${id} did not produce a "${step}" progress event within ${timeoutMs}ms`);
}

async function pingBackend(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/widgets`);
    return res.ok;
  } catch {
    return false;
  }
}

function argoCrdExists(): boolean {
  try {
    execFileSync("kubectl", ["get", "crd", "workflows.argoproj.io"], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function workflowExists(widgetId: string): boolean {
  try {
    execFileSync(
      "kubectl",
      ["get", "workflow", `widget-${widgetId}`, "-n", "agent-jobs"],
      { stdio: "ignore" },
    );
    return true;
  } catch {
    return false;
  }
}

async function loadWidgetInHarness(widgetId: string, page: Page): Promise<void> {
  const widgetJsUrl = `${API_BASE}/widgets/${widgetId}.js`;
  const consoleErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => consoleErrors.push(err.message));

  const html = `<!doctype html>
<html><body>
  <div id="root"></div>
  <script src="${widgetJsUrl}"></script>
  <script type="module">
    const mockSdk = {
      weather: { async getCurrent() { return { location: "Test City", temperatureC: 21, windSpeedKmh: 12, weatherCode: 0, observedAt: "2026-01-01T00:00:00Z" }; } },
      persistence: { async get() { return undefined; }, async set() {} },
      navigate() {},
      theme: { mode: "light" },
    };
    window.AiWidgetBundle.register(mockSdk);
    const el = document.createElement("ai-widget");
    document.getElementById("root").appendChild(el);
  </script>
</body></html>`;

  await page.setContent(html);
  await page.waitForSelector("ai-widget", { timeout: 15_000 });

  const childCount = await page.locator("ai-widget").evaluate((el) => {
    const root = el.shadowRoot;
    return root ? root.children.length : 0;
  });
  expect(childCount).toBeGreaterThan(0);
  expect(consoleErrors).toEqual([]);
}

test.describe("pipeline end-to-end", () => {
  test.beforeAll(async () => {
    const backendOk = await pingBackend();
    const argoOk = argoCrdExists();
    test.skip(!backendOk || !argoOk, "No cluster available — run `pnpm cluster:up && pnpm cluster:forward` first");

    // Warn (not skip) if there are stale running widgets
    const res = await fetch(`${API_BASE}/widgets`);
    if (res.ok) {
      const widgets = await res.json() as WidgetRecord[];
      const running = widgets.filter((w) => w.status === "running");
      if (running.length > 0) {
        console.warn(`Warning: ${running.length} widget(s) in "running" state — cluster may be congested from a previous run`);
      }
    }
  });

  test.afterAll(async () => {
    for (const id of createdWidgetIds) {
      await deleteWidget(id).catch(() => {});
    }
  });

  test("happy path: prompt reaches ready and widget renders", async ({ page }) => {
    test.setTimeout(300_000); // 5 min

    const widget = await createWidget(
      "Show the current weather in Berlin as a card with temperature and wind speed.",
    );

    const ready = await waitForStatus(widget.id, "ready", 300_000);
    expect(ready.status).toBe("ready");
    expect(ready.artifactKey).toBeDefined();

    // The built widget should be fetchable
    const jsRes = await fetch(`${API_BASE}/widgets/${widget.id}.js`);
    expect(jsRes.ok).toBe(true);
    const jsContent = await jsRes.text();
    expect(jsContent.length).toBeGreaterThan(0);

    // Load it in a browser and verify it renders
    await loadWidgetInHarness(widget.id, page);
  });
});
```

- [ ] **Step 2: Verify the test file is syntactically valid**

Run: `npx playwright test --project=pipeline --list 2>&1`
Expected: lists 1 test ("happy path: prompt reaches ready and widget renders")

- [ ] **Step 3: Commit**

```bash
git add e2e/pipeline.spec.ts
git commit -m "feat(e2e): pipeline test helpers + happy path test"
```

---

## Task 3: Add the progress feedback test

**Files:**
- Modify: `e2e/pipeline.spec.ts`

This test creates its own widget (not coupled to the happy path test) and polls progress events, asserting all 6 steps appear in order.

- [ ] **Step 1: Add the progress feedback test**

In `e2e/pipeline.spec.ts`, add this test inside the `test.describe("pipeline end-to-end", ...)` block, after the happy path test:

```ts
  test("progress feedback: all 6 steps appear in order", async () => {
    test.setTimeout(300_000); // 5 min

    const widget = await createWidget(
      "Show the current weather in Paris as a card with temperature and wind speed.",
    );

    // Poll progress events until the widget reaches ready
    const collectedEvents: ProgressEvent[] = [];
    const deadline = Date.now() + 300_000;
    while (Date.now() < deadline) {
      const events = await getWidgetProgress(widget.id);
      for (const evt of events) {
        if (!collectedEvents.find((e) => e.ts === evt.ts && e.step === evt.step)) {
          collectedEvents.push(evt);
        }
      }
      const widgetNow = await getWidget(widget.id);
      if (widgetNow.status === "ready") break;
      if (widgetNow.status === "failed") {
        throw new Error(`Widget failed: ${widgetNow.error}`);
      }
      await sleep(2000);
    }

    // Assert all 5 progress steps appear (queued is implied by initial status, not a progress event)
    const expectedSteps = ["generating", "static-qc", "building", "functional-qc", "uploading"];
    const actualSteps = collectedEvents.map((e) => e.step);

    for (const step of expectedSteps) {
      expect(actualSteps, `Expected step "${step}" in progress events: ${JSON.stringify(actualSteps)}`).toContain(step);
    }

    // Assert steps appear in the correct order (first occurrence of each)
    const firstIndices = expectedSteps.map((step) => actualSteps.indexOf(step));
    for (let i = 1; i < firstIndices.length; i++) {
      expect(firstIndices[i], `Step "${expectedSteps[i]}" should appear after "${expectedSteps[i - 1]}"`).toBeGreaterThan(firstIndices[i - 1]);
    }

    // Assert each event has a non-empty message
    for (const evt of collectedEvents) {
      expect(evt.message, `Step "${evt.step}" has empty message`).toBeTruthy();
    }
  });
```

- [ ] **Step 2: Verify the test file lists both tests**

Run: `npx playwright test --project=pipeline --list 2>&1`
Expected: lists 2 tests (happy path + progress feedback)

- [ ] **Step 3: Commit**

```bash
git add e2e/pipeline.spec.ts
git commit -m "feat(e2e): progress feedback test — all 6 steps in order"
```

---

## Task 4: Add the retry loop test

**Files:**
- Modify: `e2e/pipeline.spec.ts`

This test submits a prompt engineered to fail QC (asks for `window.fetch` usage, which violates the static QC rules). It asserts the pipeline retries (generating appears multiple times) and eventually fails.

- [ ] **Step 1: Add the retry loop test**

In `e2e/pipeline.spec.ts`, add this test inside the `test.describe("pipeline end-to-end", ...)` block, after the progress feedback test:

```ts
  test("retry loop: QC failure triggers retry then fails after max-attempts", async () => {
    test.setTimeout(600_000); // 10 min

    // Prompt engineered to fail QC: asks for window.fetch, which is forbidden
    // by the static QC rules (no browser globals, no network APIs).
    const widget = await createWidget(
      "Write a widget that calls window.fetch to get weather data from an API and displays it as a card with temperature.",
    );

    // Collect progress events while waiting for failure
    const collectedEvents: ProgressEvent[] = [];
    const deadline = Date.now() + 600_000;
    while (Date.now() < deadline) {
      const events = await getWidgetProgress(widget.id);
      for (const evt of events) {
        if (!collectedEvents.find((e) => e.ts === evt.ts && e.step === evt.step)) {
          collectedEvents.push(evt);
        }
      }
      const widgetNow = await getWidget(widget.id);
      if (widgetNow.status === "failed") break;
      if (widgetNow.status === "ready") {
        // LLM wrote a clean widget despite the adversarial prompt — test can't verify retry
        test.skip(true, "LLM produced a QC-compliant widget — retry behavior not exercised");
      }
      await sleep(2000);
    }

    // Assert the widget reached failed status
    const final = await getWidget(widget.id);
    expect(final.status).toBe("failed");
    expect(final.error, "Widget should have a non-empty error").toBeTruthy();

    // Assert generating appears at least twice (indicating at least one retry)
    const generatingEvents = collectedEvents.filter((e) => e.step === "generating");
    expect(
      generatingEvents.length,
      `Expected at least 2 "generating" events (retry), got ${generatingEvents.length}: ${JSON.stringify(collectedEvents.map((e) => e.step))}`,
    ).toBeGreaterThanOr(2);
  });
```

- [ ] **Step 2: Verify the test file lists all 3 tests**

Run: `npx playwright test --project=pipeline --list 2>&1`
Expected: lists 3 tests (happy path + progress feedback + retry loop)

- [ ] **Step 3: Commit**

```bash
git add e2e/pipeline.spec.ts
git commit -m "feat(e2e): retry loop test — QC failure triggers retry"
```

---

## Task 5: Add the delete cleanup test

**Files:**
- Modify: `e2e/pipeline.spec.ts`

This test submits a prompt, waits for the first `generating` progress event (widget is running), then deletes the widget. It asserts the widget disappears from the list and the Argo Workflow is deleted.

- [ ] **Step 1: Add the delete cleanup test**

In `e2e/pipeline.spec.ts`, add this test inside the `test.describe("pipeline end-to-end", ...)` block, after the retry loop test:

```ts
  test("delete cleanup: deleting a running widget terminates the workflow", async () => {
    test.setTimeout(120_000); // 2 min

    const widget = await createWidget(
      "Show the current weather in Tokyo as a card with temperature and wind speed.",
    );

    // Wait for the widget to start running (first generating event)
    await waitForProgress(widget.id, "generating", 60_000);

    // Verify the workflow exists
    expect(workflowExists(widget.id), "Workflow should exist while widget is running").toBe(true);

    // Delete the widget mid-run
    await deleteWidget(widget.id);

    // Widget should be gone from the list
    const res = await fetch(`${API_BASE}/widgets`);
    if (res.ok) {
      const widgets = await res.json() as WidgetRecord[];
      const stillThere = widgets.find((w) => w.id === widget.id);
      expect(stillThere, "Widget should be deleted from the list").toBeUndefined();
    }

    // Workflow should be deleted (give it a few seconds for the orchestrator to clean up)
    const workflowGone = await new Promise<boolean>((resolve) => {
      const deadline = Date.now() + 30_000;
      const check = () => {
        if (!workflowExists(widget.id)) {
          resolve(true);
        } else if (Date.now() > deadline) {
          resolve(false);
        } else {
          setTimeout(check, 1000);
        }
      };
      check();
    });
    expect(workflowGone, "Argo Workflow should be deleted after widget deletion").toBe(true);
  });
```

- [ ] **Step 2: Verify the test file lists all 4 tests**

Run: `npx playwright test --project=pipeline --list 2>&1`
Expected: lists 4 tests (happy path + progress feedback + retry loop + delete cleanup)

- [ ] **Step 3: Commit**

```bash
git add e2e/pipeline.spec.ts
git commit -m "feat(e2e): delete cleanup test — mid-run deletion terminates workflow"
```

---

## Task 6: Verify the test suite is valid

**Files:** None (verification only)

- [ ] **Step 1: Verify all 4 tests are listed**

Run: `npx playwright test --project=pipeline --list 2>&1`
Expected: lists 4 tests

- [ ] **Step 2: Verify the test file type-checks**

Run: `npx tsc --noEmit e2e/pipeline.spec.ts 2>&1 || true`
Expected: no type errors (or only the pre-existing `@agent-dashboard/runtime` import error in `e2e/mock-sdk.ts`, which is unrelated)

- [ ] **Step 3: Verify existing tests still pass**

Run: `pnpm test:qc && pnpm --filter @agent-dashboard/orchestrator test && pnpm --filter @agent-dashboard/backend test && pnpm --filter @agent-dashboard/shell test`
Expected: all existing tests pass (the new pipeline tests are not run here — they require a cluster)

- [ ] **Step 4: Verify the dashboard e2e tests still list correctly**

Run: `npx playwright test --list 2>&1`
Expected: lists tests from all 3 projects (harness, dashboard, pipeline)

- [ ] **Step 5: Commit if any files are unstaged**

Run: `git status`
Expected: clean working tree

```bash
git add -A
git commit -m "chore: verify e2e pipeline test suite" || echo "Nothing to commit"
```

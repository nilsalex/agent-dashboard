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
  expect(consoleErrors, `Widget produced console errors: ${consoleErrors.join("; ")}`).toEqual([]);
}

test.describe("pipeline end-to-end", () => {
  test.describe.configure({ mode: "parallel" });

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
    // Don't delete widgets — leave them for debugging.
    // The orchestrator's workflow GC handles cleanup.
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

    // Assert the functional-qc step produced a review
    const reviewEvent = collectedEvents.find((e) => e.step === "functional-qc" && (e as any).review);
    expect(reviewEvent, "functional-qc should produce a review event").toBeTruthy();
    expect((reviewEvent as any).review.verdict, "review verdict should be 'pass' on happy path").toBe("pass");
  });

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
    ).toBeGreaterThanOrEqual(2);
  });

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
});

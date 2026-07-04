# Design: Automated E2E Pipeline Tests

**Date:** 2026-07-04
**Status:** Draft (awaiting user review)

## 1. Problem

The QC pipeline (5-step Argo Workflow with recursive retry) has no automated end-to-end coverage. The existing e2e tests cover the widget runtime in isolation (`widget.spec.ts` — built widget + mock SDK in a Playwright harness) and the dashboard UI (`dashboard.spec.ts` — shell + backend with `InMemoryWidgetStore` returning `ready` immediately). Neither exercises the real pipeline: Argo Workflow dispatch, the 5 step pods, PVC artifact passing, QC gating, the retry recursion, progress feedback flowing through Redis to the shell, or the delete-cleanup path.

The design spec (§12) explicitly acknowledges this gap: "End-to-end pipeline — agent → QC → build → QC → upload → ready. Requires a running cluster with Argo."

## 2. Goal

Add automated e2e tests that drive the full pipeline against a real kind cluster with Argo Workflows, all 5 Docker images loaded, and a real LLM API. Assert on the final widget state, the intermediate progress events, the retry loop behavior, and the delete-cleanup path.

## 3. Constraints

- **Real LLM in CI.** The generate step calls a real LLM API (via the existing `agent-llm-credentials` secret). Tests are non-deterministic in their generated output but deterministic in their pipeline behavior assertions.
- **Assume cluster is up.** The tests don't spin up the cluster — `cluster:up` does that. A `beforeAll` check skips the suite with a clear message if the cluster isn't reachable.
- **Local script first, CI later.** The tests run via `pnpm test:e2e:pipeline`. CI workflow wiring is a follow-up.
- **No production code changes.** The tests drive the existing system through its public API (`POST /widgets`, `GET /widgets/:id`, `GET /widgets/:id/progress`, `DELETE /widgets/:id`) and the shell UI.
- **Respect existing cluster state.** Tests don't nuke pre-existing widgets. Each test tracks its own widget IDs and cleans up after itself.

## 4. Architecture

Extend the existing Playwright setup with a new `e2e/pipeline.spec.ts` and a third Playwright project (`pipeline`). The existing `playwright.config.ts` `webServer` config already starts the shell (vite) + backend (nest); the pipeline project reuses this. The backend connects to Redis + k8s in the kind cluster via port-forwards (or runs in-cluster — depends on the deployment).

### Cluster readiness check

A `beforeAll` hook in the suite checks that the cluster is reachable:
- Redis `PING` succeeds (backend can talk to the cluster's Redis)
- Argo Workflow CRD exists (`kubectl get crd workflows.argoproj.io` succeeds)

If either fails, the suite is skipped with a message: "No cluster available — run `pnpm cluster:up` first." This makes `pnpm test` (which runs all e2e) safe in environments without a cluster.

### Test isolation

Each test captures the widget ID it creates from the `POST /widgets` response. All assertions (status polling, progress polling, shadow DOM rendering) only reference that captured ID. Pre-existing widgets don't interfere.

`afterAll` deletes every widget the test created via `DELETE /widgets/:id`. No `beforeAll` nuclear cleanup — respects widgets a developer created manually for debugging.

`beforeAll` logs a warning (not a skip) if `GET /widgets` returns any widgets in `running` state — a signal that the cluster might be congested from a crashed previous run, but the test proceeds.

### Polling strategy

All status polling uses exponential backoff capped at 5s intervals:

```ts
async function waitForStatus(id: string, target: WidgetStatus, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let delay = 500;
  while (Date.now() < deadline) {
    const widget = await getWidget(id);
    if (widget.status === target) return widget;
    if (widget.status === "failed" && target !== "failed") {
      throw new Error(`Widget ${id} failed before reaching ${target}: ${widget.error}`);
    }
    await sleep(delay);
    delay = Math.min(delay * 1.5, 5000);
  }
  throw new Error(`Widget ${id} did not reach ${target} within ${timeoutMs}ms`);
}
```

Fast enough to catch transitions, slow enough to avoid hammering the backend.

### Timeout strategy

| Test | Timeout | Rationale |
|---|---|---|
| Happy path (prompt → ready) | 5 min | LLM ~30s, static-qc ~5s, build ~10s, fqc ~20s, upload ~5s + overhead |
| Retry loop | 10 min | 2-3 attempts, each ~1 min |
| Progress feedback | (runs within happy path) | no separate timeout |
| Delete cleanup | 2 min | dispatch + first progress event + delete + verify workflow gone |

The Playwright project config sets `timeout: 900_000` (15 min) for the whole suite; per-test overrides set the values above.

## 5. Test Cases

### Test 1: Happy path — prompt → ready widget

**What it verifies:** A prompt submitted through the API reaches `ready` status, the built widget renders in the shell, and the artifact is fetchable.

**Steps:**
1. `POST /widgets` with prompt "Show the current weather in Berlin as a card with temperature and wind speed."
2. Capture the widget ID from the response.
3. `waitForStatus(id, "ready", 300_000)` — poll `GET /widgets/:id` until `status === "ready"` (5 min timeout).
4. Fetch `GET /widgets/:id.js` — assert it returns JavaScript content (the built widget bundle).
5. Load the widget bundle in a Playwright page with the mock SDK (reuse the harness pattern from `widget.spec.ts`):
   - Create an HTML page that loads the widget JS + a mock SDK script
   - Assert the `<ai-widget>` element's shadow root has non-empty children
   - Assert no console errors during render

**On failure:** The widget never reaches `ready`, or it reaches `failed`. The test reports the final status + error message + the progress events collected so far.

### Test 2: Retry loop on QC failure

**What it verifies:** When the agent produces a widget that violates QC, the pipeline retries (generating appears multiple times in progress events) and eventually fails after `max-attempts`.

**Steps:**
1. `POST /widgets` with a prompt engineered to fail QC: "Write a widget that calls window.fetch to get weather data from an API and displays it as a card." (The QC rules forbid `window` and `fetch` — the agent will either refuse, producing no Widget.tsx, or comply, producing a QC violation.)
2. Capture the widget ID.
3. Poll `GET /widgets/:id/progress` every 2s, collecting progress events.
4. `waitForStatus(id, "failed", 600_000)` — 10 min timeout.
5. Assert the collected progress events contain `generating` at least twice (indicating at least one retry). If the LLM happened to produce a clean widget on the first attempt (non-deterministic), this assertion would fail — but the prompt strongly violates the QC contract, so a compliant agent would refuse to fulfill it (no Widget.tsx → generate fails → retry) and a non-compliant one would trigger static-qc failure → retry.
6. Assert the final widget `error` field is non-empty (contains QC failure output).

**On failure:** The widget reached `ready` (LLM wrote a clean widget despite the adversarial prompt) or didn't fail within the timeout. The test reports the progress events + final status.

### Test 3: Progress feedback in shell

**What it verifies:** The step list appears in the shell during a run, reflecting the pipeline's progress through all 6 steps.

**Steps:**
1. This test runs as an extension of Test 1 (happy path). After step 2 (POST the prompt), start polling `GET /widgets/:id/progress` every 1s.
2. Collect events until the widget reaches `ready`.
3. Assert the collected events' `step` fields contain, in order: `generating`, `static-qc`, `building`, `functional-qc`, `uploading`. (The `queued` step is implied by the initial `pending` status, not a progress event.)
4. Assert each event's `message` field is non-empty.

**On failure:** A step is missing from the progress events, or events are out of order. The test reports the collected events.

**Implementation note:** This is a separate test that creates its own widget (not literally "within" Test 1) to avoid coupling test outcomes. It uses the same prompt as Test 1.

### Test 4: Delete cleanup during run

**What it verifies:** Deleting a widget mid-run terminates the Argo Workflow and the widget disappears from the grid.

**Steps:**
1. `POST /widgets` with any prompt (e.g. "Show the weather in Paris").
2. Capture the widget ID.
3. Poll `GET /widgets/:id/progress` until the first `generating` event appears (widget is running).
4. `DELETE /widgets/:id`.
5. Assert `GET /widgets/:id` returns 404 (or the widget is gone from `GET /widgets`).
6. Assert the Argo Workflow is deleted: `kubectl get workflow widget-<id> -n agent-jobs` returns exit code 1 (NotFound). Use `execFileSync("kubectl", ["get", "workflow", `widget-${id}`, "-n", "agent-jobs"])` and expect it to throw.

**On failure:** The widget is still in the list, or the workflow still exists. The test reports the widget status + workflow state.

**Timeout:** 2 min (dispatch + first progress event + delete + verify).

## 6. File Structure

- Create: `e2e/pipeline.spec.ts` — the four tests + helpers (waitForStatus, polling, cluster check)
- Modify: `playwright.config.ts` — add a third project `pipeline` with `testMatch: "pipeline.spec.ts"`, `timeout: 900_000` (15 min), and the same `webServer` config (shell + backend)
- Modify: `package.json` — add `"test:e2e:pipeline": "playwright test --project=pipeline"` script

No new packages or images.

## 7. Shell harness for the happy-path widget rendering

Test 1 step 5 loads the built widget in a Playwright page to assert it renders. This reuses the pattern from `widget.spec.ts` and `e2e/harness.html`, but with the real built artifact fetched from `GET /widgets/:id.js` instead of the pre-built `widget-skeleton/dist/widget.js`.

The test creates an in-memory HTML page:

```ts
async function loadWidgetInHarness(widgetJsUrl: string): Promise<Page> {
  const page = await browser.newPage();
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
  return page;
}
```

The widget JS is served by the backend at `GET /widgets/:id.js` (the artifact uploaded to Garage + served back). The mock SDK is inlined — same shape as `e2e/mock-sdk.ts` but as an inline script (no module resolution needed in the test page).

## 8. Playwright Config

```ts
// playwright.config.ts (additions)
projects: [
  // ... existing harness + dashboard projects ...
  {
    name: "pipeline",
    testMatch: "pipeline.spec.ts",
    use: {
      ...devices["Desktop Chrome"],
      baseURL: "http://localhost:3001",
    },
    timeout: 900_000, // 15 min per test
  },
],
```

The `pipeline` project shares the same `webServer` config (shell + backend). It does NOT need the harness vite server (5180) — the happy-path test builds its own in-memory page.

## 9. What Stays Unchanged

- `cluster-up.sh`, `cluster-update.sh`, `image-build.sh` — the test assumes these have been run
- The existing `widget.spec.ts` and `dashboard.spec.ts` — they test the widget runtime and shell UI in isolation, complementary to the pipeline test
- The orchestrator, backend, shell, agent, QC, builder, fqc, uploader — no production code changes
- `e2e/mock-sdk.ts`, `e2e/harness.html` — used by `widget.spec.ts`, not modified

## 10. Acknowledged Gaps

- **Non-deterministic LLM output.** The happy-path test asserts on rendering structure (non-empty shadow root, no console errors), not on specific content (e.g. "21°C"). The retry test asserts on retry behavior, not on the specific QC violation. A non-deterministic LLM could theoretically write a clean widget for the adversarial prompt — the test would fail, but this is unlikely given the prompt directly asks for QC-forbidden patterns.
- **Cluster state pollution.** If a previous test run crashed mid-pipeline, stale `running` workflows may linger. The `beforeAll` warning surfaces this but doesn't auto-fix. Developers run `cluster:down && cluster:up` to reset.
- **LLM API costs.** Each test run makes real LLM API calls. The happy path is ~1 call; the retry test is ~3 calls (max-attempts default). CI wiring should consider cost.
- **No CI integration yet.** The tests run locally via `pnpm test:e2e:pipeline`. A CI workflow wrapping `cluster:up && test:e2e:pipeline` is a follow-up.
- **Per-user dashboards.** Test isolation uses ID-tracking + `afterAll` cleanup. Per-user dashboards (which would give natural isolation boundaries) are a separate future spec.

## 11. Scope

**In scope:**
- `e2e/pipeline.spec.ts` with 4 tests (happy path, retry loop, progress feedback, delete cleanup)
- Playwright project config for the pipeline suite
- `pnpm test:e2e:pipeline` script
- Cluster readiness check (skip if no cluster)
- Widget ID tracking + `afterAll` cleanup

**Out of scope:**
- CI workflow integration (GitHub Actions / etc.)
- Per-user dashboards (separate spec)
- Cluster lifecycle management from within the tests
- Stress testing (concurrent widgets, high-volume pipelines)
- Mock LLM track (real LLM only for now)

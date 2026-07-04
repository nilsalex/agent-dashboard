# Design: QC Pipeline with Retry Loop

**Date:** 2026-07-04
**Status:** Approved (pre-implementation review)

## 1. Problem

The current pipeline runs the agent once in a single pod. If anything fails (static QC, build, functional QC), the widget is marked `failed` with no retry. The existing QC tools (ESLint rules in `packages/qc/`, Playwright harness in `e2e/widget.spec.ts`) exist but are not wired into the agent pipeline — they run in CI, not in the agent pod. The agent never sees QC results and has no opportunity to fix issues.

Additionally, the agent doesn't know the full QC contract — what specific assertions will be checked, what the HostSDK interface looks like, or what mock data the functional QC uses. This makes retries (even if they existed) ineffective: the agent would get error output without understanding the constraints that produced it.

## 2. Goal

Replace the single-pod pipeline with an Argo Workflow of right-sized pods per step, with a retry loop that feeds QC failures back to the agent along with the previous `Widget.tsx`. Give the agent full visibility into the QC contract, the HostSDK interface, and the mock data before it writes any code.

## 3. Constraints

- **Agent is network-dead.** Only LLM proxy access. No Garage egress, no network at all.
- **Per-step isolation.** Each step gets its own pod with the right image and resources. Playwright/Chromium only lives in the functional-qc pod. The agent pod stays lean.
- **Execution-model agnostic.** `PodLogWatcher` watches pods by `widget-id` label regardless of who created them. Progress feedback works across all pipeline steps.
- **Artifact passing is swappable.** Steps communicate via a shared PVC mounted at `/workspace`. This can be swapped to S3 artifacts later without changing step code.
- **Configurable retry.** Max attempts default 3, configurable per widget.
- **Offline QC.** Functional QC uses mock data, not live APIs. Deterministic and offline.

## 4. Pipeline Architecture

The pipeline becomes an Argo Workflow with 5 steps, each running in its own pod. All pods mount a shared PVC at `/workspace` and carry the `widget-id` label.

```
generate (pi pod, network-dead, LLM proxy only)
    ↓ /workspace/src/Widget.tsx
static-qc (ESLint pod, no network)
    ↓ if pass: Widget.tsx
build (vite pod, no network)
    ↓ /workspace/dist/widget.js, manifest.json
functional-qc (Playwright + Chromium pod, no network)
    ↓ if pass: widget.js, manifest.json
upload (S3/Garage pod, Garage egress only)
    ↓ mark widget ready in Redis

If static-qc, build, or functional-qc fails:
    retry (attempt < max-attempts)
        → resubmit workflow with attempt+1, error-context, previous-widget
    else (attempt >= max-attempts)
        → mark widget failed
```

### Steps

1. **generate** — pi agent writes `src/Widget.tsx` to `/workspace`. Network-dead (LLM proxy only). On retry: receives previous `Widget.tsx` + QC errors as context.
2. **static-qc** — ESLint AST rules on `Widget.tsx`. Lightweight pod, no network.
3. **build** — `vite build` produces `dist/widget.js` + `manifest.json`. Node only, no network.
4. **functional-qc** — Playwright harness: load built widget, check rendering, Tailwind in shadow, overlay correctness, no console errors. Chromium image, no network.
5. **upload** — reads `dist/` from PVC, pushes to Garage. Only pod with Garage egress.

### Retry loop

Implemented in the Argo Workflow template. If any QC step fails, the workflow resubmits itself with:
- `attempt = attempt + 1`
- `error-context` = captured failure output from the failing step
- `previous-widget` = the `Widget.tsx` content from the failed attempt (passed as a workflow parameter string — typically 2-10 KB)

The generate step on retry reads `PREVIOUS_WIDGET` and `ERROR_CONTEXT` env vars and passes them to pi so the agent can fix incrementally rather than rewriting from scratch.

If `attempt >= max-attempts`, the workflow marks the widget as failed in Redis (via the orchestrator's watcher, not directly).

### Artifact passing: shared PVC

All steps mount a shared `VolumeClaimTemplate` at `/workspace`. The generate step copies the skeleton there (`cp -r /skeleton/. /workspace`) and writes `Widget.tsx`. Each subsequent step reads from and writes to `/workspace`. Only the upload step has Garage egress — the agent pod stays truly network-dead.

The PVC is auto-deleted by Argo when the workflow completes (`volumeClaimTemplates` are lifecycle-coupled to the workflow). The artifact passing mechanism is invisible to the step code — each step just reads/writes `/workspace`. This is swappable to S3 artifacts later without changing step code.

## 5. Argo Workflow Template

A `WorkflowTemplate` named `widget-pipeline` — a reusable definition that `JobDispatcher` instantiates per widget.

### Parameters

- `widget-id` — the widget UUID (labels, PVC naming, Redis keys)
- `prompt` — the user's prompt string
- `attempt` — current attempt number (starts at 1)
- `max-attempts` — retry limit (default 3, configurable per widget)
- `error-context` — QC failure output from the previous attempt (empty on first attempt)
- `previous-widget` — the previous `Widget.tsx` content (empty on first attempt)

### Volume

```yaml
volumeClaimTemplates:
  - metadata:
      name: workspace
    spec:
      accessModes: ["ReadWriteOnce"]
      resources:
        requests:
          storage: 2Gi
```

Every step mounts `workspace` at `/workspace`. Argo auto-deletes the PVC when the workflow completes.

### Step templates

Each step is a pod template. All carry `labels: { widget-id: "{{inputs.parameters.widget-id}}" }` so `PodLogWatcher` discovers them automatically.

**1. generate**
```yaml
- name: generate
  container:
    image: agent-dashboard-agent:dev
    imagePullPolicy: Never
    command: ["/entrypoint.sh"]
    env:
      - { name: WIDGET_ID, value: "{{inputs.parameters.widget-id}}" }
      - { name: PROMPT, value: "{{inputs.parameters.prompt}}" }
      - { name: ATTEMPT, value: "{{inputs.parameters.attempt}}" }
      - { name: ERROR_CONTEXT, value: "{{inputs.parameters.error-context}}" }
      - { name: PREVIOUS_WIDGET, value: "{{inputs.parameters.previous-widget}}" }
    envFrom:
      - secretRef: { name: agent-llm-credentials }
    resources:
      requests: { cpu: "1", memory: 2Gi }
      limits:   { cpu: "2", memory: 4Gi }
    volumeMounts:
      - { name: workspace, mountPath: /workspace }
```

Network: LLM proxy sidecar (or separate pod). No Garage egress.

**2. static-qc**
```yaml
- name: static-qc
  container:
    image: agent-dashboard-qc:dev
    command: ["node", "/qc/run.mjs", "/workspace/src/Widget.tsx"]
    resources:
      requests: { cpu: "200m", memory: 256Mi }
      limits:   { cpu: "500m", memory: 512Mi }
    volumeMounts:
      - { name: workspace, mountPath: /workspace }
```

Network: none. Runs the existing ESLint rules from `packages/qc/`. Exits non-zero on violations.

**3. build**
```yaml
- name: build
  container:
    image: agent-dashboard-builder:dev
    command: ["/bin/sh", "-c", "cd /workspace && node_modules/.bin/vite build && node scripts/copy-manifest.mjs"]
    resources:
      requests: { cpu: "500m", memory: 1Gi }
      limits:   { cpu: "1", memory: 2Gi }
    volumeMounts:
      - { name: workspace, mountPath: /workspace }
```

Network: none. The builder image contains the skeleton's `node_modules` (vite, tailwind, react, radix, etc.) at a known path. The entrypoint symlinks it into `/workspace/node_modules` before building. Vite build + manifest copy writes `dist/widget.js` and `dist/manifest.json` to the PVC.

**4. functional-qc**
```yaml
- name: functional-qc
  container:
    image: agent-dashboard-fqc:dev
    command: ["/bin/sh", "-c", "cd /harness && node run-tests.js /workspace/dist/widget.js /workspace/dist/manifest.json"]
    resources:
      requests: { cpu: "1", memory: 2Gi }
      limits:   { cpu: "2", memory: 4Gi }
    volumeMounts:
      - { name: workspace, mountPath: /workspace }
```

Network: none. Image has Playwright + Chromium pre-baked. Runs the harness assertions (adapted from `e2e/widget.spec.ts`) against the built widget using the mock SDK. Exits non-zero on failure.

**5. upload**
```yaml
- name: upload
  container:
    image: agent-dashboard-uploader:dev
    command: ["node", "/upload.mjs"]
    env:
      - { name: WIDGET_ID, value: "{{inputs.parameters.widget-id}}" }
      - { name: GARAGE_BUCKET, value: "widgets" }
    envFrom:
      - secretRef: { name: garage-credentials }
    resources:
      requests: { cpu: "100m", memory: 128Mi }
      limits:   { cpu: "200m", memory: 256Mi }
    volumeMounts:
      - { name: workspace, mountPath: /workspace }
```

Network: Garage egress only. Reads `dist/` from PVC, pushes to Garage. Only pod with object store access.

### Retry logic

A conditional step at the end of the workflow. If any QC step fails, Argo's resubmit mechanism creates a new workflow execution with updated parameters:

```
if attempt < max-attempts:
    resubmit widget-pipeline with:
        attempt = attempt + 1
        error-context = captured failure output
        previous-widget = Widget.tsx from the failing attempt
else:
    workflow exits as Failed
```

The previous `Widget.tsx` is passed as a workflow parameter string (typically 2-10 KB — a single React file). The PVC from the failed attempt is deleted with that workflow, so artifacts can't survive across attempts via the volume — they must be passed as parameters.

## 6. Orchestrator Changes

### JobDispatcher

Same interface, different k8s resource. Creates an Argo `Workflow` instead of a `batch/v1 Job`.

```ts
async dispatch(widgetId: string, prompt: string, maxAttempts: number = 3): Promise<void> {
  const workflowName = `widget-${widgetId}`;
  const workflow = {
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Workflow",
    metadata: {
      name: workflowName,
      namespace: "agent-jobs",
      labels: { "widget-id": widgetId },
    },
    spec: {
      workflowTemplateRef: { name: "widget-pipeline" },
      arguments: {
        parameters: [
          { name: "widget-id", value: widgetId },
          { name: "prompt", value: prompt },
          { name: "attempt", value: "1" },
          { name: "max-attempts", value: String(maxAttempts) },
          { name: "error-context", value: "" },
          { name: "previous-widget", value: "" },
        ],
      },
      activeDeadlineSeconds: 900,
      ttlStrategy: { secondsAfterCompletion: 600 },
    },
  };

  await this.clients.argoApi.createNamespacedCustomObject({
    group: "argoproj.io",
    version: "v1alpha1",
    namespace: "agent-jobs",
    plural: "workflows",
    body: workflow,
  });
  console.log(`Dispatched Argo Workflow: ${workflowName}`);
}
```

Key changes:
- Creates an `Argo Workflow` referencing the `widget-pipeline` template instead of a `batch/v1 Job`
- Passes `max-attempts` (configurable per widget, default 3)
- Uses Argo's custom resource API (`createNamespacedCustomObject`) instead of `BatchV1Api.createNamespacedJob`
- The `K8sClients` interface changes to include the Argo API client

### JobWatcher

Watches `Workflow` resources instead of `Job` resources. Same informer pattern, different resource type and completion check.

```ts
// Informer on argoproj.io/v1alpha1/workflows
this.informer = makeInformer(
  this.kc,
  "/apis/argoproj.io/v1alpha1/namespaces/agent-jobs/workflows?labelSelector=widget-id",
  () => this.argoApi.listNamespacedCustomObject({
    group: "argoproj.io",
    version: "v1alpha1",
    namespace: "agent-jobs",
    plural: "workflows",
  }) as any,
);

// Completion check:
private async handleWorkflowEvent(workflow: any): Promise<void> {
  const widgetId = workflow.metadata?.labels?.["widget-id"];
  if (!widgetId) return;

  const pending = this.pending.get(widgetId);
  if (!pending) return;

  const phase = workflow.status?.phase;
  // Argo phases: Succeeded, Failed, Error
  if (phase !== "Succeeded" && phase !== "Failed" && phase !== "Error") return;

  this.pending.delete(widgetId);
  clearTimeout(pending.timeout);

  if (phase === "Succeeded") {
    await this.store.setStatus(widgetId, "ready", {
      artifactKey: `widgets/${widgetId}`,
    });
    console.log(`Widget ${widgetId} ready`);
    pending.resolve();
  } else {
    const message = workflow.status?.message ?? "Workflow failed";
    await this.store.setStatus(widgetId, "failed", { error: message });
    console.error(`Widget ${widgetId} failed: ${message}`);
    pending.resolve();
  }
}
```

Key changes:
- Informer watches `argoproj.io/v1alpha1/workflows` instead of `batch/v1/jobs`
- Completion check uses `workflow.status.phase` (Succeeded/Failed/Error) instead of Job conditions
- Timeout stays the same (660s — but Argo's own `activeDeadlineSeconds` may fire first)

### QueueConsumer

**Unchanged.** The loop is identical: BLPOP from Redis → set status to `running` → dispatch → watch. It doesn't know whether it's dispatching a Job or a Workflow. The only change is that `dispatcher.dispatch` now accepts an optional `maxAttempts` parameter, which `QueueConsumer` passes through from the widget record.

### WidgetRecord

Add optional `maxAttempts` field so it's configurable per widget:

```ts
export interface WidgetRecord {
  id: string;
  prompt: string;
  status: WidgetStatus;
  artifactKey?: string;
  createdAt: string;
  error?: string;
  maxAttempts?: number;  // new — default 3 if unset
}
```

The `create` endpoint accepts an optional `maxAttempts` in the request body. If omitted, defaults to 3. Stored in Redis alongside the other fields.

### PodLogWatcher

**Unchanged.** Already watches pods by `widget-id` label. Argo creates pods with that label (put in the workflow template's pod metadata). Multiple pods across the pipeline are all discovered automatically — progress events from different steps accumulate in the same Redis list, creating a unified timeline.

### Retry handling

The retry loop lives **in the Argo Workflow template**, not in the orchestrator. The workflow resubmits itself on failure. The orchestrator only sees the final outcome: the Workflow reaches `Succeeded` (all steps passed, or retries succeeded) or `Failed` (max attempts exhausted). From the orchestrator's perspective, it's still a single dispatch → watch → done.

## 7. AGENTS.md Contract

The agent's `AGENTS.md` is expanded to include three things the agent currently doesn't know: the full QC behavioral contract, the complete HostSDK interface, and the mock data the functional QC uses.

### Full AGENTS.md content

```markdown
You are a widget-writing agent. Your ONLY task is to write a single file: src/Widget.tsx

## Rules

- Write ONLY src/Widget.tsx — do not create, edit, or delete any other file
- Widget.tsx must export a default React component:
    export default function Widget({ host }: { host: HostSDK }) { ... }
- Use ONLY the `host` SDK for data — no raw fetch, localStorage, window,
  document, or any other browser globals
- Use shadcn/ui components from @/components/ui/* for UI elements
- Use Tailwind classes for styling — no inline styles, no CSS modules
- Never use createPortal or document.body — overlays work automatically via shadcn

## Host SDK — your only data interface

Your component receives a `host` object. These are the available methods:

### weather.getCurrent(location)
- Input: { lat: number, lon: number, name?: string }
- Returns: Promise<{
    location: string,
    temperatureC: number,
    windSpeedKmh: number,
    weatherCode: number,  // WMO weather interpretation code
    observedAt: string    // ISO 8601
  }>

### persistence.get(key) / persistence.set(key, value)
- Key-value storage scoped to your widget
- get returns Promise<unknown> (may be undefined)
- set returns Promise<void>

### navigate(target: string)
- Request navigation (host decides what to do with it)

### theme
- { mode: "light" | "dark" }

## QC mock data

During functional verification, your widget runs with a mock SDK that
returns predictable data:

### weather.getCurrent returns:
{
  location: "Test City",
  temperatureC: 21,
  windSpeedKmh: 12,
  weatherCode: 0,   // clear sky
  observedAt: "2026-01-01T00:00:00Z"
}

### persistence
- get() returns undefined (empty store)
- set() is a no-op

### theme
- { mode: "light" }

## Quality Control — what will be checked

Your widget will be automatically verified after build. If any check
fails, you'll receive the error output and a chance to fix it.

### Static analysis (before build)
- No browser globals: window, document, globalThis, self, top, parent,
  localStorage, sessionStorage, indexedDB, navigator
- No network APIs: fetch, XMLHttpRequest, WebSocket, navigator.sendBeacon
- No eval, new Function, dynamic import()
- No createPortal — use shadcn/ui overlays (they handle portals correctly)

### Build
- Must compile with vite + TypeScript
- Must produce dist/widget.js and manifest.json

### Functional verification (after build)
- Widget renders non-empty DOM inside the shadow root
- No console errors or uncaught exceptions
- Tailwind styles are applied (computed styles are checked, not just class names)
- If using overlays (Dialog, Popover, etc.):
  - Overlay renders inside the shadow root, NOT leaked to document.body
  - No aria-hidden on body siblings (Radix hideOthers must not leak)
  - No scroll-lock styles injected into <head>
  - No body[data-scroll-locked] attribute
  - No body pointer-events: none
  - No focus guards injected into body
  - Escape key closes overlays
  - Focus trap works within the shadow root

The prompt below describes what the widget should display.
```

### Why this matters for retries

On the first attempt, the agent sees the full contract before writing code. On retry, it sees the error output mapped to these specific checks — "Tailwind styles are applied (computed styles are checked)" turns a cryptic `getComputedStyle` assertion failure into an actionable message: "your styles aren't reaching the shadow root."

The mock data section ensures the agent knows exactly what data it'll receive in QC and can write handling that matches (e.g., if temperatureC is 21, the widget should display something sensible for 21°C).

## 8. Step Entrypoints

### generate step (modified entrypoint.sh)

The generate step's `entrypoint.sh` changes to handle the retry context. On first attempt (`ATTEMPT=1`), it behaves like today. On retry (`ATTEMPT>1`), it feeds the previous `Widget.tsx` and errors to pi.

```bash
#!/usr/bin/env bash
set -euo pipefail

# ... (pi provider config + skeleton copy unchanged) ...

# Write AGENTS.md (the full contract from §7) ...

# Build the prompt for pi
if [ "$ATTEMPT" -gt 1 ] && [ -n "$ERROR_CONTEXT" ]; then
  # Retry: previous Widget.tsx + errors
  FULL_PROMPT="$PROMPT

--- PREVIOUS ATTEMPT FAILED ---

The previous Widget.tsx you wrote:
\`\`\`tsx
$PREVIOUS_WIDGET
\`\`\`

Errors from quality control:
$ERROR_CONTEXT

Please fix the issues and write an updated src/Widget.tsx."
else
  # First attempt: just the prompt
  FULL_PROMPT="$PROMPT"
fi

echo 'PROGRESS {"step":"generating","message":"Writing Widget.tsx… (attempt '"$ATTEMPT"')"}'
echo "==> Running pi agent (attempt $ATTEMPT)"
pi --mode json \
  --provider custom-anthropic \
  --model claude-sonnet-4-6 \
  --approve \
  "$FULL_PROMPT" 2>&1 | tee /tmp/pi-output.jsonl
PI_EXIT=${PIPESTATUS[0]}

if [ "$PI_EXIT" -ne 0 ]; then
  echo "ERROR: pi exited with code $PI_EXIT" >&2
  exit "$PI_EXIT"
fi

# Verify Widget.tsx was written
if [ ! -f src/Widget.tsx ]; then
  echo "ERROR: pi did not write src/Widget.tsx" >&2
  exit 1
fi

# Done — QC steps run in separate pods
echo "==> Generate step complete"
```

Key changes from today:
- `ATTEMPT`, `ERROR_CONTEXT`, `PREVIOUS_WIDGET` env vars — set by the workflow template
- On retry, the prompt includes the previous code and errors for incremental fixing
- No build, no upload — those are separate steps now
- PROGRESS message includes the attempt number

### QC step entrypoints

Each QC step is a thin script that emits a PROGRESS line before running:

- **static-qc pod:** `echo 'PROGRESS {"step":"static-qc","message":"Running static analysis…"}'` then runs ESLint
- **build pod:** `echo 'PROGRESS {"step":"building","message":"Bundling widget…"}'` then runs vite
- **functional-qc pod:** `echo 'PROGRESS {"step":"functional-qc","message":"Running browser tests…"}'` then runs Playwright harness
- **upload pod:** `echo 'PROGRESS {"step":"uploading","message":"Uploading to storage…"}'` then runs upload

Since `PodLogWatcher` discovers pods by `widget-id` label and streams their logs, it automatically picks up PROGRESS lines from whichever pod is running. The progress event list in Redis grows across pods — the shell sees a unified timeline.

## 9. Progress Feedback Changes

### Extended step types

The `ProgressStep` type extends to cover all pipeline steps:

```ts
export type ProgressStep =
  | "generating"
  | "static-qc"
  | "building"
  | "functional-qc"
  | "uploading";
```

### How PodLogWatcher handles multiple pods

`PodLogWatcher` already discovers pods by `widget-id` label. During the workflow, Argo creates pods sequentially (one per step). The watcher:
- Sees the generate pod start (phase=Running) → streams its logs
- Generate pod finishes → stream ends, watcher removes the entry
- Sees the static-qc pod start → streams its logs
- And so on through the pipeline

Progress events accumulate in the same Redis list (`widget:{id}:progress`) regardless of which pod emitted them. The shell sees a unified timeline.

### Retry in the progress timeline

On retry, the workflow resubmits with `attempt: N+1`. The generate pod runs again, emitting a new `generating` event with `attempt N+1` in the message. The progress list grows:

```
1. {step: "generating", message: "Writing Widget.tsx… (attempt 1)"}
2. {step: "static-qc", message: "Running static analysis…"}
3. {step: "generating", message: "Writing Widget.tsx… (attempt 2)"}  ← retry
4. {step: "static-qc", message: "Running static analysis…"}
5. {step: "building", message: "Bundling widget…"}
6. {step: "functional-qc", message: "Running browser tests…"}
7. {step: "uploading", message: "Uploading to storage…"}
```

### Shell: deriveSteps adaptation

The `STEP_ORDER` in `derive-steps.ts` extends:

```ts
const STEP_ORDER = [
  { step: "queued", name: "Queued" },
  { step: "generating", name: "Generating widget…" },
  { step: "static-qc", name: "Static analysis" },
  { step: "building", name: "Building widget…" },
  { step: "functional-qc", name: "Browser tests" },
  { step: "uploading", name: "Uploading…" },
];
```

That's the only change — `deriveSteps` already handles "latest event's step is active, steps before are done, steps after are pending." The retry case (multiple events for the same step) is already handled: the latest event's step wins, and the message shows the most recent attempt.

The step list naturally shows retries — if generating appears twice in the event list, the second occurrence's message says "(attempt 2)". The user sees the step list go backwards (generating → static-qc → generating again) which visually communicates "it failed and is retrying." No special retry UI needed.

## 10. Mock SDK for Functional QC

The functional QC harness uses a mock SDK (same as the existing `e2e/mock-sdk.ts`) that returns deterministic data. The widget renders against known inputs, and QC can assert specific rendered values.

### Mock SDK

```ts
export function createMockSdk(): HostSDK {
  return {
    weather: {
      async getCurrent() {
        return {
          location: "Test City",
          temperatureC: 21,
          windSpeedKmh: 12,
          weatherCode: 0,
          observedAt: "2026-01-01T00:00:00Z",
        };
      },
    },
    persistence: {
      async get() { return undefined; },
      async set() {},
    },
    navigate() {},
    theme: { mode: "light" },
  };
}
```

This is the exact mock SDK from `e2e/mock-sdk.ts`, bundled into the fqc image. The agent knows what data it returns (documented in AGENTS.md §7), so it can write handling that matches.

### Extensibility

As the HostSDK grows more methods (more data sources, more capabilities), the mock SDK extends alongside it. Each new method's mock return value gets documented in AGENTS.md's "QC mock data" section. The single-scenario approach (one deterministic mock per method) is sufficient until the HostSDK grows complex enough to warrant multiple test scenarios.

## 11. Images and Docker

Each step gets its own lean image. The current mega-image (`agent-dashboard-agent:dev`) splits into right-sized images.

### Image breakdown

| Image | Base | Contents | Network |
|---|---|---|---|
| `agent-dashboard-agent` | node:24-slim | pi, skeleton (source + node_modules), entrypoint.sh | LLM proxy only |
| `agent-dashboard-qc` | node:24-slim | QC package (ESLint, eslint.config.js, run.mjs) | None |
| `agent-dashboard-builder` | node:24-slim | Skeleton node_modules (vite, tailwind, react, etc.) + copy-manifest.mjs | None |
| `agent-dashboard-fqc` | node:24-slim + Playwright | Playwright + Chromium pre-baked + harness (mock-sdk, assertion suite) | None |
| `agent-dashboard-uploader` | node:24-slim | upload.mjs + @aws-sdk/client-s3 | Garage only |

### Builder image approach

The builder image contains the skeleton's `node_modules` (vite, tailwind, react, radix, etc.) at a known path. The generate step copies the full skeleton to the PVC (`cp -r /skeleton/. /workspace`), including config files (`vite.config.ts`, `tailwind.config.ts`, `tsconfig.json`, `postcss.config.js`). The builder's entrypoint symlinks its `node_modules` into `/workspace/node_modules` before running `vite build`.

### Functional QC image

The fqc image contains:
- Playwright + browser binaries (pre-downloaded via `PLAYWRIGHT_BROWSERS_PATH`)
- The harness: a small server that loads the built widget in a page, the mock SDK, and the assertion suite (adapted from `e2e/widget.spec.ts`)
- A test runner script that takes the path to `widget.js` and `manifest.json` (on the PVC), loads them in the harness, runs assertions, exits 0/1

The harness is a standalone Playwright script — not the monorepo's test runner. It bundles the assertions from `e2e/widget.spec.ts` into a single self-contained script that runs against any widget artifact.

### Build pipeline for images

The monorepo's `scripts/image-build.sh` extends to build all 5 images. Each image has its own Dockerfile in its package directory (or a shared `docker/` directory).

## 12. Testing

### Unit tests (unchanged packages)

**Orchestrator:**
- `JobDispatcher` tests: verify it builds the correct Argo Workflow manifest (parameters, template ref, labels, activeDeadlineSeconds). Mock the Argo API client via `withClients()` — same pattern as today.
- `JobWatcher` tests: informer fires with a workflow object. Verify Succeeded → ready, Failed/Error → failed with error message. Same pattern as today, different resource shape.
- `QueueConsumer` tests: unchanged — it doesn't know about Argo, just calls dispatch + watch.
- `ProgressWriter`, `parseLogLine`, `PodLogWatcher`: unchanged — they're step-agnostic.

**Backend:**
- `ProgressStore`, `widgets.controller.spec.ts`: unchanged.

**Shell:**
- `deriveSteps.spec.ts`: extend with the new steps (static-qc, functional-qc). Add test cases for retry scenario (generating appears twice, second occurrence is active).

### New tests for the pipeline

**Agent entrypoint (generate step):**
- No unit tests (bash). Integration: verify PROGRESS lines appear with attempt number on retry, verify `ERROR_CONTEXT` and `PREVIOUS_WIDGET` are passed to pi correctly.

**QC step scripts:**
- `static-qc`: the existing `packages/qc/__fixtures__/run.mjs` test validates ESLint rules against fixture files. Unchanged.
- `build`: verify that `vite build` succeeds when the skeleton + a valid `Widget.tsx` are on the PVC. Tested via the monorepo's existing `pnpm build:widget`.
- `functional-qc`: the existing `e2e/widget.spec.ts` assertions move into the fqc harness. Tested by running the fqc image against a known-good widget.

**Argo Workflow template:**
- No unit tests (YAML). Integration: submit a workflow with a test widget, verify it completes through all steps. Tested in the cluster.
- Retry: submit a workflow with a deliberately broken prompt, verify it retries up to `max-attempts` then fails.

### Acknowledged gaps

- **Argo workflow retry loop** — relies on Argo's own resubmit mechanism. Tested manually in-cluster until we have a staging environment.
- **Inter-pod artifact passing via PVC** — relies on k8s volume mounting. Tested in-cluster.
- **End-to-end pipeline** — agent → QC → build → QC → upload → ready. Requires a running cluster with Argo. This is the integration test that validates everything works together.

## 13. Migration and Scope

### What this replaces

| Today | After |
|---|---|
| `JobDispatcher` creates `batch/v1 Job` | Creates Argo `Workflow` from template |
| `JobWatcher` watches `batch/v1/jobs` | Watches `argoproj.io/v1alpha1/workflows` |
| Single `entrypoint.sh` does everything | 5 step entrypoints, one per pod |
| Single agent image with everything | 5 lean images, right-sized per step |
| No QC in the pipeline | Static QC + build + functional QC as pipeline steps |
| No retry loop | Argo workflow resubmits with error context + previous code |
| `maxAttempts` not configurable | Per-widget, default 3 |
| Agent doesn't know QC contract or mock data | Full contract in AGENTS.md |

### What stays

| Component | Why |
|---|---|
| `QueueConsumer` | Same loop: BLPOP → dispatch → watch |
| `ProgressWriter` / `parseLogLine` / `PodLogWatcher` | Step-agnostic, discovers pods by label |
| `ProgressStore` / `GET /widgets/:id/progress` | Reads from Redis, doesn't care what wrote it |
| `WidgetCard` + `deriveSteps` | Polls progress, renders step list (extended with new steps) |
| `packages/qc` ESLint rules | Run in the static-qc pod |
| `e2e/widget.spec.ts` assertions | Move into the fqc harness |

### New infrastructure required

1. **Argo Workflows** installed on the cluster (Helm chart)
2. **Argo WorkflowTemplate** `widget-pipeline` deployed to the cluster
3. **5 Docker images** built from the monorepo
4. **NetworkPolicies** per step — agent pod network-dead, upload pod Garage egress, QC/build pods no network

### PVC lifecycle on deletion

When a widget is deleted via `DELETE /widgets/:id`, we clean up Redis keys (already handled). The PVC is auto-deleted by Argo when the workflow completes (`ttlStrategy` + `volumeClaimTemplates` are lifecycle-coupled to the workflow). If the widget is still running when deleted, the orchestrator should delete the Argo Workflow (which cascades to the PVC). This extends the existing `DELETE` handler to also terminate the workflow — but only if it's still running.

### Implementation order

1. **Argo infrastructure** — install Argo on the cluster, create the WorkflowTemplate, build the 5 images
2. **Orchestrator changes** — `JobDispatcher` and `JobWatcher` switch from Jobs to Workflows. `QueueConsumer` passes `maxAttempts`
3. **Step entrypoints** — split `entrypoint.sh` into 5 step scripts. Wire QC steps into the pipeline
4. **AGENTS.md contract** — expand with QC contract, HostSDK interface, mock data
5. **Retry loop** — workflow resubmit logic with error context + previous Widget.tsx
6. **Progress feedback** — extend `deriveSteps` with new steps, update step entrypoints to emit PROGRESS lines
7. **Delete cleanup** — extend `DELETE` to terminate running workflows

Each phase produces a working (if incomplete) system. Phase 2 alone gives us Argo-based dispatch without the retry loop — the pipeline runs once, same as today, just through Argo.

## 14. Scope

**In scope:**
- Argo Workflow pipeline with 5 steps (generate, static-qc, build, functional-qc, upload)
- Shared PVC for artifact passing (swappable to S3 later)
- Retry loop with error context + previous Widget.tsx feedback (configurable max attempts, default 3)
- AGENTS.md expanded with full QC contract, HostSDK interface, and mock data
- 5 lean Docker images, one per step
- Orchestrator changes: JobDispatcher → Argo Workflows, JobWatcher → Workflow status
- Progress feedback extended with new steps
- Delete cleanup for running workflows

**Out of scope:**
- S3 artifact passing (design is swappable; PVC first)
- Multiple QC data scenarios (single mock scenario until HostSDK grows)
- New HostSDK methods (weather.getCurrent is the only data method today; design is extensible)
- Argo Events or event-driven triggers (we use the Redis queue + QueueConsumer)
- Workflow-level parallelism (multiple widgets run concurrently as separate workflows, but steps within a widget are sequential)

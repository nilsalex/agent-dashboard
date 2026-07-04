# QC Pipeline Phases 3-6: 5-Step Split, AGENTS.md Contract, Retry Recursion, Progress Feedback

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single-pod `entrypoint.sh` pipeline with the 5-step Argo Workflow (generate → static-qc → build → functional-qc → upload), wire QC into the pipeline, expand `AGENTS.md` with the full QC contract, implement a recursive retry loop with error context + previous Widget.tsx feedback, and extend progress feedback with the new steps.

**Architecture:** The `widget-pipeline` WorkflowTemplate gains 5 step templates connected by a shared `workspace` PVC (`/workspace`). Each step is its own pod with right-sized image and `widget-id` pod label (set automatically by Argo from the workflow's labels). The generate step copies the skeleton to the PVC and writes `src/Widget.tsx`; static-qc runs ESLint; build runs `vite build`; functional-qc runs a self-contained Playwright harness against the built `dist/widget.js`; upload pushes `dist/` to Garage. A recursive retry template calls itself with `attempt+1`, `error-context`, and `previous-widget` parameters (captured via step outputs) when any QC step fails and `attempt < max-attempts`. The orchestrator is unchanged — it still dispatches one Workflow and watches its final phase.

**Tech Stack:** Argo Workflows (recursion pattern), ESLint, Playwright, vite, Docker (multi-stage builds), vitest, NestJS, React

---

## Recursion Design (replaces the spec's "resubmit itself")

The spec's §5 says "the workflow resubmits itself on failure." Argo's documented mechanism for this is **template recursion** ([docs](https://argo-workflows.readthedocs.io/en/latest/walk-through/recursion/)). A template invokes itself by name as a step, guarded by a `when:` condition. Parameters flow through `inputs.parameters` and step outputs (`steps.<name>.outputs.result`, `steps.<name>.outputs.parameters.<name>`).

### Template shape

```
main(attempt, max-attempts, error-context, previous-widget, prompt, widget-id)
  └─ retry-wrapper
       ├─ generate           → outputs: previous-widget (Widget.tsx contents)
       ├─ static-qc            (when: true)
       │   outputs.result = stderr/stdout (captured on failure)
       ├─ build                (when: static-qc succeeded)
       │   outputs.result = build log
       ├─ functional-qc        (when: build succeeded)
       │   outputs.result = test output
       ├─ upload               (when: functional-qc succeeded)
       └─ retry-or-done
            when: any QC failed AND attempt < max-attempts
            template: retry-wrapper   ← recursive call
            arguments:
              attempt: "{{=asInt(inputs.parameters['attempt']) + 1}}"
              error-context: "{{=steps['static-qc'].outputs.result ?? steps['build'].outputs.result ?? steps['functional-qc'].outputs.result}}"
              previous-widget: "{{steps.generate.outputs.parameters['widget-src']}}"
```

Key Argo mechanics this relies on (verified in [variables docs](https://argo-workflows.readthedocs.io/en/latest/variables/)):
- `steps.<NAME>.outputs.result` — stdout of a container/script step (used for error context)
- `outputs.parameters.<NAME>.valueFrom.path` — file path the step writes a parameter value to (used for previous-widget, reading `/workspace/src/Widget.tsx`)
- `when:` with expression tags `{{= ... }}` and `asInt()` for arithmetic on the attempt counter
- Skipped steps' `outputs.result` resolves to `nil`; the `??` operator picks the first non-nil failure output ([Skipped/Omitted Node outputs](https://argo-workflows.readthedocs.io/en/latest/variables/#outputs-of-skipped-and-omitted-nodes))

### What the orchestrator sees

`JobWatcher` watches the top-level Workflow's `status.phase`. On recursion, the same Workflow resource continues running — phase stays `Running` until either `upload` succeeds (phase → `Succeeded`) or retries are exhausted (phase → `Failed`). No orchestrator changes needed. The pod-label-based `PodLogWatcher` discovers each step's pod by `widget-id` and streams PROGRESS lines from all of them into one Redis list.

---

## File Structure

**Workflow template** (`k8s/`):
- Modify: `k8s/argo-workflow-template.yaml` — full 5-step template with PVC, recursion, step outputs

**Agent image** (`packages/agent/`):
- Modify: `packages/agent/entrypoint.sh` — generate-only entrypoint, reads retry env vars, writes expanded AGENTS.md
- Modify: `packages/agent/Dockerfile` — drop upload.mjs and the build/upload steps from the image (generate-only now)

**QC image** (`packages/qc/`):
- Create: `packages/qc/Dockerfile` — image bundling ESLint config + `run.mjs`
- No code changes — `packages/qc/src/run.mjs` already exits non-zero on violations

**Builder image** (`packages/widget-skeleton/`):
- Create: `packages/widget-skeleton/Dockerfile` — image with pre-built `node_modules` for the build step
- Create: `packages/widget-skeleton/scripts/build-entrypoint.sh` — symlinks `/node_modules` into `/workspace/node_modules`, runs `vite build`, copies manifest

**Functional QC image** (`packages/fqc/` — new package):
- Create: `packages/fqc/package.json`
- Create: `packages/fqc/run-tests.mjs` — standalone Playwright script (loads built widget + mock SDK, runs assertions)
- Create: `packages/fqc/mock-sdk.ts` — copy of `e2e/mock-sdk.ts` (kept in sync; could be a workspace dep later)
- Create: `packages/fqc/harness.html` — page shell that loads `/workspace/dist/widget.js` and mounts `<ai-widget>` with the mock SDK
- Create: `packages/fqc/Dockerfile` — node:24 + Playwright + Chromium pre-baked

**Uploader image** (`packages/uploader/` — new package):
- Create: `packages/uploader/package.json`
- Create: `packages/uploader/upload.mjs` — moved from `packages/agent/upload.mjs`, reads `WIDGET_ID` env
- Create: `packages/uploader/Dockerfile`

**Image build** (`scripts/`):
- Modify: `scripts/image-build.sh` — build all 5 images and load into kind

**Cluster scripts** (`scripts/`):
- Modify: `scripts/cluster-up.sh` — no change (WorkflowTemplate applied already; just rebuilt)
- Verify: `scripts/cluster-update.sh` — no change

**Shell** (`packages/shell/`):
- Modify: `packages/shell/src/api.ts` — extend `ProgressStep` with `static-qc` and `functional-qc`
- Modify: `packages/shell/src/derive-steps.ts` — extend `STEP_ORDER`
- Modify: `packages/shell/src/derive-steps.spec.ts` — add test cases for new steps and retry scenario

**Orchestrator** (`packages/orchestrator/`):
- Modify: `packages/orchestrator/src/store/progress-writer.ts` — extend `ProgressStep` type
- Modify: `packages/orchestrator/src/jobs/parse-log-line.ts` — extend `VALID_STEPS` set
- Verify: existing tests still pass (no new tests needed — these are type extensions only)

**Backend** (`packages/backend/`):
- Modify: `packages/backend/src/widgets/progress-store.ts` — extend `ProgressStep` type

---

## Task 1: Add new ProgressStep values across all three definitions

**Files:**
- Modify: `packages/orchestrator/src/store/progress-writer.ts`
- Modify: `packages/backend/src/widgets/progress-store.ts`
- Modify: `packages/shell/src/api.ts`

There are three copies of the `ProgressStep` type (orchestrator write-side, backend read-side, shell). All three must gain `static-qc` and `functional-qc`. The existing `verifying` value is removed — it was a placeholder for the single-pod pipeline and is replaced by the two QC steps. Renaming rather than adding keeps the type honest about what steps exist.

- [ ] **Step 1: Update orchestrator ProgressStep**

In `packages/orchestrator/src/store/progress-writer.ts`, change:

```ts
export type ProgressStep = "generating" | "building" | "verifying" | "uploading";
```

to:

```ts
export type ProgressStep =
  | "generating"
  | "static-qc"
  | "building"
  | "functional-qc"
  | "uploading";
```

- [ ] **Step 2: Update backend ProgressStep**

In `packages/backend/src/widgets/progress-store.ts`, change the `ProgressStep` type to the same value:

```ts
export type ProgressStep =
  | "generating"
  | "static-qc"
  | "building"
  | "functional-qc"
  | "uploading";
```

- [ ] **Step 3: Update shell ProgressStep**

In `packages/shell/src/api.ts`, change:

```ts
export type ProgressStep = "generating" | "building" | "verifying" | "uploading";
```

to:

```ts
export type ProgressStep =
  | "generating"
  | "static-qc"
  | "building"
  | "functional-qc"
  | "uploading";
```

- [ ] **Step 4: Verify orchestrator builds**

Run: `pnpm --filter @agent-dashboard/orchestrator build`
Expected: builds with no errors

- [ ] **Step 5: Verify backend builds**

Run: `pnpm --filter @agent-dashboard/backend build`
Expected: builds with no errors

- [ ] **Step 6: Commit**

```bash
git add packages/orchestrator/src/store/progress-writer.ts packages/backend/src/widgets/progress-store.ts packages/shell/src/api.ts
git commit -m "feat: extend ProgressStep with static-qc and functional-qc steps"
```

---

## Task 2: Update parseLogLine to accept the new step values

**Files:**
- Modify: `packages/orchestrator/src/jobs/parse-log-line.ts`

`parseLogLine` validates the `step` field against a set of known values. It must accept the new `static-qc` and `functional-qc` values, and reject the removed `verifying`.

- [ ] **Step 1: Read the current parse-log-line.ts**

Read `packages/orchestrator/src/jobs/parse-log-line.ts` to see the exact `VALID_STEPS` set.

- [ ] **Step 2: Update VALID_STEPS**

In `packages/orchestrator/src/jobs/parse-log-line.ts`, find the `VALID_STEPS` set (or equivalent validation) and change it to:

```ts
const VALID_STEPS = new Set<string>([
  "generating",
  "static-qc",
  "building",
  "functional-qc",
  "uploading",
]);
```

(Remove `"verifying"` if present.)

- [ ] **Step 3: Run orchestrator tests**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS — existing `parse-log-line.spec.ts` tests for `generating`, `building`, `uploading` still pass. If any test fixture uses `"verifying"`, update it to `"functional-qc"`.

- [ ] **Step 4: Commit**

```bash
git add packages/orchestrator/src/jobs/parse-log-line.ts
git commit -m "feat(orchestrator): parseLogLine accepts static-qc and functional-qc steps"
```

---

## Task 3: Update deriveSteps with the new step order

**Files:**
- Modify: `packages/shell/src/derive-steps.ts`
- Modify: `packages/shell/src/derive-steps.spec.ts`

The `STEP_ORDER` array drives the step list UI. It must reflect the new 5-step pipeline. The existing `verifying` step is replaced by `static-qc` and `functional-qc` (static-qc runs before build, functional-qc after build).

- [ ] **Step 1: Update STEP_ORDER**

In `packages/shell/src/derive-steps.ts`, change:

```ts
const STEP_ORDER: { step: ProgressStep | "queued"; name: string }[] = [
  { step: "queued", name: "Queued" },
  { step: "generating", name: "Generating widget…" },
  { step: "building", name: "Building widget…" },
  { step: "verifying", name: "Verifying…" },
  { step: "uploading", name: "Uploading…" },
];
```

to:

```ts
const STEP_ORDER: { step: ProgressStep | "queued"; name: string }[] = [
  { step: "queued", name: "Queued" },
  { step: "generating", name: "Generating widget…" },
  { step: "static-qc", name: "Static analysis" },
  { step: "building", name: "Building widget…" },
  { step: "functional-qc", name: "Browser tests" },
  { step: "uploading", name: "Uploading…" },
];
```

- [ ] **Step 2: Update the test helper and STEP_NAMES**

In `packages/shell/src/derive-steps.spec.ts`, change the `STEP_NAMES` constant:

```ts
const STEP_NAMES = [
  "Queued",
  "Generating widget…",
  "Static analysis",
  "Building widget…",
  "Browser tests",
  "Uploading…",
];
```

- [ ] **Step 3: Update the "has exactly 5 steps" test**

In `packages/shell/src/derive-steps.spec.ts`, the test `it("has exactly 5 steps", ...)` now expects 6 steps. Change:

```ts
it("has exactly 5 steps", () => {
  const steps = deriveSteps([], "pending");
  expect(steps).toHaveLength(5);
  expect(steps.map((s) => s.name)).toEqual(STEP_NAMES);
});
```

to:

```ts
it("has exactly 6 steps", () => {
  const steps = deriveSteps([], "pending");
  expect(steps).toHaveLength(6);
  expect(steps.map((s) => s.name)).toEqual(STEP_NAMES);
});
```

- [ ] **Step 4: Update the "all done when ready" test fixture**

In `packages/shell/src/derive-steps.spec.ts`, the "shows all done when status is ready" test uses events with `verifying`. Change:

```ts
const events = [
  event("generating", "Writing…", "t1"),
  event("building", "Bundling…", "t2"),
  event("verifying", "Checking…", "t3"),
  event("uploading", "Uploading…", "t4"),
];
```

to:

```ts
const events = [
  event("generating", "Writing…", "t1"),
  event("static-qc", "Linting…", "t2"),
  event("building", "Bundling…", "t3"),
  event("functional-qc", "Testing…", "t4"),
  event("uploading", "Uploading…", "t5"),
];
```

- [ ] **Step 5: Add a test for the retry scenario**

Append to `packages/shell/src/derive-steps.spec.ts` (before the closing `});`):

```ts
it("shows retry as generating re-appearing after static-qc in the event list", () => {
  // On retry, the generate step runs again, so events contain generating twice.
  // deriveSteps uses the LATEST event's step as active — the second generating.
  const events = [
    event("generating", "Writing Widget.tsx… (attempt 1)", "t1"),
    event("static-qc", "Running static analysis…", "t2"),
    event("generating", "Writing Widget.tsx… (attempt 2)", "t3"),
  ];
  const steps = deriveSteps(events, "running");
  expect(steps[1].status).toBe("active");
  expect(steps[1].message).toBe("Writing Widget.tsx… (attempt 2)");
  // static-qc (index 2) is before the active step (index 1) in STEP_ORDER,
  // so the active step went backwards. deriveSteps marks anything before
  // the active index as done. This is acceptable — the message communicates
  // the retry to the user.
  expect(steps[0].status).toBe("done");
});
```

- [ ] **Step 6: Run shell tests**

Run: `pnpm --filter @agent-dashboard/shell test`
Expected: PASS (all tests, including the new retry case)

- [ ] **Step 7: Commit**

```bash
git add packages/shell/src/derive-steps.ts packages/shell/src/derive-steps.spec.ts
git commit -m "feat(shell): deriveSteps with static-qc, functional-qc, and retry case"
```

---

## Task 4: Rewrite the generate entrypoint to be generate-only with retry context

**Files:**
- Modify: `packages/agent/entrypoint.sh`

The current `entrypoint.sh` does generate + build + upload in one pod. Phases 3-6 splits this: the generate step only writes `src/Widget.tsx` to `/workspace`. Build, QC, and upload are separate pods. The entrypoint also reads `ATTEMPT`, `ERROR_CONTEXT`, and `PREVIOUS_WIDGET` env vars (set by the workflow template) to construct the retry prompt.

- [ ] **Step 1: Replace entrypoint.sh content**

Replace the entire content of `packages/agent/entrypoint.sh` with:

```bash
#!/usr/bin/env bash
set -euo pipefail

echo "==> Writing pi provider config"
mkdir -p /home/agent/.pi/agent
cat > /home/agent/.pi/agent/models.json << EOF
{
  "providers": {
    "custom-anthropic": {
      "baseUrl": "${PI_PROVIDER_BASE_URL}",
      "apiKey": "${PI_PROVIDER_API_KEY}",
      "api": "anthropic-messages",
      "models": [
        {
          "id": "claude-sonnet-4-6",
          "name": "Claude Sonnet 4.6",
          "input": ["text", "image"],
          "contextWindow": 200000,
          "maxTokens": 64000
        }
      ]
    }
  }
}
EOF

echo "==> Copying skeleton to fresh workspace"
cp -r /skeleton/. /workspace
cd /workspace

echo "==> Writing AGENTS.md"
cat > AGENTS.md << 'AGENTSEOF'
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
AGENTSEOF

# Build the prompt for pi
if [ "${ATTEMPT:-1}" -gt 1 ] && [ -n "${ERROR_CONTEXT:-}" ]; then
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
  FULL_PROMPT="$PROMPT"
fi

echo "PROGRESS {\"step\":\"generating\",\"message\":\"Writing Widget.tsx… (attempt ${ATTEMPT:-1})\"}"
echo "==> Running pi agent (attempt ${ATTEMPT:-1})"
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

echo "==> Verifying Widget.tsx was written"
if [ ! -f src/Widget.tsx ]; then
  echo "ERROR: pi did not write src/Widget.tsx" >&2
  exit 1
fi

echo "==> Generate step complete — QC steps run in separate pods"
```

- [ ] **Step 2: Verify the script is valid bash**

Run: `bash -n packages/agent/entrypoint.sh`
Expected: no output (syntax OK)

- [ ] **Step 3: Commit**

```bash
git add packages/agent/entrypoint.sh
git commit -m "feat(agent): generate-only entrypoint with retry context + expanded AGENTS.md"
```

---

## Task 5: Trim the agent Dockerfile to generate-only

**Files:**
- Modify: `packages/agent/Dockerfile`

The agent image no longer needs `@aws-sdk/client-s3` or `upload.mjs` — upload is a separate pod now. The skeleton copy and pi setup stay. The image stays focused: pi + skeleton + entrypoint.

- [ ] **Step 1: Read the current Dockerfile**

Read `packages/agent/Dockerfile` to confirm the current structure (builder stage with `@aws-sdk/client-s3`, runtime stage copying `/upload.mjs`).

- [ ] **Step 2: Remove the AWS SDK install from the builder stage**

In `packages/agent/Dockerfile`, delete the block:

```dockerfile
# Install @aws-sdk/client-s3 for upload script
WORKDIR /sdk
RUN echo '{"type":"module"}' > package.json && \
    npm install --ignore-scripts @aws-sdk/client-s3
```

- [ ] **Step 3: Remove the SDK copy from the runtime stage**

In `packages/agent/Dockerfile`, delete the line:

```dockerfile
# Copy AWS SDK into root node_modules so /upload.mjs (ESM) can resolve it
COPY --from=builder /sdk/node_modules /node_modules
```

- [ ] **Step 4: Remove the upload.mjs copy from the runtime stage**

In `packages/agent/Dockerfile`, delete the line:

```dockerfile
# Copy upload script
COPY packages/agent/upload.mjs /upload.mjs
```

- [ ] **Step 5: Verify the Dockerfile builds**

Run: `docker build -t agent-dashboard-agent:dev -f packages/agent/Dockerfile . 2>&1 | tail -20`
Expected: builds with no errors

- [ ] **Step 6: Commit**

```bash
git add packages/agent/Dockerfile
git commit -m "chore(agent): trim Dockerfile to generate-only (drop AWS SDK + upload.mjs)"
```

---

## Task 6: Create the QC image Dockerfile

**Files:**
- Create: `packages/qc/Dockerfile`

A lean image: node:24-slim + the QC package's ESLint config and `run.mjs`. No network access needed. The entrypoint runs `node /qc/run.mjs <path-to-Widget.tsx>`.

- [ ] **Step 1: Create packages/qc/Dockerfile**

Create `packages/qc/Dockerfile`:

```dockerfile
FROM node:24-slim

WORKDIR /qc

COPY packages/qc/package.json packages/qc/eslint.config.js ./
COPY packages/qc/src ./src

RUN npm install --ignore-scripts --omit=dev

ENTRYPOINT ["node", "/qc/src/run.mjs"]
```

- [ ] **Step 2: Verify the Dockerfile builds**

Run: `docker build -t agent-dashboard-qc:dev -f packages/qc/Dockerfile . 2>&1 | tail -20`
Expected: builds with no errors

- [ ] **Step 3: Commit**

```bash
git add packages/qc/Dockerfile
git commit -m "chore(qc): add Dockerfile for static-qc image"
```

---

## Task 7: Create the builder image with build-entrypoint.sh

**Files:**
- Create: `packages/widget-skeleton/scripts/build-entrypoint.sh`
- Create: `packages/widget-skeleton/Dockerfile`

The builder image contains the skeleton's `node_modules` (vite, tailwind, react, radix) at `/node_modules`. The entrypoint symlinks it into `/workspace/node_modules` before running `vite build`. This avoids re-installing deps on every widget build.

- [ ] **Step 1: Create build-entrypoint.sh**

Create `packages/widget-skeleton/scripts/build-entrypoint.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail

cd /workspace

echo "==> Symlinking pre-built node_modules"
ln -sfn /node_modules /workspace/node_modules

echo 'PROGRESS {"step":"building","message":"Bundling widget…"}'
echo "==> Running vite build"
node_modules/.bin/vite build

echo "==> Copying manifest"
node scripts/copy-manifest.mjs

echo "==> Verifying build output"
if [ ! -f dist/widget.js ] || [ ! -f dist/manifest.json ]; then
  echo "ERROR: build did not produce expected output files" >&2
  exit 1
fi

echo "==> Build step complete"
```

- [ ] **Step 2: Create the builder Dockerfile**

Create `packages/widget-skeleton/Dockerfile`:

```dockerfile
FROM node:24-slim AS builder

RUN npm install -g pnpm@11.5.3

WORKDIR /build
COPY pnpm-workspace.yaml ./
COPY package.json ./
COPY tsconfig.base.json ./
COPY packages/runtime packages/runtime/
COPY packages/widget-skeleton packages/widget-skeleton/

RUN pnpm install --no-frozen-lockfile --ignore-scripts

WORKDIR /build/packages/widget-skeleton
RUN node_modules/.bin/vite build && node scripts/copy-manifest.mjs

# Self-contained node_modules (no workspace: symlinks)
WORKDIR /skeleton
RUN cp -r /build/packages/widget-skeleton/. . && \
    node -e " \
      const fs = require('fs'); \
      const pkg = JSON.parse(fs.readFileSync('package.json')); \
      delete pkg.dependencies['@agent-dashboard/runtime']; \
      fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2)); \
    " && \
    rm -rf node_modules/.bin node_modules/.modules.yaml node_modules/.package-lock.json && \
    npm install --ignore-scripts 2>&1 | tail -5 && \
    mkdir -p node_modules/@agent-dashboard && \
    cp -r /build/packages/runtime node_modules/@agent-dashboard/runtime

FROM node:24-slim

COPY --from=builder /skeleton/node_modules /node_modules
COPY packages/widget-skeleton/scripts/build-entrypoint.sh /build-entrypoint.sh
RUN chmod +x /build-entrypoint.sh

ENTRYPOINT ["/build-entrypoint.sh"]
```

- [ ] **Step 3: Verify the shell script is valid**

Run: `bash -n packages/widget-skeleton/scripts/build-entrypoint.sh`
Expected: no output (syntax OK)

- [ ] **Step 4: Verify the Dockerfile builds**

Run: `docker build -t agent-dashboard-builder:dev -f packages/widget-skeleton/Dockerfile . 2>&1 | tail -20`
Expected: builds with no errors

- [ ] **Step 5: Commit**

```bash
git add packages/widget-skeleton/scripts/build-entrypoint.sh packages/widget-skeleton/Dockerfile
git commit -m "chore(builder): add builder image + build-entrypoint.sh"
```

---

## Task 8: Create the functional QC package (fqc)

**Files:**
- Create: `packages/fqc/package.json`
- Create: `packages/fqc/mock-sdk.ts`
- Create: `packages/fqc/harness.html`
- Create: `packages/fqc/run-tests.mjs`
- Create: `packages/fqc/Dockerfile`

The fqc image bundles Playwright + Chromium and a self-contained test script. The script starts a tiny static file server serving `/workspace/dist/` and `/workspace/harness.html`, loads the built widget with the mock SDK, and runs the same assertions as `e2e/widget.spec.ts`. Exits 0 on pass, non-zero on fail.

- [ ] **Step 1: Create package.json**

Create `packages/fqc/package.json`:

```json
{
  "name": "@agent-dashboard/fqc",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node run-tests.mjs /workspace/dist/widget.js /workspace/dist/manifest.json"
  },
  "dependencies": {
    "playwright": "1.61.0"
  }
}
```

- [ ] **Step 2: Create mock-sdk.ts (copy of e2e/mock-sdk.ts)**

Create `packages/fqc/mock-sdk.ts` with the same content as `e2e/mock-sdk.ts`:

```ts
import type { HostSDK } from "@agent-dashboard/runtime";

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
      async get() {
        return undefined;
      },
      async set() {},
    },
    navigate() {},
    theme: { mode: "light" },
  };
}
```

- [ ] **Step 3: Create harness.html**

Create `packages/fqc/harness.html`:

```html
<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <title>fqc harness</title>
  </head>
  <body>
    <div id="root"></div>
    <script src="/widget.js"></script>
    <script type="module">
      const { createMockSdk } = await import("/mock-sdk.js");
      window.AiWidgetBundle.register(createMockSdk());
      const el = document.createElement("ai-widget");
      document.getElementById("root").appendChild(el);
    </script>
  </body>
</html>
```

Note: the fqc image bundles `mock-sdk.ts` compiled to `mock-sdk.js` at the server root. The runtime type import is erased by the build.

- [ ] **Step 4: Create run-tests.mjs**

Create `packages/fqc/run-tests.mjs`:

```js
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, join, normalize } from "node:path";

const WIDGET_JS = process.argv[2] ?? "/workspace/dist/widget.js";
const MANIFEST_JSON = process.argv[3] ?? "/workspace/dist/manifest.json";
const HARNESS_HTML = process.argv[4] ?? "/workspace/fqc/harness.html";
const MOCK_SDK_JS = process.argv[5] ?? "/workspace/fqc/mock-sdk.js";

const MIME = {
  ".js": "text/javascript",
  ".html": "text/html",
  ".json": "application/json",
};

async function startServer(port) {
  const root = resolve(WIDGET_JS, ".."); // /workspace/dist
  const server = createServer(async (req, res) => {
    try {
      let filePath;
      const url = new URL(req.url, `http://localhost:${port}`);
      if (url.pathname === "/") filePath = HARNESS_HTML;
      else if (url.pathname === "/widget.js") filePath = WIDGET_JS;
      else if (url.pathname === "/manifest.json") filePath = MANIFEST_JSON;
      else if (url.pathname === "/mock-sdk.js") filePath = MOCK_SDK_JS;
      else {
        // Serve other files from the dist root (e.g. css)
        filePath = normalize(join(root, url.pathname));
        if (!filePath.startsWith(root)) {
          res.statusCode = 403;
          res.end("forbidden");
          return;
        }
      }
      const data = await readFile(filePath);
      res.setHeader("content-type", MIME[extname(filePath)] ?? "application/octet-stream");
      res.end(data);
    } catch (err) {
      res.statusCode = 404;
      res.end(String(err.message ?? err));
    }
  });
  await new Promise((r) => server.listen(port, r));
  return server;
}

const failures = [];
function check(name, ok, detail) {
  if (ok) console.log(`  ✓ ${name}`);
  else {
    console.error(`  ✗ ${name}: ${detail ?? "failed"}`);
    failures.push(name);
  }
}

const browser = await chromium.launch();
const page = await browser.newPage();

const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text());
});
page.on("pageerror", (err) => consoleErrors.push(err.message));

const port = 9876;
const server = await startServer(port);

console.log('PROGRESS {"step":"functional-qc","message":"Running browser tests…"}');
console.log("==> Loading harness");
await page.goto(`http://localhost:${port}/`);

try {
  const host = page.locator("ai-widget");
  await host.waitFor({ timeout: 15_000 });

  // 1. Renders non-empty DOM inside the shadow root
  const childCount = await host.evaluate((el) => {
    const root = el.shadowRoot;
    return root ? root.children.length : 0;
  });
  check("renders non-empty shadow root", childCount > 0, `childCount=${childCount}`);

  // 2. Tailwind styles applied (computed bg on a card element)
  const card = host.locator("[data-testid='card']");
  const cardVisible = await card.isVisible().catch(() => false);
  if (cardVisible) {
    const bg = await card.evaluate((el) => getComputedStyle(el).backgroundColor);
    check("tailwind styles applied (computed bg != transparent)", bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent", `bg=${bg}`);
  } else {
    check("card visible", false, "no [data-testid=card] element");
  }

  // 3. No console errors
  check("no console errors", consoleErrors.length === 0, consoleErrors.join("; "));

  // 4. Overlay leak checks (only if the widget has an open-dialog trigger)
  const openBtn = host.locator("[data-testid='open-dialog']");
  if (await openBtn.count().catch(() => 0) > 0) {
    await openBtn.click();
    const dialogVisible = await host.locator("[role='dialog']").isVisible().catch(() => false);
    check("dialog renders inside shadow root", dialogVisible, "no [role=dialog] in shadow");

    const bodyDialogCount = await page.locator("body > [role=dialog]").count();
    check("no dialog leaked to body", bodyDialogCount === 0, `count=${bodyDialogCount}`);

    const ariaHidden = await page.locator("body > [aria-hidden='true']").count();
    check("no aria-hidden on body siblings", ariaHidden === 0, `count=${ariaHidden}`);

    const scrollLockStyle = await page.locator('head > style:has-text("with-scroll-bars-hidden")').count();
    check("no scroll-lock style in head", scrollLockStyle === 0, `count=${scrollLockStyle}`);

    const bodyScrollLocked = await page.locator("body[data-scroll-locked]").count();
    check("no body[data-scroll-locked]", bodyScrollLocked === 0, `count=${bodyScrollLocked}`);

    const bodyPointerEvents = await page.evaluate(() => getComputedStyle(document.body).pointerEvents);
    check("body pointer-events not disabled", bodyPointerEvents !== "none", `pointerEvents=${bodyPointerEvents}`);

    const focusGuards = await page.locator("body > [data-radix-focus-guard]").count();
    check("no focus guards in body", focusGuards === 0, `count=${focusGuards}`);

    await page.keyboard.press("Escape");
    const dialogClosed = await host.locator("[role='dialog']").isHidden().catch(() => true);
    check("Escape closes dialog", dialogClosed, "dialog still visible after Escape");
  } else {
    console.log("  (skipping overlay checks — no [data-testid=open-dialog] trigger)");
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length > 0) {
  console.error(`\n==> ${failures.length} functional QC check(s) failed: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\n==> All functional QC checks passed");
process.exit(0);
```

- [ ] **Step 5: Create the fqc Dockerfile**

Create `packages/fqc/Dockerfile`:

```dockerfile
FROM node:24-slim

WORKDIR /workspace/fqc

COPY packages/fqc/package.json ./
COPY packages/fqc/run-tests.mjs ./
COPY packages/fqc/harness.html ./
COPY e2e/mock-sdk.ts ./mock-sdk.ts

RUN npm install --ignore-scripts && \
    npx playwright install --with-deps chromium

# Compile mock-sdk.ts to JS (strips the type-only import)
RUN node -e " \
  const ts = require('typescript'); \
  const fs = require('fs'); \
  const src = fs.readFileSync('mock-sdk.ts', 'utf8'); \
  const out = ts.transpileModule(src, { compilerOptions: { module: 'esnext', target: 'es2022' } }).outputText; \
  fs.writeFileSync('mock-sdk.js', out); \
"

ENTRYPOINT ["node", "/workspace/fqc/run-tests.mjs"]
```

- [ ] **Step 6: Verify the Dockerfile builds**

Run: `docker build -t agent-dashboard-fqc:dev -f packages/fqc/Dockerfile . 2>&1 | tail -30`
Expected: builds with no errors (Playwright + Chromium install takes a few minutes)

- [ ] **Step 7: Commit**

```bash
git add packages/fqc/
git commit -m "feat(fqc): functional QC image with Playwright harness"
```

---

## Task 9: Create the uploader package

**Files:**
- Create: `packages/uploader/package.json`
- Create: `packages/uploader/upload.mjs`
- Create: `packages/uploader/Dockerfile`

The uploader image reads `dist/` from the PVC and pushes `widget.js` + `manifest.json` to Garage. The script moves from `packages/agent/upload.mjs` (which is no longer in the agent image after Task 5).

- [ ] **Step 1: Read the existing upload.mjs**

Read `packages/agent/upload.mjs` to copy its logic verbatim.

- [ ] **Step 2: Create package.json**

Create `packages/uploader/package.json`:

```json
{
  "name": "@agent-dashboard/uploader",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "dependencies": {
    "@aws-sdk/client-s3": "^3.0.0"
  }
}
```

- [ ] **Step 3: Create upload.mjs**

Create `packages/uploader/upload.mjs` with the same content as the current `packages/agent/upload.mjs` (read in Step 1). Verify the env vars it reads (`WIDGET_ID`, `GARAGE_ENDPOINT`, `GARAGE_BUCKET`, and any AWS cred vars) match what the workflow template sets.

- [ ] **Step 4: Create the Dockerfile**

Create `packages/uploader/Dockerfile`:

```dockerfile
FROM node:24-slim

WORKDIR /app

COPY packages/uploader/package.json ./
RUN npm install --ignore-scripts

COPY packages/uploader/upload.mjs ./

ENTRYPOINT ["node", "/app/upload.mjs"]
```

- [ ] **Step 5: Verify the Dockerfile builds**

Run: `docker build -t agent-dashboard-uploader:dev -f packages/uploader/Dockerfile . 2>&1 | tail -20`
Expected: builds with no errors

- [ ] **Step 6: Commit**

```bash
git add packages/uploader/
git commit -m "feat(uploader): uploader image with S3/Garage upload script"
```

---

## Task 10: Update image-build.sh to build all 5 images

**Files:**
- Modify: `scripts/image-build.sh`

The current script builds only `agent-dashboard:dev` and `agent-dashboard-agent:dev`. It must build all 5 pipeline images and load them into kind.

- [ ] **Step 1: Replace image-build.sh**

Replace the entire content of `scripts/image-build.sh` with:

```bash
#!/usr/bin/env bash
set -euo pipefail

BACKEND_IMAGE="agent-dashboard:dev"
AGENT_IMAGE="agent-dashboard-agent:dev"
QC_IMAGE="agent-dashboard-qc:dev"
BUILDER_IMAGE="agent-dashboard-builder:dev"
FQC_IMAGE="agent-dashboard-fqc:dev"
UPLOADER_IMAGE="agent-dashboard-uploader:dev"
CLUSTER_NAME="agent-dashboard"

build_and_load () {
  local image="$1"
  local dockerfile="$2"
  echo "==> Building Docker image: $image"
  docker build -t "$image" -f "$dockerfile" .
  echo "==> Loading $image into kind cluster"
  kind load docker-image "$image" --name "$CLUSTER_NAME"
}

build_and_load "$BACKEND_IMAGE" "Dockerfile"
build_and_load "$AGENT_IMAGE" "packages/agent/Dockerfile"
build_and_load "$QC_IMAGE" "packages/qc/Dockerfile"
build_and_load "$BUILDER_IMAGE" "packages/widget-skeleton/Dockerfile"
build_and_load "$FQC_IMAGE" "packages/fqc/Dockerfile"
build_and_load "$UPLOADER_IMAGE" "packages/uploader/Dockerfile"

echo "==> Done. All images available in cluster."
```

- [ ] **Step 2: Verify the script is valid bash**

Run: `bash -n scripts/image-build.sh`
Expected: no output (syntax OK)

- [ ] **Step 3: Commit**

```bash
git add scripts/image-build.sh
git commit -m "chore(infra): build and load all 5 pipeline images"
```

---

## Task 11: Replace the WorkflowTemplate with the full 5-step + recursion template

**Files:**
- Modify: `k8s/argo-workflow-template.yaml`

This is the centerpiece. The template defines:
- A `workspace` `volumeClaimTemplate` (2Gi, auto-deleted by Argo on workflow completion)
- 5 step templates (generate, static-qc, build, functional-qc, upload), each mounting the PVC at `/workspace`
- A recursive `retry-wrapper` template that runs the 5 steps and calls itself with `attempt+1`, `error-context`, and `previous-widget` when any QC step fails and `attempt < max-attempts`
- The generate step writes its `Widget.tsx` contents to a parameter file (`/tmp/widget-src.txt`) so the retry step can pass it as `previous-widget`
- Each step emits a `PROGRESS` log line before running

The orchestrator's `JobDispatcher` is unchanged — it already submits a Workflow referencing `widget-pipeline` with the right parameters. `JobWatcher` is unchanged — it watches the top-level Workflow's phase, which stays `Running` during recursion.

- [ ] **Step 1: Replace argo-workflow-template.yaml**

Replace the entire content of `k8s/argo-workflow-template.yaml` with:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: WorkflowTemplate
metadata:
  name: widget-pipeline
  namespace: agent-jobs
spec:
  serviceAccountName: widget-agent
  entrypoint: main
  arguments:
    parameters:
      - name: widget-id
      - name: prompt
      - name: attempt
        value: "1"
      - name: max-attempts
        value: "3"
      - name: error-context
        value: ""
      - name: previous-widget
        value: ""
  volumeClaimTemplates:
    - metadata:
        name: workspace
      spec:
        accessModes: ["ReadWriteOnce"]
        resources:
          requests:
            storage: 2Gi
  templates:

    - name: main
      inputs:
        parameters:
          - name: widget-id
          - name: prompt
          - name: attempt
          - name: max-attempts
          - name: error-context
          - name: previous-widget
      steps:
        - - name: retry-wrapper
            template: retry-wrapper
            arguments:
              parameters:
                - name: widget-id
                  value: "{{inputs.parameters.widget-id}}"
                - name: prompt
                  value: "{{inputs.parameters.prompt}}"
                - name: attempt
                  value: "{{inputs.parameters.attempt}}"
                - name: max-attempts
                  value: "{{inputs.parameters.max-attempts}}"
                - name: error-context
                  value: "{{inputs.parameters.error-context}}"
                - name: previous-widget
                  value: "{{inputs.parameters.previous-widget}}"

    - name: retry-wrapper
      inputs:
        parameters:
          - name: widget-id
          - name: prompt
          - name: attempt
          - name: max-attempts
          - name: error-context
          - name: previous-widget
      steps:
        - - name: generate
            template: generate
            arguments:
              parameters:
                - name: widget-id
                  value: "{{inputs.parameters.widget-id}}"
                - name: prompt
                  value: "{{inputs.parameters.prompt}}"
                - name: attempt
                  value: "{{inputs.parameters.attempt}}"
                - name: error-context
                  value: "{{inputs.parameters.error-context}}"
                - name: previous-widget
                  value: "{{inputs.parameters.previous-widget}}"

        - - name: static-qc
            template: static-qc
            when: "{{steps.generate.status}} == Succeeded"

        - - name: build
            template: build
            when: "{{steps.static-qc.status}} == Succeeded"

        - - name: functional-qc
            template: functional-qc
            when: "{{steps.build.status}} == Succeeded"

        - - name: upload
            template: upload
            arguments:
              parameters:
                - name: widget-id
                  value: "{{inputs.parameters.widget-id}}"
            when: "{{steps.functional-qc.status}} == Succeeded"

        - - name: retry-or-done
            template: retry-wrapper
            when: >-
              {{= steps.generate.status != 'Succeeded' ||
              (steps.static-qc.status == 'Failed' || steps.static-qc.status == 'Error') ||
              (steps.build.status == 'Failed' || steps.build.status == 'Error') ||
              (steps.functional-qc.status == 'Failed' || steps.functional-qc.status == 'Error')}}
            arguments:
              parameters:
                - name: widget-id
                  value: "{{inputs.parameters.widget-id}}"
                - name: prompt
                  value: "{{inputs.parameters.prompt}}"
                - name: attempt
                  value: "{{=asInt(inputs.parameters.attempt) + 1}}"
                - name: max-attempts
                  value: "{{inputs.parameters.max-attempts}}"
                - name: error-context
                  value: "{{= steps.generate.status != 'Succeeded' ? (steps.generate.outputs.result ?? 'generate failed') : (steps.static-qc.status != 'Succeeded' && steps.static-qc.status != '' ? (steps.static-qc.outputs.result ?? 'static-qc failed') : (steps.build.status != 'Succeeded' && steps.build.status != '' ? (steps.build.outputs.result ?? 'build failed') : (steps.functional-qc.outputs.result ?? 'functional-qc failed')))}}"
                - name: previous-widget
                  value: "{{steps.generate.outputs.parameters.widget-src}}"

    - name: generate
      inputs:
        parameters:
          - name: widget-id
          - name: prompt
          - name: attempt
          - name: error-context
          - name: previous-widget
      container:
        image: agent-dashboard-agent:dev
        imagePullPolicy: Never
        command: ["/bin/sh", "-c"]
        args:
          - >-
            /entrypoint.sh &&
            echo "==> Capturing Widget.tsx for retry context" &&
            cp /workspace/src/Widget.tsx /tmp/widget-src.txt
        env:
          - name: WIDGET_ID
            value: "{{inputs.parameters.widget-id}}"
          - name: PROMPT
            value: "{{inputs.parameters.prompt}}"
          - name: ATTEMPT
            value: "{{inputs.parameters.attempt}}"
          - name: ERROR_CONTEXT
            value: "{{inputs.parameters.error-context}}"
          - name: PREVIOUS_WIDGET
            value: "{{inputs.parameters.previous-widget}}"
        envFrom:
          - secretRef:
              name: agent-llm-credentials
        resources:
          requests:
            cpu: "1"
            memory: 2Gi
          limits:
            cpu: "2"
            memory: 4Gi
        volumeMounts:
          - name: workspace
            mountPath: /workspace
      outputs:
        parameters:
          - name: widget-src
            valueFrom:
              path: /tmp/widget-src.txt

    - name: static-qc
      container:
        image: agent-dashboard-qc:dev
        imagePullPolicy: Never
        command: ["/bin/sh", "-c"]
        args:
          - >-
            echo 'PROGRESS {"step":"static-qc","message":"Running static analysis…"}' &&
            node /qc/src/run.mjs /workspace/src/Widget.tsx
        resources:
          requests:
            cpu: "200m"
            memory: 256Mi
          limits:
            cpu: "500m"
            memory: 512Mi
        volumeMounts:
          - name: workspace
            mountPath: /workspace

    - name: build
      container:
        image: agent-dashboard-builder:dev
        imagePullPolicy: Never
        command: ["/build-entrypoint.sh"]
        resources:
          requests:
            cpu: "500m"
            memory: 1Gi
          limits:
            cpu: "1"
            memory: 2Gi
        volumeMounts:
          - name: workspace
            mountPath: /workspace

    - name: functional-qc
      container:
        image: agent-dashboard-fqc:dev
        imagePullPolicy: Never
        command: ["/bin/sh", "-c"]
        args:
          - >-
            cp /workspace/fqc/harness.html /tmp/harness.html 2>/dev/null || true;
            node /workspace/fqc/run-tests.mjs /workspace/dist/widget.js /workspace/dist/manifest.json /tmp/harness.html /workspace/fqc/mock-sdk.js
        resources:
          requests:
            cpu: "1"
            memory: 2Gi
          limits:
            cpu: "2"
            memory: 4Gi
        volumeMounts:
          - name: workspace
            mountPath: /workspace

    - name: upload
      inputs:
        parameters:
          - name: widget-id
      container:
        image: agent-dashboard-uploader:dev
        imagePullPolicy: Never
        env:
          - name: WIDGET_ID
            value: "{{inputs.parameters.widget-id}}"
          - name: GARAGE_ENDPOINT
            value: "http://garage.garage.svc.cluster.local:3900"
          - name: GARAGE_BUCKET
            value: "widgets"
        envFrom:
          - secretRef:
              name: garage-credentials
        resources:
          requests:
            cpu: "100m"
            memory: 128Mi
          limits:
            cpu: "200m"
            memory: 256Mi
        volumeMounts:
          - name: workspace
            mountPath: /workspace
```

Notes on the design:
- The `retry-or-done` step's `when:` uses an expression tag (`{{= ... }}`) to detect if any of generate/static-qc/build/functional-qc failed. The `status != ''` guard distinguishes "ran and failed" from "skipped" (skipped steps have empty status string per Argo's variables docs).
- The `error-context` argument uses nested `?:` ternaries with `??` to pick the first non-nil failure output among the steps that actually ran. This relies on the skipped-output rules documented in Argo's variables docs.
- The `attempt` argument uses `asInt()` to increment the counter (string → int → string).
- The `generate` step captures `Widget.tsx` to `/tmp/widget-src.txt` after the entrypoint runs, and declares it as an output parameter. Argo reads the file and passes its contents as the `previous-widget` parameter to the recursive call.
- The PVC is `ReadWriteOnce` — Argo mounts it to one pod at a time per step (steps are sequential, not parallel).
- `serviceAccountName: widget-agent` matches the existing RBAC in `k8s/widget-agent-rbac.yaml`.

- [ ] **Step 2: Validate the YAML parses**

Run: `python3 -c "import yaml; yaml.safe_load(open('k8s/argo-workflow-template.yaml'))"`
Expected: no output (valid YAML)

- [ ] **Step 3: Commit**

```bash
git add k8s/argo-workflow-template.yaml
git commit -m "feat(k8s): 5-step widget-pipeline WorkflowTemplate with recursive retry"
```

---

## Task 12: Wire the fqc harness files onto the PVC

**Files:**
- Modify: `k8s/argo-workflow-template.yaml` (functional-qc step)

The fqc image's `Dockerfile` puts `harness.html`, `mock-sdk.js`, and `run-tests.mjs` at `/workspace/fqc/`. But `/workspace` is the PVC mount — mounting the PVC at `/workspace` would hide the image's `/workspace/fqc/` contents. The fqc files must be at a path that doesn't conflict with the PVC mount.

- [ ] **Step 1: Fix the fqc Dockerfile to put files at /fqc, not /workspace/fqc**

In `packages/fqc/Dockerfile`, change:

```dockerfile
WORKDIR /workspace/fqc
```

to:

```dockerfile
WORKDIR /fqc
```

And change the `ENTRYPOINT` to reference `/fqc`:

```dockerfile
ENTRYPOINT ["node", "/fqc/run-tests.mjs"]
```

- [ ] **Step 2: Update the functional-qc step in the WorkflowTemplate**

In `k8s/argo-workflow-template.yaml`, in the `functional-qc` template's `args`, change the paths from `/workspace/fqc/...` to `/fqc/...`:

```yaml
        args:
          - >-
            node /fqc/run-tests.mjs /workspace/dist/widget.js /workspace/dist/manifest.json /fqc/harness.html /fqc/mock-sdk.js
```

(The `cp` line is no longer needed — harness.html lives in the image at `/fqc/harness.html`.)

- [ ] **Step 3: Rebuild the fqc image to verify**

Run: `docker build -t agent-dashboard-fqc:dev -f packages/fqc/Dockerfile . 2>&1 | tail -10`
Expected: builds with no errors

- [ ] **Step 4: Commit**

```bash
git add packages/fqc/Dockerfile k8s/argo-workflow-template.yaml
git commit -m "fix(fqc): put harness files at /fqc (not under PVC mount)"
```

---

## Task 13: Verify all unit tests and builds pass

**Files:** None (verification only)

- [ ] **Step 1: Run orchestrator tests**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS

- [ ] **Step 2: Run backend tests**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS

- [ ] **Step 3: Run shell tests**

Run: `pnpm --filter @agent-dashboard/shell test`
Expected: PASS

- [ ] **Step 4: Build everything**

Run: `pnpm build:all`
Expected: builds with no errors

- [ ] **Step 5: Verify all shell scripts are valid**

Run: `bash -n scripts/cluster-up.sh && bash -n scripts/cluster-update.sh && bash -n scripts/image-build.sh && bash -n packages/agent/entrypoint.sh && bash -n packages/widget-skeleton/scripts/build-entrypoint.sh`
Expected: no output (all syntax OK)

- [ ] **Step 6: Verify all Dockerfiles build**

Run:
```bash
docker build -t agent-dashboard:dev -f Dockerfile . &&
docker build -t agent-dashboard-agent:dev -f packages/agent/Dockerfile . &&
docker build -t agent-dashboard-qc:dev -f packages/qc/Dockerfile . &&
docker build -t agent-dashboard-builder:dev -f packages/widget-skeleton/Dockerfile . &&
docker build -t agent-dashboard-fqc:dev -f packages/fqc/Dockerfile . &&
docker build -t agent-dashboard-uploader:dev -f packages/uploader/Dockerfile .
```
Expected: all 6 builds succeed

- [ ] **Step 7: Final commit if any files are unstaged**

Run: `git status`
Expected: clean working tree (or commit remaining changes)

```bash
git add -A
git commit -m "chore: verify all tests pass for QC pipeline phases 3-6"
```

---

## Acknowledged gaps (not in this plan)

- **End-to-end pipeline integration test** — requires a running cluster with Argo Workflows and all 5 images loaded. Tested manually in-cluster via `cluster-up.sh` then submitting a widget.
- **NetworkPolicies per step** — the current `k8s/network-policy.yaml` is namespace-wide. The spec calls for per-step egress (agent pod network-dead, upload pod Garage-only, QC/build pods no network). This is a follow-up — the namespace-wide policy already blocks most egress, and per-step NetworkPolicy requires per-step pod labels or service accounts.
- **Retry recursion stress test** — testing the recursion with `max-attempts: 3` and a deliberately broken prompt requires a live cluster + LLM proxy.

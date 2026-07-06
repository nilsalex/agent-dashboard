# LLM-Based Functional QC Design

## Status

Design — approved 2026-07-06.

## Problem

The `functional-qc` pipeline step is disabled (AGENTS.md:13, AGENTS.md:62). The existing fqc harness (`packages/fqc/run-tests.mjs`) runs deterministic Playwright checks (non-empty shadow root, no console errors, no Radix overlay leaks) but has a known React rendering bug where LLM-generated widgets fail with `useState` errors even though the skeleton widget passes. The step is not wired into the Argo workflow's `retry-wrapper` template at all — it exists as dead code.

Even if re-enabled, the deterministic checks alone don't fulfill the project's goal: an LLM should functionally and visually test the widget, leave a review, and trigger another implementation loop when changes are required.

## Goals

1. Re-enable a functional-qc step between `build` and `upload`.
2. Fix the existing React rendering bug so deterministic checks pass on LLM widgets.
3. Add an LLM reviewer (pi coding agent, same TNG endpoint + `google/gemma-4-31B-it` model) that drives a render CLI to inspect the rendered widget, takes screenshots, clicks through interactions, and writes a structured review.
4. The review verdict (`pass` / `changes_required`) gates the `upload` step and drives the existing Argo retry recursion.
5. Surface the review to the dashboard user (verdict badge, summary, issues list, suggestions).
6. "Changes required" counts against the shared `max-attempts` budget (default 3).

## Non-Goals

- Per-step NetworkPolicies (AGENTS.md:68) — remains a future improvement, applies uniformly to all steps.
- Workflow GC re-enablement (AGENTS.md:63) — unrelated, stays disabled.
- ATTEMPT counter bug fix (AGENTS.md:64) — orthogonal, not in scope.
- Progress event deduplication (AGENTS.md:65) — orthogonal, not in scope.

## Architecture

```
generate → static-qc → build → functional-qc → upload
                                   │
                       ┌───────────┴───────────┐
                       │  Stage 1: Deterministic │  (existing Playwright checks)
                       │  Stage 2: LLM review    │  (new — pi + render CLI)
                       └───────────────────────┘
                                   │
                         writes review.json + PROGRESS event
                                   │
                       retry-or-done reads verdict:
                         pass → upload
                         changes_required → recurse with review suggestions
```

### Two-stage gate

- **Stage 1 — Deterministic** (hard gate, no LLM): non-empty shadow root, no console errors, no Radix overlay leaks. Extracted from the existing `run-tests.mjs` lines 73-127 into `deterministic.mjs`. If any check fails → write a fallback `review.json` with `verdict: "changes_required"` summarizing the failure, emit PROGRESS, exit 1. The LLM stage is skipped.
- **Stage 2 — LLM review** (only if deterministic passes): pi coding agent drives a render CLI to inspect the widget, takes screenshots, clicks through interactive elements, and writes a structured review to `/workspace/review.json`.

### Single image

`agent-dashboard-fqc:dev` is extended, not replaced. It already has Playwright + Chromium. Added: pi (`@earendil-works/pi-coding-agent` installed globally), the render CLI, the entrypoint, and `envFrom: agent-llm-credentials`.

## Component Design

### 1. Render CLI (`packages/fqc/render.mjs`)

A thin remote control for Playwright/Chromium. Started as a long-lived static file server + per-command Playwright session.

Subcommands:

```
/fqc/render.mjs serve                                          # start static server (:9876) + control API (:9877), blocks
/fqc/render.mjs screenshot --out /tmp/shot.png                # capture PNG screenshot (POSTs to control API)
/fqc/render.mjs click --selector "button[data-testid=open-dialog]"  # click element in shadow root (POSTs to control API)
/fqc/render.mjs dom                                            # dump shadow root outerHTML (GET from control API)
/fqc/render.mjs console-errors                                 # print captured console errors as JSON array (GET from control API)
/fqc/render.mjs interactive                                    # list interactive elements in shadow root as JSON (GET from control API)
```

Architecture: `serve` is a long-running process that holds the Playwright browser page in memory and exposes an HTTP control API on a local socket (e.g. `127.0.0.1:9877`). The other subcommands (`screenshot`, `click`, `dom`, `console-errors`, `interactive`) are thin clients that POST to the control API and print the response. This is necessary because pi spawns a fresh `node` process per shell command — module-level state would not persist.

Implementation details:

- `serve` starts the static file server on `:9876` (hosts `harness.html` at `/`, serves `widget.js`/`manifest.json`/`mock-sdk.js` from `/workspace/dist/` with path-traversal guard, same as current `run-tests.mjs:30-34`) AND a control API on `:9877` that holds the Playwright `page` in memory. The page is launched once, navigated to `http://localhost:9876/`, and waits for `<ai-widget>` to connect.
- `console-errors` returns the accumulated list from `page.on("console")` (type `error`) and `page.on("pageerror")` listeners that run throughout (registered once during `serve`).
- `interactive` queries `el.shadowRoot.querySelectorAll('button, [role="button"], [data-testid^="open-"]')` and returns JSON: `[{"selector": "...", "label": "..."}]`.
- `click` takes a CSS selector, scopes it to the shadow root, scrolls into view, clicks, waits 500ms for settle. Does not return a screenshot — pi calls `screenshot` separately if it wants the resulting state.
- Viewport fixed at 480×640 (typical widget card aspect ratio, bounded token cost).
- The control API uses a simple JSON-over-HTTP protocol: `POST /screenshot {"out": "/tmp/shot.png"}`, `POST /click {"selector": "..."}`, `GET /dom`, `GET /console-errors`, `GET /interactive`.

### 2. Harness HTML (`packages/fqc/harness.html`)

Rewritten to include shell chrome around the widget:

```html
<div class="widget-card-shell">
  <header class="widget-card-header">
    <span class="widget-card-title">Widget</span>
  </header>
  <div class="widget-card-body">
    <ai-widget></ai-widget>
  </div>
</div>
```

Inline CSS mimics the shell's WidgetCard: white card, rounded corners, shadow, max-width, padding. This is what screenshots show, so the reviewer judges the widget in a realistic frame.

Script loading mirrors the working `e2e/pipeline.spec.ts` `loadWidgetInHarness` (line 127) approach exactly. The React rendering bug fix (prerequisite) is the first implementation step: compare the two harnesses' script/module loading order and mock-sdk wiring, and align the fqc harness with the working e2e one.

### 3. Pi Review Agent

Pi is invoked by the fqc entrypoint as a coding agent:

```bash
pi --mode json --provider tng --model google/gemma-4-31B-it --approve "$REVIEW_PROMPT"
```

Same provider/credentials/models.json pattern as the generate agent. The fqc image writes `models.json` from env vars at startup (same pattern as `packages/agent/entrypoint.sh:7-26`).

The review prompt (`/fqc/review-prompt.md`):

> You are a functional and visual reviewer for a React widget. A widget has been generated and built at `/workspace/dist/`. A render server is running at `http://localhost:9876`. You have a CLI tool `/fqc/render.mjs` to inspect it.
>
> Your task:
> 1. Read `/workspace/prompt.txt` (the user's original request — written by the entrypoint from the `PROMPT` env var) and `/workspace/src/Widget.tsx` (the source).
> 2. Take an initial screenshot with `node /fqc/render.mjs screenshot --out /tmp/shot-0.png`.
> 3. Inspect the DOM with `node /fqc/render.mjs dom`.
> 4. Discover interactive elements with `node /fqc/render.mjs interactive`.
> 5. Click through them one by one, taking a screenshot after each, checking for console errors and visual breakage.
> 6. Judge the widget against the prompt: does it fulfill what was asked? Visual quality (layout, spacing, contrast, alignment)? Functional behavior (do interactions work)?
> 7. Write your review to `/workspace/review.json` with this exact schema:
>    ```json
>    {
>      "verdict": "pass" | "changes_required",
>      "summary": "one-line summary",
>      "issues": [{"severity": "major"|"minor", "description": "..."}],
>      "suggestions": "actionable feedback for the implementer agent, or empty string if pass"
>    }
>    ```
> 8. Stop. Do not modify the widget. You are reviewing, not implementing.

**Loop length:** unbounded — pi runs until it writes `review.json` or hits its own context window limit. The fqc container has Argo's workflow-wide `activeDeadlineSeconds: 900` as the ultimate backstop. If pi exhausts context without writing the review, the fqc entrypoint writes a fallback review.

**Output contract:** pi writes `/workspace/review.json` with the fixed schema. The fqc entrypoint reads it and emits the PROGRESS event. Pi itself does not emit PROGRESS lines.

### 4. fqc Entrypoint (`packages/fqc/entrypoint.sh`)

```bash
#!/bin/bash
set -euo pipefail
exec > >(tee -a /workspace/progress.log) 2>&1

# 1. Write pi models.json from env (same pattern as agent entrypoint.sh:7-26)
write_models_json

# 2. Write prompt + source to workspace for pi to read
cp /workspace/src/Widget.tsx /workspace/source.tsx 2>/dev/null || true
printf '%s' "$PROMPT" > /workspace/prompt.txt

# 3. Start render server in background
node /fqc/render.mjs serve &
RENDER_PID=$!
sleep 1  # let server bind

# 4. Deterministic stage
echo 'PROGRESS {"step":"functional-qc","message":"Running deterministic checks..."}'
node /fqc/deterministic.mjs || {
  write_fallback_review "Deterministic checks failed"
  emit_review_progress
  kill $RENDER_PID 2>/dev/null || true
  exit 1
}

# 5. LLM review stage
echo 'PROGRESS {"step":"functional-qc","message":"Running LLM review..."}'
REVIEW_PROMPT=$(cat /fqc/review-prompt.md)
pi --mode json --provider tng --model google/gemma-4-31B-it --approve "$REVIEW_PROMPT" || true
# pi exit code ignored — we read review.json regardless

kill $RENDER_PID 2>/dev/null || true

# 6. Read review.json, emit PROGRESS, exit with appropriate code
VERDICT=$(jq -r '.verdict // "changes_required"' /workspace/review.json 2>/dev/null || echo "changes_required")
SUMMARY=$(jq -r '.summary // "Reviewer did not produce a review"' /workspace/review.json 2>/dev/null || echo "Reviewer did not produce a review")

emit_review_progress  # constructs PROGRESS JSON from review.json via jq

if [ "$VERDICT" = "pass" ]; then
  exit 0
else
  exit 1
fi
```

### 5. fqc Dockerfile (`packages/fqc/Dockerfile`)

Stage 1 — builder: install pi globally (`npm install -g @earendil-works/pi-coding-agent`), same as the agent image. Copy render CLI + harness files. Install Playwright + Chromium (already present).

Stage 2 — runtime: `node:24-slim` base, pi + Playwright + Chromium + render.mjs + harness.html + mock-sdk.js + entrypoint.sh. Non-root user (uid 65534, matching agent image).

### 6. fqc Files

| File | Purpose |
|------|---------|
| `packages/fqc/entrypoint.sh` | Orchestrator: writes models.json, starts render server, runs deterministic stage, runs pi, reads review.json, emits PROGRESS, exits. |
| `packages/fqc/render.mjs` | Render CLI: static server + Playwright remote control (serve, screenshot, click, dom, console-errors, interactive). |
| `packages/fqc/deterministic.mjs` | Existing Playwright checks extracted from `run-tests.mjs:73-127`. |
| `packages/fqc/harness.html` | Shell-chrome-wrapped harness page. |
| `packages/fqc/mock-sdk.js` | Unchanged from current `mock-sdk.ts` compiled. |
| `packages/fqc/review-prompt.md` | The pi review prompt. |
| `packages/fqc/Dockerfile` | Builds `agent-dashboard-fqc:dev` with pi + Playwright + Chromium. |

## Review Schema

```json
{
  "verdict": "pass" | "changes_required",
  "summary": "one-line summary",
  "issues": [
    {"severity": "major" | "minor", "description": "specific issue"}
  ],
  "suggestions": "actionable feedback for the implementer agent, or empty string if pass"
}
```

- `verdict`: `pass` if the widget fulfills the prompt without major issues. `changes_required` if there are major issues or the prompt is unfulfilled.
- `summary`: one-line human-readable summary.
- `issues`: specific issues with severity. `major` = broken/missing core functionality. `minor` = polish/cosmetic.
- `suggestions`: actionable feedback the implementer agent can act on (specific, not vague). Empty string when verdict is `pass`.

## Data Flow (Approach A — Review as PROGRESS Event)

### Progress-shipper schema

The `progressEvent` struct (`packages/progress-shipper/main.go:31-35`) gains an optional `review` field:

```go
type progressEvent struct {
    Step    string          `json:"step"`
    Message string          `json:"message"`
    Ts      string          `json:"ts"`
    Review  *reviewPayload  `json:"review,omitempty"`
}

type reviewPayload struct {
    Verdict     string         `json:"verdict"`
    Summary     string         `json:"summary"`
    Issues      []reviewIssue  `json:"issues"`
    Suggestions string         `json:"suggestions"`
}

type reviewIssue struct {
    Severity    string `json:"severity"`
    Description string `json:"description"`
}
```

The shipper already parses PROGRESS lines and pushes the full JSON object to `widget:{id}:progress` — it doesn't filter fields. The review flows to Redis automatically without new shipper logic, just the schema addition for type safety.

### Backend

No changes to `packages/backend/src/widgets/progress-store.ts`. `getProgress` already returns the full event list including any `review` field. The shell's `ProgressStep` TypeScript type gains the optional `review` field.

### Shell UI

1. The `functional-qc` step (already in `STEP_ORDER` at `packages/shell/src/derive-steps.ts:11-18`, currently displayed as "Browser tests") is relabeled to "Review".
2. When progress events include a review event, the WidgetCard (`packages/shell/src/components/WidgetCard.tsx`) renders a **Review section**:
   - Verdict badge: green "Passed" or amber "Changes required".
   - Summary line.
   - Expandable list of issues with severity color-coding (major = red dot, minor = amber dot).
   - Suggestions text (shown when verdict is `changes_required` and there are retries remaining, or always on final failure).
3. If the widget went through multiple review attempts (retries), each attempt's review is a separate PROGRESS event — the UI shows the latest review by default, with a "Previous attempts" toggle to see history.

## Workflow Integration

### New step in `retry-wrapper`

Inserted after `build` (line 90), before `upload` (line 94):

```yaml
- name: functional-qc
  template: functional-qc
  when: "{{steps.build.status == 'Succeeded'}}"
```

### `functional-qc` template (rewritten from lines 248-265)

- Container: image `agent-dashboard-fqc:dev`, command `/fqc/entrypoint.sh`.
- `envFrom: agent-llm-credentials` (new — fqc needs LLM access).
- `env`: `WIDGET_ID` and `PROMPT` from workflow parameters.
- Mounts shared PVC at `/workspace`.
- **progress-shipper sidecar** (new for fqc — copy from build step at lines 234-246).
- stdout wrapped with `exec > >(tee -a /workspace/progress.log) 2>&1` (in entrypoint.sh, not workflow args).
- `outputs.parameters`:
  - `review-suggestions`: extracted from `/workspace/review.json` via `jq -r '.suggestions // ""'`.
  - `review-verdict`: `jq -r '.verdict // "changes_required"'`.

### `upload` step `when` updated

```yaml
when: "{{steps['functional-qc'].status == 'Succeeded'}}"
```

### `retry-or-done` `when` clause updated

```yaml
{{= asInt(inputs.parameters.attempt) < asInt(inputs.parameters['max-attempts']) &&
(steps.generate.status != 'Succeeded' ||
steps['static-qc'].status == 'Failed' || steps['static-qc'].status == 'Error' ||
steps.build.status == 'Failed' || steps.build.status == 'Error' ||
steps['functional-qc'].status == 'Failed' || steps['functional-qc'].status == 'Error' ||
steps.upload.status == 'Failed' || steps.upload.status == 'Error')}}
```

### `error-context` parameter expression updated (line 121)

Gains a final branch preferring review suggestions when fqc failed:

```
{{= steps.generate.status != 'Succeeded' ? (steps.generate.outputs.result ?? 'generate failed') :
    steps['static-qc'].status != 'Succeeded' && steps['static-qc'].status != '' ? (steps['static-qc'].outputs.result ?? 'static-qc failed') :
    steps.build.status != 'Succeeded' && steps.build.status != '' ? (steps.build.outputs.result ?? 'build failed') :
    steps['functional-qc'].status != 'Succeeded' && steps['functional-qc'].status != '' ? (steps['functional-qc'].outputs.parameters['review-suggestions'] ?? 'functional-qc failed') :
    (steps.upload.outputs.result ?? 'upload failed')}}
```

### Generate step prompt builder (`packages/agent/entrypoint.sh:127-143`)

Extended to format review feedback distinctly from QC error output. When the error-context is review suggestions (the fqc branch fired), the prompt augmentation says "A reviewer found these issues with the previous version:" rather than "QC failed with:". The previous Widget.tsx source is still passed (unchanged).

## Retry Budget

The LLM `changes_required` verdict counts against the shared `max-attempts` budget (default 3). After 3 attempts, if the reviewer still says `changes_required`, the widget is marked `failed` and the final review is shown in the dashboard. This is the existing retry behavior — no separate counter for review failures.

## Network Policy

The fqc container reuses the existing namespace-wide egress policy (`k8s/network-policy.yaml`): DNS + Garage + Valkey + external HTTPS (port 443, for the TNG LLM endpoint). "Network-dead" in the project's sense means the widget code can't make arbitrary calls during execution (mock SDK in the harness) — the fqc container's egress (LLM endpoint on 443) is the same as the generator agent. The per-step NetworkPolicy goal (AGENTS.md:68) remains a future improvement and applies uniformly to all steps, not specifically to fqc.

## Error Handling

- **Deterministic stage fails:** write fallback `review.json` with `verdict: "changes_required"`, `summary: "Deterministic checks failed"`, `suggestions` summarizing which check failed. LLM stage skipped. Exit 1.
- **Pi fails to write review.json** (context exhaustion, crash): fallback `review.json` with `verdict: "changes_required"`, `summary: "Reviewer did not produce a review"`, `suggestions: "Reviewer unavailable; deterministic checks passed."`. Exit 1. Conservative — triggers a retry, but the suggestions tell the agent nothing actionable, so it won't make spurious changes.
- **Pi writes invalid JSON:** `jq` fails to parse → treated as "did not produce a review" above.
- **LLM call network failure inside pi:** pi handles this internally (retries, error messages). If pi can't complete, it falls through to the "did not produce a review" fallback.

## Testing

### E2E test update (`e2e/pipeline.spec.ts`)

- Line 232 comment about fqc being disabled is removed.
- Line 233 expected steps list changes from `["generating", "static-qc", "building", "uploading"]` to `["generating", "static-qc", "building", "functional-qc", "uploading"]`.
- The happy path test (`consoleErrors === []` assertion at line 160) still holds — the deterministic stage enforces this.

### Local fqc testing

- `packages/fqc/run-tests.mjs` is replaced by `deterministic.mjs` + `render.mjs` + `entrypoint.sh`. The existing local test invocation (`pnpm test`) should be updated to exercise the new entrypoint against a built widget.
- A local-mode flag or script to run the fqc entrypoint without Argo (similar to how `e2e/widget.spec.ts` runs against a local harness) for fast iteration.

## Prerequisite: React Rendering Bug Fix

Before building the LLM review, the fqc harness's React rendering issue must be fixed so deterministic checks pass on LLM widgets. The `e2e/pipeline.spec.ts` `loadWidgetInHarness` (line 127) does the same checks and works against LLM widgets — the fqc harness should mirror its script loading approach exactly.

Investigation steps:
1. Compare `packages/fqc/harness.html` script tags with `e2e/pipeline.spec.ts:127-161`'s inline harness.
2. Check module vs classic script loading, mock-sdk wiring, and whether `window.AiWidgetBundle` exists before `register()` is called.
3. Verify only one React resolution path (AGENTS.md:43-47 dual-React issue) — the build step's `rm -rf /workspace/node_modules` before symlinking the builder's node_modules should handle this, but the fqc harness must not re-introduce it.
4. Test with a known-good LLM widget and confirm `consoleErrors === []`.

## File Changes Summary

| File | Change |
|------|--------|
| `packages/fqc/entrypoint.sh` | New — fqc orchestrator entrypoint. |
| `packages/fqc/render.mjs` | New — render CLI (static server + Playwright remote control). |
| `packages/fqc/deterministic.mjs` | New — extracted from `run-tests.mjs:73-127`. |
| `packages/fqc/harness.html` | Rewritten — shell chrome wrapper, fixed script loading. |
| `packages/fqc/review-prompt.md` | New — pi review prompt. |
| `packages/fqc/Dockerfile` | Rewritten — adds pi, new entrypoint. |
| `packages/fqc/run-tests.mjs` | Removed (replaced by entrypoint.sh + deterministic.mjs + render.mjs). |
| `packages/fqc/mock-sdk.ts` | Unchanged. |
| `packages/fqc/package.json` | Unchanged (Playwright dep). |
| `k8s/argo-workflow-template.yaml` | Add functional-qc step to retry-wrapper; rewrite functional-qc template (sidecar, envFrom, outputs); update upload `when`; update retry-or-done `when`; update error-context expression. |
| `packages/progress-shipper/main.go` | Add `Review` field to `progressEvent` struct (for documentation/type safety; shipper already passes through full JSON). |
| `packages/agent/entrypoint.sh` | Extend prompt builder (lines 127-143) to format review feedback distinctly from QC errors. |
| `packages/shell/src/components/WidgetCard.tsx` | Add Review section (verdict badge, summary, issues, suggestions). |
| `packages/shell/src/derive-steps.ts` | Relabel functional-qc step from "Browser tests" to "Review". |
| `packages/shell/src/api.ts` | Add `review` field to `ProgressStep` type. |
| `e2e/pipeline.spec.ts` | Update expected steps list; remove fqc-disabled comment. |
| `scripts/image-build.sh` | Update fqc image build (new Dockerfile). |

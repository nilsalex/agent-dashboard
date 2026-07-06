# Agent Dashboard — Project Guide

## Overview

This is a widget dashboard system: an LLM agent generates React widgets (WeatherCard, etc.) from prompts, they pass through a QC pipeline (static analysis → build → functional tests → upload), and render in a dashboard shell.

## Architecture

- **Backend** (NestJS): REST API for widget CRUD + progress events
- **Orchestrator** (NestJS): Redis queue consumer → Argo Workflow dispatch → Workflow status watcher
- **Shell** (React/Vite): Dashboard UI, polls progress, renders widgets in shadow DOM
- **Agent image**: pi coding agent + widget skeleton, writes `src/Widget.tsx`
- **Pipeline** (Argo Workflow): 5 steps (generate → static-qc → build → functional-qc [LLM review] → upload), shared PVC, recursive retry loop
- **Progress shipper** (Go sidecar): tails `/workspace/progress.log`, pushes PROGRESS events to Redis

## Key Commands

- `pnpm cluster:up` — spin up kind cluster with Argo, Garage, all images
- `pnpm cluster:update` — rebuild images + redeploy to existing cluster
- `pnpm cluster:forward` — port-forward backend to localhost:3001
- `pnpm image:build` — build all 7 Docker images, load into kind
- `pnpm test:e2e:pipeline` — run pipeline e2e tests (requires cluster + port-forward)
- `pnpm test` — run QC + Playwright e2e tests

## LLM Provider

The agent uses the TNG internal OpenAI-compatible endpoint (`https://chat.model.tngtech.com/v1`) with `google/gemma-4-31B-it`. Config is in the `agent-llm-credentials` secret. The pi agent's `models.json` uses `"api": "openai-completions"`.

## Important Learnings

### Argo Workflows
- **Hyphenated step names** in expression tags (`{{= ... }}`) need bracket notation: `steps['static-qc'].status`, not `steps.static-qc.status` (the hyphen is parsed as minus)
- **Emissary executor** can't look up entrypoints for local images — always specify `command:` explicitly in container/sidecar templates
- **Sidecar lifecycle**: the emissary kills sidecars after the main container exits. Handle SIGTERM in sidecar code to exit cleanly (exit 0, not 143)
- **`/bin/sh` is `dash`** on `node:24-slim` — doesn't support process substitution (`>(tee ...)`). Use `/bin/bash` explicitly
- **WorkflowTemplate `podMetadata`** is needed to propagate labels (like `widget-id`) to pods — Argo doesn't inherit workflow labels automatically

### Docker / Build
- **`ln -sfn` does NOT replace existing directories** — it creates a symlink inside them. Always `rm -rf` the target first
- **`.dockerignore`** should exclude `docs/`, `scripts/`, `k8s/`, `*.md`, `node_modules/`, `dist/` for better layer caching
- **pnpm symlinks break** when copying a package's `node_modules` to a different context (e.g., npm-installed `node_modules`). Remove nested `node_modules` from workspace packages when copying: `rm -rf node_modules/@agent-dashboard/runtime/node_modules`
- **Builder image**: the skeleton's `node_modules` is copied to the PVC by the generate step. The build step must `rm -rf /workspace/node_modules` before symlinking the builder's `/node_modules`, otherwise vite resolves React from the wrong copy

### Vite / React
- **React is CJS** (`module.exports`), so ESM imports create CJS interop wrappers. If vite resolves `react` from two different paths, it bundles two copies with separate internals objects (`{H:null}`) — `useState` fails with "Cannot read properties of null"
- The `@agent-dashboard/runtime` package should have `react`/`react-dom` as `peerDependencies` only (also listed as `devDependencies` for local development)
- The `tsconfig.base.json` uses `"jsx": "react-jsx"` (automatic runtime) — no need to import React for JSX

### k8s client-node 1.3.0
- `readNamespacedPodLog` returns a `RequestContext`, not a readable stream — use the `Log` class instead (`new k8s.Log(kc); logger.log(ns, pod, container, stream, opts)`)
- `readNamespacedPod` also returns `RequestContext`, not `V1Pod` — `.status.phase` is not accessible. Use `kubectl` for pod status checks
- The `Log` class throws `ApiException` for non-200 statuses (400, 204) — not just 404. Completed pods may return 400 or 204

### E2E Testing
- Pipeline tests need a running cluster (`pnpm cluster:up && pnpm cluster:forward`)
- The `beforeAll` cluster readiness check skips the suite if no cluster — `pnpm test` stays safe
- Don't auto-cleanup test widgets in `afterAll` — leave them for debugging
- The happy path test asserts `consoleErrors === []` on the rendered widget — this catches the dual-React issue

## TODO

- **functional-qc LLM review**: the fqc step now runs a two-stage gate (deterministic Playwright checks + pi coding agent reviewer). The pi reviewer drives a render CLI (`render.mjs`) to inspect the widget, take screenshots, click through interactions, and writes `review.json`. The verdict (`pass`/`changes_required`) gates upload and drives the retry loop. Review is embedded in the functional-qc PROGRESS event.
- **Workflow GC**: temporarily disabled in `job-watcher.ts` for debugging. Re-enable `deleteWorkflow` after the pipeline is stable
- **Attempt counter**: the retry loop's `ATTEMPT` env var doesn't seem to increment in the PROGRESS messages (always shows "attempt 1"). Investigate the recursion's parameter passing
- **Progress deduplication**: the sidecar may push duplicate PROGRESS events if the file is re-read. The `processedPods` set was removed with PodLogWatcher — consider dedup in Redis or the shipper
- **CI integration**: the e2e tests run locally via `pnpm test:e2e:pipeline`. No GitHub Actions workflow yet
- **Per-user dashboards**: test isolation currently uses ID-tracking. Per-user dashboards would give natural isolation boundaries — separate future spec
- **NetworkPolicies per step**: the current policy is namespace-wide. The spec calls for per-step egress (agent pod network-dead, upload pod Garage-only, QC/build pods no network)

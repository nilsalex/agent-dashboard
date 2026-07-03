# Design: Widget Creation Progress Feedback

**Date:** 2026-07-03
**Status:** Approved (pre-implementation review)

## 1. Problem

When a user creates a widget, the shell shows a spinner with a single label ("Queued…" or "Building widget…") for the entire run — which can take minutes. The agent already produces meaningful phase signals in its stdout (running pi, building, uploading), but none of this reaches the UI. The orchestrator only watches the k8s Job's terminal conditions, not pod logs or phase.

## 2. Goal

Give the user structured, real-time feedback during widget creation — more than just a spinner, less than raw agent logs — showing which phase the agent is in and a short message about what's happening.

## 3. Constraints

- **Agent is network-dead.** Its only channels out are the LLM proxy (over Unix socket or a narrow egress allowlist) and filesystem writes. It cannot reach Redis, call HTTP endpoints, or otherwise push events directly to the orchestrator/backend.
- **Execution-model agnostic.** Today the agent runs in a k8s Job created by `JobDispatcher`. Tomorrow it may run as part of an Argo Workflow. The observability mechanism must not depend on *who* created the pod.
- **Progressive enhancement.** Progress feedback must degrade gracefully. If the progress channel fails, the user sees the existing spinner + status-derived label. The widget still completes via `JobWatcher`.
- **Forward-compatible transport.** The shell-to-backend hop must be swappable from polling (today) to SSE/WebSockets (later) without touching the orchestrator or agent.

## 4. Approach: Pod log streaming

The agent emits structured `PROGRESS` lines to stdout. The orchestrator streams pod logs via the k8s API, parses those lines, and persists them to Redis. The backend exposes a progress endpoint. The shell polls it and renders a step list.

```
Agent pod (stdout) ──> kubelet log files ──> k8s log API (follow=true)
                                                  │
   Orchestrator: PodLogWatcher                     │
     - Pod informer on widget-id label             │
     - Per-widget log stream, reconnect-safe       │
     - Parses PROGRESS lines  ──────────────┐     │
     - Non-PROGRESS lines  ─────────────────┐│     │
                                            ▼▼     ▼
                                Redis:       Redis:
                                widget:{id}:progress  widget:{id}:log
                                (curated events)      (full raw log, capped)
                                            │
   Backend: GET /widgets/:id/progress       │
                                            ▼
   Shell: WidgetCard polls progress ──> renders step list
```

**Why pod log streaming:**
- Agent needs zero network, zero sidecars, zero credentials — it just writes to stdout (which it already does).
- Works for k8s Job, Argo Workflow, CronJob, or any controller that runs a pod — the watcher observes pods by label, not by creator.
- Reuses the informer pattern already established by `JobWatcher`.
- Gives full logs for debugging, not just curated progress events.
- No sidecar container needed in the agent pod — lighter touch, Argo-friendly.

## 5. Progress event format

### 5.1 Agent-emitted line format

The agent entrypoint emits one line per event to stdout:

```
PROGRESS {"step":"generating","message":"Writing Widget.tsx…"}
```

- **Prefix:** literal `PROGRESS ` (with trailing space). Strict, easy to grep, won't collide with pi's JSON output (which starts with `{` or `[`).
- **Payload:** single-line JSON on the same line.
- **Fields:**
  - `step` — one of: `generating` | `building` | `verifying` | `uploading`
  - `message` — short human-readable string (max ~80 chars), describes what's happening in that step
  - `ts` — optional; if omitted, the orchestrator stamps it on receipt (avoids clock skew between pod and orchestrator)

### 5.2 Steps and emission points

The steps are emitted by the agent entrypoint (`entrypoint.sh`), not by the agent's internal logic (pi). They map to existing phases:

| Entrypoint phase | Step | Example message |
|---|---|---|
| `pi` running | `generating` | `"Writing Widget.tsx…"` |
| `vite build` running | `building` | `"Bundling widget…"` |
| (between build and upload) | `verifying` | `"Verifying build output…"` |
| `upload.mjs` running | `uploading` | `"Uploading to storage…"` |

Keeping the contract at the entrypoint level (shell `echo` statements) keeps it simple and within our control — no changes to pi or the agent's internal behavior.

### 5.3 Redis storage

- `widget:{id}:progress` — list of JSON strings: `["{step,message,ts}", …]`. Written by orchestrator, read by backend.
- `widget:{id}:log` — list of raw lines, capped via `LTRIM` to last 500. Written by orchestrator, not surfaced in the UI (debugging only).
- Both keys are cleared when the widget is deleted (existing `DELETE /widgets/:id` extends to these keys).

Two services share one Redis (Valkey) instance — already the case today (both read/write `widget:{id}` hashes).

## 6. PodLogWatcher (orchestrator)

New service in `packages/orchestrator/src/jobs/`, parallel to `JobWatcher`.

### 6.1 Responsibilities

1. Discover agent pods via a pod informer (label `widget-id`) on the `agent-jobs` namespace.
2. Open a streaming log connection per active pod via `CoreV1Api.readNamespacedPodLog({ follow: true })`.
3. Parse `PROGRESS` lines → `RPUSH` to `widget:{id}:progress`.
4. Retain raw lines → `RPUSH` to `widget:{id}:log` + `LTRIM` to 500.
5. Stop streaming when the pod terminates.

### 6.2 Shape

```ts
@Injectable()
export class PodLogWatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private informer: k8s.Informer<k8s.V1Pod> | undefined;
  private readonly streams = new Map<string, { abort: AbortController; cleanup: () => void }>();

  constructor(@Inject("REDIS") private readonly redis: Redis) {}

  // Pod informer on agent-jobs namespace, label selector widget-id
  // On ADD: start streaming logs for that pod
  // On DELETE/MODIFY (terminated): stop streaming
  // On ERROR: log, informer reconnects automatically (same pattern as JobWatcher)

  private async streamPodLogs(widgetId: string, podName: string): Promise<void> {
    // CoreV1Api.readNamespacedPodLog({ name, namespace, follow: true, sinceTime })
    //   - Parse each line:
    //       if starts with "PROGRESS " → parse JSON → RPUSH to widget:{id}:progress
    //                                 → PUBLISH to widget:{id}:progress:events (for future SSE)
    //       always → RPUSH to widget:{id}:log, then LTRIM to 500
    //   - On stream end (pod terminated): cleanup
    //   - On stream error before termination: reconnect with sinceTime = last-seen timestamp
  }
}
```

### 6.3 Streaming details

- `CoreV1Api.readNamespacedPodLog({ follow: true })` returns a Node.js stream.
- **Reconnection:** on stream error/close before pod termination, reconnect with `sinceTime` set to the timestamp of the last received line. Prevents gaps.
- **Backpressure:** if Redis is slow, apply backpressure by pausing the log stream (`.pause()` / `.resume()`).
- **Resource limits:** one open HTTP stream per active widget. At prototype scale (single-digit concurrent widgets) this is fine. For higher throughput later, consider an LRU cap with queueing.

### 6.4 Pod informer vs. Job informer

- The existing `JobWatcher` watches **Jobs** (watches terminal conditions: Complete/Failed → sets status ready/failed).
- The new `PodLogWatcher` watches **Pods** (watches lifecycle: Pending → Running → Succeeded/Failed → opens/closes log streams).
- Both key off the same `widget-id` label. They're decoupled: PodLogWatcher doesn't depend on JobWatcher, and vice versa. Either can fail without breaking the other.

### 6.5 Relationship to JobWatcher

- `JobWatcher` still owns terminal status (ready/failed) — that's its job.
- `PodLogWatcher` owns progress events only. It does **not** set widget status.
- If a pod completes but `JobWatcher` hasn't fired yet (race), `PodLogWatcher` just stops streaming — no status change. `JobWatcher` will catch up.
- If `PodLogWatcher` fails entirely (informer won't start, Redis down), the user sees the old spinner — graceful degradation. The widget still completes; only progress feedback is lost.

### 6.6 Failure modes

| Failure | Impact | Mitigation |
|---|---|---|
| PodLogWatcher crashes | No progress; status still works via JobWatcher | Watcher is non-critical; restart recovers |
| Log stream disconnects mid-run | Gap in progress events | Reconnect with `sinceTime` |
| PROGRESS line malformed | That event skipped | Continue parsing; log a warning |
| Redis down | No progress persisted | PodLogWatcher retries; events lost if Redis stays down |
| Pod never produces logs | Empty progress list | Shell falls back to spinner + status-derived step labels |

## 7. Backend changes

### 7.1 New endpoint: `GET /widgets/:id/progress`

Returns the progress event list from Redis. Read-only, cheap (single `LRANGE`).

```ts
@Get(":id/progress")
async getProgress(@Param("id") id: string): Promise<ProgressEvent[]> {
  return this.progressStore.getProgress(id);
}
```

Where `ProgressEvent` is:

```ts
interface ProgressEvent {
  step: "generating" | "building" | "verifying" | "uploading";
  message: string;
  ts: string;  // ISO 8601, stamped by orchestrator on receipt
}
```

### 7.2 ProgressStore (separate from WidgetStore)

A separate `ProgressStore` interface injected into the controller, keeping progress concerns distinct from widget CRUD:

```ts
interface ProgressStore {
  getProgress(id: string): Promise<ProgressEvent[]>;
  clear(id: string): Promise<void>;  // deletes both widget:{id}:progress and widget:{id}:log
}
```

Implemented by a `RedisProgressStore` backed by the same Valkey instance. Keeps `WidgetStore` focused on widget records. The `clear` method deletes both the progress list and the raw log list — they're lifecycle-coupled to the widget.

### 7.3 Deletion

Existing `DELETE /widgets/:id` extends to also delete `widget:{id}:progress` and `widget:{id}:log`. Otherwise completed/failed widget cards that get deleted leave orphan progress data.

### 7.4 No changes to status endpoint

`GET /widgets/:id` (status endpoint) stays as-is. The shell polls both status and progress independently.

## 8. Shell changes

### 8.1 api.ts

Add types and fetcher:

```ts
export type ProgressStep = "generating" | "building" | "verifying" | "uploading";

export interface ProgressEvent {
  step: ProgressStep;
  message: string;
  ts: string;
}

export async function getWidgetProgress(id: string): Promise<ProgressEvent[]> {
  const res = await fetch(`${API_BASE}/widgets/${id}/progress`);
  if (!res.ok) throw new Error(`getWidgetProgress: ${res.status}`);
  return res.json();
}
```

### 8.2 WidgetCard.tsx

The main change. Today it shows a spinner with a single label. New behavior:

- Polls progress alongside status (same 3s interval — add a `getWidgetProgress` call in the same tick as the existing `getWidget` poll).
- Renders a **step list** instead of a bare spinner:

```
┌─────────────────────────────┐
│  ×                          │
│                             │
│  ✓ Queued                   │
│  ✓ Generating widget…       │
│    Writing Widget.tsx…      │
│  → Building widget…         │
│    Bundling widget…          │
│  ○ Verifying                │
│  ○ Uploading                │
│                             │
└─────────────────────────────┘
```

- **Step states:** `done` (✓, has events for this step), `active` (→, latest step), `pending` (○, not yet reached)
- **Active step** = the step of the most recent progress event. Shows its latest message beneath.
- **Queued** is always shown as done once status moves past `pending` — it's the implicit first step before any PROGRESS event arrives.

### 8.3 Failed state

Step list still renders; last step marked as failed (✗) with the error message below. Replaces the current error card content but keeps the step context visible.

### 8.4 Polling lifecycle

- Start polling progress when status is `pending` or `running`.
- Stop when status reaches `ready` or `failed`.
- Same `POLL_INTERVAL_MS` (3000ms) as today — could be tightened to 1–2s for progress since it's cheap (small payload, single `LRANGE`).

### 8.5 Graceful degradation

- If `getWidgetProgress` fails (404, network error): fall back to the current spinner + step label derived from status only (`pending` → "Queued…", `running` → "Building widget…"). Progress is a progressive enhancement.
- If progress list is empty (pod hasn't emitted events yet, or PodLogWatcher isn't running): same fallback.

### 8.6 No changes to CreateWidgetModal

Still shows "Creating…" while the POST is in flight. That's a separate, sub-second phase; not worth surfacing progress for.

## 9. Handling missed transitions

Two layers of "missed transition" to handle:

### 9.1 Missed by the shell (poll gap)

The shell polls every 3s. A widget can emit multiple events in one interval (e.g. `generating` → `building` → `verifying` in rapid succession for a fast build). Since the backend returns the **full list** (`LRANGE 0 -1`), not just the latest event, the shell sees every event on the next poll. The step list is rendered from the complete history, not a diff — so no transition is visually missed, it just appears on the next poll. Worst case: a 3s delay before a fast step shows up. Acceptable.

### 9.2 Missed by the orchestrator (stream gap)

If `PodLogWatcher`'s log stream disconnects and reconnects with `sinceTime`, it could still miss lines if:
- The pod rotated logs between disconnect and reconnect (k8s default: 10MB × 5 files).
- `sinceTime` has second-level granularity; multiple events in the same second could be re-processed (idempotent — see below) or the first could be missed.

**Mitigations:**
- **Reconnect with `sinceTime`** = timestamp of last received line. Covers the common case (transient network blip).
- **Idempotent writes:** track the last raw line hash per widget in `PodLogWatcher` memory; skip lines already seen on reconnect. Simple, works for prototype scale.

**For truly missed events (log rotation, pod restart):**
- The step list is **reconstructable from status**: if status is `running` but progress only shows `generating` events, the UI infers the widget is past generating. The step list shows a soft "in progress" state for steps with no events between the last known step and the current status.
- Specifically: derive the **current step** from status when progress is stale. `pending` → queued. `running` with progress events → last event's step. `running` with no progress events → "generating" (first step after queued). This prevents the UI from showing "Queued…" forever if the log stream never connects.

**Key principle:** status is the source of truth for the current phase, progress events add texture. If progress is incomplete, the UI degrades gracefully to status-derived step labels — which is exactly today's behavior. Progress is always a progressive enhancement on top of status.

## 10. Transport upgrade path (SSE / WebSockets)

The design is forward-compatible to a push transport. The transport is a swappable boundary — only the last hop (backend → shell) depends on it:

```
Agent stdout ──> PodLogWatcher ──> Redis list ──> [transport] ──> Shell
                                    (persistent)        ↑ swap this
```

- **PodLogWatcher → Redis:** unchanged. Always writes the full event list to Redis regardless of how the shell consumes it. Durable source of truth.
- **Backend → Shell:** the only hop that changes. Today: `GET /widgets/:id/progress` returns the full list (poll). Tomorrow: SSE stream that pushes new events as `PodLogWatcher` writes them.

### 10.1 What the design does now to prepare

Two small things that make the eventual swap trivial:

1. **PodLogWatcher writes to both a list and a pub/sub channel.** Today only the list is consumed. Adding `PUBLISH` after `RPUSH` is a one-liner and costs nothing — it future-proofs the watcher so a future SSE endpoint can subscribe without touching the orchestrator.
2. **Shell fetches full history on mount.** This pattern works for both polling and SSE — in the SSE case, fetch history first, then open the stream for deltas. The step-list rendering logic is identical; only "how do I get new events" changes.

### 10.2 The upgrade path

**Step 1 (this design): polling.** `GET /widgets/:id/progress` returns the full list. Shell polls every 3s. Simple, robust, works.

**Step 2 (later): SSE.** Add `GET /widgets/:id/progress/stream` as a new endpoint. Server keeps the connection open, uses Redis pub/sub (`SUBSCRIBE widget:{id}:progress:events`) to push new events as they arrive. Shell opens one `EventSource` per active widget card instead of polling. The polling endpoint stays — useful for initial load and clients that don't support SSE.

**Step 3 (if ever needed): WebSockets.** Same shape — the backend's SSE handler becomes a WS handler. Redis pub/sub is transport-agnostic. SSE is almost certainly enough for this use case (one-way push, HTTP-based, auto-reconnects, no framing protocol).

## 11. Testing

### 11.1 Agent entrypoint

No unit tests needed — it's shell echoes. Verified by integration: the PROGRESS lines appear in pod logs.

### 11.2 PodLogWatcher

Unit tests with a mocked k8s API (same pattern as existing `JobWatcher` tests):
- `streamPodLogs` parses PROGRESS lines → RPUSH to correct Redis keys.
- Non-PROGRESS lines → RPUSH to log key, LTRIM caps at 500.
- Malformed PROGRESS line (bad JSON) → skipped, stream continues.
- Stream disconnect → reconnect with `sinceTime` of last received line.
- Pod termination → stream cleanup, no status change (JobWatcher's job).
- PodLogWatcher failure → graceful degradation (widget still completes via JobWatcher).

### 11.3 Backend

Integration tests:
- `GET /widgets/:id/progress` returns events from Redis.
- `DELETE /widgets/:id` also removes `progress` and `log` keys.
- Returns empty list (not 404) when no progress exists.

### 11.4 Shell

Component tests for `WidgetCard`:
- Renders step list from progress events.
- Marks correct step as active based on latest event.
- Falls back to status-derived label when progress fetch fails.
- Falls back to status-derived label when progress list is empty.
- Failed state shows step list with error, not bare error card.

### 11.5 Existing tests stay green

Changes are additive: new endpoint, new service, new UI rendering. Nothing in the existing status/poll/delete flow changes structurally.

## 12. Scope

**In scope:**
- Agent entrypoint emits PROGRESS lines to stdout.
- `PodLogWatcher` service in orchestrator: pod informer, log streaming, parsing, Redis persistence.
- `GET /widgets/:id/progress` endpoint + `ProgressStore` in backend.
- `WidgetCard` step-list rendering with graceful degradation.
- Delete cleanup for progress/log keys.

**Out of scope:**
- SSE/WebSockets transport (design is forward-compatible; implementation deferred).
- Argo Workflow integration (design is execution-model-agnostic; no Argo-specific work needed now).
- Full raw log viewer in the UI (logs persisted for debugging, not surfaced).
- Agent-side metrics (token usage, iteration count, elapsed time) — not in the event format.
- NetworkPolicy enforcement / full network isolation (orthogonal; this design is compatible with both current and target posture).

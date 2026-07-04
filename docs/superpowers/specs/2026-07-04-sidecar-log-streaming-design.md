# Design: Sidecar-Based Log Streaming

**Date:** 2026-07-04
**Status:** Draft (awaiting user review)

## 1. Problem

The current `PodLogWatcher` pulls pod logs via the k8s API. This approach has been unreliable across every step:

- The `@kubernetes/client-node` 1.3.0 `Log` class returns 400/204 for completed pods (non-200 statuses throw `ApiException`)
- `readNamespacedPod` returns a `RequestContext`, not a `V1Pod` — the API surface changed from earlier versions
- Argo pods have multiple containers (`init`, `wait`, `main`) — the log API requires specifying which
- The informer fires duplicate events on re-list, causing duplicate PROGRESS events in Redis
- Timing races: pods complete between informer polls, so the log stream connects after the pod is deleted (404)
- The `kubectl logs` fallback works but is a hack — it spawns a subprocess per pod and isn't testable

## 2. Goal

Replace the pull-based `PodLogWatcher` with a push-based sidecar that tails a shared progress file and writes directly to Redis. The sidecar runs alongside each step's `main` container in the same pod, sharing the `workspace` PVC.

## 3. Constraints

- **No k8s log API dependency.** The sidecar reads from a file on the shared PVC, not from the k8s API.
- **No Argo internals.** The sidecar tails a regular file, not emissary's internal log capture paths.
- **Static binary.** The Go binary is compiled once with `CGO_ENABLED=0`, baked into a `FROM scratch` image (~5MB).
- **Argo manages sidecar lifecycle.** The emissary executor kills the sidecar after the `main` container finishes. The sidecar doesn't need its own exit logic.
- **All steps covered.** Every step template (generate, static-qc, build, upload) gets the sidecar.

## 4. Architecture

### Data flow

```
entrypoint.sh writes to stdout
    ↓ tee /workspace/progress.log
/workspace/progress.log (shared PVC)
    ↓ tail -f
progress-shipper (Go sidecar)
    ↓ RPUSH
Redis: widget:{id}:progress (PROGRESS events)
Redis: widget:{id}:raw (all lines, for debugging)
    ↓ LRANGE
ProgressStore (backend) → GET /widgets/:id/progress
    ↓ poll
Shell: deriveSteps → WidgetCard
```

### What gets removed

- `PodLogWatcher` — the entire informer + log streaming + reconnect + kubectl fallback machinery
- `parse-log-line.ts` — parsing moves into the Go binary
- `jobs.module.ts` — the `PodLogWatcher` provider
- The `processedPods` set, `activeStreams` map, `attemptReconnect` logic

### What stays

- `ProgressWriter` — kept as the Redis write-side interface (used by the Go binary's logic, not by the orchestrator anymore, but the type definitions and Redis key conventions stay)
- `ProgressStore` (backend) — reads from Redis, serves to shell
- `deriveSteps` (shell) — polls progress, renders step list
- `ProgressStep` type — unchanged

## 5. Entrypoint changes

Each step's entrypoint adds a single line near the top:

```bash
exec > >(tee -a /workspace/progress.log) 2>&1
```

This redirects all stdout/stderr through `tee`, which writes to both stdout (for `kubectl logs` debugging) and `/workspace/progress.log` (for the sidecar). No other entrypoint changes needed — PROGRESS lines and regular logs both flow through.

Files to modify:
- `packages/agent/entrypoint.sh` (generate step)
- `packages/widget-skeleton/scripts/build-entrypoint.sh` (build step)
- The static-qc and upload steps use inline `command` in the WorkflowTemplate (not a separate entrypoint script), so their `command` args add `tee`:

```yaml
# static-qc
command: ["/bin/sh", "-c"]
args:
  - >-
    exec > >(tee -a /workspace/progress.log) 2>&1 &&
    echo 'PROGRESS {"step":"static-qc","message":"Running static analysis…"}' &&
    node /qc/src/run.mjs /workspace/src/Widget.tsx

# upload
command: ["node", "/app/upload.mjs"]
# upload.mjs adds: process.stdout.write to /workspace/progress.log
# OR wrap in sh -c with tee
```

For the upload step (which uses `node /app/upload.mjs`), wrap it:
```yaml
command: ["/bin/sh", "-c"]
args: ["exec > >(tee -a /workspace/progress.log) 2>&1 && node /app/upload.mjs"]
```

## 6. The Go binary (`progress-shipper`)

### Package location

`packages/progress-shipper/` — a new package with:
- `main.go` — the Go source
- `go.mod` — Go module definition
- `Dockerfile` — `FROM scratch` with the compiled binary

### Behavior

1. Read env vars: `WIDGET_ID`, `VALKEY_URL` (e.g. `redis://valkey.agent-dashboard.svc.cluster.local:6379`)
2. Connect to Redis (with reconnect on failure)
3. Tail `/workspace/progress.log` (start from beginning, follow new lines)
4. For each line:
   - `RPUSH widget:{WIDGET_ID}:raw {line}` (all lines, for debugging)
   - If the line matches `PROGRESS {json}`, parse the JSON, add a `ts` field if missing, and `RPUSH widget:{WIDGET_ID}:progress {json}`
5. When the file is closed/EOF and no new lines arrive (main container exited), exit

### Redis key conventions

Same as the existing `ProgressWriter`:
- `widget:{id}:progress` — JSON-encoded `ProgressEvent` objects (RPUSH'd by the shipper, LRANGE'd by the backend)
- `widget:{id}:raw` — raw log lines (RPUSH'd by the shipper, not currently read by anyone — for future debugging)

### Go dependencies

- `github.com/redis/go-redis/v9` — Redis client
- `github.com/nxadm/tail` — file tailing with `tail -f` semantics

Both are well-established, stable libraries.

### Lifecycle

The Argo emissary executor kills sidecars after the `main` container finishes. The sidecar doesn't need its own exit detection — it just tails and pushes until killed. If the emissary doesn't kill it (edge case), the tail will hit EOF when the main container's process exits and the file stops growing. The shipper waits a few seconds for more data, then exits.

## 7. WorkflowTemplate changes

Each step template gets a `sidecars` entry:

```yaml
- name: generate
  container:
    image: agent-dashboard-agent:dev
    imagePullPolicy: Never
    command: ["/bin/sh", "-c"]
    args: ["exec > >(tee -a /workspace/progress.log) 2>&1 && /entrypoint.sh && cp /workspace/src/Widget.tsx /tmp/widget-src.txt"]
    volumeMounts:
      - { name: workspace, mountPath: /workspace }
  sidecars:
    - name: progress-shipper
      image: progress-shipper:dev
      imagePullPolicy: Never
      env:
        - { name: WIDGET_ID, value: "{{inputs.parameters.widget-id}}" }
        - { name: VALKEY_URL, value: "redis://valkey.agent-dashboard.svc.cluster.local:6379" }
      volumeMounts:
        - { name: workspace, mountPath: /workspace }
```

The sidecar mounts the same `workspace` PVC as the main container, so both can read/write `/workspace/progress.log`.

## 8. Orchestrator changes

### Remove

- `packages/orchestrator/src/jobs/pod-log-watcher.ts` — deleted entirely
- `packages/orchestrator/src/jobs/parse-log-line.ts` — deleted (parsing moves to Go binary)
- `packages/orchestrator/src/jobs/jobs.module.ts` — remove `PodLogWatcher` provider
- `packages/orchestrator/test/pod-log-watcher.spec.ts` — deleted
- `packages/orchestrator/test/parse-log-line.spec.ts` — deleted

### Keep

- `ProgressWriter` — the type definitions and Redis key conventions stay (used by the Go binary's logic, referenced by `store.module.ts`)
- `job-watcher.ts`, `job-dispatcher.ts`, `queue.consumer.ts` — unchanged

### Network policy

The `agent-jobs` namespace's `NetworkPolicy` currently allows DNS, Garage, and external HTTPS. The sidecar needs Redis access (`valkey.agent-dashboard.svc.cluster.local:6379`). Add an egress rule for the `agent-dashboard` namespace on port 6379.

## 9. Image build

`scripts/image-build.sh` adds the progress-shipper image:

```bash
build_and_load "$SHIPPER_IMAGE" "packages/progress-shipper/Dockerfile"
```

The Dockerfile builds the Go binary in a `golang` builder stage, then copies it to `scratch`:

```dockerfile
FROM golang:1.24 AS builder
WORKDIR /app
COPY packages/progress-shipper/go.mod packages/progress-shipper/go.sum ./
RUN go mod download
COPY packages/progress-shipper/main.go ./
RUN CGO_ENABLED=0 go build -o progress-shipper .

FROM scratch
COPY --from=builder /app/progress-shipper /progress-shipper
ENTRYPOINT ["/progress-shipper"]
```

## 10. Testing

### Unit tests (Go)

The Go binary's parsing logic is testable in isolation:
- `parseLine(line)` → returns `{type: "progress", event}` or `{type: "log", line}`
- Test with valid PROGRESS lines, malformed JSON, non-PROGRESS lines, empty lines

### Integration

The e2e pipeline tests (`e2e/pipeline.spec.ts`) verify the end-to-end flow: PROGRESS events appear in `GET /widgets/:id/progress` during a pipeline run. No changes needed to the e2e tests — they test the outcome (progress events in Redis), not the mechanism (sidecar vs PodLogWatcher).

### What's NOT tested

- The Go binary's Redis connection logic — relies on `go-redis`'s built-in reconnect
- The file tailing — relies on `nxadm/tail`'s `tail -f` semantics
- The sidecar lifecycle — relies on Argo's emissary executor killing sidecars

## 11. Migration

This is a clean replacement, not a gradual migration:

1. Build the Go binary + image
2. Update all entrypoints to write to `/workspace/progress.log`
3. Add sidecars to the WorkflowTemplate
4. Remove PodLogWatcher + parse-log-line from the orchestrator
5. Update `image-build.sh` to build the progress-shipper image
6. Update the NetworkPolicy to allow Redis egress

The orchestrator code change is purely deletion — no new code to add. The Go binary is self-contained.

## 12. Scope

**In scope:**
- Go binary (`packages/progress-shipper/`)
- Entrypoint changes (add `tee` to all step entrypoints)
- WorkflowTemplate changes (add sidecars)
- Orchestrator deletion (remove PodLogWatcher, parse-log-line, their tests)
- Image build changes
- NetworkPolicy update

**Out of scope:**
- The `widget:{id}:raw` Redis key — created but not consumed (for future debugging)
- Structured logging from the Go binary itself
- Metrics/monitoring of the shipper
- Backfilling historical progress from old widgets

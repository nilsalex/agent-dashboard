# Sidecar Log Streaming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the pull-based `PodLogWatcher` with a push-based Go sidecar that tails a shared progress file and writes directly to Redis.

**Architecture:** Each step's entrypoint writes stdout to `/workspace/progress.log` via `tee`. A `progress-shipper` Go sidecar tails this file and pushes PROGRESS events + raw lines to Redis. Argo's emissary executor kills the sidecar when the main container finishes. The entire `PodLogWatcher` + `parse-log-line` machinery is deleted from the orchestrator.

**Tech Stack:** Go 1.24+, `github.com/redis/go-redis/v9`, `github.com/nxadm/tail`, Docker (scratch image), Argo Workflows sidecars

---

## File Structure

**New package** (`packages/progress-shipper/`):
- Create: `packages/progress-shipper/main.go` — the Go binary (tail file, parse PROGRESS, push to Redis)
- Create: `packages/progress-shipper/go.mod` — Go module definition
- Create: `packages/progress-shipper/main_test.go` — unit tests for parsing logic
- Create: `packages/progress-shipper/Dockerfile` — multi-stage build (golang → scratch)

**Entrypoints** (add `tee` to progress file):
- Modify: `packages/agent/entrypoint.sh` — add `exec > >(tee -a /workspace/progress.log) 2>&1`
- Modify: `packages/widget-skeleton/scripts/build-entrypoint.sh` — same
- Modify: `k8s/argo-workflow-template.yaml` — add `tee` to static-qc and upload step args, add sidecars to all step templates

**Orchestrator** (delete PodLogWatcher):
- Delete: `packages/orchestrator/src/jobs/pod-log-watcher.ts`
- Delete: `packages/orchestrator/src/jobs/parse-log-line.ts`
- Delete: `packages/orchestrator/test/pod-log-watcher.spec.ts`
- Delete: `packages/orchestrator/test/parse-log-line.spec.ts`
- Modify: `packages/orchestrator/src/jobs/jobs.module.ts` — remove PodLogWatcher provider

**Infra**:
- Modify: `k8s/network-policy.yaml` — add Redis egress rule
- Modify: `scripts/image-build.sh` — add progress-shipper image

---

## Task 1: Create the Go binary with parsing tests

**Files:**
- Create: `packages/progress-shipper/go.mod`
- Create: `packages/progress-shipper/main.go`
- Create: `packages/progress-shipper/main_test.go`

This task creates the Go binary that tails `/workspace/progress.log`, parses PROGRESS lines, and pushes them to Redis. The parsing logic is unit-tested in isolation.

- [ ] **Step 1: Create go.mod**

Create `packages/progress-shipper/go.mod`:

```go.mod
module progress-shipper

go 1.24.0

require (
	github.com/nxadm/tail v1.4.11
	github.com/redis/go-redis/v9 v9.7.0
)
```

- [ ] **Step 2: Create main.go**

Create `packages/progress-shipper/main.go`:

```go
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	"github.com/nxadm/tail"
	"github.com/redis/go-redis/v9"
)

const (
	progressFile = "/workspace/progress.log"
	progressPrefix = "PROGRESS "
)

// parsedLine is the result of parsing a log line.
type parsedLine struct {
	isProgress bool
	rawLine    string
	event      *progressEvent
}

// progressEvent is the JSON structure of a PROGRESS line's payload.
type progressEvent struct {
	Step    string `json:"step"`
	Message string `json:"message"`
	Ts      string `json:"ts"`
}

// parseLine parses a single log line from the progress file.
func parseLine(line string) parsedLine {
	line = strings.TrimRight(line, "\n\r")
	if line == "" {
		return parsedLine{rawLine: line}
	}
	if !strings.HasPrefix(line, progressPrefix) {
		return parsedLine{rawLine: line}
	}
	jsonPart := strings.TrimPrefix(line, progressPrefix)
	var event progressEvent
	if err := json.Unmarshal([]byte(jsonPart), &event); err != nil {
		return parsedLine{rawLine: line}
	}
	if event.Step == "" {
		return parsedLine{rawLine: line}
	}
	if event.Ts == "" {
		event.Ts = time.Now().UTC().Format(time.RFC3339Nano)
	}
	return parsedLine{isProgress: true, rawLine: line, event: &event}
}

// validSteps is the set of recognized progress step values.
var validSteps = map[string]bool{
	"generating":    true,
	"static-qc":     true,
	"building":      true,
	"functional-qc": true,
	"uploading":     true,
}

func main() {
	widgetID := os.Getenv("WIDGET_ID")
	valkeyURL := os.Getenv("VALKEY_URL")
	if widgetID == "" || valkeyURL == "" {
		log.Fatal("WIDGET_ID and VALKEY_URL env vars are required")
	}

	rdb := redis.NewClient(&redis.Options{Addr: valkeyURL})
	ctx := context.Background()

	// Wait for Redis
	for i := 0; i < 30; i++ {
		if err := rdb.Ping(ctx).Err(); err == nil {
			break
		}
		time.Sleep(time.Second)
	}
	if err := rdb.Ping(ctx).Err(); err != nil {
		log.Fatalf("Cannot connect to Redis at %s: %v", valkeyURL, err)
	}

	progressKey := fmt.Sprintf("widget:%s:progress", widgetID)
	rawKey := fmt.Sprintf("widget:%s:raw", widgetID)

	// Tail the progress file (read from beginning, follow new lines)
	t, err := tail.TailFile(progressFile, tail.Config{
		Follow:    true,
		ReOpen:    true,
		MustExist: false,
		Poll:      true,
		Logger:    tail.DiscardingLogger,
	})
	if err != nil {
		log.Fatalf("Cannot tail %s: %v", progressFile, err)
	}
	defer t.Stop()

	log.Printf("progress-shipper started for widget %s", widgetID)

	for line := range t.Lines {
		parsed := parseLine(line.Text)

		// Push raw line
		if err := rdb.RPush(ctx, rawKey, parsed.rawLine).Err(); err != nil {
			log.Printf("Failed to push raw line: %v", err)
		}

		// Push progress event
		if parsed.isProgress && validSteps[parsed.event.Step] {
			jsonBytes, _ := json.Marshal(parsed.event)
			if err := rdb.RPush(ctx, progressKey, string(jsonBytes)).Err(); err != nil {
				log.Printf("Failed to push progress event: %v", err)
			}
		}
	}

	log.Printf("progress-shipper stopped for widget %s", widgetID)
}
```

- [ ] **Step 3: Create main_test.go**

Create `packages/progress-shipper/main_test.go`:

```go
package main

import "testing"

func TestParseLine_ProgressLine(t *testing.T) {
	result := parseLine(`PROGRESS {"step":"generating","message":"Writing Widget.tsx…"}`)
	if !result.isProgress {
		t.Error("expected isProgress=true")
	}
	if result.event == nil {
		t.Fatal("expected event to be non-nil")
	}
	if result.event.Step != "generating" {
		t.Errorf("expected step=generating, got %s", result.event.Step)
	}
	if result.event.Message != "Writing Widget.tsx…" {
		t.Errorf("expected message=Writing Widget.tsx…, got %s", result.event.Message)
	}
}

func TestParseLine_ProgressLineWithTimestamp(t *testing.T) {
	result := parseLine(`PROGRESS {"step":"building","message":"Bundling…","ts":"2026-01-01T00:00:00Z"}`)
	if !result.isProgress || result.event == nil {
		t.Fatal("expected progress event")
	}
	if result.event.Ts != "2026-01-01T00:00:00Z" {
		t.Errorf("expected ts to be preserved, got %s", result.event.Ts)
	}
}

func TestParseLine_ProgressLineWithoutTimestamp(t *testing.T) {
	result := parseLine(`PROGRESS {"step":"generating","message":"test"}`)
	if !result.isProgress || result.event == nil {
		t.Fatal("expected progress event")
	}
	if result.event.Ts == "" {
		t.Error("expected ts to be auto-filled")
	}
}

func TestParseLine_NonProgressLine(t *testing.T) {
	result := parseLine("==> Running pi agent")
	if result.isProgress {
		t.Error("expected isProgress=false")
	}
	if result.event != nil {
		t.Error("expected event to be nil")
	}
	if result.rawLine != "==> Running pi agent" {
		t.Errorf("expected rawLine preserved, got %s", result.rawLine)
	}
}

func TestParseLine_MalformedJSON(t *testing.T) {
	result := parseLine(`PROGRESS {invalid json}`)
	if result.isProgress {
		t.Error("expected isProgress=false for malformed JSON")
	}
}

func TestParseLine_EmptyStep(t *testing.T) {
	result := parseLine(`PROGRESS {"step":"","message":"test"}`)
	if result.isProgress {
		t.Error("expected isProgress=false for empty step")
	}
}

func TestParseLine_EmptyLine(t *testing.T) {
	result := parseLine("")
	if result.isProgress {
		t.Error("expected isProgress=false for empty line")
	}
}

func TestParseLine_LineWithTrailingNewline(t *testing.T) {
	result := parseLine("PROGRESS {\"step\":\"generating\",\"message\":\"test\"}\n")
	if !result.isProgress {
		t.Error("expected isProgress=true despite trailing newline")
	}
}
```

- [ ] **Step 4: Run tests**

Run: `cd packages/progress-shipper && nix shell nixpkgs#go -c go mod tidy && nix shell nixpkgs#go -c go test -v ./...`
Expected: all tests pass

- [ ] **Step 5: Commit**

```bash
git add packages/progress-shipper/
git commit -m "feat(progress-shipper): Go binary with PROGRESS parsing and Redis push"
```

---

## Task 2: Create the progress-shipper Dockerfile

**Files:**
- Create: `packages/progress-shipper/Dockerfile`

- [ ] **Step 1: Create Dockerfile**

Create `packages/progress-shipper/Dockerfile`:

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

- [ ] **Step 2: Generate go.sum**

Run: `cd packages/progress-shipper && nix shell nixpkgs#go -c go mod tidy`
Expected: `go.sum` file created

- [ ] **Step 3: Build the image**

Run: `docker build -t progress-shipper:dev -f packages/progress-shipper/Dockerfile . 2>&1 | tail -10`
Expected: builds with no errors

- [ ] **Step 4: Commit**

```bash
git add packages/progress-shipper/Dockerfile packages/progress-shipper/go.sum
git commit -m "chore(progress-shipper): Dockerfile (scratch + static Go binary)"
```

---

## Task 3: Add progress-shipper to image-build.sh

**Files:**
- Modify: `scripts/image-build.sh`

- [ ] **Step 1: Add the shipper image to image-build.sh**

In `scripts/image-build.sh`, add after the `UPLOADER_IMAGE` line:

```bash
SHIPPER_IMAGE="progress-shipper:dev"
```

And add at the end (before `echo "==> Done..."`):

```bash
build_and_load "$SHIPPER_IMAGE" "packages/progress-shipper/Dockerfile"
```

The full image list should be:

```bash
BACKEND_IMAGE="agent-dashboard:dev"
AGENT_IMAGE="agent-dashboard-agent:dev"
QC_IMAGE="agent-dashboard-qc:dev"
BUILDER_IMAGE="agent-dashboard-builder:dev"
FQC_IMAGE="agent-dashboard-fqc:dev"
UPLOADER_IMAGE="agent-dashboard-uploader:dev"
SHIPPER_IMAGE="progress-shipper:dev"
CLUSTER_NAME="agent-dashboard"
```

And the build calls:

```bash
build_and_load "$BACKEND_IMAGE" "Dockerfile"
build_and_load "$AGENT_IMAGE" "packages/agent/Dockerfile"
build_and_load "$QC_IMAGE" "packages/qc/Dockerfile"
build_and_load "$BUILDER_IMAGE" "packages/widget-skeleton/Dockerfile"
build_and_load "$FQC_IMAGE" "packages/fqc/Dockerfile"
build_and_load "$UPLOADER_IMAGE" "packages/uploader/Dockerfile"
build_and_load "$SHIPPER_IMAGE" "packages/progress-shipper/Dockerfile"
```

- [ ] **Step 2: Verify bash syntax**

Run: `bash -n scripts/image-build.sh`
Expected: no output (syntax OK)

- [ ] **Step 3: Commit**

```bash
git add scripts/image-build.sh
git commit -m "chore(infra): build progress-shipper image"
```

---

## Task 4: Add `tee` to entrypoints

**Files:**
- Modify: `packages/agent/entrypoint.sh`
- Modify: `packages/widget-skeleton/scripts/build-entrypoint.sh`

- [ ] **Step 1: Add tee to generate entrypoint**

In `packages/agent/entrypoint.sh`, add after the `set -euo pipefail` line (line 2):

```bash
exec > >(tee -a /workspace/progress.log) 2>&1
```

The first 3 lines should be:

```bash
#!/usr/bin/env bash
set -euo pipefail
exec > >(tee -a /workspace/progress.log) 2>&1
```

- [ ] **Step 2: Add tee to build entrypoint**

In `packages/widget-skeleton/scripts/build-entrypoint.sh`, add after the `set -euo pipefail` line (line 2):

```bash
exec > >(tee -a /workspace/progress.log) 2>&1
```

The first 3 lines should be:

```bash
#!/usr/bin/env bash
set -euo pipefail
exec > >(tee -a /workspace/progress.log) 2>&1
```

- [ ] **Step 3: Verify bash syntax**

Run: `bash -n packages/agent/entrypoint.sh && bash -n packages/widget-skeleton/scripts/build-entrypoint.sh`
Expected: no output (syntax OK)

- [ ] **Step 4: Commit**

```bash
git add packages/agent/entrypoint.sh packages/widget-skeleton/scripts/build-entrypoint.sh
git commit -m "feat(entrypoints): tee stdout to /workspace/progress.log for sidecar"
```

---

## Task 5: Add sidecars to the WorkflowTemplate

**Files:**
- Modify: `k8s/argo-workflow-template.yaml`

Add a `progress-shipper` sidecar to each step template (generate, static-qc, build, upload). Also add `tee` to the static-qc and upload step args (they use inline commands, not entrypoint scripts).

- [ ] **Step 1: Add sidecar to generate template**

In `k8s/argo-workflow-template.yaml`, find the `generate` template's `container` section. After the `volumeMounts` block, add a `sidecars` section:

```yaml
      sidecars:
        - name: progress-shipper
          image: progress-shipper:dev
          imagePullPolicy: Never
          env:
            - name: WIDGET_ID
              value: "{{inputs.parameters.widget-id}}"
            - name: VALKEY_URL
              value: "redis://valkey.agent-dashboard.svc.cluster.local:6379"
          volumeMounts:
            - name: workspace
              mountPath: /workspace
```

Also update the generate step's `args` to add `tee` at the beginning:

```yaml
        args:
          - >-
            exec > >(tee -a /workspace/progress.log) 2>&1 &&
            /entrypoint.sh &&
            echo "==> Capturing Widget.tsx for retry context" &&
            cp /workspace/src/Widget.tsx /tmp/widget-src.txt
```

- [ ] **Step 2: Add sidecar + tee to static-qc template**

In the `static-qc` template, update `args` to prepend `tee`:

```yaml
        args:
          - >-
            exec > >(tee -a /workspace/progress.log) 2>&1 &&
            echo 'PROGRESS {"step":"static-qc","message":"Running static analysis…"}' &&
            node /qc/src/run.mjs /workspace/src/Widget.tsx
```

And add the sidecar after the `volumeMounts`:

```yaml
      sidecars:
        - name: progress-shipper
          image: progress-shipper:dev
          imagePullPolicy: Never
          env:
            - name: WIDGET_ID
              value: "{{workflow.parameters.widget-id}}"
            - name: VALKEY_URL
              value: "redis://valkey.agent-dashboard.svc.cluster.local:6379"
          volumeMounts:
            - name: workspace
              mountPath: /workspace
```

- [ ] **Step 3: Add sidecar to build template**

In the `build` template, add the sidecar after `volumeMounts`. The build entrypoint already has `tee` from Task 4.

```yaml
      sidecars:
        - name: progress-shipper
          image: progress-shipper:dev
          imagePullPolicy: Never
          env:
            - name: WIDGET_ID
              value: "{{workflow.parameters.widget-id}}"
            - name: VALKEY_URL
              value: "redis://valkey.agent-dashboard.svc.cluster.local:6379"
          volumeMounts:
            - name: workspace
              mountPath: /workspace
```

- [ ] **Step 4: Add sidecar + tee to upload template**

In the `upload` template, update the `command` and `args` to wrap with `tee`:

```yaml
        command: ["/bin/sh", "-c"]
        args:
          - >-
            exec > >(tee -a /workspace/progress.log) 2>&1 &&
            node /app/upload.mjs
```

And add the sidecar after `volumeMounts`:

```yaml
      sidecars:
        - name: progress-shipper
          image: progress-shipper:dev
          imagePullPolicy: Never
          env:
            - name: WIDGET_ID
              value: "{{inputs.parameters.widget-id}}"
            - name: VALKEY_URL
              value: "redis://valkey.agent-dashboard.svc.cluster.local:6379"
          volumeMounts:
            - name: workspace
              mountPath: /workspace
```

- [ ] **Step 5: Validate YAML**

Run: `nix shell nixpkgs#yq -c yq '.' k8s/argo-workflow-template.yaml > /dev/null`
Expected: YAML OK

- [ ] **Step 6: Commit**

```bash
git add k8s/argo-workflow-template.yaml
git commit -m "feat(k8s): add progress-shipper sidecars to all step templates"
```

---

## Task 6: Add Redis egress to NetworkPolicy

**Files:**
- Modify: `k8s/network-policy.yaml`

The progress-shipper sidecar needs to reach Valkey in the `agent-dashboard` namespace on port 6379. The current NetworkPolicy only allows DNS, Garage, and external HTTPS.

- [ ] **Step 1: Add Redis egress rule**

In `k8s/network-policy.yaml`, add a new egress rule after the Garage rule and before the external HTTPS rule:

```yaml
    # Valkey (in-cluster, agent-dashboard namespace)
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: agent-dashboard
      ports:
        - port: 6379
          protocol: TCP
```

The full egress section should be:

```yaml
  egress:
    # DNS (kube-dns)
    - ports:
        - port: 53
          protocol: UDP
        - port: 53
          protocol: TCP
    # Garage S3 API (in-cluster)
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: garage
      ports:
        - port: 3900
          protocol: TCP
    # Valkey (in-cluster, agent-dashboard namespace)
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: agent-dashboard
      ports:
        - port: 6379
          protocol: TCP
    # External HTTPS — for LLM proxy
    - ports:
        - port: 443
          protocol: TCP
```

- [ ] **Step 2: Validate YAML**

Run: `nix shell nixpkgs#yq -c yq '.' k8s/network-policy.yaml > /dev/null`
Expected: YAML OK

- [ ] **Step 3: Commit**

```bash
git add k8s/network-policy.yaml
git commit -m "fix(k8s): allow Redis egress from agent-jobs to agent-dashboard namespace"
```

---

## Task 7: Remove PodLogWatcher from the orchestrator

**Files:**
- Delete: `packages/orchestrator/src/jobs/pod-log-watcher.ts`
- Delete: `packages/orchestrator/src/jobs/parse-log-line.ts`
- Delete: `packages/orchestrator/test/pod-log-watcher.spec.ts`
- Delete: `packages/orchestrator/test/parse-log-line.spec.ts`
- Modify: `packages/orchestrator/src/jobs/jobs.module.ts`

- [ ] **Step 1: Delete PodLogWatcher files**

```bash
rm packages/orchestrator/src/jobs/pod-log-watcher.ts
rm packages/orchestrator/src/jobs/parse-log-line.ts
rm packages/orchestrator/test/pod-log-watcher.spec.ts
rm packages/orchestrator/test/parse-log-line.spec.ts
```

- [ ] **Step 2: Remove PodLogWatcher from jobs.module.ts**

Replace the entire content of `packages/orchestrator/src/jobs/jobs.module.ts` with:

```ts
import { Module } from "@nestjs/common";
import { JobDispatcher } from "./job-dispatcher";
import { JobWatcher } from "./job-watcher";

@Module({
  providers: [JobDispatcher, JobWatcher],
  exports: [JobDispatcher, JobWatcher],
})
export class JobsModule {}
```

- [ ] **Step 3: Verify orchestrator builds**

Run: `pnpm --filter @agent-dashboard/orchestrator build`
Expected: builds with no errors

- [ ] **Step 4: Verify orchestrator tests pass**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS (remaining tests: job-dispatcher, job-watcher via integration, progress-writer, queue.consumer — PodLogWatcher and parse-log-line tests are deleted)

- [ ] **Step 5: Commit**

```bash
git add -A packages/orchestrator/
git commit -m "refactor(orchestrator): remove PodLogWatcher + parse-log-line (replaced by sidecar)"
```

---

## Task 8: Verify all builds and tests pass

**Files:** None (verification only)

- [ ] **Step 1: Build everything**

Run: `pnpm build:all`
Expected: builds with no errors

- [ ] **Step 2: Run all orchestrator tests**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS

- [ ] **Step 3: Run all backend tests**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS

- [ ] **Step 4: Run all shell tests**

Run: `pnpm --filter @agent-dashboard/shell test`
Expected: PASS

- [ ] **Step 5: Run Go tests**

Run: `cd packages/progress-shipper && nix shell nixpkgs#go -c go test -v ./...`
Expected: PASS

- [ ] **Step 6: Verify all shell scripts are valid**

Run: `bash -n scripts/image-build.sh && bash -n packages/agent/entrypoint.sh && bash -n packages/widget-skeleton/scripts/build-entrypoint.sh`
Expected: no output (all syntax OK)

- [ ] **Step 7: Build all Docker images**

Run: `pnpm image:build 2>&1 | tail -20`
Expected: all 7 images build and load into kind

- [ ] **Step 8: Commit if any files are unstaged**

Run: `git status`
Expected: clean working tree

```bash
git add -A
git commit -m "chore: verify all builds and tests pass for sidecar log streaming" || echo "Nothing to commit"
```

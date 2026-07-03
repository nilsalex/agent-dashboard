# Widget Creation Progress Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the bare spinner during widget creation with a structured step list that shows which phase the agent is in and a short message about what's happening.

**Architecture:** The agent emits structured `PROGRESS` lines to stdout. A new `PodLogWatcher` in the orchestrator streams pod logs via the k8s API, parses those lines, and persists them to Redis. The backend exposes a `GET /widgets/:id/progress` endpoint. The shell polls it and renders a step list with graceful degradation to status-derived labels if progress is unavailable.

**Tech Stack:** NestJS (orchestrator + backend), `@kubernetes/client-node` (pod informer + log streaming), ioredis (Valkey), React + Vite (shell), vitest (testing)

---

## File Structure

**Orchestrator** (`packages/orchestrator/`):
- Create: `src/store/progress-writer.ts` — Redis write-side: RPUSH progress events + raw logs, PUBLISH for future SSE, LTRIM log cap
- Create: `test/progress-writer.spec.ts` — unit tests for ProgressWriter
- Create: `src/jobs/pod-log-watcher.ts` — pod informer + log streaming + line parsing + reconnection
- Create: `src/jobs/parse-log-line.ts` — pure function: parse a raw log line into progress/log/malformed
- Create: `test/parse-log-line.spec.ts` — unit tests for the parser
- Create: `test/pod-log-watcher.spec.ts` — unit tests for PodLogWatcher (mocked k8s API)
- Modify: `src/store/store.module.ts` — register ProgressWriter
- Modify: `src/jobs/jobs.module.ts` — register PodLogWatcher

**Backend** (`packages/backend/`):
- Create: `src/widgets/progress-store.ts` — ProgressStore interface + RedisProgressStore (read + clear)
- Create: `test/progress-store.spec.ts` — unit tests for RedisProgressStore
- Modify: `src/widgets/widgets.controller.ts` — add `GET /:id/progress`, extend `DELETE /:id` to clear progress+log
- Modify: `src/widgets/widgets.module.ts` — wire ProgressStore provider
- Modify: `test/widgets.controller.spec.ts` — add progress endpoint + delete-cleanup tests

**Shell** (`packages/shell/`):
- Modify: `src/api.ts` — add ProgressStep, ProgressEvent types + getWidgetProgress fetcher
- Create: `src/derive-steps.ts` — pure function: derive step states from events + widget status
- Create: `src/derive-steps.spec.ts` — unit tests for deriveSteps (vitest, no DOM needed)
- Modify: `src/components/WidgetCard.tsx` — poll progress, render step list, graceful degradation
- Modify: `src/styles.css` — step list styles
- Modify: `package.json` — add vitest dev dependency + test script

**Agent** (`packages/agent/`):
- Modify: `entrypoint.sh` — emit PROGRESS lines at phase boundaries

---

## Task 1: Agent entrypoint — emit PROGRESS lines

**Files:**
- Modify: `packages/agent/entrypoint.sh`

The agent entrypoint already echoes phase markers ("==> Running pi agent", "==> Building artifact", etc.). We add structured `PROGRESS` lines at the same points so PodLogWatcher can parse them.

- [ ] **Step 1: Add PROGRESS lines to entrypoint.sh**

Replace the existing `entrypoint.sh` with this version. The changes are the four `PROGRESS` echo lines added before each phase:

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

Rules:
- Write ONLY src/Widget.tsx — do not create, edit, or delete any other file
- Widget.tsx must export a default React component:
    export default function Widget({ host }: { host: HostSDK }) { ... }
- Use ONLY the `host` SDK for data (e.g. host.weather.getCurrent(...)) — no raw fetch,
  localStorage, window, document, or any other browser globals
- Use shadcn/ui components from @/components/ui/* for UI elements
- Use Tailwind classes for styling — no inline styles, no CSS modules
- Never use createPortal or document.body — overlays work automatically via shadcn

The prompt below describes what the widget should display.
AGENTSEOF

echo 'PROGRESS {"step":"generating","message":"Writing Widget.tsx…"}'
echo "==> Running pi agent"
pi --mode json \
  --provider custom-anthropic \
  --model claude-sonnet-4-6 \
  --approve \
  "$PROMPT" 2>&1 | tee /tmp/pi-output.jsonl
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

echo 'PROGRESS {"step":"building","message":"Bundling widget…"}'
echo "==> Building artifact"
node_modules/.bin/vite build && node scripts/copy-manifest.mjs

echo "==> Verifying build output"
if [ ! -f dist/widget.js ] || [ ! -f dist/manifest.json ]; then
  echo "ERROR: build did not produce expected output files" >&2
  exit 1
fi

echo 'PROGRESS {"step":"verifying","message":"Verifying build output…"}'

echo 'PROGRESS {"step":"uploading","message":"Uploading to storage…"}'
echo "==> Uploading artifacts to Garage"
node /upload.mjs

echo "==> Done"
```

- [ ] **Step 2: Verify the script is valid bash**

Run: `bash -n packages/agent/entrypoint.sh`
Expected: no output (syntax OK)

- [ ] **Step 3: Commit**

```bash
git add packages/agent/entrypoint.sh
git commit -m "feat(agent): emit PROGRESS lines to stdout at phase boundaries"
```

---

## Task 2: Orchestrator — ProgressWriter (Redis write-side)

**Files:**
- Create: `packages/orchestrator/src/store/progress-writer.ts`
- Create: `packages/orchestrator/test/progress-writer.spec.ts`
- Modify: `packages/orchestrator/src/store/store.module.ts`

ProgressWriter encapsulates all Redis writes for progress events and raw logs. It's used by PodLogWatcher (Task 3). Writing to both a list (for polling) and a pub/sub channel (for future SSE) in one call.

- [ ] **Step 1: Write the failing test**

Create `packages/orchestrator/test/progress-writer.spec.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from "vitest";
import { ProgressWriter } from "../src/store/progress-writer";
import type { Redis } from "ioredis";

function makeMockRedis() {
  const store: Record<string, string[]> = {};
  const published: { channel: string; message: string }[] = [];
  return {
    rpush: vi.fn(async (key: string, ...values: string[]) => {
      store[key] = [...(store[key] ?? []), ...values];
      return store[key].length;
    }),
    ltrim: vi.fn(async (key: string, start: number, stop: number) => {
      if (store[key]) store[key] = store[key].slice(start, stop + 1);
      return "OK";
    }),
    publish: vi.fn(async (channel: string, message: string) => {
      published.push({ channel, message });
      return 1;
    }),
    _store: store,
    _published: published,
  } as unknown as Redis & { _store: Record<string, string[]>; _published: { channel: string; message: string }[] };
}

describe("ProgressWriter", () => {
  let redis: ReturnType<typeof makeMockRedis>;
  let writer: ProgressWriter;

  beforeEach(() => {
    redis = makeMockRedis();
    writer = new ProgressWriter(redis);
  });

  it("appendProgress writes JSON to widget:{id}:progress list", async () => {
    const event = { step: "generating" as const, message: "Writing Widget.tsx…", ts: "2026-07-03T10:00:00Z" };
    await writer.appendProgress("widget-123", event);

    expect(redis.rpush).toHaveBeenCalledWith("widget:widget-123:progress", JSON.stringify(event));
    expect(redis._store["widget:widget-123:progress"]).toEqual([JSON.stringify(event)]);
  });

  it("appendProgress publishes to widget:{id}:progress:events channel", async () => {
    const event = { step: "building" as const, message: "Bundling…", ts: "2026-07-03T10:00:01Z" };
    await writer.appendProgress("widget-123", event);

    expect(redis.publish).toHaveBeenCalledWith("widget:widget-123:progress:events", JSON.stringify(event));
  });

  it("appendLog writes raw line to widget:{id}:log list", async () => {
    await writer.appendLog("widget-123", "some raw log line");

    expect(redis.rpush).toHaveBeenCalledWith("widget:widget-123:log", "some raw log line");
  });

  it("appendLog trims log list to last 500 entries", async () => {
    await writer.appendLog("widget-123", "line 1");

    expect(redis.ltrim).toHaveBeenCalledWith("widget:widget-123:log", -500, -1);
  });

  it("appendLog does not publish to pub/sub", async () => {
    await writer.appendLog("widget-123", "raw line");

    expect(redis.publish).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: FAIL — `ProgressWriter` module not found

- [ ] **Step 3: Write minimal implementation**

Create `packages/orchestrator/src/store/progress-writer.ts`:

```ts
import type { Redis } from "ioredis";

export type ProgressStep = "generating" | "building" | "verifying" | "uploading";

export interface ProgressEvent {
  step: ProgressStep;
  message: string;
  ts: string;
}

const LOG_MAX_LINES = 500;

export class ProgressWriter {
  constructor(private readonly redis: Redis) {}

  async appendProgress(widgetId: string, event: ProgressEvent): Promise<void> {
    const json = JSON.stringify(event);
    await this.redis.rpush(`widget:${widgetId}:progress`, json);
    await this.redis.publish(`widget:${widgetId}:progress:events`, json);
  }

  async appendLog(widgetId: string, line: string): Promise<void> {
    await this.redis.rpush(`widget:${widgetId}:log`, line);
    await this.redis.ltrim(`widget:${widgetId}:log`, -LOG_MAX_LINES, -1);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS (all ProgressWriter tests)

- [ ] **Step 5: Register ProgressWriter in StoreModule**

Modify `packages/orchestrator/src/store/store.module.ts`. Add the import and provider:

```ts
import { Module, Global } from "@nestjs/common";
import Redis from "ioredis";
import { OrchestratorWidgetStore } from "./widget-store";
import { ProgressWriter } from "./progress-writer";

@Global()
@Module({
  providers: [
    {
      provide: "REDIS",
      useFactory: () => new Redis(process.env.VALKEY_URL ?? "redis://localhost:6379"),
    },
    {
      provide: OrchestratorWidgetStore,
      useFactory: (redis: Redis) => new OrchestratorWidgetStore(redis),
      inject: ["REDIS"],
    },
    {
      provide: ProgressWriter,
      useFactory: (redis: Redis) => new ProgressWriter(redis),
      inject: ["REDIS"],
    },
  ],
  exports: ["REDIS", OrchestratorWidgetStore, ProgressWriter],
})
export class StoreModule {}
```

- [ ] **Step 6: Verify orchestrator builds**

Run: `pnpm --filter @agent-dashboard/orchestrator build`
Expected: builds with no errors

- [ ] **Step 7: Commit**

```bash
git add packages/orchestrator/src/store/progress-writer.ts packages/orchestrator/test/progress-writer.spec.ts packages/orchestrator/src/store/store.module.ts
git commit -m "feat(orchestrator): ProgressWriter — Redis write-side for progress events + raw logs"
```

---

## Task 3: Orchestrator — parse-log-line pure function

**Files:**
- Create: `packages/orchestrator/src/jobs/parse-log-line.ts`
- Create: `packages/orchestrator/test/parse-log-line.spec.ts`

Pure function that parses a raw log line. Extracted from PodLogWatcher so it's unit-testable without mocking k8s streams.

- [ ] **Step 1: Write the failing test**

Create `packages/orchestrator/test/parse-log-line.spec.ts`:

```ts
import { describe, it, expect } from "vitest";
import { parseLogLine } from "../src/jobs/parse-log-line";

describe("parseLogLine", () => {
  it("parses a valid PROGRESS line with all fields", () => {
    const line = 'PROGRESS {"step":"generating","message":"Writing Widget.tsx…","ts":"2026-07-03T10:00:00Z"}';
    const result = parseLogLine(line);
    expect(result).toEqual({
      type: "progress",
      event: { step: "generating", message: "Writing Widget.tsx…", ts: "2026-07-03T10:00:00Z" },
    });
  });

  it("parses a PROGRESS line without ts (ts omitted by agent)", () => {
    const line = 'PROGRESS {"step":"building","message":"Bundling…"}';
    const result = parseLogLine(line);
    expect(result).toEqual({
      type: "progress",
      event: { step: "building", message: "Bundling…", ts: undefined },
    });
  });

  it("returns log type for non-PROGRESS lines", () => {
    const line = "==> Running pi agent";
    const result = parseLogLine(line);
    expect(result).toEqual({ type: "log", line: "==> Running pi agent" });
  });

  it("returns log type for lines that start with PROGRESS but aren't valid JSON", () => {
    const line = 'PROGRESS {"step":"generating", broken json}';
    const result = parseLogLine(line);
    expect(result).toEqual({ type: "log", line });
  });

  it("returns log type for lines starting with 'PROGRESSX' (prefix must be 'PROGRESS ')", () => {
    const line = "PROGRESSX something";
    const result = parseLogLine(line);
    expect(result).toEqual({ type: "log", line });
  });

  it("returns malformed type for PROGRESS line with invalid step value", () => {
    const line = 'PROGRESS {"step":"unknown_step","message":"test"}';
    const result = parseLogLine(line);
    expect(result.type).toBe("malformed");
  });

  it("returns malformed type for PROGRESS line missing step field", () => {
    const line = 'PROGRESS {"message":"test"}';
    const result = parseLogLine(line);
    expect(result.type).toBe("malformed");
  });

  it("returns malformed type for PROGRESS line missing message field", () => {
    const line = 'PROGRESS {"step":"generating"}';
    const result = parseLogLine(line);
    expect(result.type).toBe("malformed");
  });

  it("handles empty line", () => {
    const result = parseLogLine("");
    expect(result).toEqual({ type: "log", line: "" });
  });

  it("handles pi JSON output (starts with {)", () => {
    const line = '{"type":"assistant","content":"hello"}';
    const result = parseLogLine(line);
    expect(result).toEqual({ type: "log", line });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: FAIL — `parseLogLine` module not found

- [ ] **Step 3: Write minimal implementation**

Create `packages/orchestrator/src/jobs/parse-log-line.ts`:

```ts
import type { ProgressStep } from "../store/progress-writer";

const PROGRESS_PREFIX = "PROGRESS ";
const VALID_STEPS: ReadonlySet<string> = new Set(["generating", "building", "verifying", "uploading"]);

export interface ParsedProgressEvent {
  step: ProgressStep;
  message: string;
  ts?: string;
}

export type ParsedLine =
  | { type: "progress"; event: ParsedProgressEvent }
  | { type: "log"; line: string }
  | { type: "malformed"; line: string };

export function parseLogLine(line: string): ParsedLine {
  if (!line.startsWith(PROGRESS_PREFIX)) {
    return { type: "log", line };
  }

  const jsonPart = line.slice(PROGRESS_PREFIX.length);

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonPart);
  } catch {
    return { type: "log", line };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return { type: "malformed", line };
  }

  const obj = parsed as Record<string, unknown>;
  const step = obj.step;
  const message = obj.message;
  const ts = obj.ts;

  if (typeof step !== "string" || !VALID_STEPS.has(step)) {
    return { type: "malformed", line };
  }
  if (typeof message !== "string") {
    return { type: "malformed", line };
  }

  const event: ParsedProgressEvent = {
    step: step as ProgressStep,
    message,
    ...(typeof ts === "string" ? { ts } : {}),
  };

  return { type: "progress", event };
}
```

Note: the parser is pure — it does NOT stamp `ts`. The orchestrator stamps `ts` on receipt in `PodLogWatcher.processLine` (Task 4). This keeps the parser testable without time dependencies.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS (all parseLogLine tests)

- [ ] **Step 5: Commit**

```bash
git add packages/orchestrator/src/jobs/parse-log-line.ts packages/orchestrator/test/parse-log-line.spec.ts
git commit -m "feat(orchestrator): parseLogLine — pure function to parse pod log lines"
```

---

## Task 4: Orchestrator — PodLogWatcher service

**Files:**
- Create: `packages/orchestrator/src/jobs/pod-log-watcher.ts`
- Create: `packages/orchestrator/test/pod-log-watcher.spec.ts`
- Modify: `packages/orchestrator/src/jobs/jobs.module.ts`

PodLogWatcher uses a pod informer to discover agent pods, opens a streaming log connection per pod, parses lines with `parseLogLine`, and persists them via `ProgressWriter`. Reconnects with `sinceTime` on stream errors.

- [ ] **Step 1: Write the failing test**

Create `packages/orchestrator/test/pod-log-watcher.spec.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Readable } from "node:stream";
import { PodLogWatcher } from "../src/jobs/pod-log-watcher";
import { ProgressWriter } from "../src/store/progress-writer";
import type { Redis } from "ioredis";

function makeMockRedis() {
  return {} as unknown as Redis;
}

function makeLogStream(lines: string[]): Readable {
  // Join with newlines and add a trailing newline so the split logic in
  // streamPodLogs processes all lines
  return Readable.from([lines.join("\n") + "\n"]);
}

describe("PodLogWatcher", () => {
  let redis: Redis;
  let progressWriter: ProgressWriter;
  let watcher: PodLogWatcher;
  let mockCoreApi: { readNamespacedPodLog: ReturnType<typeof vi.fn> };
  let mockKubeConfig: any;

  beforeEach(() => {
    redis = makeMockRedis();
    progressWriter = new ProgressWriter(redis);
    vi.spyOn(progressWriter, "appendProgress").mockResolvedValue(undefined);
    vi.spyOn(progressWriter, "appendLog").mockResolvedValue(undefined);

    mockCoreApi = {
      readNamespacedPodLog: vi.fn(),
    };

    mockKubeConfig = {
      makeApiClient: vi.fn().mockReturnValue(mockCoreApi),
    };

    watcher = new PodLogWatcher(progressWriter, mockKubeConfig, 0);
  });

  it("streamPodLogs parses PROGRESS lines and calls appendProgress", async () => {
    const lines = [
      'PROGRESS {"step":"generating","message":"Writing Widget.tsx…"}',
      "==> Running pi agent",
      'PROGRESS {"step":"building","message":"Bundling…"}',
    ];
    mockCoreApi.readNamespacedPodLog.mockResolvedValue(makeLogStream(lines));

    await watcher.streamPodLogs("widget-1", "pod-1");

    expect(progressWriter.appendProgress).toHaveBeenCalledTimes(2);
    const firstCall = (progressWriter.appendProgress as any).mock.calls[0];
    expect(firstCall[0]).toBe("widget-1");
    expect(firstCall[1].step).toBe("generating");
  });

  it("streamPodLogs calls appendLog for non-PROGRESS lines", async () => {
    const lines = ["==> Running pi agent", 'PROGRESS {"step":"generating","message":"…"}'];
    mockCoreApi.readNamespacedPodLog.mockResolvedValue(makeLogStream(lines));

    await watcher.streamPodLogs("widget-1", "pod-1");

    expect(progressWriter.appendLog).toHaveBeenCalledTimes(1);
    expect((progressWriter.appendLog as any).mock.calls[0][1]).toBe("==> Running pi agent");
  });

  it("streamPodLogs stamps ts when agent omits it", async () => {
    const lines = ['PROGRESS {"step":"generating","message":"test"}'];
    mockCoreApi.readNamespacedPodLog.mockResolvedValue(makeLogStream(lines));

    await watcher.streamPodLogs("widget-1", "pod-1");

    const event = (progressWriter.appendProgress as any).mock.calls[0][1];
    expect(event.ts).toBeDefined();
    expect(() => new Date(event.ts).toISOString()).not.toThrow();
  });

  it("streamPodLogs skips malformed PROGRESS lines (does not appendProgress)", async () => {
    const lines = [
      'PROGRESS {"step":"bad_step","message":"test"}',
      'PROGRESS {"step":"generating","message":"good"}',
    ];
    mockCoreApi.readNamespacedPodLog.mockResolvedValue(makeLogStream(lines));

    await watcher.streamPodLogs("widget-1", "pod-1");

    expect(progressWriter.appendProgress).toHaveBeenCalledTimes(1);
    // Malformed line should still go to appendLog
    expect(progressWriter.appendLog).toHaveBeenCalledTimes(1);
  });

  it("streamPodLogs calls readNamespacedPodLog with follow=true", async () => {
    mockCoreApi.readNamespacedPodLog.mockResolvedValue(makeLogStream([]));

    await watcher.streamPodLogs("widget-1", "pod-1");

    expect(mockCoreApi.readNamespacedPodLog).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "pod-1",
        namespace: "agent-jobs",
        follow: true,
      }),
    );
  });

  it("streamPodLogs reconnects with sinceTime on stream error", async () => {
    // First call: stream that errors after one line
    const errorStream = new Readable({
      read() {
        this.push('PROGRESS {"step":"generating","message":"first"}\n');
        this.destroy(new Error("connection reset"));
      },
    });
    // Second call: stream that completes normally
    const successStream = makeLogStream(['PROGRESS {"step":"building","message":"second"}']);

    mockCoreApi.readNamespacedPodLog
      .mockResolvedValueOnce(errorStream)
      .mockResolvedValueOnce(successStream);

    await watcher.streamPodLogs("widget-1", "pod-1");

    // Wait a tick for the reconnect (0ms delay) to kick in and process
    await new Promise((r) => setTimeout(r, 50));

    // Both lines should have been processed across the reconnect
    expect(progressWriter.appendProgress).toHaveBeenCalledTimes(2);

    // Second call should include sinceTime
    const secondCallArgs = mockCoreApi.readNamespacedPodLog.mock.calls[1][0];
    expect(secondCallArgs.sinceTime).toBeDefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: FAIL — `PodLogWatcher` module not found

- [ ] **Step 3: Write minimal implementation**

Create `packages/orchestrator/src/jobs/pod-log-watcher.ts`:

```ts
import {
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Logger,
} from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";
import { makeInformer, CHANGE, ERROR } from "@kubernetes/client-node";
import { ProgressWriter } from "../store/progress-writer";
import { parseLogLine } from "./parse-log-line";

const NAMESPACE = "agent-jobs";
const LABEL_SELECTOR = "widget-id";
const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_DELAY_MS = 2000;

interface ActiveStream {
  abort: AbortController;
  podName: string;
  lastLineTs: string | undefined;
  reconnectAttempts: number;
}

@Injectable()
export class PodLogWatcher
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(PodLogWatcher.name);
  private informer: k8s.Informer<k8s.V1Pod> | undefined;
  private readonly activeStreams = new Map<string, ActiveStream>();
  private readonly kc: k8s.KubeConfig;
  private shuttingDown = false;
  private readonly reconnectDelayMs: number;

  constructor(
    private readonly progressWriter: ProgressWriter,
    kc?: k8s.KubeConfig,
    reconnectDelayMs?: number,
  ) {
    this.kc = kc ?? new k8s.KubeConfig();
    if (!kc) {
      try {
        this.kc.loadFromCluster();
      } catch {
        // Tests / local dev — kc is injected or informer won't start
      }
    }
    this.reconnectDelayMs = reconnectDelayMs ?? RECONNECT_DELAY_MS;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.kc.currentContext) {
      this.logger.warn("No k8s context — PodLogWatcher disabled (local dev mode)");
      return;
    }

    const coreApi = this.kc.makeApiClient(k8s.CoreV1Api);

    this.informer = makeInformer<k8s.V1Pod>(
      this.kc,
      `/api/v1/namespaces/${NAMESPACE}/pods?labelSelector=${LABEL_SELECTOR}`,
      () => coreApi.listNamespacedPod({ namespace: NAMESPACE, labelSelector: LABEL_SELECTOR }) as any,
    );

    this.informer.on(CHANGE, (pod) => this.handlePodEvent(pod));
    this.informer.on(ERROR, (err) => {
      this.logger.error(`Pod informer error (will reconnect): ${err}`);
    });

    await this.informer.start();
    this.logger.log(`Pod informer started, watching ${NAMESPACE} for widget-id pods`);
  }

  async onApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    await this.informer?.stop();
    for (const [widgetId, stream] of this.activeStreams) {
      stream.abort.abort();
      this.activeStreams.delete(widgetId);
    }
  }

  private handlePodEvent(pod: k8s.V1Pod): void {
    const widgetId = pod.metadata?.labels?.["widget-id"];
    if (!widgetId) return;

    const podName = pod.metadata?.name;
    if (!podName) return;

    const phase = pod.status?.phase;

    // Pod is running — start streaming if not already
    if (phase === "Running" && !this.activeStreams.has(widgetId)) {
      this.activeStreams.set(widgetId, {
        abort: new AbortController(),
        podName,
        lastLineTs: undefined,
        reconnectAttempts: 0,
      });
      this.streamPodLogs(widgetId, podName).catch((err) => {
        this.logger.error(`Failed to stream logs for ${widgetId}: ${err}`);
      });
    }

    // Pod terminated — stop streaming
    if (phase === "Succeeded" || phase === "Failed") {
      const stream = this.activeStreams.get(widgetId);
      if (stream) {
        stream.abort.abort();
        this.activeStreams.delete(widgetId);
      }
    }
  }

  async streamPodLogs(widgetId: string, podName: string): Promise<void> {
    const coreApi = this.kc.makeApiClient(k8s.CoreV1Api);

    // Auto-create the active stream entry if not present (allows direct invocation in tests)
    if (!this.activeStreams.has(widgetId)) {
      this.activeStreams.set(widgetId, {
        abort: new AbortController(),
        podName,
        lastLineTs: undefined,
        reconnectAttempts: 0,
      });
    }
    const stream = this.activeStreams.get(widgetId)!;

    const logStream = await coreApi.readNamespacedPodLog({
      name: podName,
      namespace: NAMESPACE,
      follow: true,
      sinceTime: stream.lastLineTs,
    }) as unknown as NodeJS.ReadableStream;

    if (!logStream) {
      this.logger.warn(`No log stream returned for pod ${podName}`);
      return;
    }

    // Return a promise that resolves when the stream ends or errors.
    // This allows tests to await streamPodLogs; in production, handlePodEvent
    // fires it without awaiting (the informer doesn't need to wait).
    return new Promise<void>((resolve) => {
      let buffer = "";

      logStream.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf-8");
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        // Process lines sequentially — await each to preserve ordering
        (async () => {
          for (const line of lines) {
            if (line.trim()) {
              await this.processLine(widgetId, line);
            }
          }
        })().catch((err) => {
          this.logger.error(`Error processing lines for ${widgetId}: ${err}`);
        });
      });

      logStream.on("end", () => {
        if (buffer.trim()) {
          this.processLine(widgetId, buffer).catch((err) => {
            this.logger.error(`Error processing final line for ${widgetId}: ${err}`);
          });
        }
        this.logger.log(`Log stream ended for pod ${podName} (widget ${widgetId})`);
        resolve();
      });

      logStream.on("error", (err: Error) => {
        this.logger.warn(`Log stream error for pod ${podName}: ${err.message}`);
        this.attemptReconnect(widgetId, podName).catch((reconnectErr) => {
          this.logger.error(`Reconnect failed for ${widgetId}: ${reconnectErr}`);
        });
        resolve();
      });

      stream.abort.signal.addEventListener("abort", () => {
        logStream.destroy();
      });
    });
  }

  private async attemptReconnect(widgetId: string, podName: string): Promise<void> {
    if (this.shuttingDown) return;

    const stream = this.activeStreams.get(widgetId);
    if (!stream) return;

    stream.reconnectAttempts++;
    if (stream.reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
      this.logger.error(`Max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) reached for ${widgetId}`);
      this.activeStreams.delete(widgetId);
      return;
    }

    await new Promise((r) => setTimeout(r, this.reconnectDelayMs));

    // Check if pod is still active (might have terminated while we waited)
    if (!this.activeStreams.has(widgetId)) return;

    this.logger.log(`Reconnecting log stream for ${widgetId} (attempt ${stream.reconnectAttempts})`);
    await this.streamPodLogs(widgetId, podName);
  }

  private async processLine(widgetId: string, line: string): Promise<void> {
    const stream = this.activeStreams.get(widgetId);
    if (stream) {
      stream.lastLineTs = new Date().toISOString();
    }

    const parsed = parseLogLine(line);

    if (parsed.type === "progress") {
      await this.progressWriter.appendProgress(widgetId, {
        ...parsed.event,
        ts: parsed.event.ts ?? new Date().toISOString(),
      });
    } else {
      await this.progressWriter.appendLog(widgetId, line);
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS (all PodLogWatcher tests)

- [ ] **Step 5: Register PodLogWatcher in JobsModule**

Modify `packages/orchestrator/src/jobs/jobs.module.ts`:

```ts
import { Module } from "@nestjs/common";
import { JobDispatcher } from "./job-dispatcher";
import { JobWatcher } from "./job-watcher";
import { PodLogWatcher } from "./pod-log-watcher";

@Module({
  providers: [JobDispatcher, JobWatcher, PodLogWatcher],
  exports: [JobDispatcher, JobWatcher, PodLogWatcher],
})
export class JobsModule {}
```

- [ ] **Step 6: Verify orchestrator builds**

Run: `pnpm --filter @agent-dashboard/orchestrator build`
Expected: builds with no errors

- [ ] **Step 7: Commit**

```bash
git add packages/orchestrator/src/jobs/pod-log-watcher.ts packages/orchestrator/test/pod-log-watcher.spec.ts packages/orchestrator/src/jobs/jobs.module.ts
git commit -m "feat(orchestrator): PodLogWatcher — stream pod logs, parse PROGRESS, persist to Redis"
```

---

## Task 5: Backend — ProgressStore (read + clear)

**Files:**
- Create: `packages/backend/src/widgets/progress-store.ts`
- Create: `packages/backend/test/progress-store.spec.ts`

ProgressStore is the read-side interface for the backend. It reads progress events from Redis and clears progress + log keys on widget deletion.

- [ ] **Step 1: Write the failing test**

Create `packages/backend/test/progress-store.spec.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from "vitest";
import { RedisProgressStore } from "../src/widgets/progress-store";
import type { Redis } from "ioredis";

function makeMockRedis() {
  const store: Record<string, string[]> = {};
  return {
    lrange: vi.fn(async (key: string, start: number, stop: number) => {
      const arr = store[key] ?? [];
      return arr.slice(start, stop === -1 ? undefined : stop + 1);
    }),
    del: vi.fn(async (...keys: string[]) => {
      let count = 0;
      for (const key of keys) {
        if (store[key]) {
          delete store[key];
          count++;
        }
      }
      return count;
    }),
    _store: store,
  } as unknown as Redis & { _store: Record<string, string[]> };
}

describe("RedisProgressStore", () => {
  let redis: ReturnType<typeof makeMockRedis>;
  let store: RedisProgressStore;

  beforeEach(() => {
    redis = makeMockRedis();
    store = new RedisProgressStore(redis);
  });

  it("getProgress returns empty list when no events exist", async () => {
    const result = await store.getProgress("widget-1");
    expect(result).toEqual([]);
  });

  it("getProgress returns parsed events from Redis", async () => {
    redis._store["widget:widget-1:progress"] = [
      JSON.stringify({ step: "generating", message: "Writing…", ts: "2026-07-03T10:00:00Z" }),
      JSON.stringify({ step: "building", message: "Bundling…", ts: "2026-07-03T10:00:01Z" }),
    ];

    const result = await store.getProgress("widget-1");

    expect(result).toHaveLength(2);
    expect(result[0].step).toBe("generating");
    expect(result[1].step).toBe("building");
  });

  it("getProgress calls LRANGE 0 -1", async () => {
    await store.getProgress("widget-1");
    expect(redis.lrange).toHaveBeenCalledWith("widget:widget-1:progress", 0, -1);
  });

  it("clear deletes both progress and log keys", async () => {
    redis._store["widget:widget-1:progress"] = ['{"step":"generating","message":"x","ts":"t"}'];
    redis._store["widget:widget-1:log"] = ["line1", "line2"];

    await store.clear("widget-1");

    expect(redis._store["widget:widget-1:progress"]).toBeUndefined();
    expect(redis._store["widget:widget-1:log"]).toBeUndefined();
  });

  it("clear calls DEL with both keys", async () => {
    await store.clear("widget-1");
    expect(redis.del).toHaveBeenCalledWith("widget:widget-1:progress", "widget:widget-1:log");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: FAIL — `RedisProgressStore` module not found

- [ ] **Step 3: Write minimal implementation**

Create `packages/backend/src/widgets/progress-store.ts`:

```ts
import type { Redis } from "ioredis";

export type ProgressStep = "generating" | "building" | "verifying" | "uploading";

export interface ProgressEvent {
  step: ProgressStep;
  message: string;
  ts: string;
}

export interface ProgressStore {
  getProgress(id: string): Promise<ProgressEvent[]>;
  clear(id: string): Promise<void>;
}

export class RedisProgressStore implements ProgressStore {
  constructor(private readonly redis: Redis) {}

  async getProgress(id: string): Promise<ProgressEvent[]> {
    const lines = await this.redis.lrange(`widget:${id}:progress`, 0, -1);
    return lines.map((line) => JSON.parse(line) as ProgressEvent);
  }

  async clear(id: string): Promise<void> {
    await this.redis.del(`widget:${id}:progress`, `widget:${id}:log`);
  }
}

export class InMemoryProgressStore implements ProgressStore {
  private readonly progress = new Map<string, ProgressEvent[]>();

  async getProgress(id: string): Promise<ProgressEvent[]> {
    return this.progress.get(id) ?? [];
  }

  async clear(id: string): Promise<void> {
    this.progress.delete(id);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS (all RedisProgressStore tests)

- [ ] **Step 5: Commit**

```bash
git add packages/backend/src/widgets/progress-store.ts packages/backend/test/progress-store.spec.ts
git commit -m "feat(backend): ProgressStore — read-side + clear for progress events"
```

---

## Task 6: Backend — progress endpoint + delete cleanup

**Files:**
- Modify: `packages/backend/src/widgets/widgets.controller.ts`
- Modify: `packages/backend/src/widgets/widgets.module.ts`
- Modify: `packages/backend/test/widgets.controller.spec.ts`

Add `GET /widgets/:id/progress` endpoint. Extend `DELETE /widgets/:id` to also clear progress + log keys. Wire `ProgressStore` into the module.

- [ ] **Step 1: Write the failing tests**

Add these tests to the end of `packages/backend/test/widgets.controller.spec.ts`, before the closing `});` of the describe block. The test file uses `InMemoryWidgetStore` (which returns `status: "ready"` immediately), so we'll use `InMemoryProgressStore` for tests too.

First, update the imports at the top of the test file:

```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { WidgetsModule } from "../src/widgets/widgets.module";
import { InMemoryWidgetStore } from "../src/widgets/widget-store";
import { InMemoryProgressStore } from "../src/widgets/progress-store";
```

Then update the `beforeAll` to inject the `InMemoryProgressStore`:

```ts
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WidgetsModule],
    })
      .overrideProvider("ARTIFACT_LOADER")
      .useValue(null)
      .overrideProvider("WIDGET_STORE")
      .useValue(new InMemoryWidgetStore(testArtifact))
      .overrideProvider("PROGRESS_STORE")
      .useValue(new InMemoryProgressStore())
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
  });
```

Then add these new test cases before the final closing `});`:

```ts
  it("GET /api/widgets/:id/progress returns empty list when no progress exists", async () => {
    const createRes = await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "progress test" });
    const id = createRes.body.id;

    const res = await request(app.getHttpServer())
      .get(`/api/widgets/${id}/progress`)
      .expect(200);

    expect(res.body).toEqual([]);
  });

  it("GET /api/widgets/:id/progress returns 404 for unknown widget", async () => {
    await request(app.getHttpServer())
      .get("/api/widgets/nonexistent-id/progress")
      .expect(404);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: FAIL — `PROGRESS_STORE` provider not found, or progress endpoint 404s

- [ ] **Step 3: Add ProgressStore to the controller**

Modify `packages/backend/src/widgets/widgets.controller.ts`. Add the `ProgressStore` import and inject it:

```ts
import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  NotFoundException,
  BadRequestException,
  HttpCode,
  Res,
  Inject,
} from "@nestjs/common";
import type { Response } from "express";
import { WidgetStore, WidgetRecord } from "./widget-store";
import { ProgressStore, ProgressEvent } from "./progress-store";
import { ArtifactLoader } from "./artifact-loader";
import { CreateWidgetDto } from "./dto/create-widget.dto";

@Controller("widgets")
export class WidgetsController {
  constructor(
    @Inject("WIDGET_STORE") private readonly store: WidgetStore,
    @Inject("PROGRESS_STORE") private readonly progressStore: ProgressStore,
    @Inject("ARTIFACT_LOADER") private readonly artifactLoader: ArtifactLoader | null,
  ) {}

  @Get()
  async list(): Promise<WidgetRecord[]> {
    return this.store.list();
  }

  @Post()
  async create(@Body() dto: CreateWidgetDto): Promise<WidgetRecord> {
    if (!dto.prompt || dto.prompt.trim().length === 0) {
      throw new BadRequestException("prompt is required");
    }
    return this.store.create(dto.prompt);
  }

  @Get(":id/progress")
  async getProgress(@Param("id") id: string): Promise<ProgressEvent[]> {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException();
    return this.progressStore.getProgress(id);
  }

  @Get(":id.js")
  async getJs(@Param("id") id: string, @Res() res: Response): Promise<void> {
    const artifact = await this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    res.setHeader("Content-Type", "application/javascript");
    res.send(artifact.js);
  }

  @Get(":id.manifest")
  async getManifest(@Param("id") id: string): Promise<object> {
    const artifact = await this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    return artifact.manifest;
  }

  @Get(":id")
  async getOne(@Param("id") id: string): Promise<WidgetRecord> {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException();
    return record;
  }

  @Delete(":id")
  @HttpCode(204)
  async deleteOne(@Param("id") id: string): Promise<void> {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException();

    // Best-effort delete Garage artifacts
    if (this.artifactLoader && record.artifactKey) {
      await this.artifactLoader.deleteArtifact(record.artifactKey).catch((err) => {
        console.warn(`Failed to delete artifacts for ${id}:`, err);
      });
    }

    // Clear progress + log keys
    await this.progressStore.clear(id).catch((err) => {
      console.warn(`Failed to clear progress for ${id}:`, err);
    });

    await this.store.delete(id);
  }
}
```

- [ ] **Step 4: Wire ProgressStore into WidgetsModule**

Modify `packages/backend/src/widgets/widgets.module.ts`:

```ts
import { Module } from "@nestjs/common";
import { WidgetsController } from "./widgets.controller";
import { ValkeyWidgetStore, InMemoryWidgetStore } from "./widget-store";
import { RedisProgressStore, InMemoryProgressStore } from "./progress-store";
import { GarageArtifactLoader, loadPrebakedArtifact, type ArtifactLoader } from "./artifact-loader";
import Redis from "ioredis";

@Module({
  controllers: [WidgetsController],
  providers: [
    {
      provide: "ARTIFACT_LOADER",
      useFactory: async (): Promise<ArtifactLoader | null> => {
        if (process.env.VALKEY_URL) {
          return new GarageArtifactLoader();
        }
        return null;
      },
    },
    {
      provide: "WIDGET_STORE",
      useFactory: async (loader: ArtifactLoader | null) => {
        if (process.env.VALKEY_URL && loader) {
          const redis = new Redis(process.env.VALKEY_URL);
          return new ValkeyWidgetStore(redis, (key) => loader.load(key));
        }
        const artifact = await loadPrebakedArtifact();
        return new InMemoryWidgetStore(artifact);
      },
      inject: ["ARTIFACT_LOADER"],
    },
    {
      provide: "PROGRESS_STORE",
      useFactory: async () => {
        if (process.env.VALKEY_URL) {
          const redis = new Redis(process.env.VALKEY_URL);
          return new RedisProgressStore(redis);
        }
        return new InMemoryProgressStore();
      },
    },
  ],
})
export class WidgetsModule {}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS (all tests including new progress tests)

- [ ] **Step 6: Verify backend builds**

Run: `pnpm --filter @agent-dashboard/backend build`
Expected: builds with no errors

- [ ] **Step 7: Commit**

```bash
git add packages/backend/src/widgets/widgets.controller.ts packages/backend/src/widgets/widgets.module.ts packages/backend/test/widgets.controller.spec.ts
git commit -m "feat(backend): GET /widgets/:id/progress endpoint + delete cleanup"
```

---

## Task 7: Shell — api.ts types + fetcher

**Files:**
- Modify: `packages/shell/src/api.ts`

Add `ProgressStep`, `ProgressEvent` types and `getWidgetProgress` fetcher to the existing api.ts.

- [ ] **Step 1: Add types and fetcher to api.ts**

Modify `packages/shell/src/api.ts`. Add these after the existing `WidgetRecord` interface and `widgetJsUrl` function:

```ts
export type WidgetStatus = "pending" | "running" | "ready" | "failed";

export interface WidgetRecord {
  id: string;
  prompt: string;
  status: WidgetStatus;
  artifactKey?: string;
  createdAt: string;
  error?: string;
}

export type ProgressStep = "generating" | "building" | "verifying" | "uploading";

export interface ProgressEvent {
  step: ProgressStep;
  message: string;
  ts: string;
}

const API_BASE = "/api";

export async function listWidgets(): Promise<WidgetRecord[]> {
  const res = await fetch(`${API_BASE}/widgets`);
  if (!res.ok) throw new Error(`listWidgets: ${res.status}`);
  return res.json();
}

export async function createWidget(prompt: string): Promise<WidgetRecord> {
  const res = await fetch(`${API_BASE}/widgets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  if (!res.ok) throw new Error(`createWidget: ${res.status}`);
  return res.json();
}

export async function getWidget(id: string): Promise<WidgetRecord> {
  const res = await fetch(`${API_BASE}/widgets/${id}`);
  if (!res.ok) throw new Error(`getWidget: ${res.status}`);
  return res.json();
}

export async function getWidgetProgress(id: string): Promise<ProgressEvent[]> {
  const res = await fetch(`${API_BASE}/widgets/${id}/progress`);
  if (!res.ok) throw new Error(`getWidgetProgress: ${res.status}`);
  return res.json();
}

export async function deleteWidget(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/widgets/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`deleteWidget: ${res.status}`);
}

export function widgetJsUrl(id: string): string {
  return `${API_BASE}/widgets/${id}.js`;
}
```

This is a full replacement of api.ts. The only additions are `ProgressStep`, `ProgressEvent`, and `getWidgetProgress`.

- [ ] **Step 2: Verify shell builds**

Run: `pnpm --filter @agent-dashboard/shell build`
Expected: builds with no errors

- [ ] **Step 3: Commit**

```bash
git add packages/shell/src/api.ts
git commit -m "feat(shell): add ProgressEvent types + getWidgetProgress fetcher"
```

---

## Task 8: Shell — deriveSteps pure function (TDD)

**Files:**
- Create: `packages/shell/src/derive-steps.ts`
- Create: `packages/shell/src/derive-steps.spec.ts`
- Modify: `packages/shell/package.json` (add vitest)

Pure function that derives the step list from progress events + widget status. This is the testable core of the UI logic — extracted so it can be unit-tested without DOM setup.

- [ ] **Step 1: Add vitest to shell package**

Modify `packages/shell/package.json` to add vitest as a dev dependency and a test script:

```json
{
  "name": "@agent-dashboard/shell",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "test": "vitest run"
  },
  "dependencies": {
    "@agent-dashboard/runtime": "workspace:*",
    "react": "19.2.7",
    "react-dom": "19.2.7"
  },
  "devDependencies": {
    "@types/react": "19.2.7",
    "@types/react-dom": "19.2.3",
    "@vitejs/plugin-react": "6.0.2",
    "vite": "8.0.16",
    "vitest": "3.2.4"
  }
}
```

- [ ] **Step 2: Install dependencies**

Run: `pnpm install`
Expected: installs vitest in the shell package

- [ ] **Step 3: Write the failing test**

Create `packages/shell/src/derive-steps.spec.ts`:

```ts
import { describe, it, expect } from "vitest";
import { deriveSteps } from "./derive-steps";
import type { ProgressEvent, WidgetStatus } from "./api";

const STEP_NAMES = ["Queued", "Generating widget…", "Building widget…", "Verifying…", "Uploading…"];

function event(step: ProgressEvent["step"], message: string, ts: string): ProgressEvent {
  return { step, message, ts };
}

describe("deriveSteps", () => {
  it("shows Queued as active when pending with no events", () => {
    const steps = deriveSteps([], "pending");
    expect(steps[0]).toEqual({ name: "Queued", status: "active" });
    expect(steps.slice(1).every((s) => s.status === "pending")).toBe(true);
  });

  it("shows Queued as done, Generating as active when running with no events", () => {
    const steps = deriveSteps([], "running");
    expect(steps[0]).toEqual({ name: "Queued", status: "done" });
    expect(steps[1]).toEqual({ name: "Generating widget…", status: "active" });
  });

  it("shows Queued done, Generating active when first generating event arrives", () => {
    const events = [event("generating", "Writing Widget.tsx…", "2026-07-03T10:00:00Z")];
    const steps = deriveSteps(events, "running");
    expect(steps[0].status).toBe("done");
    expect(steps[1]).toEqual({
      name: "Generating widget…",
      status: "active",
      message: "Writing Widget.tsx…",
    });
  });

  it("shows generating done when building event arrives", () => {
    const events = [
      event("generating", "Writing…", "2026-07-03T10:00:00Z"),
      event("building", "Bundling…", "2026-07-03T10:00:01Z"),
    ];
    const steps = deriveSteps(events, "running");
    expect(steps[1].status).toBe("done");
    expect(steps[2]).toEqual({
      name: "Building widget…",
      status: "active",
      message: "Bundling…",
    });
  });

  it("shows all done when status is ready", () => {
    const events = [
      event("generating", "Writing…", "t1"),
      event("building", "Bundling…", "t2"),
      event("verifying", "Checking…", "t3"),
      event("uploading", "Uploading…", "t4"),
    ];
    const steps = deriveSteps(events, "ready");
    expect(steps.every((s) => s.status === "done")).toBe(true);
  });

  it("marks last step as failed when status is failed", () => {
    const events = [
      event("generating", "Writing…", "t1"),
      event("building", "Bundling…", "t2"),
    ];
    const steps = deriveSteps(events, "failed", "Build error: vite failed");
    expect(steps[0].status).toBe("done");
    expect(steps[1].status).toBe("done");
    expect(steps[2].status).toBe("failed");
    expect(steps[2].message).toBe("Build error: vite failed");
  });

  it("marks Queued as failed when status is failed with no events", () => {
    const steps = deriveSteps([], "failed", "Dispatch failed");
    expect(steps[0].status).toBe("failed");
    expect(steps[0].message).toBe("Dispatch failed");
  });

  it("infers active step from status when events are stale", () => {
    // Status is running but only generating events exist — building should be active
    const events = [event("generating", "Writing…", "t1")];
    const steps = deriveSteps(events, "running");
    expect(steps[1].status).toBe("done");
    expect(steps[2].status).toBe("active");
  });

  it("uses latest message for active step", () => {
    const events = [
      event("generating", "First attempt…", "t1"),
      event("generating", "Second attempt…", "t2"),
    ];
    const steps = deriveSteps(events, "running");
    expect(steps[1].message).toBe("Second attempt…");
  });

  it("has exactly 5 steps", () => {
    const steps = deriveSteps([], "pending");
    expect(steps).toHaveLength(5);
    expect(steps.map((s) => s.name)).toEqual(STEP_NAMES);
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `pnpm --filter @agent-dashboard/shell test`
Expected: FAIL — `deriveSteps` module not found

- [ ] **Step 5: Write minimal implementation**

Create `packages/shell/src/derive-steps.ts`:

```ts
import type { ProgressEvent, WidgetStatus } from "./api";

export type StepStatus = "done" | "active" | "pending" | "failed";

export interface Step {
  name: string;
  status: StepStatus;
  message?: string;
}

const STEP_ORDER: { step: ProgressEvent["step"] | "queued"; name: string }[] = [
  { step: "queued", name: "Queued" },
  { step: "generating", name: "Generating widget…" },
  { step: "building", name: "Building widget…" },
  { step: "verifying", name: "Verifying…" },
  { step: "uploading", name: "Uploading…" },
];

const STEP_INDEX: Record<string, number> = Object.fromEntries(
  STEP_ORDER.map((s, i) => [s.step, i]),
);

export function deriveSteps(
  events: ProgressEvent[],
  widgetStatus: WidgetStatus,
  error?: string,
): Step[] {
  // Find the latest event step
  let latestStepIndex = -1;
  const latestMessages = new Map<number, string>();

  for (const event of events) {
    const idx = STEP_INDEX[event.step];
    if (idx === undefined) continue;
    if (idx > latestStepIndex) latestStepIndex = idx;
    latestMessages.set(idx, event.message);
  }

  // Derive the active step from status
  let activeStepIndex: number;

  if (widgetStatus === "ready") {
    // All done
    return STEP_ORDER.map((s) => ({ name: s.name, status: "done" as StepStatus }));
  }

  if (widgetStatus === "failed") {
    // Mark all known steps as done, the active step as failed
    if (latestStepIndex === -1) {
      // No events — failed before any progress (e.g. dispatch failed)
      return STEP_ORDER.map((s, i) => ({
        name: s.name,
        status: (i === 0 ? "failed" : "pending") as StepStatus,
        message: i === 0 ? error : undefined,
      }));
    }
    return STEP_ORDER.map((s, i) => {
      if (i < latestStepIndex) {
        return { name: s.name, status: "done" as StepStatus };
      }
      if (i === latestStepIndex) {
        return { name: s.name, status: "failed" as StepStatus, message: error };
      }
      return { name: s.name, status: "pending" as StepStatus };
    });
  }

  // pending or running
  if (widgetStatus === "pending" && latestStepIndex === -1) {
    activeStepIndex = 0; // Queued
  } else if (widgetStatus === "running" && latestStepIndex === -1) {
    activeStepIndex = 1; // Generating (inferred — no events yet but agent is running)
  } else if (widgetStatus === "pending") {
    activeStepIndex = latestStepIndex; // shouldn't normally happen
  } else {
    // running with events — infer active step is one past the latest event
    // (the agent has moved on from the last reported step)
    activeStepIndex = Math.min(latestStepIndex + 1, STEP_ORDER.length - 1);
  }

  return STEP_ORDER.map((s, i) => {
    if (i < activeStepIndex) {
      return { name: s.name, status: "done" as StepStatus };
    }
    if (i === activeStepIndex) {
      const message = latestMessages.get(i);
      return { name: s.name, status: "active" as StepStatus, message };
    }
    return { name: s.name, status: "pending" as StepStatus };
  });
}
```

- [ ] **Step 6: Run test to verify it passes**

Run: `pnpm --filter @agent-dashboard/shell test`
Expected: PASS (all deriveSteps tests)

- [ ] **Step 7: Commit**

```bash
git add packages/shell/src/derive-steps.ts packages/shell/src/derive-steps.spec.ts packages/shell/package.json
git commit -m "feat(shell): deriveSteps — pure function to compute step list from events + status"
```

---

## Task 9: Shell — WidgetCard step list rendering

**Files:**
- Modify: `packages/shell/src/components/WidgetCard.tsx`
- Modify: `packages/shell/src/styles.css`

Replace the bare spinner with a step list. Polls progress alongside status. Falls back to status-derived labels when progress is unavailable.

- [ ] **Step 1: Update WidgetCard to poll progress and render step list**

Replace `packages/shell/src/components/WidgetCard.tsx` with:

```tsx
import React, { useEffect, useState, useRef } from "react";
import {
  getWidget,
  getWidgetProgress,
  widgetJsUrl,
  type WidgetRecord,
  type WidgetStatus,
  type ProgressEvent,
} from "../api";
import { deriveSteps, type Step } from "../derive-steps";
import { createOpenMeteoSdk } from "../open-meteo-sdk";

declare global {
  interface Window {
    AiWidgetBundle?: { register: (host: unknown, tagName: string) => void };
  }
  namespace React.JSX {
    interface IntrinsicElements {
      [tag: `ai-widget-${string}`]: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

const sdk = createOpenMeteoSdk();
const POLL_INTERVAL_MS = 3000;

interface WidgetCardProps {
  widget: WidgetRecord;
  onDelete: () => void;
}

export function WidgetCard({ widget: initialWidget, onDelete }: WidgetCardProps) {
  const [status, setStatus] = useState<WidgetStatus>(initialWidget.status);
  const [error, setError] = useState<string | undefined>(initialWidget.error);
  const [progress, setProgress] = useState<ProgressEvent[]>([]);
  const [progressFailed, setProgressFailed] = useState(false);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const tagName = `ai-widget-${initialWidget.id}` as const;

  // Start polling if not ready/failed
  useEffect(() => {
    if (status === "ready" || status === "failed") return;

    pollingRef.current = setInterval(async () => {
      try {
        const record = await getWidget(initialWidget.id);
        setStatus(record.status);
        if (record.error) setError(record.error);
        if (record.status === "ready" || record.status === "failed") {
          if (pollingRef.current) {
            clearInterval(pollingRef.current);
            pollingRef.current = null;
          }
        }
      } catch {
        // ignore transient fetch errors — keep polling
      }

      // Poll progress in the same tick
      try {
        const events = await getWidgetProgress(initialWidget.id);
        setProgress(events);
        setProgressFailed(false);
      } catch {
        setProgressFailed(true);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, [initialWidget.id, status]);

  // Load and register widget script when ready
  useEffect(() => {
    if (status !== "ready") return;
    const script = document.createElement("script");
    script.src = widgetJsUrl(initialWidget.id);
    script.onload = () => window.AiWidgetBundle?.register(sdk, tagName);
    document.head.appendChild(script);
    return () => script.remove();
  }, [status, initialWidget.id, tagName]);

  if (status === "failed") {
    const steps = deriveSteps(progress, status, error);
    return (
      <div className="widget-card widget-card--error">
        <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
        <StepList steps={steps} />
      </div>
    );
  }

  if (status === "pending" || status === "running") {
    const steps = deriveSteps(progress, status);
    return (
      <div className="widget-card widget-card--loading">
        <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
        <StepList steps={steps} />
      </div>
    );
  }

  // status === "ready"
  return (
    <div className="widget-card">
      <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
      {React.createElement(tagName)}
    </div>
  );
}

function StepList({ steps }: { steps: Step[] }) {
  return (
    <div className="step-list">
      {steps.map((step, i) => (
        <div key={i} className={`step step--${step.status}`}>
          <span className="step-icon">
            {step.status === "done" && "✓"}
            {step.status === "active" && "→"}
            {step.status === "pending" && "○"}
            {step.status === "failed" && "✗"}
          </span>
          <div className="step-content">
            <span className="step-name">{step.name}</span>
            {step.message && <span className="step-message">{step.message}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}
```

- [ ] **Step 2: Add step list CSS**

Add these styles to the end of `packages/shell/src/styles.css`:

```css
.step-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 24px;
  width: 100%;
}

.step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: 13px;
}

.step-icon {
  flex-shrink: 0;
  width: 18px;
  text-align: center;
  font-size: 13px;
  line-height: 1.4;
}

.step--done {
  color: var(--text-muted);
}

.step--done .step-icon {
  color: #a6e3a1;
}

.step--active {
  color: var(--text);
}

.step--active .step-icon {
  color: var(--accent);
  animation: pulse 1.5s ease-in-out infinite;
}

.step--pending {
  color: var(--text-muted);
  opacity: 0.5;
}

.step--failed {
  color: #f38ba8;
}

.step--failed .step-icon {
  color: #f38ba8;
}

.step-content {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.step-name {
  font-weight: 500;
}

.step-message {
  color: var(--text-muted);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.step--failed .step-message {
  color: #f38ba8;
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}
```

- [ ] **Step 3: Verify shell builds**

Run: `pnpm --filter @agent-dashboard/shell build`
Expected: builds with no errors

- [ ] **Step 4: Run shell tests**

Run: `pnpm --filter @agent-dashboard/shell test`
Expected: PASS (deriveSteps tests still pass)

- [ ] **Step 5: Commit**

```bash
git add packages/shell/src/components/WidgetCard.tsx packages/shell/src/styles.css
git commit -m "feat(shell): WidgetCard renders step list instead of bare spinner"
```

---

## Task 10: Verify all tests pass end-to-end

**Files:** None (verification only)

- [ ] **Step 1: Run all orchestrator tests**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS (all tests)

- [ ] **Step 2: Run all backend tests**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS (all tests)

- [ ] **Step 3: Run all shell tests**

Run: `pnpm --filter @agent-dashboard/shell test`
Expected: PASS (all tests)

- [ ] **Step 4: Build everything**

Run: `pnpm build:all`
Expected: builds with no errors

- [ ] **Step 5: Verify entrypoint.sh syntax**

Run: `bash -n packages/agent/entrypoint.sh`
Expected: no output (syntax OK)

- [ ] **Step 6: Final commit if any files are unstaged**

Run: `git status`
Expected: clean working tree (or commit remaining changes)

```bash
git add -A
git commit -m "chore: verify all tests pass for progress feedback feature"
```

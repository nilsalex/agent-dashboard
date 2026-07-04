import {
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Logger,
} from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";
import { makeInformer, CHANGE, ERROR } from "@kubernetes/client-node";
import { PassThrough } from "node:stream";
import { execFileSync } from "node:child_process";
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
  private readonly processedPods = new Set<string>();
  private readonly kc: k8s.KubeConfig;
  private shuttingDown = false;
  private reconnectDelayMs: number = RECONNECT_DELAY_MS;

  constructor(private readonly progressWriter: ProgressWriter) {
    this.kc = new k8s.KubeConfig();
    try {
      this.kc.loadFromCluster();
    } catch {
      // Tests / local dev — kc stays empty, informer won't start
    }
  }

  /** For testing: replace the KubeConfig and reconnect delay */
  withKubeConfig(kc: k8s.KubeConfig, reconnectDelayMs?: number): this {
    (this as unknown as { kc: k8s.KubeConfig }).kc = kc;
    if (reconnectDelayMs !== undefined) this.reconnectDelayMs = reconnectDelayMs;
    return this;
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
      () =>
        coreApi.listNamespacedPod({
          namespace: NAMESPACE,
          labelSelector: LABEL_SELECTOR,
        }) as any,
    );

    this.informer.on(CHANGE, (pod) => this.handlePodEvent(pod));
    this.informer.on(ERROR, (err) => {
      this.logger.error(`Pod informer error (will reconnect): ${err}`);
    });

    await this.informer.start();
    this.logger.log(
      `Pod informer started, watching ${NAMESPACE} for widget-id pods`,
    );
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

    // Skip pods we've already read logs from (prevents duplicates on informer re-list)
    if (this.processedPods.has(podName)) return;

    const phase = pod.status?.phase;

    // Start streaming for any pod phase (Running, Succeeded, Failed).
    // Argo pods transition quickly — the informer may first see a pod as
    // already Succeeded. If we only stream on Running, we miss all logs.
    // If a different pod for the same widget appears (next pipeline step),
    // switch to it.
    if (phase && !this.activeStreams.has(widgetId)) {
      this.processedPods.add(podName);
      this.activeStreams.set(widgetId, {
        abort: new AbortController(),
        podName,
        lastLineTs: undefined,
        reconnectAttempts: 0,
      });
      this.streamPodLogs(widgetId, podName).catch((err) => {
        this.logger.error(`Failed to stream logs for ${widgetId}: ${err}`);
      });
    } else if (phase && this.activeStreams.has(widgetId)) {
      const existing = this.activeStreams.get(widgetId)!;
      // A new pod for the same widget appeared (next pipeline step) —
      // switch to the new pod's logs
      if (existing.podName !== podName) {
        this.processedPods.add(podName);
        existing.abort.abort();
        existing.podName = podName;
        existing.lastLineTs = undefined;
        existing.reconnectAttempts = 0;
        existing.abort = new AbortController();
        this.streamPodLogs(widgetId, podName).catch((err) => {
          this.logger.error(`Failed to stream logs for ${widgetId}: ${err}`);
        });
      }
    }
  }

  async streamPodLogs(widgetId: string, podName: string): Promise<void> {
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
    // Fresh AbortController per stream attempt — avoids accumulating abort
    // listeners on the same signal across reconnects.
    stream.abort = new AbortController();

    const logger = new k8s.Log(this.kc);
    const logStream = new PassThrough();

    // Check if the pod is still running or already completed
    let isCompleted = false;
    let coreApi: k8s.CoreV1Api | undefined;
    try {
      coreApi = this.kc.makeApiClient(k8s.CoreV1Api);
      const pod = await coreApi.readNamespacedPod({ name: podName, namespace: NAMESPACE });
      isCompleted = pod.status?.phase === "Succeeded" || pod.status?.phase === "Failed";
    } catch {
      // Pod doesn't exist — don't reconnect
      this.logger.warn(`Pod ${podName} not found`);
      this.activeStreams.delete(widgetId);
      return;
    }

    let abortController: AbortController;
    try {
      // For completed pods: read all logs without following (no stream, just dump)
      // For running pods: follow the log stream
      abortController = await logger.log(NAMESPACE, podName, "main", logStream, {
        follow: !isCompleted,
      });
    } catch (err) {
      // The Log class throws ApiException for non-200 statuses (400, 204).
      // For completed pods, fall back to kubectl logs which is more robust.
      if (isCompleted) {
        try {
          const output = execFileSync("kubectl", [
            "logs", "-n", NAMESPACE, podName, "-c", "main",
          ], { encoding: "utf-8", timeout: 30_000 });
          for (const line of output.split("\n")) {
            if (line.trim()) await this.processLine(widgetId, line);
          }
          this.logger.log(`Read logs via kubectl for completed pod ${podName}`);
          this.activeStreams.delete(widgetId);
          return;
        } catch (kubectlErr) {
          this.logger.warn(`kubectl fallback failed for ${podName}: ${kubectlErr instanceof Error ? kubectlErr.message : String(kubectlErr)}`);
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Pod ${podName} logs unavailable: ${msg}`);
      this.activeStreams.delete(widgetId);
      return;
    }
    // Track the underlying abort controller so stream.abort can stop it
    stream.abort = abortController;

    if (!logStream) {
      this.logger.warn(`No log stream returned for pod ${podName}`);
      return;
    }

    // Return a promise that resolves when the stream ends or errors.
    // This allows tests to await streamPodLogs; in production, handlePodEvent
    // fires it without awaiting (the informer doesn't need to wait).
    return new Promise<void>((resolve) => {
      let buffer = "";
      let pending: Promise<void> = Promise.resolve();

      logStream.on("data", (chunk: Buffer) => {
        // Reset reconnect counter — we've successfully received data.
        stream.reconnectAttempts = 0;
        buffer += chunk.toString("utf-8");
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        // Process lines sequentially — await each to preserve ordering
        pending = pending
          .then(async () => {
            for (const line of lines) {
              if (line.trim()) {
                await this.processLine(widgetId, line);
              }
            }
          })
          .catch((err) => {
            this.logger.error(`Error processing lines for ${widgetId}: ${err}`);
          });
      });

      logStream.on("end", () => {
        const finalBuffer = buffer;
        pending = pending
          .then(async () => {
            if (finalBuffer.trim()) {
              await this.processLine(widgetId, finalBuffer);
            }
          })
          .catch((err) => {
            this.logger.error(
              `Error processing final line for ${widgetId}: ${err}`,
            );
          })
          .finally(() => {
            this.logger.log(
              `Log stream ended for pod ${podName} (widget ${widgetId})`,
            );
            const s = this.activeStreams.get(widgetId);
            if (s) {
              s.reconnectAttempts = 0;
              this.activeStreams.delete(widgetId);
            }
            resolve();
          });
      });

      logStream.on("error", (err: Error) => {
        this.logger.warn(
          `Log stream error for pod ${podName}: ${err.message}`,
        );
        // Resolve only after pending line processing finishes so ordering is
        // preserved across reconnects.
        pending.finally(() => {
          this.attemptReconnect(widgetId, podName).catch((reconnectErr) => {
            this.logger.error(
              `Reconnect failed for ${widgetId}: ${reconnectErr}`,
            );
          });
          resolve();
        });
      });

      // `destroy()` without an error arg emits 'close' but not 'end'/'error'.
      // Without this listener an aborted stream's promise would never resolve.
      // Note: do NOT delete the activeStreams entry here — for the error path,
      // 'close' fires before the reconnect microtask runs, and deleting would
      // race with attemptReconnect. Callers that abort (shutdown, pod
      // terminated) already delete the entry themselves.
      logStream.on("close", () => {
        resolve();
      });

      stream.abort.signal.addEventListener("abort", () => {
        logStream.destroy();
      });
    });
  }

  private async attemptReconnect(
    widgetId: string,
    podName: string,
  ): Promise<void> {
    if (this.shuttingDown) return;

    const stream = this.activeStreams.get(widgetId);
    if (!stream) return;

    stream.reconnectAttempts++;
    if (stream.reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
      this.logger.error(
        `Max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) reached for ${widgetId}`,
      );
      this.activeStreams.delete(widgetId);
      return;
    }

    await new Promise((r) => setTimeout(r, this.reconnectDelayMs));

    // Check if pod is still active (might have terminated while we waited)
    if (!this.activeStreams.has(widgetId)) return;

    this.logger.log(
      `Reconnecting log stream for ${widgetId} (attempt ${stream.reconnectAttempts})`,
    );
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

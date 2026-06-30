import {
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";
import { makeInformer, CHANGE, ERROR } from "@kubernetes/client-node";
import { OrchestratorWidgetStore } from "../store/widget-store";

interface PendingWatch {
  resolve: () => void;
  reject: (err: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

@Injectable()
export class JobWatcher
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private informer: k8s.Informer<k8s.V1Job> | undefined;
  private readonly pending = new Map<string, PendingWatch>();
  private readonly kc: k8s.KubeConfig;

  constructor(private readonly store: OrchestratorWidgetStore) {
    this.kc = new k8s.KubeConfig();
    this.kc.loadFromCluster();
  }

  async onApplicationBootstrap(): Promise<void> {
    const batchApi = this.kc.makeApiClient(k8s.BatchV1Api);

    this.informer = makeInformer<k8s.V1Job>(
      this.kc,
      "/apis/batch/v1/namespaces/agent-jobs/jobs",
      () => batchApi.listNamespacedJob({ namespace: "agent-jobs" }) as any,
    );

    this.informer.on(CHANGE, (job) => this.handleJobEvent(job));

    this.informer.on(ERROR, (err) => {
      // Log but don't crash — informer reconnects automatically
      console.error("Job informer error (will reconnect):", err);
    });

    await this.informer.start();
    console.log("Job informer started, watching agent-jobs namespace");
  }

  async onApplicationShutdown(): Promise<void> {
    await this.informer?.stop();
    // Reject all pending watchers so the queue consumer can drain
    for (const [widgetId, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Orchestrator shutting down"));
      this.pending.delete(widgetId);
    }
  }

  /**
   * Returns a promise that resolves when the job for widgetId reaches
   * Complete or Failed state. The informer fires this from any thread,
   * so the promise is resolved/rejected exactly once.
   */
  async watchJob(widgetId: string, _jobName: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(widgetId);
        reject(new Error(`Job for widget ${widgetId} timed out after 660s`));
      }, 660_000);

      this.pending.set(widgetId, { resolve, reject, timeout });
    });
  }

  private async handleJobEvent(job: k8s.V1Job): Promise<void> {
    const widgetId = job.metadata?.labels?.["widget-id"];
    if (!widgetId) return;

    const pending = this.pending.get(widgetId);
    if (!pending) return;

    const conditions = job.status?.conditions ?? [];
    const complete = conditions.find(
      (c) => c.type === "Complete" && c.status === "True",
    );
    const failed = conditions.find(
      (c) => c.type === "Failed" && c.status === "True",
    );

    if (!complete && !failed) return;

    // Settle exactly once
    this.pending.delete(widgetId);
    clearTimeout(pending.timeout);

    try {
      if (complete) {
        await this.store.setStatus(widgetId, "ready", {
          artifactKey: `widgets/${widgetId}`,
        });
        console.log(`Widget ${widgetId} ready`);
        pending.resolve();
      } else {
        const reason =
          conditions.find((c) => c.type === "Failed")?.message ?? "Job failed";
        await this.store.setStatus(widgetId, "failed", { error: reason });
        console.error(`Widget ${widgetId} failed: ${reason}`);
        pending.resolve(); // resolve so queue loop continues
      }
    } catch (err) {
      pending.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
}

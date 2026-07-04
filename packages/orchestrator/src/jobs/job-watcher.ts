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

interface ArgoWorkflow {
  metadata?: {
    labels?: Record<string, string>;
  };
  status?: {
    phase?: string;
    message?: string;
  };
}

@Injectable()
export class JobWatcher
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private informer: k8s.Informer<ArgoWorkflow> | undefined;
  private readonly pending = new Map<string, PendingWatch>();
  private readonly kc: k8s.KubeConfig;
  private customObjectsApi: k8s.CustomObjectsApi | undefined;

  constructor(private readonly store: OrchestratorWidgetStore) {
    this.kc = new k8s.KubeConfig();
    this.kc.loadFromCluster();
  }

  async onApplicationBootstrap(): Promise<void> {
    this.customObjectsApi = this.kc.makeApiClient(k8s.CustomObjectsApi);

    this.informer = makeInformer<ArgoWorkflow>(
      this.kc,
      "/apis/argoproj.io/v1alpha1/namespaces/agent-jobs/workflows?labelSelector=widget-id",
      () =>
        this.customObjectsApi!.listNamespacedCustomObject({
          group: "argoproj.io",
          version: "v1alpha1",
          namespace: "agent-jobs",
          plural: "workflows",
        }) as any,
    );

    this.informer.on(CHANGE, (workflow) => this.handleWorkflowEvent(workflow));

    this.informer.on(ERROR, (err) => {
      console.error("Workflow informer error (will reconnect):", err);
    });

    await this.informer.start();
    console.log("Workflow informer started, watching agent-jobs namespace");
  }

  async onApplicationShutdown(): Promise<void> {
    await this.informer?.stop();
    for (const [widgetId, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Orchestrator shutting down"));
      this.pending.delete(widgetId);
    }
  }

  async watchJob(widgetId: string, _workflowName: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(widgetId);
        reject(new Error(`Workflow for widget ${widgetId} timed out after 900s`));
      }, 900_000);

      this.pending.set(widgetId, { resolve, reject, timeout });
    });
  }

  /** Delete a running workflow (used when widget is deleted mid-run) */
  async terminateWorkflow(widgetId: string): Promise<void> {
    await this.deleteWorkflow(widgetId);
    // Clean up the pending watch so the queue consumer can continue
    const pending = this.pending.get(widgetId);
    if (pending) {
      this.pending.delete(widgetId);
      clearTimeout(pending.timeout);
      pending.resolve();
    }
  }

  private async handleWorkflowEvent(workflow: ArgoWorkflow): Promise<void> {
    const widgetId = workflow.metadata?.labels?.["widget-id"];
    if (!widgetId) return;

    const pending = this.pending.get(widgetId);
    if (!pending) return;

    const phase = workflow.status?.phase;
    if (phase !== "Succeeded" && phase !== "Failed" && phase !== "Error") return;

    this.pending.delete(widgetId);
    clearTimeout(pending.timeout);

    try {
      if (phase === "Succeeded") {
        await this.store.setStatus(widgetId, "ready", {
          artifactKey: `widgets/${widgetId}`,
        });
        console.log(`Widget ${widgetId} ready`);
        pending.resolve();
      } else {
        const message = workflow.status?.message ?? `Workflow ${phase}`;
        await this.store.setStatus(widgetId, "failed", { error: message });
        console.error(`Widget ${widgetId} failed: ${message}`);
        pending.resolve();
      }
      // Clean up the workflow resource — don't wait for TTL
      // TEMPORARILY DISABLED for debugging upload failures
      // await this.deleteWorkflow(widgetId).catch((err) => {
      //   console.warn(`Failed to delete workflow for ${widgetId}:`, err);
      // });
    } catch (err) {
      pending.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private async deleteWorkflow(widgetId: string): Promise<void> {
    if (!this.customObjectsApi) return;
    const workflowName = `widget-${widgetId}`;
    await this.customObjectsApi.deleteNamespacedCustomObject({
      group: "argoproj.io",
      version: "v1alpha1",
      namespace: "agent-jobs",
      plural: "workflows",
      name: workflowName,
    });
    console.log(`Deleted workflow: ${workflowName}`);
  }
}

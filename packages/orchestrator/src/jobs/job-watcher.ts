import { Injectable } from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";
import { OrchestratorWidgetStore } from "../store/widget-store";

@Injectable()
export class JobWatcher {
  private readonly watch: k8s.Watch;

  constructor(private readonly store: OrchestratorWidgetStore) {
    const kc = new k8s.KubeConfig();
    kc.loadFromCluster();
    this.watch = new k8s.Watch(kc);
  }

  async watchJob(widgetId: string, jobName: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let abortController: AbortController | undefined;

      const timeout = setTimeout(() => {
        abortController?.abort();
        reject(new Error(`Job ${jobName} timed out after 660s`));
      }, 660_000);

      const settle = (settleFn: () => void) => {
        clearTimeout(timeout);
        abortController?.abort();
        settleFn();
      };

      this.watch
        .watch(
          `/apis/batch/v1/namespaces/agent-jobs/jobs`,
          { fieldSelector: `metadata.name=${jobName}` },
          async (phase: string, obj: k8s.V1Job) => {
            try {
              const conditions = obj.status?.conditions ?? [];
              const complete = conditions.find((c) => c.type === "Complete" && c.status === "True");
              const failed = conditions.find((c) => c.type === "Failed" && c.status === "True");

              if (complete) {
                settle(() => {});
                await this.store.setStatus(widgetId, "ready", {
                  artifactKey: `widgets/${widgetId}`,
                });
                console.log(`Widget ${widgetId} ready`);
                resolve();
              } else if (failed) {
                settle(() => {});
                const reason =
                  obj.status?.conditions?.find((c) => c.type === "Failed")?.message ?? "Job failed";
                await this.store.setStatus(widgetId, "failed", { error: reason });
                console.error(`Widget ${widgetId} failed: ${reason}`);
                resolve();
              }
            } catch (err) {
              settle(() => reject(err instanceof Error ? err : new Error(String(err))));
            }
          },
          (err: Error | null) => {
            clearTimeout(timeout);
            if (err) reject(err);
            else resolve();
          }
        )
        .then((ctrl) => {
          abortController = ctrl;
        })
        .catch(reject);
    });
  }
}

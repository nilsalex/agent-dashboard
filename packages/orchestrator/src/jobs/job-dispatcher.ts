import { Injectable } from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";

export interface K8sClients {
  customObjectsApi: {
    createNamespacedCustomObject(args: {
      group: string;
      version: string;
      namespace: string;
      plural: string;
      body: unknown;
    }): Promise<unknown>;
  };
}

@Injectable()
export class JobDispatcher {
  private clients: K8sClients;

  constructor() {
    const kc = new k8s.KubeConfig();
    kc.loadFromCluster();
    const customObjectsApi = kc.makeApiClient(k8s.CustomObjectsApi);
    this.clients = {
      customObjectsApi: {
        createNamespacedCustomObject: (args) =>
          customObjectsApi.createNamespacedCustomObject(args) as Promise<unknown>,
      },
    };
  }

  withClients(clients: K8sClients): this {
    this.clients = clients;
    return this;
  }

  async dispatch(widgetId: string, prompt: string, maxAttempts: number = 3): Promise<void> {
    const workflowName = `widget-${widgetId}`;
    const workflow = {
      apiVersion: "argoproj.io/v1alpha1",
      kind: "Workflow",
      metadata: {
        name: workflowName,
        namespace: "agent-jobs",
        labels: { "widget-id": widgetId },
      },
      spec: {
        workflowTemplateRef: { name: "widget-pipeline" },
        arguments: {
          parameters: [
            { name: "widget-id", value: widgetId },
            { name: "prompt", value: prompt },
            { name: "attempt", value: "1" },
            { name: "max-attempts", value: String(maxAttempts) },
            { name: "error-context", value: "" },
            { name: "previous-widget", value: "" },
          ],
        },
        activeDeadlineSeconds: 900,
        ttlStrategy: { secondsAfterCompletion: 600 },
      },
    };

    await this.clients.customObjectsApi.createNamespacedCustomObject({
      group: "argoproj.io",
      version: "v1alpha1",
      namespace: "agent-jobs",
      plural: "workflows",
      body: workflow,
    });
    console.log(`Dispatched Argo Workflow: ${workflowName}`);
  }
}

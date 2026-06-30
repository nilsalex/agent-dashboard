import { Injectable } from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";

export interface K8sClients {
  batchV1Api: {
    createNamespacedJob(namespace: string, body: k8s.V1Job): Promise<unknown>;
  };
}

@Injectable()
export class JobDispatcher {
  // Overridable in tests via withClients()
  private clients: K8sClients;

  constructor() {
    const kc = new k8s.KubeConfig();
    kc.loadFromCluster(); // uses in-cluster service account
    const batchApi = kc.makeApiClient(k8s.BatchV1Api);
    this.clients = {
      batchV1Api: {
        createNamespacedJob: (namespace: string, body: k8s.V1Job) =>
          batchApi.createNamespacedJob({ namespace, body }),
      },
    };
  }

  /** For testing: replace the k8s clients with a mock */
  withClients(clients: K8sClients): this {
    this.clients = clients;
    return this;
  }

  async dispatch(widgetId: string, prompt: string): Promise<void> {
    const jobName = `widget-agent-${widgetId}`;
    const garageEndpoint =
      process.env.GARAGE_ENDPOINT ?? "http://garage.garage.svc.cluster.local:3900";

    const job: k8s.V1Job = {
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: {
        name: jobName,
        namespace: "agent-jobs",
        labels: { "widget-id": widgetId },
      },
      spec: {
        backoffLimit: 0,
        activeDeadlineSeconds: 600,
        ttlSecondsAfterFinished: 300,
        template: {
          metadata: {
            labels: { "widget-id": widgetId },
          },
          spec: {
            restartPolicy: "Never",
            automountServiceAccountToken: false,
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 65534,
            },
            containers: [
              {
                name: "agent",
                image: "agent-dashboard-agent:dev",
                imagePullPolicy: "Never",
                env: [
                  { name: "WIDGET_ID", value: widgetId },
                  { name: "PROMPT", value: prompt },
                  { name: "GARAGE_ENDPOINT", value: garageEndpoint },
                  { name: "GARAGE_BUCKET", value: "widgets" },
                ],
                envFrom: [
                  { secretRef: { name: "agent-llm-credentials" } },
                  { secretRef: { name: "garage-credentials" } },
                ],
                resources: {
                  requests: { cpu: "500m", memory: "1Gi" },
                  limits: { cpu: "2", memory: "4Gi" },
                },
              },
            ],
          },
        },
      },
    };

    await this.clients.batchV1Api.createNamespacedJob("agent-jobs", job);
    console.log(`Dispatched k8s Job: ${jobName}`);
  }
}

import { describe, it, expect, vi, beforeEach } from "vitest";
import { JobDispatcher } from "../src/jobs/job-dispatcher";

describe("JobDispatcher", () => {
  let createNamespacedCustomObjectMock: ReturnType<typeof vi.fn>;
  let dispatcher: JobDispatcher;

  beforeEach(() => {
    createNamespacedCustomObjectMock = vi.fn().mockResolvedValue({});
    vi.spyOn(require("@kubernetes/client-node").KubeConfig.prototype, "loadFromCluster")
      .mockImplementation(() => {});
    vi.spyOn(require("@kubernetes/client-node").KubeConfig.prototype, "makeApiClient")
      .mockReturnValue({});
    dispatcher = new JobDispatcher().withClients({
      customObjectsApi: {
        createNamespacedCustomObject: createNamespacedCustomObjectMock,
      },
    });
  });

  it("dispatch creates an Argo Workflow with correct metadata", async () => {
    await dispatcher.dispatch("widget-abc-123", "Show weather in Berlin");

    expect(createNamespacedCustomObjectMock).toHaveBeenCalledOnce();
    const args = createNamespacedCustomObjectMock.mock.calls[0][0];

    expect(args.group).toBe("argoproj.io");
    expect(args.version).toBe("v1alpha1");
    expect(args.namespace).toBe("agent-jobs");
    expect(args.plural).toBe("workflows");

    const workflow = args.body;
    expect(workflow.apiVersion).toBe("argoproj.io/v1alpha1");
    expect(workflow.kind).toBe("Workflow");
    expect(workflow.metadata.name).toBe("widget-widget-abc-123");
    expect(workflow.metadata.namespace).toBe("agent-jobs");
    expect(workflow.metadata.labels["widget-id"]).toBe("widget-abc-123");
  });

  it("dispatch references the widget-pipeline WorkflowTemplate", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const workflow = args.body;

    expect(workflow.spec.workflowTemplateRef.name).toBe("widget-pipeline");
  });

  it("dispatch passes widget-id and prompt as workflow parameters", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const params = args.body.spec.arguments.parameters;
    const paramMap = Object.fromEntries(params.map((p: any) => [p.name, p.value]));

    expect(paramMap["widget-id"]).toBe("widget-xyz");
    expect(paramMap["prompt"]).toBe("my prompt");
    expect(paramMap["attempt"]).toBe("1");
    expect(paramMap["max-attempts"]).toBe("3");
    expect(paramMap["error-context"]).toBe("");
    expect(paramMap["previous-widget"]).toBe("");
  });

  it("dispatch passes maxAttempts when provided", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt", 5);

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const params = args.body.spec.arguments.parameters;
    const paramMap = Object.fromEntries(params.map((p: any) => [p.name, p.value]));

    expect(paramMap["max-attempts"]).toBe("5");
  });

  it("dispatch defaults maxAttempts to 3 when not provided", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const params = args.body.spec.arguments.parameters;
    const paramMap = Object.fromEntries(params.map((p: any) => [p.name, p.value]));

    expect(paramMap["max-attempts"]).toBe("3");
  });

  it("dispatch sets activeDeadlineSeconds and ttlStrategy", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const workflow = args.body;

    expect(workflow.spec.activeDeadlineSeconds).toBe(900);
    expect(workflow.spec.ttlStrategy).toBeDefined();
    expect(workflow.spec.ttlStrategy.secondsAfterCompletion).toBe(600);
  });
});

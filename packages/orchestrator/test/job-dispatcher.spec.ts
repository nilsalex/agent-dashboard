import { describe, it, expect, vi, beforeEach } from "vitest";
import { JobDispatcher } from "../src/jobs/job-dispatcher";

describe("JobDispatcher", () => {
  let createNamespacedJobMock: ReturnType<typeof vi.fn>;
  let dispatcher: JobDispatcher;

  beforeEach(() => {
    createNamespacedJobMock = vi.fn().mockResolvedValue({});
    dispatcher = new JobDispatcher({
      batchV1Api: { createNamespacedJob: createNamespacedJobMock },
    } as any);
  });

  it("dispatch creates a k8s Job with correct metadata", async () => {
    await dispatcher.dispatch("widget-abc-123", "Show weather in Berlin");

    expect(createNamespacedJobMock).toHaveBeenCalledOnce();
    const [namespace, jobSpec] = createNamespacedJobMock.mock.calls[0];

    expect(namespace).toBe("agent-jobs");
    expect(jobSpec.metadata.name).toMatch(/^widget-agent-widget-abc-123$/);
    expect(jobSpec.spec.backoffLimit).toBe(0);
    expect(jobSpec.spec.activeDeadlineSeconds).toBe(600);
  });

  it("dispatch sets WIDGET_ID and PROMPT env vars in the container", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const [, jobSpec] = createNamespacedJobMock.mock.calls[0];
    const container = jobSpec.spec.template.spec.containers[0];
    const envMap = Object.fromEntries(container.env.map((e: any) => [e.name, e.value]));

    expect(envMap.WIDGET_ID).toBe("widget-xyz");
    expect(envMap.PROMPT).toBe("my prompt");
    expect(envMap.GARAGE_ENDPOINT).toBeDefined();
    expect(envMap.GARAGE_BUCKET).toBe("widgets");
  });
});

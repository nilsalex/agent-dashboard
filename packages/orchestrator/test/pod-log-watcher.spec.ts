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

    // Use withKubeConfig() to inject mock, matching the withClients() pattern
    // in job-dispatcher.spec.ts. Also mock loadFromCluster to avoid reading
    // a kubeconfig file in tests.
    vi.spyOn(require("@kubernetes/client-node").KubeConfig.prototype, "loadFromCluster")
      .mockImplementation(() => {});

    watcher = new PodLogWatcher(progressWriter).withKubeConfig(mockKubeConfig as any, 0);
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

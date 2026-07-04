import { describe, it, expect, beforeEach, vi } from "vitest";
import { Readable, PassThrough } from "node:stream";
import { PodLogWatcher } from "../src/jobs/pod-log-watcher";
import { ProgressWriter } from "../src/store/progress-writer";
import type { Redis } from "ioredis";
import * as k8s from "@kubernetes/client-node";

function makeMockRedis() {
  return {} as unknown as Redis;
}

describe("PodLogWatcher", () => {
  let redis: Redis;
  let progressWriter: ProgressWriter;
  let watcher: PodLogWatcher;
  let mockLogMethod: ReturnType<typeof vi.fn>;
  let mockKubeConfig: any;

  beforeEach(() => {
    redis = makeMockRedis();
    progressWriter = new ProgressWriter(redis);
    vi.spyOn(progressWriter, "appendProgress").mockResolvedValue(undefined);
    vi.spyOn(progressWriter, "appendLog").mockResolvedValue(undefined);

    mockLogMethod = vi.fn();

    mockKubeConfig = {
      makeApiClient: vi.fn().mockReturnValue({
        readNamespacedPod: vi.fn().mockResolvedValue({
          status: { phase: "Running" },
        }),
      }),
    };

    // Mock the Log class by replacing its prototype's log method
    vi.spyOn(k8s.Log.prototype, "log").mockImplementation(
      mockLogMethod as any,
    );

    vi.spyOn(k8s.KubeConfig.prototype, "loadFromCluster")
      .mockImplementation(() => {});

    watcher = new PodLogWatcher(progressWriter).withKubeConfig(mockKubeConfig as any, 0);
  });

  it("streamPodLogs parses PROGRESS lines and calls appendProgress", async () => {
    const lines = [
      'PROGRESS {"step":"generating","message":"Writing Widget.tsx…"}',
      "==> Running pi agent",
      'PROGRESS {"step":"building","message":"Bundling…"}',
    ];
    mockLogMethod.mockResolvedValue(new AbortController());

    // Make the Log.log method write to the PassThrough it receives
    mockLogMethod.mockImplementation(async (_ns: string, _pod: string, _ctr: string, stream: PassThrough) => {
      setImmediate(() => {
        stream.write(lines.join("\n") + "\n");
        stream.end();
      });
      const ac = new AbortController();
      return ac;
    });

    await watcher.streamPodLogs("widget-1", "pod-1");

    // Wait for stream events to process
    await new Promise((r) => setTimeout(r, 50));

    expect(progressWriter.appendProgress).toHaveBeenCalledTimes(2);
    const firstCall = (progressWriter.appendProgress as any).mock.calls[0];
    expect(firstCall[0]).toBe("widget-1");
    expect(firstCall[1].step).toBe("generating");
  });

  it("streamPodLogs calls appendLog for non-PROGRESS lines", async () => {
    const lines = ["==> Running pi agent", 'PROGRESS {"step":"generating","message":"…"}'];
    mockLogMethod.mockImplementation(async (_ns: string, _pod: string, _ctr: string, stream: PassThrough) => {
      setImmediate(() => {
        stream.write(lines.join("\n") + "\n");
        stream.end();
      });
      return new AbortController();
    });

    await watcher.streamPodLogs("widget-1", "pod-1");
    await new Promise((r) => setTimeout(r, 50));

    expect(progressWriter.appendLog).toHaveBeenCalledTimes(1);
    expect((progressWriter.appendLog as any).mock.calls[0][1]).toBe("==> Running pi agent");
  });

  it("streamPodLogs stamps ts when agent omits it", async () => {
    mockLogMethod.mockImplementation(async (_ns: string, _pod: string, _ctr: string, stream: PassThrough) => {
      setImmediate(() => {
        stream.write('PROGRESS {"step":"generating","message":"test"}\n');
        stream.end();
      });
      return new AbortController();
    });

    await watcher.streamPodLogs("widget-1", "pod-1");
    await new Promise((r) => setTimeout(r, 50));

    const event = (progressWriter.appendProgress as any).mock.calls[0][1];
    expect(event.ts).toBeDefined();
    expect(() => new Date(event.ts).toISOString()).not.toThrow();
  });

  it("streamPodLogs skips malformed PROGRESS lines (does not appendProgress)", async () => {
    const lines = [
      'PROGRESS {"step":"bad_step","message":"test"}',
      'PROGRESS {"step":"generating","message":"good"}',
    ];
    mockLogMethod.mockImplementation(async (_ns: string, _pod: string, _ctr: string, stream: PassThrough) => {
      setImmediate(() => {
        stream.write(lines.join("\n") + "\n");
        stream.end();
      });
      return new AbortController();
    });

    await watcher.streamPodLogs("widget-1", "pod-1");
    await new Promise((r) => setTimeout(r, 50));

    expect(progressWriter.appendProgress).toHaveBeenCalledTimes(1);
    expect(progressWriter.appendLog).toHaveBeenCalledTimes(1);
  });

  it("streamPodLogs calls Log.log with namespace, pod, container=main, follow=true", async () => {
    mockLogMethod.mockImplementation(async (_ns: string, _pod: string, _ctr: string, stream: PassThrough) => {
      setImmediate(() => {
        stream.end();
      });
      return new AbortController();
    });

    await watcher.streamPodLogs("widget-1", "pod-1");
    await new Promise((r) => setTimeout(r, 50));

    expect(mockLogMethod).toHaveBeenCalledWith(
      "agent-jobs",
      "pod-1",
      "main",
      expect.any(PassThrough),
      expect.objectContaining({ follow: true }),
    );
  });

  it("streamPodLogs reconnects with sinceTime on stream error", async () => {
    // First call: stream that errors after one line
    // Second call: stream that completes normally
    let callCount = 0;
    mockLogMethod.mockImplementation(async (_ns: string, _pod: string, _ctr: string, stream: PassThrough) => {
      callCount++;
      if (callCount === 1) {
        setImmediate(() => {
          stream.write('PROGRESS {"step":"generating","message":"first"}\n');
          stream.destroy(new Error("connection reset"));
        });
      } else {
        setImmediate(() => {
          stream.write('PROGRESS {"step":"building","message":"second"}\n');
          stream.end();
        });
      }
      return new AbortController();
    });

    await watcher.streamPodLogs("widget-1", "pod-1");

    // Wait for reconnect (0ms delay) + processing
    await new Promise((r) => setTimeout(r, 100));

    // Both lines should have been processed across the reconnect
    expect(progressWriter.appendProgress).toHaveBeenCalledTimes(2);
  });
});

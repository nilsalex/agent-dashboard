import { describe, it, expect, beforeEach, vi } from "vitest";
import { OrchestratorWidgetStore } from "../src/store/widget-store";
import type { Redis } from "ioredis";

function makeMockRedis() {
  const store: Record<string, Record<string, string>> = {};
  return {
    hgetall: vi.fn(async (key: string) => store[key] ?? {}),
    hset: vi.fn(async (key: string, fields: Record<string, string>) => {
      store[key] = { ...(store[key] ?? {}), ...fields };
      return 1;
    }),
    _store: store,
  } as unknown as Redis & { _store: Record<string, Record<string, string>> };
}

describe("OrchestratorWidgetStore", () => {
  let redis: ReturnType<typeof makeMockRedis>;
  let widgetStore: OrchestratorWidgetStore;

  beforeEach(() => {
    redis = makeMockRedis();
    widgetStore = new OrchestratorWidgetStore(redis);
  });

  it("get returns undefined for unknown id", async () => {
    expect(await widgetStore.get("nonexistent")).toBeUndefined();
  });

  it("get returns record when it exists in redis", async () => {
    redis._store["widget:abc"] = {
      id: "abc",
      prompt: "hello",
      status: "pending",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const record = await widgetStore.get("abc");
    expect(record).toBeDefined();
    expect(record!.status).toBe("pending");
    expect(record!.prompt).toBe("hello");
  });

  it("setStatus updates status field in redis", async () => {
    redis._store["widget:abc"] = {
      id: "abc", prompt: "p", status: "running", createdAt: "2026-01-01T00:00:00.000Z",
    };
    await widgetStore.setStatus("abc", "ready", { artifactKey: "widgets/abc/" });
    expect(redis._store["widget:abc"].status).toBe("ready");
    expect(redis._store["widget:abc"].artifactKey).toBe("widgets/abc/");
  });

  it("setStatus sets error field on failure", async () => {
    redis._store["widget:abc"] = {
      id: "abc", prompt: "p", status: "running", createdAt: "2026-01-01T00:00:00.000Z",
    };
    await widgetStore.setStatus("abc", "failed", { error: "pod timed out" });
    expect(redis._store["widget:abc"].status).toBe("failed");
    expect(redis._store["widget:abc"].error).toBe("pod timed out");
  });
});

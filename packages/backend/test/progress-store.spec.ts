import { describe, it, expect, beforeEach, vi } from "vitest";
import { RedisProgressStore } from "../src/widgets/progress-store";
import type { Redis } from "ioredis";

function makeMockRedis() {
  const store: Record<string, string[]> = {};
  return {
    lrange: vi.fn(async (key: string, start: number, stop: number) => {
      const arr = store[key] ?? [];
      return arr.slice(start, stop === -1 ? undefined : stop + 1);
    }),
    del: vi.fn(async (...keys: string[]) => {
      let count = 0;
      for (const key of keys) {
        if (store[key]) {
          delete store[key];
          count++;
        }
      }
      return count;
    }),
    _store: store,
  } as unknown as Redis & { _store: Record<string, string[]> };
}

describe("RedisProgressStore", () => {
  let redis: ReturnType<typeof makeMockRedis>;
  let store: RedisProgressStore;

  beforeEach(() => {
    redis = makeMockRedis();
    store = new RedisProgressStore(redis);
  });

  it("getProgress returns empty list when no events exist", async () => {
    const result = await store.getProgress("widget-1");
    expect(result).toEqual([]);
  });

  it("getProgress returns parsed events from Redis", async () => {
    redis._store["widget:widget-1:progress"] = [
      JSON.stringify({ step: "generating", message: "Writing…", ts: "2026-07-03T10:00:00Z" }),
      JSON.stringify({ step: "building", message: "Bundling…", ts: "2026-07-03T10:00:01Z" }),
    ];

    const result = await store.getProgress("widget-1");

    expect(result).toHaveLength(2);
    expect(result[0].step).toBe("generating");
    expect(result[1].step).toBe("building");
  });

  it("getProgress calls LRANGE 0 -1", async () => {
    await store.getProgress("widget-1");
    expect(redis.lrange).toHaveBeenCalledWith("widget:widget-1:progress", 0, -1);
  });

  it("clear deletes both progress and log keys", async () => {
    redis._store["widget:widget-1:progress"] = ['{"step":"generating","message":"x","ts":"t"}'];
    redis._store["widget:widget-1:log"] = ["line1", "line2"];

    await store.clear("widget-1");

    expect(redis._store["widget:widget-1:progress"]).toBeUndefined();
    expect(redis._store["widget:widget-1:log"]).toBeUndefined();
  });

  it("clear calls DEL with both keys", async () => {
    await store.clear("widget-1");
    expect(redis.del).toHaveBeenCalledWith("widget:widget-1:progress", "widget:widget-1:log");
  });
});

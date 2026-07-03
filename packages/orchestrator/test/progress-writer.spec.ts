import { describe, it, expect, beforeEach, vi } from "vitest";
import { ProgressWriter } from "../src/store/progress-writer";
import type { Redis } from "ioredis";

function makeMockRedis() {
  const store: Record<string, string[]> = {};
  const published: { channel: string; message: string }[] = [];
  return {
    rpush: vi.fn(async (key: string, ...values: string[]) => {
      store[key] = [...(store[key] ?? []), ...values];
      return store[key].length;
    }),
    ltrim: vi.fn(async (key: string, start: number, stop: number) => {
      if (store[key]) store[key] = store[key].slice(start, stop + 1);
      return "OK";
    }),
    publish: vi.fn(async (channel: string, message: string) => {
      published.push({ channel, message });
      return 1;
    }),
    _store: store,
    _published: published,
  } as unknown as Redis & { _store: Record<string, string[]>; _published: { channel: string; message: string }[] };
}

describe("ProgressWriter", () => {
  let redis: ReturnType<typeof makeMockRedis>;
  let writer: ProgressWriter;

  beforeEach(() => {
    redis = makeMockRedis();
    writer = new ProgressWriter(redis);
  });

  it("appendProgress writes JSON to widget:{id}:progress list", async () => {
    const event = { step: "generating" as const, message: "Writing Widget.tsx…", ts: "2026-07-03T10:00:00Z" };
    await writer.appendProgress("widget-123", event);

    expect(redis.rpush).toHaveBeenCalledWith("widget:widget-123:progress", JSON.stringify(event));
    expect(redis._store["widget:widget-123:progress"]).toEqual([JSON.stringify(event)]);
  });

  it("appendProgress publishes to widget:{id}:progress:events channel", async () => {
    const event = { step: "building" as const, message: "Bundling…", ts: "2026-07-03T10:00:01Z" };
    await writer.appendProgress("widget-123", event);

    expect(redis.publish).toHaveBeenCalledWith("widget:widget-123:progress:events", JSON.stringify(event));
  });

  it("appendLog writes raw line to widget:{id}:log list", async () => {
    await writer.appendLog("widget-123", "some raw log line");

    expect(redis.rpush).toHaveBeenCalledWith("widget:widget-123:log", "some raw log line");
  });

  it("appendLog trims log list to last 500 entries", async () => {
    await writer.appendLog("widget-123", "line 1");

    expect(redis.ltrim).toHaveBeenCalledWith("widget:widget-123:log", -500, -1);
  });

  it("appendLog does not publish to pub/sub", async () => {
    await writer.appendLog("widget-123", "raw line");

    expect(redis.publish).not.toHaveBeenCalled();
  });
});

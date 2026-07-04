import type { Redis } from "ioredis";

export type ProgressStep =
  | "generating"
  | "static-qc"
  | "building"
  | "functional-qc"
  | "uploading";

export interface ProgressEvent {
  step: ProgressStep;
  message: string;
  ts: string;
}

export interface ProgressStore {
  getProgress(id: string): Promise<ProgressEvent[]>;
  clear(id: string): Promise<void>;
}

export class RedisProgressStore implements ProgressStore {
  constructor(private readonly redis: Redis) {}

  async getProgress(id: string): Promise<ProgressEvent[]> {
    const lines = await this.redis.lrange(`widget:${id}:progress`, 0, -1);
    return lines.map((line) => JSON.parse(line) as ProgressEvent);
  }

  async clear(id: string): Promise<void> {
    await this.redis.del(`widget:${id}:progress`, `widget:${id}:log`);
  }
}

export class InMemoryProgressStore implements ProgressStore {
  private readonly progress = new Map<string, ProgressEvent[]>();

  async getProgress(id: string): Promise<ProgressEvent[]> {
    return this.progress.get(id) ?? [];
  }

  async clear(id: string): Promise<void> {
    this.progress.delete(id);
  }
}

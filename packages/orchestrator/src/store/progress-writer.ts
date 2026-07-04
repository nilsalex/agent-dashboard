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

const LOG_MAX_LINES = 500;

export class ProgressWriter {
  constructor(private readonly redis: Redis) {}

  async appendProgress(widgetId: string, event: ProgressEvent): Promise<void> {
    const json = JSON.stringify(event);
    await this.redis.rpush(`widget:${widgetId}:progress`, json);
    await this.redis.publish(`widget:${widgetId}:progress:events`, json);
  }

  async appendLog(widgetId: string, line: string): Promise<void> {
    await this.redis.rpush(`widget:${widgetId}:log`, line);
    await this.redis.ltrim(`widget:${widgetId}:log`, -LOG_MAX_LINES, -1);
  }
}

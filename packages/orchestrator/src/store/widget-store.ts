import type { Redis } from "ioredis";

export type WidgetStatus = "pending" | "running" | "ready" | "failed";

export interface WidgetRecord {
  id: string;
  prompt: string;
  status: WidgetStatus;
  artifactKey?: string;
  createdAt: string;
  error?: string;
  maxAttempts?: number;
}

export class OrchestratorWidgetStore {
  constructor(private readonly redis: Redis) {}

  async get(id: string): Promise<WidgetRecord | undefined> {
    const data = await this.redis.hgetall(`widget:${id}`);
    if (!data || Object.keys(data).length === 0) return undefined;
    return {
      id: data.id,
      prompt: data.prompt,
      status: data.status as WidgetStatus,
      createdAt: data.createdAt,
      artifactKey: data.artifactKey,
      error: data.error,
      maxAttempts: data.maxAttempts ? Number(data.maxAttempts) : undefined,
    };
  }

  async setStatus(
    id: string,
    status: WidgetStatus,
    extras: { artifactKey?: string; error?: string } = {}
  ): Promise<void> {
    const fields: Record<string, string> = { status };
    if (extras.artifactKey) fields.artifactKey = extras.artifactKey;
    if (extras.error) fields.error = extras.error;
    await this.redis.hset(`widget:${id}`, fields);
  }
}

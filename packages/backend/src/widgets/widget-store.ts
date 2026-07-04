import { randomUUID } from "node:crypto";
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

export interface WidgetArtifact {
  js: string;
  manifest: object;
}

export interface WidgetStore {
  list(): Promise<WidgetRecord[]>;
  create(prompt: string, maxAttempts?: number): Promise<WidgetRecord>;
  get(id: string): Promise<WidgetRecord | undefined>;
  getArtifact(id: string): Promise<WidgetArtifact | undefined>;
  delete(id: string): Promise<boolean>;
  signalDeletion(id: string): Promise<void>;
}

// ── In-memory store (used in tests) ──────────────────────────────────────────

export class InMemoryWidgetStore implements WidgetStore {
  private records = new Map<string, WidgetRecord>();
  private artifact: WidgetArtifact;

  constructor(artifact: WidgetArtifact) {
    this.artifact = artifact;
  }

  async list(): Promise<WidgetRecord[]> {
    return [...this.records.values()];
  }

  async create(prompt: string, maxAttempts: number = 3): Promise<WidgetRecord> {
    const record: WidgetRecord = {
      id: randomUUID(),
      prompt,
      status: "ready", // in-memory store skips async pipeline — artifact is always ready
      artifactKey: "boilerplate",
      createdAt: new Date().toISOString(),
      maxAttempts,
    };
    this.records.set(record.id, record);
    return record;
  }

  async get(id: string): Promise<WidgetRecord | undefined> {
    return this.records.get(id);
  }

  async getArtifact(id: string): Promise<WidgetArtifact | undefined> {
    if (!this.records.has(id)) return undefined;
    return this.artifact;
  }

  async delete(id: string): Promise<boolean> {
    if (!this.records.has(id)) return false;
    this.records.delete(id);
    return true;
  }

  async signalDeletion(_id: string): Promise<void> {}
}

// ── Valkey store (production) ─────────────────────────────────────────────────

function recordKey(id: string): string {
  return `widget:${id}`;
}

export class ValkeyWidgetStore implements WidgetStore {
  constructor(
    private readonly redis: Redis,
    private readonly getArtifactBytes: (artifactKey: string) => Promise<WidgetArtifact>,
  ) {}

  async list(): Promise<WidgetRecord[]> {
    const keys = await this.redis.keys("widget:*");
    if (keys.length === 0) return [];
    const pipeline = this.redis.pipeline();
    for (const key of keys) pipeline.hgetall(key);
    const results = await pipeline.exec();
    if (!results) return [];
    return results
      .map(([err, data]) => (err || !data ? null : hashToRecord(data as Record<string, string>)))
      .filter((r): r is WidgetRecord => r !== null);
  }

  async create(prompt: string, maxAttempts: number = 3): Promise<WidgetRecord> {
    const id = randomUUID();
    const record: WidgetRecord = {
      id,
      prompt,
      status: "pending",
      createdAt: new Date().toISOString(),
      maxAttempts,
    };
    const pipeline = this.redis.pipeline();
    pipeline.hset(recordKey(id), recordToHash(record));
    pipeline.rpush("widget:queue", id);
    await pipeline.exec();
    return record;
  }

  async get(id: string): Promise<WidgetRecord | undefined> {
    const data = await this.redis.hgetall(recordKey(id));
    if (!data || Object.keys(data).length === 0) return undefined;
    return hashToRecord(data) ?? undefined;
  }

  async getArtifact(id: string): Promise<WidgetArtifact | undefined> {
    const record = await this.get(id);
    if (!record || record.status !== "ready" || !record.artifactKey) return undefined;
    return this.getArtifactBytes(record.artifactKey);
  }

  async delete(id: string): Promise<boolean> {
    const deleted = await this.redis.del(recordKey(id));
    return deleted > 0;
  }

  async signalDeletion(id: string): Promise<void> {
    await this.redis.rpush("widget:deletions", id);
  }
}

function recordToHash(r: WidgetRecord): Record<string, string> {
  const h: Record<string, string> = {
    id: r.id,
    prompt: r.prompt,
    status: r.status,
    createdAt: r.createdAt,
  };
  if (r.artifactKey) h.artifactKey = r.artifactKey;
  if (r.error) h.error = r.error;
  if (r.maxAttempts !== undefined) h.maxAttempts = String(r.maxAttempts);
  return h;
}

function hashToRecord(h: Record<string, string>): WidgetRecord | null {
  // Guard against ghost records (created by setStatus after the widget was deleted)
  if (!h.id || !h.prompt || !h.createdAt) return null;
  return {
    id: h.id,
    prompt: h.prompt,
    status: h.status as WidgetStatus,
    createdAt: h.createdAt,
    artifactKey: h.artifactKey,
    error: h.error,
    maxAttempts: h.maxAttempts ? Number(h.maxAttempts) : undefined,
  };
}

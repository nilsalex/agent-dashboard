import { randomUUID } from "node:crypto";

export interface WidgetRecord {
  id: string;
  prompt: string;
  artifactId: string;
  createdAt: string;
}

export interface WidgetArtifact {
  js: string;
  manifest: object;
}

export interface WidgetStore {
  list(): WidgetRecord[];
  create(prompt: string): WidgetRecord;
  get(id: string): WidgetRecord | undefined;
  getArtifact(id: string): WidgetArtifact | undefined;
}

export class InMemoryWidgetStore implements WidgetStore {
  private records = new Map<string, WidgetRecord>();
  private artifact: WidgetArtifact;

  constructor(artifact: WidgetArtifact) {
    this.artifact = artifact;
  }

  list(): WidgetRecord[] {
    return [...this.records.values()];
  }

  create(prompt: string): WidgetRecord {
    const record: WidgetRecord = {
      id: randomUUID(),
      prompt,
      artifactId: "boilerplate",
      createdAt: new Date().toISOString(),
    };
    this.records.set(record.id, record);
    return record;
  }

  get(id: string): WidgetRecord | undefined {
    return this.records.get(id);
  }

  getArtifact(id: string): WidgetArtifact | undefined {
    if (!this.records.has(id)) return undefined;
    return this.artifact;
  }
}

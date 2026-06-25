import { describe, it, expect, beforeEach } from "vitest";
import { InMemoryWidgetStore } from "../src/widgets/widget-store";

describe("InMemoryWidgetStore", () => {
  let store: InMemoryWidgetStore;

  beforeEach(() => {
    store = new InMemoryWidgetStore({
      js: "console.log('widget');",
      manifest: { name: "test-widget", inputs: {}, events: [], capabilities: [] },
    });
  });

  it("create returns a record with id, prompt, artifactId, and createdAt", () => {
    const record = store.create("Show me the weather");
    expect(record.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(record.prompt).toBe("Show me the weather");
    expect(record.artifactId).toBe("boilerplate");
    expect(record.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("list returns all created records", () => {
    store.create("prompt one");
    store.create("prompt two");
    const list = store.list();
    expect(list).toHaveLength(2);
    expect(list.map((r) => r.prompt)).toEqual(["prompt one", "prompt two"]);
  });

  it("get returns a record by id, undefined for unknown", () => {
    const record = store.create("my prompt");
    expect(store.get(record.id)).toEqual(record);
    expect(store.get("nonexistent")).toBeUndefined();
  });

  it("getArtifact returns the pre-baked bytes for any known widget id", () => {
    const record = store.create("any prompt");
    const artifact = store.getArtifact(record.id);
    expect(artifact).toBeDefined();
    expect(artifact!.js).toBe("console.log('widget');");
    expect(artifact!.manifest).toEqual({
      name: "test-widget",
      inputs: {},
      events: [],
      capabilities: [],
    });
  });

  it("getArtifact returns undefined for unknown widget id", () => {
    expect(store.getArtifact("nonexistent")).toBeUndefined();
  });
});

import { describe, it, expect, beforeEach } from "vitest";
import { InMemoryWidgetStore } from "../src/widgets/widget-store";

describe("InMemoryWidgetStore", () => {
  let store: InMemoryWidgetStore;

  const testArtifact = {
    js: "console.log('widget');",
    manifest: { name: "test-widget", inputs: {}, events: [], capabilities: [] },
  };

  beforeEach(() => {
    store = new InMemoryWidgetStore(testArtifact);
  });

  it("create returns a record with id, prompt, status=ready, and createdAt", async () => {
    const record = await store.create("Show me the weather");
    expect(record.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(record.prompt).toBe("Show me the weather");
    expect(record.status).toBe("ready");
    expect(record.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("list returns all created records", async () => {
    await store.create("prompt one");
    await store.create("prompt two");
    const list = await store.list();
    expect(list).toHaveLength(2);
    expect(list.map((r) => r.prompt)).toEqual(["prompt one", "prompt two"]);
  });

  it("get returns a record by id, undefined for unknown", async () => {
    const record = await store.create("my prompt");
    expect(await store.get(record.id)).toEqual(record);
    expect(await store.get("nonexistent")).toBeUndefined();
  });

  it("getArtifact returns artifact for a ready widget", async () => {
    const record = await store.create("any prompt");
    const artifact = await store.getArtifact(record.id);
    expect(artifact).toBeDefined();
    expect(artifact!.js).toBe("console.log('widget');");
  });

  it("getArtifact returns undefined for unknown widget id", async () => {
    expect(await store.getArtifact("nonexistent")).toBeUndefined();
  });

  it("delete removes the record and returns true", async () => {
    const record = await store.create("to delete");
    const result = await store.delete(record.id);
    expect(result).toBe(true);
    expect(await store.get(record.id)).toBeUndefined();
  });

  it("delete returns false for unknown id", async () => {
    const result = await store.delete("nonexistent");
    expect(result).toBe(false);
  });
});

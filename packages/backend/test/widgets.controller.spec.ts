import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { WidgetsModule } from "../src/widgets/widgets.module";
import { InMemoryWidgetStore } from "../src/widgets/widget-store";
import { InMemoryProgressStore } from "../src/widgets/progress-store";

describe("WidgetsController", () => {
  let app: INestApplication;
  const testArtifact = {
    js: "console.log('test widget');",
    manifest: { name: "test", inputs: {}, events: [], capabilities: [] },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WidgetsModule],
    })
      .overrideProvider("ARTIFACT_LOADER")
      .useValue(null)
      .overrideProvider("WIDGET_STORE")
      .useValue(new InMemoryWidgetStore(testArtifact))
      .overrideProvider("PROGRESS_STORE")
      .useValue(new InMemoryProgressStore())
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("POST /api/widgets creates a widget and returns 201 with status=ready", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "Show me the weather in Berlin" })
      .expect(201);

    expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.prompt).toBe("Show me the weather in Berlin");
    expect(res.body.status).toBe("ready");
    expect(res.body.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("POST /api/widgets returns 400 on empty prompt", async () => {
    await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "" })
      .expect(400);
  });

  it("GET /api/widgets returns list including created widgets", async () => {
    await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "another widget" });

    const res = await request(app.getHttpServer())
      .get("/api/widgets")
      .expect(200);

    expect(res.body.length).toBeGreaterThanOrEqual(2);
  });

  it("GET /api/widgets/:id returns the record", async () => {
    const createRes = await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "get by id test" });
    const id = createRes.body.id;

    const res = await request(app.getHttpServer())
      .get(`/api/widgets/${id}`)
      .expect(200);

    expect(res.body.id).toBe(id);
    expect(res.body.status).toBe("ready");
  });

  it("GET /api/widgets/:id returns 404 for unknown id", async () => {
    await request(app.getHttpServer())
      .get("/api/widgets/nonexistent-id")
      .expect(404);
  });

  it("GET /api/widgets/:id.js serves the widget JS for ready widgets", async () => {
    const createRes = await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "js test" });
    const id = createRes.body.id;

    const res = await request(app.getHttpServer())
      .get(`/api/widgets/${id}.js`)
      .expect(200);

    expect(res.headers["content-type"]).toContain("javascript");
    expect(res.text).toBe("console.log('test widget');");
  });

  it("GET /api/widgets/:id.manifest serves manifest JSON", async () => {
    const createRes = await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "manifest test" });
    const id = createRes.body.id;

    const res = await request(app.getHttpServer())
      .get(`/api/widgets/${id}.manifest`)
      .expect(200);

    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.body.name).toBe("test");
  });

  it("GET /api/widgets/unknown.js returns 404", async () => {
    await request(app.getHttpServer())
      .get("/api/widgets/nonexistent-id.js")
      .expect(404);
  });

  it("DELETE /api/widgets/:id deletes the widget and returns 204", async () => {
    const createRes = await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "to be deleted" });
    const id = createRes.body.id;

    await request(app.getHttpServer())
      .delete(`/api/widgets/${id}`)
      .expect(204);

    // Gone from list
    await request(app.getHttpServer())
      .get(`/api/widgets/${id}`)
      .expect(404);
  });

  it("DELETE /api/widgets/:id returns 404 for unknown id", async () => {
    await request(app.getHttpServer())
      .delete("/api/widgets/nonexistent-id")
      .expect(404);
  });

  it("GET /api/widgets/:id/progress returns empty list when no progress exists", async () => {
    const createRes = await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "progress test" });
    const id = createRes.body.id;

    const res = await request(app.getHttpServer())
      .get(`/api/widgets/${id}/progress`)
      .expect(200);

    expect(res.body).toEqual([]);
  });

  it("GET /api/widgets/:id/progress returns 404 for unknown widget", async () => {
    await request(app.getHttpServer())
      .get("/api/widgets/nonexistent-id/progress")
      .expect(404);
  });
});

# End-to-End Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a NestJS backend + React dashboard SPA that lets a user submit a prompt, receive a pre-baked widget artifact, and see it mounted as an `<ai-widget>` in a grid — exercising the full artifact pipeline end-to-end with a stub agent.

**Architecture:** A NestJS backend (`packages/backend`) serves a REST API under `/api` and the built SPA statically. The shell (`packages/shell`) becomes a React SPA with an empty-state hero, a uniform widget grid, and a centered create-widget modal. Widgets mount via the existing Slice 1 contract (`window.AiWidgetBundle.register(host)` → `<ai-widget>`). The backend holds an in-memory store keyed by widget id; all widgets resolve to one pre-baked artifact from `packages/widget-skeleton/dist/`.

**Tech Stack:** NestJS 11, React 19, Vite 8, TypeScript 6, vitest + supertest (backend tests), Playwright (E2E).

---

## File Structure

### New: `packages/backend/`

```
packages/backend/
├─ package.json                      # @agent-dashboard/backend
├─ tsconfig.json
├─ nest-cli.json
├─ src/
│  ├─ main.ts                         # NestFactory bootstrap, serves SPA + API
│  ├─ app.module.ts                   # root module
│  ├─ widgets/
│  │  ├─ widgets.module.ts            # feature module
│  │  ├─ widgets.controller.ts        # 4 endpoints under /api/widgets
│  │  ├─ widget-store.ts              # WidgetStore interface + InMemoryWidgetStore
│  │  ├─ artifact-loader.ts           # loads pre-baked {js, manifest} at startup
│  │  └─ dto/
│  │     └─ create-widget.dto.ts      # { prompt: string }
│  └─ spa/
│     └─ spa.module.ts                # ServeStaticModule for SPA fallback
├─ test/
│  ├─ widget-store.spec.ts            # store unit tests
│  └─ widgets.controller.spec.ts      # controller integration tests (supertest)
└─ vitest.config.ts
```

### Modified: `packages/shell/`

```
packages/shell/
├─ index.html                         # remove static widget.js script tag
├─ vite.config.ts                     # add /api proxy, drop publicDir
├─ package.json                       # add react, react-dom deps
├─ tsconfig.json                      # add DOM types (already has)
├─ src/
│  ├─ main.tsx                        # React root mount (replaces main.ts)
│  ├─ App.tsx                         # top-level layout, owns widget list state
│  ├─ open-meteo-sdk.ts               # unchanged
│  ├─ api.ts                          # typed fetch helpers for /api/widgets
│  ├─ styles.css                     # dashboard layout styles
│  ├─ hooks/
│  │  └─ useWidgets.ts                # fetch list, createWidget
│  └─ components/
│     ├─ Dashboard.tsx                 # empty-state hero or widget grid
│     ├─ WidgetCard.tsx               # fetches + mounts one <ai-widget>
│     └─ CreateWidgetModal.tsx        # centered modal (textarea + Create)
```

### Modified: root

```
├─ package.json                       # add dev, build:backend, build:all scripts
├─ playwright.config.ts               # add dashboard webServer (backend prod)
```

### Unchanged

- `packages/runtime/` — no changes
- `packages/widget-skeleton/` — no changes (source of pre-baked artifact)
- `packages/qc/` — no changes
- `e2e/harness.html`, `e2e/harness-entry.ts`, `e2e/mock-sdk.ts`, `e2e/widget.spec.ts` — unchanged
- `vite.harness.config.ts` — unchanged

---

## Task 1: Scaffold `packages/backend` package

**Files:**
- Create: `packages/backend/package.json`
- Create: `packages/backend/tsconfig.json`
- Create: `packages/backend/nest-cli.json`
- Create: `packages/backend/src/main.ts`
- Create: `packages/backend/src/app.module.ts`
- Create: `packages/backend/vitest.config.ts`

- [ ] **Step 1: Create `packages/backend/package.json`**

```json
{
  "name": "@agent-dashboard/backend",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "nest start --watch",
    "start": "nest start",
    "build": "nest build",
    "test": "vitest run"
  },
  "dependencies": {
    "@nestjs/common": "11.1.27",
    "@nestjs/core": "11.1.27",
    "@nestjs/platform-express": "11.1.27",
    "@nestjs/serve-static": "5.0.2",
    "reflect-metadata": "0.2.2",
    "rxjs": "7.8.2"
  },
  "devDependencies": {
    "@nestjs/cli": "11.0.23",
    "@nestjs/testing": "11.1.27",
    "@types/express": "5.0.2",
    "@types/supertest": "6.0.3",
    "@vitejs/plugin-react": "6.0.2",
    "supertest": "7.1.1",
    "typescript": "6.0.3",
    "vitest": "3.2.4"
  }
}
```

- [ ] **Step 2: Create `packages/backend/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "module": "CommonJS",
    "moduleResolution": "Node",
    "target": "ES2022",
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "outDir": "./dist",
    "noEmit": false,
    "types": ["node"]
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Create `packages/backend/nest-cli.json`**

```json
{
  "$schema": "https://json.schemastore.org/nest-cli",
  "collection": "@nestjs/schematics",
  "sourceRoot": "src",
  "compilerOptions": {
    "deleteOutDir": true
  }
}
```

- [ ] **Step 4: Create `packages/backend/src/main.ts`**

```ts
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix("api", {
    exclude: [{ path: "", method: 0 }],
  });
  await app.listen(3001);
  console.log("Backend running on http://localhost:3001");
}
bootstrap();
```

> **Note:** The `setGlobalPrefix("api")` applies `/api` to all controller routes. The SPA static serving (added in Task 6) bypasses the prefix via `ServeStaticModule`, which serves non-`/api` paths directly.

- [ ] **Step 5: Create `packages/backend/src/app.module.ts`**

```ts
import { Module } from "@nestjs/common";
import { WidgetsModule } from "./widgets/widgets.module";

@Module({
  imports: [WidgetsModule],
})
export class AppModule {}
```

- [ ] **Step 6: Create `packages/backend/vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
  },
});
```

- [ ] **Step 7: Run `pnpm install` to link the new workspace**

Run: `pnpm install`
Expected: workspace links `@agent-dashboard/backend`, dependencies installed.

- [ ] **Step 8: Verify the backend starts**

Run: `pnpm --filter @agent-dashboard/backend start`
Expected: "Backend running on http://localhost:3001" printed; Ctrl+C to stop.

> If it errors on missing `reflect-metadata` or decorator support, ensure `experimentalDecorators` and `emitDecoratorMetadata` are `true` in `tsconfig.json` (they are, per Step 2).

- [ ] **Step 9: Commit**

```bash
git add packages/backend/package.json packages/backend/tsconfig.json packages/backend/nest-cli.json packages/backend/src/main.ts packages/backend/src/app.module.ts packages/backend/vitest.config.ts pnpm-lock.yaml
git commit -m "chore(backend): scaffold @agent-dashboard/backend NestJS package"
```

---

## Task 2: WidgetStore interface + InMemoryWidgetStore (TDD)

**Files:**
- Create: `packages/backend/src/widgets/widget-store.ts`
- Create: `packages/backend/src/widgets/widgets.module.ts`
- Create: `packages/backend/src/widgets/artifact-loader.ts`
- Test: `packages/backend/test/widget-store.spec.ts`

- [ ] **Step 1: Write the failing test**

Create `packages/backend/test/widget-store.spec.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: FAIL with "Cannot find module '../src/widgets/widget-store'"

- [ ] **Step 3: Write the implementation**

Create `packages/backend/src/widgets/widget-store.ts`:

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS (5 tests)

- [ ] **Step 5: Create the artifact loader**

Create `packages/backend/src/widgets/artifact-loader.ts`:

```ts
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { WidgetArtifact } from "./widget-store";

const __dirname = dirname(fileURLToPath(import.meta.url));

export async function loadPrebakedArtifact(): Promise<WidgetArtifact> {
  const widgetDistDir = resolve(__dirname, "../../../widget-skeleton/dist");
  const jsPath = resolve(widgetDistDir, "widget.js");
  const manifestPath = resolve(widgetDistDir, "manifest.json");

  try {
    const [js, manifestText] = await Promise.all([
      readFile(jsPath, "utf-8"),
      readFile(manifestPath, "utf-8"),
    ]);
    const manifest = JSON.parse(manifestText);
    return { js, manifest };
  } catch {
    throw new Error(
      `Pre-baked artifact not found at ${widgetDistDir}. Run \`pnpm build:widget\` first.`
    );
  }
}
```

- [ ] **Step 6: Create the widgets module**

Create `packages/backend/src/widgets/widgets.module.ts`:

```ts
import { Module } from "@nestjs/common";
import { WidgetsController } from "./widgets.controller";
import { InMemoryWidgetStore, WidgetStore } from "./widget-store";
import { loadPrebakedArtifact } from "./artifact-loader";

@Module({
  controllers: [WidgetsController],
  providers: [
    {
      provide: WidgetStore,
      useFactory: async () => {
        const artifact = await loadPrebakedArtifact();
        return new InMemoryWidgetStore(artifact);
      },
    },
  ],
})
export class WidgetsModule {}
```

- [ ] **Step 7: Commit**

```bash
git add packages/backend/src/widgets/ packages/backend/test/widget-store.spec.ts
git commit -m "feat(backend): WidgetStore interface, InMemoryWidgetStore, artifact loader"
```

---

## Task 3: Widgets controller (TDD)

**Files:**
- Create: `packages/backend/src/widgets/widgets.controller.ts`
- Create: `packages/backend/src/widgets/dto/create-widget.dto.ts`
- Test: `packages/backend/test/widgets.controller.spec.ts`

- [ ] **Step 1: Write the failing test**

Create `packages/backend/test/widgets.controller.spec.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { WidgetsModule } from "../src/widgets/widgets.module";
import { WidgetStore, InMemoryWidgetStore } from "../src/widgets/widget-store";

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
      .overrideProvider(WidgetStore)
      .useValue(new InMemoryWidgetStore(testArtifact))
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("POST /api/widgets creates a widget and returns 201", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/widgets")
      .send({ prompt: "Show me the weather in Berlin" })
      .expect(201);

    expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.prompt).toBe("Show me the weather in Berlin");
    expect(res.body.artifactId).toBe("boilerplate");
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

    expect(res.body).toHaveLength(2);
    expect(res.body[1].prompt).toBe("another widget");
  });

  it("GET /api/widgets/:id.js serves the widget JS", async () => {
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: FAIL — `WidgetsController` not found, `WidgetsModule` doesn't export a controller yet.

- [ ] **Step 3: Create the DTO**

Create `packages/backend/src/widgets/dto/create-widget.dto.ts`:

```ts
export class CreateWidgetDto {
  prompt!: string;
}
```

- [ ] **Step 4: Write the controller**

Create `packages/backend/src/widgets/widgets.controller.ts`:

```ts
import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  NotFoundException,
  BadRequestException,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import { WidgetStore, WidgetRecord } from "./widget-store";
import { CreateWidgetDto } from "./dto/create-widget.dto";

@Controller("widgets")
export class WidgetsController {
  constructor(private readonly store: WidgetStore) {}

  @Get()
  list(): WidgetRecord[] {
    return this.store.list();
  }

  @Post()
  create(@Body() dto: CreateWidgetDto): WidgetRecord {
    if (!dto.prompt || dto.prompt.trim().length === 0) {
      throw new BadRequestException("prompt is required");
    }
    return this.store.create(dto.prompt);
  }

  @Get(":id.js")
  getJs(@Param("id") id: string, @Res() res: Response): void {
    const artifact = this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    res.setHeader("Content-Type", "application/javascript");
    res.send(artifact.js);
  }

  @Get(":id.manifest")
  getManifest(@Param("id") id: string): object {
    const artifact = this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    return artifact.manifest;
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS (6 tests)

- [ ] **Step 6: Commit**

```bash
git add packages/backend/src/widgets/ packages/backend/test/widgets.controller.spec.ts
git commit -m "feat(backend): widgets controller with 4 /api/widgets endpoints"
```

---

## Task 4: Static SPA serving (production mode)

**Files:**
- Create: `packages/backend/src/spa/spa.module.ts`
- Modify: `packages/backend/src/app.module.ts`

- [ ] **Step 1: Create the SPA module**

Create `packages/backend/src/spa/spa.module.ts`:

```ts
import { Module } from "@nestjs/common";
import { ServeStaticModule } from "@nestjs/serve-static";
import { join } from "node:path";

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, "../../shell/dist"),
      exclude: ["/api/(.*)"],
    }),
  ],
})
export class SpaModule {}
```

- [ ] **Step 2: Wire SpaModule into AppModule**

Replace `packages/backend/src/app.module.ts`:

```ts
import { Module } from "@nestjs/common";
import { WidgetsModule } from "./widgets/widgets.module";
import { SpaModule } from "./spa/spa.module";

@Module({
  imports: [SpaModule, WidgetsModule],
})
export class AppModule {}
```

> `ServeStaticModule` is listed first so non-`/api` routes fall through to the SPA. The `exclude` regex ensures `/api/*` requests are never intercepted by the static handler.

- [ ] **Step 3: Verify the backend still starts**

Run: `pnpm --filter @agent-dashboard/backend start`
Expected: "Backend running on http://localhost:3001" — no errors about missing shell/dist yet (ServeStaticModule tolerates a missing directory at boot; it just 404s the routes). Ctrl+C.

- [ ] **Step 4: Verify backend tests still pass**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS (6 tests) — the SPA module doesn't interfere with /api routes.

- [ ] **Step 5: Commit**

```bash
git add packages/backend/src/spa/ packages/backend/src/app.module.ts
git commit -m "feat(backend): serve built SPA statically with /api exclusion"
```

---

## Task 5: Shell — React SPA foundation (App + useWidgets + API helpers)

**Files:**
- Modify: `packages/shell/package.json`
- Modify: `packages/shell/index.html`
- Modify: `packages/shell/vite.config.ts`
- Create: `packages/shell/src/main.tsx`
- Create: `packages/shell/src/App.tsx`
- Create: `packages/shell/src/api.ts`
- Create: `packages/shell/src/hooks/useWidgets.ts`
- Create: `packages/shell/src/styles.css`
- Delete: `packages/shell/src/main.ts`

- [ ] **Step 1: Add react + react-dom to shell deps**

Replace `packages/shell/package.json`:

```json
{
  "name": "@agent-dashboard/shell",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build"
  },
  "dependencies": {
    "@agent-dashboard/runtime": "workspace:*",
    "react": "19.2.7",
    "react-dom": "19.2.7"
  },
  "devDependencies": {
    "@types/react": "19.2.7",
    "@types/react-dom": "19.2.3",
    "@vitejs/plugin-react": "6.0.2",
    "vite": "8.0.16"
  }
}
```

- [ ] **Step 2: Update `packages/shell/vite.config.ts` (add /api proxy, drop publicDir)**

Replace `packages/shell/vite.config.ts`:

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
});
```

- [ ] **Step 3: Update `packages/shell/index.html` (remove static widget.js)**

Replace `packages/shell/index.html`:

```html
<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Agent Dashboard</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 4: Create `packages/shell/src/api.ts`**

```ts
export interface WidgetRecord {
  id: string;
  prompt: string;
  artifactId: string;
  createdAt: string;
}

const API_BASE = "/api";

export async function listWidgets(): Promise<WidgetRecord[]> {
  const res = await fetch(`${API_BASE}/widgets`);
  if (!res.ok) throw new Error(`listWidgets: ${res.status}`);
  return res.json();
}

export async function createWidget(prompt: string): Promise<WidgetRecord> {
  const res = await fetch(`${API_BASE}/widgets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  if (!res.ok) throw new Error(`createWidget: ${res.status}`);
  return res.json();
}

export function widgetJsUrl(id: string): string {
  return `${API_BASE}/widgets/${id}.js`;
}
```

- [ ] **Step 5: Create `packages/shell/src/hooks/useWidgets.ts`**

```ts
import { useState, useEffect, useCallback } from "react";
import { listWidgets, createWidget, type WidgetRecord } from "../api";

export function useWidgets() {
  const [widgets, setWidgets] = useState<WidgetRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listWidgets()
      .then(setWidgets)
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const addWidget = useCallback(async (prompt: string) => {
    const record = await createWidget(prompt);
    setWidgets((prev) => [...prev, record]);
    return record;
  }, []);

  return { widgets, loading, error, addWidget };
}
```

- [ ] **Step 6: Create `packages/shell/src/styles.css`**

```css
:root {
  --bg: #0f0f17;
  --surface: #1e1e2e;
  --border: #313244;
  --text: #cdd6f4;
  --text-muted: #6c7086;
  --accent: #6366f1;
  --accent-2: #8b5cf6;
}

* {
  margin: 0;
  box-sizing: border-box;
}

body {
  font-family: system-ui, -apple-system, sans-serif;
  background: var(--bg);
  color: var(--text);
}

.app {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 24px;
  border-bottom: 1px solid var(--border);
}

.header h1 {
  font-size: 18px;
  font-weight: 600;
}

.btn-primary {
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  color: white;
  border: none;
  padding: 8px 16px;
  border-radius: 8px;
  font-size: 14px;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
}

.btn-primary:hover {
  opacity: 0.9;
}

.btn-primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-secondary {
  background: transparent;
  color: var(--text);
  border: 1px solid var(--border);
  padding: 8px 16px;
  border-radius: 8px;
  font-size: 14px;
  cursor: pointer;
}

.btn-secondary:hover {
  border-color: var(--text-muted);
}

.dashboard {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.empty-state {
  text-align: center;
}

.empty-state .hero-icon {
  width: 72px;
  height: 72px;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 32px;
  margin: 0 auto 16px;
  cursor: pointer;
  border: none;
}

.empty-state h2 {
  font-size: 18px;
  font-weight: 600;
  margin-bottom: 4px;
}

.empty-state p {
  font-size: 14px;
  color: var(--text-muted);
}

.widget-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 16px;
  width: 100%;
  max-width: 900px;
}

.widget-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
  min-height: 200px;
}

.widget-card ai-widget {
  display: block;
}

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}

.modal {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 24px;
  width: 420px;
  max-width: 90vw;
}

.modal h2 {
  font-size: 18px;
  font-weight: 600;
  margin-bottom: 4px;
}

.modal .subtitle {
  font-size: 13px;
  color: var(--text-muted);
  margin-bottom: 16px;
}

.modal textarea {
  width: 100%;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  font-size: 14px;
  font-family: inherit;
  resize: none;
  min-height: 80px;
}

.modal textarea:focus {
  outline: none;
  border-color: var(--accent);
}

.modal-error {
  color: #f38ba8;
  font-size: 13px;
  margin-top: 8px;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}

.spinner {
  display: inline-block;
  width: 16px;
  height: 16px;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: white;
  border-radius: 50%;
  animation: spin 0.6s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
```

- [ ] **Step 7: Create `packages/shell/src/main.tsx`**

```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("root")!;
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>
);
```

- [ ] **Step 8: Create `packages/shell/src/App.tsx`**

```tsx
import { useState } from "react";
import { useWidgets } from "./hooks/useWidgets";
import { Dashboard } from "./components/Dashboard";
import { CreateWidgetModal } from "./components/CreateWidgetModal";

export function App() {
  const { widgets, loading, addWidget } = useWidgets();
  const [modalOpen, setModalOpen] = useState(false);

  return (
    <div className="app">
      {widgets.length > 0 && (
        <header className="header">
          <h1>My Dashboard</h1>
          <button className="btn-primary" onClick={() => setModalOpen(true)}>
            ✨ New widget
          </button>
        </header>
      )}
      <Dashboard
        widgets={widgets}
        loading={loading}
        onAddWidget={() => setModalOpen(true)}
      />
      {modalOpen && (
        <CreateWidgetModal
          onClose={() => setModalOpen(false)}
          onCreate={async (prompt) => {
            await addWidget(prompt);
            setModalOpen(false);
          }}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 9: Delete old `packages/shell/src/main.ts`**

```bash
rm packages/shell/src/main.ts
```

- [ ] **Step 10: Run `pnpm install` to link new react deps**

Run: `pnpm install`
Expected: react + react-dom installed for shell.

- [ ] **Step 11: Verify the shell compiles (typecheck)**

Run: `pnpm --filter @agent-dashboard/shell exec tsc --noEmit`
Expected: No type errors.

> **Note:** `Dashboard` and `CreateWidgetModal` components don't exist yet — the typecheck will fail with "Cannot find module './components/Dashboard'". That's expected; the next two tasks create them. Proceed to Task 6.

- [ ] **Step 12: Commit (will not pass typecheck yet — that's fine, components come next)**

```bash
git add packages/shell/
git commit -m "feat(shell): React SPA foundation — App, useWidgets, API helpers, styles"
```

---

## Task 6: Shell — Dashboard + WidgetCard components

**Files:**
- Create: `packages/shell/src/components/Dashboard.tsx`
- Create: `packages/shell/src/components/WidgetCard.tsx`

- [ ] **Step 1: Create `packages/shell/src/components/WidgetCard.tsx`**

```tsx
import { useEffect, useRef } from "react";
import { widgetJsUrl, type WidgetRecord } from "../api";
import { createOpenMeteoSdk } from "../open-meteo-sdk";

declare global {
  interface Window {
    AiWidgetBundle?: { register: (host: unknown) => void };
  }
}

const sdk = createOpenMeteoSdk();

export function WidgetCard({ widget }: { widget: WidgetRecord }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let el: HTMLElement | null = null;

    const script = document.createElement("script");
    script.src = widgetJsUrl(widget.id);

    script.onload = () => {
      if (!window.AiWidgetBundle) return;
      window.AiWidgetBundle.register(sdk);
      el = document.createElement("ai-widget");
      container.appendChild(el);
    };

    container.appendChild(script);

    return () => {
      if (el) container.removeChild(el);
      if (script.parentNode) script.parentNode.removeChild(script);
    };
  }, [widget.id]);

  return <div className="widget-card" ref={containerRef} />;
}
```

- [ ] **Step 2: Create `packages/shell/src/components/Dashboard.tsx`**

```tsx
import { WidgetCard } from "./WidgetCard";
import type { WidgetRecord } from "../api";

interface DashboardProps {
  widgets: WidgetRecord[];
  loading: boolean;
  onAddWidget: () => void;
}

export function Dashboard({ widgets, loading, onAddWidget }: DashboardProps) {
  if (loading) {
    return (
      <main className="dashboard">
        <p className="empty-state">Loading…</p>
      </main>
    );
  }

  if (widgets.length === 0) {
    return (
      <main className="dashboard">
        <div className="empty-state">
          <button className="hero-icon" onClick={onAddWidget} aria-label="Add your first widget">
            ✨
          </button>
          <h2>Add your first widget</h2>
          <p>Describe what you want to see</p>
        </div>
      </main>
    );
  }

  return (
    <main className="dashboard">
      <div className="widget-grid">
        {widgets.map((w) => (
          <WidgetCard key={w.id} widget={w} />
        ))}
      </div>
    </main>
  );
}
```

- [ ] **Step 3: Verify typecheck passes**

Run: `pnpm --filter @agent-dashboard/shell exec tsc --noEmit`
Expected: No errors (all imports resolve now).

- [ ] **Step 4: Commit**

```bash
git add packages/shell/src/components/
git commit -m "feat(shell): Dashboard with empty-state hero and widget grid"
```

---

## Task 7: Shell — CreateWidgetModal component

**Files:**
- Create: `packages/shell/src/components/CreateWidgetModal.tsx`

- [ ] **Step 1: Create `packages/shell/src/components/CreateWidgetModal.tsx`**

```tsx
import { useState } from "react";

interface CreateWidgetModalProps {
  onClose: () => void;
  onCreate: (prompt: string) => Promise<void>;
}

export function CreateWidgetModal({ onClose, onCreate }: CreateWidgetModalProps) {
  const [prompt, setPrompt] = useState("");
  const [status, setStatus] = useState<"idle" | "creating" | "error">("idle");
  const [error, setError] = useState("");

  const handleSubmit = async () => {
    if (!prompt.trim()) return;
    setStatus("creating");
    try {
      await onCreate(prompt);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setStatus("error");
    }
  };

  const creating = status === "creating";

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && !creating && onClose()}>
      <div className="modal">
        <h2>New widget</h2>
        <p className="subtitle">Describe what you want to see on your dashboard.</p>
        <textarea
          placeholder="e.g. Show me the weather in Berlin"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          disabled={creating}
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleSubmit();
          }}
        />
        {status === "error" && <div className="modal-error">{error}</div>}
        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose} disabled={creating}>
            Cancel
          </button>
          <button
            className="btn-primary"
            onClick={handleSubmit}
            disabled={creating || !prompt.trim()}
          >
            {creating ? (
              <>
                <span className="spinner" /> Creating…
              </>
            ) : (
              "✨ Create"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Verify typecheck passes**

Run: `pnpm --filter @agent-dashboard/shell exec tsc --noEmit`
Expected: No errors.

- [ ] **Step 3: Commit**

```bash
git add packages/shell/src/components/CreateWidgetModal.tsx
git commit -m "feat(shell): centered create-widget modal with loading/error states"
```

---

## Task 8: Root package.json scripts

**Files:**
- Modify: `package.json` (root)

- [ ] **Step 1: Update root `package.json` scripts**

Replace the `scripts` section and add `concurrently` to devDependencies:

```json
{
  "name": "agent-dashboard",
  "private": true,
  "type": "module",
  "scripts": {
    "build:widget": "pnpm --filter @agent-dashboard/widget-skeleton build",
    "dev:shell": "pnpm --filter @agent-dashboard/shell dev",
    "dev:backend": "pnpm --filter @agent-dashboard/backend dev",
    "build:backend": "pnpm --filter @agent-dashboard/backend build",
    "build:all": "pnpm build:widget && pnpm --filter @agent-dashboard/shell build && pnpm build:backend",
    "dev": "pnpm build:widget && concurrently \"pnpm dev:shell\" \"pnpm dev:backend\"",
    "test:qc": "pnpm --filter @agent-dashboard/qc test",
    "test:e2e": "playwright test",
    "test": "pnpm test:qc && pnpm test:e2e"
  },
  "devDependencies": {
    "@playwright/test": "1.61.0",
    "@vitejs/plugin-react": "6.0.2",
    "concurrently": "9.2.0",
    "typescript": "6.0.3",
    "vite": "8.0.16"
  }
}
```

- [ ] **Step 2: Run `pnpm install`**

Run: `pnpm install`
Expected: `concurrently` installed.

- [ ] **Step 3: Verify dev mode starts both servers**

Run: `pnpm dev`
Expected: Both Vite (port 5173) and NestJS (port 3001) start. Open `http://localhost:5173` — empty-state hero should render. Ctrl+C.

> **Note:** If the backend fails with "Pre-baked artifact not found", run `pnpm build:widget` first (the `dev` script does this, but verify it completed).

- [ ] **Step 4: Commit**

```bash
git add package.json pnpm-lock.yaml
git commit -m "chore: add dev, build:all, build:backend workspace scripts"
```

---

## Task 9: Playwright dashboard E2E spec

**Files:**
- Modify: `playwright.config.ts`
- Create: `e2e/dashboard.spec.ts`

- [ ] **Step 1: Update Playwright config with a second webServer for the dashboard**

Replace `playwright.config.ts`:

```ts
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  use: {
    ...devices["Desktop Chrome"],
  },
  webServers: [
    {
      command: "pnpm exec vite --config vite.harness.config.ts",
      url: "http://localhost:5180/e2e/harness.html",
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: "pnpm build:widget && pnpm build:all && pnpm --filter @agent-dashboard/backend start",
      url: "http://localhost:3001/api/widgets",
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
  projects: [
    {
      name: "harness",
      testMatch: "widget.spec.ts",
      use: { baseURL: "http://localhost:5180" },
    },
    {
      name: "dashboard",
      testMatch: "dashboard.spec.ts",
      use: { baseURL: "http://localhost:3001" },
    },
  ],
});
```

> **Note:** The dashboard webServer builds everything (widget + shell + backend) then starts the backend in production mode, which serves the SPA statically at `/` and the API at `/api`. The `dashboard` project points Playwright at port 3001. The `harness` project is unchanged, pointing at port 5180.

- [ ] **Step 2: Create `e2e/dashboard.spec.ts`**

```ts
import { test, expect } from "@playwright/test";

test.describe("dashboard end-to-end", () => {
  test("empty state shows hero, clicking opens modal", async ({ page }) => {
    await page.goto("/");

    // Empty state hero is visible
    await expect(page.locator(".empty-state h2")).toHaveText("Add your first widget");

    // Click the hero icon → modal opens
    await page.locator(".hero-icon").click();
    await expect(page.locator(".modal")).toBeVisible();
    await expect(page.locator(".modal textarea")).toBeVisible();
  });

  test("submitting a prompt creates a widget in the grid", async ({ page }) => {
    await page.goto("/");

    // Open modal via hero
    await page.locator(".hero-icon").click();

    // Type a prompt and submit
    await page.locator(".modal textarea").fill("Show me the weather in Berlin");
    await page.locator(".modal .btn-primary").click();

    // Modal closes
    await expect(page.locator(".modal")).toHaveCount(0);

    // Header appears (we're no longer in empty state)
    await expect(page.locator(".header h1")).toHaveText("My Dashboard");

    // A widget card with an <ai-widget> appears in the grid
    const widget = page.locator("ai-widget").first();
    await expect(widget).toBeAttached({ timeout: 10_000 });

    // The widget's shadow DOM renders non-empty content
    const cardVisible = await widget.evaluate((el) => {
      const root = el.shadowRoot;
      return root !== null && root.children.length > 0;
    });
    expect(cardVisible).toBe(true);
  });

  test("adding a second widget shows both in the grid", async ({ page }) => {
    await page.goto("/");

    // First widget
    await page.locator(".hero-icon").click();
    await page.locator(".modal textarea").fill("Weather widget");
    await page.locator(".modal .btn-primary").click();
    await expect(page.locator("ai-widget")).toHaveCount(1);

    // Second widget via header button
    await page.locator(".header .btn-primary").click();
    await page.locator(".modal textarea").fill("Stocks widget");
    await page.locator(".modal .btn-primary").click();

    await expect(page.locator("ai-widget")).toHaveCount(2);
  });

  test("empty prompt does not submit (button disabled)", async ({ page }) => {
    await page.goto("/");
    await page.locator(".hero-icon").click();
    await expect(page.locator(".modal .btn-primary")).toBeDisabled();
  });
});
```

- [ ] **Step 3: Run the dashboard E2E test**

Run: `pnpm test:e2e -- --project=dashboard`
Expected: All 4 dashboard tests pass. (The first run will build everything — allow up to 2 minutes.)

> If a test fails because the widget's shadow DOM isn't ready in time, increase the timeout on the `toBeAttached` assertion. The widget bundle is fetched via `<script src>` and needs to load + execute before `<ai-widget>` is created.

- [ ] **Step 4: Run the harness E2E tests (verify no regression)**

Run: `pnpm test:e2e -- --project=harness`
Expected: All 5 existing harness tests pass (unchanged).

- [ ] **Step 5: Run the full E2E suite**

Run: `pnpm test:e2e`
Expected: All tests pass (harness + dashboard).

- [ ] **Step 6: Commit**

```bash
git add playwright.config.ts e2e/dashboard.spec.ts
git commit -m "test(e2e): dashboard end-to-end spec — prompt → widget appears in grid"
```

---

## Task 10: Full verification

- [ ] **Step 1: Run static QC**

Run: `pnpm test:qc`
Expected: Exit 0, no output (Widget.tsx unchanged, still clean).

- [ ] **Step 2: Run backend unit + integration tests**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: All 11 tests pass (5 store + 6 controller).

- [ ] **Step 3: Run full E2E**

Run: `pnpm test:e2e`
Expected: All tests pass (5 harness + 4 dashboard).

- [ ] **Step 4: Run the unified test gate**

Run: `pnpm test`
Expected: `test:qc` passes, then `test:e2e` passes.

- [ ] **Step 5: Manual smoke test in dev mode**

Run: `pnpm dev`
Expected:
1. Open `http://localhost:5173` — empty-state hero renders.
2. Click the ✨ hero — modal opens.
3. Type "Show me the weather in Berlin" — Create button enables.
4. Click Create — modal closes, weather widget appears in grid.
5. Click "✨ New widget" in header — modal opens again.
6. Type another prompt, Create — second widget appears.
7. Both widgets render weather data (Berlin temperature visible).

- [ ] **Step 6: Commit any remaining changes**

```bash
git add -A
git status
```

If clean, done. If there are uncommitted changes (e.g., lockfile updates), commit them:

```bash
git commit -m "chore: final lockfile/state for end-to-end dashboard slice"
```

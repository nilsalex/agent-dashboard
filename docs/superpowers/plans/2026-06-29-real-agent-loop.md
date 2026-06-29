# Real Agent Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the stub agent with a real loop: a user prompt causes `pi` to write `Widget.tsx`, Vite builds it, the artifact is stored in Garage (S3-compatible), and the dashboard polls for completion and mounts the widget.

**Architecture:** Valkey (Redis-compatible) is the job queue and widget record store. The backend enqueues jobs; a new `packages/orchestrator` NestJS app dequeues them and dispatches k8s Jobs in the `agent-jobs` namespace. Each Job runs a dedicated agent image (`packages/agent`) that runs `pi --mode json`, builds the artifact, and uploads it to Garage. The orchestrator watches Jobs and updates Valkey records. The backend proxies artifacts from Garage. The shell polls widget status and mounts on `ready`.

**Tech Stack:** NestJS 11, `ioredis` (Valkey client), `@aws-sdk/client-s3` (Garage S3 API), `@kubernetes/client-node`, Valkey Helm chart, Garage Helm chart (from git), `@earendil-works/pi-coding-agent`, Vite 8, React 19, TypeScript 6, vitest + supertest.

---

## File Structure

### New files

```
packages/agent/
├── Dockerfile
├── entrypoint.sh
├── upload.mjs
└── model.json                        # pi provider config (env var interpolation)

packages/orchestrator/
├── package.json                      # @agent-dashboard/orchestrator
├── tsconfig.json
├── nest-cli.json
├── src/
│   ├── main.ts
│   ├── app.module.ts
│   ├── store/
│   │   ├── store.module.ts
│   │   └── widget-store.ts           # Valkey read/write for WidgetRecord
│   ├── queue/
│   │   ├── queue.module.ts
│   │   └── queue.consumer.ts         # BLPOP loop → dispatch
│   └── jobs/
│       ├── jobs.module.ts
│       ├── job-dispatcher.ts         # creates k8s Job
│       └── job-watcher.ts            # watches Job → updates Valkey
└── test/
    └── job-dispatcher.spec.ts

k8s/
├── agent-llm-credentials.secret.yaml.template   # committed template
├── orchestrator-deployment.yaml
└── orchestrator-rbac.yaml
```

### Modified files

```
packages/backend/src/widgets/
├── widget-store.ts                   # add ValkeyWidgetStore, update WidgetRecord type
├── widgets.module.ts                 # wire ValkeyWidgetStore + GarageArtifactLoader
├── widgets.controller.ts             # add GET :id endpoint; artifact endpoints check status=ready
├── artifact-loader.ts                # replace file-based loader with GarageArtifactLoader
└── dto/create-widget.dto.ts          # unchanged

packages/backend/package.json         # add ioredis, @aws-sdk/client-s3
packages/backend/test/
├── widget-store.spec.ts              # update for ValkeyWidgetStore (mock ioredis)
└── widgets.controller.spec.ts        # update for new WidgetRecord shape + new endpoint

packages/shell/src/
├── api.ts                            # update WidgetRecord type, add getWidget(id)
└── components/WidgetCard.tsx         # add status polling, spinner, error state

Dockerfile                            # add orchestrator build step
scripts/
├── cluster-up.sh                     # add Helm installs, Garage init, secrets, orchestrator
├── cluster-update.sh                 # add agent image rebuild
└── image-build.sh                    # add agent-dashboard-agent:dev build + load

.gitignore                            # add k8s/*.secret.yaml
```

---

## Task 1: `packages/agent` — Dockerfile, entrypoint, upload script

**Files:**
- Create: `packages/agent/Dockerfile`
- Create: `packages/agent/entrypoint.sh`
- Create: `packages/agent/upload.mjs`
- Create: `packages/agent/model.json`

- [ ] **Step 1: Verify pi model.json config path**

Run pi locally to check where it reads provider config from:

```bash
nix shell nixpkgs#nodejs -c npm install -g --ignore-scripts @earendil-works/pi-coding-agent 2>/dev/null || true
cat ~/.pi/agent/settings.json 2>/dev/null || echo "no settings file yet"
ls ~/.pi/agent/ 2>/dev/null || echo "no ~/.pi/agent dir yet"
```

Expected: either confirms `~/.pi/agent/model.json` exists or shows the directory structure. If no config exists yet, check the pi docs page for settings:

```bash
curl -s https://pi.dev/docs/latest/settings | grep -A5 -i "model\|provider\|baseUrl" | head -40
```

Use the confirmed path in the Dockerfile. The plan assumes `~/.pi/agent/model.json` — adjust if different.

- [ ] **Step 2: Create `packages/agent/model.json`**

```json
{
  "providers": {
    "anthropic": {
      "baseUrl": "${PI_PROVIDER_BASE_URL}",
      "apiKey": "${PI_PROVIDER_API_KEY}"
    }
  },
  "model": "anthropic/claude-sonnet-4-6"
}
```

> **Note:** Verify the exact model name string against pi docs if `anthropic/claude-sonnet-4-6` doesn't work. The pi settings page at https://pi.dev/docs/latest/settings documents the model format.

- [ ] **Step 3: Create `packages/agent/upload.mjs`**

```js
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const {
  GARAGE_ENDPOINT,
  GARAGE_ACCESS_KEY_ID,
  GARAGE_SECRET_ACCESS_KEY,
  GARAGE_BUCKET,
  WIDGET_ID,
} = process.env;

for (const v of ["GARAGE_ENDPOINT","GARAGE_ACCESS_KEY_ID","GARAGE_SECRET_ACCESS_KEY","GARAGE_BUCKET","WIDGET_ID"]) {
  if (!process.env[v]) { console.error(`Missing env var: ${v}`); process.exit(1); }
}

const client = new S3Client({
  endpoint: GARAGE_ENDPOINT,
  region: "garage",
  credentials: {
    accessKeyId: GARAGE_ACCESS_KEY_ID,
    secretAccessKey: GARAGE_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true,
});

const distDir = resolve("/workspace/dist");

async function upload(localFile, key) {
  const body = await readFile(resolve(distDir, localFile));
  const contentType = localFile.endsWith(".js")
    ? "application/javascript"
    : "application/json";
  await client.send(new PutObjectCommand({
    Bucket: GARAGE_BUCKET,
    Key: key,
    Body: body,
    ContentType: contentType,
  }));
  console.log(`Uploaded ${key}`);
}

await upload("widget.js",      `widgets/${WIDGET_ID}/widget.js`);
await upload("manifest.json",  `widgets/${WIDGET_ID}/manifest.json`);
console.log("Upload complete.");
```

- [ ] **Step 4: Create `packages/agent/entrypoint.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

echo "==> Copying skeleton to fresh workspace"
cp -r /skeleton /workspace
cd /workspace

echo "==> Writing AGENTS.md"
cat > AGENTS.md << 'AGENTSEOF'
You are a widget-writing agent. Your ONLY task is to write a single file: src/Widget.tsx

Rules:
- Write ONLY src/Widget.tsx — do not create, edit, or delete any other file
- Widget.tsx must export a default React component:
    export default function Widget({ host }: { host: HostSDK }) { ... }
- Use ONLY the `host` SDK for data (e.g. host.weather.getCurrent(...)) — no raw fetch,
  localStorage, window, document, or any other browser globals
- Use shadcn/ui components from @/components/ui/* for UI elements
- Use Tailwind classes for styling — no inline styles, no CSS modules
- Never use createPortal or document.body — overlays work automatically via shadcn

The prompt below describes what the widget should display.
AGENTSEOF

echo "==> Running pi agent"
pi --mode json "$PROMPT" 2>&1 | tee /tmp/pi-output.jsonl
PI_EXIT=${PIPESTATUS[0]}

if [ "$PI_EXIT" -ne 0 ]; then
  echo "ERROR: pi exited with code $PI_EXIT" >&2
  exit "$PI_EXIT"
fi

echo "==> Verifying Widget.tsx was written"
if [ ! -f src/Widget.tsx ]; then
  echo "ERROR: pi did not write src/Widget.tsx" >&2
  exit 1
fi

echo "==> Building artifact"
pnpm build

echo "==> Verifying build output"
if [ ! -f dist/widget.js ] || [ ! -f dist/manifest.json ]; then
  echo "ERROR: build did not produce expected output files" >&2
  exit 1
fi

echo "==> Uploading artifacts to Garage"
node /upload.mjs

echo "==> Done"
```

- [ ] **Step 5: Create `packages/agent/Dockerfile`**

```dockerfile
# ── Stage 1: install pi + skeleton deps ───────────────────────────────────────
FROM node:24-slim AS builder

RUN npm install -g pnpm@11.5.3

# Install pi
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent

# Install @aws-sdk/client-s3 for upload script
WORKDIR /sdk
RUN echo '{"type":"module"}' > package.json && \
    npm install --ignore-scripts @aws-sdk/client-s3

# Copy widget skeleton and install its deps
WORKDIR /skeleton-build
COPY packages/widget-skeleton/package.json ./
COPY packages/widget-skeleton/pnpm-lock.yaml* ./
# Copy workspace deps needed by widget-skeleton
COPY packages/runtime/package.json /tmp/runtime-pkg.json
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY packages/widget-skeleton/ ./

# ── Stage 2: runtime image ────────────────────────────────────────────────────
FROM node:24-slim AS runtime

# Install pnpm for build step at runtime
RUN npm install -g pnpm@11.5.3

# Copy pi from builder
COPY --from=builder /usr/local/lib/node_modules/@earendil-works /usr/local/lib/node_modules/@earendil-works
COPY --from=builder /usr/local/bin/pi /usr/local/bin/pi

# Copy AWS SDK for upload script
COPY --from=builder /sdk/node_modules /sdk/node_modules

# Copy skeleton (source + node_modules) to /skeleton
COPY --from=builder /skeleton-build /skeleton

# Copy upload script
COPY packages/agent/upload.mjs /upload.mjs

# Write pi model config
RUN mkdir -p /root/.pi/agent
COPY packages/agent/model.json /root/.pi/agent/model.json

# Copy and set up entrypoint
COPY packages/agent/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# Create workspace dir
RUN mkdir -p /workspace

ENTRYPOINT ["/entrypoint.sh"]
```

> **Note:** The widget-skeleton uses a pnpm workspace (`@agent-dashboard/runtime`). The Dockerfile above installs the skeleton dependencies standalone. If `pnpm install --frozen-lockfile` fails due to workspace deps, replace with `pnpm install --no-frozen-lockfile` and remove the `pnpm-lock.yaml*` copy. Verify during the build step below.

- [ ] **Step 6: Build the agent image locally to verify**

```bash
docker build -t agent-dashboard-agent:dev -f packages/agent/Dockerfile .
```

Expected: image builds successfully. If it fails on the skeleton pnpm install due to workspace protocol, adjust the Dockerfile step 5 note above.

- [ ] **Step 7: Smoke-test the image (dry run without real LLM)**

```bash
docker run --rm \
  -e WIDGET_ID=test-123 \
  -e PROMPT="Show a hello world card" \
  -e PI_PROVIDER_BASE_URL=http://localhost \
  -e PI_PROVIDER_API_KEY=fake \
  -e GARAGE_ENDPOINT=http://localhost:3900 \
  -e GARAGE_ACCESS_KEY_ID=fake \
  -e GARAGE_SECRET_ACCESS_KEY=fake \
  -e GARAGE_BUCKET=widgets \
  agent-dashboard-agent:dev || true
```

Expected: fails (no real LLM/Garage), but the image starts, prints "Copying skeleton" and "Writing AGENTS.md", then fails on pi (network error or auth). This confirms the image structure is correct.

- [ ] **Step 8: Commit**

```bash
git add packages/agent/
git commit -m "feat(agent): agent image — pi + widget skeleton + entrypoint + upload"
```

---

## Task 2: Shared Valkey widget-store types

Both the backend and orchestrator need `WidgetRecord` and a Valkey store. We define the shared type in the backend (since both packages import it) and implement `ValkeyWidgetStore` there. The orchestrator gets its own store module that wraps the same Valkey operations.

**Files:**
- Modify: `packages/backend/src/widgets/widget-store.ts`
- Modify: `packages/backend/package.json`

- [ ] **Step 1: Add `ioredis` and `@aws-sdk/client-s3` to backend deps**

Replace `packages/backend/package.json` dependencies section:

```json
{
  "name": "@agent-dashboard/backend",
  "version": "0.0.0",
  "private": true,
  "scripts": {
    "dev": "nest start --watch",
    "start": "nest start",
    "build": "nest build",
    "test": "vitest run"
  },
  "dependencies": {
    "@aws-sdk/client-s3": "3.835.0",
    "@nestjs/common": "11.1.27",
    "@nestjs/core": "11.1.27",
    "@nestjs/platform-express": "11.1.27",
    "@nestjs/serve-static": "5.0.2",
    "ioredis": "5.6.1",
    "reflect-metadata": "0.2.2",
    "rxjs": "7.8.2"
  },
  "devDependencies": {
    "@nestjs/cli": "11.0.23",
    "@nestjs/testing": "11.1.27",
    "@types/express": "5.0.2",
    "@types/node": "26.0.0",
    "@types/supertest": "6.0.3",
    "@vitejs/plugin-react": "6.0.2",
    "supertest": "7.1.1",
    "typescript": "6.0.3",
    "vitest": "3.2.4"
  }
}
```

- [ ] **Step 2: Run pnpm install**

```bash
pnpm install
```

Expected: `ioredis` and `@aws-sdk/client-s3` installed in `packages/backend/node_modules`.

- [ ] **Step 3: Update `packages/backend/src/widgets/widget-store.ts`**

Replace the entire file:

```ts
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
}

export interface WidgetArtifact {
  js: string;
  manifest: object;
}

export interface WidgetStore {
  list(): Promise<WidgetRecord[]>;
  create(prompt: string): Promise<WidgetRecord>;
  get(id: string): Promise<WidgetRecord | undefined>;
  getArtifact(id: string): Promise<WidgetArtifact | undefined>;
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

  async create(prompt: string): Promise<WidgetRecord> {
    const record: WidgetRecord = {
      id: randomUUID(),
      prompt,
      status: "ready", // in-memory store skips async pipeline — artifact is always ready
      artifactKey: "boilerplate",
      createdAt: new Date().toISOString(),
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

  async create(prompt: string): Promise<WidgetRecord> {
    const id = randomUUID();
    const record: WidgetRecord = {
      id,
      prompt,
      status: "pending",
      createdAt: new Date().toISOString(),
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
    return hashToRecord(data);
  }

  async getArtifact(id: string): Promise<WidgetArtifact | undefined> {
    const record = await this.get(id);
    if (!record || record.status !== "ready" || !record.artifactKey) return undefined;
    return this.getArtifactBytes(record.artifactKey);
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
  return h;
}

function hashToRecord(h: Record<string, string>): WidgetRecord {
  return {
    id: h.id,
    prompt: h.prompt,
    status: h.status as WidgetStatus,
    createdAt: h.createdAt,
    artifactKey: h.artifactKey,
    error: h.error,
  };
}
```

- [ ] **Step 4: Update the backend widget-store tests**

Replace `packages/backend/test/widget-store.spec.ts`:

```ts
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
});
```

- [ ] **Step 5: Run tests to verify they pass**

```bash
pnpm --filter @agent-dashboard/backend test
```

Expected: widget-store tests PASS (5 tests). Controller tests may fail — they are updated in Task 3.

- [ ] **Step 6: Commit**

```bash
git add packages/backend/package.json packages/backend/src/widgets/widget-store.ts packages/backend/test/widget-store.spec.ts pnpm-lock.yaml
git commit -m "feat(backend): update WidgetRecord type + add ValkeyWidgetStore + InMemoryWidgetStore async"
```

---

## Task 3: Backend — GarageArtifactLoader + ValkeyWidgetStore wiring + controller updates

**Files:**
- Modify: `packages/backend/src/widgets/artifact-loader.ts`
- Modify: `packages/backend/src/widgets/widgets.module.ts`
- Modify: `packages/backend/src/widgets/widgets.controller.ts`
- Modify: `packages/backend/test/widgets.controller.spec.ts`

- [ ] **Step 1: Replace `artifact-loader.ts` with `GarageArtifactLoader`**

Replace `packages/backend/src/widgets/artifact-loader.ts`:

```ts
import {
  S3Client,
  GetObjectCommand,
} from "@aws-sdk/client-s3";

export interface ArtifactLoader {
  load(artifactKey: string): Promise<{ js: string; manifest: object }>;
}

function streamToString(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    stream.on("error", reject);
  });
}

export class GarageArtifactLoader implements ArtifactLoader {
  private client: S3Client;
  private bucket: string;

  constructor() {
    const endpoint = process.env.GARAGE_ENDPOINT;
    const accessKeyId = process.env.GARAGE_ACCESS_KEY_ID;
    const secretAccessKey = process.env.GARAGE_SECRET_ACCESS_KEY;
    this.bucket = process.env.GARAGE_BUCKET ?? "widgets";

    if (!endpoint || !accessKeyId || !secretAccessKey) {
      throw new Error(
        "Missing required env vars: GARAGE_ENDPOINT, GARAGE_ACCESS_KEY_ID, GARAGE_SECRET_ACCESS_KEY"
      );
    }

    this.client = new S3Client({
      endpoint,
      region: "garage",
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true,
    });
  }

  async load(artifactKey: string): Promise<{ js: string; manifest: object }> {
    const [jsRes, manifestRes] = await Promise.all([
      this.client.send(new GetObjectCommand({
        Bucket: this.bucket,
        Key: `${artifactKey}/widget.js`,
      })),
      this.client.send(new GetObjectCommand({
        Bucket: this.bucket,
        Key: `${artifactKey}/manifest.json`,
      })),
    ]);

    const js = await streamToString(jsRes.Body as NodeJS.ReadableStream);
    const manifestText = await streamToString(manifestRes.Body as NodeJS.ReadableStream);
    const manifest = JSON.parse(manifestText);
    return { js, manifest };
  }
}

// ── Prebaked artifact loader (used in tests / fallback) ───────────────────────

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

export async function loadPrebakedArtifact(): Promise<{ js: string; manifest: object }> {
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

- [ ] **Step 2: Update `widgets.module.ts` to wire Valkey + Garage**

Replace `packages/backend/src/widgets/widgets.module.ts`:

```ts
import { Module } from "@nestjs/common";
import { WidgetsController } from "./widgets.controller";
import { ValkeyWidgetStore, InMemoryWidgetStore } from "./widget-store";
import { GarageArtifactLoader, loadPrebakedArtifact } from "./artifact-loader";
import Redis from "ioredis";

const USE_VALKEY = process.env.VALKEY_URL !== undefined;

@Module({
  controllers: [WidgetsController],
  providers: [
    {
      provide: "WIDGET_STORE",
      useFactory: async () => {
        if (USE_VALKEY) {
          const redis = new Redis(process.env.VALKEY_URL!);
          const loader = new GarageArtifactLoader();
          return new ValkeyWidgetStore(redis, (key) => loader.load(key));
        }
        // Fallback: in-memory store with pre-baked artifact (for local dev without cluster)
        const artifact = await loadPrebakedArtifact();
        return new InMemoryWidgetStore(artifact);
      },
    },
  ],
})
export class WidgetsModule {}
```

- [ ] **Step 3: Update `widgets.controller.ts` — add `GET :id`, make methods async, check status for artifacts**

Replace `packages/backend/src/widgets/widgets.controller.ts`:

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
  Inject,
} from "@nestjs/common";
import type { Response } from "express";
import { WidgetStore, WidgetRecord } from "./widget-store";
import { CreateWidgetDto } from "./dto/create-widget.dto";

@Controller("widgets")
export class WidgetsController {
  constructor(@Inject("WIDGET_STORE") private readonly store: WidgetStore) {}

  @Get()
  async list(): Promise<WidgetRecord[]> {
    return this.store.list();
  }

  @Post()
  async create(@Body() dto: CreateWidgetDto): Promise<WidgetRecord> {
    if (!dto.prompt || dto.prompt.trim().length === 0) {
      throw new BadRequestException("prompt is required");
    }
    return this.store.create(dto.prompt);
  }

  @Get(":id")
  async getOne(@Param("id") id: string): Promise<WidgetRecord> {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException();
    return record;
  }

  @Get(":id.js")
  async getJs(@Param("id") id: string, @Res() res: Response): Promise<void> {
    const artifact = await this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    res.setHeader("Content-Type", "application/javascript");
    res.send(artifact.js);
  }

  @Get(":id.manifest")
  async getManifest(@Param("id") id: string): Promise<object> {
    const artifact = await this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    return artifact.manifest;
  }
}
```

> **Note:** The route `GET :id` must be registered before `GET :id.js` and `GET :id.manifest`. NestJS matches in declaration order, and `.js`/`.manifest` suffixes are literal so there's no conflict, but keep the order as shown.

- [ ] **Step 4: Update controller tests**

Replace `packages/backend/test/widgets.controller.spec.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { WidgetsModule } from "../src/widgets/widgets.module";
import { InMemoryWidgetStore } from "../src/widgets/widget-store";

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
      .overrideProvider("WIDGET_STORE")
      .useValue(new InMemoryWidgetStore(testArtifact))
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
});
```

- [ ] **Step 5: Run all backend tests**

```bash
pnpm --filter @agent-dashboard/backend test
```

Expected: all 8 tests PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/backend/src/widgets/ packages/backend/test/widgets.controller.spec.ts
git commit -m "feat(backend): GarageArtifactLoader, ValkeyWidgetStore wiring, GET :id endpoint"
```

---

## Task 4: `packages/orchestrator` — scaffold + Valkey store

**Files:**
- Create: `packages/orchestrator/package.json`
- Create: `packages/orchestrator/tsconfig.json`
- Create: `packages/orchestrator/nest-cli.json`
- Create: `packages/orchestrator/src/main.ts`
- Create: `packages/orchestrator/src/app.module.ts`
- Create: `packages/orchestrator/src/store/store.module.ts`
- Create: `packages/orchestrator/src/store/widget-store.ts`
- Create: `packages/orchestrator/vitest.config.ts`
- Create: `packages/orchestrator/test/widget-store.spec.ts`

- [ ] **Step 1: Create `packages/orchestrator/package.json`**

```json
{
  "name": "@agent-dashboard/orchestrator",
  "version": "0.0.0",
  "private": true,
  "scripts": {
    "dev": "nest start --watch",
    "start": "nest start",
    "build": "nest build",
    "test": "vitest run"
  },
  "dependencies": {
    "@kubernetes/client-node": "1.3.0",
    "@nestjs/common": "11.1.27",
    "@nestjs/core": "11.1.27",
    "@nestjs/platform-express": "11.1.27",
    "ioredis": "5.6.1",
    "reflect-metadata": "0.2.2",
    "rxjs": "7.8.2"
  },
  "devDependencies": {
    "@nestjs/cli": "11.0.23",
    "@nestjs/testing": "11.1.27",
    "@types/node": "26.0.0",
    "typescript": "6.0.3",
    "vitest": "3.2.4"
  }
}
```

- [ ] **Step 2: Create `packages/orchestrator/tsconfig.json`**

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

- [ ] **Step 3: Create `packages/orchestrator/nest-cli.json`**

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

- [ ] **Step 4: Create `packages/orchestrator/vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
  },
});
```

- [ ] **Step 5: Create `packages/orchestrator/src/store/widget-store.ts`**

```ts
import type { Redis } from "ioredis";

export type WidgetStatus = "pending" | "running" | "ready" | "failed";

export interface WidgetRecord {
  id: string;
  prompt: string;
  status: WidgetStatus;
  artifactKey?: string;
  createdAt: string;
  error?: string;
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
```

- [ ] **Step 6: Write the failing test**

Create `packages/orchestrator/test/widget-store.spec.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from "vitest";
import { OrchestratorWidgetStore } from "../src/store/widget-store";
import type { Redis } from "ioredis";

function makeMockRedis() {
  const store: Record<string, Record<string, string>> = {};
  return {
    hgetall: vi.fn(async (key: string) => store[key] ?? {}),
    hset: vi.fn(async (key: string, fields: Record<string, string>) => {
      store[key] = { ...(store[key] ?? {}), ...fields };
      return 1;
    }),
    _store: store,
  } as unknown as Redis & { _store: Record<string, Record<string, string>> };
}

describe("OrchestratorWidgetStore", () => {
  let redis: ReturnType<typeof makeMockRedis>;
  let widgetStore: OrchestratorWidgetStore;

  beforeEach(() => {
    redis = makeMockRedis();
    widgetStore = new OrchestratorWidgetStore(redis);
  });

  it("get returns undefined for unknown id", async () => {
    expect(await widgetStore.get("nonexistent")).toBeUndefined();
  });

  it("get returns record when it exists in redis", async () => {
    redis._store["widget:abc"] = {
      id: "abc",
      prompt: "hello",
      status: "pending",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const record = await widgetStore.get("abc");
    expect(record).toBeDefined();
    expect(record!.status).toBe("pending");
    expect(record!.prompt).toBe("hello");
  });

  it("setStatus updates status field in redis", async () => {
    redis._store["widget:abc"] = {
      id: "abc", prompt: "p", status: "running", createdAt: "2026-01-01T00:00:00.000Z",
    };
    await widgetStore.setStatus("abc", "ready", { artifactKey: "widgets/abc/" });
    expect(redis._store["widget:abc"].status).toBe("ready");
    expect(redis._store["widget:abc"].artifactKey).toBe("widgets/abc/");
  });

  it("setStatus sets error field on failure", async () => {
    redis._store["widget:abc"] = {
      id: "abc", prompt: "p", status: "running", createdAt: "2026-01-01T00:00:00.000Z",
    };
    await widgetStore.setStatus("abc", "failed", { error: "pod timed out" });
    expect(redis._store["widget:abc"].status).toBe("failed");
    expect(redis._store["widget:abc"].error).toBe("pod timed out");
  });
});
```

- [ ] **Step 7: Run test to confirm it fails**

```bash
pnpm --filter @agent-dashboard/orchestrator test
```

Expected: FAIL — Cannot find module `../src/store/widget-store` (package not yet installed).

- [ ] **Step 8: Run pnpm install**

```bash
pnpm install
```

- [ ] **Step 9: Run test again — should pass now**

```bash
pnpm --filter @agent-dashboard/orchestrator test
```

Expected: 4 tests PASS.

- [ ] **Step 10: Create `packages/orchestrator/src/store/store.module.ts`**

```ts
import { Module, Global } from "@nestjs/common";
import Redis from "ioredis";
import { OrchestratorWidgetStore } from "./widget-store";

@Global()
@Module({
  providers: [
    {
      provide: "REDIS",
      useFactory: () => new Redis(process.env.VALKEY_URL ?? "redis://localhost:6379"),
    },
    {
      provide: OrchestratorWidgetStore,
      useFactory: (redis: Redis) => new OrchestratorWidgetStore(redis),
      inject: ["REDIS"],
    },
  ],
  exports: ["REDIS", OrchestratorWidgetStore],
})
export class StoreModule {}
```

- [ ] **Step 11: Create `packages/orchestrator/src/app.module.ts`**

```ts
import { Module } from "@nestjs/common";
import { StoreModule } from "./store/store.module";

@Module({
  imports: [StoreModule],
})
export class AppModule {}
```

- [ ] **Step 12: Create `packages/orchestrator/src/main.ts`**

```ts
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule);
  console.log("Orchestrator running");
  // Keep process alive — queue consumer and job watcher modules will register
  // their own long-running loops via NestJS lifecycle hooks.
  await new Promise(() => {});
}
bootstrap().catch((err) => {
  console.error("Orchestrator failed to start:", err);
  process.exit(1);
});
```

- [ ] **Step 13: Commit**

```bash
git add packages/orchestrator/ pnpm-lock.yaml
git commit -m "feat(orchestrator): scaffold NestJS orchestrator + OrchestratorWidgetStore"
```

---

## Task 5: Orchestrator — JobDispatcher

**Files:**
- Create: `packages/orchestrator/src/jobs/job-dispatcher.ts`
- Create: `packages/orchestrator/src/jobs/jobs.module.ts`
- Create: `packages/orchestrator/test/job-dispatcher.spec.ts`

- [ ] **Step 1: Write the failing test**

Create `packages/orchestrator/test/job-dispatcher.spec.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { JobDispatcher } from "../src/jobs/job-dispatcher";

describe("JobDispatcher", () => {
  let createNamespacedJobMock: ReturnType<typeof vi.fn>;
  let dispatcher: JobDispatcher;

  beforeEach(() => {
    createNamespacedJobMock = vi.fn().mockResolvedValue({});
    dispatcher = new JobDispatcher({
      batchV1Api: { createNamespacedJob: createNamespacedJobMock },
    } as any);
  });

  it("dispatch creates a k8s Job with correct metadata", async () => {
    await dispatcher.dispatch("widget-abc-123", "Show weather in Berlin");

    expect(createNamespacedJobMock).toHaveBeenCalledOnce();
    const [namespace, jobSpec] = createNamespacedJobMock.mock.calls[0];

    expect(namespace).toBe("agent-jobs");
    expect(jobSpec.metadata.name).toMatch(/^widget-agent-widget-abc-123$/);
    expect(jobSpec.spec.backoffLimit).toBe(0);
    expect(jobSpec.spec.activeDeadlineSeconds).toBe(600);
  });

  it("dispatch sets WIDGET_ID and PROMPT env vars in the container", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const [, jobSpec] = createNamespacedJobMock.mock.calls[0];
    const container = jobSpec.spec.template.spec.containers[0];
    const envMap = Object.fromEntries(container.env.map((e: any) => [e.name, e.value]));

    expect(envMap.WIDGET_ID).toBe("widget-xyz");
    expect(envMap.PROMPT).toBe("my prompt");
    expect(envMap.GARAGE_ENDPOINT).toBeDefined();
    expect(envMap.GARAGE_BUCKET).toBe("widgets");
  });
});
```

- [ ] **Step 2: Run to confirm it fails**

```bash
pnpm --filter @agent-dashboard/orchestrator test
```

Expected: FAIL — Cannot find `../src/jobs/job-dispatcher`.

- [ ] **Step 3: Create `packages/orchestrator/src/jobs/job-dispatcher.ts`**

```ts
import { Injectable } from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";

export interface K8sClients {
  batchV1Api: Pick<k8s.BatchV1Api, "createNamespacedJob">;
}

@Injectable()
export class JobDispatcher {
  private readonly clients: K8sClients;

  constructor(clients?: K8sClients) {
    if (clients) {
      this.clients = clients;
    } else {
      const kc = new k8s.KubeConfig();
      kc.loadFromCluster(); // uses in-cluster service account
      this.clients = {
        batchV1Api: kc.makeApiClient(k8s.BatchV1Api),
      };
    }
  }

  async dispatch(widgetId: string, prompt: string): Promise<void> {
    const jobName = `widget-agent-${widgetId}`;
    const garageEndpoint =
      process.env.GARAGE_ENDPOINT ?? "http://garage.garage.svc.cluster.local:3900";

    const job: k8s.V1Job = {
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: {
        name: jobName,
        namespace: "agent-jobs",
        labels: { "widget-id": widgetId },
      },
      spec: {
        backoffLimit: 0,
        activeDeadlineSeconds: 600,
        ttlSecondsAfterFinished: 300,
        template: {
          metadata: {
            labels: { "widget-id": widgetId },
          },
          spec: {
            restartPolicy: "Never",
            automountServiceAccountToken: false,
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 65534,
            },
            containers: [
              {
                name: "agent",
                image: "agent-dashboard-agent:dev",
                imagePullPolicy: "Never",
                env: [
                  { name: "WIDGET_ID", value: widgetId },
                  { name: "PROMPT", value: prompt },
                  { name: "GARAGE_ENDPOINT", value: garageEndpoint },
                  { name: "GARAGE_BUCKET", value: "widgets" },
                ],
                envFrom: [
                  { secretRef: { name: "agent-llm-credentials" } },
                  { secretRef: { name: "garage-credentials" } },
                ],
                resources: {
                  requests: { cpu: "500m", memory: "1Gi" },
                  limits: { cpu: "2", memory: "4Gi" },
                },
              },
            ],
          },
        },
      },
    };

    await this.clients.batchV1Api.createNamespacedJob("agent-jobs", job);
    console.log(`Dispatched k8s Job: ${jobName}`);
  }
}
```

- [ ] **Step 4: Run tests — should pass**

```bash
pnpm --filter @agent-dashboard/orchestrator test
```

Expected: all 6 tests PASS (4 store + 2 dispatcher).

- [ ] **Step 5: Create `packages/orchestrator/src/jobs/jobs.module.ts`**

```ts
import { Module } from "@nestjs/common";
import { JobDispatcher } from "./job-dispatcher";
import { JobWatcher } from "./job-watcher";

@Module({
  providers: [JobDispatcher, JobWatcher],
  exports: [JobDispatcher, JobWatcher],
})
export class JobsModule {}
```

- [ ] **Step 6: Commit**

```bash
git add packages/orchestrator/src/jobs/ packages/orchestrator/test/job-dispatcher.spec.ts
git commit -m "feat(orchestrator): JobDispatcher — creates k8s Job per widget"
```

---

## Task 6: Orchestrator — JobWatcher + QueueConsumer

**Files:**
- Create: `packages/orchestrator/src/jobs/job-watcher.ts`
- Create: `packages/orchestrator/src/queue/queue.consumer.ts`
- Create: `packages/orchestrator/src/queue/queue.module.ts`
- Modify: `packages/orchestrator/src/app.module.ts`

- [ ] **Step 1: Create `packages/orchestrator/src/jobs/job-watcher.ts`**

```ts
import { Injectable } from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";
import { OrchestratorWidgetStore } from "../store/widget-store";

@Injectable()
export class JobWatcher {
  private readonly watch: k8s.Watch;

  constructor(private readonly store: OrchestratorWidgetStore) {
    const kc = new k8s.KubeConfig();
    kc.loadFromCluster();
    this.watch = new k8s.Watch(kc);
  }

  async watchJob(widgetId: string, jobName: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`Job ${jobName} timed out after 660s`));
      }, 660_000);

      this.watch
        .watch(
          `/apis/batch/v1/namespaces/agent-jobs/jobs`,
          { fieldSelector: `metadata.name=${jobName}` },
          async (phase: string, obj: k8s.V1Job) => {
            const conditions = obj.status?.conditions ?? [];
            const complete = conditions.find((c) => c.type === "Complete" && c.status === "True");
            const failed = conditions.find((c) => c.type === "Failed" && c.status === "True");

            if (complete) {
              clearTimeout(timeout);
              await this.store.setStatus(widgetId, "ready", {
                artifactKey: `widgets/${widgetId}`,
              });
              console.log(`Widget ${widgetId} ready`);
              resolve();
            } else if (failed) {
              clearTimeout(timeout);
              const reason = obj.status?.conditions?.find((c) => c.type === "Failed")?.message
                ?? "Job failed";
              await this.store.setStatus(widgetId, "failed", { error: reason });
              console.error(`Widget ${widgetId} failed: ${reason}`);
              resolve(); // resolve (not reject) so queue consumer continues
            }
          },
          (err: Error | null) => {
            clearTimeout(timeout);
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          }
        )
        .catch(reject);
    });
  }
}
```

- [ ] **Step 2: Create `packages/orchestrator/src/queue/queue.consumer.ts`**

```ts
import { Injectable, OnApplicationBootstrap, OnApplicationShutdown } from "@nestjs/common";
import type { Redis } from "ioredis";
import { Inject } from "@nestjs/common";
import { OrchestratorWidgetStore } from "../store/widget-store";
import { JobDispatcher } from "../jobs/job-dispatcher";
import { JobWatcher } from "../jobs/job-watcher";

@Injectable()
export class QueueConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private running = false;

  constructor(
    @Inject("REDIS") private readonly redis: Redis,
    private readonly store: OrchestratorWidgetStore,
    private readonly dispatcher: JobDispatcher,
    private readonly watcher: JobWatcher,
  ) {}

  onApplicationBootstrap() {
    this.running = true;
    this.loop().catch((err) => {
      console.error("Queue consumer fatal error:", err);
      process.exit(1);
    });
  }

  onApplicationShutdown() {
    this.running = false;
  }

  private async loop(): Promise<void> {
    console.log("Queue consumer started, waiting for jobs...");
    while (this.running) {
      try {
        // BLPOP with 5s timeout — returns null on timeout, [key, value] on item
        const result = await this.redis.blpop("widget:queue", 5);
        if (!result) continue;

        const [, widgetId] = result;
        await this.processWidget(widgetId);
      } catch (err) {
        console.error("Queue consumer error:", err);
        await new Promise((r) => setTimeout(r, 1000)); // back off on error
      }
    }
  }

  private async processWidget(widgetId: string): Promise<void> {
    const record = await this.store.get(widgetId);
    if (!record) {
      console.warn(`Widget ${widgetId} not found in store, skipping`);
      return;
    }

    console.log(`Processing widget ${widgetId}: "${record.prompt}"`);

    await this.store.setStatus(widgetId, "running");

    const jobName = `widget-agent-${widgetId}`;
    try {
      await this.dispatcher.dispatch(widgetId, record.prompt);
      await this.watcher.watchJob(widgetId, jobName);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Widget ${widgetId} dispatch/watch error: ${message}`);
      await this.store.setStatus(widgetId, "failed", { error: message });
    }
  }
}
```

- [ ] **Step 3: Create `packages/orchestrator/src/queue/queue.module.ts`**

```ts
import { Module } from "@nestjs/common";
import { QueueConsumer } from "./queue.consumer";
import { JobsModule } from "../jobs/jobs.module";

@Module({
  imports: [JobsModule],
  providers: [QueueConsumer],
})
export class QueueModule {}
```

- [ ] **Step 4: Wire all modules into `packages/orchestrator/src/app.module.ts`**

```ts
import { Module } from "@nestjs/common";
import { StoreModule } from "./store/store.module";
import { JobsModule } from "./jobs/jobs.module";
import { QueueModule } from "./queue/queue.module";

@Module({
  imports: [StoreModule, JobsModule, QueueModule],
})
export class AppModule {}
```

- [ ] **Step 5: Run tests**

```bash
pnpm --filter @agent-dashboard/orchestrator test
```

Expected: all 6 tests PASS (new files have no tests — they require a live cluster; they are integration-tested in Task 11).

- [ ] **Step 6: Build the orchestrator to verify TypeScript**

```bash
pnpm --filter @agent-dashboard/orchestrator build
```

Expected: compiles without errors to `packages/orchestrator/dist/`.

- [ ] **Step 7: Commit**

```bash
git add packages/orchestrator/src/
git commit -m "feat(orchestrator): JobWatcher + QueueConsumer — full dispatch-and-watch loop"
```

---

## Task 7: Update main Dockerfile to include orchestrator

**Files:**
- Modify: `Dockerfile`
- Modify: `package.json` (root)
- Modify: `pnpm-workspace.yaml`

- [ ] **Step 1: Add orchestrator to pnpm workspace**

Read `pnpm-workspace.yaml` first:

```bash
cat pnpm-workspace.yaml
```

Add `packages/orchestrator` to the packages list. If it currently reads:

```yaml
packages:
  - packages/*
```

Then `packages/orchestrator` is already included via the glob. Confirm and skip. If it has an explicit list, add `- packages/orchestrator`.

- [ ] **Step 2: Update root `package.json` to add orchestrator build**

Edit the `scripts` section of the root `package.json` to add `build:orchestrator` and update `build:all`:

```json
"build:orchestrator": "pnpm --filter @agent-dashboard/orchestrator build",
"build:all": "pnpm build:widget && pnpm --filter @agent-dashboard/shell build && pnpm build:backend && pnpm build:orchestrator",
```

- [ ] **Step 3: Update `Dockerfile` to build and include the orchestrator**

Replace `Dockerfile`:

```dockerfile
# ── Stage 1: build ────────────────────────────────────────────────────────────
FROM node:24-slim AS builder

RUN npm install -g pnpm@11.5.3

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/runtime/package.json              packages/runtime/
COPY packages/widget-skeleton/package.json      packages/widget-skeleton/
COPY packages/shell/package.json                packages/shell/
COPY packages/backend/package.json              packages/backend/
COPY packages/orchestrator/package.json         packages/orchestrator/
COPY packages/qc/package.json                   packages/qc/

RUN pnpm install --frozen-lockfile

# Copy source
COPY . .

# Build: widget → shell SPA → backend → orchestrator
RUN pnpm build:widget
RUN pnpm --filter @agent-dashboard/shell build
RUN pnpm --filter @agent-dashboard/backend build
RUN pnpm --filter @agent-dashboard/orchestrator build

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
FROM node:24-slim AS runtime

WORKDIR /app

# Copy backend
COPY --from=builder /app/packages/backend/dist         ./packages/backend/dist
COPY --from=builder /app/packages/backend/package.json ./packages/backend/package.json
COPY --from=builder /app/packages/backend/node_modules ./packages/backend/node_modules

# Copy orchestrator
COPY --from=builder /app/packages/orchestrator/dist         ./packages/orchestrator/dist
COPY --from=builder /app/packages/orchestrator/package.json ./packages/orchestrator/package.json
COPY --from=builder /app/packages/orchestrator/node_modules ./packages/orchestrator/node_modules

# Copy shell SPA and widget artifact (served by backend)
COPY --from=builder /app/packages/shell/dist           ./packages/shell/dist
COPY --from=builder /app/packages/widget-skeleton/dist ./packages/widget-skeleton/dist

# Root node_modules and package.json
COPY --from=builder /app/node_modules                  ./node_modules
COPY --from=builder /app/package.json                  ./package.json

# Use the existing nobody user (UID 65534)
USER 65534

EXPOSE 3001
CMD ["node", "packages/backend/dist/main.js"]
```

- [ ] **Step 4: Build the main image to verify**

```bash
docker build -t agent-dashboard:dev .
```

Expected: builds successfully; orchestrator dist included.

- [ ] **Step 5: Commit**

```bash
git add Dockerfile package.json pnpm-lock.yaml pnpm-workspace.yaml
git commit -m "chore: add orchestrator to monorepo build + Dockerfile"
```

---

## Task 8: k8s manifests — orchestrator Deployment + RBAC + secrets template

**Files:**
- Create: `k8s/orchestrator-deployment.yaml`
- Create: `k8s/orchestrator-rbac.yaml`
- Create: `k8s/agent-llm-credentials.secret.yaml.template`
- Modify: `.gitignore`

- [ ] **Step 1: Create `k8s/orchestrator-rbac.yaml`**

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: orchestrator
  namespace: agent-dashboard
  labels:
    app: orchestrator
automountServiceAccountToken: true
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: orchestrator-agent-jobs
  namespace: agent-jobs
rules:
  - apiGroups: ["batch"]
    resources: ["jobs"]
    verbs: ["create", "get", "list", "watch", "delete"]
  - apiGroups: [""]
    resources: ["pods", "pods/log"]
    verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: orchestrator-agent-jobs
  namespace: agent-jobs
subjects:
  - kind: ServiceAccount
    name: orchestrator
    namespace: agent-dashboard
roleRef:
  kind: Role
  name: orchestrator-agent-jobs
  apiGroup: rbac.authorization.k8s.io
```

- [ ] **Step 2: Create `k8s/orchestrator-deployment.yaml`**

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orchestrator
  namespace: agent-dashboard
spec:
  replicas: 1
  selector:
    matchLabels:
      app: orchestrator
  template:
    metadata:
      labels:
        app: orchestrator
    spec:
      serviceAccountName: orchestrator
      securityContext:
        runAsNonRoot: true
        runAsUser: 65534
      containers:
        - name: orchestrator
          image: agent-dashboard:dev
          imagePullPolicy: Never
          command: ["node", "packages/orchestrator/dist/main.js"]
          env:
            - name: VALKEY_URL
              value: "redis://valkey.agent-dashboard.svc.cluster.local:6379"
            - name: GARAGE_ENDPOINT
              value: "http://garage.garage.svc.cluster.local:3900"
            - name: GARAGE_BUCKET
              value: "widgets"
          envFrom:
            - secretRef:
                name: garage-credentials
          resources:
            requests:
              cpu: "100m"
              memory: "128Mi"
            limits:
              cpu: "500m"
              memory: "256Mi"
```

- [ ] **Step 3: Update existing `k8s/deployment.yaml` to add Valkey + Garage env vars to backend**

Read the current file, then add the env vars to the backend container:

```yaml
          env:
            - name: VALKEY_URL
              value: "redis://valkey.agent-dashboard.svc.cluster.local:6379"
            - name: GARAGE_ENDPOINT
              value: "http://garage.garage.svc.cluster.local:3900"
            - name: GARAGE_BUCKET
              value: "widgets"
          envFrom:
            - secretRef:
                name: garage-credentials
```

Add these inside the existing `containers[0]` spec in `k8s/deployment.yaml`, after the `resources` block.

- [ ] **Step 4: Create `k8s/agent-llm-credentials.secret.yaml.template`**

```yaml
# Copy this file to k8s/agent-llm-credentials.secret.yaml and fill in real values.
# The .secret.yaml file is gitignored — never commit it.
apiVersion: v1
kind: Secret
metadata:
  name: agent-llm-credentials
  namespace: agent-jobs
type: Opaque
stringData:
  PI_PROVIDER_BASE_URL: "https://your-company-proxy-base-url"
  PI_PROVIDER_API_KEY: "your-api-key-here"
```

- [ ] **Step 5: Add gitignore entries**

Add to `.gitignore`:

```
# k8s secrets (real values — never commit)
k8s/*.secret.yaml
```

- [ ] **Step 6: Commit**

```bash
git add k8s/orchestrator-deployment.yaml k8s/orchestrator-rbac.yaml \
        k8s/agent-llm-credentials.secret.yaml.template k8s/deployment.yaml .gitignore
git commit -m "chore(k8s): orchestrator Deployment + RBAC + secret template"
```

---

## Task 9: Shell — WidgetCard status polling

**Files:**
- Modify: `packages/shell/src/api.ts`
- Modify: `packages/shell/src/components/WidgetCard.tsx`

- [ ] **Step 1: Update `packages/shell/src/api.ts`**

```ts
export type WidgetStatus = "pending" | "running" | "ready" | "failed";

export interface WidgetRecord {
  id: string;
  prompt: string;
  status: WidgetStatus;
  artifactKey?: string;
  createdAt: string;
  error?: string;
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

export async function getWidget(id: string): Promise<WidgetRecord> {
  const res = await fetch(`${API_BASE}/widgets/${id}`);
  if (!res.ok) throw new Error(`getWidget: ${res.status}`);
  return res.json();
}

export function widgetJsUrl(id: string): string {
  return `${API_BASE}/widgets/${id}.js`;
}
```

- [ ] **Step 2: Replace `packages/shell/src/components/WidgetCard.tsx`**

```tsx
import React, { useEffect, useState, useRef } from "react";
import { getWidget, widgetJsUrl, type WidgetRecord, type WidgetStatus } from "../api";
import { createOpenMeteoSdk } from "../open-meteo-sdk";

declare global {
  interface Window {
    AiWidgetBundle?: { register: (host: unknown, tagName: string) => void };
  }
  namespace React.JSX {
    interface IntrinsicElements {
      [tag: `ai-widget-${string}`]: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

const sdk = createOpenMeteoSdk();
const POLL_INTERVAL_MS = 3000;

export function WidgetCard({ widget: initialWidget }: { widget: WidgetRecord }) {
  const [status, setStatus] = useState<WidgetStatus>(initialWidget.status);
  const [error, setError] = useState<string | undefined>(initialWidget.error);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const tagName = `ai-widget-${initialWidget.id}` as const;

  // Start polling if not ready/failed
  useEffect(() => {
    if (status === "ready" || status === "failed") return;

    pollingRef.current = setInterval(async () => {
      try {
        const record = await getWidget(initialWidget.id);
        setStatus(record.status);
        if (record.error) setError(record.error);
        if (record.status === "ready" || record.status === "failed") {
          clearInterval(pollingRef.current!);
          pollingRef.current = null;
        }
      } catch {
        // ignore transient fetch errors — keep polling
      }
    }, POLL_INTERVAL_MS);

    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, [initialWidget.id, status]);

  // Load and register widget script when ready
  useEffect(() => {
    if (status !== "ready") return;
    const script = document.createElement("script");
    script.src = widgetJsUrl(initialWidget.id);
    script.onload = () => window.AiWidgetBundle?.register(sdk, tagName);
    document.head.appendChild(script);
    return () => script.remove();
  }, [status, initialWidget.id, tagName]);

  if (status === "failed") {
    return (
      <div className="widget-card widget-card--error">
        <div className="widget-card-error-message">
          <span>Widget generation failed</span>
          {error && <p>{error}</p>}
        </div>
      </div>
    );
  }

  if (status === "pending" || status === "running") {
    return (
      <div className="widget-card widget-card--loading">
        <div className="widget-card-spinner">
          <span className="spinner" />
          <span>{status === "pending" ? "Queued…" : "Building widget…"}</span>
        </div>
      </div>
    );
  }

  // status === "ready"
  return (
    <div className="widget-card">
      {React.createElement(tagName)}
    </div>
  );
}
```

- [ ] **Step 3: Add CSS for error and loading states to `packages/shell/src/styles.css`**

Append to the end of `packages/shell/src/styles.css`:

```css
.widget-card--loading {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 200px;
}

.widget-card-spinner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: var(--text-muted);
  font-size: 13px;
}

.widget-card--error {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 200px;
}

.widget-card-error-message {
  text-align: center;
  color: #f38ba8;
  font-size: 13px;
  padding: 16px;
}

.widget-card-error-message p {
  margin-top: 4px;
  color: var(--text-muted);
  font-size: 12px;
}
```

- [ ] **Step 4: Typecheck the shell**

```bash
pnpm --filter @agent-dashboard/shell exec tsc --noEmit
```

Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add packages/shell/src/api.ts packages/shell/src/components/WidgetCard.tsx packages/shell/src/styles.css
git commit -m "feat(shell): WidgetCard polls for status, shows spinner/error states"
```

---

## Task 10: Update image-build.sh and cluster scripts

**Files:**
- Modify: `scripts/image-build.sh`
- Modify: `scripts/cluster-up.sh`
- Modify: `scripts/cluster-update.sh`

- [ ] **Step 1: Update `scripts/image-build.sh` to also build the agent image**

```bash
#!/usr/bin/env bash
set -euo pipefail

BACKEND_IMAGE="agent-dashboard:dev"
AGENT_IMAGE="agent-dashboard-agent:dev"
CLUSTER_NAME="agent-dashboard"

echo "==> Building Docker image: $BACKEND_IMAGE"
docker build -t "$BACKEND_IMAGE" .

echo "==> Building Docker image: $AGENT_IMAGE"
docker build -t "$AGENT_IMAGE" -f packages/agent/Dockerfile .

echo "==> Loading images into kind cluster"
kind load docker-image "$BACKEND_IMAGE" --name "$CLUSTER_NAME"
kind load docker-image "$AGENT_IMAGE" --name "$CLUSTER_NAME"

echo "==> Done. Both images available in cluster."
```

- [ ] **Step 2: Rewrite `scripts/cluster-up.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# Preflight: tools
for cmd in kind kubectl docker helm git; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "ERROR: '$cmd' not found. Are you inside the nix devShell? Run: nix develop"
    exit 1
  fi
done

# Preflight: LLM credentials secret
if [ ! -f "$REPO_ROOT/k8s/agent-llm-credentials.secret.yaml" ]; then
  echo "ERROR: k8s/agent-llm-credentials.secret.yaml not found."
  echo "  Copy the template and fill in your credentials:"
  echo "  cp k8s/agent-llm-credentials.secret.yaml.template k8s/agent-llm-credentials.secret.yaml"
  echo "  Then edit k8s/agent-llm-credentials.secret.yaml with your real values."
  exit 1
fi

CLUSTER_NAME="agent-dashboard"

echo "==> Creating kind cluster: $CLUSTER_NAME"
kind create cluster --name "$CLUSTER_NAME"

# ── Valkey ────────────────────────────────────────────────────────────────────
echo "==> Installing Valkey via Helm"
helm repo add valkey https://valkey.io/valkey-helm/ --force-update
helm install valkey valkey/valkey \
  --namespace agent-dashboard \
  --create-namespace \
  --set replicaCount=1 \
  --set persistence.enabled=false \
  --wait --timeout 120s

# ── Garage ────────────────────────────────────────────────────────────────────
echo "==> Cloning Garage Helm chart"
GARAGE_TMP=$(mktemp -d)
git clone --depth=1 https://git.deuxfleurs.fr/Deuxfleurs/garage "$GARAGE_TMP/garage"

echo "==> Installing Garage via Helm"
helm install garage "$GARAGE_TMP/garage/script/helm/garage" \
  --create-namespace \
  --namespace garage \
  --set garage.replicationFactor=1 \
  --set deployment.replicaCount=1 \
  --wait --timeout 120s

echo "==> Initialising Garage cluster layout"
kubectl wait --namespace garage pod/garage-0 --for=condition=Ready --timeout=120s

# Get node ID (the first token on the line with 'NO ROLE')
NODE_ID=$(kubectl exec -n garage garage-0 -- /garage/garage status 2>/dev/null \
  | grep -i 'no role\|NO ROLE' | awk '{print $1}' | head -1)

if [ -z "$NODE_ID" ]; then
  echo "ERROR: Could not determine Garage node ID. Check: kubectl exec -n garage garage-0 -- /garage/garage status"
  exit 1
fi

kubectl exec -n garage garage-0 -- /garage/garage layout assign -z dc1 -c 1 "$NODE_ID"
kubectl exec -n garage garage-0 -- /garage/garage layout apply --version 1

echo "==> Creating Garage bucket and access key"
kubectl exec -n garage garage-0 -- /garage/garage bucket create widgets

KEY_OUTPUT=$(kubectl exec -n garage garage-0 -- /garage/garage key create agent-key)
ACCESS_KEY=$(echo "$KEY_OUTPUT" | grep -i 'key id\|Access key ID' | awk '{print $NF}')
SECRET_KEY=$(echo "$KEY_OUTPUT" | grep -i 'secret\|Secret key' | awk '{print $NF}')

if [ -z "$ACCESS_KEY" ] || [ -z "$SECRET_KEY" ]; then
  echo "ERROR: Could not extract Garage access/secret keys from output:"
  echo "$KEY_OUTPUT"
  exit 1
fi

kubectl exec -n garage garage-0 -- /garage/garage bucket allow widgets --read --write --key agent-key

echo "==> Writing garage-credentials secrets"
cat > "$REPO_ROOT/k8s/garage-credentials-agent-dashboard.secret.yaml" << EOF
apiVersion: v1
kind: Secret
metadata:
  name: garage-credentials
  namespace: agent-dashboard
type: Opaque
stringData:
  GARAGE_ACCESS_KEY_ID: "${ACCESS_KEY}"
  GARAGE_SECRET_ACCESS_KEY: "${SECRET_KEY}"
EOF

cat > "$REPO_ROOT/k8s/garage-credentials-agent-jobs.secret.yaml" << EOF
apiVersion: v1
kind: Secret
metadata:
  name: garage-credentials
  namespace: agent-jobs
type: Opaque
stringData:
  GARAGE_ACCESS_KEY_ID: "${ACCESS_KEY}"
  GARAGE_SECRET_ACCESS_KEY: "${SECRET_KEY}"
EOF

# ── Images ────────────────────────────────────────────────────────────────────
echo "==> Building and loading images"
"$(dirname "$0")/image-build.sh"

# ── k8s manifests ─────────────────────────────────────────────────────────────
echo "==> Applying k8s manifests"
kubectl apply -f "$REPO_ROOT/k8s/namespace.yaml"
kubectl apply -f "$REPO_ROOT/k8s/garage-credentials-agent-dashboard.secret.yaml"
kubectl apply -f "$REPO_ROOT/k8s/garage-credentials-agent-jobs.secret.yaml"
kubectl apply -f "$REPO_ROOT/k8s/agent-llm-credentials.secret.yaml"
kubectl apply -f "$REPO_ROOT/k8s/deployment.yaml"
kubectl apply -f "$REPO_ROOT/k8s/service.yaml"
kubectl apply -f "$REPO_ROOT/k8s/network-policy.yaml"
kubectl apply -f "$REPO_ROOT/k8s/orchestrator-rbac.yaml"
kubectl apply -f "$REPO_ROOT/k8s/orchestrator-deployment.yaml"

echo "==> Waiting for backend and orchestrator to be ready"
kubectl wait --namespace agent-dashboard \
  --for=condition=available deployment/backend \
  --timeout=120s
kubectl wait --namespace agent-dashboard \
  --for=condition=available deployment/orchestrator \
  --timeout=120s

echo ""
echo "==> Cluster ready!"
echo "    To access the dashboard, run: pnpm cluster:forward"
echo "    Then open: http://localhost:3001"
echo ""
echo "==> Smoke test (API reachable)"
kubectl port-forward -n agent-dashboard svc/backend 3001:3001 &
PF_PID=$!
sleep 2
curl -sf "http://localhost:3001/api/widgets" && echo " ✓ API responds"
kill $PF_PID 2>/dev/null || true
```

- [ ] **Step 3: Update `scripts/cluster-update.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# Preflight checks
for cmd in kind kubectl docker; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "ERROR: '$cmd' not found. Are you inside the nix devShell? Run: nix develop"
    exit 1
  fi
done

echo "==> Building and loading images"
"$(dirname "$0")/image-build.sh"

echo "==> Applying k8s manifests"
kubectl apply -f "$REPO_ROOT/k8s/namespace.yaml"
kubectl apply -f "$REPO_ROOT/k8s/deployment.yaml"
kubectl apply -f "$REPO_ROOT/k8s/service.yaml"
kubectl apply -f "$REPO_ROOT/k8s/network-policy.yaml"
kubectl apply -f "$REPO_ROOT/k8s/orchestrator-rbac.yaml"
kubectl apply -f "$REPO_ROOT/k8s/orchestrator-deployment.yaml"

echo "==> Restarting deployments to pick up new images"
kubectl rollout restart deployment/backend -n agent-dashboard
kubectl rollout restart deployment/orchestrator -n agent-dashboard

echo "==> Waiting for deployments to be ready"
kubectl wait --namespace agent-dashboard \
  --for=condition=available deployment/backend \
  --timeout=120s
kubectl wait --namespace agent-dashboard \
  --for=condition=available deployment/orchestrator \
  --timeout=120s

echo ""
echo "==> Cluster updated!"
```

- [ ] **Step 4: Add generated secret files to .gitignore**

Add to `.gitignore` (these are generated by `cluster-up.sh`):

```
k8s/garage-credentials-*.secret.yaml
```

- [ ] **Step 5: Make scripts executable**

```bash
chmod +x scripts/image-build.sh scripts/cluster-up.sh scripts/cluster-update.sh
```

- [ ] **Step 6: Add helm to nix flake devShell**

Read `flake.nix` and add `helm` to the packages list alongside `kind`, `kubectl`:

```nix
packages = with pkgs; [
  nodejs_24
  pnpm
  kind
  kubectl
  helm
];
```

(Remove `cloud-provider-kind` if it's still there from the previous Gateway API attempt.)

- [ ] **Step 7: Commit**

```bash
git add scripts/ .gitignore flake.nix flake.lock
git commit -m "chore(infra): update cluster scripts for Valkey + Garage + orchestrator"
```

---

## Task 11: End-to-end verification

- [ ] **Step 1: Copy and fill in the LLM credentials secret**

```bash
cp k8s/agent-llm-credentials.secret.yaml.template k8s/agent-llm-credentials.secret.yaml
# Edit k8s/agent-llm-credentials.secret.yaml with real values:
#   PI_PROVIDER_BASE_URL: your company proxy URL
#   PI_PROVIDER_API_KEY: your API key
```

- [ ] **Step 2: Bring the cluster up**

```bash
pnpm cluster:up
```

Expected output ends with:
```
==> Cluster ready!
    To access the dashboard, run: pnpm cluster:forward
==> Smoke test (API reachable)
[] ✓ API responds
```

> This takes 5-10 minutes on first run (Helm installs, image builds). Watch for errors in the Garage layout init step — if `NODE_ID` extraction fails, run `kubectl exec -n garage garage-0 -- /garage/garage status` manually and adjust the grep pattern in `cluster-up.sh`.

- [ ] **Step 3: Open the dashboard**

In a second terminal:
```bash
pnpm cluster:forward
```

Open http://localhost:3001 in a browser.

Expected: empty-state hero renders.

- [ ] **Step 4: Submit a prompt and watch the agent loop**

1. Click the ✨ hero button
2. Type "Show a card with the current temperature in Berlin"
3. Click "Create"

Expected:
- Modal closes, a card with "Building widget…" spinner appears immediately
- After 1-3 minutes (pi + vite build): spinner disappears, weather widget mounts
- The widget shows Berlin temperature data

- [ ] **Step 5: Watch orchestrator logs while waiting**

```bash
kubectl logs -n agent-dashboard deployment/orchestrator -f
```

Expected lines:
```
Queue consumer started, waiting for jobs...
Processing widget <id>: "Show a card..."
Dispatched k8s Job: widget-agent-<id>
Widget <id> ready
```

- [ ] **Step 6: Watch agent Job pod logs**

```bash
kubectl get jobs -n agent-jobs
kubectl logs -n agent-jobs job/widget-agent-<id>
```

Expected: pi output (JSON events), then `==> Building artifact`, then `==> Uploading artifacts to Garage`, then `==> Done`.

- [ ] **Step 7: Run backend unit tests**

```bash
pnpm --filter @agent-dashboard/backend test
```

Expected: all 8 tests PASS.

- [ ] **Step 8: Run orchestrator unit tests**

```bash
pnpm --filter @agent-dashboard/orchestrator test
```

Expected: all 6 tests PASS.

- [ ] **Step 9: Run static QC**

```bash
pnpm test:qc
```

Expected: exit 0.

- [ ] **Step 10: Commit any remaining changes**

```bash
git add -A
git status
# If clean, done. If lockfile or other generated file changed:
git commit -m "chore: final state for real agent loop (Slice 5)"
```

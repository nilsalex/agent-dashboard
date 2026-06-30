# Delete Widget Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the ability to delete widgets — removing the Valkey record and Garage artifacts — with a delete button in the dashboard UI.

**Architecture:** Three layers in sequence. Backend: add `delete(id)` to `WidgetStore`, `deleteArtifact` to `GarageArtifactLoader`, and a `DELETE /api/widgets/:id` controller endpoint. Shell: add `deleteWidget(id)` to `api.ts`, `removeWidget(id)` to `useWidgets`, and a hover-visible × button on every `WidgetCard`.

**Tech Stack:** NestJS 11, `@aws-sdk/client-s3` (`DeleteObjectCommand`), ioredis, React 19, TypeScript 6, vitest + supertest.

---

## File Structure

### Modified files

```
packages/backend/src/widgets/widget-store.ts      # add delete() to interface + both impls
packages/backend/src/widgets/artifact-loader.ts   # add deleteArtifact() to GarageArtifactLoader
packages/backend/src/widgets/widgets.controller.ts # add DELETE :id handler
packages/backend/test/widget-store.spec.ts         # add delete tests
packages/backend/test/widgets.controller.spec.ts   # add DELETE endpoint tests

packages/shell/src/api.ts                          # add deleteWidget()
packages/shell/src/hooks/useWidgets.ts             # add removeWidget()
packages/shell/src/components/WidgetCard.tsx       # add onDelete prop + × button
packages/shell/src/components/Dashboard.tsx        # pass onDelete to WidgetCard
packages/shell/src/styles.css                      # add delete button styles
```

---

## Task 1: Backend — `delete()` on `WidgetStore` + `deleteArtifact()` on `GarageArtifactLoader`

**Files:**
- Modify: `packages/backend/src/widgets/widget-store.ts`
- Modify: `packages/backend/src/widgets/artifact-loader.ts`
- Modify: `packages/backend/test/widget-store.spec.ts`

- [ ] **Step 1: Write failing tests for `delete()`**

Add to `packages/backend/test/widget-store.spec.ts` (inside the existing `describe` block, after the last `it`):

```ts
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
```

- [ ] **Step 2: Run to confirm they fail**

```bash
pnpm --filter @agent-dashboard/backend test
```

Expected: FAIL — `store.delete is not a function`

- [ ] **Step 3: Add `delete(id)` to the `WidgetStore` interface and both implementations**

In `packages/backend/src/widgets/widget-store.ts`, make these changes:

**Add to `WidgetStore` interface** (after `getArtifact`):
```ts
  delete(id: string): Promise<boolean>;
```

**Add to `InMemoryWidgetStore`** (after `getArtifact`):
```ts
  async delete(id: string): Promise<boolean> {
    if (!this.records.has(id)) return false;
    this.records.delete(id);
    return true;
  }
```

**Add to `ValkeyWidgetStore`** (after `getArtifact`):
```ts
  async delete(id: string): Promise<boolean> {
    const deleted = await this.redis.del(recordKey(id));
    return deleted > 0;
  }
```

- [ ] **Step 4: Run tests — should pass**

```bash
pnpm --filter @agent-dashboard/backend test
```

Expected: 7 store tests PASS (5 existing + 2 new). Controller tests still pass.

- [ ] **Step 5: Add `deleteArtifact()` to `GarageArtifactLoader`**

In `packages/backend/src/widgets/artifact-loader.ts`, add the import and method:

Add `DeleteObjectCommand` to the existing import at line 1:
```ts
import {
  S3Client,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
```

Add `deleteArtifact` to the `ArtifactLoader` interface (after `load`):
```ts
export interface ArtifactLoader {
  load(artifactKey: string): Promise<{ js: string; manifest: object }>;
  deleteArtifact(artifactKey: string): Promise<void>;
}
```

Add `deleteArtifact` method to `GarageArtifactLoader` (after `load`):
```ts
  async deleteArtifact(artifactKey: string): Promise<void> {
    await Promise.all([
      this.client.send(new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: `${artifactKey}/widget.js`,
      })).catch(() => {}), // swallow NoSuchKey
      this.client.send(new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: `${artifactKey}/manifest.json`,
      })).catch(() => {}), // swallow NoSuchKey
    ]);
  }
```

- [ ] **Step 6: Commit**

```bash
git add packages/backend/src/widgets/widget-store.ts \
        packages/backend/src/widgets/artifact-loader.ts \
        packages/backend/test/widget-store.spec.ts
git commit -m "feat(backend): add delete() to WidgetStore + deleteArtifact() to GarageArtifactLoader"
```

---

## Task 2: Backend — `DELETE /api/widgets/:id` controller endpoint

**Files:**
- Modify: `packages/backend/src/widgets/widgets.controller.ts`
- Modify: `packages/backend/src/widgets/widgets.module.ts`
- Modify: `packages/backend/test/widgets.controller.spec.ts`

- [ ] **Step 1: Write failing tests**

Add to `packages/backend/test/widgets.controller.spec.ts` (inside the existing `describe` block, after the last `it`):

```ts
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
```

- [ ] **Step 2: Run to confirm they fail**

```bash
pnpm --filter @agent-dashboard/backend test
```

Expected: FAIL — 404 on `DELETE` (no such route yet)

- [ ] **Step 3: Add the `ArtifactLoader` provider to `widgets.module.ts`**

The controller needs to call `deleteArtifact` but currently `GarageArtifactLoader` is only used internally by `ValkeyWidgetStore`. We need to expose it as a provider so the controller can inject it.

Replace `packages/backend/src/widgets/widgets.module.ts`:

```ts
import { Module } from "@nestjs/common";
import { WidgetsController } from "./widgets.controller";
import { ValkeyWidgetStore, InMemoryWidgetStore } from "./widget-store";
import { GarageArtifactLoader, loadPrebakedArtifact, type ArtifactLoader } from "./artifact-loader";
import Redis from "ioredis";

@Module({
  controllers: [WidgetsController],
  providers: [
    {
      provide: "ARTIFACT_LOADER",
      useFactory: async (): Promise<ArtifactLoader | null> => {
        if (process.env.VALKEY_URL) {
          return new GarageArtifactLoader();
        }
        return null; // no Garage in local dev
      },
    },
    {
      provide: "WIDGET_STORE",
      useFactory: async (loader: ArtifactLoader | null) => {
        if (process.env.VALKEY_URL && loader) {
          const redis = new Redis(process.env.VALKEY_URL);
          return new ValkeyWidgetStore(redis, (key) => loader.load(key));
        }
        const artifact = await loadPrebakedArtifact();
        return new InMemoryWidgetStore(artifact);
      },
      inject: ["ARTIFACT_LOADER"],
    },
  ],
})
export class WidgetsModule {}
```

- [ ] **Step 4: Add `DELETE :id` to the controller**

Replace `packages/backend/src/widgets/widgets.controller.ts`:

```ts
import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  NotFoundException,
  BadRequestException,
  HttpCode,
  Res,
  Inject,
} from "@nestjs/common";
import type { Response } from "express";
import { WidgetStore, WidgetRecord } from "./widget-store";
import { ArtifactLoader } from "./artifact-loader";
import { CreateWidgetDto } from "./dto/create-widget.dto";

@Controller("widgets")
export class WidgetsController {
  constructor(
    @Inject("WIDGET_STORE") private readonly store: WidgetStore,
    @Inject("ARTIFACT_LOADER") private readonly artifactLoader: ArtifactLoader | null,
  ) {}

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

  @Get(":id")
  async getOne(@Param("id") id: string): Promise<WidgetRecord> {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException();
    return record;
  }

  @Delete(":id")
  @HttpCode(204)
  async deleteOne(@Param("id") id: string): Promise<void> {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException();

    // Best-effort delete Garage artifacts
    if (this.artifactLoader && record.artifactKey) {
      await this.artifactLoader.deleteArtifact(record.artifactKey).catch((err) => {
        console.warn(`Failed to delete artifacts for ${id}:`, err);
      });
    }

    await this.store.delete(id);
  }
}
```

- [ ] **Step 5: Run all backend tests**

```bash
pnpm --filter @agent-dashboard/backend test
```

Expected: all 10 tests PASS (7 store + 3 new controller tests including the 2 delete tests).

> If the test for `DELETE` returns 500 instead of 204, check that `ARTIFACT_LOADER` is null in the test environment (no `VALKEY_URL` set) — the controller guards against `null` artifactLoader.

- [ ] **Step 6: Commit**

```bash
git add packages/backend/src/widgets/widgets.controller.ts \
        packages/backend/src/widgets/widgets.module.ts \
        packages/backend/test/widgets.controller.spec.ts
git commit -m "feat(backend): DELETE /api/widgets/:id endpoint"
```

---

## Task 3: Shell — `deleteWidget`, `removeWidget`, delete button on `WidgetCard`

**Files:**
- Modify: `packages/shell/src/api.ts`
- Modify: `packages/shell/src/hooks/useWidgets.ts`
- Modify: `packages/shell/src/components/WidgetCard.tsx`
- Modify: `packages/shell/src/components/Dashboard.tsx`
- Modify: `packages/shell/src/styles.css`

- [ ] **Step 1: Add `deleteWidget` to `packages/shell/src/api.ts`**

Add after `getWidget`:

```ts
export async function deleteWidget(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/widgets/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`deleteWidget: ${res.status}`);
}
```

- [ ] **Step 2: Add `removeWidget` to `packages/shell/src/hooks/useWidgets.ts`**

Replace the file:

```ts
import { useState, useEffect, useCallback } from "react";
import { listWidgets, createWidget, deleteWidget, type WidgetRecord } from "../api";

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
    setWidgets((prev: WidgetRecord[]) => [...prev, record]);
    return record;
  }, []);

  const removeWidget = useCallback(async (id: string) => {
    // Optimistic: remove from UI immediately, fire request in background
    setWidgets((prev: WidgetRecord[]) => prev.filter((w) => w.id !== id));
    await deleteWidget(id).catch(() => {}); // swallow errors — card already gone
  }, []);

  return { widgets, loading, error, addWidget, removeWidget };
}
```

- [ ] **Step 3: Add `onDelete` prop and × button to `packages/shell/src/components/WidgetCard.tsx`**

Replace the file:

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

interface WidgetCardProps {
  widget: WidgetRecord;
  onDelete: () => void;
}

export function WidgetCard({ widget: initialWidget, onDelete }: WidgetCardProps) {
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
        <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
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
        <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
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
      <button className="widget-card-delete" onClick={onDelete} aria-label="Delete widget">×</button>
      {React.createElement(tagName)}
    </div>
  );
}
```

- [ ] **Step 4: Pass `onDelete` in `packages/shell/src/components/Dashboard.tsx`**

Read the current file first, then update the `WidgetCard` usage to pass `onDelete`. The `Dashboard` component receives an `onDelete` prop (or you can thread `removeWidget` via the component).

The cleanest approach: pass `onDelete` through `Dashboard`. Replace `packages/shell/src/components/Dashboard.tsx`:

```tsx
import { WidgetCard } from "./WidgetCard";
import type { WidgetRecord } from "../api";

interface DashboardProps {
  widgets: WidgetRecord[];
  loading: boolean;
  onAddWidget: () => void;
  onDeleteWidget: (id: string) => void;
}

export function Dashboard({ widgets, loading, onAddWidget, onDeleteWidget }: DashboardProps) {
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
          <WidgetCard key={w.id} widget={w} onDelete={() => onDeleteWidget(w.id)} />
        ))}
      </div>
    </main>
  );
}
```

- [ ] **Step 5: Wire `removeWidget` in `packages/shell/src/App.tsx`**

Read `packages/shell/src/App.tsx`, then update the `Dashboard` usage to pass `onDeleteWidget`:

```tsx
import { useState } from "react";
import { useWidgets } from "./hooks/useWidgets";
import { Dashboard } from "./components/Dashboard";
import { CreateWidgetModal } from "./components/CreateWidgetModal";

export function App() {
  const { widgets, loading, addWidget, removeWidget } = useWidgets();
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
        onDeleteWidget={removeWidget}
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

- [ ] **Step 6: Add delete button CSS to `packages/shell/src/styles.css`**

Append to the end of `packages/shell/src/styles.css`:

```css
.widget-card-delete {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: none;
  background: rgba(0, 0, 0, 0.4);
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.15s, background 0.15s;
  z-index: 10;
}

.widget-card:hover .widget-card-delete,
.widget-card--loading:hover .widget-card-delete,
.widget-card--error:hover .widget-card-delete {
  opacity: 1;
}

.widget-card-delete:hover {
  background: rgba(243, 139, 168, 0.7);
  color: white;
}
```

Also add `position: relative` to `.widget-card`, `.widget-card--loading`, and `.widget-card--error` if not already present. Check the current styles — if `.widget-card` already has it, skip. If not, add:

```css
.widget-card,
.widget-card--loading,
.widget-card--error {
  position: relative;
}
```

- [ ] **Step 7: Typecheck the shell**

```bash
pnpm --filter @agent-dashboard/shell exec tsc --noEmit
```

Expected: no errors.

- [ ] **Step 8: Commit**

```bash
git add packages/shell/src/api.ts \
        packages/shell/src/hooks/useWidgets.ts \
        packages/shell/src/components/WidgetCard.tsx \
        packages/shell/src/components/Dashboard.tsx \
        packages/shell/src/components/App.tsx \
        packages/shell/src/styles.css 2>/dev/null || \
git add packages/shell/src/
git commit -m "feat(shell): delete button on WidgetCard, removeWidget in useWidgets"
```

---

## Task 4: Verify

- [ ] **Step 1: Run all backend tests**

```bash
pnpm --filter @agent-dashboard/backend test
```

Expected: all 10 tests PASS.

- [ ] **Step 2: Run static QC**

```bash
pnpm test:qc
```

Expected: exit 0.

- [ ] **Step 3: Deploy to cluster and smoke test**

```bash
pnpm cluster:update
```

Then port-forward and test:

```bash
kubectl port-forward -n agent-dashboard svc/backend 3001:3001 &
sleep 2

# Create a widget
ID=$(curl -s -X POST http://localhost:3001/api/widgets \
  -H "Content-Type: application/json" \
  -d '{"prompt":"test delete"}' | python3 -c "import sys,json; print(json.load(sys.stdin)['id'])")
echo "Created: $ID"

# Delete it
curl -s -o /dev/null -w "%{http_code}" -X DELETE "http://localhost:3001/api/widgets/$ID"
echo " (expect 204)"

# Confirm gone
curl -s -o /dev/null -w "%{http_code}" "http://localhost:3001/api/widgets/$ID"
echo " (expect 404)"
```

Expected: `204` then `404`.

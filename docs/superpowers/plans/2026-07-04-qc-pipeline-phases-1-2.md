# QC Pipeline Phases 1-2: Argo Infrastructure + Orchestrator Changes

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single-pod k8s Job pipeline with an Argo Workflow, so the pipeline runs through Argo with 5 steps. Phase 1 installs Argo and creates the WorkflowTemplate. Phase 2 switches JobDispatcher and JobWatcher from Jobs to Workflows. The pipeline runs once (no retry loop yet — that's phase 5).

**Architecture:** `JobDispatcher` creates an Argo `Workflow` from a `WorkflowTemplate` instead of a `batch/v1 Job`. `JobWatcher` watches `argoproj.io/v1alpha1/workflows` instead of `batch/v1/jobs`. `QueueConsumer` is unchanged — it still calls dispatch + watch. For phases 1-2, the WorkflowTemplate runs the *existing* single-pod `entrypoint.sh` (which does generate, build, and upload all in one step). The 5-step split (generate, static-qc, build, functional-qc, upload), the PVC, the retry loop, and the QC wiring come in later phases. This gets the Argo plumbing working end-to-end before we split the pipeline.

**Tech Stack:** Argo Workflows, k8s CustomResourceDefinition, `@kubernetes/client-node`, NestJS, vitest

---

## File Structure

**Infrastructure** (`k8s/`):
- Create: `k8s/argo-workflow-template.yaml` — the `widget-pipeline` WorkflowTemplate
- Modify: `k8s/orchestrator-rbac.yaml` — add Argo Workflow CRD permissions
- Modify: `scripts/cluster-up.sh` — install Argo Workflows via Helm + apply WorkflowTemplate
- Modify: `scripts/cluster-update.sh` — apply WorkflowTemplate on existing clusters

**Orchestrator** (`packages/orchestrator/`):
- Modify: `src/jobs/job-dispatcher.ts` — create Argo Workflow instead of k8s Job
- Modify: `src/jobs/job-watcher.ts` — watch Workflows instead of Jobs
- Modify: `src/store/widget-store.ts` — add `maxAttempts` to `WidgetRecord`
- Modify: `test/job-dispatcher.spec.ts` — update tests for Argo Workflow
- Modify: `src/queue/queue.consumer.ts` — pass `maxAttempts` to dispatch

**Backend** (`packages/backend/`):
- Modify: `src/widgets/widget-store.ts` — add `maxAttempts` to `WidgetRecord` + Redis hash
- Modify: `src/widgets/dto/create-widget.dto.ts` — add optional `maxAttempts`
- Modify: `src/widgets/widgets.controller.ts` — pass `maxAttempts` to `create`

---

## Task 1: Install Argo Workflows on the cluster

**Files:**
- Modify: `scripts/cluster-up.sh`

This task adds Argo Workflows installation to the cluster setup script. After this, Argo is installed on any fresh cluster created via `cluster-up.sh`.

- [ ] **Step 1: Add Argo Workflows installation to cluster-up.sh**

In `scripts/cluster-up.sh`, add this block after the Garage section (after line 108, before the `# ── Images` section):

```bash
# ── Argo Workflows ────────────────────────────────────────────────────────────
echo "==> Installing Argo Workflows via Helm"
helm repo add argo https://argoproj.github.io/argo-helm --force-update
helm install argo-workflows argo/argo-workflows \
  --namespace argo \
  --create-namespace \
  --set singleNamespace=true \
  --wait --timeout 120s
```

- [ ] **Step 2: Verify the script is valid bash**

Run: `bash -n scripts/cluster-up.sh`
Expected: no output (syntax OK)

- [ ] **Step 3: Commit**

```bash
git add scripts/cluster-up.sh
git commit -m "chore(infra): install Argo Workflows via Helm in cluster-up.sh"
```

---

## Task 2: Add Argo Workflow RBAC permissions for the orchestrator

**Files:**
- Modify: `k8s/orchestrator-rbac.yaml`

The orchestrator's ServiceAccount needs permissions to create, get, list, watch, and delete Argo Workflows in the `agent-jobs` namespace. Today it only has `batch` (Jobs) and `""` (pods, pods/log) permissions.

- [ ] **Step 1: Add Argo Workflow CRD permissions to the Role**

In `k8s/orchestrator-rbac.yaml`, the current Role is:

```yaml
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
```

Replace with (adding Argo Workflow rules):

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: orchestrator-agent-jobs
  namespace: agent-jobs
rules:
  - apiGroups: ["batch"]
    resources: ["jobs"]
    verbs: ["create", "get", "list", "watch", "delete"]
  - apiGroups: ["argoproj.io"]
    resources: ["workflows", "workflowtemplates"]
    verbs: ["create", "get", "list", "watch", "delete"]
  - apiGroups: [""]
    resources: ["pods", "pods/log"]
    verbs: ["get", "list", "watch"]
```

- [ ] **Step 2: Commit**

```bash
git add k8s/orchestrator-rbac.yaml
git commit -m "chore(k8s): add Argo Workflow CRD permissions to orchestrator RBAC"
```

---

## Task 3: Create the widget-pipeline WorkflowTemplate

**Files:**
- Create: `k8s/argo-workflow-template.yaml`

This is the Argo WorkflowTemplate that `JobDispatcher` references. For phases 1-2, the template runs a single step (the existing `entrypoint.sh` in the agent image) with the full pipeline collapsed into one pod. This gets the Argo plumbing working before we split into 5 steps (phase 3).

- [ ] **Step 1: Create the WorkflowTemplate**

Create `k8s/argo-workflow-template.yaml`:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: WorkflowTemplate
metadata:
  name: widget-pipeline
  namespace: agent-jobs
spec:
  serviceAccountName: ""  # set per-workflow by dispatcher (uses agent-jobs default)
  entrypoint: main
  arguments:
    parameters:
      - name: widget-id
      - name: prompt
      - name: attempt
        value: "1"
      - name: max-attempts
        value: "3"
      - name: error-context
        value: ""
      - name: previous-widget
        value: ""
  templates:
    - name: main
      steps:
        - - name: generate
            template: generate

    - name: generate
      container:
        image: agent-dashboard-agent:dev
        imagePullPolicy: Never
        command: ["/entrypoint.sh"]
        env:
          - name: WIDGET_ID
            value: "{{workflow.parameters.widget-id}}"
          - name: PROMPT
            value: "{{workflow.parameters.prompt}}"
          - name: ATTEMPT
            value: "{{workflow.parameters.attempt}}"
          - name: ERROR_CONTEXT
            value: "{{workflow.parameters.error-context}}"
          - name: PREVIOUS_WIDGET
            value: "{{workflow.parameters.previous-widget}}"
        envFrom:
          - secretRef:
              name: agent-llm-credentials
          - secretRef:
              name: garage-credentials
        resources:
          requests:
            cpu: "500m"
            memory: "1Gi"
          limits:
            cpu: "2"
            memory: "4Gi"
```

Note: For phases 1-2, this template runs the *existing* `entrypoint.sh` which does everything (generate, build, upload) in one pod. The QC steps, PVC, and retry loop will be added in later phases. The `ATTEMPT`, `ERROR_CONTEXT`, and `PREVIOUS_WIDGET` env vars are passed through but the current entrypoint doesn't read them yet (that's phase 4).

- [ ] **Step 2: Commit**

```bash
git add k8s/argo-workflow-template.yaml
git commit -m "chore(k8s): add widget-pipeline Argo WorkflowTemplate"
```

---

## Task 4: Add maxAttempts to WidgetRecord (backend + orchestrator)

**Files:**
- Modify: `packages/backend/src/widgets/widget-store.ts`
- Modify: `packages/backend/src/widgets/dto/create-widget.dto.ts`
- Modify: `packages/backend/src/widgets/widgets.controller.ts`
- Modify: `packages/orchestrator/src/store/widget-store.ts`
- Modify: `packages/backend/test/widget-store.spec.ts`
- Modify: `packages/backend/test/widgets.controller.spec.ts`

Add the `maxAttempts` field to `WidgetRecord` so it's configurable per widget. Default 3. Stored in Redis alongside the other fields. The backend's `create` endpoint accepts an optional `maxAttempts` in the request body.

- [ ] **Step 1: Add maxAttempts to backend WidgetRecord + store**

In `packages/backend/src/widgets/widget-store.ts`:

1. Add `maxAttempts` to the `WidgetRecord` interface (after `error?: string;`):

```ts
export interface WidgetRecord {
  id: string;
  prompt: string;
  status: WidgetStatus;
  artifactKey?: string;
  createdAt: string;
  error?: string;
  maxAttempts?: number;
}
```

2. Add `maxAttempts` to the `create` method signature in `ValkeyWidgetStore`:

Change the `create` method from:

```ts
  async create(prompt: string): Promise<WidgetRecord> {
    const id = randomUUID();
    const record: WidgetRecord = {
      id,
      prompt,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
```

to:

```ts
  async create(prompt: string, maxAttempts: number = 3): Promise<WidgetRecord> {
    const id = randomUUID();
    const record: WidgetRecord = {
      id,
      prompt,
      status: "pending",
      createdAt: new Date().toISOString(),
      maxAttempts,
    };
```

3. Add `maxAttempts` to `recordToHash`:

In the `recordToHash` function, add after the `error` line:

```ts
  if (r.maxAttempts !== undefined) h.maxAttempts = String(r.maxAttempts);
```

4. Add `maxAttempts` to `hashToRecord`:

In the `hashToRecord` function, add `maxAttempts` to the return object:

```ts
  return {
    id: h.id,
    prompt: h.prompt,
    status: h.status as WidgetStatus,
    createdAt: h.createdAt,
    artifactKey: h.artifactKey,
    error: h.error,
    maxAttempts: h.maxAttempts ? Number(h.maxAttempts) : undefined,
  };
```

5. Add `maxAttempts` to `InMemoryWidgetStore.create`:

Change the `create` method signature from:

```ts
  async create(prompt: string): Promise<WidgetRecord> {
    const record: WidgetRecord = {
      id: randomUUID(),
      prompt,
      status: "ready",
      artifactKey: "boilerplate",
      createdAt: new Date().toISOString(),
    };
```

to:

```ts
  async create(prompt: string, maxAttempts: number = 3): Promise<WidgetRecord> {
    const record: WidgetRecord = {
      id: randomUUID(),
      prompt,
      status: "ready",
      artifactKey: "boilerplate",
      createdAt: new Date().toISOString(),
      maxAttempts,
    };
```

6. Add `maxAttempts` to the `WidgetStore` interface:

Change:

```ts
export interface WidgetStore {
  list(): Promise<WidgetRecord[]>;
  create(prompt: string): Promise<WidgetRecord>;
  get(id: string): Promise<WidgetRecord | undefined>;
  getArtifact(id: string): Promise<WidgetArtifact | undefined>;
  delete(id: string): Promise<boolean>;
}
```

to:

```ts
export interface WidgetStore {
  list(): Promise<WidgetRecord[]>;
  create(prompt: string, maxAttempts?: number): Promise<WidgetRecord>;
  get(id: string): Promise<WidgetRecord | undefined>;
  getArtifact(id: string): Promise<WidgetArtifact | undefined>;
  delete(id: string): Promise<boolean>;
}
```

- [ ] **Step 2: Add maxAttempts to CreateWidgetDto**

In `packages/backend/src/widgets/dto/create-widget.dto.ts`, replace the content with:

```ts
export class CreateWidgetDto {
  prompt!: string;
  maxAttempts?: number;
}
```

- [ ] **Step 3: Pass maxAttempts from controller to store**

In `packages/backend/src/widgets/widgets.controller.ts`, change the `create` method from:

```ts
  @Post()
  async create(@Body() dto: CreateWidgetDto): Promise<WidgetRecord> {
    if (!dto.prompt || dto.prompt.trim().length === 0) {
      throw new BadRequestException("prompt is required");
    }
    return this.store.create(dto.prompt);
  }
```

to:

```ts
  @Post()
  async create(@Body() dto: CreateWidgetDto): Promise<WidgetRecord> {
    if (!dto.prompt || dto.prompt.trim().length === 0) {
      throw new BadRequestException("prompt is required");
    }
    return this.store.create(dto.prompt, dto.maxAttempts);
  }
```

- [ ] **Step 4: Add maxAttempts to orchestrator's WidgetRecord**

In `packages/orchestrator/src/store/widget-store.ts`, add `maxAttempts` to the `WidgetRecord` interface:

```ts
export interface WidgetRecord {
  id: string;
  prompt: string;
  status: WidgetStatus;
  artifactKey?: string;
  createdAt: string;
  error?: string;
  maxAttempts?: number;
}
```

And add `maxAttempts` to the `get` method's return:

```ts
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
```

- [ ] **Step 5: Run backend tests to verify they pass**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS (all existing tests — `maxAttempts` is optional with a default, so existing tests that don't pass it still work)

- [ ] **Step 6: Verify backend builds**

Run: `pnpm --filter @agent-dashboard/backend build`
Expected: builds with no errors

- [ ] **Step 7: Verify orchestrator builds**

Run: `pnpm --filter @agent-dashboard/orchestrator build`
Expected: builds with no errors

- [ ] **Step 8: Commit**

```bash
git add packages/backend/src/widgets/widget-store.ts packages/backend/src/widgets/dto/create-widget.dto.ts packages/backend/src/widgets/widgets.controller.ts packages/orchestrator/src/store/widget-store.ts
git commit -m "feat: add maxAttempts field to WidgetRecord (backend + orchestrator)"
```

---

## Task 5: Switch JobDispatcher to create Argo Workflows

**Files:**
- Modify: `packages/orchestrator/src/jobs/job-dispatcher.ts`
- Modify: `packages/orchestrator/test/job-dispatcher.spec.ts`

Replace the `batch/v1 Job` creation with Argo `Workflow` creation. The dispatcher builds a Workflow manifest that references the `widget-pipeline` WorkflowTemplate and submits it via the Argo custom resource API.

- [ ] **Step 1: Write the failing test**

Replace the entire content of `packages/orchestrator/test/job-dispatcher.spec.ts` with:

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { JobDispatcher } from "../src/jobs/job-dispatcher";

describe("JobDispatcher", () => {
  let createNamespacedCustomObjectMock: ReturnType<typeof vi.fn>;
  let dispatcher: JobDispatcher;

  beforeEach(() => {
    createNamespacedCustomObjectMock = vi.fn().mockResolvedValue({});
    vi.spyOn(require("@kubernetes/client-node").KubeConfig.prototype, "loadFromCluster")
      .mockImplementation(() => {});
    vi.spyOn(require("@kubernetes/client-node").KubeConfig.prototype, "makeApiClient")
      .mockReturnValue({});
    dispatcher = new JobDispatcher().withClients({
      customObjectsApi: {
        createNamespacedCustomObject: createNamespacedCustomObjectMock,
      },
    });
  });

  it("dispatch creates an Argo Workflow with correct metadata", async () => {
    await dispatcher.dispatch("widget-abc-123", "Show weather in Berlin");

    expect(createNamespacedCustomObjectMock).toHaveBeenCalledOnce();
    const args = createNamespacedCustomObjectMock.mock.calls[0][0];

    expect(args.group).toBe("argoproj.io");
    expect(args.version).toBe("v1alpha1");
    expect(args.namespace).toBe("agent-jobs");
    expect(args.plural).toBe("workflows");

    const workflow = args.body;
    expect(workflow.apiVersion).toBe("argoproj.io/v1alpha1");
    expect(workflow.kind).toBe("Workflow");
    expect(workflow.metadata.name).toBe("widget-widget-abc-123");
    expect(workflow.metadata.namespace).toBe("agent-jobs");
    expect(workflow.metadata.labels["widget-id"]).toBe("widget-abc-123");
  });

  it("dispatch references the widget-pipeline WorkflowTemplate", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const workflow = args.body;

    expect(workflow.spec.workflowTemplateRef.name).toBe("widget-pipeline");
  });

  it("dispatch passes widget-id and prompt as workflow parameters", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const params = args.body.spec.arguments.parameters;
    const paramMap = Object.fromEntries(params.map((p: any) => [p.name, p.value]));

    expect(paramMap["widget-id"]).toBe("widget-xyz");
    expect(paramMap["prompt"]).toBe("my prompt");
    expect(paramMap["attempt"]).toBe("1");
    expect(paramMap["max-attempts"]).toBe("3");
    expect(paramMap["error-context"]).toBe("");
    expect(paramMap["previous-widget"]).toBe("");
  });

  it("dispatch passes maxAttempts when provided", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt", 5);

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const params = args.body.spec.arguments.parameters;
    const paramMap = Object.fromEntries(params.map((p: any) => [p.name, p.value]));

    expect(paramMap["max-attempts"]).toBe("5");
  });

  it("dispatch defaults maxAttempts to 3 when not provided", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const params = args.body.spec.arguments.parameters;
    const paramMap = Object.fromEntries(params.map((p: any) => [p.name, p.value]));

    expect(paramMap["max-attempts"]).toBe("3");
  });

  it("dispatch sets activeDeadlineSeconds and ttlStrategy", async () => {
    await dispatcher.dispatch("widget-xyz", "my prompt");

    const args = createNamespacedCustomObjectMock.mock.calls[0][0];
    const workflow = args.body;

    expect(workflow.spec.activeDeadlineSeconds).toBe(900);
    expect(workflow.spec.ttlStrategy).toBeDefined();
    expect(workflow.spec.ttlStrategy.secondsAfterCompletion).toBe(600);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: FAIL — the test expects `customObjectsApi` but the current dispatcher has `batchV1Api`

- [ ] **Step 3: Write minimal implementation**

Replace the entire content of `packages/orchestrator/src/jobs/job-dispatcher.ts` with:

```ts
import { Injectable } from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";

export interface K8sClients {
  customObjectsApi: {
    createNamespacedCustomObject(args: {
      group: string;
      version: string;
      namespace: string;
      plural: string;
      body: unknown;
    }): Promise<unknown>;
  };
}

@Injectable()
export class JobDispatcher {
  private clients: K8sClients;

  constructor() {
    const kc = new k8s.KubeConfig();
    kc.loadFromCluster();
    const customObjectsApi = kc.makeApiClient(k8s.CustomObjectsApi);
    this.clients = {
      customObjectsApi: {
        createNamespacedCustomObject: (args) =>
          customObjectsApi.createNamespacedCustomObject(args) as Promise<unknown>,
      },
    };
  }

  withClients(clients: K8sClients): this {
    this.clients = clients;
    return this;
  }

  async dispatch(widgetId: string, prompt: string, maxAttempts: number = 3): Promise<void> {
    const workflowName = `widget-${widgetId}`;
    const workflow = {
      apiVersion: "argoproj.io/v1alpha1",
      kind: "Workflow",
      metadata: {
        name: workflowName,
        namespace: "agent-jobs",
        labels: { "widget-id": widgetId },
      },
      spec: {
        workflowTemplateRef: { name: "widget-pipeline" },
        arguments: {
          parameters: [
            { name: "widget-id", value: widgetId },
            { name: "prompt", value: prompt },
            { name: "attempt", value: "1" },
            { name: "max-attempts", value: String(maxAttempts) },
            { name: "error-context", value: "" },
            { name: "previous-widget", value: "" },
          ],
        },
        activeDeadlineSeconds: 900,
        ttlStrategy: { secondsAfterCompletion: 600 },
      },
    };

    await this.clients.customObjectsApi.createNamespacedCustomObject({
      group: "argoproj.io",
      version: "v1alpha1",
      namespace: "agent-jobs",
      plural: "workflows",
      body: workflow,
    });
    console.log(`Dispatched Argo Workflow: ${workflowName}`);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS (all JobDispatcher tests)

- [ ] **Step 5: Verify orchestrator builds**

Run: `pnpm --filter @agent-dashboard/orchestrator build`
Expected: builds with no errors

- [ ] **Step 6: Commit**

```bash
git add packages/orchestrator/src/jobs/job-dispatcher.ts packages/orchestrator/test/job-dispatcher.spec.ts
git commit -m "feat(orchestrator): JobDispatcher creates Argo Workflows instead of k8s Jobs"
```

---

## Task 6: Update QueueConsumer to pass maxAttempts

**Files:**
- Modify: `packages/orchestrator/src/queue/queue.consumer.ts`

The `QueueConsumer` reads the widget record from the store (which now includes `maxAttempts`) and passes it to `dispatcher.dispatch`. Today it calls `dispatch(widgetId, prompt)` — it needs to also pass `record.maxAttempts`.

- [ ] **Step 1: Update processWidget to pass maxAttempts**

In `packages/orchestrator/src/queue/queue.consumer.ts`, change the `processWidget` method from:

```ts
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
```

to:

```ts
  private async processWidget(widgetId: string): Promise<void> {
    const record = await this.store.get(widgetId);
    if (!record) {
      console.warn(`Widget ${widgetId} not found in store, skipping`);
      return;
    }

    console.log(`Processing widget ${widgetId}: "${record.prompt}"`);

    await this.store.setStatus(widgetId, "running");

    const workflowName = `widget-${widgetId}`;
    try {
      await this.dispatcher.dispatch(
        widgetId,
        record.prompt,
        record.maxAttempts ?? 3,
      );
      await this.watcher.watchJob(widgetId, workflowName);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Widget ${widgetId} dispatch/watch error: ${message}`);
      await this.store.setStatus(widgetId, "failed", { error: message });
    }
  }
```

Changes: `jobName` → `workflowName` (`widget-${widgetId}` instead of `widget-agent-${widgetId}`), and `dispatch` now receives `record.maxAttempts ?? 3`.

- [ ] **Step 2: Verify orchestrator builds**

Run: `pnpm --filter @agent-dashboard/orchestrator build`
Expected: builds with no errors

- [ ] **Step 3: Commit**

```bash
git add packages/orchestrator/src/queue/queue.consumer.ts
git commit -m "feat(orchestrator): QueueConsumer passes maxAttempts to dispatch"
```

---

## Task 7: Switch JobWatcher to watch Argo Workflows

**Files:**
- Modify: `packages/orchestrator/src/jobs/job-watcher.ts`

Replace the `batch/v1/jobs` informer with an `argoproj.io/v1alpha1/workflows` informer. The completion check changes from "Job conditions contain Complete/Failed" to "Workflow status.phase is Succeeded/Failed/Error".

- [ ] **Step 1: Update JobWatcher implementation**

Replace the entire content of `packages/orchestrator/src/jobs/job-watcher.ts` with:

```ts
import {
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from "@nestjs/common";
import * as k8s from "@kubernetes/client-node";
import { makeInformer, CHANGE, ERROR } from "@kubernetes/client-node";
import { OrchestratorWidgetStore } from "../store/widget-store";

interface PendingWatch {
  resolve: () => void;
  reject: (err: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface ArgoWorkflow {
  metadata?: {
    labels?: Record<string, string>;
  };
  status?: {
    phase?: string;
    message?: string;
  };
}

@Injectable()
export class JobWatcher
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private informer: k8s.Informer<ArgoWorkflow> | undefined;
  private readonly pending = new Map<string, PendingWatch>();
  private readonly kc: k8s.KubeConfig;

  constructor(private readonly store: OrchestratorWidgetStore) {
    this.kc = new k8s.KubeConfig();
    this.kc.loadFromCluster();
  }

  async onApplicationBootstrap(): Promise<void> {
    const customObjectsApi = this.kc.makeApiClient(k8s.CustomObjectsApi);

    this.informer = makeInformer<ArgoWorkflow>(
      this.kc,
      "/apis/argoproj.io/v1alpha1/namespaces/agent-jobs/workflows?labelSelector=widget-id",
      () =>
        customObjectsApi.listNamespacedCustomObject({
          group: "argoproj.io",
          version: "v1alpha1",
          namespace: "agent-jobs",
          plural: "workflows",
        }) as any,
    );

    this.informer.on(CHANGE, (workflow) => this.handleWorkflowEvent(workflow));

    this.informer.on(ERROR, (err) => {
      console.error("Workflow informer error (will reconnect):", err);
    });

    await this.informer.start();
    console.log("Workflow informer started, watching agent-jobs namespace");
  }

  async onApplicationShutdown(): Promise<void> {
    await this.informer?.stop();
    for (const [widgetId, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Orchestrator shutting down"));
      this.pending.delete(widgetId);
    }
  }

  async watchJob(widgetId: string, _workflowName: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(widgetId);
        reject(new Error(`Workflow for widget ${widgetId} timed out after 900s`));
      }, 900_000);

      this.pending.set(widgetId, { resolve, reject, timeout });
    });
  }

  private async handleWorkflowEvent(workflow: ArgoWorkflow): Promise<void> {
    const widgetId = workflow.metadata?.labels?.["widget-id"];
    if (!widgetId) return;

    const pending = this.pending.get(widgetId);
    if (!pending) return;

    const phase = workflow.status?.phase;
    if (phase !== "Succeeded" && phase !== "Failed" && phase !== "Error") return;

    this.pending.delete(widgetId);
    clearTimeout(pending.timeout);

    try {
      if (phase === "Succeeded") {
        await this.store.setStatus(widgetId, "ready", {
          artifactKey: `widgets/${widgetId}`,
        });
        console.log(`Widget ${widgetId} ready`);
        pending.resolve();
      } else {
        const message = workflow.status?.message ?? `Workflow ${phase}`;
        await this.store.setStatus(widgetId, "failed", { error: message });
        console.error(`Widget ${widgetId} failed: ${message}`);
        pending.resolve();
      }
    } catch (err) {
      pending.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
}
```

Key changes:
- Informer watches `argoproj.io/v1alpha1/workflows` instead of `batch/v1/jobs`
- `handleWorkflowEvent` checks `workflow.status.phase` (Succeeded/Failed/Error) instead of Job conditions
- Timeout reduced from 660s to 900s (matches the Workflow's `activeDeadlineSeconds`)
- `watchJob` signature unchanged (still takes `widgetId` and a name string) — QueueConsumer doesn't need to change

- [ ] **Step 2: Verify orchestrator builds**

Run: `pnpm --filter @agent-dashboard/orchestrator build`
Expected: builds with no errors

- [ ] **Step 3: Run all orchestrator tests**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS (all tests — JobWatcher has no existing unit tests, other tests are unaffected)

- [ ] **Step 4: Commit**

```bash
git add packages/orchestrator/src/jobs/job-watcher.ts
git commit -m "feat(orchestrator): JobWatcher watches Argo Workflows instead of k8s Jobs"
```

---

## Task 8: Apply the WorkflowTemplate to the cluster and update cluster scripts

**Files:**
- Modify: `scripts/cluster-up.sh`
- Modify: `scripts/cluster-update.sh`

The WorkflowTemplate needs to be applied to the cluster alongside the other k8s manifests. Also add it to the update script for when the cluster is already running.

- [ ] **Step 1: Add WorkflowTemplate to cluster-up.sh**

In `scripts/cluster-up.sh`, in the "k8s manifests" section (after `kubectl apply -f "$REPO_ROOT/k8s/orchestrator-deployment.yaml"`), add:

```bash
kubectl apply -f "$REPO_ROOT/k8s/argo-workflow-template.yaml"
```

- [ ] **Step 2: Check and update cluster-update.sh**

Read `scripts/cluster-update.sh` and add the WorkflowTemplate to the apply list there too (if the script applies manifests).

- [ ] **Step 3: Verify the script is valid bash**

Run: `bash -n scripts/cluster-up.sh`
Expected: no output (syntax OK)

- [ ] **Step 4: Commit**

```bash
git add scripts/cluster-up.sh scripts/cluster-update.sh
git commit -m "chore(infra): apply Argo WorkflowTemplate in cluster scripts"
```

---

## Task 9: Verify all tests pass and everything builds

**Files:** None (verification only)

- [ ] **Step 1: Run all orchestrator tests**

Run: `pnpm --filter @agent-dashboard/orchestrator test`
Expected: PASS (all tests)

- [ ] **Step 2: Run all backend tests**

Run: `pnpm --filter @agent-dashboard/backend test`
Expected: PASS (all tests)

- [ ] **Step 3: Run all shell tests**

Run: `pnpm --filter @agent-dashboard/shell test`
Expected: PASS (all tests)

- [ ] **Step 4: Build everything**

Run: `pnpm build:all`
Expected: builds with no errors

- [ ] **Step 5: Verify shell scripts are valid**

Run: `bash -n scripts/cluster-up.sh && bash -n scripts/cluster-update.sh && bash -n scripts/image-build.sh`
Expected: no output (all syntax OK)

- [ ] **Step 6: Final commit if any files are unstaged**

Run: `git status`
Expected: clean working tree (or commit remaining changes)

```bash
git add -A
git commit -m "chore: verify all tests pass for Argo pipeline phases 1-2"
```

# Design: Real Agent Loop (Slice 5)

**Date:** 2026-06-29
**Status:** Approved for implementation planning
**Parent design:** `DESIGN.md`, `DESIGN_ADDENDUM.md`
**Prior slices:**
- Slice 1 — widget runtime skeleton (shadow DOM, `{js, manifest}` artifact, Playwright QC harness)
- Slice 2 — static QC (ESLint AST rules)
- Slice 3 — end-to-end dashboard (NestJS backend + React SPA, stub agent)
- Slice 4 — k8s infrastructure (kind cluster, Dockerfile, port-forward access)

---

## 1. Goal & Scope

Replace the stub agent (which always returns the pre-baked artifact) with a real agent loop: a user prompt causes `pi` to write a `Widget.tsx`, Vite builds it, and the artifact is stored in object storage and served to the dashboard.

### In scope

- **Valkey** (Redis-compatible) as job queue + widget record store, deployed via Helm
- **Garage** (S3-compatible object store) as artifact store, deployed via Helm from git
- **`packages/agent`** — new Docker image containing `pi`, the widget skeleton, and an entrypoint that runs `pi` → `vite build` → uploads artifact to Garage
- **`packages/orchestrator`** — new NestJS app that dequeues from Valkey, dispatches k8s Jobs, watches them to completion, and updates Valkey records
- **`packages/backend`** changes — replace in-memory store with Valkey; artifact endpoints proxy from Garage
- **`packages/shell`** changes — `WidgetCard` polls for `status`, shows spinner while `pending/running`, mounts widget when `ready`, shows error on `failed`
- **LLM credentials** via k8s Secret + `.gitignored` file pattern
- **Updated cluster scripts** (`cluster:up.sh`, `cluster:update.sh`) for Helm installs + Garage layout init

### Out of scope (YAGNI)

- Playwright QC in the agent pipeline (Slice 6)
- Argo Workflows (future: replaces k8s Job dispatch in orchestrator)
- Tenant rate limiting (orchestrator structure accommodates it, not implemented)
- LLM proxy sidecar (direct API access via company proxy for now)
- Per-widget props / manifest-driven UI

---

## 2. Architecture

```
Browser → Backend (NestJS) ──RPUSH──→ Valkey queue
              ↑                              ↓
         GET /api/widgets/:id        Orchestrator (NestJS)
         (polls Valkey record)           BLPOP + admit
              ↑                              ↓
         Garage (S3)              k8s Job (agent-jobs ns)
         ← proxy artifact               ↓
                               Agent pod:
                               pi --mode json "<prompt>"
                               vite build
                               upload → Garage
                                    ↓
                             Job Complete/Failed
                                    ↓
                         Orchestrator watches Job
                         → updates Valkey record
                           status=ready|failed
```

**Data flow for a widget creation:**
1. `POST /api/widgets` — backend writes record to Valkey (`status=pending`), pushes `<id>` onto `widget:queue`, returns record to browser
2. Browser polls `GET /api/widgets/:id` — sees `status=pending`, shows spinner in `WidgetCard`
3. Orchestrator `BLPOP widget:queue`, creates k8s `Job` in `agent-jobs` namespace, updates record `status=running`
4. Agent pod: `pi --mode json "<prompt>"` writes `Widget.tsx` → `vite build` → uploads `widget.js` + `manifest.json` to Garage under `widgets/<id>/` → exits 0
5. Orchestrator watches Job; on `Complete`: sets `status=ready`, `artifactKey=widgets/<id>/`; on `Failed`: sets `status=failed`, `error=<reason>`
6. Browser poll sees `status=ready` → `GET /api/widgets/:id.js` → backend proxies from Garage → widget mounts

---

## 3. Infrastructure

All components run in the kind cluster.

| Component | Type | Namespace | How deployed |
|---|---|---|---|
| Valkey | StatefulSet | `agent-dashboard` | `helm install` from `valkey-io/valkey-helm` |
| Garage | StatefulSet | `garage` | `helm install` from Garage git repo |
| Backend | Deployment | `agent-dashboard` | existing, updated image |
| Orchestrator | Deployment | `agent-dashboard` | new, built into `agent-dashboard:dev` image |
| Agent Jobs | Job | `agent-jobs` | created at runtime by orchestrator |

### Valkey

Single-node, no persistence required (ephemeral for prototype). Installed via:
```bash
helm repo add valkey https://valkey.io/valkey-helm/
helm install valkey valkey/valkey --namespace agent-dashboard \
  --set replicaCount=1 \
  --set persistence.enabled=false
```

ClusterIP service: `valkey.agent-dashboard.svc.cluster.local:6379`

### Garage

Single replica, `replicationFactor: 1`. Installed from Garage git repo:
```bash
git clone https://git.deuxfleurs.fr/Deuxfleurs/garage /tmp/garage
helm install garage /tmp/garage/script/helm/garage \
  --create-namespace --namespace garage \
  --set garage.replicationFactor=1 \
  --set deployment.replicaCount=1
```

Post-install layout init (required before Garage accepts objects):
```bash
# Wait for pod, get node ID, assign layout, apply
NODE_ID=$(kubectl exec -n garage garage-0 -- garage status | grep 'NO ROLE' | awk '{print $1}')
kubectl exec -n garage garage-0 -- garage layout assign -z dc1 -c 1 "$NODE_ID"
kubectl exec -n garage garage-0 -- garage layout apply --version 1
# Create bucket + key
kubectl exec -n garage garage-0 -- garage bucket create widgets
KEY_INFO=$(kubectl exec -n garage garage-0 -- garage key create agent-key)
# Extract and store access/secret keys as a k8s Secret
```

ClusterIP service: `garage.garage.svc.cluster.local:3900` (S3 API port)

### Agent LLM credentials Secret

Pattern: committed template, gitignored real file.

`k8s/agent-llm-credentials.secret.yaml.template`:
```yaml
apiVersion: v1
kind: Secret
metadata:
  name: agent-llm-credentials
  namespace: agent-jobs
type: Opaque
stringData:
  PI_PROVIDER_BASE_URL: "https://your-proxy-base-url"
  PI_PROVIDER_API_KEY: "your-api-key-here"
```

`k8s/agent-llm-credentials.secret.yaml` — gitignored, created by developer.

`.gitignore` addition:
```
k8s/*.secret.yaml
```

`cluster:up.sh` applies this file early and exits with a clear error if missing.

---

## 4. Data Model (Valkey)

### Widget record (hash `widget:<id>`)

| Field | Type | Description |
|---|---|---|
| `id` | string | UUID |
| `prompt` | string | User prompt |
| `status` | enum | `pending \| running \| ready \| failed` |
| `artifactKey` | string | Garage prefix `widgets/<id>/` (set on `ready`) |
| `createdAt` | string | ISO timestamp |
| `error` | string | Error message (set on `failed`, optional) |

### Queue (list `widget:queue`)

Items are widget `<id>` strings. Backend `RPUSH`, orchestrator `BLPOP`.

### API response shape (`GET /api/widgets` and `GET /api/widgets/:id`)

```ts
interface WidgetRecord {
  id: string;
  prompt: string;
  status: 'pending' | 'running' | 'ready' | 'failed';
  artifactKey?: string;
  createdAt: string;
  error?: string;
}
```

---

## 5. New Package: `packages/agent`

A Docker image containing `pi`, the widget skeleton, and an entrypoint script.

### Dockerfile

- Base: `node:24-slim`
- Install `pi` globally: `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`
- Copy `packages/widget-skeleton/` source + run `pnpm install --frozen-lockfile` to vendor `node_modules`
- Bake in `~/.pi/agent/model.json` with env var interpolation for provider config
- Copy `entrypoint.sh`
- Entrypoint: `bash /entrypoint.sh`

### `model.json` (baked into image)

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

Exact config file path and schema to be verified against pi docs during implementation.

### `entrypoint.sh`

```bash
#!/usr/bin/env bash
set -euo pipefail

# 1. Copy skeleton to fresh workspace (avoid concurrent job collisions)
cp -r /skeleton /workspace
cd /workspace

# 2. Write AGENTS.md to constrain the agent
cat > AGENTS.md << 'EOF'
You are a widget-writing agent. Your ONLY task is to write a single file: src/Widget.tsx

Rules:
- Write only src/Widget.tsx — do not create, edit, or delete any other file
- Widget.tsx must export a default React component: `export default function Widget({ host }: { host: HostSDK })`
- Use only the `host` SDK for data (host.weather, etc.) — no raw fetch, localStorage, window, document, or other browser globals
- Use shadcn/ui components from @/components/ui/* for UI
- Use Tailwind classes for styling
- Do not use createPortal or document.body — overlays work automatically via shadcn

The prompt describes what the widget should display.
EOF

# 3. Run pi
pi --mode json "$PROMPT" 2>&1 | tee /tmp/pi-output.jsonl

# 4. Verify Widget.tsx was written
if [ ! -f src/Widget.tsx ]; then
  echo "ERROR: pi did not write src/Widget.tsx" >&2
  exit 1
fi

# 5. Build
pnpm build

# 6. Upload artifacts to Garage (S3-compatible)
node /upload.mjs
```

### `upload.mjs`

Uses `@aws-sdk/client-s3` to upload `dist/widget.js` and `dist/manifest.json` to:
- `s3://${GARAGE_BUCKET}/widgets/${WIDGET_ID}/widget.js`
- `s3://${GARAGE_BUCKET}/widgets/${WIDGET_ID}/manifest.json`

Endpoint: `${GARAGE_ENDPOINT}`, credentials from `GARAGE_ACCESS_KEY_ID` + `GARAGE_SECRET_ACCESS_KEY`.

### Environment variables (from k8s Job spec)

| Var | Source |
|---|---|
| `WIDGET_ID` | Job spec (set by orchestrator) |
| `PROMPT` | Job spec (set by orchestrator) |
| `PI_PROVIDER_BASE_URL` | `agent-llm-credentials` Secret |
| `PI_PROVIDER_API_KEY` | `agent-llm-credentials` Secret |
| `GARAGE_ENDPOINT` | ConfigMap or Job spec |
| `GARAGE_ACCESS_KEY_ID` | `garage-credentials` Secret |
| `GARAGE_SECRET_ACCESS_KEY` | `garage-credentials` Secret |
| `GARAGE_BUCKET` | Job spec (`widgets`) |

---

## 6. New Package: `packages/orchestrator`

A NestJS app with two responsibilities: job dispatch and job watching.

### Structure

```
packages/orchestrator/
├── package.json              # @agent-dashboard/orchestrator
├── tsconfig.json
├── nest-cli.json
└── src/
    ├── main.ts
    ├── app.module.ts
    ├── queue/
    │   ├── queue.module.ts
    │   └── queue.consumer.ts   # BLPOP loop → dispatch
    ├── jobs/
    │   ├── jobs.module.ts
    │   ├── job-dispatcher.ts   # creates k8s Job
    │   └── job-watcher.ts      # watches Job → updates Valkey
    └── store/
        ├── store.module.ts
        └── widget-store.ts     # Valkey record read/write
```

### Queue consumer

Runs `BLPOP widget:queue 5` in a loop. On item received: updates record `status=running`, calls `JobDispatcher.dispatch(id, prompt)`.

### Job dispatcher

Creates a k8s `Job` in `agent-jobs` namespace via `@kubernetes/client-node`. Job spec:
- `backoffLimit: 0` (no retries — failed = failed, agent can be re-prompted)
- `activeDeadlineSeconds: 600` (10 min hard ceiling)
- `ttlSecondsAfterFinished: 300`
- Single container: `agent-dashboard-agent:dev`, `imagePullPolicy: Never`
- `envFrom`: `agent-llm-credentials` Secret, `garage-credentials` Secret
- `env`: `WIDGET_ID`, `PROMPT`, `GARAGE_ENDPOINT`, `GARAGE_BUCKET`
- `automountServiceAccountToken: false`
- `securityContext`: `runAsNonRoot: true`, `runAsUser: 65534`

### Job watcher

After dispatching, watches the Job via k8s watch API until `Complete` or `Failed`:
- `Complete`: sets Valkey `status=ready`, `artifactKey=widgets/<id>/`
- `Failed`: sets Valkey `status=failed`, `error=<pod termination message or timeout>`

### RBAC

Orchestrator runs under a `ServiceAccount` with a `Role` in `agent-jobs` namespace:
- `create`, `get`, `watch`, `list` on `jobs` and `pods`

### Dockerfile

Orchestrator is built into the main `agent-dashboard:dev` image (same as backend) and started with a different command. The `cluster:up.sh` / k8s Deployment for the orchestrator uses `CMD ["node", "packages/orchestrator/dist/main.js"]`.

---

## 7. Backend Changes (`packages/backend`)

### Valkey store

Replace `InMemoryWidgetStore` with `ValkeyWidgetStore`:
- `create(prompt)` — writes hash to Valkey, pushes id to queue, returns record
- `list()` — scans `widget:*` keys, reads hashes
- `get(id)` — `HGETALL widget:<id>`
- `getArtifact(id)` — fetches `widgets/<id>/widget.js` and `widgets/<id>/manifest.json` from Garage via `@aws-sdk/client-s3`

### Artifact endpoints

`GET /api/widgets/:id.js` and `GET /api/widgets/:id.manifest` — check `status=ready`, proxy bytes from Garage. Return `404` if not ready yet.

### New endpoint

`GET /api/widgets/:id` — returns the full `WidgetRecord` including `status`. Used by the frontend polling loop.

---

## 8. Shell Changes (`packages/shell`)

### `WidgetCard` polling

When a widget record has `status=pending` or `status=running`:
- Show a spinner/placeholder card
- Poll `GET /api/widgets/:id` every 3 seconds
- On `status=ready`: load the widget script and mount `<ai-widget>`
- On `status=failed`: show error state in card

### `useWidgets` hook

Already fetches the list on mount. After `addWidget` returns a `pending` record, the new card handles its own polling independently.

---

## 9. k8s Manifests & Scripts

### New manifests

- `k8s/orchestrator-deployment.yaml` — Deployment for the orchestrator
- `k8s/orchestrator-rbac.yaml` — ServiceAccount, Role, RoleBinding for orchestrator in `agent-jobs`
- `k8s/agent-llm-credentials.secret.yaml.template` — committed template
- `k8s/garage-credentials.secret.yaml` — created by `cluster:up.sh` from Garage key output (gitignored)

### Updated `cluster:up.sh`

Order of operations:
1. Preflight: check `k8s/agent-llm-credentials.secret.yaml` exists, else exit with instructions
2. Create kind cluster
3. `helm install valkey`
4. `helm install garage` + wait for pod + layout init + bucket/key creation → write `k8s/garage-credentials.secret.yaml`
5. Build + load `agent-dashboard:dev` and `agent-dashboard-agent:dev` images
6. Apply all k8s manifests (namespaces, secrets, deployments, RBAC)
7. Wait for backend + orchestrator ready
8. Smoke test: `POST /api/widgets` with a test prompt, poll until `status=ready`

### Updated `cluster:update.sh`

Rebuilds and reloads both images, re-applies manifests, rollout restarts backend + orchestrator.

---

## 10. Secret Management

| Secret | Namespace | Contents | Created by |
|---|---|---|---|
| `agent-llm-credentials` | `agent-jobs` | `PI_PROVIDER_BASE_URL`, `PI_PROVIDER_API_KEY` | Developer (copy template, fill in, gitignored) |
| `garage-credentials` | `agent-jobs` | `GARAGE_ACCESS_KEY_ID`, `GARAGE_SECRET_ACCESS_KEY` | `cluster:up.sh` (generated from Garage key create) |
| `garage-credentials` | `agent-dashboard` | same contents — second copy for backend + orchestrator | `cluster:up.sh` (applied to both namespaces) |

`.gitignore` additions:
```
k8s/*.secret.yaml
```

---

## 11. Future Upgrade Path

This slice is designed so the following are module-level swaps, not rewrites:

| Future change | What changes |
|---|---|
| Argo Workflows | `job-dispatcher.ts` creates `Workflow` CRD instead of `Job`; `job-watcher.ts` watches `Workflow` instead of `Job` |
| Tenant rate limiting | `queue.consumer.ts` adds admission check before dispatch |
| Playwright QC | Agent entrypoint adds QC step; or a second Argo workflow step |
| LLM proxy sidecar | Agent Job pod spec adds sidecar container; env vars rerouted |

---

## 12. Open Decisions / TODO

- [ ] Verify exact pi `model.json` config file path (`~/.pi/agent/model.json` or similar)
- [ ] Verify pi env var interpolation syntax in `model.json`
- [ ] Verify pi model name format for `claude-sonnet-4-6` via Anthropic provider
- [ ] Confirm Garage S3 port (3900 is the default S3 API port)
- ~~Decide whether orchestrator Dockerfile is separate or shares the backend image with different CMD~~ — **resolved**: orchestrator is built into the same `agent-dashboard:dev` image as the backend (monorepo build), deployed as a separate k8s Deployment with `command: ["node", "packages/orchestrator/dist/main.js"]`
- [ ] AGENTS.md content refinement — constrain pi more precisely to widget authoring contract

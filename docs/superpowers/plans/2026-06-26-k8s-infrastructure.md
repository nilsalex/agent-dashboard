# k8s Infrastructure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy the agent-dashboard backend to a local kind cluster accessible by IP, using Gateway API for HTTP routing, with NetworkPolicy scaffolding for future sandboxed agent jobs.

**Architecture:** A multi-stage Dockerfile builds the full monorepo (widget → shell SPA → NestJS backend) and produces a minimal runtime image. kind runs the cluster; `cloud-provider-kind` runs as a host process and assigns real IPs to `LoadBalancer` services and `Gateway` resources. A `Gateway` + `HTTPRoute` expose the backend at a bare IP — no hostname required. A default-deny egress `NetworkPolicy` on the `agent-jobs` namespace is planted now as the sandbox groundwork.

**Tech Stack:** Docker (multi-stage), kind 0.31, kubectl 1.36, cloud-provider-kind, Kubernetes Gateway API v1, NixOS (`nix shell` for kind/kubectl/cloud-provider-kind). All k8s tools available via `nix shell nixpkgs#...`.

---

## File Structure

### New files
```
Dockerfile                          # multi-stage: build monorepo → minimal runtime image
k8s/
  namespace.yaml                    # agent-dashboard + agent-jobs namespaces
  deployment.yaml                   # backend Deployment (1 replica)
  service.yaml                      # ClusterIP Service → backend pods
  gateway.yaml                      # GatewayClass + Gateway (HTTP :80)
  httproute.yaml                    # HTTPRoute: all traffic → backend service
  network-policy.yaml               # default-deny egress for agent-jobs namespace
scripts/
  cluster-up.sh                     # create cluster, start cloud-provider-kind, load image, apply manifests, print IP
  cluster-down.sh                   # delete kind cluster, kill cloud-provider-kind
  image-build.sh                    # docker build + kind load docker-image
```

### Modified files
```
flake.nix                           # add kind, kubectl, cloud-provider-kind to devShell packages
package.json                        # add cluster:up, cluster:down, image:build, image:load scripts
.gitignore                          # ignore cloud-provider-kind log file
```

---

## Task 1: Add k8s tooling to nix flake

**Files:**
- Modify: `flake.nix`
- Modify: `.gitignore`

- [ ] **Step 1: Add kind, kubectl, cloud-provider-kind to flake packages**

Edit `flake.nix`. Replace the `packages` list in the `devShell`:

```nix
packages = with pkgs; [
  nodejs_24
  pnpm
  kind
  kubectl
  cloud-provider-kind
];
```

- [ ] **Step 2: Add cloud-provider-kind log to .gitignore**

Append to `.gitignore`:

```
# cloud-provider-kind runtime log
cloud-provider-kind.log
```

- [ ] **Step 3: Verify tools resolve**

```bash
nix shell --run "kind version && kubectl version --client --short && cloud-provider-kind --version"
```

Expected: version lines for all three tools printed without error.

> Note: `cloud-provider-kind` may print its version differently — just confirm it runs without error.

- [ ] **Step 4: Commit**

```bash
git add flake.nix flake.lock .gitignore
git commit -m "chore(infra): add kind, kubectl, cloud-provider-kind to nix devShell"
```

---

## Task 2: Dockerfile

**Files:**
- Create: `Dockerfile`

- [ ] **Step 1: Create `Dockerfile`**

```dockerfile
# ── Stage 1: build ────────────────────────────────────────────────────────────
FROM node:24-slim AS builder

# Install pnpm
RUN npm install -g pnpm@latest

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/runtime/package.json         packages/runtime/
COPY packages/widget-skeleton/package.json packages/widget-skeleton/
COPY packages/shell/package.json           packages/shell/
COPY packages/backend/package.json         packages/backend/
COPY packages/qc/package.json              packages/qc/

RUN pnpm install --frozen-lockfile

# Copy source
COPY . .

# Build: widget → shell SPA → backend
RUN pnpm build:widget
RUN pnpm --filter @agent-dashboard/shell build
RUN pnpm --filter @agent-dashboard/backend build

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
FROM node:24-slim AS runtime

WORKDIR /app

# Copy only what the backend needs to run
COPY --from=builder /app/packages/backend/dist         ./packages/backend/dist
COPY --from=builder /app/packages/backend/package.json ./packages/backend/package.json
COPY --from=builder /app/packages/backend/node_modules ./packages/backend/node_modules
COPY --from=builder /app/packages/shell/dist           ./packages/shell/dist
COPY --from=builder /app/packages/widget-skeleton/dist ./packages/widget-skeleton/dist
COPY --from=builder /app/node_modules                  ./node_modules
COPY --from=builder /app/package.json                  ./package.json

# Non-root user
RUN useradd --system --no-create-home appuser
USER appuser

EXPOSE 3001
CMD ["node", "packages/backend/dist/main.js"]
```

- [ ] **Step 2: Build the image locally to verify**

```bash
docker build -t agent-dashboard:dev .
```

Expected: build completes, final image tagged `agent-dashboard:dev`.

> This will take a few minutes on first run. If it fails on `pnpm install --frozen-lockfile`, check that `pnpm-lock.yaml` is up to date.

- [ ] **Step 3: Smoke test the image**

```bash
docker run --rm -p 3001:3001 agent-dashboard:dev &
sleep 3
curl -s http://localhost:3001/api/widgets
kill %1
```

Expected: `[]` returned from the API.

- [ ] **Step 4: Commit**

```bash
git add Dockerfile
git commit -m "chore(infra): multi-stage Dockerfile — build monorepo, minimal runtime image"
```

---

## Task 3: Kubernetes manifests

**Files:**
- Create: `k8s/namespace.yaml`
- Create: `k8s/deployment.yaml`
- Create: `k8s/service.yaml`
- Create: `k8s/gateway.yaml`
- Create: `k8s/httproute.yaml`
- Create: `k8s/network-policy.yaml`

- [ ] **Step 1: Create `k8s/namespace.yaml`**

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: agent-dashboard
---
apiVersion: v1
kind: Namespace
metadata:
  name: agent-jobs
  labels:
    # Future sandboxed agent jobs run here under default-deny egress
    purpose: agent-sandbox
```

- [ ] **Step 2: Create `k8s/deployment.yaml`**

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: backend
  namespace: agent-dashboard
spec:
  replicas: 1
  selector:
    matchLabels:
      app: backend
  template:
    metadata:
      labels:
        app: backend
    spec:
      securityContext:
        runAsNonRoot: true
      containers:
        - name: backend
          image: agent-dashboard:dev
          imagePullPolicy: Never   # loaded via kind load, not pulled from registry
          ports:
            - containerPort: 3001
          readinessProbe:
            httpGet:
              path: /api/widgets
              port: 3001
            initialDelaySeconds: 2
            periodSeconds: 5
          resources:
            requests:
              cpu: "100m"
              memory: "128Mi"
            limits:
              cpu: "500m"
              memory: "256Mi"
```

- [ ] **Step 3: Create `k8s/service.yaml`**

```yaml
apiVersion: v1
kind: Service
metadata:
  name: backend
  namespace: agent-dashboard
spec:
  selector:
    app: backend
  ports:
    - port: 3001
      targetPort: 3001
```

- [ ] **Step 4: Create `k8s/gateway.yaml`**

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: dashboard-gateway
  namespace: agent-dashboard
spec:
  gatewayClassName: cloud-provider-kind
  listeners:
    - name: http
      port: 80
      protocol: HTTP
```

- [ ] **Step 5: Create `k8s/httproute.yaml`**

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: dashboard
  namespace: agent-dashboard
spec:
  parentRefs:
    - name: dashboard-gateway
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /
      backendRefs:
        - name: backend
          port: 3001
```

- [ ] **Step 6: Create `k8s/network-policy.yaml`**

```yaml
# Default-deny all egress from agent-jobs namespace.
# Agent job pods will have no network access except what is explicitly allowed.
# LLM proxy access will be added here when the agent job slice is implemented.
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-egress
  namespace: agent-jobs
spec:
  podSelector: {}       # applies to all pods in the namespace
  policyTypes:
    - Egress
  egress: []            # no egress allowed
```

- [ ] **Step 7: Commit**

```bash
git add k8s/
git commit -m "chore(infra): k8s manifests — namespace, deployment, service, gateway, httproute, network-policy"
```

---

## Task 4: cluster scripts

**Files:**
- Create: `scripts/cluster-up.sh`
- Create: `scripts/cluster-down.sh`
- Create: `scripts/image-build.sh`
- Modify: `package.json`

- [ ] **Step 1: Create `scripts/image-build.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

IMAGE="agent-dashboard:dev"

echo "==> Building Docker image: $IMAGE"
docker build -t "$IMAGE" .

echo "==> Loading image into kind cluster"
kind load docker-image "$IMAGE"

echo "==> Done. Image $IMAGE is available in the cluster."
```

Make it executable:

```bash
chmod +x scripts/image-build.sh
```

- [ ] **Step 2: Create `scripts/cluster-up.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

echo "==> Creating kind cluster"
kind create cluster --name agent-dashboard

echo "==> Installing Gateway API CRDs"
kubectl apply -f https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.2.1/standard-install.yaml

echo "==> Building and loading image"
"$(dirname "$0")/image-build.sh"

echo "==> Applying k8s manifests"
kubectl apply -f k8s/namespace.yaml
kubectl apply -f k8s/deployment.yaml
kubectl apply -f k8s/service.yaml
kubectl apply -f k8s/gateway.yaml
kubectl apply -f k8s/httproute.yaml
kubectl apply -f k8s/network-policy.yaml

echo "==> Starting cloud-provider-kind (background)"
cloud-provider-kind > cloud-provider-kind.log 2>&1 &
echo $! > .cloud-provider-kind.pid
echo "    PID: $(cat .cloud-provider-kind.pid) — logs: cloud-provider-kind.log"

echo "==> Waiting for backend to be ready"
kubectl wait --namespace agent-dashboard \
  --for=condition=available deployment/backend \
  --timeout=120s

echo "==> Waiting for Gateway IP to be assigned"
for i in $(seq 1 30); do
  GW_IP=$(kubectl get gateway dashboard-gateway -n agent-dashboard \
    -o jsonpath='{.status.addresses[0].value}' 2>/dev/null || true)
  if [ -n "$GW_IP" ]; then
    break
  fi
  echo "    waiting... ($i/30)"
  sleep 2
done

if [ -z "$GW_IP" ]; then
  echo "ERROR: Gateway IP not assigned after 60s. Check cloud-provider-kind.log"
  exit 1
fi

echo ""
echo "==> Cluster ready!"
echo "    Dashboard:  http://$GW_IP"
echo "    API:        http://$GW_IP/api/widgets"
echo ""

echo "==> Smoke test"
curl -sf "http://$GW_IP/api/widgets" && echo " ✓ API responds"
```

Make it executable:

```bash
chmod +x scripts/cluster-up.sh
```

- [ ] **Step 3: Create `scripts/cluster-down.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

echo "==> Stopping cloud-provider-kind"
if [ -f .cloud-provider-kind.pid ]; then
  kill "$(cat .cloud-provider-kind.pid)" 2>/dev/null || true
  rm .cloud-provider-kind.pid
fi

echo "==> Deleting kind cluster"
kind delete cluster --name agent-dashboard

echo "==> Done."
```

Make it executable:

```bash
chmod +x scripts/cluster-down.sh
```

- [ ] **Step 4: Add scripts to root `package.json`**

Read current `package.json` first, then update the `scripts` section to add:

```json
"image:build": "bash scripts/image-build.sh",
"cluster:up":  "bash scripts/cluster-up.sh",
"cluster:down": "bash scripts/cluster-down.sh"
```

The full updated `scripts` block:

```json
"scripts": {
  "build:widget":   "pnpm --filter @agent-dashboard/widget-skeleton build",
  "dev:shell":      "pnpm --filter @agent-dashboard/shell dev",
  "dev:backend":    "pnpm --filter @agent-dashboard/backend dev",
  "build:backend":  "pnpm --filter @agent-dashboard/backend build",
  "build:all":      "pnpm build:widget && pnpm --filter @agent-dashboard/shell build && pnpm build:backend",
  "serve":          "pnpm build:all && pnpm --filter @agent-dashboard/backend start",
  "dev":            "pnpm build:widget && concurrently \"pnpm dev:shell\" \"pnpm dev:backend\"",
  "test:qc":        "pnpm --filter @agent-dashboard/qc test",
  "test:e2e":       "playwright test",
  "test":           "pnpm test:qc && pnpm test:e2e",
  "image:build":    "bash scripts/image-build.sh",
  "cluster:up":     "bash scripts/cluster-up.sh",
  "cluster:down":   "bash scripts/cluster-down.sh"
}
```

- [ ] **Step 5: Add pid file to .gitignore**

Append to `.gitignore`:

```
.cloud-provider-kind.pid
```

- [ ] **Step 6: Commit**

```bash
git add scripts/ package.json .gitignore
git commit -m "chore(infra): cluster-up/down/image-build scripts, pnpm cluster:* aliases"
```

---

## Task 5: End-to-end verification

- [ ] **Step 1: Bring the cluster up**

```bash
pnpm cluster:up
```

Expected output ends with:
```
==> Cluster ready!
    Dashboard:  http://<IP>
    API:        http://<IP>/api/widgets

==> Smoke test
[]  ✓ API responds
```

> `cloud-provider-kind` must be running on the host for the Gateway IP to be assigned. If it was already running from a previous attempt, kill it first: `kill $(cat .cloud-provider-kind.pid)`.

- [ ] **Step 2: Verify the SPA is served**

```bash
GW_IP=$(kubectl get gateway dashboard-gateway -n agent-dashboard \
  -o jsonpath='{.status.addresses[0].value}')
curl -s "http://$GW_IP/" | grep -o '<title>.*</title>'
```

Expected: `<title>Agent Dashboard</title>`

- [ ] **Step 3: Verify NetworkPolicy blocks egress from agent-jobs**

```bash
# Launch a test pod in agent-jobs namespace
kubectl run egress-test --image=curlimages/curl:latest \
  --namespace=agent-jobs --restart=Never \
  -- curl --max-time 5 https://example.com

# Check logs — should time out or be refused
kubectl logs egress-test --namespace=agent-jobs
kubectl delete pod egress-test --namespace=agent-jobs
```

Expected: curl fails/times out (no egress from agent-jobs namespace).

- [ ] **Step 4: Tear down**

```bash
pnpm cluster:down
```

Expected: cluster deleted, cloud-provider-kind stopped.

- [ ] **Step 5: Commit**

```bash
git add -A
git status
# Should be clean. If there are any generated files, add to .gitignore.
git commit -m "chore(infra): verified kind cluster + Gateway API + NetworkPolicy" --allow-empty
```

---

## Notes

**Gateway API CRDs:** `cluster-up.sh` installs them from the upstream release URL. This requires internet access during cluster setup (one-time). The CRDs are standard-channel v1.2.1 which matches the `cloud-provider-kind` GatewayClass implementation.

**`imagePullPolicy: Never`:** The backend deployment uses `imagePullPolicy: Never` because the image is loaded directly into kind via `kind load docker-image`. If you change the image name or rebuild, re-run `pnpm image:build` and then `kubectl rollout restart deployment/backend -n agent-dashboard`.

**Updating the running cluster after code changes:**
```bash
pnpm image:build
kubectl rollout restart deployment/backend -n agent-dashboard
kubectl rollout status deployment/backend -n agent-dashboard
```

**cloud-provider-kind:** Runs as a host process (not inside the cluster). It needs Docker socket access. On NixOS it is available in the devShell after the flake update in Task 1.

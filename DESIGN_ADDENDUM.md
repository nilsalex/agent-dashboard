# Design Document — Addendum: Agent Execution & Orchestration

## 11. Agent Execution Model

### 11.1 Isolation principle
The coding agent (e.g. **pi**) runs **untrusted, LLM-generated intent**. It executes with **no network access**. Its *only* egress is a brokered LLM channel over a **Unix domain socket** to a proxy sidecar. Principle throughout: **remove capabilities, don't merely deny them.**

### 11.2 Components
- **Agent container** — runs pi + the fixed widget skeleton (wrapper, patched shadcn, Vite/Tailwind/Playwright). Network-dead. Non-root, read-only rootfs, dropped caps.
- **Proxy sidecar** — sole egress point; exposes a Unix socket for LLM requests, holds the provider credentials (never in the agent), enforces policy, audits, accounts cost. *(Proxy + pi plugin already prototyped.)*
- **Channel** — Unix socket via shared volume. Filesystem-scoped, no port/DNS, attributable per job.

### 11.3 Proxy = security-critical egress broker
Treat the agent as adversarial; the socket is its entire window out:
- **Strict LLM-request validation**; reject use as a generic tunnel.
- **Proxy owns ALL destination decisions.** Any agent-supplied hint (model/endpoint) is allowlisted. Block cloud-metadata (`169.254.169.254`) and internal-service SSRF pivots.
- **Egress allowlist** from the sidecar to provider endpoints only.
- **One socket per job** for cost attribution / audit / blast-radius containment.
- **Cancellation drops in-flight LLM calls** when the orchestrator kills a job.

### 11.4 Resource containment (a looping agent must not harm the host)
- CPU / memory / **PID** limits; disk/ephemeral-storage quota.
- **Hard wall-clock timeout**, enforced by orchestrator (not trusted to agent).
- Read-only rootfs; writes confined to a scratch mount.

### 11.5 Playwright / Chromium
- Browsers **pre-baked** into the image (`PLAYWRIGHT_BROWSERS_PATH`) — no network to download.
- Run Chromium `--no-sandbox` (the container/runtime *is* the sandbox) — but **validate under the chosen k8s RuntimeClass early**; this is the likeliest surprise.

### 11.6 Artifact handoff (no network!)
Verified `{js, manifest}` (CSS inlined into `js`) leaves the agent via a **shared scratch volume**, never a network call. The socket is for **LLM egress only**; artifact extraction is filesystem-based (see §12.4).

### 11.7 Offline integrity
Fully self-contained image: pinned/vendored `node_modules`, pre-baked browsers, fixed skeleton. `--network none` (Docker) / deny-all policy (k8s) is itself the **test that the offline story is complete** — anything missing fails hard.

## 12. Orchestration on Kubernetes

### 12.1 Mapping

| Design element | k8s primitive |
|---|---|
| Per-prompt agent run | **Job** (`restartPolicy: Never`, `backoffLimit: 0`) |
| Agent + proxy sidecar | Two containers in **one Pod** |
| Unix socket channel | Shared `emptyDir` (filesystem, not network) |
| Network isolation | **Deny-all NetworkPolicy** + RuntimeClass |
| Artifact handoff | Shared `emptyDir`, read by uploader sidecar |
| Resource caps | `resources.limits`, `ephemeral-storage`, `emptyDir.sizeLimit` |
| Hard timeout | `activeDeadlineSeconds` |
| Auto-cleanup | `ttlSecondsAfterFinished` |
| Untrusted code | `securityContext` + **gVisor/Kata RuntimeClass** |

### 12.2 The key k8s caveat: no per-container `--network none`
All containers in a Pod **share one network namespace**, so the agent can't be netns-isolated from the proxy while sharing the Pod. Resolution:
- Keep **agent + proxy in one Pod** (socket via `emptyDir`).
- Apply a **deny-all egress NetworkPolicy**; only the proxy egresses, to **allowlisted LLM endpoints** (Cilium **FQDN/L7 policy**, e.g. allow only `api.<provider>.com`, is ideal).
- **Verify the CNI actually enforces egress** (Calico/Cilium yes; some don't — a silently-unenforced policy is the worst case).
- Recover the "capability removed, not denied" property with a **RuntimeClass sandbox (gVisor**, or **Kata** for VM-grade isolation / better Chromium compat).
- **`automountServiceAccountToken: false`** — non-negotiable; otherwise the untrusted agent can reach the kube-apiserver (worse than internet egress). Use a near-zero-permission ServiceAccount.

### 12.3 Pod spec (shape)

```yaml
apiVersion: batch/v1
kind: Job
metadata: { name: widget-job-<id> }
spec:
  backoffLimit: 0
  activeDeadlineSeconds: 900        # hard ceiling
  ttlSecondsAfterFinished: 600
  template:
    spec:
      runtimeClassName: gvisor       # syscall sandbox (validate w/ Chromium)
      restartPolicy: Never
      automountServiceAccountToken: false
      enableServiceLinks: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        fsGroup: 10001
        seccompProfile: { type: RuntimeDefault }
      volumes:
        - { name: egress-sock, emptyDir: {} }
        - { name: scratch, emptyDir: { sizeLimit: 2Gi } }
      containers:
        - name: agent
          image: registry/pi-agent:pinned   # offline, browsers baked, skeleton inside
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: { drop: ["ALL"] }
          resources:
            requests: { cpu: "1", memory: 2Gi }
            limits:   { cpu: "2", memory: 4Gi, ephemeral-storage: 2Gi }
          volumeMounts:
            - { name: egress-sock, mountPath: /run/egress }
            - { name: scratch, mountPath: /workspace }
        - name: llm-proxy
          image: registry/llm-proxy:pinned
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: { drop: ["ALL"] }
          resources:
            limits: { cpu: "500m", memory: 512Mi }
          volumeMounts:
            - { name: egress-sock, mountPath: /run/egress }
```

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: agent-deny-all }
spec:
  podSelector: { matchLabels: { app: widget-agent } }
  policyTypes: [Ingress, Egress]
  ingress: []
  egress: []   # narrow allow for proxy → provider only (prefer Cilium FQDN policy)
```

### 12.4 Artifact extraction
- Agent writes `{js, manifest}` (CSS inlined into `js`) to the `scratch` `emptyDir`.
- A **trusted uploader sidecar** — egress allowed **only** to the object store (MinIO/S3), **not** the agent — reads `scratch` after the agent's main process exits and pushes the artifact to the **widget store**.
- Agent itself stays network-dead. Avoid `kubectl exec`/cp extraction (added security weight).

### 12.5 Operational concerns
- **Backend → k8s:** NestJS creates `Job` objects via `@kubernetes/client-node`; drives lifecycle via **watch** APIs (not poll loops); streams Pod logs for the live "watch the agent build it" demo.
- **Latency / warm pool:** Pod startup (image pull, gVisor init, Chromium warm-up) costs seconds. Use a **warm pool** of pre-started Pods and/or a **DaemonSet image pre-puller** for snappy demos. `ttlSecondsAfterFinished` prevents Job pile-up.
- **Scheduling isolation:** dedicated **tainted node pool** for agent Jobs so untrusted, resource-hungry workloads can't disrupt shell/backend Pods and nodes can be sized for build+Chromium load.

## Architecture (updated, end-to-end)

```mermaid
graph TD
    SH[SPA shell - Vite/React] -->|prompt → start job| API[NestJS API]
    API --> K8S[k8s: create Job, watch]
    K8S --> POD
    subgraph POD [Agent Job Pod - deny-all netpol + gVisor]
      AG["Agent container (pi)<br/>network-dead, non-root, ro-rootfs"]
      PX["LLM proxy sidecar<br/>(sole egress)"]
      UP["Uploader sidecar<br/>(egress: object store only)"]
      AG -- "Unix socket (LLM)" --> PX
      AG -- "scratch volume {js,manifest} (CSS inlined)" --> UP
    end
    PX -->|FQDN-allowlisted egress| LLM[(LLM provider)]
    UP -->|artifact| STORE[(Widget store / object storage)]
    API -->|list / fetch| STORE
    API -->|stream logs/progress| SH
    SH --> WC["Widget runtime: custom element + shadow DOM"]
    WC -->|load artifact| STORE
```

## Open Decisions / TODO (updated)

Carried over:
- [ ] Widget data model (presentational vs. data-owning) — drives SDK + security depth
- [ ] Widget persistence: ephemeral vs. saved registry
- [ ] Failure UX when agent can't produce a working widget
- [ ] Shared-React vs. per-widget bundling
- [ ] Curated demo prompts + open-ended prompting
- [ ] Verify Radix-in-shadow focus-trap/outside-click; Ark UI fallback

New (agent/orchestration):
- [ ] **Confirm CNI enforces egress NetworkPolicy** (Calico/Cilium); prefer Cilium FQDN egress for the proxy
- [ ] **Validate Chromium `--no-sandbox` under gVisor**; fall back to Kata if painful
- [ ] Proxy hardening: request validation, destination allowlist, metadata/SSRF blocks, per-job socket, cancellation
- [ ] Resource sizing: CPU/mem/PID/ephemeral-storage limits for build+Chromium load
- [ ] Warm-pool / image pre-puller strategy for demo latency
- [ ] Object-store choice (MinIO vs. S3) + uploader-sidecar egress policy
- [ ] Job lifecycle state machine in NestJS (create → watch → stream → extract → cleanup)

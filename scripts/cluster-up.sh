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
# Note: Garage binary is at ./garage relative to the pod's working dir (/)
NODE_ID=$(kubectl exec -n garage garage-0 -- ./garage status 2>/dev/null \
  | grep -i 'no role\|NO ROLE' | awk '{print $1}' | head -1)

if [ -z "$NODE_ID" ]; then
  echo "ERROR: Could not determine Garage node ID. Check: kubectl exec -n garage garage-0 -- ./garage status"
  exit 1
fi

kubectl exec -n garage garage-0 -- ./garage layout assign -z dc1 -c 1G "$NODE_ID"
kubectl exec -n garage garage-0 -- ./garage layout apply --version 1

echo "==> Creating Garage bucket and access key"
kubectl exec -n garage garage-0 -- ./garage bucket create widgets

KEY_OUTPUT=$(kubectl exec -n garage garage-0 -- ./garage key create agent-key)
# Garage v2 key output format:
#   Key ID: GK...
#   Secret key: ...
ACCESS_KEY=$(echo "$KEY_OUTPUT" | grep '^Key ID:' | awk '{print $NF}')
SECRET_KEY=$(echo "$KEY_OUTPUT" | grep '^Secret key:' | awk '{print $NF}')

if [ -z "$ACCESS_KEY" ] || [ -z "$SECRET_KEY" ]; then
  echo "ERROR: Could not extract Garage access/secret keys from output:"
  echo "$KEY_OUTPUT"
  exit 1
fi

kubectl exec -n garage garage-0 -- ./garage bucket allow widgets --read --write --key agent-key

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

# ── Argo Workflows ────────────────────────────────────────────────────────────
echo "==> Installing Argo Workflows via Helm"
helm repo add argo https://argoproj.github.io/argo-helm --force-update
# Argo's chart creates Role/RoleBinding in workflowNamespace, so the namespace
# must exist before install. Apply namespace manifest first.
kubectl apply -f "$REPO_ROOT/k8s/namespace.yaml"
helm install argo-workflows argo/argo-workflows \
  --namespace argo \
  --create-namespace \
  --set singleNamespace=false \
  --set workflowNamespace=agent-jobs \
  --set controller.workflowNamespaces="{agent-jobs}" \
  --wait --timeout 120s

# ── Images ────────────────────────────────────────────────────────────────────
echo "==> Building and loading images"
"$(dirname "$0")/image-build.sh"

# ── k8s manifests ─────────────────────────────────────────────────────────────
echo "==> Applying k8s manifests"
# Secrets (namespaces must exist first)
kubectl apply -f "$REPO_ROOT/k8s/garage-credentials-agent-dashboard.secret.yaml"
kubectl apply -f "$REPO_ROOT/k8s/garage-credentials-agent-jobs.secret.yaml"
kubectl apply -f "$REPO_ROOT/k8s/agent-llm-credentials.secret.yaml"

# Workloads and networking
kubectl apply -f "$REPO_ROOT/k8s/deployment.yaml"
kubectl apply -f "$REPO_ROOT/k8s/service.yaml"
kubectl apply -f "$REPO_ROOT/k8s/network-policy.yaml"
kubectl apply -f "$REPO_ROOT/k8s/orchestrator-rbac.yaml"
kubectl apply -f "$REPO_ROOT/k8s/orchestrator-deployment.yaml"
kubectl apply -f "$REPO_ROOT/k8s/argo-workflow-template.yaml"
kubectl apply -f "$REPO_ROOT/k8s/widget-agent-rbac.yaml"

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

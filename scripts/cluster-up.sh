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

CLUSTER_NAME="agent-dashboard"

echo "==> Creating kind cluster: $CLUSTER_NAME"
kind create cluster --name "$CLUSTER_NAME"

echo "==> Building and loading image"
"$(dirname "$0")/image-build.sh"

echo "==> Applying k8s manifests"
kubectl apply -f "$REPO_ROOT/k8s/namespace.yaml"
kubectl apply -f "$REPO_ROOT/k8s/deployment.yaml"
kubectl apply -f "$REPO_ROOT/k8s/service.yaml"
kubectl apply -f "$REPO_ROOT/k8s/network-policy.yaml"

echo "==> Waiting for backend to be ready"
kubectl wait --namespace agent-dashboard \
  --for=condition=available deployment/backend \
  --timeout=120s

echo ""
echo "==> Cluster ready!"
echo "    To access the dashboard, run: pnpm cluster:forward"
echo "    Then open: http://localhost:3001"
echo ""
echo "==> Smoke test"
kubectl port-forward -n agent-dashboard svc/backend 3001:3001 &
PF_PID=$!
sleep 2
curl -sf "http://localhost:3001/api/widgets" && echo " ✓ API responds"
kill $PF_PID 2>/dev/null

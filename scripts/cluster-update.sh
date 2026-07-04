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
kubectl apply -f "$REPO_ROOT/k8s/argo-workflow-template.yaml"
kubectl apply -f "$REPO_ROOT/k8s/widget-agent-rbac.yaml"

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

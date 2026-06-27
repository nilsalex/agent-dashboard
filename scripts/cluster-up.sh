#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PID_FILE="$REPO_ROOT/.cloud-provider-kind.pid"
LOG_FILE="$REPO_ROOT/cloud-provider-kind.log"

# Preflight checks
for cmd in kind kubectl docker cloud-provider-kind; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "ERROR: '$cmd' not found. Are you inside the nix devShell? Run: nix develop"
    exit 1
  fi
done

CLUSTER_NAME="agent-dashboard"
GATEWAY_API_VERSION="v1.2.1"

echo "==> Creating kind cluster: $CLUSTER_NAME"
kind create cluster --name "$CLUSTER_NAME"

echo "==> Installing Gateway API CRDs (standard channel $GATEWAY_API_VERSION)"
kubectl apply -f "https://github.com/kubernetes-sigs/gateway-api/releases/download/${GATEWAY_API_VERSION}/standard-install.yaml"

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
cloud-provider-kind > "$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"
echo "    PID: $(cat "$PID_FILE") — logs: $LOG_FILE"

echo "==> Waiting for backend to be ready"
kubectl wait --namespace agent-dashboard \
  --for=condition=available deployment/backend \
  --timeout=120s

echo "==> Waiting for Gateway IP to be assigned"
GW_IP=""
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
  echo "ERROR: Gateway IP not assigned after 60s. Check $LOG_FILE"
  exit 1
fi

echo ""
echo "==> Cluster ready!"
echo "    Dashboard:  http://$GW_IP"
echo "    API:        http://$GW_IP/api/widgets"
echo ""
echo "==> Smoke test"
curl -sf "http://$GW_IP/api/widgets" && echo " ✓ API responds"

#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# Preflight checks
for cmd in kind kubectl docker curl; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "ERROR: '$cmd' not found. Are you inside the nix devShell? Run: nix develop"
    exit 1
  fi
done

CLUSTER_NAME="agent-dashboard"

# cloud-provider-kind is run as a Docker container with --network host (not --network kind).
# --network host makes its xDS gRPC server bind to all interfaces, reachable from the kind
# network bridge. It also auto-installs Gateway API CRDs — no separate kubectl apply needed.
# See: https://kubernetes.io/blog/2026/01/28/experimenting-gateway-api-with-kind/
CPK_VERSION="$(basename "$(curl -s -L -o /dev/null -w '%{url_effective}' https://github.com/kubernetes-sigs/cloud-provider-kind/releases/latest)")"
CPK_IMAGE="registry.k8s.io/cloud-provider-kind/cloud-controller-manager:${CPK_VERSION}"

echo "==> Creating kind cluster: $CLUSTER_NAME"
kind create cluster --name "$CLUSTER_NAME"

echo "==> Starting cloud-provider-kind $CPK_VERSION (Docker container, host network)"
docker rm -f cloud-provider-kind 2>/dev/null || true
docker run -d --name cloud-provider-kind --rm \
  --network host \
  -v /var/run/docker.sock:/var/run/docker.sock \
  "$CPK_IMAGE"
echo "    Logs: docker logs cloud-provider-kind"

echo "==> Waiting for Gateway API CRDs (auto-installed by cloud-provider-kind)"
for i in $(seq 1 30); do
  if kubectl get crd gateways.gateway.networking.k8s.io &>/dev/null; then
    echo "    Gateway CRDs ready."
    break
  fi
  echo "    waiting for CRDs... ($i/30)"
  sleep 2
done

echo "==> Building and loading image"
"$(dirname "$0")/image-build.sh"

echo "==> Applying k8s manifests"
kubectl apply -f "$REPO_ROOT/k8s/namespace.yaml"
kubectl apply -f "$REPO_ROOT/k8s/deployment.yaml"
kubectl apply -f "$REPO_ROOT/k8s/service.yaml"
kubectl apply -f "$REPO_ROOT/k8s/gateway.yaml"
kubectl apply -f "$REPO_ROOT/k8s/httproute.yaml"
kubectl apply -f "$REPO_ROOT/k8s/network-policy.yaml"

echo "==> Waiting for backend to be ready"
kubectl wait --namespace agent-dashboard \
  --for=condition=available deployment/backend \
  --timeout=120s

echo "==> Waiting for Gateway IP to be assigned"
GW_IP=""
for i in $(seq 1 60); do
  GW_IP=$(kubectl get gateway dashboard-gateway -n agent-dashboard \
    -o jsonpath='{.status.addresses[0].value}' 2>/dev/null || true)
  if [ -n "$GW_IP" ]; then
    break
  fi
  echo "    waiting... ($i/60)"
  sleep 3
done

if [ -z "$GW_IP" ]; then
  echo "ERROR: Gateway IP not assigned after 3 minutes."
  echo "       Check: docker logs cloud-provider-kind"
  exit 1
fi

echo ""
echo "==> Cluster ready!"
echo "    Dashboard:  http://$GW_IP"
echo "    API:        http://$GW_IP/api/widgets"
echo ""
echo "==> Smoke test"
curl -sf "http://$GW_IP/api/widgets" && echo " ✓ API responds"

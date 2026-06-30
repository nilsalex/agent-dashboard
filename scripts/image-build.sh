#!/usr/bin/env bash
set -euo pipefail

BACKEND_IMAGE="agent-dashboard:dev"
AGENT_IMAGE="agent-dashboard-agent:dev"
CLUSTER_NAME="agent-dashboard"

echo "==> Building Docker image: $BACKEND_IMAGE"
docker build -t "$BACKEND_IMAGE" .

echo "==> Building Docker image: $AGENT_IMAGE"
docker build -t "$AGENT_IMAGE" -f packages/agent/Dockerfile .

echo "==> Loading images into kind cluster"
kind load docker-image "$BACKEND_IMAGE" --name "$CLUSTER_NAME"
kind load docker-image "$AGENT_IMAGE" --name "$CLUSTER_NAME"

echo "==> Done. Both images available in cluster."

#!/usr/bin/env bash
set -euo pipefail

IMAGE="agent-dashboard:dev"

echo "==> Building Docker image: $IMAGE"
docker build -t "$IMAGE" .

echo "==> Loading image into kind cluster"
kind load docker-image "$IMAGE" --name agent-dashboard

echo "==> Done. Image $IMAGE is available in the cluster."

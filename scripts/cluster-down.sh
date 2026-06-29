#!/usr/bin/env bash
set -euo pipefail

echo "==> Stopping cloud-provider-kind"
docker stop cloud-provider-kind 2>/dev/null || true

echo "==> Deleting kind cluster"
kind delete cluster --name agent-dashboard

echo "==> Done."

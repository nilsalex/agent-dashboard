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

#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PID_FILE="$REPO_ROOT/.cloud-provider-kind.pid"

echo "==> Stopping cloud-provider-kind"
if [ -f "$PID_FILE" ]; then
  kill "$(cat "$PID_FILE")" 2>/dev/null || true
  rm "$PID_FILE"
fi

echo "==> Deleting kind cluster"
kind delete cluster --name agent-dashboard

echo "==> Done."

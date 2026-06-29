#!/usr/bin/env bash
set -euo pipefail

echo "==> Forwarding http://localhost:3001 → agent-dashboard/backend"
echo "    Press Ctrl+C to stop"
kubectl port-forward -n agent-dashboard svc/backend 3001:3001

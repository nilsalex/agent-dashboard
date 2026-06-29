#!/usr/bin/env bash
set -euo pipefail

echo "==> Deleting kind cluster"
kind delete cluster --name agent-dashboard

echo "==> Done."

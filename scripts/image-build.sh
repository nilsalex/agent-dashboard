#!/usr/bin/env bash
set -euo pipefail

BACKEND_IMAGE="agent-dashboard:dev"
AGENT_IMAGE="agent-dashboard-agent:dev"
QC_IMAGE="agent-dashboard-qc:dev"
BUILDER_IMAGE="agent-dashboard-builder:dev"
FQC_IMAGE="agent-dashboard-fqc:dev"
UPLOADER_IMAGE="agent-dashboard-uploader:dev"
SHIPPER_IMAGE="progress-shipper:dev"
CLUSTER_NAME="agent-dashboard"

build_and_load () {
  local image="$1"
  local dockerfile="$2"
  echo "==> Building Docker image: $image"
  docker build -t "$image" -f "$dockerfile" .
  echo "==> Loading $image into kind cluster"
  kind load docker-image "$image" --name "$CLUSTER_NAME"
}

build_and_load "$BACKEND_IMAGE" "Dockerfile"
build_and_load "$AGENT_IMAGE" "packages/agent/Dockerfile"
build_and_load "$QC_IMAGE" "packages/qc/Dockerfile"
build_and_load "$BUILDER_IMAGE" "packages/widget-skeleton/Dockerfile"
build_and_load "$FQC_IMAGE" "packages/fqc/Dockerfile"
build_and_load "$UPLOADER_IMAGE" "packages/uploader/Dockerfile"
build_and_load "$SHIPPER_IMAGE" "packages/progress-shipper/Dockerfile"

echo "==> Done. All images available in cluster."

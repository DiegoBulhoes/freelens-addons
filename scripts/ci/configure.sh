#!/usr/bin/env bash
# Writes the .env a cluster job runs with.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

KUBECONFIG_PATH="${DEV_KUBECONFIG_DIR:-/tmp/freelens-addons-k3s}/kubeconfig.yaml"
sed "s|^KUBECONFIG_PATH=.*|KUBECONFIG_PATH=${KUBECONFIG_PATH}|; s|^USER_UID=.*|USER_UID=$(id -u)|; s|^USER_GID=.*|USER_GID=$(id -g)|" \
  .env.example >.env
# Only under dev/act/run.sh: another project, user and ports, set last so they win.
env | grep -E '^(PROJECT|K3S_PORT|DEBUG_PORT|VNC_PORT|NOVNC_PORT|DEV_KUBECONFIG_DIR|USER_UID|USER_GID)=' >>.env || true
kubectl version --client

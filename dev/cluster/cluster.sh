#!/usr/bin/env bash
# Everything that touches the dev k3s, and only it: any other cluster is refused.
#
#   cluster.sh install [component...]    installs components/*, in order, or only those named
#   cluster.sh install --for PACKAGE     installs only what that package's e2e suites need
#   cluster.sh settle component...       waits again for what those components' seeds declare
#   cluster.sh rejections                has the Prometheus operator emit its expired rejections again
#   cluster.sh kubectl ARGS...           kubectl on the dev k3s; CI's failure diagnostics use it
#   cluster.sh fixtures [package...]     writes the test fixtures, from a full install; read the diff

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"

export KUBECONFIG="${DEV_KUBECONFIG_DIR:-/tmp/freelens-addons-k3s}/kubeconfig.yaml"

# install also waits for a k3s just started: the kubeconfig, the API server, then a Ready node
# (a ready API server says nothing about the CNI, and waiting on no node is an error).
if [[ "${1:-}" == install ]]; then
  timeout 300 bash -c "until [[ -r '${KUBECONFIG}' ]] && kubectl get --raw=/readyz >/dev/null 2>&1 \
    && kubectl get nodes -o name 2>/dev/null | grep -q .; do sleep 2; done"
  kubectl wait --for=condition=Ready node --all --timeout=180s
fi

if [[ "$(kubectl get nodes -o jsonpath='{.items[*].metadata.name}' 2>/dev/null)" != "freelens-addons-dev" ]]; then
  # make e2e asks for rejections whatever cluster Freelens shows.
  [[ "${1:-}" == rejections ]] && exit 0
  echo "refusing: ${KUBECONFIG} is not the dev k3s" >&2
  exit 1
fi

# Order: trivy after workloads; cert-manager before its dependents; opentelemetry before prometheus.
COMPONENTS=(workloads argocd trivy cert-manager cert-manager-samples cnpg mongodb redis opentelemetry prometheus)

# What each package's e2e suites need, in install order. scripts/checks/extensions.sh reads the keys.
declare -A NEEDS=(
  [argocd]="argocd"
  [trivy]="workloads trivy"
  [cert-manager]="cert-manager cert-manager-samples"
  [cnpg]="cert-manager cnpg"
  [mongodb]="cert-manager mongodb"
  [redis]="cert-manager redis"
  [cluster-groups]=""
  [ssh-connect]=""
  [opentelemetry]="cert-manager opentelemetry"
  [prometheus]="cert-manager opentelemetry prometheus"
)

# Helpers for components/*/install.sh, states.sh and settle.sh.

# Creates the namespace if it does not exist.
namespace() { kubectl create namespace "$1" --dry-run=client -o yaml | kubectl apply -f -; }

# kubectl apply -f for each file.
apply() { for file in "$@"; do kubectl apply -f "${file}"; done; }

# Runs a command every 5s until it succeeds or the seconds pass; the last attempt shows its output.
retry_for() { # seconds command...
  local end=$((SECONDS + $1)); shift
  while ((SECONDS < end)); do "$@" >/dev/null 2>&1 && return 0; sleep 5; done
  "$@" || { echo "gave up waiting for: $*" >&2; return 1; }
}

retry() { retry_for 900 "$@"; }

# Retried: a fetch can fail; server-side: some CRDs are too big for the last-applied annotation.
apply_url() { for url in "$@"; do retry kubectl apply --server-side --force-conflicts -f "${url}"; done; }

# apply_url through a kustomization whose other fields come from stdin: the objects go in already
# changed, so a rerun applies what is live and rolls nothing back and forth.
apply_kustomized() { # [-n namespace] resource... < fields
  local dir ns=()
  if [[ "$1" == -n ]]; then ns=(-n "$2"); shift 2; fi
  dir="$(mktemp -d)"
  { echo "resources:"; printf '  - %s\n' "$@"; cat; } > "${dir}/kustomization.yaml"
  retry kubectl apply --server-side --force-conflicts "${ns[@]}" -k "${dir}"
  rm -rf "${dir}"
}

# Waits for each deployment in the namespace to roll out, and first to exist: an operator creates some.
wait_deploy() { # namespace deployment...
  local ns=$1; shift
  for deployment in "$@"; do
    kubectl -n "${ns}" wait --for=create "deploy/${deployment}" --timeout=300s
    kubectl -n "${ns}" rollout status "deploy/${deployment}" --timeout=300s
  done
}

# Local installs keep the report-dependent rollouts running after Make exits.
start_trivy_seed() (
  local log
  exec 9<"${KUBECONFIG%/*}"
  if ! flock -n 9; then
    echo "==> Trivy samples already running in the background"
    return
  fi
  log="$(mktemp "${TMPDIR:-/tmp}/freelens-trivy-seed.XXXXXXXX.log")"
  (
    trap '' HUP
    trap 'status=$?; if (( status )); then echo "Trivy seed failed (exit ${status})"; fi' EXIT
    source states.sh
    source settle.sh
    echo "==> Trivy samples ready"
  ) </dev/null >>"${log}" 2>&1 &
  echo "==> Trivy samples running in the background. Log: ${log}"
)

case "${1:-}" in
  install)
    shift
    if [[ "${1:-}" == --for ]]; then
      [[ -n "${2:-}" && -v 'NEEDS[$2]' ]] || { echo "no package ${2:-}; one of: ${!NEEDS[*]}" >&2; exit 1; }
      read -ra names <<< "${NEEDS[$2]}"
    else
      names=("${@:-${COMPONENTS[@]}}")
    fi
    for name in "${names[@]}"; do
      [[ -f "${HERE}/components/${name}/install.sh" ]] || { echo "no component ${name}" >&2; exit 1; }
      (
        cd "${HERE}/components/${name}"
        source install.sh
        if [[ "${name}" == trivy && "${WAIT_FOR_TRIVY:-1}" == 0 ]]; then
          start_trivy_seed
        elif [[ -f states.sh ]]; then
          source states.sh
        fi
      )
    done
    # Last, so what each settle.sh waits for progresses while the other components install.
    for name in "${names[@]}"; do
      (
        cd "${HERE}/components/${name}"
        if [[ "${name}" == trivy && "${WAIT_FOR_TRIVY:-1}" == 0 ]]; then exit 0; fi
        if [[ -f settle.sh ]]; then source settle.sh; fi
      )
    done
    echo "==> Components installed. KUBECONFIG=${KUBECONFIG}"
    ;;
  settle)
    shift
    for name in "$@"; do
      [[ -f "${HERE}/components/${name}/settle.sh" ]] || { echo "no settle.sh for ${name}" >&2; exit 1; }
      (
        cd "${HERE}/components/${name}"
        source settle.sh
      )
    done
    ;;
  rejections)
    # Only where the Prometheus seed is: a leg's cluster may not have it.
    kubectl -n monitoring get prometheus seed >/dev/null 2>&1 || exit 0
    cd "${HERE}/components/prometheus"
    source rejections.sh
    wait_rejections
    ;;
  kubectl)
    shift
    exec kubectl "$@"
    ;;
  fixtures)
    shift
    # Fixtures read across namespaces: a partial install would drop other components' objects.
    { kubectl -n demo get deployment web && kubectl -n acme-test get deployment pebble \
        && kubectl get crd applications.argoproj.io vulnerabilityreports.aquasecurity.github.io \
          certificates.cert-manager.io clusters.postgresql.cnpg.io \
          mongodbcommunity.mongodbcommunity.mongodb.com redis.redis.redis.opstreelabs.in \
          instrumentations.opentelemetry.io servicemonitors.monitoring.coreos.com \
        && kubectl -n monitoring get prometheus seed; } >/dev/null \
      || { echo "refusing: fixtures need every component; run cluster.sh install" >&2; exit 1; }
    cd "${HERE}/../.."
    source dev/cluster/fixtures/export.sh "$@"
    ;;
  *)
    sed -n '4,9p' "${HERE}/cluster.sh" >&2
    exit 1
    ;;
esac

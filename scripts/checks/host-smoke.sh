#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[[ "${GITHUB_ACTIONS:-}" == true && ! -e .env ]] || {
  echo "Run the host smoke in a fresh GitHub Actions or act workspace" >&2
  exit 1
}
: "${FREELENS_VERSION:?Set the host version}"
: "${FREELENS_SHA256:?Set the host checksum}"
: "${GITHUB_STEP_SUMMARY:?Set the CI summary file}"

# JOB=smoke-latest under act supplies its own dedicated project, ports and kubeconfig directory.
export DEV_KUBECONFIG_DIR="${DEV_KUBECONFIG_DIR:-/tmp/freelens-addons-k3s}"
export KUBECONFIG_PATH="${DEV_KUBECONFIG_DIR}/kubeconfig.yaml"
# act's job runs as root and passes the host user; the image cannot be built for uid 0.
USER_UID=${USER_UID:-$(id -u)}
USER_GID=${USER_GID:-$(id -g)}
export USER_UID USER_GID
printf '## Freelens v%s (%s)\n\n' "${FREELENS_VERSION}" "${FREELENS_CHANNEL:-stable}" | tee -a "${GITHUB_STEP_SUMMARY}"

cp .env.example .env
sed -i "s|^KUBECONFIG_PATH=.*|KUBECONFIG_PATH=${KUBECONFIG_PATH}|; s|^USER_UID=.*|USER_UID=${USER_UID}|; s|^USER_GID=.*|USER_GID=${USER_GID}|" .env

env | grep -E '^(PROJECT|K3S_PORT|DEBUG_PORT|VNC_PORT|NOVNC_PORT|DEV_KUBECONFIG_DIR)=' >> .env

host=(FREELENS_IMAGE="${PROJECT:-freelens-addons}-ci/freelens" FREELENS_VERSION="${FREELENS_VERSION}"
  FREELENS_SHA256="${FREELENS_SHA256}" FREELENS_CHANNEL="${FREELENS_CHANNEL:-stable}")
make -j2 cluster image "${host[@]}"
report=".host-smoke-$$.json"
trap 'rm -f packages/*/"${report}"' EXIT
status=0
make e2e "${host[@]}" FILES="pages-render collector-monitor --reporter=default --reporter=json --outputFile=${report}" || status=$?

for package in packages/*/; do
  if [[ ! -f "${package}${report}" ]]; then
    result="no result"
    status=1
  elif jq -e '.success == true and .numPassedTests > 0 and .numPendingTests == 0' "${package}${report}" >/dev/null; then
    result=passed
    if [[ "${package}" == packages/ssh-connect/ ]]; then
      result="passed (catalog registration)"
    fi
  else
    result=failed
    status=1
  fi
  printf -- '- %s: %s\n' "$(basename "${package}")" "${result}" | tee -a "${GITHUB_STEP_SUMMARY}"
done
exit "${status}"

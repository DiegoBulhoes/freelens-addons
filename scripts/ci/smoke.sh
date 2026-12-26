#!/usr/bin/env bash
# Every extension's pages on one Freelens version and the full seed, with a result for each.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

[[ "${GITHUB_ACTIONS:-}" == true && ! -e .env ]] || {
  echo "Run the smoke in a fresh GitHub Actions or act workspace" >&2
  exit 1
}
: "${FREELENS_VERSION:?Set the host version}"
: "${FREELENS_SHA256:?Set the host checksum}"
: "${GITHUB_STEP_SUMMARY:?Set the CI summary file}"

# act supplies its own dedicated project, ports and kubeconfig directory.
export DEV_KUBECONFIG_DIR="${DEV_KUBECONFIG_DIR:-/tmp/freelens-addons-k3s}"
export KUBECONFIG_PATH="${DEV_KUBECONFIG_DIR}/kubeconfig.yaml"
# act's job runs as root and passes the host user; the image cannot be built for uid 0.
USER_UID=${USER_UID:-$(id -u)}
USER_GID=${USER_GID:-$(id -g)}
export USER_UID USER_GID

CHANNEL=${FREELENS_CHANNEL:-stable}
HOST=(FREELENS_IMAGE="${PROJECT:-freelens-addons}-ci/freelens" FREELENS_VERSION="${FREELENS_VERSION}"
  FREELENS_SHA256="${FREELENS_SHA256}" FREELENS_CHANNEL="${CHANNEL}")
REPORT=".host-smoke-$$.json"
trap 'rm -f packages/*/"${REPORT}"' EXIT

summary() { tee -a "${GITHUB_STEP_SUMMARY}"; }

write_env() {
  sed "s|^KUBECONFIG_PATH=.*|KUBECONFIG_PATH=${KUBECONFIG_PATH}|; s|^USER_UID=.*|USER_UID=${USER_UID}|; s|^USER_GID=.*|USER_GID=${USER_GID}|" \
    .env.example >.env
  env | grep -E '^(PROJECT|K3S_PORT|DEBUG_PORT|VNC_PORT|NOVNC_PORT|DEV_KUBECONFIG_DIR)=' >>.env
}

run_suites() {
  make e2e "${HOST[@]}" \
    FILES="pages-render collector-monitor --reporter=default --reporter=json --outputFile=${REPORT}"
}

result_of() { # extension-dir; fails unless every test ran and passed
  [[ -f "$1/${REPORT}" ]] || { echo "no result"; return 1; }
  jq -e '.success == true and .numPassedTests > 0 and .numPendingTests == 0' "$1/${REPORT}" >/dev/null ||
    { echo failed; return 1; }
  # It has no cluster page: its suite registers the catalog category in the test process.
  if [[ "$1" == packages/ssh-connect ]]; then echo "passed (catalog registration)"; else echo passed; fi
}

report_results() {
  local extension result
  for extension in packages/*; do
    result=$(result_of "${extension}") || FAIL=1
    printf -- '- %s: %s\n' "$(basename "${extension}")" "${result}" | summary
  done
}

printf '## Freelens v%s (%s)\n\n' "${FREELENS_VERSION}" "${CHANNEL}" | summary
write_env
make -j2 cluster image "${HOST[@]}"
run_suites || FAIL=1
report_results
exit "${FAIL}"

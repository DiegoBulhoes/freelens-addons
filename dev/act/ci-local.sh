#!/usr/bin/env bash
# ci-local [job]: ci.yaml through act, beside the dev setup. LEG=<leg> runs one leg of e2e or latest.

set -euo pipefail

JOB=${1:-}
ROOT=/tmp/freelens-addons-act
SRC=${ROOT}/src
IMAGE=freelens-addons/act:local

export PROJECT=freelens-addons-act K3S_PORT=6444 DEBUG_PORT=9223 VNC_PORT=5901 NOVNC_PORT=6081
export DEV_KUBECONFIG_DIR=${ROOT}/k3s
export KUBECONFIG_PATH=${DEV_KUBECONFIG_DIR}/kubeconfig.yaml HOME=${ROOT}/home

# Read first, so a mistyped LEG fails before jobs 1–6 run; every copy is made from this tree.
LEGS=$(printf '%s\n' /repo/packages/*/package.json | cut -d/ -f4 | paste -sd ' ')
MATRIX="[${LEGS// /, }]"
# On YAML's one line, so sed can put it in place of what lint decides.
RUNS=$(cd /repo && FULL=true bash scripts/ci/scope.sh 2>/dev/null | sed -n 's/^runs=//p')
if [[ -n "${LEG:-}" ]]; then
  [[ " ${LEGS} " == *" ${LEG} "* ]] || { echo "no leg ${LEG}; the legs are: ${LEGS}" >&2; exit 1; }
  LEGS=${LEG}
fi

mkdir -p "${HOME}" "${DEV_KUBECONFIG_DIR}"
git config --global --add safe.directory /repo

# What a push would carry, with history for the secret scan; steps write as root.
fresh_copy() {
  docker run --rm --user 0 -v "${ROOT}:${ROOT}" "${IMAGE}" rm -rf "${SRC}"
  mkdir -p "${SRC}"
  git -C /repo ls-files -z -co --exclude-standard --deduplicate \
    | tar -C /repo --null --ignore-failed-read -T - -cf - | tar -C "${SRC}" -xf -
  tar -C /repo -cf - .git | tar -C "${SRC}" -xf -
  # act checks out the working tree only when a checkout names no ref. Jobs run one at a time, so
  # what lint decides for the others is not there: every leg is.
  sed -e '/^    needs: /d' -e '/^    if: /d' -e "s/^        leg: .*/        leg: ${MATRIX}/" \
    -e "s/^        include: .*/        include: ${RUNS}/" -e '/^          ref: \${{ github\.ref }}$/d' \
    "${SRC}/.github/workflows/ci.yaml" >"${ROOT}/ci-act.yaml"
}

# Otherwise act asks which runner image to use.
echo "-P ubuntu-26.04=${IMAGE}" > "${HOME}/.actrc"

# As on GitHub, the next run's k3s and Freelens start with no state; the pnpm store is kept.
remove_setup() {
  echo "==> Removing ${PROJECT}"
  # On the command line, so a .env make copies from the template cannot point it at the dev setup.
  (cd "${SRC}" && docker compose -p "${PROJECT}" -f dev/docker-compose.yml --project-directory . down) \
    >/dev/null 2>&1 || true
  make -C "${SRC}" PROJECT="${PROJECT}" DEV_KUBECONFIG_DIR="${DEV_KUBECONFIG_DIR}" \
    KUBECONFIG_PATH="${KUBECONFIG_PATH}" cluster-down >/dev/null 2>&1 || true
  docker volume rm "${PROJECT}_freelens-state" "${PROJECT}_k3s-server" >/dev/null 2>&1 || true
  mkdir -p "${DEV_KUBECONFIG_DIR}"
}

clean_up() {
  [[ "${KEEP:-}" == 1 ]] && { echo "==> KEEP=1: ${PROJECT} left running"; return; }
  remove_setup
}
trap clean_up EXIT

# safe.directory: steps run as root on the user's files; on GitHub, checkout sets it.
# --bind: the steps' docker compose binds paths the host's daemon must find as they are here.
run_job() { # job [act option...]
  fresh_copy
  (
    cd "${SRC}"
    act workflow_dispatch -W "${ROOT}/ci-act.yaml" -j "$1" "${@:2}" \
      --pull=false --bind --network host --rm \
      --container-options "-v ${DEV_KUBECONFIG_DIR}:${DEV_KUBECONFIG_DIR}" \
      --env "PROJECT=${PROJECT}" --env "K3S_PORT=${K3S_PORT}" --env "DEBUG_PORT=${DEBUG_PORT}" \
      --env "VNC_PORT=${VNC_PORT}" --env "NOVNC_PORT=${NOVNC_PORT}" \
      --env GIT_CONFIG_COUNT=1 --env GIT_CONFIG_KEY_0=safe.directory --env "GIT_CONFIG_VALUE_0=${SRC}" \
      --env "DEV_KUBECONFIG_DIR=${DEV_KUBECONFIG_DIR}" --env "USER_UID=${USER_UID}" --env "USER_GID=${USER_GID}"
  )
}

# One act run per leg, as on GitHub: none inherits a cluster or Freelens state, whatever KEEP says.
run_leg() { # job matrix-option...
  echo "==> $*"
  # Before run_job's fresh copy, which drops any .env make writes; act would pass it to every step.
  remove_setup
  run_job "$1" "${@:2}"
}

run_e2e() {
  local leg tests
  while read -r leg tests; do
    [[ " ${LEGS} " != *" ${leg} "* ]] || run_leg _7-e2e --matrix "leg:${leg}" --matrix "tests:${tests}" </dev/null
  done < <(jq -r '.[] | "\(.leg) \(.tests)"' <<<"${RUNS}")
}

run_latest() {
  local leg
  for leg in ${LEGS}; do
    [[ "${leg}" == ssh-connect ]] || run_leg _8-latest --matrix "leg:${leg}"
  done
}

# A fresh copy per job, or --bind hands one job's node_modules to the next.
run() {
  case "$1" in
    e2e|_7-e2e) run_e2e ;;
    latest|_8-latest) run_latest ;;
    *) run_job "$1" ;;
  esac
}

if [[ -n "${JOB}" ]]; then
  run "${JOB}"
else
  for job in $(act -l -W /repo/.github/workflows/ci.yaml | awk 'NR > 1 { print $2 }'); do
    echo "==> ${job}"
    run "${job}"
  done
fi

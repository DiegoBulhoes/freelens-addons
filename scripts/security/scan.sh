#!/usr/bin/env bash
# The scanners CI uses. Keep the OSV digest in step with .github/workflows/ci.yaml and release.yaml;
# verify-supply-chain.sh compares it, and the Makefile reads it from here.
# Usage: scan.sh [gitleaks|dockerfiles|staged]; all but staged by default.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

GITLEAKS="ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f"      # v8.30.1
OSV_SCANNER="ghcr.io/google/osv-scanner@sha256:afd838850ac1a0fcc15ff4a041dc9ba11123c3f0d2666217a5f0fcf9222b55fa"  # v2.6.0
HADOLINT="hadolint/hadolint@sha256:27086352fd5e1907ea2b934eb1023f217c5ae087992eb59fde121dce9c9ff21e"              # v2.14.0

# A worktree's objects, and the index a commit hook gets, live outside the mounted directory.
git_mounts() { # fills the array named $1
  local -n into=$1
  local common index
  common=$(git rev-parse --path-format=absolute --git-common-dir) || return 1
  [[ "${common}" == "${PWD}/.git" ]] || into+=(-v "${common}:${common}:ro")
  [[ -n "${GIT_INDEX_FILE:-}" ]] || return 0
  index=$(git rev-parse --path-format=absolute --git-path index) || return 1
  into+=(-e GIT_INDEX_FILE=/scan-index --mount "type=bind,src=${index},dst=/scan-index,readonly")
}

gitleaks() { # config option...
  local mounts=(-v "${PWD}:${PWD}:ro")
  git_mounts mounts || return 1
  docker run --rm --network none "${mounts[@]}" -w "${PWD}" \
    -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e "GIT_CONFIG_VALUE_0=${PWD}" \
    "${GITLEAKS}" git . --config="$1" --redact=100 --no-banner "${@:2}"
}

scan_history() { gitleaks .gitleaks.toml --log-opts="--all --full-history"; }
scan_staged()  { gitleaks .gitleaks-personal.toml --pre-commit --staged --verbose; }

# DL3008: the distributions keep only current apt versions; the base digest pins the set.
lint_dockerfiles() {
  local dockerfile status=0
  for dockerfile in dev/freelens/Dockerfile dev/act/Dockerfile; do
    docker run --rm -i "${HADOLINT}" hadolint --ignore DL3008 - <"${dockerfile}" || status=1
  done
  return "${status}"
}

report() { # status
  if (( $1 == 0 )); then ok passed; else bad failed; fi
}

case "${1:-}" in
  "") ;;
  gitleaks) scan_history; exit ;;
  dockerfiles) lint_dockerfiles; exit ;;
  staged) scan_staged; exit ;;
  *) echo "usage: scan.sh [gitleaks|dockerfiles|staged]" >&2; exit 2 ;;
esac

section "Secrets"
scan_history
report "$?"

section "Dependencies"
bash scripts/security/osv-direct.sh "${OSV_SCANNER}"
report "$?"

section "Dockerfiles"
lint_dockerfiles
report "$?"

printf '\n'
if (( FAIL )); then echo "A scanner reported findings." >&2; else echo "All scanners passed."; fi
exit "${FAIL}"

#!/usr/bin/env bash
# Runs CI's scanners locally. Keep these digests in step with .github/workflows/ci.yaml and
# release.yaml; verify-supply-chain.sh compares the OSV one, and the Makefile reads it from here.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

GITLEAKS="ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f"      # v8.30.1
OSV_SCANNER="ghcr.io/google/osv-scanner@sha256:afd838850ac1a0fcc15ff4a041dc9ba11123c3f0d2666217a5f0fcf9222b55fa"  # v2.6.0
HADOLINT="hadolint/hadolint@sha256:27086352fd5e1907ea2b934eb1023f217c5ae087992eb59fde121dce9c9ff21e"              # v2.14.0

FAIL=0
section() { printf '\n\033[1m%s\033[0m\n' "$*"; }
result()  { if [[ $1 -eq 0 ]]; then printf '  \033[32m✓ passed\033[0m\n'; else printf '  \033[31m✗ failed\033[0m\n'; FAIL=1; fi; }

scan_secrets() {
  local common index
  local mounts=(-v "${PWD}:${PWD}:ro")
  common="$(git rev-parse --path-format=absolute --git-common-dir)" || return 1
  if [[ "${common}" != "${PWD}/.git" ]]; then mounts+=(-v "${common}:${common}:ro"); fi
  if [[ -n "${GIT_INDEX_FILE:-}" ]]; then
    index="$(git rev-parse --path-format=absolute --git-path index)" || return 1
    mounts+=(-e GIT_INDEX_FILE=/scan-index --mount "type=bind,src=${index},dst=/scan-index,readonly")
  fi
  docker run --rm --network none "${mounts[@]}" -w "${PWD}" \
    -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e "GIT_CONFIG_VALUE_0=${PWD}" \
    "${GITLEAKS}" git . --config="${GITLEAKS_CONFIG:-.gitleaks.toml}" --redact=100 --no-banner "$@"
}

# One word per line, kept inside .git: names in a committed rule would themselves be the leak.
scan_private_words() {
  local words found
  words="$(git rev-parse --git-common-dir)/info/private-words"
  [[ -s "${words}" ]] || return 0
  found="$(git diff --cached --no-color --no-ext-diff --text --unified=0 --diff-filter=ACMR | awk '
    /^diff --git / { header = 1 }
    header && /^\+\+\+ / { file = substr($0, 5); sub(/^b\//, "", file); print file ": the path"; next }
    /^@@ / { header = 0; split($3, at, /[+,]/); line = at[2]; next }
    !header && /^\+/ { print file ":" line++ ": " substr($0, 2) }
  ' | grep -iF -f <(grep -v '^[[:space:]]*$' "${words}") | cut -d: -f1-2 | sort -u)"
  [[ -z "${found}" ]] && return 0
  printf 'Private words (%s) in staged lines:\n%s\n' "${words}" "${found}" >&2
  return 1
}

case "${1:-}" in
  staged)
    GITLEAKS_CONFIG=.gitleaks-personal.toml scan_secrets --pre-commit --staged --verbose || FAIL=1
    scan_private_words || FAIL=1
    exit "${FAIL}" ;;
  gitleaks) scan_secrets --log-opts="--all --full-history"; exit "$?" ;;
esac

section "Secrets"
scan_secrets --log-opts="--all --full-history"
result "$?"

section "Dependencies"
bash scripts/security/osv-direct.sh "${OSV_SCANNER}"
result "$?"

section "Dockerfiles"
status=0
for dockerfile in dev/freelens/Dockerfile dev/act/Dockerfile; do
  docker run --rm -i "${HADOLINT}" hadolint --ignore DL3008 - < "${dockerfile}" || status=1
done
result "${status}"

printf '\n'
[[ ${FAIL} -eq 0 ]] && echo "All scanners passed." || echo "A scanner reported findings." >&2
exit "${FAIL}"

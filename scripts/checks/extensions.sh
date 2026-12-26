#!/usr/bin/env bash
# Every extension has the suites CI runs and its entry in the dev cluster.
# Usage: extensions.sh [writes]; "writes" checks only the write suites.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

WRITABLE=(argocd cert-manager cnpg mongodb opentelemetry redis)
mapfile -t EXTENSIONS < <(printf '%s\n' packages/*/ | cut -d/ -f2)

has_script() { # extension script command
  jq -e --arg script "$2" --arg command "$3" '.scripts[$script] == $command' "packages/$1/package.json" >/dev/null
}

is_writable() { [[ " ${WRITABLE[*]} " == *" $1 "* ]]; }

check_write_suite() { # extension
  local suite="packages/$1/e2e"
  has_script "$1" test:e2e-writes "vitest run --config e2e/writes.config.ts" ||
    bad "$1 must define test:e2e-writes using e2e/writes.config.ts"
  [[ -s "${suite}/writes.config.ts" ]] || bad "$1 has no writes.config.ts"
  [[ -d "${suite}/writes" && -n $(find "${suite}/writes" -type f -name '*.writes.ts' -size +0c -print -quit) ]] ||
    bad "$1 has no write tests"
}

check_read_only() { # extension
  jq -e '.scripts | has("test:e2e-writes") | not' "packages/$1/package.json" >/dev/null ||
    bad "$1 has write tests; add it to WRITABLE in scripts/checks/extensions.sh"
}

check_writes() {
  local name
  for name in "${WRITABLE[@]}"; do check_write_suite "${name}"; done
  for name in "${EXTENSIONS[@]}"; do is_writable "${name}" || check_read_only "${name}"; done
}

check_read_suites() {
  local name
  for name in "${EXTENSIONS[@]}"; do
    has_script "${name}" test:e2e "vitest run --config e2e/vitest.config.ts" ||
      bad "${name} must define test:e2e using e2e/vitest.config.ts"
    [[ -s "packages/${name}/e2e/shared/pages-render.e2e.ts" ]] || bad "${name} has no pages-render suite"
  done
}

check_cluster_needs() {
  local needs
  needs=$(sed -nE '/^declare -A NEEDS=\($/,/\)[[:space:]]*$/ s/^[[:space:]]*\[([^]]+)\]=.*/\1/p' dev/cluster/cluster.sh)
  [[ $(sort <<<"${needs}") == $(printf '%s\n' "${EXTENSIONS[@]}" | sort) ]] ||
    bad "NEEDS in dev/cluster/cluster.sh must name each extension once"
}

check_writes
[[ "${1:-}" != writes ]] || finish "every writable extension has its write suite"
check_read_suites
check_cluster_needs
finish "every extension has its suites and its dev cluster entry"

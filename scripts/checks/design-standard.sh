#!/usr/bin/env bash
# Copies the design standard from the skill into every extension (--check: fails if a copy differs),
# and checks build/e2e holds the skill's own test helpers.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

SKILL=.claude/skills/freelens-extension

copy_stylesheets() { # [--check]
  bash "${SKILL}/scripts/copy-design-standard.sh" "$@" packages || FAIL=1
}

check_test_helpers() {
  local file
  for file in cdp.ts design.ts; do
    if cmp -s "${SKILL}/harness/${file}" "build/e2e/${file}"; then
      ok "build/e2e/${file} is the skill's"
    else
      bad "build/e2e/${file} differs from ${SKILL}/harness/${file}; change both"
    fi
  done
}

copy_stylesheets "$@"
check_test_helpers
exit "${FAIL}"

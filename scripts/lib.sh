# Sourced: moves to the repository root and gives every check the same way to report.
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2

FAIL=0

section() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok()      { printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad()     { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; FAIL=1; }

finish() { # what to say when nothing failed
  (( FAIL )) || ok "$1"
  exit "${FAIL}"
}

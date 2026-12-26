#!/usr/bin/env bash
# Refuses staged lines and paths with a word from .git/info/private-words, one per line. The list
# stays inside .git: names in a committed rule would themselves be the leak.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

WORDS="$(git rev-parse --git-common-dir)/info/private-words"

staged_lines() { # prints path:line: text
  git diff --cached --no-color --no-ext-diff --text --unified=0 --diff-filter=ACMR | awk '
    /^diff --git / { header = 1 }
    header && /^\+\+\+ / { file = substr($0, 5); sub(/^b\//, "", file); print file ": the path"; next }
    /^@@ / { header = 0; split($3, at, /[+,]/); line = at[2]; next }
    !header && /^\+/ { print file ":" line++ ": " substr($0, 2) }
  '
}

[[ -s "${WORDS}" ]] || exit 0
found=$(staged_lines | grep -iF -f <(grep -v '^[[:space:]]*$' "${WORDS}") | cut -d: -f1-2 | sort -u)
[[ -n "${found}" ]] || exit 0
printf 'Private words (%s) in staged lines:\n%s\n' "${WORDS}" "${found}" >&2
exit 1

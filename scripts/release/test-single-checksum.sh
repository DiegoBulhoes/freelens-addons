#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
command=$(awk '/^   awk -v file=/{sub(/^   /, ""); print; exit}' "$root/docs/general/distribution.md")
test -n "$command"
cd "$work"
printf 'original\n' > extension.tgz
sha256sum extension.tgz > SHA256SUMS
file=extension.tgz
export file
bash -c "$command" >/dev/null
printf 'altered\n' > extension.tgz
if bash -c "$command" >/dev/null 2>&1; then
  printf 'Altered file passed\n' >&2
  exit 1
fi
file=missing.tgz
export file
if bash -c "$command" >/dev/null 2>&1; then
  printf 'Missing entry passed\n' >&2
  exit 1
fi

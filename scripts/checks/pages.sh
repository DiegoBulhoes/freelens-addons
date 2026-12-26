#!/usr/bin/env bash
# Fails if a renderer index registers a cluster page as a bare component or an observer: Freelens 2
# wraps components.Page in observer itself, and an observer passed in never mounts.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

TEMPLATE=.claude/skills/freelens-extension/templates/src/renderer/index.tsx

lines_without_arrow() { # file
  perl -0777 -ne '
    while (/\bPage\s*:\s*(observer\s*\(|[A-Za-z_\$][\w\$.]*\s*[,}\n])|[{,]\s*\KPage\s*[,}]/g) {
      my $line = 1 + (substr($_, 0, $-[0]) =~ tr/\n//);
      print "$line ";
    }' "$1"
}

for file in packages/*/src/renderer/index.tsx "${TEMPLATE}"; do
  [[ -f "${file}" ]] || continue
  for line in $(lines_without_arrow "${file}"); do
    bad "${file}:${line} registers Page without an arrow; write Page: (props: Common.Types.PageComponentProps) => <X {...props} />"
  done
done
finish "every cluster page is registered through an arrow component"

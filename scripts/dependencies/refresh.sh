#!/usr/bin/env bash
# Resolves every dependency again, transitive ones too, to the newest its range and the 15-day floor
# admit; only the lockfile changes. Monthly, and how a transitive advisory gets fixed.
# Not pnpm update: under minimumReleaseAgeStrict it asks to write minimumReleaseAgeExclude.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

DRAFT=.deps-refresh
OSV_SCANNER=$(grep -oE 'ghcr\.io/google/osv-scanner@sha256:[0-9a-f]{64}' scripts/security/scan.sh)

in_container() { # command
  docker compose -p freelens-addons -f dev/docker-compose.yml --project-directory . \
    run --rm --no-deps --entrypoint sh -w /workspace freelens -lc "$1"
}

copy_manifests() {
  local manifest
  rm -rf "${DRAFT}"
  mkdir -p "${DRAFT}"
  cp package.json pnpm-workspace.yaml "${DRAFT}/"
  [[ ! -f osv-scanner.toml ]] || cp osv-scanner.toml "${DRAFT}/"
  for manifest in build/package.json packages/*/package.json; do
    mkdir -p "${DRAFT}/$(dirname "${manifest}")"
    cp "${manifest}" "${DRAFT}/${manifest}"
  done
}

promote_lockfile() {
  cp "${DRAFT}/pnpm-lock.yaml" pnpm-lock.yaml
  rm -rf "${DRAFT}"
}

make -s .env
copy_manifests
in_container "cd ${DRAFT} && pnpm install --lockfile-only"
# Before the copy: a lockfile the gate rejects never reaches an install.
bash scripts/security/osv-direct.sh "${OSV_SCANNER}" "${DRAFT}"
promote_lockfile
in_container "pnpm install --frozen-lockfile"

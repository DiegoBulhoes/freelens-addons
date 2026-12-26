#!/usr/bin/env bash
# Which extensions CI's cluster jobs test. Prints legs=<JSON list> and full=<true|false>.
# FULL=true asks for everything; anything this cannot place also ends in everything.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

report() { # full reason leg...
  local full=$1 reason=$2; shift 2
  printf 'legs=%s\nfull=%s\n' "$(jq -cn '$ARGS.positional' --args "$@")" "${full}"
  printf 'Cluster tests: %s (%s)\n' "${*:-none}" "${reason}" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}" >&2
  exit 0
}

mapfile -t packages < <(printf '%s\n' packages/*/package.json | cut -d/ -f2)
everything() { report true "$1" "${packages[@]}"; }

# The nearest commit of HEAD's history that CI passed on. Every release tag is one.
last_passed() {
  local green sha count best=""
  green=$(gh api -X GET "repos/${GITHUB_REPOSITORY}/actions/workflows/ci.yaml/runs" \
    -f branch="${GITHUB_REF_NAME}" -f event=workflow_dispatch -f status=success -f per_page=1 \
    --jq '.workflow_runs[0].head_sha // empty') || green=""
  for sha in ${green} $(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null || true); do
    git merge-base --is-ancestor "${sha}" HEAD 2>/dev/null || continue
    count=$(git rev-list --count "${sha}..HEAD")
    if [[ -z "${best}" || "${count}" -lt "${best%% *}" ]]; then best="${count} ${sha}"; fi
  done
  [[ -n "${best}" ]] && echo "${best#* }"
}

[[ "${FULL:-}" != true ]] || everything "asked for"

case "${GITHUB_EVENT_NAME:-}" in
  # Checked out as the merge commit, whose first parent is the branch it goes into.
  pull_request) base=$(git rev-parse --verify --quiet 'HEAD^1') || everything "no base commit" ;;
  workflow_dispatch) base=$(last_passed) || everything "no earlier CI that passed" ;;
  *) everything "event ${GITHUB_EVENT_NAME:-unknown}" ;;
esac

changed=$(git diff --name-only --no-renames "${base}" HEAD)
declare -A touched=()
while read -r file; do
  case "${file}" in
    "" | *.md) ;;
    packages/*/*)
      name=$(cut -d/ -f2 <<<"${file}")
      [[ -f "packages/${name}/package.json" ]] || everything "${file} changed"
      touched[${name}]=1
      ;;
    *) everything "${file} changed" ;;
  esac
done <<<"${changed}"

# A suite may drive another extension's screens through its e2e helpers.
for name in "${!touched[@]}"; do
  while read -r dependent; do touched[${dependent}]=1; done < <(
    grep -rlE --include='*.ts' "from \"(\.\./)+${name}/e2e/" packages/*/e2e 2>/dev/null | cut -d/ -f2 | sort -u)
done

legs=()
for name in "${packages[@]}"; do [[ -z "${touched[${name}]:-}" ]] || legs+=("${name}"); done
report false "changed since ${base:0:7}" "${legs[@]}"

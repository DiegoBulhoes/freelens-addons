#!/usr/bin/env bash
# Which extensions CI's cluster jobs test. Prints legs=<JSON list>, runs=<JSON list> and full=<true|false>.
# runs is legs with the tests each job runs: an extension in SPLIT gets one for its reads, one for its writes.
# FULL=true asks for everything; anything this cannot place also ends in everything.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

mapfile -t EXTENSIONS < <(printf '%s\n' packages/*/package.json | cut -d/ -f2)
declare -A TOUCHED=()
SPLIT='["mongodb"]'

report() { # full reason leg...
  local full=$1 reason=$2; shift 2
  local legs runs
  legs=$(jq -cn '$ARGS.positional' --args "$@")
  runs=$(jq -c --argjson split "${SPLIT}" 'map(. as $leg
    | (if $split | index($leg) then "read-only", "write" else "all" end) | {leg: $leg, tests: .})' <<<"${legs}")
  printf 'legs=%s\nruns=%s\nfull=%s\n' "${legs}" "${runs}" "${full}"
  printf 'Cluster tests: %s (%s)\n' "${*:-none}" "${reason}" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}" >&2
  exit 0
}

everything() { report true "$1" "${EXTENSIONS[@]}"; }

last_green_run() {
  gh api -X GET "repos/${GITHUB_REPOSITORY}/actions/workflows/ci.yaml/runs" \
    -f branch="${GITHUB_REF_NAME}" -f event=workflow_dispatch -f status=success -f per_page=1 \
    --jq '.workflow_runs[0].head_sha // empty'
}

last_release() { git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null; }

nearest_ancestor() { # commit...
  local commit distance nearest="" shortest=""
  for commit in "$@"; do
    git merge-base --is-ancestor "${commit}" HEAD 2>/dev/null || continue
    distance=$(git rev-list --count "${commit}..HEAD")
    if [[ -z "${nearest}" || "${distance}" -lt "${shortest}" ]]; then
      nearest=${commit} shortest=${distance}
    fi
  done
  [[ -n "${nearest}" ]] && echo "${nearest}"
}

base_commit() {
  case "${GITHUB_EVENT_NAME:-}" in
    # Checked out as the merge commit, whose first parent is the branch it goes into.
    pull_request) git rev-parse --verify --quiet 'HEAD^1' ;;
    # A release passed the full CI before its tag.
    workflow_dispatch) nearest_ancestor $(last_green_run || true) $(last_release || true) ;;
    *) return 1 ;;
  esac
}

touch_changed() { # base
  local changed file name
  changed=$(git diff --name-only --no-renames "$1" HEAD)
  while read -r file; do
    case "${file}" in
      "" | *.md) ;;
      packages/*/*)
        name=$(cut -d/ -f2 <<<"${file}")
        [[ -f "packages/${name}/package.json" ]] || everything "${file} changed"
        TOUCHED[${name}]=1
        ;;
      *) everything "${file} changed" ;;
    esac
  done <<<"${changed}"
}

# A suite may drive another extension's screens through its e2e helpers.
touch_dependents() {
  local name dependent
  for name in "${!TOUCHED[@]}"; do
    while read -r dependent; do TOUCHED[${dependent}]=1; done < <(
      grep -rlE --include='*.ts' "from \"(\.\./)+${name}/e2e/" packages/*/e2e 2>/dev/null | cut -d/ -f2 | sort -u)
  done
}

[[ "${FULL:-}" != true ]] || everything "asked for"
base=$(base_commit) || everything "no earlier commit to compare with"
touch_changed "${base}"
touch_dependents

legs=()
for name in "${EXTENSIONS[@]}"; do [[ -z "${TOUCHED[${name}]:-}" ]] || legs+=("${name}"); done
report false "changed since ${base:0:7}" "${legs[@]}"

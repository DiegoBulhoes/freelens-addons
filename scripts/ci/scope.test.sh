#!/usr/bin/env bash
# scope.sh against throwaway repositories. On the host: it needs git and jq.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/scope.sh"
work=$(mktemp -d)
trap 'rm -rf "${work}"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
unset GITHUB_STEP_SUMMARY FULL GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
FAIL=0

commit() { # path...
  local path
  for path in "$@"; do mkdir -p "$(dirname "${path}")"; echo "${RANDOM}${RANDOM}" >>"${path}"; done
  git add -A
  git commit -qm change --allow-empty
}
head() { git rev-parse HEAD; }
# Stands in for GitHub's CLI: prints the last commit CI passed on, or fails.
passed() { printf '#!/bin/sh\necho "%s"\n' "$1" >.git/bin/gh; chmod +x .git/bin/gh; }
github_fails() { printf '#!/bin/sh\nexit 1\n' >.git/bin/gh; chmod +x .git/bin/gh; }

start() { # what the case shows
  case_name=$1
  repo=$(mktemp -d "${work}/XXXXXX")
  cd "${repo}"
  git init -q -b main
  mkdir -p .git/bin scripts/ci
  cp "${script}" scripts/ci/
  commit packages/{argocd,redis,trivy}/package.json
  passed "$(head)"
}
expect() { # full "leg leg" [VAR=value...]
  local want got
  want="$(jq -cn '$ARGS.positional' --args $2) $1"
  got=$(env PATH="${PWD}/.git/bin:${PATH}" GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REPOSITORY=o/r \
    GITHUB_REF_NAME=main "${@:3}" bash scripts/ci/scope.sh 2>/dev/null | grep -v '^runs=' | cut -d= -f2 | paste -sd ' ') || got="exit $?"
  [[ "${got}" == "${want}" ]] || { echo "✗ ${case_name}: ${got}, not ${want}" >&2; FAIL=1; }
}
ALL="argocd redis trivy"

start "only the extensions changed since CI passed, over several commits"
commit packages/redis/src/a.ts
commit packages/argocd/src/a.ts docs/a.md packages/trivy/NOTES.md
expect false "argocd redis"

start "an extension whose e2e helpers another's suite imports tests both"
mkdir -p packages/trivy/e2e/monitors
echo 'import { open } from "../../../redis/e2e/support/lists";' >packages/trivy/e2e/monitors/a.e2e.ts
commit
passed "$(head)"
commit packages/redis/src/a.ts
expect false "redis trivy"
passed "$(head)"
commit packages/trivy/src/a.ts
expect false "trivy"

start "documentation alone tests no extension"
commit README.md docs/general/testing.md
expect false ""

for path in build/e2e/cdp.ts pnpm-lock.yaml .github/workflows/ci.yaml packages/stray "build/ação nova.ts"; do
  start "${path} tests everything"
  commit "${path}" packages/redis/src/a.ts
  expect true "${ALL}"
done

start "a file moved out of an extension tests everything"
commit packages/redis/src/moved.ts
passed "$(head)"
mkdir build && git mv packages/redis/src/moved.ts build/moved.ts && commit
expect true "${ALL}"

start "a file moved between extensions tests both"
commit packages/redis/src/moved.ts
passed "$(head)"
mkdir -p packages/argocd/src && git mv packages/redis/src/moved.ts packages/argocd/src/ && commit
expect false "argocd redis"

start "a removed extension tests everything left"
git rm -rq packages/trivy && commit
expect true "argocd redis"

start "a release nearer than the last CI counts as passed"
commit build/shared.ts
git tag v1.0.0
commit packages/trivy/src/a.ts
expect false "trivy"
github_fails
expect false "trivy"

start "everything when it cannot tell what passed"
commit packages/redis/src/a.ts
passed ""
expect true "${ALL}"
passed 0123456789012345678901234567890123456789
expect true "${ALL}"
github_fails
expect true "${ALL}"

start "a commit rewritten out of the history did not pass"
commit build/shared.ts
passed "$(head)"
git reset -q --hard HEAD^
commit packages/redis/src/a.ts
expect true "${ALL}"

start "a pull request tests what it changes in the branch it goes into"
git checkout -qb feature
commit packages/redis/src/a.ts
git checkout -q main
commit build/shared.ts
git merge -q --no-ff -m merge feature
github_fails
expect false "redis" GITHUB_EVENT_NAME=pull_request

start "everything when asked, and on an event it does not know"
commit packages/redis/src/a.ts
expect true "${ALL}" FULL=true
expect false "redis" FULL=false
expect true "${ALL}" GITHUB_EVENT_NAME=push

start "MongoDB's reads and writes run apart, every other extension's together"
commit packages/{mongodb,redis}/src/a.ts packages/mongodb/package.json
runs=$(FULL=true bash scripts/ci/scope.sh 2>/dev/null | sed -n 's/^runs=//p' | jq -r '.[] | "\(.leg) \(.tests)"' | paste -sd ,)
[[ "${runs}" == "argocd all,mongodb read-only,mongodb write,redis all,trivy all" ]] \
  || { echo "✗ ${case_name}: ${runs}" >&2; FAIL=1; }

(( FAIL )) || echo "CI scope checked"
exit "${FAIL}"

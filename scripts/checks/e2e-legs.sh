#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

WORKFLOW=.github/workflows/ci.yaml
CLUSTER=dev/cluster/cluster.sh
YQ=mikefarah/yq@sha256:cfc4eee658595834ef304eadb0c3ea721f3b7cb6404ad8b7cb909cc5b5145b23 # 4.53.6
FAIL=0

bad() { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; FAIL=1; }

writes=(argocd cert-manager cnpg mongodb opentelemetry redis)
for name in "${writes[@]}"; do
  dir="packages/${name}"
  jq -e '.scripts["test:e2e-writes"] == "vitest run --config e2e/writes.config.ts"' "${dir}/package.json" >/dev/null ||
    bad "${name} must define test:e2e-writes using e2e/writes.config.ts"
  [[ -s "${dir}/e2e/writes.config.ts" ]] || bad "${name} has no writes.config.ts"
  [[ -d "${dir}/e2e/writes" ]] && [[ -n $(find "${dir}/e2e/writes" -type f -name '*.writes.ts' -size +0c -print -quit) ]] ||
    bad "${name} has no write tests"
done
for name in cluster-groups prometheus ssh-connect trivy; do
  jq -e '.scripts | has("test:e2e-writes") | not' "packages/${name}/package.json" >/dev/null ||
    bad "${name} is read-only"
done
(( FAIL == 0 )) || exit "${FAIL}"
echo 'Write suites are present for all six writable extensions'
[[ "${1:-}" != --writes-only ]] || exit 0

bash -n scripts/checks/host-smoke.sh
bash -n scripts/checks/ci-scope.sh
shopt -s nullglob
for file in .github/workflows/*.yaml .github/workflows/*.yml; do
  workflow=$(docker run --rm -i "${YQ}" -o=json '.' <"${file}")
  commands=$(jq -r '.jobs[].steps[]?.run // empty | @base64' <<<"${workflow}")
  while read -r command; do
    base64 -d <<<"${command}" | bash -n || bad "invalid shell syntax in ${file}"
  done <<<"${commands}"
  if [[ "${file}" == "${WORKFLOW}" ]]; then
    ci=${workflow}
  elif [[ "${file}" == */release.yaml ]]; then
    jq -e '.jobs.ci.with.full == true' <<<"${workflow}" >/dev/null || bad 'A release must run the full CI'
  fi
done

packages=$(printf '%s\n' packages/*/ | cut -d/ -f2)
entries=$(sed -nE '/^declare -A NEEDS=\($/,/\)[[:space:]]*$/ s/^[[:space:]]*\[([^]]+)\]=.*/\1/p' "${CLUSTER}")

for name in ${packages}; do
  jq -e '.scripts["test:e2e"] == "vitest run --config e2e/vitest.config.ts"' "packages/${name}/package.json" >/dev/null ||
    bad "${name} must define test:e2e using e2e/vitest.config.ts"
  [[ -s "packages/${name}/e2e/shared/pages-render.e2e.ts" ]] || bad "${name} has no pages-render suite"
done

[[ $(FULL=true GITHUB_STEP_SUMMARY=/dev/null bash scripts/checks/ci-scope.sh 2>/dev/null | sed -n 's/^legs=//p' | jq -r '.[]' | sort) == $(sort <<<"${packages}") ]] ||
  bad 'A full CI must test each package once'
[[ $(sort <<<"${entries}") == $(sort <<<"${packages}") ]] || bad 'Cluster NEEDS map must include each package once'
jq -e '
  .on.pull_request as $pr
  | .jobs.e2e as $e2e
  | ($pr.branches | index("main") != null)
    and ($pr | has("paths") | not)
    and (($pr["paths-ignore"] // []) | all(. == "**.md"))
    and ($e2e.env.PACKAGE == "${{ matrix.leg }}")
    and ($e2e.strategy.matrix.leg == "${{ fromJSON(needs.lint.outputs.legs) }}")
    and (.jobs.lint.outputs == {legs: "${{ steps.scope.outputs.legs }}", full: "${{ steps.scope.outputs.full }}"})
    and ([.jobs.lint.steps[] | select(.id == "scope") | .env.FULL] == ["${{ inputs.full }}"])
    and (.on.workflow_call.inputs.full.default == true)
    and ([.jobs.smoke.if, .jobs["smoke-latest"].if] | all(. == "needs.lint.outputs.full == \u0027true\u0027"))
    and ([$e2e.steps[] | .run // empty] as $commands
      | ["make cluster PACKAGE=\"${PACKAGE}\"", "make e2e PACKAGE=\"${PACKAGE}\"", "make e2e-writes PACKAGE=\"${PACKAGE}\""]
      | all(. as $command | $commands | index($command) != null))
' <<<"${ci}" >/dev/null || bad 'CI must run the three package targets, every job in a full run, and workflow-only pull requests to main'

(( FAIL != 0 )) || echo 'Workflow syntax, package matrix and E2E selectors checked'
exit "${FAIL}"

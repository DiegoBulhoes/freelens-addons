#!/usr/bin/env bash
# The shell in scripts and workflows parses, and CI is wired to test every extension when it should.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

YQ=mikefarah/yq@sha256:cfc4eee658595834ef304eadb0c3ea721f3b7cb6404ad8b7cb909cc5b5145b23 # 4.53.6

as_json() { docker run --rm -i "${YQ}" -o=json '.' <"$1"; }

require() { # workflow-json condition message
  jq -e "$2" <<<"$1" >/dev/null || bad "$3"
}

check_scripts_parse() {
  local file
  while read -r file; do
    bash -n "${file}" || bad "invalid shell syntax in ${file}"
  done < <(find scripts .githooks -type f \( -name '*.sh' -o -path '.githooks/*' \))
}

check_steps_parse() { # file workflow-json
  local commands command
  commands=$(jq -r '.jobs[].steps[]?.run // empty | @base64' <<<"$2")
  while read -r command; do
    base64 -d <<<"${command}" | bash -n || bad "invalid shell syntax in ${1}"
  done <<<"${commands}"
}

check_triggers() { # ci-json
  require "$1" '.on.pull_request
    | (.branches | index("main") != null)
      and (has("paths") | not)
      and ((.["paths-ignore"] // []) | all(. == "**.md"))' \
    "CI must run on every pull request to main but the Markdown-only ones"
}

check_pull_request_jobs() { # ci-json
  require "$1" '.jobs
    | (.image.if == "github.event_name != \("pull_request" | @sh)")
      and ([.["_7-e2e"], .["_8-latest"]] | all((.needs | index("image") != null)
        and ((.if // "") | test("always\\(|cancelled\\(|failure\\(") | not)))
      and ([to_entries[] | select(.key | IN("image", "_7-e2e", "_8-latest") | not) | .value.if] | all(. == null))' \
    "a pull request must run jobs 1 to 5 and skip the Freelens image and the end-to-end legs"
}

check_extension_legs() { # ci-json
  require "$1" '.jobs["_7-e2e"]
    | .env.PACKAGE == "${{ matrix.leg }}"
      and .strategy.matrix == {include: "${{ fromJSON(needs.lint.outputs.runs) }}"}
      and ([.steps[] | select((.run // "") | startswith("make e2e ")) | .if] == ["matrix.tests != \("write" | @sh)"])
      and ([.steps[] | select((.run // "") | startswith("make e2e-writes ")) | .if] == ["matrix.tests != \("read-only" | @sh)"])' \
    "CI's end-to-end legs must come from the scope"
  require "$1" '[.jobs["_7-e2e"].steps[].run // empty] as $commands
    | ["cluster", "e2e", "e2e-writes"]
    | all("make \(.) PACKAGE=\"${PACKAGE}\"" as $command | $commands | index($command) != null)' \
    "each leg must run make cluster, make e2e and make e2e-writes with its PACKAGE"
}

check_scope_wiring() { # ci-json
  require "$1" '.jobs.lint
    | .outputs == {legs: "${{ steps.scope.outputs.legs }}", runs: "${{ steps.scope.outputs.runs }}", full: "${{ steps.scope.outputs.full }}"}
      and ([.steps[] | select(.id == "scope") | .env.FULL] == ["${{ inputs.full }}"])' \
    "CI's first job must pass on what the scope decides, and the full input to it"
}

check_full_run() { # ci-json
  require "$1" '.on.workflow_call.inputs.full.default == true' "CI called by another workflow must be a full run"
  require "$1" '.jobs["_8-latest"]
    | .if == "needs.lint.outputs.full == \("true" | @sh)"
      and .env.PACKAGE == "${{ matrix.leg }}"
      and .strategy.matrix == {leg: "${{ fromJSON(needs.lint.outputs.legs) }}", exclude: [{leg: "ssh-connect"}]}' \
    "a full run must test every extension but SSH Connect on the latest Freelens"

  local scope extensions
  scope=$(FULL=true GITHUB_STEP_SUMMARY=/dev/null bash scripts/ci/scope.sh 2>/dev/null)
  extensions=$(printf '%s\n' packages/*/ | cut -d/ -f2 | sort)
  [[ "$(sed -n 's/^legs=//p' <<<"${scope}" | jq -r '.[]' | sort)" == "${extensions}" ]] \
    || bad "a full run must test each extension once"
  local kind
  for kind in read-only write; do
    [[ "$(sed -n 's/^runs=//p' <<<"${scope}" | jq -r --arg kind "${kind}" \
      '.[] | select(.tests == "all" or .tests == $kind) | .leg' | sort)" == "${extensions}" ]] \
      || bad "a full run must run each extension's ${kind} tests once"
  done
}

check_scripts_parse
shopt -s nullglob
for file in .github/workflows/*.yaml .github/workflows/*.yml; do
  check_steps_parse "${file}" "$(as_json "${file}")"
done

ci=$(as_json .github/workflows/ci.yaml)
check_triggers "${ci}"
check_pull_request_jobs "${ci}"
check_extension_legs "${ci}"
check_scope_wiring "${ci}"
check_full_run "${ci}"
require "$(as_json .github/workflows/release.yaml)" '.jobs.ci.with.full == true' "a release must run the full CI"

finish "the workflows parse, and a full run tests every extension"

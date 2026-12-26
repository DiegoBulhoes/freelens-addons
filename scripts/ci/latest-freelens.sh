#!/usr/bin/env bash
# Points .env at the latest stable Freelens, with the checksum its GitHub release publishes.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

API=https://api.github.com/repos/freelensapp/freelens/releases/latest

auth=()
[[ -z "${GH_TOKEN:-}" ]] || auth=(-H "Authorization: Bearer ${GH_TOKEN}")
release=$(curl -fsS --retry 3 "${auth[@]}" "${API}")
tag=$(jq -er 'select(.draft == false and .prerelease == false) | .tag_name | select(test("^v[0-9]+[.][0-9]+[.][0-9]+$"))' <<<"${release}")
digest=$(jq -er --arg name "Freelens-${tag#v}-linux-amd64.deb" \
  '.assets[] | select(.name == $name) | .digest | strings | select(test("^sha256:[a-f0-9]{64}$"))' <<<"${release}")

sed -i "s|^FREELENS_VERSION=.*|FREELENS_VERSION=${tag#v}|" .env
echo "FREELENS_SHA256=${digest#sha256:}" >>.env
echo "Freelens ${tag}" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"

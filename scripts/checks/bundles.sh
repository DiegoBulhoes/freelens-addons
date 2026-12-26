#!/usr/bin/env bash
# Checks what the Freelens loader requires of each built extension; it skips one silently otherwise.
# Usage: bundles.sh [packages/<name> ...]; every extension by default. Needs Node: run it in the container.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

# Host-provided on globalThis.FreelensExtensionApi: importing one bundles a second React or MobX.
HOST_MODULES='@freelensapp/extensions|react|react-dom|react/jsx-runtime|mobx|mobx-react'
DEFAULT_EXPORT='^(export default |  [A-Za-z_$][A-Za-z0-9_$]* as default$|export \{ ?[A-Za-z_$][A-Za-z0-9_$]* as default ?\};?$)'

manifest() { # extension-dir expression over p
  node -p "const p = require('./$1/package.json'); $2"
}

check_manifest() { # extension-dir
  local engine
  engine=$(manifest "$1" "p.engines?.freelens || '-'")
  # Freelens calls .match() on it unchecked; a bad one breaks discovery of every extension.
  [[ "${engine}" =~ ^[\^0-9][0-9]*\.[0-9]+ ]] || bad "engines.freelens \"${engine}\" must start with ^ or a digit and name MAJOR.MINOR"
  [[ $(manifest "$1" "p.private === true") == true ]] || bad "\"private\": true is missing; this repository does not publish to a registry"
  # npm packs "main" but not "renderer": without "files" the tarball has no UI.
  [[ $(manifest "$1" "JSON.stringify(p.files) === '[\"out\"]'") == true ]] || bad "\"files\" must be [\"out\"]: the tarball holds the bundles and nothing else"
}

# Freelens installs what these name on each user's machine, from the registry: no lockfile, no age
# floor, no scan. Everything an extension uses is bundled or a host global.
check_no_dependencies() { # extension-dir
  local declared
  declared=$(manifest "$1" "['dependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies']
    .filter((key) => p[key] && Object.keys(p[key]).length > 0).join(' ')")
  [[ -z "${declared}" ]] || bad "package.json declares ${declared}: an extension ships with no runtime dependency"
}

# Freelens 2 imports each bundle as an ES module and reads its default export.
check_module_format() { # extension-dir bundle
  grep -qE "${DEFAULT_EXPORT}" "$1/$2" || bad "$2: no ES module default export"
  ! grep -qE '^(module\.)?exports\.|\brequire\("' "$1/$2" || bad "$2: CommonJS; Freelens 2 loads only ES modules"
  ! grep -qE "(from|import) \"(${HOST_MODULES})(/[^\"]*)?\"" "$1/$2" ||
    bad "$2: imports a host module instead of reading FreelensExtensionApi"
}

# Only the extension's own src/: docs/general/security.md rests on no third-party code being shipped.
check_bundled_sources() { # extension-dir bundle
  local map="$1/$2.map" foreign
  [[ -f "${map}" ]] || { bad "$2: no source map, so what it bundles cannot be checked"; return; }
  foreign=$(node -p "JSON.parse(require('node:fs').readFileSync('${map}', 'utf8')).sources.filter((s) => !s.startsWith('../../src/')).join(' ')") ||
    { bad "$2: its source map could not be read"; return; }
  [[ -z "${foreign}" ]] || bad "$2: bundles code from outside src/: ${foreign}"
}

# The renderer is loaded by URL: any import, of a builtin or a bare id, fails to resolve.
check_self_contained() { # extension-dir renderer
  ! grep -qE '^import |^export .* from "' "$1/$2" ||
    bad "$2: imports a module; the renderer bundle must be self-contained"
}

# The tarball packs all of out/: anything beside the bundles and their maps would ship unchecked.
check_no_stray_files() { # extension-dir main renderer
  local stray
  [[ -d "$1/out" ]] || return 0
  stray=$(cd "$1" && find out -type f | grep -vxF -e "$2" -e "$2.map" -e "$3" -e "$3.map" | tr '\n' ' ')
  [[ -z "${stray}" ]] || bad "out/ holds files other than the bundles and their maps: ${stray}"
}

check_extension() { # extension-dir
  local main renderer bundle
  main=$(manifest "$1" "p.main || '-'")
  renderer=$(manifest "$1" "p.renderer || '-'")

  check_manifest "$1"
  check_no_dependencies "$1"
  for bundle in "${main}" "${renderer}"; do
    [[ "${bundle}" != - ]] || continue
    [[ -f "$1/${bundle}" ]] || { bad "${bundle} was not built"; continue; }
    check_module_format "$1" "${bundle}"
    check_bundled_sources "$1" "${bundle}"
  done
  [[ ! -f "$1/${renderer}" ]] || check_self_contained "$1" "${renderer}"
  check_no_stray_files "$1" "${main}" "${renderer}"
}

extensions=("$@")
(( $# )) || extensions=(packages/*)
for extension in "${extensions[@]}"; do
  echo "==> ${extension}"
  check_extension "${extension}"
done
finish "every bundle is one Freelens loads"

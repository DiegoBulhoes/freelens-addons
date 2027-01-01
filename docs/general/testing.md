---
title: "Testing"
description: "Unit tests on real cluster objects, the end-to-end suite, fixtures and coverage"
---

# Testing

## Contents

- [Layers](#layers)
- [Commands](#commands)
- [Unit tests](#unit-tests)
- [End-to-end](#end-to-end)
- [Real writes](#real-writes)
- [Local smoke on the supported hosts](#local-smoke-on-the-supported-hosts)
- [In CI](#in-ci)
- [Fixtures](#fixtures)
- [Rules](#rules)

## Layers

```mermaid
flowchart LR
  F["fixtures<br/><i>exported from the dev k3s</i>"] --> U["unit tests<br/><i>api/, no mocks</i>"]
  U --> C["coverage<br/><i>95% of src/renderer/api</i>"]
  W["running Freelens<br/><i>dev k3s</i>"] --> E["e2e<br/><i>CDP, read only</i>"]
  W --> R["real writes<br/><i>checked in the cluster</i>"]
```

Unit tests run in `make check`; the other two need a running Freelens and the dev k3s. CI runs all
three. The SSH Connect catalog registration suite runs in Docker without a Freelens window or k3s.

## Commands

The cluster commands are in [development](development.md#commands).

| Command | Runs |
|---------|------|
| `make check CHECK=ci` | Workflow YAML, shell syntax, matrix and E2E suite selection without starting k3s or Freelens |
| `make check` | Unit tests with coverage, among CI's first jobs |
| `make e2e` | Every package's suites, one package at a time; a failure does not stop the next |
| `make e2e PACKAGE=cnpg` | One package's suites; `make cluster PACKAGE=cnpg` gives it the cluster its CI leg has |
| `make e2e PACKAGE=cluster-groups` | The catalog in Freelens' own window; it needs a cluster with nothing installed |
| `make e2e PACKAGE=ssh-connect` | The catalog registration lifecycle in Docker |
| `make e2e PACKAGE=ssh-connect SSH_CONNECT_REAL_LAB=1` | A real SSH server in front of the running dev k3s, driven through Freelens' own window; it removes its keys, scope and containers |
| `make e2e PACKAGE=cnpg FILES=clusters/` | Only the files whose path matches: a file (`layout`) or a folder |
| `make e2e-writes [PACKAGE=cnpg]` | Real writes; a package without any is skipped |

## Unit tests

- **No mocks.** `@freelensapp/extensions` resolves to `test/support/freelens-host.ts`, which hands
  out the real `KubeObject` and `KubeApi`. They come from `@freelensapp/kube-object` and `kube-api`
  1.10.3, test-only: Freelens 2 no longer publishes them. `tsc` checks against the v2 declarations.
- **Layout.** `test/` mirrors `src/renderer/api/`. `test/support/` holds the helpers,
  `test/fixtures/` the export.
- **Coverage.** 95% of `src/renderer/api/`, and of main modules that decide. Modules that only
  declare, register or send are excluded; the list is in each package's `vitest.config.ts`.
- **A case** starts from a real fixture and changes only the field under test (`variantOf`).
- **React pages** are covered by the e2e suites.

## End-to-end

`make e2e` restarts Freelens with a loopback debugging port and drives it over the Chrome DevTools
Protocol. Freelens loads every extension; `PACKAGE` and `FILES` narrow only the suites.

| Path | Holds |
|------|-------|
| `build/e2e/` | The protocol client, the page helpers, the design measurements and the write helpers |
| `packages/<name>/e2e/` | The suites: `shared/` for every page, then one folder per page, `selection/` and `writes/` |

Read-only suites press a write up to its confirmation and cancel.

## Real writes

`make e2e-writes` runs each package's `e2e/writes/*.writes.ts`. Each write goes through the UI, as
a person would; the test then reads the result from the cluster.

```mermaid
flowchart LR
  UI["press the action<br/>in Freelens"] --> K["cluster changes"]
  K --> A["read back<br/>through the proxy"]
  A --> P["put the seed back<br/>Undo or restore()"]
```

| Rule | Why |
|------|-----|
| Only the dev k3s | `openWorkbench` refuses any other cluster |
| Each test leaves the seed as it found it | Undo where there is one, else `restore()`, registered with `putBackWith` so it runs however the test ends |
| A delete only for an object the test can recreate as seeded | CloudNativePG's Subscription is the one case |

Each extension's page lists its writes; Trivy and Prometheus have none. CloudNativePG's
volume-snapshot backups have unit tests only: the dev k3s has no VolumeSnapshotClass.

## Local smoke on the supported hosts

Use one dev k3s and Freelens window exclusively for the sequence. Start with the
full seed, including Trivy's completed reports. Run the hosts in order so
that the suites share the same seed and each starts with a fresh Freelens
container. Leave `PACKAGE` unset.

```sh
make cluster WAIT_FOR_TRIVY=1
make e2e FREELENS_VERSION=2.0.0 \
  FREELENS_SHA256=fb8353131b2d6f0717fe4c397254993a2b8a980ffec2d41628e29240acf97fd5 \
  FILES="pages-render collector-monitor"
make e2e FREELENS_VERSION=2.1.0 \
  FREELENS_SHA256=821b32bb18eccd06a4b5a3a7f5d503e3ef4bd17e4b41e82317e5379efbac0baf \
  FILES="pages-render collector-monitor"
make e2e FREELENS_VERSION=2.2.0 \
  FREELENS_SHA256=7d02288ca5f3524caf5b9d0f9e381d74dfcaa2210263b789130012bf5cefff51 \
  FILES="pages-render collector-monitor"
```

Keep a separate log for each host and record any seed
failure alongside the results. The [development cluster guide](../../dev/cluster/README.md) describes
the states created after applying manifests. For these suites, CNPG needs
`reports-db` hibernated, `orders-replica-db` streaming, and replay paused on
`orders-db-3`. MongoDB needs the staged `ledger-rs` and `upgrade-rs` rollouts.
`make e2e` refreshes the Prometheus rejection Events before each run.

The local smoke in #28 passed on both Freelens 2.0.0 and 2.1.0 using these
`make e2e` selections. The suites cover page rendering and Collector-to-monitor
navigation; SSH Connect checks catalog registration in the test process. Earlier
attempts failed before the successful reruns. These results describe local runs,
not GitHub Actions runs. A later local run, with Cluster Groups included, passed on 2.0.0 and 2.2.0.

## In CI

One workflow, `.github/workflows/ci.yaml`, on pull requests to `main`, by hand, and from the release,
which runs it on its version commit before it tags ([distribution](distribution.md#cutting-a-release)).
A pull request runs jobs 1 to 5 only, workflow-only ones included; Markdown-only pull requests are skipped.
The Freelens image and the end-to-end legs (6 to 8) run by hand and from the release, which tags only after them.
A new push to a pull request cancels its older run.
The jobs below are configured in the workflow; their configuration alone does not confirm a remote run.

```mermaid
flowchart LR
  L["1. Dependencies and lint"] --> T["2. Typecheck"] --> U["3. Unit tests"] --> B["4. Build"] --> S["5. Secrets and Dockerfiles"]
  S -->|pull request| P["Done"]
  S -->|by hand or release| I["6. Freelens image"]
  I --> W{"What changed?"}
  W -->|extensions| E["7. Freelens 2.0.0<br/>all tests of those extensions,<br/>each on its own cluster"]
  W -->|anything else,<br/>release or full| F["7. Freelens 2.0.0<br/>all tests of every extension,<br/>each on its own cluster"] & X["8. Latest stable Freelens<br/>the pages of every extension,<br/>each on its own cluster"]
```

- **1 to 5:** checks, unit tests, build and scans, always for every extension. **6:** the Freelens image, not on pull requests.
  One after the other: 1 goes first because it looks for malware before any install, and a failure stops the rest.
- **7:** one leg per extension in scope: `make cluster`, `make e2e` and `make e2e-writes` with its `PACKAGE`.
  MongoDB, the slowest, has two, each with its own cluster: one for its reads, one for its writes (`SPLIT` in `scope.sh`).
  The SSH Connect leg runs the catalog registration suite without starting k3s or Freelens.
  A failing leg does not cancel the others.
- **8:** only in a full run, beside 7: the `pages-render` and Collector-to-monitor suites on the latest stable
  Freelens, whose version and checksum come from its GitHub release. SSH Connect is left out: its suite opens no Freelens.
- In 7 and 8 a cluster has only what its extension `NEEDS`, while Freelens has every extension installed.
  CI has no cluster with the full seed; the [local smoke](#local-smoke-on-the-supported-hosts) does.

`scripts/ci/scope.sh` decides what 7 and 8 test:

| Run | Compared with |
|-----|---------------|
| By hand | The nearest commit CI passed on by hand, or the last release |
| By hand with **full**, or a release | Nothing: every extension |

A change under `packages/<name>/` tests that extension, and any whose e2e suites import its helpers; Markdown tests none; any other file tests
everything, as does a comparison it cannot make. A failed run is not a base, so what it covered is
tested again.

Two checks keep this true:

| Script in `scripts/checks/` | Fails when |
|-----------------------------|------------|
| `extensions.sh` | An extension lacks its read suite, its `NEEDS` entry in `dev/cluster/cluster.sh` or, if writable, its write suite |
| `workflows.sh` | Workflow or script shell does not parse, a full run would leave out an extension, or a pull request would run 6 to 8 |

`dev/act/run.sh` runs the workflow through [act](https://github.com/nektos/act) on a copy of the tree,
as another compose project, so the dev setup keeps running.

| Variable (env) | Effect |
|----------|--------|
| `JOB=lint` | One job |
| `JOB=e2e LEG=cnpg` | One extension's legs; legs run one at a time, each from a clean setup |
| `JOB=latest LEG=cnpg` | The same extension's pages on the latest stable Freelens |
| `KEEP=1` | Leaves the last cluster and Freelens up |

Run one local `act` job at a time. The wrapper uses a fixed local workspace, project and port set.

## Fixtures

```bash
dev/cluster/cluster.sh fixtures          # every package
dev/cluster/cluster.sh fixtures argocd   # one
```

| Rule | Detail |
|------|--------|
| Dev k3s, full seed | Refuses any other cluster, or one missing a component (as after `PACKAGE=`) |
| Sanitised | `dev/cluster/fixtures/sanitise.py`; read the diff before committing |
| Trivy namespaces | Only those in `TRIVY_NAMESPACES` in `export.sh`; a new Trivy case's namespace goes there |
| Prometheus | Also what each Prometheus API answers, and each TargetAllocator's job names |

The sanitiser removes what identifies the host (IPs, MAC addresses, hostnames, UUIDs, the domains in
`FIXTURE_REDACT_DOMAINS`), credentials and Secret data, and bulk such as `managedFields`. The full
list is `sanitise.py`.

## Rules

| Rule | Why |
|------|-----|
| No mocks | The real classes catch shapes a stand-in gets wrong |
| Never hand-write a fixture | Cause the state in the component's `states.sh` |
| Time-dependent code takes `now` | Tests pass the export's time, from `exported-at.json` |
| A new test fails without its fix | Check by reverting the fix |
| e2e sets up its own state | Freelens remembers sidebar groups and the namespace scope |
| No leg inherits state | Each leg seeds its own k3s and starts its own Freelens |
| Wait for a late state in `settle.sh` | Never with a longer timeout in a test |
| Prometheus pages mark `data-live="read"` | Suites wait on it instead of sleeping |
| e2e follows a person's order | Narrow, look, widen, look |
| Change a loading path, run every `namespace-scope` suite | The hooks share one pattern |

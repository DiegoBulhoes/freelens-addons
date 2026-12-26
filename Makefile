# For the agent and CI; everything runs in Docker.

SHELL := /bin/bash

-include .env
# Overridden by dev/act/run.sh to run a second setup beside this one.
PROJECT            ?= freelens-addons
DEBUG_PORT         ?= 9222
# Outside the repository, so the kubeconfig cannot be committed.
DEV_KUBECONFIG_DIR ?= /tmp/freelens-addons-k3s
export DEV_KUBECONFIG_DIR
WAIT_FOR_TRIVY ?= $(if $(filter true,$(CI)),1,0)
PACKAGE ?=
FILES   ?=

OSV_SCANNER := $(shell grep -oE 'ghcr\.io/google/osv-scanner@sha256:[0-9a-f]{64}' scripts/security/scan.sh)
# --project-directory keeps `.` and .env meaning the repository root.
COMPOSE := docker compose -p $(PROJECT) -f dev/docker-compose.yml --project-directory .
DEV     := $(COMPOSE) run --rm --no-deps -e FREELENS_DEBUG_PORT=$(DEBUG_PORT) $(if $(E2E_SCREENSHOT_DIR),-e E2E_SCREENSHOT_DIR=$(E2E_SCREENSHOT_DIR)) --entrypoint sh -w /workspace freelens -lc
# -C fails on a mistyped name; -r goes one package at a time (one window) and on past a failure.
E2E_RUN := $(if $(PACKAGE),pnpm -C packages/$(PACKAGE) run,pnpm -r --no-bail --workspace-concurrency=1 run)

.PHONY: up check image cluster cluster-down e2e-freelens e2e e2e-writes

# Restart, not just rebuild: Freelens reloads on rebuild only a directory install, not the mounted extensions.
up: .env
	$(DEV) "pnpm install && pnpm run -r build"
	$(COMPOSE) up -d --build freelens
	$(COMPOSE) restart freelens

check:
	bash scripts/checks/e2e-legs.sh
	bash scripts/test/ci-scope.test.sh
ifneq ($(CHECK),ci)
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s dev/cluster/fixtures/test
	bash scripts/security/osv-direct.sh "$(OSV_SCANNER)"
	bash scripts/security/scan.sh gitleaks
	$(DEV) "pnpm install --frozen-lockfile && pnpm run lint && pnpm run -r type:check \
	  && node --test dev/freelens/test/*.test.mjs scripts/test/*.test.mjs && pnpm run -r test:coverage && pnpm -C packages/cnpg exec vitest run --config vitest.shared-renderer.config.ts --coverage --maxWorkers=1 \
	  && pnpm run -r build && bash scripts/checks/verify-bundles.sh"
	bash scripts/checks/copy-design-standard.sh --check
	bash scripts/checks/page-registrations.sh
	bash scripts/security/verify-supply-chain.sh
endif

# On its own, so CI builds it while the cluster starts.
image:
	$(COMPOSE) build freelens

cluster:
	mkdir -p $(DEV_KUBECONFIG_DIR)
	$(COMPOSE) --profile cluster up -d k3s
	WAIT_FOR_TRIVY=$(WAIT_FOR_TRIVY) bash dev/cluster/cluster.sh install $(if $(PACKAGE),--for $(PACKAGE))

# The kubeconfig is root-owned in sticky /tmp, so the container removes it.
cluster-down:
	-$(COMPOSE) run --rm --no-deps --entrypoint sh k3s -c 'rm -rf /output/..?* /output/.[!.]* /output/*'
	$(COMPOSE) --profile cluster down -v k3s
	-rmdir $(DEV_KUBECONFIG_DIR)

# Freelens with the debugging port the suites drive; make up closes it again.
e2e-freelens: .env
	$(DEV) "pnpm install && pnpm run -r build"
	FREELENS_EXTRA_ARGS=--remote-debugging-port=$(DEBUG_PORT) $(COMPOSE) up -d --build --force-recreate freelens
	until curl -sf --max-time 2 http://localhost:$(DEBUG_PORT)/json/version >/dev/null; do sleep 2; done

ifeq ($(PACKAGE),ssh-connect)
e2e:
ifeq ($(SSH_CONNECT_REAL_LAB),1)
	KUBECONFIG_PATH=/dev/null $(COMPOSE) build freelens
	KUBECONFIG_PATH=/dev/null $(DEV) "pnpm install --frozen-lockfile && pnpm -C packages/ssh-connect build"
	E2E_SCREENSHOT_DIR="$(E2E_SCREENSHOT_DIR)" K3S_PORT="$(K3S_PORT)" bash dev/ssh-connect/lab.sh "$(PROJECT)" "$(FILES)"
else
	KUBECONFIG_PATH=/dev/null $(DEV) "pnpm install --frozen-lockfile && $(E2E_RUN) test:e2e $(FILES)"
endif
else
# The Prometheus suites read the operator's rejection Events, which expire after an hour.
e2e: e2e-freelens
	$(if $(filter-out prometheus,$(PACKAGE)),,bash dev/cluster/cluster.sh rejections)
	$(DEV) "$(E2E_RUN) test:e2e $(FILES)"
endif

ifneq ($(filter cluster-groups prometheus ssh-connect trivy,$(PACKAGE)),)
e2e-writes:
	@echo "$(PACKAGE) is read-only"
else
e2e-writes:
	bash scripts/checks/e2e-legs.sh --writes-only
	$(MAKE) e2e-freelens
	$(DEV) "$(E2E_RUN) $(if $(PACKAGE),,--if-present) test:e2e-writes $(FILES)"
endif

.env: .env.example
	@[[ -f .env ]] || { cp .env.example .env; sed -i "s|^USER_UID=.*|USER_UID=$$(id -u)|; s|^USER_GID=.*|USER_GID=$$(id -g)|" .env; }
	@grep -qE '^KUBECONFIG_PATH=.+' .env || { echo "KUBECONFIG_PATH is empty in .env" >&2; exit 1; }

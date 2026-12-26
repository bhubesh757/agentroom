# AgentRoom v1 - one entry point for tests, builds and the local stack.
# Everything binds 127.0.0.1. Nothing here pushes images or touches a remote cluster.

SHELL := /bin/bash
.DEFAULT_GOAL := help

ENV_FILE  ?= .env
COMPOSE   := docker compose --env-file $(ENV_FILE) -f deploy/docker-compose.yml
COMPOSE_CHECK := docker compose --env-file .env.example -f deploy/docker-compose.yml --profile observability --profile web
TAG       ?= dev
PYTHON    ?= python3
HELM      ?= helm
TERRAFORM ?= terraform

.PHONY: help
help: ## list targets
	@grep -E '^[a-zA-Z0-9_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  %-16s %s\n", $$1, $$2}'

# ---------------------------------------------------------------- tests
.PHONY: test test-core test-gateway test-relay test-web
test: test-core test-gateway test-relay test-web ## run all four test suites

test-core: ## core: pytest (pip install -r services/core/requirements-dev.txt first)
	cd services/core && $(PYTHON) -m pytest -q

test-gateway: ## gateway: go vet + go test -race
	cd services/gateway && go vet ./... && go test -race -count=1 ./...

test-relay: ## relay: cargo test
	cd services/relay && cargo test

test-web: ## web: npm test
	cd web && npm test

# ---------------------------------------------------------------- lint
.PHONY: lint
lint: ## linters for every language + chart + terraform + compose
	cd services/gateway && gofmt -l . | (! grep .) && go vet ./...
	cd services/relay && cargo fmt --all -- --check && cargo clippy --all-targets -- -D warnings
	cd web && npm run lint --if-present
	$(MAKE) helm-lint tf-fmt
	$(COMPOSE_CHECK) config --quiet

# ---------------------------------------------------------------- images
.PHONY: build build-core build-gateway build-relay build-web
build: build-gateway build-relay build-core build-web ## docker build all four images (local only, no push)

build-core:
	docker build -t agentroom-core:$(TAG) --build-context web=web services/core
build-gateway:
	docker build -t agentroom-gateway:$(TAG) services/gateway
build-relay:
	docker build -t agentroom-relay:$(TAG) services/relay
build-web:
	docker build -t agentroom-web:$(TAG) web

# ---------------------------------------------------------------- local stack
.PHONY: env up up-obs down logs ps check-env
env: ## create .env from .env.example if missing (then edit the change-me values)
	@if [ -f $(ENV_FILE) ]; then echo "$(ENV_FILE) already exists"; else cp .env.example $(ENV_FILE) && chmod 600 $(ENV_FILE) && echo "created $(ENV_FILE): replace every change-me"; fi

check-env:
	@test -f $(ENV_FILE) || { echo "missing $(ENV_FILE): run 'make env' and edit it"; exit 1; }
	@if grep -qE '=change-me$$' $(ENV_FILE); then echo "$(ENV_FILE) still has change-me values: replace them first"; exit 1; fi

up: check-env ## start postgres + core + gateway + relay (127.0.0.1 only)
	AGENTROOM_TAG=$(TAG) $(COMPOSE) up -d --build
	@echo "console: http://127.0.0.1:8400/app/"

up-obs: check-env ## same as up, plus prometheus (127.0.0.1:9090) and grafana (127.0.0.1:3001)
	AGENTROOM_TAG=$(TAG) $(COMPOSE) --profile observability up -d --build
	@echo "console: http://127.0.0.1:8400/app/  grafana: http://127.0.0.1:3001  prometheus: http://127.0.0.1:9090"

down: ## stop the stack (keeps data volumes)
	$(COMPOSE) --profile observability --profile web down

logs: ## follow logs
	$(COMPOSE) logs -f --tail=100

ps: ## list containers
	$(COMPOSE) --profile observability --profile web ps

# ---------------------------------------------------------------- demo
.PHONY: demo
DEMO_EVENTS ?= demo/events.json
DEMO_HTML   ?= demo/index.html
demo: ## zero-setup demo: python -m agentroom demo (temp sqlite + mock LLM) -> one offline HTML page
	cd services/core && $(PYTHON) -m agentroom demo --out $(abspath $(DEMO_EVENTS))
	node demo/build_demo.mjs $(DEMO_EVENTS) $(DEMO_HTML)
	@echo "open $(DEMO_HTML) in a browser (no network needed)"

# ---------------------------------------------------------------- k8s / terraform
.PHONY: helm-lint helm-template tf-fmt tf-validate
helm-lint: ## helm lint the chart
	$(HELM) lint deploy/helm/agentroom -f deploy/helm/agentroom/ci/test-values.yaml --strict

helm-template: ## render the chart to deploy/helm/rendered.yaml (placeholder CI values)
	$(HELM) template agentroom deploy/helm/agentroom -n agentroom -f deploy/helm/agentroom/ci/test-values.yaml > deploy/helm/rendered.yaml
	@echo "wrote deploy/helm/rendered.yaml"

tf-fmt:
	cd deploy/terraform && $(TERRAFORM) fmt -check -recursive

tf-validate: tf-fmt ## terraform init (no backend) + validate
	cd deploy/terraform && $(TERRAFORM) init -backend=false -input=false && $(TERRAFORM) validate

# ---------------------------------------------------------------- end to end (no Docker)
.PHONY: e2e
E2E_BIN ?= /tmp/agentroom-bin
e2e: ## full stack on real Postgres+pgvector: set AGENTROOM_E2E_DB to an EMPTY database first
	@test -n "$(AGENTROOM_E2E_DB)" || { echo "set AGENTROOM_E2E_DB=postgresql+psycopg://user:pass@127.0.0.1:5432/agentroom_e2e (empty db)"; exit 1; }
	mkdir -p $(E2E_BIN)
	cd services/gateway && CGO_ENABLED=0 go build -o $(E2E_BIN)/gateway ./cmd/gateway
	cd services/relay && cargo build --release --locked && cp target/release/agentroom-relay $(E2E_BIN)/
	cd web && npm ci && npm run build
	AGENTROOM_BIN=$(E2E_BIN) $(PYTHON) tests/e2e/e2e.py

# ---------------------------------------------------------------- test report page
.PHONY: test-report
REPORTS ?= /tmp/agentroom-reports
test-report: ## run suites with machine-readable output, then build docs/test-report.html
	mkdir -p $(REPORTS)
	cd services/core && $(PYTHON) -m pytest -q --junitxml=$(REPORTS)/core.xml
	cd services/mcp && $(PYTHON) -m pytest -q --junitxml=$(REPORTS)/mcp.xml
	cd services/gateway && go test ./... -race -count=1 -json > $(REPORTS)/gateway.json
	cd services/relay && cargo test --locked > $(REPORTS)/relay.txt
	cd web && npx vitest run --reporter=default --reporter=junit --outputFile.junit=$(REPORTS)/web.xml
	$(PYTHON) scripts/test_report.py $(REPORTS) docs/test-report.html

# AgentRoom v1 — deploy

Four services, one database, optional observability. Everything listens on **127.0.0.1** only.
Nothing in this folder pushes images, creates cloud resources or opens a port to the LAN/internet.

```
browser ──► core :8400  (FastAPI API + agent runtime + serves the web app at /app)
   │           ├──► postgres :5432  (Postgres 17 + pgvector: event log, state, agent memory)
   │           ├──► gateway  :8402  (Go: LLM providers, cost caps, metering) ──► Ollama / OpenAI
   │           └──► relay    :8401  (Rust: POST /internal/publish)
   └─── WebSocket ──► relay :8401/ws
prometheus :9090 scrapes core / gateway / relay /metrics ──► grafana :3001
```

| File | What |
|---|---|
| `docker-compose.yml` | local stack; profiles `observability`, `web`, `ollama` |
| `postgres/initdb/01-extensions.sql` | `CREATE EXTENSION vector` on first start |
| `helm/agentroom/` | Kubernetes chart (core, gateway, relay, web, Postgres StatefulSet, NetworkPolicy, Ingress, ServiceMonitor) |
| `terraform/` | namespace + Secret + `helm_release` of the local chart (kubernetes + helm providers) |
| `observability/` | `prometheus.yml`, `alerts.yml` (+ `alerts_test.yml`), Grafana provisioning and `dashboards/agentroom.json` |
| `../.github/workflows/` | `ci.yml` (tests, lint, build, no push) and `release.yml` (GHCR push on a `v*` tag only) |
| `../Makefile` | `make test / build / up / up-obs / down / demo / lint / helm-template / tf-validate` |

Images: `agentroom-core` (python:3.12-slim, uid 10001, includes the web export), `agentroom-gateway`
(distroless/static, uid 65532), `agentroom-relay` (distroless/cc, uid 65532), `agentroom-web`
(nginx-unprivileged, uid 101, optional). All multi-stage, non-root.

---

## 1. Docker Compose (laptop or nova)

Needs Docker with the compose plugin (`docker compose version` prints v2.x or later).

1. Go to the project root and create your env file:
   ```bash
   cd agentroom
   make env
   ```
   Expected: `created .env: replace every change-me`. The file is mode 600.

2. Put real random values in `.env` without printing them:
   ```bash
   for k in POSTGRES_PASSWORD AGENTROOM_SECRET_KEY GATEWAY_SECRET RELAY_PUBLISH_SECRET RELAY_JWT_SECRET GRAFANA_ADMIN_PASSWORD; do
     sed -i.bak "s|^$k=change-me$|$k=$(openssl rand -hex 24)|" .env
   done && rm -f .env.bak && grep -c change-me .env
   ```
   Expected: `0` (no placeholders left). On macOS `sed -i.bak` works as written.

3. Check the file renders and every port is loopback-only:
   ```bash
   docker compose --env-file .env -f deploy/docker-compose.yml config | grep -A3 'published'
   ```
   Expected: every `host_ip: 127.0.0.1`.

4. Build and start (postgres, gateway, relay, core):
   ```bash
   make up
   ```
   First build takes a few minutes (Rust and Next.js). Expected last line:
   `console: http://127.0.0.1:8400/app/`.

5. Check health:
   ```bash
   docker compose --env-file .env -f deploy/docker-compose.yml ps
   curl -s http://127.0.0.1:8400/healthz; echo
   curl -s http://127.0.0.1:8401/healthz; echo
   curl -s http://127.0.0.1:8402/healthz; echo
   ```
   Expected: postgres `healthy`, core `healthy`, others `running`; each curl prints `{"ok":true}`
   (core may add more fields).

6. Open http://127.0.0.1:8400/app/ and sign up. From another machine, use an SSH tunnel
   (`ssh -L 8400:127.0.0.1:8400 -L 8401:127.0.0.1:8401 nova`), never a port forward.

7. Stop (data volumes are kept):
   ```bash
   make down
   ```
   To also delete the data, run `docker compose --env-file .env -f deploy/docker-compose.yml down -v`
   yourself; this wipes Postgres, the ledger and agent workspaces.

### Ollama from compose

The gateway calls `OLLAMA_URL` (default `http://host.docker.internal:11434`).

- **Docker Desktop (Mac):** works as is; `host.docker.internal` reaches the Mac's own Ollama.
- **Linux (nova):** `host.docker.internal` is the docker bridge address, and an Ollama bound to
  127.0.0.1 does not answer there. Pick one; none changes the host:
  1. Use `provider: "mock"` for agents (no model, deterministic) to try the product.
  2. Run Ollama inside compose (no published port, own model volume):
     set `OLLAMA_URL=http://ollama:11434` in `.env`, then
     ```bash
     docker compose --env-file .env -f deploy/docker-compose.yml --profile ollama up -d
     docker compose --env-file .env -f deploy/docker-compose.yml exec ollama ollama pull qwen3.5:9b
     ```
     Models are downloaded again into the `ollama` volume. No GPU is configured.
  3. Re-binding the host Ollama to the docker bridge would change nova's Ollama config:
     that is Bhubesh's call, not done here.

## 2. Observability (Prometheus + Grafana)

1. Start the stack with the profile:
   ```bash
   make up-obs
   ```
   Expected: `... grafana: http://127.0.0.1:3001  prometheus: http://127.0.0.1:9090`.
2. Prometheus targets: http://127.0.0.1:9090/targets → `agentroom-core`, `agentroom-gateway`,
   `agentroom-relay` all `UP`.
3. Grafana: http://127.0.0.1:3001, user `admin` (or `GRAFANA_ADMIN_USER`), password from `.env`.
   Anonymous access and sign-up are off. Dashboard: **AgentRoom → AgentRoom overview** (time range
   defaults to today): LLM cost today by tenant, calls by provider/status, latency p50/p95, cap
   refusals, agents by status, pending approvals, events/s by type, relay connections, publish failures.
4. Alerts (Prometheus → Alerts): gateway upstream error rate, cap-refusal spike, relay 0 connections
   while agents are active, core→relay publish failures, approvals pending > 10 for 15 m, and
   service-down rules. No Alertmanager is configured, so alerts show in Prometheus only.
5. Check the rules yourself:
   ```bash
   cd deploy/observability && promtool check rules alerts.yml && promtool test rules alerts_test.yml
   ```
   Expected: `SUCCESS: 8 rules found` and `SUCCESS`.

Metric names: gateway and relay per `docs/CONTRACTS.md`; core exposes `agentroom_core_agents{status}`,
`agentroom_core_approvals_pending`, `agentroom_core_events_total{type}`,
`agentroom_core_relay_publish_failures_total`.

## 3. Kubernetes with Helm (local kind or k3s)

Defaults fit an 8 GB laptop: total requests ≈ 0.35 CPU / 0.6 GiB. Replicas are 1 for every
component in v1 (see "Scaling" below).

1. Make a local cluster (kind binds its API server to 127.0.0.1):
   ```bash
   kind create cluster --name agentroom
   kubectl cluster-info --context kind-agentroom
   ```
   Expected: `Kubernetes control plane is running at https://127.0.0.1:<port>`.
   k3s: use its kubeconfig (`/etc/rancher/k3s/k3s.yaml`, needs sudo to read).

2. Build the images and load them into the cluster (no registry):
   ```bash
   make build TAG=dev
   kind load docker-image agentroom-core:dev agentroom-gateway:dev agentroom-relay:dev --name agentroom
   ```
   k3s instead: `docker save agentroom-core:dev agentroom-gateway:dev agentroom-relay:dev | sudo k3s ctr images import -`.

3. Create the namespace and the Secret (values are generated, never printed):
   ```bash
   kubectl create namespace agentroom
   kubectl -n agentroom create secret generic agentroom-secrets \
     --from-literal=gateway-secret="$(openssl rand -hex 24)" \
     --from-literal=relay-publish-secret="$(openssl rand -hex 24)" \
     --from-literal=relay-jwt-secret="$(openssl rand -hex 24)" \
     --from-literal=secret-key="$(openssl rand -hex 32)" \
     --from-literal=postgres-password="$(openssl rand -hex 24)"
   ```
   Expected: `secret/agentroom-secrets created`.

4. Render first, then install:
   ```bash
   helm template agentroom deploy/helm/agentroom -n agentroom \
     --set secrets.existingSecret=agentroom-secrets --set imageTag=dev | kubectl apply --dry-run=client -f -
   helm install agentroom deploy/helm/agentroom -n agentroom \
     --set secrets.existingSecret=agentroom-secrets --set imageTag=dev
   kubectl -n agentroom rollout status deploy/agentroom-core --timeout=300s
   ```
   Expected: `STATUS: deployed`, then `deployment "agentroom-core" successfully rolled out`.

5. Open it on your machine only:
   ```bash
   kubectl -n agentroom port-forward svc/agentroom-core 8400:8400 &
   kubectl -n agentroom port-forward svc/agentroom-relay 8401:8401 &
   curl -s http://127.0.0.1:8400/healthz
   ```
   Expected: `{"ok":true...}`; console at http://127.0.0.1:8400/app/.

6. Remove: `helm uninstall agentroom -n agentroom` (the Postgres PVC stays until you delete it).

Chart options (see `values.yaml`):
- **External/managed Postgres** (must allow `CREATE EXTENSION vector`):
  `--set postgres.enabled=false --set postgres.external.enabled=true` and put the full URL
  (`postgresql+psycopg://user:pass@host:5432/db?sslmode=require`) in Secret key `database-url`;
  allow it through the NetworkPolicy with `postgres.external.cidrs`.
- **NetworkPolicy** (on by default): default deny for every pod; core → postgres/gateway/relay;
  ingress to core/relay/web only from `networkPolicy.ingressNamespace`; Prometheus from
  `networkPolicy.monitoringNamespace`; **only the gateway has egress** beyond the cluster
  (`networkPolicy.gatewayEgress`). Needs an enforcing CNI (k3s built-in, kind ≥ 0.24, Calico, Cilium).
- **Ingress** (off): `ingress.enabled=true, ingress.host=...`; `/ws` → relay, `/` → core.
  Set `core.relayPublicUrl=wss://<host>/ws` with it.
- **ServiceMonitor** (off): `serviceMonitor.enabled=true` with the Prometheus Operator.
- **Standalone web** (off): `web.enabled=true` runs nginx with the static export; core serves `/app` anyway.
- **Ollama in k8s:** `gateway.ollamaUrl` (default `http://ollama.ollama.svc.cluster.local:11434`).
  A host Ollama on 127.0.0.1 is not reachable from kind pods; use `mock` or run Ollama in the cluster.

### Scaling (v1)
Core, gateway and relay are separate Deployments so they can scale on different signals later
(core on agents, gateway on LLM QPS, relay on WebSocket connections). In v1 keep each at **1**:
the gateway cost ledger and the relay ring buffer are in-process, and the core runtime runs agent
loops in-process. `NOTES.txt` warns if gateway or relay replicas are set above 1.

## 4. Terraform (kubernetes + helm providers, local cluster)

Terraform here only does what step 3 does by hand: namespace, Secret, `helm_release` of the local
chart. State holds the secrets in plain text: keep it local and out of git (`terraform/.gitignore`).

1. Build and load images (section 3, steps 1–2).
2. Give the secrets as environment variables (generated, not printed):
   ```bash
   cd deploy/terraform
   export TF_VAR_gateway_secret=$(openssl rand -hex 24) TF_VAR_relay_publish_secret=$(openssl rand -hex 24) \
          TF_VAR_relay_jwt_secret=$(openssl rand -hex 24) TF_VAR_secret_key=$(openssl rand -hex 32) \
          TF_VAR_postgres_password=$(openssl rand -hex 24)
   ```
3. Init and validate:
   ```bash
   terraform init
   terraform validate
   ```
   Expected: `Terraform has been successfully initialized!` and `Success! The configuration is valid.`
4. Plan against the local cluster:
   ```bash
   terraform plan -var kube_context=kind-agentroom -out agentroom.tfplan
   ```
   Expected: `Plan: 3 to add, 0 to change, 0 to destroy.` (namespace, secret, helm release;
   secret values show as `(sensitive value)`).
5. Apply only when you decide to: `terraform apply agentroom.tfplan`. Outputs include the
   `kubectl port-forward` command.
6. Remove: `terraform destroy -var kube_context=kind-agentroom`.

## 5. CI/CD (GitHub Actions)

Nothing runs until the repo is on GitHub, and nobody pushes it except Bhubesh.

- `ci.yml` on push to `main`, pull requests, or manual run: core (pytest), gateway (gofmt, go vet,
  `go test -race`), relay (`cargo fmt --check`, clippy `-D warnings`, `cargo test`), web (`npm ci`,
  `npm test`, `npm run build`), helm (lint, three `helm template` renders, kubeconform), terraform
  (fmt, `init -backend=false`, validate), compose (config, loopback-only port check, promtool rules +
  tests), docker (build all four images, **no push**). Permissions: `contents: read`.
- `release.yml` only for a tag `v*.*.*` (pushed, or chosen in "Run workflow"; branch runs are
  skipped): builds amd64+arm64 images with SBOM and provenance and pushes
  `ghcr.io/<owner>/agentroom-{core,gateway,relay,web}:<version>`. Uses the repo's `GITHUB_TOKEN`
  with `packages: write`; no other secrets.

## 6. Make targets

```
make test          # all four suites          make build     # 4 images, tag TAG=dev
make up / up-obs   # compose (127.0.0.1)      make down      # stop, keep volumes
make demo          # python -m agentroom demo + web build
make lint          # gofmt/vet, fmt/clippy, web lint, helm lint, terraform fmt, compose config
make helm-template # -> deploy/helm/rendered.yaml
make tf-validate   # terraform init -backend=false + validate
```

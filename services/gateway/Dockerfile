# syntax=docker/dockerfile:1.7
# AgentRoom LLM gateway (Go stdlib). Static binary on distroless, runs as nonroot.
#   docker build -t agentroom-gateway:dev services/gateway
ARG GO_VERSION=1.27

FROM golang:${GO_VERSION}-alpine AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOFLAGS=-trimpath
COPY go.mod go.sum* ./
# stdlib only today (no go.sum); kept so adding a dependency stays cache-friendly
RUN go mod download
COPY . .
RUN go build -ldflags="-s -w" -o /out/gateway ./cmd/gateway \
 && mkdir -p /out/data

# distroless/static has no shell, so there is no HEALTHCHECK here:
# compose/k8s probe GET /healthz over HTTP instead.
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/gateway /usr/local/bin/gateway
# prices.json is embedded in the binary (override with PRICES_PATH).
# Empty /data owned by nonroot for the ledger snapshot.
COPY --from=build --chown=65532:65532 /out/data /data
# inside the container network; compose publishes it on 127.0.0.1 only
ENV GATEWAY_ADDR=0.0.0.0:8402 \
    GATEWAY_LEDGER_PATH=/data/ledger.json
USER 65532:65532
EXPOSE 8402
ENTRYPOINT ["/usr/local/bin/gateway"]

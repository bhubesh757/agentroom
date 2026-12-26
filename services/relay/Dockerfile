# syntax=docker/dockerfile:1.7
# AgentRoom realtime relay (Rust, axum + tokio). Runs as nonroot on distroless/cc.
#   docker build -t agentroom-relay:dev services/relay
ARG RUST_VERSION=1
ARG BIN=agentroom-relay

FROM rust:${RUST_VERSION}-slim-bookworm AS build
ARG BIN
WORKDIR /src
# 1) cache dependencies with a stub main
COPY Cargo.toml Cargo.lock* ./
RUN mkdir -p src && echo "fn main() {}" > src/main.rs && touch src/lib.rs \
 && (cargo build --release --locked || true) \
 && rm -rf src
# 2) real build
COPY . .
RUN touch src/main.rs src/lib.rs \
 && cargo build --release --locked --bin ${BIN} \
 && cp target/release/${BIN} /out-bin

# no shell in distroless: probes hit GET /healthz from compose/k8s.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /out-bin /usr/local/bin/relay
# inside the container network; compose publishes it on 127.0.0.1 only
ENV RELAY_ADDR=0.0.0.0:8401 \
    RUST_LOG=info
USER 65532:65532
EXPOSE 8401
ENTRYPOINT ["/usr/local/bin/relay"]

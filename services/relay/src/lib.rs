//! AgentRoom v1 realtime relay (CONTRACTS.md section 4).
//!
//! The relay is a stateless-ish fan-out: the Python core publishes events it has
//! already committed to Postgres, the relay keeps a small per-tenant ring buffer
//! for reconnects and pushes each event to that tenant's browsers. It never reads
//! the database; on any doubt (lag) it tells the client to reload from
//! `/api/events` on the core.

mod hub;
mod metrics;
mod routes;

pub use hub::{Hub, PublishError, StoredEvent};
pub use metrics::Metrics;
pub use routes::router;

use std::{future::Future, net::SocketAddr, sync::Arc, time::Duration};
use tokio::{net::TcpListener, sync::watch};

/// Runtime configuration. Secrets are kept out of `Debug` output.
#[derive(Clone)]
pub struct Config {
    pub addr: SocketAddr,
    pub publish_secret: String,
    pub jwt_secret: String,
    /// Events kept per tenant for `since` replay (contract: 1000).
    pub ring_capacity: usize,
    /// Per-tenant live broadcast capacity; a client further behind than this is lagging.
    pub channel_capacity: usize,
    pub ping_interval: Duration,
    /// A single WebSocket write that takes longer than this closes the connection.
    pub send_timeout: Duration,
}

impl std::fmt::Debug for Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Config")
            .field("addr", &self.addr)
            .field("publish_secret", &"<redacted>")
            .field("jwt_secret", &"<redacted>")
            .field("ring_capacity", &self.ring_capacity)
            .field("channel_capacity", &self.channel_capacity)
            .field("ping_interval", &self.ping_interval)
            .field("send_timeout", &self.send_timeout)
            .finish()
    }
}

pub const DEFAULT_ADDR: &str = "127.0.0.1:8401";

impl Config {
    /// Config with defaults and the given secrets (used by tests and `from_env`).
    pub fn new(publish_secret: impl Into<String>, jwt_secret: impl Into<String>) -> Self {
        Config {
            addr: DEFAULT_ADDR.parse().expect("valid default addr"),
            publish_secret: publish_secret.into(),
            jwt_secret: jwt_secret.into(),
            ring_capacity: 1000,
            channel_capacity: 1024,
            ping_interval: Duration::from_secs(25),
            send_timeout: Duration::from_secs(10),
        }
    }

    /// Reads `RELAY_ADDR`, `RELAY_PUBLISH_SECRET`, `RELAY_JWT_SECRET`.
    /// Both secrets are required and must be non-empty.
    pub fn from_env() -> Result<Self, String> {
        let publish = std::env::var("RELAY_PUBLISH_SECRET").unwrap_or_default();
        let jwt = std::env::var("RELAY_JWT_SECRET").unwrap_or_default();
        if publish.trim().is_empty() {
            return Err("RELAY_PUBLISH_SECRET must be set and non-empty".into());
        }
        if jwt.trim().is_empty() {
            return Err("RELAY_JWT_SECRET must be set and non-empty".into());
        }
        let mut cfg = Config::new(publish, jwt);
        if let Ok(addr) = std::env::var("RELAY_ADDR") {
            if !addr.trim().is_empty() {
                cfg.addr = addr
                    .trim()
                    .parse()
                    .map_err(|e| format!("RELAY_ADDR {addr:?} is not host:port: {e}"))?;
            }
        }
        Ok(cfg)
    }
}

/// Shared state for all handlers.
pub struct AppState {
    pub config: Config,
    pub hub: Hub,
    pub metrics: Metrics,
    /// Flips to `true` on shutdown; open WebSocket tasks close with 1001.
    pub shutdown: watch::Receiver<bool>,
}

/// Serve the relay on `listener` until `shutdown` resolves, then close all
/// WebSockets (code 1001) and drain.
pub async fn serve(
    listener: TcpListener,
    config: Config,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let (tx, rx) = watch::channel(false);
    let state = Arc::new(AppState {
        hub: Hub::new(config.ring_capacity, config.channel_capacity),
        config,
        metrics: Metrics::default(),
        shutdown: rx,
    });
    let app = router(state.clone()).into_make_service_with_connect_info::<SocketAddr>();
    let result = axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown.await;
            let _ = tx.send(true);
            // Upgraded sockets are not tracked by axum's drain, so wait (bounded)
            // for every WebSocket task to send its close frame and exit.
            let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
            while state
                .metrics
                .connections
                .load(std::sync::atomic::Ordering::Relaxed)
                > 0
                && tokio::time::Instant::now() < deadline
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
    result
}

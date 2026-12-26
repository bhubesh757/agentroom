//! HTTP + WebSocket handlers.

use crate::{hub::Subscription, AppState, PublishError, StoredEvent};
use axum::{
    body::Bytes,
    extract::{
        ws::{
            rejection::WebSocketUpgradeRejection, CloseFrame, Message, WebSocket, WebSocketUpgrade,
        },
        Query, State,
    },
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::{stream::SplitSink, SinkExt, StreamExt};
use jsonwebtoken::{decode, Algorithm, DecodingKey, Validation};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::sync::{broadcast::error::RecvError, oneshot};

/// Max publish body (contract: 1 MiB).
pub const MAX_BODY_BYTES: usize = 1024 * 1024;
/// Browsers never need to send us data; keep inbound frames small.
const MAX_CLIENT_MESSAGE: usize = 64 * 1024;
/// Custom close code sent after a `relay.resync` frame.
pub const CLOSE_RESYNC: u16 = 4000;
const CLOSE_GOING_AWAY: u16 = 1001;
pub const RESYNC_FRAME: &str = r#"{"type":"relay.resync","data":{"reason":"lagged"}}"#;

static NEXT_CONN_ID: AtomicU64 = AtomicU64::new(1);

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/internal/publish", post(publish))
        .route("/ws", get(ws_handler))
        .route("/healthz", get(healthz))
        .route("/metrics", get(metrics))
        .layer(axum::extract::DefaultBodyLimit::max(MAX_BODY_BYTES))
        .with_state(state)
}

async fn healthz() -> Json<serde_json::Value> {
    Json(json!({"ok": true}))
}

async fn metrics(State(state): State<Arc<AppState>>) -> Response {
    (
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        state.metrics.render(state.hub.tenant_count()),
    )
        .into_response()
}

/// Constant-time comparison (time depends only on the lengths, not the bytes).
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    let n = a.len().max(b.len());
    let mut diff: u8 = u8::from(a.len() != b.len());
    for i in 0..n {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        diff |= x ^ y;
    }
    std::hint::black_box(diff) == 0
}

fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({"error": "unauthorized"})),
    )
        .into_response()
}

async fn publish(State(state): State<Arc<AppState>>, headers: HeaderMap, body: Bytes) -> Response {
    let ok = headers
        .get("x-relay-secret")
        .is_some_and(|v| ct_eq(v.as_bytes(), state.config.publish_secret.as_bytes()));
    if !ok {
        state
            .metrics
            .auth_failures_total
            .fetch_add(1, Ordering::Relaxed);
        tracing::warn!("publish rejected: missing or bad X-Relay-Secret");
        return unauthorized();
    }
    match state.hub.publish_body(&body) {
        Ok(stats) => {
            state
                .metrics
                .events_total
                .fetch_add(stats.accepted, Ordering::Relaxed);
            state
                .metrics
                .duplicates_total
                .fetch_add(stats.duplicates, Ordering::Relaxed);
            tracing::debug!(
                accepted = stats.accepted,
                duplicates = stats.duplicates,
                "published"
            );
            StatusCode::NO_CONTENT.into_response()
        }
        Err(PublishError::Invalid(detail)) => {
            tracing::info!(%detail, "publish rejected: bad request");
            (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "bad_request", "detail": detail})),
            )
                .into_response()
        }
    }
}

#[derive(Debug, Deserialize)]
struct Claims {
    #[allow(dead_code)]
    #[serde(default)]
    sub: Option<String>,
    tenant_id: String,
    #[allow(dead_code)]
    exp: u64,
}

/// Verify an HS256 relay token; returns the tenant id.
fn verify_token(token: &str, secret: &str) -> Option<String> {
    let mut v = Validation::new(Algorithm::HS256);
    v.set_required_spec_claims(&["exp"]);
    v.validate_exp = true;
    v.leeway = 5;
    let data = decode::<Claims>(token, &DecodingKey::from_secret(secret.as_bytes()), &v).ok()?;
    let tenant = data.claims.tenant_id;
    (!tenant.is_empty()).then_some(tenant)
}

async fn ws_handler(
    State(state): State<Arc<AppState>>,
    Query(params): Query<HashMap<String, String>>,
    ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    // Auth comes first: no token, no upgrade, whatever else the request says.
    let tenant = params
        .get("token")
        .and_then(|t| verify_token(t, &state.config.jwt_secret));
    let Some(tenant) = tenant else {
        state
            .metrics
            .auth_failures_total
            .fetch_add(1, Ordering::Relaxed);
        tracing::warn!("ws rejected: missing, expired or invalid token");
        return unauthorized();
    };
    let since = match params.get("since").map(|s| s.trim()) {
        None | Some("") => None,
        Some(s) => match s.parse::<i64>() {
            Ok(v) => Some(v),
            Err(_) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error": "bad_request", "detail": "since must be an integer"})),
                )
                    .into_response()
            }
        },
    };
    let ws = match ws {
        Ok(ws) => ws,
        Err(rej) => return rej.into_response(),
    };
    let conn_id = NEXT_CONN_ID.fetch_add(1, Ordering::Relaxed);
    ws.max_message_size(MAX_CLIENT_MESSAGE)
        .max_frame_size(MAX_CLIENT_MESSAGE)
        .on_upgrade(move |socket| run_socket(socket, state, tenant, since, conn_id))
}

struct ConnGuard(Arc<AppState>);
impl ConnGuard {
    fn new(state: &Arc<AppState>) -> Self {
        state.metrics.connections.fetch_add(1, Ordering::Relaxed);
        ConnGuard(state.clone())
    }
}
impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.metrics.connections.fetch_sub(1, Ordering::Relaxed);
    }
}

type Sink = SplitSink<WebSocket, Message>;

async fn send(sink: &mut Sink, msg: Message, timeout: Duration) -> Result<(), ()> {
    match tokio::time::timeout(timeout, sink.send(msg)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(()),
    }
}

fn text(ev: &StoredEvent) -> Message {
    Message::Text(ev.json.as_ref().into())
}

async fn close(sink: &mut Sink, code: u16, reason: &'static str, timeout: Duration) {
    let frame = CloseFrame {
        code,
        reason: reason.into(),
    };
    let _ = send(sink, Message::Close(Some(frame)), timeout).await;
}

async fn run_socket(
    socket: WebSocket,
    state: Arc<AppState>,
    tenant: String,
    since: Option<i64>,
    conn_id: u64,
) {
    let _guard = ConnGuard::new(&state);
    let timeout = state.config.send_timeout;
    // Subscribe and snapshot atomically (see Hub::subscribe).
    let Subscription { mut rx, replay } = state.hub.subscribe(&tenant, since);
    let (mut sink, mut stream) = socket.split();

    // Reader: we ignore client data, but must read to see Close and answer pings.
    let (closed_tx, mut closed_rx) = oneshot::channel::<()>();
    let reader = tokio::spawn(async move {
        while let Some(msg) = stream.next().await {
            if matches!(msg, Ok(Message::Close(_)) | Err(_)) {
                break;
            }
        }
        let _ = closed_tx.send(());
    });

    tracing::info!(conn_id, tenant = %tenant, replay = replay.len(), "ws connected");

    // Anything at or below this id has already been delivered (or the client had it).
    let mut threshold = since;
    let mut sent: u64 = 0;
    let mut reason = "replay send failed";
    let mut ok = true;
    for ev in &replay {
        if send(&mut sink, text(ev), timeout).await.is_err() {
            ok = false;
            break;
        }
        threshold = Some(threshold.map_or(ev.id, |t| t.max(ev.id)));
        sent += 1;
    }
    drop(replay);

    let mut shutdown = state.shutdown.clone();
    let ping_every = state.config.ping_interval;
    let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + ping_every, ping_every);

    if ok && *shutdown.borrow() {
        close(&mut sink, CLOSE_GOING_AWAY, "relay shutting down", timeout).await;
        reason = "shutdown";
        ok = false;
    }
    if ok {
        reason = loop {
            tokio::select! {
                _ = &mut closed_rx => break "client closed",
                changed = shutdown.changed() => {
                    if changed.is_err() || *shutdown.borrow() {
                        close(&mut sink, CLOSE_GOING_AWAY, "relay shutting down", timeout).await;
                        break "shutdown";
                    }
                }
                _ = ping.tick() => {
                    if send(&mut sink, Message::Ping(Bytes::new()), timeout).await.is_err() {
                        break "ping failed";
                    }
                }
                msg = rx.recv() => match msg {
                    Ok(ev) => {
                        if threshold.is_some_and(|t| ev.id <= t) {
                            continue;
                        }
                        if send(&mut sink, text(&ev), timeout).await.is_err() {
                            break "send failed or timed out";
                        }
                        sent += 1;
                    }
                    Err(RecvError::Lagged(_)) => {
                        state.metrics.resyncs_total.fetch_add(1, Ordering::Relaxed);
                        let _ = send(&mut sink, Message::Text(RESYNC_FRAME.into()), timeout).await;
                        close(&mut sink, CLOSE_RESYNC, "resync", timeout).await;
                        break "lagged, resync sent";
                    }
                    Err(RecvError::Closed) => break "channel closed",
                },
            }
        };
    }
    reader.abort();
    tracing::info!(conn_id, tenant = %tenant, sent, reason, "ws closed");
}

#[cfg(test)]
mod tests {
    use super::ct_eq;

    #[test]
    fn ct_eq_works() {
        assert!(ct_eq(b"abc", b"abc"));
        assert!(!ct_eq(b"abc", b"abd"));
        assert!(!ct_eq(b"abc", b"abcd"));
        assert!(!ct_eq(b"", b"a"));
        assert!(ct_eq(b"", b""));
    }
}

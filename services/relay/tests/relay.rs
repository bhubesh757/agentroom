//! Integration tests: each test starts the relay on an ephemeral 127.0.0.1 port.

use agentroom_relay::{serve, Config};
use futures_util::{SinkExt, StreamExt};
use jsonwebtoken::{encode, EncodingKey, Header};
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::{net::TcpStream, sync::oneshot, task::JoinHandle};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{self, protocol::frame::coding::CloseCode, Message},
    MaybeTlsStream, WebSocketStream,
};

const PUB: &str = "test-publish-secret";
const JWT: &str = "test-jwt-secret";

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Relay {
    addr: String,
    stop: Option<oneshot::Sender<()>>,
    task: JoinHandle<std::io::Result<()>>,
    http: reqwest::Client,
}

async fn start_with(cfg: Config) -> Relay {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    let (tx, rx) = oneshot::channel::<()>();
    let task = tokio::spawn(serve(listener, cfg, async move {
        let _ = rx.await;
    }));
    Relay {
        addr,
        stop: Some(tx),
        task,
        http: reqwest::Client::new(),
    }
}

async fn start() -> Relay {
    start_with(Config::new(PUB, JWT)).await
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn token_with(secret: &str, claims: Value) -> String {
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .unwrap()
}

fn token(tenant: &str) -> String {
    token_with(
        JWT,
        json!({"sub": "user_1", "tenant_id": tenant, "exp": now() + 300}),
    )
}

fn event(tenant: &str, id: i64) -> Value {
    json!({"id": id, "tenant_id": tenant, "office_id": "off_1", "ts": "2026-12-25T14:30:00.123Z",
           "agent_id": "ag_1", "type": "speech", "data": {"text": format!("hello {id}")}})
}

impl Relay {
    fn url(&self, path: &str) -> String {
        format!("http://{}{}", self.addr, path)
    }

    async fn publish_raw(&self, secret: Option<&str>, body: impl Into<reqwest::Body>) -> u16 {
        let mut req = self
            .http
            .post(self.url("/internal/publish"))
            .header("content-type", "application/json");
        if let Some(s) = secret {
            req = req.header("X-Relay-Secret", s);
        }
        req.body(body).send().await.unwrap().status().as_u16()
    }

    async fn publish(&self, body: &Value) {
        assert_eq!(self.publish_raw(Some(PUB), body.to_string()).await, 204);
    }

    async fn publish_range(&self, tenant: &str, ids: std::ops::RangeInclusive<i64>) {
        let events: Vec<Value> = ids.map(|i| event(tenant, i)).collect();
        self.publish(&json!({ "events": events })).await;
    }

    async fn connect(&self, token: &str, since: Option<i64>) -> Result<Ws, tungstenite::Error> {
        let mut url = format!("ws://{}/ws?token={}", self.addr, token);
        if let Some(s) = since {
            url.push_str(&format!("&since={s}"));
        }
        connect_async(url).await.map(|(ws, _)| ws)
    }

    async fn metric(&self, name: &str) -> f64 {
        let body = self
            .http
            .get(self.url("/metrics"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        body.lines()
            .find_map(|l| l.strip_prefix(&format!("{name} ")))
            .unwrap_or_else(|| panic!("metric {name} missing"))
            .trim()
            .parse()
            .unwrap()
    }

    async fn stop(mut self) {
        self.stop.take().unwrap().send(()).ok();
        tokio::time::timeout(Duration::from_secs(10), self.task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }
}

/// Next text frame as JSON (skips ping/pong), or None on close/timeout.
async fn next_json(ws: &mut Ws, wait: Duration) -> Option<Value> {
    loop {
        match tokio::time::timeout(wait, ws.next()).await {
            Ok(Some(Ok(Message::Text(t)))) => return Some(serde_json::from_str(&t).unwrap()),
            Ok(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => continue,
            _ => return None,
        }
    }
}

async fn ids(ws: &mut Ws, n: usize) -> Vec<i64> {
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        let v = next_json(ws, Duration::from_secs(5))
            .await
            .expect("expected an event frame");
        out.push(v["id"].as_i64().unwrap());
    }
    out
}

async fn assert_silent(ws: &mut Ws) {
    if let Some(v) = next_json(ws, Duration::from_millis(300)).await {
        panic!("unexpected frame: {v}");
    }
}

fn status_of(err: tungstenite::Error) -> u16 {
    match err {
        tungstenite::Error::Http(resp) => resp.status().as_u16(),
        other => panic!("expected HTTP rejection, got {other:?}"),
    }
}

#[tokio::test]
async fn healthz_ok() {
    let r = start().await;
    let v: Value = r
        .http
        .get(r.url("/healthz"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(v, json!({"ok": true}));
    r.stop().await;
}

#[tokio::test]
async fn publish_requires_secret_and_valid_body() {
    let r = start().await;
    let body = event("org_a", 1).to_string();
    assert_eq!(r.publish_raw(None, body.clone()).await, 401);
    assert_eq!(r.publish_raw(Some("wrong"), body.clone()).await, 401);
    assert_eq!(r.publish_raw(Some(""), body.clone()).await, 401);
    assert_eq!(
        r.publish_raw(Some(&format!("{PUB}x")), body.clone()).await,
        401
    );
    assert_eq!(r.publish_raw(Some(PUB), body).await, 204);
    assert_eq!(r.publish_raw(Some(PUB), "{not json").await, 400);
    assert_eq!(
        r.publish_raw(Some(PUB), json!({"id": 2}).to_string()).await,
        400
    );
    assert_eq!(
        r.publish_raw(Some(PUB), json!({"tenant_id": "org_a"}).to_string())
            .await,
        400
    );
    assert_eq!(
        r.publish_raw(
            Some(PUB),
            json!({"id": "3", "tenant_id": "org_a"}).to_string()
        )
        .await,
        400
    );
    assert_eq!(
        r.publish_raw(Some(PUB), json!([event("org_a", 4)]).to_string())
            .await,
        400
    );
    // A batch with one bad event is rejected as a whole.
    let bad_batch = json!({"events": [event("org_a", 5), {"id": 6}]});
    assert_eq!(r.publish_raw(Some(PUB), bad_batch.to_string()).await, 400);
    // Over 1 MiB.
    let big =
        json!({"id": 7, "tenant_id": "org_a", "data": {"text": "x".repeat(1024 * 1024 + 10)}});
    assert_eq!(r.publish_raw(Some(PUB), big.to_string()).await, 413);
    assert_eq!(r.metric("agentroom_relay_auth_failures_total").await, 4.0);
    assert_eq!(r.metric("agentroom_relay_events_total").await, 1.0);
    // Only event 1 made it into the buffer.
    let mut ws = r.connect(&token("org_a"), Some(0)).await.unwrap();
    assert_eq!(ids(&mut ws, 1).await, vec![1]);
    assert_silent(&mut ws).await;
    r.stop().await;
}

#[tokio::test]
async fn ws_rejects_bad_tokens_before_upgrade() {
    let r = start().await;
    let expired = token_with(
        JWT,
        json!({"sub": "u", "tenant_id": "org_a", "exp": now() - 120}),
    );
    let no_exp = token_with(JWT, json!({"sub": "u", "tenant_id": "org_a"}));
    let no_tenant = token_with(JWT, json!({"sub": "u", "exp": now() + 300}));
    let empty_tenant = token_with(
        JWT,
        json!({"sub": "u", "tenant_id": "", "exp": now() + 300}),
    );
    let wrong_key = token_with(
        "other-secret",
        json!({"sub": "u", "tenant_id": "org_a", "exp": now() + 300}),
    );
    let hs512 = encode(
        &Header::new(jsonwebtoken::Algorithm::HS512),
        &json!({"sub": "u", "tenant_id": "org_a", "exp": now() + 300}),
        &EncodingKey::from_secret(JWT.as_bytes()),
    )
    .unwrap();

    // Missing token: both a real WS handshake and a plain GET are refused with 401.
    let err = connect_async(format!("ws://{}/ws", r.addr))
        .await
        .unwrap_err();
    assert_eq!(status_of(err), 401);
    assert_eq!(
        r.http
            .get(r.url("/ws"))
            .send()
            .await
            .unwrap()
            .status()
            .as_u16(),
        401
    );

    for bad in [
        &expired,
        &no_exp,
        &no_tenant,
        &empty_tenant,
        &wrong_key,
        &hs512,
        &"garbage".to_string(),
    ] {
        let err = r.connect(bad, None).await.unwrap_err();
        assert_eq!(status_of(err), 401, "token should be rejected");
    }
    assert_eq!(r.metric("agentroom_relay_auth_failures_total").await, 9.0);
    assert_eq!(r.metric("agentroom_relay_connections").await, 0.0);

    // A valid token with a non-integer since is a 400.
    let err = connect_async(format!(
        "ws://{}/ws?token={}&since=abc",
        r.addr,
        token("org_a")
    ))
    .await
    .unwrap_err();
    assert_eq!(status_of(err), 400);
    // And a valid one connects.
    let ws = r.connect(&token("org_a"), None).await;
    assert!(ws.is_ok());
    r.stop().await;
}

#[tokio::test]
async fn tenant_isolation() {
    let r = start().await;
    r.publish_range("org_a", 1..=3).await;
    r.publish_range("org_b", 4..=6).await;
    let mut a = r.connect(&token("org_a"), Some(0)).await.unwrap();
    let mut b = r.connect(&token("org_b"), Some(0)).await.unwrap();
    assert_eq!(ids(&mut a, 3).await, vec![1, 2, 3]);
    assert_eq!(ids(&mut b, 3).await, vec![4, 5, 6]);
    // Live, interleaved, in one batch.
    r.publish(&json!({"events": [event("org_a", 7), event("org_b", 8), event("org_a", 9), event("org_c", 10)]})).await;
    let got = next_json(&mut a, Duration::from_secs(5)).await.unwrap();
    assert_eq!(
        (got["id"].as_i64(), got["tenant_id"].as_str()),
        (Some(7), Some("org_a"))
    );
    assert_eq!(ids(&mut a, 1).await, vec![9]);
    assert_eq!(ids(&mut b, 1).await, vec![8]);
    assert_silent(&mut a).await;
    assert_silent(&mut b).await;
    r.stop().await;
}

#[tokio::test]
async fn since_replay_then_live_without_duplicates() {
    let r = start().await;
    r.publish_range("org_a", 1..=10).await;
    let mut ws = r.connect(&token("org_a"), Some(4)).await.unwrap();
    assert_eq!(ids(&mut ws, 6).await, (5..=10).collect::<Vec<_>>());
    r.publish_range("org_a", 11..=15).await;
    // Re-publishing an id still in the buffer (core retry) is dropped.
    r.publish(&event("org_a", 8)).await;
    r.publish(&event("org_a", 15)).await;
    assert_eq!(ids(&mut ws, 5).await, (11..=15).collect::<Vec<_>>());
    assert_silent(&mut ws).await;
    assert_eq!(r.metric("agentroom_relay_events_total").await, 15.0);
    assert_eq!(
        r.metric("agentroom_relay_duplicate_events_total").await,
        2.0
    );

    // since beyond the buffer: nothing replayed, live only.
    let mut late = r.connect(&token("org_a"), Some(15)).await.unwrap();
    assert_silent(&mut late).await;
    // No since: live only.
    let mut live = r.connect(&token("org_a"), None).await.unwrap();
    assert_silent(&mut live).await;
    r.publish(&event("org_a", 16)).await;
    assert_eq!(ids(&mut late, 1).await, vec![16]);
    assert_eq!(ids(&mut live, 1).await, vec![16]);
    r.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn handoff_under_concurrent_publishing_has_no_gaps_or_dupes() {
    let mut cfg = Config::new(PUB, JWT);
    cfg.channel_capacity = 100_000; // this test is about the handoff, not lag
    let r = std::sync::Arc::new(start_with(cfg).await);
    let publisher = {
        let r = r.clone();
        tokio::spawn(async move {
            for chunk in 0..200 {
                let start = chunk * 10 + 1;
                r.publish_range("org_a", start..=start + 9).await;
            }
        })
    };
    // Connect while publishing is in flight.
    tokio::time::sleep(Duration::from_millis(20)).await;
    let mut ws = r.connect(&token("org_a"), Some(0)).await.unwrap();
    let mut got = Vec::new();
    while got.last() != Some(&2000) {
        let v = next_json(&mut ws, Duration::from_secs(10))
            .await
            .expect("stream ended early");
        got.push(v["id"].as_i64().unwrap());
    }
    publisher.await.unwrap();
    let first = got[0];
    assert!(
        (1..=1001).contains(&first),
        "replay should start inside the ring, got {first}"
    );
    assert_eq!(
        got,
        (first..=2000).collect::<Vec<_>>(),
        "ids must be contiguous with no duplicates"
    );
    assert_silent(&mut ws).await;
}

#[tokio::test]
async fn ring_buffer_keeps_last_1000_per_tenant() {
    let r = start().await;
    r.publish_range("org_a", 1..=1500).await;
    r.publish_range("org_b", 2001..=2010).await;
    let mut ws = r.connect(&token("org_a"), Some(0)).await.unwrap();
    assert_eq!(ids(&mut ws, 1000).await, (501..=1500).collect::<Vec<_>>());
    assert_silent(&mut ws).await;
    // Another tenant's buffer is unaffected.
    let mut b = r.connect(&token("org_b"), Some(0)).await.unwrap();
    assert_eq!(ids(&mut b, 10).await, (2001..=2010).collect::<Vec<_>>());
    r.stop().await;
}

#[tokio::test]
async fn batch_publish_fans_out_in_order() {
    let r = start().await;
    let mut a = r.connect(&token("org_a"), None).await.unwrap();
    let mut b = r.connect(&token("org_b"), None).await.unwrap();
    let events: Vec<Value> = (1..=50)
        .map(|i| event(if i % 2 == 0 { "org_a" } else { "org_b" }, i))
        .collect();
    r.publish(&json!({ "events": events })).await;
    assert_eq!(
        ids(&mut a, 25).await,
        (1..=50).filter(|i| i % 2 == 0).collect::<Vec<_>>()
    );
    assert_eq!(
        ids(&mut b, 25).await,
        (1..=50).filter(|i| i % 2 == 1).collect::<Vec<_>>()
    );
    // Empty batch is fine.
    r.publish(&json!({"events": []})).await;
    // Event JSON is passed through unchanged.
    r.publish(&event("org_a", 51)).await;
    assert_eq!(
        next_json(&mut a, Duration::from_secs(5)).await.unwrap(),
        event("org_a", 51)
    );
    assert_eq!(r.metric("agentroom_relay_events_total").await, 51.0);
    r.stop().await;
}

#[tokio::test]
async fn metrics_track_connections_events_and_auth_failures() {
    let r = start().await;
    assert_eq!(r.metric("agentroom_relay_connections").await, 0.0);
    let mut a = r.connect(&token("org_a"), None).await.unwrap();
    let b = r.connect(&token("org_b"), None).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(r.metric("agentroom_relay_connections").await, 2.0);
    r.publish_range("org_a", 1..=3).await;
    assert_eq!(ids(&mut a, 3).await, vec![1, 2, 3]);
    assert_eq!(r.metric("agentroom_relay_events_total").await, 3.0);
    let _ = r.publish_raw(Some("nope"), "{}").await;
    let _ = r.connect("bad", None).await;
    assert_eq!(r.metric("agentroom_relay_auth_failures_total").await, 2.0);
    a.close(None).await.unwrap();
    drop(b);
    let mut n = 1.0;
    for _ in 0..50 {
        n = r.metric("agentroom_relay_connections").await;
        if n == 0.0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(n, 0.0);
    let text = r
        .http
        .get(r.url("/metrics"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(text.contains("# TYPE agentroom_relay_connections gauge"));
    assert!(text.contains("# TYPE agentroom_relay_events_total counter"));
    r.stop().await;
}

#[tokio::test]
async fn lagging_client_gets_resync_and_close() {
    let mut cfg = Config::new(PUB, JWT);
    cfg.channel_capacity = 4;
    let r = start_with(cfg).await;
    let mut ws = r.connect(&token("org_a"), None).await.unwrap();
    // One request publishes 500 events synchronously; the socket task cannot keep up
    // with a 4-slot channel, so it must lag.
    r.publish_range("org_a", 1..=500).await;
    let mut resync = None;
    let mut close_code = None;
    while let Ok(Some(msg)) = tokio::time::timeout(Duration::from_secs(5), ws.next()).await {
        match msg {
            Ok(Message::Text(t)) => {
                let v: Value = serde_json::from_str(&t).unwrap();
                if v["type"] == "relay.resync" {
                    resync = Some(v);
                }
            }
            Ok(Message::Close(f)) => {
                close_code = f.map(|f| f.code);
                break;
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    assert_eq!(
        resync,
        Some(json!({"type": "relay.resync", "data": {"reason": "lagged"}}))
    );
    assert_eq!(close_code, Some(CloseCode::from(4000)));
    assert_eq!(r.metric("agentroom_relay_resyncs_total").await, 1.0);
    r.stop().await;
}

#[tokio::test]
async fn shutdown_closes_sockets_with_1001() {
    let r = start().await;
    let mut ws = r.connect(&token("org_a"), None).await.unwrap();
    ws.send(Message::Text("ignored by relay".into()))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let Relay { stop, task, .. } = r;
    stop.unwrap().send(()).unwrap();
    let mut code = None;
    while let Ok(Some(msg)) = tokio::time::timeout(Duration::from_secs(5), ws.next()).await {
        if let Ok(Message::Close(f)) = msg {
            code = f.map(|f| f.code);
            break;
        }
    }
    assert_eq!(code, Some(CloseCode::Away));
    tokio::time::timeout(Duration::from_secs(10), task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn ping_is_sent_on_interval() {
    let mut cfg = Config::new(PUB, JWT);
    cfg.ping_interval = Duration::from_millis(100);
    let r = start_with(cfg).await;
    let mut ws = r.connect(&token("org_a"), None).await.unwrap();
    let got_ping = tokio::time::timeout(Duration::from_secs(3), async {
        while let Some(Ok(msg)) = ws.next().await {
            if matches!(msg, Message::Ping(_)) {
                return true;
            }
        }
        false
    })
    .await
    .unwrap_or(false);
    assert!(got_ping);
    r.stop().await;
}

//! Prometheus text metrics (no payloads, no labels with user data).

use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};

#[derive(Default)]
pub struct Metrics {
    pub connections: AtomicI64,
    pub events_total: AtomicU64,
    pub auth_failures_total: AtomicU64,
    pub duplicates_total: AtomicU64,
    pub resyncs_total: AtomicU64,
}

impl Metrics {
    pub fn render(&self, tenants: usize) -> String {
        let c = self.connections.load(Ordering::Relaxed);
        let e = self.events_total.load(Ordering::Relaxed);
        let a = self.auth_failures_total.load(Ordering::Relaxed);
        let d = self.duplicates_total.load(Ordering::Relaxed);
        let r = self.resyncs_total.load(Ordering::Relaxed);
        format!(
            "# HELP agentroom_relay_connections Open WebSocket connections.\n\
             # TYPE agentroom_relay_connections gauge\n\
             agentroom_relay_connections {c}\n\
             # HELP agentroom_relay_events_total Events accepted on /internal/publish (duplicates excluded).\n\
             # TYPE agentroom_relay_events_total counter\n\
             agentroom_relay_events_total {e}\n\
             # HELP agentroom_relay_auth_failures_total Rejected publish secrets and WebSocket tokens.\n\
             # TYPE agentroom_relay_auth_failures_total counter\n\
             agentroom_relay_auth_failures_total {a}\n\
             # HELP agentroom_relay_duplicate_events_total Published events dropped because their id was already buffered.\n\
             # TYPE agentroom_relay_duplicate_events_total counter\n\
             agentroom_relay_duplicate_events_total {d}\n\
             # HELP agentroom_relay_resyncs_total Connections closed with relay.resync because the client lagged.\n\
             # TYPE agentroom_relay_resyncs_total counter\n\
             agentroom_relay_resyncs_total {r}\n\
             # HELP agentroom_relay_tenants Tenants with a buffer in memory.\n\
             # TYPE agentroom_relay_tenants gauge\n\
             agentroom_relay_tenants {tenants}\n"
        )
    }
}

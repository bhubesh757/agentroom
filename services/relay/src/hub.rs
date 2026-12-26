//! Per-tenant ring buffers and live broadcast channels.

use serde_json::Value;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
};
use tokio::sync::broadcast;

/// One event, already serialised once to the exact text frame clients receive.
#[derive(Debug, Clone)]
pub struct StoredEvent {
    pub id: i64,
    pub json: Arc<str>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PublishError {
    /// Body is not one Event or `{"events":[...]}` (message is safe to return, no payload data).
    Invalid(String),
}

struct Ring {
    events: VecDeque<StoredEvent>,
    ids: HashSet<i64>,
}

struct Tenant {
    // Publishing and subscribing both take this lock, so "subscribe + snapshot"
    // is atomic with respect to "append + broadcast": no gap and no overlap.
    ring: Mutex<Ring>,
    tx: broadcast::Sender<StoredEvent>,
}

pub struct Hub {
    tenants: Mutex<HashMap<String, Arc<Tenant>>>,
    ring_capacity: usize,
    channel_capacity: usize,
}

/// Result of a subscribe: live receiver plus the replay snapshot.
pub struct Subscription {
    pub rx: broadcast::Receiver<StoredEvent>,
    pub replay: Vec<StoredEvent>,
}

impl Hub {
    pub fn new(ring_capacity: usize, channel_capacity: usize) -> Self {
        Hub {
            tenants: Mutex::new(HashMap::new()),
            ring_capacity: ring_capacity.max(1),
            channel_capacity: channel_capacity.max(1),
        }
    }

    fn tenant(&self, tenant_id: &str) -> Arc<Tenant> {
        let mut map = self.tenants.lock().expect("tenants lock");
        map.entry(tenant_id.to_string())
            .or_insert_with(|| {
                let (tx, _) = broadcast::channel(self.channel_capacity);
                Arc::new(Tenant {
                    ring: Mutex::new(Ring {
                        events: VecDeque::with_capacity(self.ring_capacity),
                        ids: HashSet::with_capacity(self.ring_capacity),
                    }),
                    tx,
                })
            })
            .clone()
    }

    pub fn tenant_count(&self) -> usize {
        self.tenants.lock().expect("tenants lock").len()
    }

    /// Parse a publish body (one Event or `{"events":[...]}`), validate every
    /// event first, then publish all. Returns how many were new (duplicate ids
    /// still in a tenant's ring are dropped, so core retries are idempotent).
    pub fn publish_body(&self, body: &[u8]) -> Result<PublishStats, PublishError> {
        let value: Value = serde_json::from_slice(body)
            .map_err(|_| PublishError::Invalid("body is not valid JSON".into()))?;
        let items = match value {
            Value::Object(mut obj) if obj.contains_key("events") => match obj.remove("events") {
                Some(Value::Array(items)) => items,
                _ => return Err(PublishError::Invalid("\"events\" must be an array".into())),
            },
            other @ Value::Object(_) => vec![other],
            _ => {
                return Err(PublishError::Invalid(
                    "body must be an Event object or {\"events\":[...]}".into(),
                ))
            }
        };
        let mut parsed = Vec::with_capacity(items.len());
        for (i, ev) in items.into_iter().enumerate() {
            let obj = ev
                .as_object()
                .ok_or_else(|| PublishError::Invalid(format!("event {i} is not an object")))?;
            let tenant = match obj.get("tenant_id") {
                Some(Value::String(t)) if !t.is_empty() => t.clone(),
                _ => {
                    return Err(PublishError::Invalid(format!(
                        "event {i}: tenant_id must be a non-empty string"
                    )))
                }
            };
            let id = obj.get("id").and_then(Value::as_i64).ok_or_else(|| {
                PublishError::Invalid(format!("event {i}: id must be an integer"))
            })?;
            parsed.push((tenant, id, Arc::<str>::from(ev.to_string())));
        }
        let mut stats = PublishStats::default();
        for (tenant, id, json) in parsed {
            if self.publish_one(&tenant, StoredEvent { id, json }) {
                stats.accepted += 1;
            } else {
                stats.duplicates += 1;
            }
        }
        Ok(stats)
    }

    /// Append to the ring and broadcast. Returns false for a duplicate id.
    pub fn publish_one(&self, tenant_id: &str, ev: StoredEvent) -> bool {
        let tenant = self.tenant(tenant_id);
        let mut ring = tenant.ring.lock().expect("ring lock");
        if !ring.ids.insert(ev.id) {
            return false;
        }
        if ring.events.len() >= self.ring_capacity {
            if let Some(old) = ring.events.pop_front() {
                ring.ids.remove(&old.id);
            }
        }
        ring.events.push_back(ev.clone());
        // Err only means nobody is listening right now; the ring still has it.
        let _ = tenant.tx.send(ev);
        true
    }

    /// Subscribe to live events and snapshot buffered events with id > since,
    /// atomically. `since = None` means live only.
    pub fn subscribe(&self, tenant_id: &str, since: Option<i64>) -> Subscription {
        let tenant = self.tenant(tenant_id);
        let ring = tenant.ring.lock().expect("ring lock");
        let rx = tenant.tx.subscribe();
        let replay = match since {
            Some(since) => ring
                .events
                .iter()
                .filter(|e| e.id > since)
                .cloned()
                .collect(),
            None => Vec::new(),
        };
        Subscription { rx, replay }
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct PublishStats {
    pub accepted: u64,
    pub duplicates: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(t: &str, id: i64) -> String {
        format!(r#"{{"id":{id},"tenant_id":"{t}","type":"speech","data":{{"text":"hi"}}}}"#)
    }

    #[test]
    fn ring_caps_and_replays_after_since() {
        let hub = Hub::new(3, 16);
        for id in 1..=5 {
            hub.publish_body(ev("a", id).as_bytes()).unwrap();
        }
        let ids: Vec<i64> = hub
            .subscribe("a", Some(0))
            .replay
            .iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(ids, vec![3, 4, 5]);
        let ids: Vec<i64> = hub
            .subscribe("a", Some(4))
            .replay
            .iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(ids, vec![5]);
        assert!(hub.subscribe("a", None).replay.is_empty());
        assert!(hub.subscribe("b", Some(0)).replay.is_empty());
    }

    #[test]
    fn duplicate_ids_are_dropped() {
        let hub = Hub::new(10, 16);
        let s = hub.publish_body(ev("a", 1).as_bytes()).unwrap();
        assert_eq!(s.accepted, 1);
        let s = hub.publish_body(ev("a", 1).as_bytes()).unwrap();
        assert_eq!((s.accepted, s.duplicates), (0, 1));
    }

    #[test]
    fn validation_rejects_whole_batch() {
        let hub = Hub::new(10, 16);
        let body = format!(r#"{{"events":[{},{{"id":2}}]}}"#, ev("a", 1));
        assert!(hub.publish_body(body.as_bytes()).is_err());
        assert!(hub.subscribe("a", Some(0)).replay.is_empty());
        assert!(hub.publish_body(b"[1,2]").is_err());
        assert!(hub.publish_body(br#"{"id":"x","tenant_id":"a"}"#).is_err());
        assert!(hub.publish_body(br#"{"id":1,"tenant_id":""}"#).is_err());
        assert!(hub.publish_body(br#"{"events":{}}"#).is_err());
        assert!(hub.publish_body(b"not json").is_err());
    }
}

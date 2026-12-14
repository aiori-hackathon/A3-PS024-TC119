//! Opt-in bounded demo telemetry. No request data or credential identifiers.
use serde::Serialize;
use std::sync::{
    OnceLock,
    atomic::{AtomicU64, Ordering},
    mpsc::{SyncSender, sync_channel},
};
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    RequestReceived,
    ChallengePrepared,
    NoncePrepared,
    ProofVerified,
    ClaimConfirmed,
    RequestRefused,
    OriginRequestReceived,
    ResourcePrepared,
    ResourceReceived,
    GrantRegistered,
    VoucherRegistered,
    VoucherBound,
    IssuanceCompleted,
}
#[derive(Serialize)]
struct Event {
    schema: &'static str,
    at_ms: u64,
    seq: u64,
    dropped: u64,
    service: String,
    step: Step,
}
static SEQUENCE: AtomicU64 = AtomicU64::new(0);
static DROPPED: AtomicU64 = AtomicU64::new(0);
pub fn emit(step: Step) {
    static SINK: OnceLock<Option<(SyncSender<Event>, String)>> = OnceLock::new();
    let sink = SINK.get_or_init(|| {
        let role = std::env::var("TF_DEMO_SERVICE").ok()?;
        if !["a", "b", "issuer", "origin"].contains(&role.as_str()) {
            return None;
        }
        let (tx, rx) = sync_channel::<Event>(128);
        std::thread::Builder::new()
            .name("demo-events".into())
            .spawn(move || {
                use std::io::Write;
                for event in rx {
                    if let Ok(line) = serde_json::to_vec(&event) {
                        let mut err = std::io::stderr().lock();
                        let _ = err.write_all(&line);
                        let _ = err.write_all(b"\n");
                    }
                }
            })
            .ok()?;
        Some((tx, role))
    });
    if let Some((tx, role)) = sink {
        let at_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        let event = Event {
            schema: "tf-demo-event-1",
            at_ms,
            seq: SEQUENCE.fetch_add(1, Ordering::Relaxed) + 1,
            dropped: DROPPED.load(Ordering::Relaxed),
            service: role.clone(),
            step,
        };
        if tx.try_send(event).is_err() {
            DROPPED.fetch_add(1, Ordering::Relaxed);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn event_schema_has_only_fixed_metadata() {
        let e = Event {
            schema: "tf-demo-event-1",
            at_ms: 1,
            seq: 1,
            dropped: 0,
            service: "a".into(),
            step: Step::ProofVerified,
        };
        let v = serde_json::to_value(e).unwrap();
        assert_eq!(v.as_object().unwrap().len(), 6);
        assert_eq!(v["step"], "proof_verified");
    }
}

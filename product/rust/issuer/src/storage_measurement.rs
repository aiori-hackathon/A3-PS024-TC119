//! Test-only wall-clock attribution. Compiled out of normal builds. No request
//! fields are recorded. Local operation numbers are not network identifiers.
use std::{
    cell::RefCell,
    io::Write,
    sync::{
        OnceLock,
        atomic::{AtomicU64, Ordering},
        mpsc::{SyncSender, sync_channel},
    },
    time::{Duration, Instant},
};

#[derive(Clone, Copy)]
pub enum Stage {
    Registration,
    Reservation,
    Completion,
    Lookup,
    Signing,
}
impl Stage {
    fn label(self) -> &'static str {
        match self {
            Self::Registration => "registration_transaction",
            Self::Reservation => "reservation_transaction",
            Self::Completion => "completion_transaction",
            Self::Lookup => "completed_lookup",
            Self::Signing => "rsa_signing",
        }
    }
}
struct Record {
    operation: u64,
    phase: &'static str,
    queue_us: Option<u64>,
    stages: Vec<serde_json::Value>,
}
thread_local! {
    static CURRENT: RefCell<Option<Record>> = const { RefCell::new(None) };
    static QUEUE: RefCell<Option<u64>> = const { RefCell::new(None) };
    static TRANSACTION: RefCell<Option<Stage>> = const { RefCell::new(None) };
}
static IDS: AtomicU64 = AtomicU64::new(0);
static DROPPED: AtomicU64 = AtomicU64::new(0);
static SENDER: OnceLock<Option<SyncSender<serde_json::Value>>> = OnceLock::new();
fn sender() -> Option<&'static SyncSender<serde_json::Value>> {
    SENDER
        .get_or_init(|| {
            if std::env::var("TF_STORAGE_MEASUREMENT").as_deref() != Ok("1") {
                return None;
            }
            let (tx, rx) = sync_channel::<serde_json::Value>(128);
            if std::thread::Builder::new()
                .name("storage-measurement".into())
                .spawn(move || {
                    for event in rx {
                        // Release the shared stderr lock between records so the
                        // existing native audit writer remains independent.
                        let mut stderr = std::io::stderr().lock();
                        if writeln!(stderr, "{event}").is_err() {
                            break;
                        }
                    }
                })
                .is_err()
            {
                return None;
            }
            Some(tx)
        })
        .as_ref()
}
fn micros(duration: Duration) -> u64 {
    duration.as_micros().min(u64::MAX as u128) as u64
}
/// The server sets this only after successful decode, immediately before the
/// issuer call. It includes blocking-pool scheduling and issuer mutex wait.
pub fn queue_for_next_scope(duration: Duration) {
    QUEUE.with(|q| *q.borrow_mut() = Some(micros(duration)));
}
pub struct Scope {
    start: Instant,
    enabled: bool,
    ok: bool,
}
impl Scope {
    pub fn begin(phase: &'static str) -> Self {
        let enabled = sender().is_some() && CURRENT.with(|c| c.borrow().is_none());
        let queue_us = QUEUE.with(|q| q.borrow_mut().take());
        if enabled {
            CURRENT.with(|c| {
                *c.borrow_mut() = Some(Record {
                    operation: IDS.fetch_add(1, Ordering::Relaxed) + 1,
                    phase,
                    queue_us,
                    stages: Vec::with_capacity(5),
                });
            });
        }
        Self {
            start: Instant::now(),
            enabled,
            ok: false,
        }
    }
    pub fn result<T, E>(&mut self, result: &Result<T, E>) {
        self.ok = result.is_ok();
    }
}
impl Drop for Scope {
    fn drop(&mut self) {
        let elapsed_us = micros(self.start.elapsed());
        if !self.enabled {
            return;
        }
        if let Some(record) = CURRENT.with(|c| c.borrow_mut().take()) {
            let event = serde_json::json!({"schema":"tf-issuer-stage-1","operation":record.operation,"phase":record.phase,"outcome":if self.ok {"ok"} else {"error"},"elapsed_us":elapsed_us,"queue_us":record.queue_us,"stages":record.stages,"dropped":DROPPED.load(Ordering::Relaxed)});
            if sender().is_none_or(|tx| tx.try_send(event).is_err()) {
                DROPPED.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
}
pub struct Span {
    stage: Stage,
    start: Instant,
    enabled: bool,
    outcome: &'static str,
}
impl Span {
    pub fn begin(stage: Stage) -> Self {
        Self {
            stage,
            start: Instant::now(),
            enabled: CURRENT.with(|c| c.borrow().is_some()),
            outcome: "error",
        }
    }
    pub fn result<T, E>(&mut self, result: &Result<T, E>) {
        if result.is_ok() {
            self.outcome = "ok";
        }
    }
    pub fn lookup<T, E>(&mut self, result: &Result<Option<T>, E>) {
        self.outcome = match result {
            Ok(Some(_)) => "hit",
            Ok(None) => "empty",
            Err(_) => "error",
        };
    }
}
impl Drop for Span {
    fn drop(&mut self) {
        let elapsed_us = micros(self.start.elapsed());
        if self.enabled {
            CURRENT.with(|c| {if let Some(record)=c.borrow_mut().as_mut() {if record.stages.len()<5 {record.stages.push(serde_json::json!({"stage":self.stage.label(),"outcome":self.outcome,"elapsed_us":elapsed_us}));} else {DROPPED.fetch_add(1,Ordering::Relaxed);} }});
        }
    }
}
pub struct TransactionTag(Option<Stage>);
impl TransactionTag {
    pub fn set(stage: Stage) -> Self {
        Self(TRANSACTION.with(|t| t.replace(Some(stage))))
    }
}
impl Drop for TransactionTag {
    fn drop(&mut self) {
        TRANSACTION.with(|t| t.replace(self.0));
    }
}
pub fn transaction_span() -> Option<Span> {
    TRANSACTION.with(|t| t.borrow().map(Span::begin))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transaction_tags_restore_without_scopes() {
        assert!(transaction_span().is_none());
        {
            let _tag = TransactionTag::set(Stage::Reservation);
            assert_eq!(
                transaction_span().unwrap().stage.label(),
                "reservation_transaction"
            );
        }
        assert!(transaction_span().is_none());
        assert_eq!(micros(Duration::from_nanos(1500)), 1);
    }
}

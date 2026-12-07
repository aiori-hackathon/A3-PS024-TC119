//! No remote/env fault controls. Installation exists only in explicit test builds.
use crate::Result;
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Point {
    BeforeReservationCommit,
    ReservationCommitted,
    SignStarted,
    SignCompleted,
    BatchSigned,
    BeforeResponseCommit,
    ResponseCommitted,
    BeforeSuccessHeaders,
    OperationRefused,
    SqliteFull,
}
impl Point {
    pub fn name(self) -> &'static str {
        match self {
            Self::BeforeReservationCommit => "before-reservation-commit",
            Self::ReservationCommitted => "reservation-committed",
            Self::SignStarted => "sign-started",
            Self::SignCompleted => "sign-completed",
            Self::BatchSigned => "batch-signed",
            Self::BeforeResponseCommit => "before-response-commit",
            Self::ResponseCommitted => "response-committed",
            Self::BeforeSuccessHeaders => "before-success-headers",
            Self::OperationRefused => "operation-refused",
            Self::SqliteFull => "sqlite-full",
        }
    }
}
pub fn reach(point: Point, index: usize, digest: Option<&str>) -> Result<()> {
    #[cfg(feature = "fault-injection")]
    if let Some(hook) = injection::HOOK.get() {
        return hook(point, index, digest);
    }
    let _ = (point, index, digest);
    Ok(())
}
#[cfg(feature = "fault-injection")]
mod injection {
    use super::*;
    use crate::LedgerError;
    use std::sync::{
        OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    };
    pub type Hook = dyn Fn(Point, usize, Option<&str>) -> Result<()> + Send + Sync;
    pub static HOOK: OnceLock<Box<Hook>> = OnceLock::new();
    static FULL: AtomicBool = AtomicBool::new(false);
    static CLOCK: AtomicU64 = AtomicU64::new(0);
    pub fn install(hook: Box<Hook>) -> Result<()> {
        HOOK.set(hook).map_err(|_| LedgerError::Conflict)
    }
    pub fn limit_next_reservation() {
        FULL.store(true, Ordering::SeqCst);
    }
    pub fn set_clock(now: u64) {
        CLOCK.store(now, Ordering::SeqCst);
    }
    pub fn clock(real: u64) -> u64 {
        let now = CLOCK.load(Ordering::SeqCst);
        if now == 0 { real } else { now }
    }
    pub fn limit_pages(conn: &rusqlite::Connection) -> Result<()> {
        if FULL.swap(false, Ordering::SeqCst) {
            let pages: i64 = conn.query_row("PRAGMA page_count", [], |r| r.get(0))?;
            conn.pragma_update(None, "max_page_count", pages)?;
        }
        Ok(())
    }
}
#[cfg(feature = "fault-injection")]
pub(crate) use injection::{clock, limit_pages};
#[cfg(feature = "fault-injection")]
pub use injection::{install, limit_next_reservation, set_clock};

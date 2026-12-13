//! Durable issuer, signer and permissioned local HTTP component adapter.
//! Callers must authenticate admission and verify live runtime generation
//! authority separately; an open database is not gateway readiness.
pub mod checkpoints;
mod ledger;
mod lifecycle;
mod separated;
#[cfg(unix)]
pub mod server;
mod signer;
mod storage;
#[cfg(feature = "storage-measurement")]
pub mod storage_measurement;
pub use ledger::{Allocation, Ledger, LedgerError, ReserveOutcome, Result, StorageStatus};
pub use signer::{Issuer, Signer, generate_key};

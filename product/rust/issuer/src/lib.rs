//! Durable issuer, signer and permissioned local HTTP component adapter.
//! Callers must authenticate admission and verify live runtime generation
//! authority separately; an open database is not gateway readiness.
pub mod checkpoints;
mod ledger;
mod lifecycle;
mod redis_store;
mod separated;
#[cfg(unix)]
pub mod server;
mod signer;
mod storage;
#[cfg(feature = "storage-measurement")]
pub mod storage_measurement;
pub use ledger::{
    Allocation, BackendDetails, FaultedRetireOutcome, IssuerStoreExpectation,
    IssuerStoreObservation, Ledger, LedgerError, RedisStoreIdentity, ReserveOutcome, Result,
    StorageBackendKind, StorageConfig, StorageStatus,
};
pub use redis_store::{
    CoordinatorIssuerStoreObserver, coordinator_issuer_store_check,
    coordinator_issuer_store_check_with_clock, pinned_redis_store_identity,
};
pub use signer::{Issuer, Signer, generate_key};

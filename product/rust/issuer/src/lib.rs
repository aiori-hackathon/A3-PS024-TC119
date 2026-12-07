//! Issuer storage primitives. The HTTP issuer and signing coordinator are not
//! implemented here. Callers must authenticate admission and verify live runtime
//! generation authority separately; an open database is not gateway readiness.
mod ledger;
mod storage;
pub use ledger::{Allocation, Ledger, LedgerError, ReserveOutcome, StorageStatus};

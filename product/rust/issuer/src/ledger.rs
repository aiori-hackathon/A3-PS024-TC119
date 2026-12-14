use crate::redis_store::RedisLedger;
use crate::storage;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use std::{
    fs::File,
    path::{Path, PathBuf},
};
use tokenforge_protocol::{
    self as protocol, BindIssueRequest, BindIssueResponse, GrantAck, IssueRequest, IssueResponse,
    Policy, RegisterGrant, RegisterVoucher, VoucherAck,
};

type PriorGrantRow = (String, String, Vec<u8>, Vec<u8>, String);
type BindGrantRow = (String, String, String, Vec<u8>, String, Option<String>);

const MAX_GRANTS: u64 = 10000;
const SCHEMA: &str = include_str!("schema.sql");

pub(crate) fn sql_integer(value: u64) -> Result<i64> {
    i64::try_from(value).map_err(|_| LedgerError::InvalidInput)
}
pub(crate) fn unsigned(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<u64> {
    let value: i64 = row.get(index)?;
    u64::try_from(value).map_err(|_| rusqlite::Error::InvalidQuery)
}
pub type Result<T> = std::result::Result<T, LedgerError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LedgerError {
    InvalidInput,
    Denied,
    Conflict,
    Capacity,
    WindowClosed,
    Retired,
    UnsafeClock,
    Storage,
    Busy,
    Faulted,
    UnsafePath,
    AlreadyOpen,
    AlreadyInitialized,
    Uninitialized,
    PolicyMismatch,
    UnsupportedSqlite,
}
impl From<rusqlite::Error> for LedgerError {
    fn from(error: rusqlite::Error) -> Self {
        #[cfg(feature = "fault-injection")]
        if error.sqlite_error_code() == Some(rusqlite::ErrorCode::DiskFull) {
            let _ = crate::checkpoints::reach(crate::checkpoints::Point::SqliteFull, 0, None);
        }
        match error.sqlite_error_code() {
            Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => {
                Self::Busy
            }
            _ => Self::Storage,
        }
    }
}
impl From<protocol::ContractError> for LedgerError {
    fn from(_: protocol::ContractError) -> Self {
        Self::InvalidInput
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StorageConfig {
    Sqlite,
    Redis { socket: PathBuf },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StorageBackendKind {
    Sqlite,
    Redis,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackendDetails {
    Sqlite {
        sqlite_version: String,
        wal: bool,
        synchronous_full: bool,
    },
    Redis {
        redis_version: String,
        redis_run_id: String,
        store_lineage: String,
        write_seq: u64,
        noeviction: bool,
        memory_only: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageStatus {
    pub backend: StorageBackendKind,
    pub details: BackendDetails,
    pub grants: u64,
    pub reservations: u64,
    pub retired: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssuerStoreExpectation {
    pub service_id: String,
    pub redis_run_id: String,
    pub deployment_id: String,
    pub store_lineage: String,
    pub generation_id: String,
    pub policy_digest: String,
    pub coordinator_boot: String,
    pub members_digest: String,
    pub observed_write_seq: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssuerStoreObservation {
    pub redis_run_id: String,
    pub store_lineage: String,
    pub write_seq: u64,
    pub grants: u64,
    pub operations: u64,
    pub last_now_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedisStoreIdentity {
    pub service_id: String,
    pub deployment_id: String,
    pub store_lineage: String,
    pub redis_run_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FaultedRetireOutcome {
    RedisAndAnchorRetired,
    LocalAnchorHistoryLost,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReserveOutcome {
    Reserved,
    Pending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Allocation {
    pub quota: u64,
    pub allocated: u64,
    pub reserved: u64,
}

pub(crate) fn random_id() -> Result<String> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| LedgerError::Storage)?;
    Ok(protocol::hex(&bytes))
}
pub(crate) fn hex_id(text: &str) -> bool {
    text.len() == 32
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub(crate) fn safe_now(now: u64) -> Result<()> {
    if now > 9007199254740991 {
        Err(LedgerError::UnsafeClock)
    } else {
        Ok(())
    }
}

pub(crate) struct SqliteLedger {
    pub(crate) conn: Connection,
    _owner: File,
    pub(crate) policy: Policy,
    failed: bool,
    pub(crate) separated: bool,
}

impl SqliteLedger {
    pub(crate) fn ownership_lease(&self) -> Result<File> {
        self._owner.try_clone().map_err(|_| LedgerError::Storage)
    }
    pub(crate) fn create(directory: &Path, policy: &Policy, now: u64) -> Result<Self> {
        protocol::validate_policy(policy)?;
        safe_now(now)?;
        let parent = storage::directory(directory, true)?;
        crate::redis_store::ensure_no_redis_anchor(directory)?;
        let owner = storage::owner(directory, &parent, true)?;
        let mut conn = storage::database(directory, &parent, true)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(SCHEMA)?;
        tx.pragma_update(None, "application_id", storage::APP_ID)?;
        tx.pragma_update(None, "user_version", storage::VERSION)?;
        tx.execute(
            "INSERT INTO epochs(service_id,epoch_id,start_ms,end_ms,quota) VALUES(?1,?2,?3,?4,?5)",
            params![
                policy.service_id,
                policy.quota_epoch_id,
                sql_integer(protocol::anchor_bounds(policy)?.0)?,
                sql_integer(protocol::anchor_bounds(policy)?.1)?,
                sql_integer(policy.quota)?
            ],
        )?;
        tx.execute("INSERT INTO generations(generation_id,service_id,epoch_id,policy_digest,policy_json,state) VALUES(?1,?2,?3,?4,?5,'CURRENT')",params![policy.generation_id,policy.service_id,policy.quota_epoch_id,protocol::policy_digest(policy)?,protocol::encode(policy)?])?;
        tx.execute("INSERT INTO metadata(singleton,schema_version,deployment_id,current_generation,schema_fingerprint,last_now_ms,faulted) VALUES(1,3,?1,?2,?3,?4,0)",params![random_id()?,policy.generation_id,storage::fingerprint(&tx)?,sql_integer(now)?])?;
        tx.commit()?;
        parent.sync_all().map_err(|_| LedgerError::Storage)?;
        let ledger = Self {
            conn,
            _owner: owner,
            policy: policy.clone(),
            failed: false,
            separated: false,
        };
        ledger.check_database()?;
        Ok(ledger)
    }
    pub(crate) fn open_version(
        directory: &Path,
        policy: &Policy,
        now: u64,
        separated: bool,
    ) -> Result<Self> {
        protocol::validate_policy(policy)?;
        safe_now(now)?;
        let parent = storage::directory(directory, false)?;
        crate::redis_store::ensure_no_redis_anchor(directory)?;
        let owner = storage::owner(directory, &parent, false)?;
        let conn = storage::database_version(
            directory,
            &parent,
            false,
            if separated { 4 } else { storage::VERSION },
        )?;
        let mut ledger = Self {
            conn,
            _owner: owner,
            policy: policy.clone(),
            failed: false,
            separated,
        };
        ledger.check_database()?;
        ledger.transact(now, false, true, |_, _| Ok(()))?;
        Ok(ledger)
    }
    fn check_database(&self) -> Result<()> {
        let app: i64 = self
            .conn
            .pragma_query_value(None, "application_id", |r| r.get(0))?;
        let version: i64 = self
            .conn
            .pragma_query_value(None, "user_version", |r| r.get(0))?;
        if app != storage::APP_ID || version != if self.separated { 4 } else { storage::VERSION } {
            return Err(LedgerError::Uninitialized);
        }
        let quick: String = self
            .conn
            .query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        let foreign: u64 =
            self.conn
                .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    unsigned(r, 0)
                })?;
        if quick != "ok" || foreign != 0 {
            return Err(LedgerError::Storage);
        }
        let (schema_version, generation, fingerprint, faulted): (i64, String, String, i64) =
            self.conn.query_row(
                "SELECT schema_version,current_generation,schema_fingerprint,faulted FROM metadata WHERE singleton=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
        if schema_version != storage::VERSION || fingerprint != storage::fingerprint(&self.conn)? {
            return Err(LedgerError::Storage);
        }
        if faulted != 0 {
            return Err(LedgerError::Faulted);
        }
        if generation != self.policy.generation_id {
            return Err(LedgerError::PolicyMismatch);
        }
        let (digest, wire): (String, Vec<u8>) = self.conn.query_row(
            "SELECT policy_digest,policy_json FROM generations WHERE generation_id=?1",
            [&generation],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if digest != protocol::policy_digest(&self.policy)?
            || wire != protocol::encode(&self.policy)?
        {
            return Err(LedgerError::PolicyMismatch);
        }
        let (start, end, quota): (u64, u64, u64) = self.conn.query_row(
            "SELECT start_ms,end_ms,quota FROM epochs WHERE service_id=?1 AND epoch_id=?2",
            params![self.policy.service_id, self.policy.quota_epoch_id],
            |r| Ok((unsigned(r, 0)?, unsigned(r, 1)?, unsigned(r, 2)?)),
        )?;
        if (start, end, quota)
            != (
                protocol::anchor_bounds(&self.policy)?.0,
                protocol::anchor_bounds(&self.policy)?.1,
                self.policy.quota,
            )
        {
            return Err(LedgerError::Storage);
        }
        if self.policy.rolling.is_some() {
            let mut statement = self
                .conn
                .prepare("SELECT epoch_id,start_ms,end_ms,quota FROM epochs WHERE service_id=?1")?;
            let rows = statement.query_map([&self.policy.service_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    unsigned(r, 1)?,
                    unsigned(r, 2)?,
                    unsigned(r, 3)?,
                ))
            })?;
            for row in rows {
                let (id, start, end, quota) = row?;
                if protocol::quota_bounds(&self.policy, start)? != (start, end)
                    || protocol::epoch_id(&self.policy.service_id, start, end)? != id
                    || quota != self.policy.quota
                {
                    return Err(LedgerError::Storage);
                }
            }
        }
        let bad: u64 = self.conn.query_row(
            "SELECT COUNT(*) FROM allocations a WHERE a.allocated != COALESCE((SELECT SUM(g.count) FROM grants g WHERE g.service_id=a.service_id AND g.epoch_id=a.epoch_id AND g.principal=a.principal),0)",
            [],
            |r| unsigned(r, 0),
        )?;
        let inconsistent: u64 = self.conn.query_row(
            "SELECT COUNT(*) FROM grants g WHERE (g.state='RESERVED') != EXISTS(SELECT 1 FROM issuance_operations o WHERE o.grant_id=g.grant_id)",
            [],
            |r| unsigned(r, 0),
        )?;
        if bad != 0 || inconsistent != 0 {
            return Err(LedgerError::Storage);
        }
        if self.separated {
            self.check_separated()?;
        }
        Ok(())
    }
    pub(crate) fn transact<T>(
        &mut self,
        now: u64,
        window: bool,
        allow_retired: bool,
        logic: impl FnOnce(&Connection, &Policy) -> Result<T>,
    ) -> Result<T> {
        if self.failed {
            return Err(LedgerError::Faulted);
        }
        if safe_now(now).is_err() {
            self.failed = true;
            let _ = self
                .conn
                .execute("UPDATE metadata SET faulted=1 WHERE singleton=1", []);
            return Err(LedgerError::UnsafeClock);
        }
        #[cfg(feature = "storage-measurement")]
        let mut measurement = crate::storage_measurement::transaction_span();
        let outcome = transaction(
            &mut self.conn,
            &self.policy,
            now,
            window,
            allow_retired,
            logic,
        );
        #[cfg(feature = "storage-measurement")]
        if let Some(ref mut span) = measurement {
            span.result(&outcome);
        }
        #[cfg(feature = "storage-measurement")]
        drop(measurement);
        if matches!(
            outcome,
            Err(LedgerError::Storage | LedgerError::UnsafeClock | LedgerError::Faulted)
        ) {
            self.failed = true;
            // Best effort persisted latch. If storage cannot write, this instance
            // still refuses work; failed storage is not repaired from memory.
            let _ = self
                .conn
                .execute("UPDATE metadata SET faulted=1 WHERE singleton=1", []);
        }
        outcome
    }
    pub(crate) fn register(&mut self, request: &RegisterGrant, now: u64) -> Result<GrantAck> {
        protocol::validate_registration(request, &self.policy)?;
        let descriptor = protocol::encode(&request.descriptor)?;
        #[cfg(feature = "storage-measurement")]
        let _tag = crate::storage_measurement::TransactionTag::set(
            crate::storage_measurement::Stage::Registration,
        );
        self.transact(now, true, false, |conn, p| {
            let d = &request.descriptor;
            let prior: Option<PriorGrantRow> = conn
                .query_row(
                    "SELECT principal,grant_mode,descriptor_json,ack_json,grant_id FROM grants WHERE registration_id=?1",
                    [&d.registration_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            if let Some((principal, grant_mode, binding, ack, grant_id)) = prior {
                if grant_mode != "batch_bound"
                    || principal != request.admission_principal
                    || binding != descriptor
                {
                    return Err(LedgerError::Conflict);
                }
                let ack = protocol::decode::<GrantAck>(&ack).map_err(|_| LedgerError::Storage)?;
                protocol::validate_ack(&ack, d, p).map_err(|_| LedgerError::Storage)?;
                if ack.grant_id != grant_id {
                    return Err(LedgerError::Storage);
                }
                if now >= ack.expires_ms {
                    return Err(LedgerError::WindowClosed);
                }
                return Ok(ack);
            }
            let duplicate: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM grants WHERE operation_id=?1 OR voucher_commitment=?2)",
                params![d.operation_id, d.voucher_commitment],
                |r| r.get(0),
            )?;
            if duplicate {
                return Err(LedgerError::Conflict);
            }
            let total: u64 = conn.query_row("SELECT COUNT(*) FROM grants", [], |r| unsigned(r, 0))?;
            if total >= MAX_GRANTS {
                return Err(LedgerError::Capacity);
            }
            if d.quota_epoch_id != protocol::quota_epoch(p, now)? {
                return Err(LedgerError::Denied);
            }
            let (start, end) = protocol::quota_bounds(p, now)?;
            conn.execute(
                "INSERT INTO epochs(service_id,epoch_id,start_ms,end_ms,quota) VALUES(?1,?2,?3,?4,?5) ON CONFLICT DO NOTHING",
                params![
                    p.service_id,
                    d.quota_epoch_id,
                    sql_integer(start)?,
                    sql_integer(end)?,
                    sql_integer(p.quota)?
                ],
            )?;
            let bounds: (u64, u64, u64) = conn.query_row(
                "SELECT start_ms,end_ms,quota FROM epochs WHERE service_id=?1 AND epoch_id=?2",
                params![p.service_id, d.quota_epoch_id],
                |r| Ok((unsigned(r, 0)?, unsigned(r, 1)?, unsigned(r, 2)?)),
            )?;
            if bounds != (start, end, p.quota) {
                return Err(LedgerError::Storage);
            }
            conn.execute(
                "INSERT INTO allocations(service_id,epoch_id,principal,quota,allocated) VALUES(?1,?2,?3,?4,0) ON CONFLICT DO NOTHING",
                params![
                    p.service_id,
                    d.quota_epoch_id,
                    request.admission_principal,
                    sql_integer(p.quota)?
                ],
            )?;
            let updated = conn.execute(
                "UPDATE allocations SET allocated=allocated+?1 WHERE service_id=?2 AND epoch_id=?3 AND principal=?4 AND quota=?5 AND allocated<=quota-?1",
                params![
                    sql_integer(d.batch_count)?,
                    p.service_id,
                    d.quota_epoch_id,
                    request.admission_principal,
                    sql_integer(p.quota)?
                ],
            )?;
            if updated != 1 {
                return Err(LedgerError::Denied);
            }
            let ack = GrantAck {
                profile: protocol::profile().into(),
                registration_id: d.registration_id.clone(),
                grant_id: random_id()?,
                policy_digest: d.policy_digest.clone(),
                descriptor_digest: protocol::descriptor_digest(d)?,
                authorized_count: d.batch_count,
                expires_ms: p.rolling.as_ref().map_or(p.window_end_ms, |r| {
                    now.saturating_add(r.voucher_ttl_ms).min(p.window_end_ms)
                }),
            };
            conn.execute(
                "INSERT INTO grants(registration_id,operation_id,grant_id,voucher_commitment,grant_mode,service_id,epoch_id,principal,generation_id,descriptor_digest,descriptor_json,ack_json,count,state) VALUES(?1,?2,?3,?4,'batch_bound',?5,?6,?7,?8,?9,?10,?11,?12,'REGISTERED')",
                params![
                    d.registration_id,
                    d.operation_id,
                    ack.grant_id,
                    d.voucher_commitment,
                    p.service_id,
                    d.quota_epoch_id,
                    request.admission_principal,
                    p.generation_id,
                    ack.descriptor_digest,
                    descriptor,
                    protocol::encode(&ack)?,
                    sql_integer(d.batch_count)?
                ],
            )?;
            Ok(ack)
        })
    }
    pub(crate) fn register_voucher(
        &mut self,
        request: &RegisterVoucher,
        now: u64,
    ) -> Result<VoucherAck> {
        protocol::validate_voucher_registration(request, &self.policy)?;
        let descriptor = protocol::encode(&request.descriptor)?;
        self.transact(now, true, false, |conn, p| {
            let d = &request.descriptor;
            let prior: Option<PriorGrantRow> = conn
                .query_row(
                    "SELECT principal,grant_mode,descriptor_json,ack_json,grant_id FROM grants WHERE registration_id=?1",
                    [&d.registration_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            if let Some((principal, grant_mode, binding, ack, grant_id)) = prior {
                if grant_mode != "voucher_unbound"
                    || principal != request.admission_principal
                    || binding != descriptor
                {
                    return Err(LedgerError::Conflict);
                }
                let ack =
                    protocol::decode::<VoucherAck>(&ack).map_err(|_| LedgerError::Storage)?;
                protocol::validate_voucher_ack(&ack, d, p).map_err(|_| LedgerError::Storage)?;
                if ack.grant_id != grant_id {
                    return Err(LedgerError::Storage);
                }
                if now >= ack.expires_ms {
                    return Err(LedgerError::WindowClosed);
                }
                return Ok(ack);
            }
            let duplicate: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM grants WHERE voucher_commitment=?1)",
                params![d.voucher_commitment],
                |r| r.get(0),
            )?;
            if duplicate {
                return Err(LedgerError::Conflict);
            }
            let total: u64 = conn.query_row("SELECT COUNT(*) FROM grants", [], |r| unsigned(r, 0))?;
            if total >= MAX_GRANTS {
                return Err(LedgerError::Capacity);
            }
            if d.quota_epoch_id != protocol::quota_epoch(p, now)? {
                return Err(LedgerError::Denied);
            }
            let (start, end) = protocol::quota_bounds(p, now)?;
            conn.execute(
                "INSERT INTO epochs(service_id,epoch_id,start_ms,end_ms,quota) VALUES(?1,?2,?3,?4,?5) ON CONFLICT DO NOTHING",
                params![
                    p.service_id,
                    d.quota_epoch_id,
                    sql_integer(start)?,
                    sql_integer(end)?,
                    sql_integer(p.quota)?
                ],
            )?;
            let bounds: (u64, u64, u64) = conn.query_row(
                "SELECT start_ms,end_ms,quota FROM epochs WHERE service_id=?1 AND epoch_id=?2",
                params![p.service_id, d.quota_epoch_id],
                |r| Ok((unsigned(r, 0)?, unsigned(r, 1)?, unsigned(r, 2)?)),
            )?;
            if bounds != (start, end, p.quota) {
                return Err(LedgerError::Storage);
            }
            conn.execute(
                "INSERT INTO allocations(service_id,epoch_id,principal,quota,allocated) VALUES(?1,?2,?3,?4,0) ON CONFLICT DO NOTHING",
                params![
                    p.service_id,
                    d.quota_epoch_id,
                    request.admission_principal,
                    sql_integer(p.quota)?
                ],
            )?;
            let updated = conn.execute(
                "UPDATE allocations SET allocated=allocated+?1 WHERE service_id=?2 AND epoch_id=?3 AND principal=?4 AND quota=?5 AND allocated<=quota-?1",
                params![
                    sql_integer(d.authorized_count)?,
                    p.service_id,
                    d.quota_epoch_id,
                    request.admission_principal,
                    sql_integer(p.quota)?
                ],
            )?;
            if updated != 1 {
                return Err(LedgerError::Denied);
            }
            let ack = VoucherAck {
                profile: protocol::profile().into(),
                registration_id: d.registration_id.clone(),
                grant_id: random_id()?,
                policy_digest: d.policy_digest.clone(),
                descriptor_digest: protocol::voucher_descriptor_digest(d)?,
                authorized_count: d.authorized_count,
                expires_ms: p.rolling.as_ref().map_or(p.window_end_ms, |r| {
                    now.saturating_add(r.voucher_ttl_ms).min(p.window_end_ms)
                }),
            };
            conn.execute(
                "INSERT INTO grants(registration_id,operation_id,grant_id,voucher_commitment,grant_mode,service_id,epoch_id,principal,generation_id,descriptor_digest,descriptor_json,ack_json,count,state) VALUES(?1,NULL,?2,?3,'voucher_unbound',?4,?5,?6,?7,?8,?9,?10,?11,'REGISTERED')",
                params![
                    d.registration_id,
                    ack.grant_id,
                    d.voucher_commitment,
                    p.service_id,
                    d.quota_epoch_id,
                    request.admission_principal,
                    p.generation_id,
                    ack.descriptor_digest,
                    descriptor,
                    protocol::encode(&ack)?,
                    sql_integer(d.authorized_count)?
                ],
            )?;
            Ok(ack)
        })
    }
    pub(crate) fn reserve(&mut self, request: &IssueRequest, now: u64) -> Result<ReserveOutcome> {
        protocol::validate_issue(request, &self.policy)?;
        let descriptor = protocol::encode(&request.descriptor)?;
        let digest = protocol::operation_digest(request, &self.policy)?;
        let batch = protocol::canonical(&serde_json::json!(request.blinded_requests_b64url))?;
        #[cfg(feature = "storage-measurement")]
        let _tag = crate::storage_measurement::TransactionTag::set(
            crate::storage_measurement::Stage::Reservation,
        );
        self.transact(now, true, false, |conn, p| {
            let row: Option<(String, String, String, Vec<u8>, String)> = conn
                .query_row(
                    "SELECT generation_id,grant_mode,voucher_commitment,descriptor_json,state FROM grants WHERE grant_id=?1",
                    [&request.grant_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            let (generation, grant_mode, commitment, binding, state) = row.ok_or(LedgerError::Denied)?;
            if grant_mode != "batch_bound" {
                return Err(LedgerError::Conflict);
            }
            if commitment != request.descriptor.voucher_commitment {
                return Err(LedgerError::Denied);
            }
            if generation != p.generation_id || binding != descriptor {
                return Err(LedgerError::Conflict);
            }
            let ack_bytes: Vec<u8> = conn.query_row(
                "SELECT ack_json FROM grants WHERE grant_id=?1",
                [&request.grant_id],
                |r| r.get(0),
            )?;
            let ack = protocol::decode::<GrantAck>(&ack_bytes).map_err(|_| LedgerError::Storage)?;
            protocol::validate_ack(&ack, &request.descriptor, p)
                .map_err(|_| LedgerError::Storage)?;
            if now >= ack.expires_ms {
                return Err(LedgerError::WindowClosed);
            }
            let prior: Option<(String, Vec<u8>)> = conn
                .query_row(
                    "SELECT operation_digest,requests_json FROM issuance_operations WHERE grant_id=?1",
                    [&request.grant_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((previous, requests)) = prior {
                if state != "RESERVED" {
                    return Err(LedgerError::Storage);
                }
                if previous != digest || requests != batch {
                    return Err(LedgerError::Conflict);
                }
                return Ok(ReserveOutcome::Pending);
            }
            if state != "REGISTERED" {
                return Err(LedgerError::Storage);
            }
            conn.execute(
                "INSERT INTO issuance_operations(operation_id,grant_id,operation_digest,requests_json,state,response_json) VALUES(?1,?2,?3,?4,'RESERVED',NULL)",
                params![request.descriptor.operation_id, request.grant_id, digest, batch],
            )?;
            if conn.execute(
                "UPDATE grants SET state='RESERVED' WHERE grant_id=?1 AND state='REGISTERED'",
                [&request.grant_id],
            )? != 1
            {
                return Err(LedgerError::Storage);
            }
            crate::checkpoints::reach(crate::checkpoints::Point::BeforeReservationCommit, 0, None)?;
            Ok(ReserveOutcome::Reserved)
        })
    }
    pub(crate) fn completed(
        &mut self,
        request: &IssueRequest,
        now: u64,
    ) -> Result<Option<IssueResponse>> {
        let reserved = self.reserve(request, now)?;
        if reserved == ReserveOutcome::Reserved {
            crate::checkpoints::reach(crate::checkpoints::Point::ReservationCommitted, 0, None)?;
            #[cfg(feature = "fault-injection")]
            crate::checkpoints::limit_pages(&self.conn)?;
        }
        #[cfg(feature = "storage-measurement")]
        let mut measurement =
            crate::storage_measurement::Span::begin(crate::storage_measurement::Stage::Lookup);
        let result = (|| {
            let wire: Option<Vec<u8>> = self.conn.query_row(
                "SELECT response_json FROM issuance_operations WHERE grant_id=?1",
                [&request.grant_id],
                |r| r.get(0),
            )?;
            wire.map(|wire| {
                let response =
                    protocol::decode::<IssueResponse>(&wire).map_err(|_| LedgerError::Storage)?;
                protocol::validate_issue_response(&response, request, &self.policy)
                    .map_err(|_| LedgerError::Storage)?;
                Ok(response)
            })
            .transpose()
        })();
        #[cfg(feature = "storage-measurement")]
        measurement.lookup(&result);
        #[cfg(feature = "storage-measurement")]
        drop(measurement);
        if result.is_err() {
            self.fault();
        }
        result
    }
    pub(crate) fn complete(
        &mut self,
        request: &IssueRequest,
        response: &IssueResponse,
        now: u64,
    ) -> Result<()> {
        protocol::validate_issue_response(response, request, &self.policy)?;
        let wire = protocol::encode(response)?;
        let digest = protocol::operation_digest(request, &self.policy)?;
        let batch = protocol::canonical(&serde_json::json!(request.blinded_requests_b64url))?;
        #[cfg(feature = "storage-measurement")]
        let _tag = crate::storage_measurement::TransactionTag::set(
            crate::storage_measurement::Stage::Completion,
        );
        self.transact(now, true, false, |conn, _| {
            let ack_bytes: Vec<u8> = conn.query_row(
                "SELECT ack_json FROM grants WHERE grant_id=?1",
                [&request.grant_id],
                |r| r.get(0),
            )?;
            let ack = protocol::decode::<GrantAck>(&ack_bytes).map_err(|_| LedgerError::Storage)?;
            if now >= ack.expires_ms {
                return Err(LedgerError::WindowClosed);
            }
            let prior: Option<Vec<u8>> = conn.query_row(
                "SELECT response_json FROM issuance_operations WHERE grant_id=?1 AND operation_id=?2 AND operation_digest=?3 AND requests_json=?4",
                params![request.grant_id, request.descriptor.operation_id, digest, batch],
                |r| r.get(0),
            )?;
            if let Some(previous) = prior {
                return if previous == wire {
                    Ok(())
                } else {
                    Err(LedgerError::Storage)
                };
            }
            if conn.execute(
                "UPDATE issuance_operations SET response_json=?1,state='COMPLETED' WHERE grant_id=?2 AND state='RESERVED'",
                params![wire, request.grant_id],
            )? != 1
            {
                return Err(LedgerError::Storage);
            }
            crate::checkpoints::reach(crate::checkpoints::Point::BeforeResponseCommit, 0, None)?;
            Ok(())
        })?;
        if let Err(error) =
            crate::checkpoints::reach(crate::checkpoints::Point::ResponseCommitted, 0, None)
        {
            self.fault();
            return Err(error);
        }
        Ok(())
    }
    pub(crate) fn bind_reserve(
        &mut self,
        request: &BindIssueRequest,
        now: u64,
    ) -> Result<ReserveOutcome> {
        protocol::validate_shape(request)?;
        if request.descriptor.service_id != self.policy.service_id {
            return Err(LedgerError::InvalidInput);
        }
        if request.descriptor.generation_id != self.policy.generation_id {
            let row: Option<(String, Vec<u8>)> = self
                .conn
                .query_row(
                    "SELECT state,policy_json FROM generations WHERE generation_id=?1 AND service_id=?2",
                    [&request.descriptor.generation_id, &self.policy.service_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((state, policy_bytes)) = row
                && state == "RETIRED"
                && let Ok(retired_policy) = protocol::decode::<Policy>(&policy_bytes)
                && protocol::validate_bind_issue(request, &retired_policy).is_ok()
            {
                return Err(LedgerError::Retired);
            }
            return Err(LedgerError::InvalidInput);
        }
        protocol::validate_bind_issue(request, &self.policy)?;
        let descriptor = protocol::encode(&request.descriptor)?;
        let digest = protocol::bind_operation_digest(request, &self.policy)?;
        let batch = protocol::canonical(&serde_json::json!(request.blinded_requests_b64url))?;
        self.transact(now, true, false, |conn, p| {
            let row: Option<BindGrantRow> = conn
                .query_row(
                    "SELECT generation_id,grant_mode,voucher_commitment,descriptor_json,state,operation_id FROM grants WHERE grant_id=?1",
                    [&request.grant_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .optional()?;
            let (generation, grant_mode, commitment, binding, state, existing_op) =
                row.ok_or(LedgerError::Denied)?;
            if grant_mode != "voucher_unbound" {
                return Err(LedgerError::Conflict);
            }
            if generation != p.generation_id {
                return Err(LedgerError::Retired);
            }
            if commitment != request.descriptor.voucher_commitment {
                return Err(LedgerError::Denied);
            }
            if binding != descriptor {
                return Err(LedgerError::Conflict);
            }
            let ack_bytes: Vec<u8> = conn.query_row(
                "SELECT ack_json FROM grants WHERE grant_id=?1",
                [&request.grant_id],
                |r| r.get(0),
            )?;
            let ack = protocol::decode::<VoucherAck>(&ack_bytes).map_err(|_| LedgerError::Storage)?;
            protocol::validate_voucher_ack(&ack, &request.descriptor, p)
                .map_err(|_| LedgerError::Storage)?;
            if now >= ack.expires_ms {
                return Err(LedgerError::WindowClosed);
            }
            let prior: Option<(String, String, Vec<u8>)> = conn
                .query_row(
                    "SELECT operation_id,operation_digest,requests_json FROM issuance_operations WHERE grant_id=?1",
                    [&request.grant_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            if let Some((prior_op, previous, requests)) = prior {
                if state != "RESERVED" || existing_op.as_deref() != Some(prior_op.as_str()) {
                    return Err(LedgerError::Storage);
                }
                if prior_op != request.operation_id || previous != digest || requests != batch {
                    return Err(LedgerError::Conflict);
                }
                return Ok(ReserveOutcome::Pending);
            }
            if state != "REGISTERED" || existing_op.is_some() {
                return Err(LedgerError::Storage);
            }
            let op_used: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM grants WHERE operation_id=?1) OR EXISTS(SELECT 1 FROM issuance_operations WHERE operation_id=?1)",
                [&request.operation_id],
                |r| r.get(0),
            )?;
            if op_used {
                return Err(LedgerError::Conflict);
            }
            conn.execute(
                "UPDATE grants SET state='RESERVED',operation_id=?1 WHERE grant_id=?2 AND state='REGISTERED' AND grant_mode='voucher_unbound' AND operation_id IS NULL",
                params![request.operation_id, request.grant_id],
            )?;
            conn.execute(
                "INSERT INTO issuance_operations(operation_id,grant_id,operation_digest,requests_json,state,response_json) VALUES(?1,?2,?3,?4,'RESERVED',NULL)",
                params![request.operation_id, request.grant_id, digest, batch],
            )?;
            Ok(ReserveOutcome::Reserved)
        })
    }
    pub(crate) fn bind_completed(
        &mut self,
        request: &BindIssueRequest,
        now: u64,
    ) -> Result<Option<BindIssueResponse>> {
        let _reserved = self.bind_reserve(request, now)?;
        let result = (|| {
            let wire: Option<Vec<u8>> = self.conn.query_row(
                "SELECT response_json FROM issuance_operations WHERE grant_id=?1",
                [&request.grant_id],
                |r| r.get(0),
            )?;
            wire.map(|wire| {
                let response = protocol::decode::<BindIssueResponse>(&wire)
                    .map_err(|_| LedgerError::Storage)?;
                protocol::validate_bind_issue_response(&response, request, &self.policy)
                    .map_err(|_| LedgerError::Storage)?;
                Ok(response)
            })
            .transpose()
        })();
        if result.is_err() {
            self.fault();
        }
        result
    }
    pub(crate) fn bind_complete(
        &mut self,
        request: &BindIssueRequest,
        response: &BindIssueResponse,
        now: u64,
    ) -> Result<()> {
        protocol::validate_bind_issue_response(response, request, &self.policy)?;
        let wire = protocol::encode(response)?;
        let digest = protocol::bind_operation_digest(request, &self.policy)?;
        let batch = protocol::canonical(&serde_json::json!(request.blinded_requests_b64url))?;
        self.transact(now, true, false, |conn, _| {
            let ack_bytes: Vec<u8> = conn.query_row(
                "SELECT ack_json FROM grants WHERE grant_id=?1",
                [&request.grant_id],
                |r| r.get(0),
            )?;
            let ack =
                protocol::decode::<VoucherAck>(&ack_bytes).map_err(|_| LedgerError::Storage)?;
            if now >= ack.expires_ms {
                return Err(LedgerError::WindowClosed);
            }
            let prior: Option<Vec<u8>> = conn.query_row(
                "SELECT response_json FROM issuance_operations WHERE grant_id=?1 AND operation_id=?2 AND operation_digest=?3 AND requests_json=?4",
                params![request.grant_id, request.operation_id, digest, batch],
                |r| r.get(0),
            )?;
            if let Some(previous) = prior {
                return if previous == wire {
                    Ok(())
                } else {
                    Err(LedgerError::Storage)
                };
            }
            if conn.execute(
                "UPDATE issuance_operations SET response_json=?1,state='COMPLETED' WHERE grant_id=?2 AND state='RESERVED'",
                params![wire, request.grant_id],
            )? != 1
            {
                return Err(LedgerError::Storage);
            }
            Ok(())
        })
    }
    pub(crate) fn fault(&mut self) {
        self.failed = true;
        let _ = self
            .conn
            .execute("UPDATE metadata SET faulted=1 WHERE singleton=1", []);
    }
    pub(crate) fn retire(&mut self, now: u64) -> Result<()> {
        self.transact(now, false, true, |conn, p| {
            let changed = conn.execute(
                "UPDATE generations SET state='RETIRED' WHERE generation_id=?1 AND state IN ('CURRENT','RETIRED')",
                [&p.generation_id],
            )?;
            if changed != 1 {
                return Err(LedgerError::Conflict);
            }
            Ok(())
        })
    }
    pub(crate) fn allocation(&self, principal: &str) -> Result<Allocation> {
        let last: u64 = self.conn.query_row(
            "SELECT last_now_ms FROM metadata WHERE singleton=1",
            [],
            |r| unsigned(r, 0),
        )?;
        self.allocation_at(principal, last)
    }
    pub(crate) fn allocation_at(&self, principal: &str, now: u64) -> Result<Allocation> {
        if self.failed {
            return Err(LedgerError::Faulted);
        }
        if !hex_id(principal) {
            return Err(LedgerError::InvalidInput);
        }
        let last: u64 = self.conn.query_row(
            "SELECT last_now_ms FROM metadata WHERE singleton=1",
            [],
            |r| unsigned(r, 0),
        )?;
        safe_now(now)?;
        if now < last {
            return Err(LedgerError::UnsafeClock);
        }
        let epoch = protocol::quota_epoch(&self.policy, now)?;
        let allocated: u64 = self
            .conn
            .query_row(
                "SELECT allocated FROM allocations WHERE service_id=?1 AND epoch_id=?2 AND principal=?3",
                params![self.policy.service_id, epoch, principal],
                |r| unsigned(r, 0),
            )
            .optional()?
            .unwrap_or(0);
        let reserved: u64 = self.conn.query_row(
            "SELECT COALESCE(SUM(count),0) FROM grants WHERE service_id=?1 AND epoch_id=?2 AND principal=?3 AND state='RESERVED'",
            params![self.policy.service_id, epoch, principal],
            |r| unsigned(r, 0),
        )?;
        Ok(Allocation {
            quota: self.policy.quota,
            allocated,
            reserved,
        })
    }
    pub(crate) fn status(&self) -> Result<StorageStatus> {
        if self.failed {
            return Err(LedgerError::Faulted);
        }
        Ok(StorageStatus {
            backend: StorageBackendKind::Sqlite,
            details: BackendDetails::Sqlite {
                sqlite_version: rusqlite::version().into(),
                wal: self
                    .conn
                    .pragma_query_value(None, "journal_mode", |r| r.get::<_, String>(0))?
                    == "wal",
                synchronous_full: self
                    .conn
                    .pragma_query_value(None, "synchronous", |r| r.get::<_, i64>(0))?
                    == 2,
            },
            grants: self
                .conn
                .query_row("SELECT COUNT(*) FROM grants", [], |r| unsigned(r, 0))?,
            reservations: self.conn.query_row(
                "SELECT COUNT(*) FROM issuance_operations",
                [],
                |r| unsigned(r, 0),
            )?,
            retired: self.conn.query_row(
                "SELECT state='RETIRED' FROM generations WHERE generation_id=?1",
                [&self.policy.generation_id],
                |r| r.get(0),
            )?,
        })
    }
}

pub(crate) enum LedgerBackend {
    Sqlite(Box<SqliteLedger>),
    Redis(Box<RedisLedger>),
}

/// Single authoritative writer. Preserves SQLite default and explicit Redis backend.
/// No signing keys or plaintext voucher values are persisted by this type.
pub struct Ledger {
    pub(crate) backend: LedgerBackend,
}

impl Ledger {
    pub fn backend_kind(&self) -> StorageBackendKind {
        match &self.backend {
            LedgerBackend::Sqlite(_) => StorageBackendKind::Sqlite,
            LedgerBackend::Redis(_) => StorageBackendKind::Redis,
        }
    }

    pub fn store_lineage(&self) -> Option<&str> {
        match &self.backend {
            LedgerBackend::Sqlite(_) => None,
            LedgerBackend::Redis(r) => Some(r.store_lineage()),
        }
    }

    pub fn write_seq(&mut self) -> Result<Option<u64>> {
        match &mut self.backend {
            LedgerBackend::Sqlite(_) => Ok(None),
            LedgerBackend::Redis(r) => r.write_seq().map(Some),
        }
    }

    pub fn ownership_lease(&self) -> Result<File> {
        match &self.backend {
            LedgerBackend::Sqlite(s) => s.ownership_lease(),
            LedgerBackend::Redis(r) => r.ownership_lease(),
        }
    }

    /// Explicit provisioning only (default SQLite). Never used as an open-or-create fallback.
    pub fn create(directory: &Path, policy: &Policy, now: u64) -> Result<Self> {
        Self::create_with_backend(directory, policy, &StorageConfig::Sqlite, now)
    }

    pub fn create_with_backend(
        directory: &Path,
        policy: &Policy,
        config: &StorageConfig,
        now: u64,
    ) -> Result<Self> {
        Ok(Self {
            backend: match config {
                StorageConfig::Sqlite => {
                    LedgerBackend::Sqlite(Box::new(SqliteLedger::create(directory, policy, now)?))
                }
                StorageConfig::Redis { socket } => LedgerBackend::Redis(Box::new(
                    RedisLedger::create(directory, policy, socket, now)?,
                )),
            },
        })
    }

    /// Exact policy/ledger continuity is required.
    pub fn open(directory: &Path, policy: &Policy, now: u64) -> Result<Self> {
        Self::open_with_backend(directory, policy, &StorageConfig::Sqlite, false, now)
    }

    pub fn open_separated(directory: &Path, policy: &Policy, now: u64) -> Result<Self> {
        Self::open_with_backend(directory, policy, &StorageConfig::Sqlite, true, now)
    }

    pub fn open_with_backend(
        directory: &Path,
        policy: &Policy,
        config: &StorageConfig,
        separated: bool,
        now: u64,
    ) -> Result<Self> {
        Ok(Self {
            backend: match config {
                StorageConfig::Sqlite => LedgerBackend::Sqlite(Box::new(
                    SqliteLedger::open_version(directory, policy, now, separated)?,
                )),
                StorageConfig::Redis { socket } => LedgerBackend::Redis(Box::new(
                    RedisLedger::open_version(directory, policy, socket, now, separated)?,
                )),
            },
        })
    }

    /// Explicit offline decommission for a faulted Redis store after confirmed role stop.
    pub fn offline_retire_faulted(
        directory: &Path,
        policy: &Policy,
        config: &StorageConfig,
        now: u64,
    ) -> Result<()> {
        Self::offline_retire_faulted_with_outcome(directory, policy, config, now).map(|_| ())
    }

    pub fn offline_retire_faulted_with_outcome(
        directory: &Path,
        policy: &Policy,
        config: &StorageConfig,
        now: u64,
    ) -> Result<FaultedRetireOutcome> {
        match config {
            StorageConfig::Sqlite => Err(LedgerError::PolicyMismatch),
            StorageConfig::Redis { socket } => {
                RedisLedger::offline_retire_faulted(directory, policy, socket, now)
            }
        }
    }

    pub fn register(&mut self, request: &RegisterGrant, now: u64) -> Result<GrantAck> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.register(request, now),
            LedgerBackend::Redis(r) => r.register(request, now),
        }
    }

    pub fn register_voucher(&mut self, request: &RegisterVoucher, now: u64) -> Result<VoucherAck> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.register_voucher(request, now),
            LedgerBackend::Redis(r) => r.register_voucher(request, now),
        }
    }

    pub fn reserve(&mut self, request: &IssueRequest, now: u64) -> Result<ReserveOutcome> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.reserve(request, now),
            LedgerBackend::Redis(r) => r.reserve(request, now),
        }
    }

    pub(crate) fn completed(
        &mut self,
        request: &IssueRequest,
        now: u64,
    ) -> Result<Option<IssueResponse>> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.completed(request, now),
            LedgerBackend::Redis(r) => r.completed(request, now),
        }
    }

    pub(crate) fn complete(
        &mut self,
        request: &IssueRequest,
        response: &IssueResponse,
        now: u64,
    ) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.complete(request, response, now),
            LedgerBackend::Redis(r) => r.complete(request, response, now),
        }
    }

    pub(crate) fn bind_completed(
        &mut self,
        request: &BindIssueRequest,
        now: u64,
    ) -> Result<Option<BindIssueResponse>> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.bind_completed(request, now),
            LedgerBackend::Redis(r) => r.bind_completed(request, now),
        }
    }

    pub(crate) fn bind_complete(
        &mut self,
        request: &BindIssueRequest,
        response: &BindIssueResponse,
        now: u64,
    ) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.bind_complete(request, response, now),
            LedgerBackend::Redis(r) => r.bind_complete(request, response, now),
        }
    }

    pub(crate) fn fault(&mut self) {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.fault(),
            LedgerBackend::Redis(r) => r.fault(),
        }
    }

    pub fn retire(&mut self, now: u64) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.retire(now),
            LedgerBackend::Redis(r) => r.retire(now),
        }
    }

    pub fn allocation(&self, principal: &str) -> Result<Allocation> {
        match &self.backend {
            LedgerBackend::Sqlite(s) => s.allocation(principal),
            LedgerBackend::Redis(r) => r.allocation(principal),
        }
    }

    pub fn allocation_at(&self, principal: &str, now: u64) -> Result<Allocation> {
        match &self.backend {
            LedgerBackend::Sqlite(s) => s.allocation_at(principal, now),
            LedgerBackend::Redis(r) => r.allocation_at(principal, now),
        }
    }

    pub fn status(&self) -> Result<StorageStatus> {
        match &self.backend {
            LedgerBackend::Sqlite(s) => s.status(),
            LedgerBackend::Redis(r) => r.status(),
        }
    }
}

fn transaction<T>(
    conn: &mut Connection,
    p: &Policy,
    now: u64,
    window: bool,
    allow_retired: bool,
    logic: impl FnOnce(&Connection, &Policy) -> Result<T>,
) -> Result<T> {
    let mut tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (last, faulted): (u64, bool) = tx.query_row(
        "SELECT last_now_ms,faulted FROM metadata WHERE singleton=1",
        [],
        |r| Ok((unsigned(r, 0)?, r.get(1)?)),
    )?;
    if faulted {
        return Err(LedgerError::Faulted);
    }
    if now < last {
        tx.execute("UPDATE metadata SET faulted=1 WHERE singleton=1", [])?;
        tx.commit()?;
        return Err(LedgerError::UnsafeClock);
    }
    tx.execute(
        "UPDATE metadata SET last_now_ms=?1 WHERE singleton=1",
        [sql_integer(now)?],
    )?;
    let retired: bool = tx.query_row(
        "SELECT state NOT IN ('CURRENT','ACTIVE') FROM generations WHERE generation_id=?1",
        [&p.generation_id],
        |r| r.get(0),
    )?;
    let result = if retired && !allow_retired {
        Err(LedgerError::Retired)
    } else if window && (now < p.window_start_ms || now >= p.window_end_ms) {
        Err(LedgerError::WindowClosed)
    } else {
        let mut save = tx.savepoint()?;
        let result = logic(&save, p);
        if result.is_ok() {
            save.commit()?;
        } else {
            save.rollback()?;
        }
        result
    };
    if matches!(result, Err(LedgerError::Storage | LedgerError::Busy)) {
        return result;
    }
    tx.commit()?;
    result
}

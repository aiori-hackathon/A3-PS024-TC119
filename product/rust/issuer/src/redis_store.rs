use crate::ledger::{
    Allocation, BackendDetails, FaultedRetireOutcome, IssuerStoreExpectation,
    IssuerStoreObservation, LedgerError, RedisStoreIdentity, ReserveOutcome, Result,
    StorageBackendKind, StorageStatus, hex_id, random_id, safe_now,
};
use crate::storage;
use redis::{Client, Connection, ConnectionAddr, Value as RedisValue};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs::{self, File},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokenforge_protocol::{
    self as protocol, BindIssueRequest, BindIssueResponse, GrantAck, IssueRequest, IssueResponse,
    Policy, RegisterGrant, RegisterVoucher, VoucherAck,
};

const ANCHOR_FILE: &str = "issuer-redis-anchor.json";
const IO_TIMEOUT: Duration = Duration::from_millis(250);
const MAX_IN_FLIGHT_CONNECTS: usize = 4;
static IN_FLIGHT_CONNECTS: AtomicUsize = AtomicUsize::new(0);

struct ConnectSlot;
impl Drop for ConnectSlot {
    fn drop(&mut self) {
        IN_FLIGHT_CONNECTS.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Debug)]
struct FaultState {
    failed: bool,
    anchor_persisted_fault: bool,
    anchor: RedisAnchor,
}

const LUA_CREATE: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/create.lua")
);
const LUA_OPEN_CHECK: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/open_check.lua")
);
const LUA_RECONCILE_GRANTS: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/reconcile_grants.lua")
);
const LUA_LIFECYCLE: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/lifecycle.lua")
);
const LUA_REGISTER: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/register.lua")
);
const LUA_REGISTER_VOUCHER: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/register_voucher.lua")
);
const LUA_BIND_RESERVE: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/bind_reserve.lua")
);
const LUA_RESERVE: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/reserve.lua")
);
const LUA_COMPLETE: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/complete.lua")
);
const LUA_ALLOCATION: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/allocation.lua")
);
const LUA_CONTINUITY: &str = concat!(
    include_str!("lua/preamble.lua"),
    include_str!("lua/continuity_check.lua")
);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RedisAnchor {
    pub schema_version: u64,
    pub backend: String,
    pub separated: bool,
    pub service_id: String,
    pub deployment_id: String,
    pub store_lineage: String,
    pub redis_run_id: String,
    pub current_generation: String,
    pub policy_digest: String,
    pub window_end_ms: u64,
    pub last_known_epoch_end_ms: u64,
    pub terminal_faulted: bool,
    pub terminal_reason: Option<String>,
}

struct ServerInfo {
    version: String,
    run_id: String,
}

fn prefix(service_id: &str) -> String {
    format!("tf:issuer:v1:{service_id}")
}

fn valid_reason(reason: &Option<String>) -> bool {
    match reason.as_deref() {
        None => true,
        Some(s) => [
            "storage-fault",
            "unsafe-clock",
            "history-lost",
            "retired",
            "retired-faulted",
            "retired-history-lost",
        ]
        .contains(&s),
    }
}

fn validate_anchor(anchor: &RedisAnchor) -> Result<()> {
    if anchor.schema_version != 1
        || anchor.backend != "redis"
        || anchor.service_id.is_empty()
        || anchor.service_id.len() > 64
        || !hex_id(&anchor.deployment_id)
        || !hex_id(&anchor.store_lineage)
        || !is_hex40(&anchor.redis_run_id)
        || !hex_id(&anchor.current_generation)
        || !is_hex64(&anchor.policy_digest)
        || safe_now(anchor.window_end_ms).is_err()
        || safe_now(anchor.last_known_epoch_end_ms).is_err()
        || !valid_reason(&anchor.terminal_reason)
    {
        return Err(LedgerError::Storage);
    }
    Ok(())
}

fn is_hex40(text: &str) -> bool {
    text.len() == 40
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_hex64(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn encode_anchor(anchor: &RedisAnchor) -> Result<Vec<u8>> {
    validate_anchor(anchor)?;
    let value = json!({
        "schema_version": anchor.schema_version,
        "backend": anchor.backend,
        "separated": anchor.separated,
        "service_id": anchor.service_id,
        "deployment_id": anchor.deployment_id,
        "store_lineage": anchor.store_lineage,
        "redis_run_id": anchor.redis_run_id,
        "current_generation": anchor.current_generation,
        "policy_digest": anchor.policy_digest,
        "window_end_ms": anchor.window_end_ms,
        "last_known_epoch_end_ms": anchor.last_known_epoch_end_ms,
        "terminal_faulted": anchor.terminal_faulted,
        "terminal_reason": anchor.terminal_reason,
    });
    protocol::canonical(&value).map_err(|_| LedgerError::Storage)
}

fn read_anchor(directory: &Path, parent: &File) -> Result<RedisAnchor> {
    let path = directory.join(ANCHOR_FILE);
    storage::regular(&path, parent)?;
    let bytes = fs::read(&path).map_err(|_| LedgerError::Storage)?;
    if bytes.len() > 65536 {
        return Err(LedgerError::Storage);
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| LedgerError::Storage)?;
    if protocol::canonical(&value).map_err(|_| LedgerError::Storage)? != bytes {
        return Err(LedgerError::Storage);
    }
    let obj = value.as_object().ok_or(LedgerError::Storage)?;
    if obj.len() != 13 {
        return Err(LedgerError::Storage);
    }
    let str_field = |k: &str| -> Result<String> {
        obj.get(k)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or(LedgerError::Storage)
    };
    let u64_field = |k: &str| -> Result<u64> {
        obj.get(k)
            .and_then(Value::as_u64)
            .ok_or(LedgerError::Storage)
    };
    let bool_field = |k: &str| -> Result<bool> {
        obj.get(k)
            .and_then(Value::as_bool)
            .ok_or(LedgerError::Storage)
    };
    let reason = match obj.get("terminal_reason").ok_or(LedgerError::Storage)? {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        _ => return Err(LedgerError::Storage),
    };
    let anchor = RedisAnchor {
        schema_version: u64_field("schema_version")?,
        backend: str_field("backend")?,
        separated: bool_field("separated")?,
        service_id: str_field("service_id")?,
        deployment_id: str_field("deployment_id")?,
        store_lineage: str_field("store_lineage")?,
        redis_run_id: str_field("redis_run_id")?,
        current_generation: str_field("current_generation")?,
        policy_digest: str_field("policy_digest")?,
        window_end_ms: u64_field("window_end_ms")?,
        last_known_epoch_end_ms: u64_field("last_known_epoch_end_ms")?,
        terminal_faulted: bool_field("terminal_faulted")?,
        terminal_reason: reason,
    };
    validate_anchor(&anchor)?;
    Ok(anchor)
}

fn write_anchor(directory: &Path, parent: &File, anchor: &RedisAnchor) -> Result<()> {
    crate::checkpoints::reach(crate::checkpoints::Point::BeforeAnchorWrite, 0, None)?;
    let bytes = encode_anchor(anchor)?;
    storage::sync_write_atomic(directory, parent, ANCHOR_FILE, &bytes)
}

fn ensure_no_sqlite_files(directory: &Path) -> Result<()> {
    for name in ["ledger.sqlite3", "ledger.sqlite3-wal", "ledger.sqlite3-shm"] {
        match fs::symlink_metadata(directory.join(name)) {
            Ok(_) => return Err(LedgerError::PolicyMismatch),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(LedgerError::Storage),
        }
    }
    Ok(())
}

pub(crate) fn ensure_no_redis_anchor(directory: &Path) -> Result<()> {
    match fs::symlink_metadata(directory.join(ANCHOR_FILE)) {
        Ok(_) => Err(LedgerError::PolicyMismatch),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(LedgerError::Storage),
    }
}

fn connect_unix(socket: &Path) -> Result<Connection> {
    if !socket.is_absolute() {
        return Err(LedgerError::UnsafePath);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{FileTypeExt, PermissionsExt};
        let meta = match fs::symlink_metadata(socket) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(LedgerError::Storage);
            }
            Err(_) => return Err(LedgerError::Storage),
        };
        if meta.file_type().is_symlink()
            || !meta.file_type().is_socket()
            || meta.permissions().mode() & 0o777 != 0o600
        {
            return Err(LedgerError::UnsafePath);
        }
        let parent = socket.parent().ok_or(LedgerError::UnsafePath)?;
        let parent_meta = fs::symlink_metadata(parent).map_err(|_| LedgerError::UnsafePath)?;
        if parent_meta.file_type().is_symlink()
            || !parent_meta.is_dir()
            || parent_meta.permissions().mode() & 0o002 != 0
            || fs::canonicalize(parent).map_err(|_| LedgerError::UnsafePath)? != parent
        {
            return Err(LedgerError::UnsafePath);
        }
    }
    if IN_FLIGHT_CONNECTS
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| {
            (n < MAX_IN_FLIGHT_CONNECTS).then_some(n + 1)
        })
        .is_err()
    {
        return Err(LedgerError::Storage);
    }
    let slot = ConnectSlot;
    let path = socket.to_path_buf();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    if std::thread::Builder::new()
        .name("issuer-redis-connect".into())
        .spawn(move || {
            let _slot = slot;
            let outcome = connect_once(&path);
            let _ = sender.send(outcome);
        })
        .is_err()
    {
        return Err(LedgerError::Storage);
    }
    receiver
        .recv_timeout(IO_TIMEOUT)
        .map_err(|_| LedgerError::Storage)?
}

fn connect_once(socket: &Path) -> Result<Connection> {
    let client =
        Client::open(ConnectionAddr::Unix(socket.into())).map_err(|_| LedgerError::UnsafePath)?;
    let connection = client
        .get_connection_with_timeout(IO_TIMEOUT)
        .map_err(|_| LedgerError::Storage)?;
    connection
        .set_read_timeout(Some(IO_TIMEOUT))
        .map_err(|_| LedgerError::Storage)?;
    connection
        .set_write_timeout(Some(IO_TIMEOUT))
        .map_err(|_| LedgerError::Storage)?;
    Ok(connection)
}

fn inspect_redis(connection: &mut Connection) -> Result<ServerInfo> {
    let config: HashMap<String, String> = redis::cmd("CONFIG")
        .arg("GET")
        .arg(&[
            "appendonly",
            "save",
            "maxmemory-policy",
            "maxmemory",
            "port",
            "unixsocket",
            "unixsocketperm",
        ])
        .query(connection)
        .map_err(|_| LedgerError::Storage)?;
    if config.get("appendonly").map(String::as_str) != Some("no")
        || config.get("save").map(String::as_str) != Some("")
        || config.get("maxmemory-policy").map(String::as_str) != Some("noeviction")
        || !config
            .get("maxmemory")
            .is_some_and(|v| v.parse::<u64>().is_ok_and(|n| n > 0))
        || config.get("port").map(String::as_str) != Some("0")
        || config.get("unixsocket").is_none_or(|v| v.is_empty())
        || !config
            .get("unixsocketperm")
            .is_some_and(|v| u32::from_str_radix(v.trim(), 8) == Ok(0o600))
    {
        return Err(LedgerError::PolicyMismatch);
    }
    let repl: String = redis::cmd("INFO")
        .arg("replication")
        .query(connection)
        .map_err(|_| LedgerError::Storage)?;
    if !repl.lines().any(|line| line.trim() == "role:master") {
        return Err(LedgerError::PolicyMismatch);
    }
    let server: String = redis::cmd("INFO")
        .arg("server")
        .query(connection)
        .map_err(|_| LedgerError::Storage)?;
    let run_id = server
        .lines()
        .find_map(|line| line.trim().strip_prefix("run_id:"))
        .ok_or(LedgerError::Storage)?;
    if !is_hex40(run_id) {
        return Err(LedgerError::Storage);
    }
    let version = server
        .lines()
        .find_map(|line| line.trim().strip_prefix("redis_version:"))
        .unwrap_or("unknown")
        .to_string();
    Ok(ServerInfo {
        version,
        run_id: run_id.to_string(),
    })
}

fn value_string(val: &RedisValue) -> Result<String> {
    match val {
        RedisValue::BulkString(bytes) => {
            String::from_utf8(bytes.clone()).map_err(|_| LedgerError::Storage)
        }
        RedisValue::SimpleString(s) => Ok(s.clone()),
        RedisValue::Int(i) => Ok(i.to_string()),
        _ => Err(LedgerError::Storage),
    }
}

fn value_array(val: RedisValue) -> Result<Vec<RedisValue>> {
    match val {
        RedisValue::Array(items) => Ok(items),
        _ => Err(LedgerError::Storage),
    }
}

fn eval_array(connection: &mut Connection, script: &str, args: &[&str]) -> Result<Vec<RedisValue>> {
    let mut cmd = redis::cmd("EVAL");
    cmd.arg(script).arg(0);
    for a in args {
        cmd.arg(*a);
    }
    let raw: RedisValue = cmd.query(connection).map_err(|_| LedgerError::Storage)?;
    let items = value_array(raw)?;
    if items.is_empty() {
        return Err(LedgerError::Storage);
    }
    Ok(items)
}

fn map_error_code(code: &str) -> LedgerError {
    match code {
        "ERR_DENIED" => LedgerError::Denied,
        "ERR_CONFLICT" => LedgerError::Conflict,
        "ERR_CAPACITY" => LedgerError::Capacity,
        "ERR_WINDOW_CLOSED" => LedgerError::WindowClosed,
        "ERR_RETIRED" => LedgerError::Retired,
        "ERR_ALREADY_INITIALIZED" => LedgerError::AlreadyInitialized,
        "ERR_UNINITIALIZED" => LedgerError::Uninitialized,
        "ERR_POLICY_MISMATCH" => LedgerError::PolicyMismatch,
        "ERR_UNSAFE_CLOCK" => LedgerError::UnsafeClock,
        "ERR_FAULTED" => LedgerError::Faulted,
        _ => LedgerError::Storage,
    }
}

fn parse_reply(items: Vec<RedisValue>) -> Result<Vec<RedisValue>> {
    let code = value_string(&items[0])?;
    if code.starts_with("OK_") {
        Ok(items)
    } else {
        Err(map_error_code(&code))
    }
}

fn inject_flag() -> &'static str {
    #[cfg(feature = "fault-injection")]
    {
        if crate::checkpoints::take_redis_phase3_fault()
            || crate::checkpoints::reach(
                crate::checkpoints::Point::BeforeRedisPhase3Commit,
                0,
                None,
            )
            .is_err()
        {
            return "1";
        }
    }
    "0"
}

fn last_epoch_end(policy: &Policy) -> Result<u64> {
    if policy.rolling.is_some() {
        let last_ms = policy.window_end_ms.saturating_sub(1);
        Ok(protocol::quota_bounds(policy, last_ms)?.1)
    } else {
        Ok(policy.window_end_ms)
    }
}

pub(crate) struct RedisLedger {
    conn: Mutex<Connection>,
    _owner: File,
    directory: PathBuf,
    parent: File,
    pub(crate) policy: Policy,
    store_lineage: String,
    redis_run_id: String,
    deployment_id: String,
    latch: Mutex<FaultState>,
    pub(crate) separated: bool,
}

impl RedisLedger {
    pub(crate) fn ownership_lease(&self) -> Result<File> {
        self._owner.try_clone().map_err(|_| LedgerError::Storage)
    }

    pub(crate) fn store_lineage(&self) -> &str {
        &self.store_lineage
    }

    pub(crate) fn write_seq(&mut self) -> Result<u64> {
        self.check_faulted()?;
        let pfx = prefix(&self.policy.service_id);
        let outcome = {
            let mut conn = self.lock_conn()?;
            eval_array(
                &mut conn,
                LUA_ALLOCATION,
                &[
                    &pfx,
                    "last_now",
                    &self.redis_run_id,
                    &self.deployment_id,
                    &self.store_lineage,
                    &self.policy.generation_id,
                ],
            )
            .and_then(parse_reply)
            .and_then(|items| {
                value_string(items.get(2).ok_or(LedgerError::Storage)?)?
                    .parse::<u64>()
                    .map_err(|_| LedgerError::Storage)
            })
        };
        self.map_fatal(outcome)
    }

    pub(crate) fn create(
        directory: &Path,
        policy: &Policy,
        socket: &Path,
        now: u64,
    ) -> Result<Self> {
        protocol::validate_policy(policy)?;
        safe_now(now)?;
        let parent = storage::directory(directory, true)?;
        ensure_no_sqlite_files(directory)?;
        let owner = storage::owner(directory, &parent, true)?;
        if directory.join(ANCHOR_FILE).exists() {
            return Err(LedgerError::AlreadyInitialized);
        }
        let mut conn = connect_unix(socket)?;
        let info = inspect_redis(&mut conn)?;
        let deployment_id = random_id()?;
        let store_lineage = random_id()?;
        let policy_digest = protocol::policy_digest(policy)?;
        let policy_json =
            String::from_utf8(protocol::encode(policy)?).map_err(|_| LedgerError::Storage)?;
        let (ep_start, ep_end) = protocol::anchor_bounds(policy)?;
        let ep_start_s = ep_start.to_string();
        let ep_end_s = ep_end.to_string();
        let quota_s = policy.quota.to_string();
        let w_start_s = policy.window_start_ms.to_string();
        let w_end_s = policy.window_end_ms.to_string();
        let now_s = now.to_string();
        let pfx = prefix(&policy.service_id);

        parse_reply(eval_array(
            &mut conn,
            LUA_CREATE,
            &[
                &pfx,
                &policy.service_id,
                &info.run_id,
                &deployment_id,
                &store_lineage,
                &policy.generation_id,
                &policy.quota_epoch_id,
                &ep_start_s,
                &ep_end_s,
                &quota_s,
                &w_start_s,
                &w_end_s,
                &policy_digest,
                &policy_json,
                &now_s,
            ],
        )?)?;

        let anchor = RedisAnchor {
            schema_version: 1,
            backend: "redis".into(),
            separated: false,
            service_id: policy.service_id.clone(),
            deployment_id,
            store_lineage,
            redis_run_id: info.run_id,
            current_generation: policy.generation_id.clone(),
            policy_digest,
            window_end_ms: policy.window_end_ms,
            last_known_epoch_end_ms: last_epoch_end(policy)?,
            terminal_faulted: false,
            terminal_reason: None,
        };
        write_anchor(directory, &parent, &anchor)?;

        Ok(Self {
            conn: Mutex::new(conn),
            _owner: owner,
            directory: directory.to_path_buf(),
            parent,
            policy: policy.clone(),
            store_lineage: anchor.store_lineage.clone(),
            redis_run_id: anchor.redis_run_id.clone(),
            deployment_id: anchor.deployment_id.clone(),
            latch: Mutex::new(FaultState {
                failed: false,
                anchor_persisted_fault: false,
                anchor,
            }),
            separated: false,
        })
    }

    pub(crate) fn open_version(
        directory: &Path,
        policy: &Policy,
        socket: &Path,
        now: u64,
        separated: bool,
    ) -> Result<Self> {
        protocol::validate_policy(policy)?;
        safe_now(now)?;
        let parent = storage::directory(directory, false)?;
        ensure_no_sqlite_files(directory)?;
        let owner = storage::owner(directory, &parent, false)?;
        let anchor = read_anchor(directory, &parent)?;
        if anchor.terminal_faulted {
            return Err(LedgerError::Faulted);
        }
        if anchor.separated != separated {
            return Err(LedgerError::Uninitialized);
        }
        let policy_digest = protocol::policy_digest(policy)?;
        if anchor.service_id != policy.service_id
            || anchor.current_generation != policy.generation_id
            || anchor.policy_digest != policy_digest
            || anchor.window_end_ms != policy.window_end_ms
        {
            return Err(LedgerError::PolicyMismatch);
        }
        let mut conn = connect_unix(socket)?;
        let info = inspect_redis(&mut conn)?;
        if info.run_id != anchor.redis_run_id {
            return Err(LedgerError::Storage);
        }
        let policy_json =
            String::from_utf8(protocol::encode(policy)?).map_err(|_| LedgerError::Storage)?;
        let (ep_start, ep_end) = protocol::anchor_bounds(policy)?;
        let ep_start_s = ep_start.to_string();
        let ep_end_s = ep_end.to_string();
        let quota_s = policy.quota.to_string();
        let sep_s = if separated { "1" } else { "0" };
        let now_s = now.to_string();
        let pfx = prefix(&policy.service_id);

        let open_items = parse_reply(eval_array(
            &mut conn,
            LUA_OPEN_CHECK,
            &[
                &pfx,
                &anchor.redis_run_id,
                &anchor.deployment_id,
                &anchor.store_lineage,
                &policy.service_id,
                &policy.generation_id,
                &policy_digest,
                &policy_json,
                &policy.quota_epoch_id,
                &ep_start_s,
                &ep_end_s,
                &quota_s,
                sep_s,
                &now_s,
            ],
        )?)?;

        if policy.rolling.is_some() {
            let epoch_vals = open_items.get(5).ok_or(LedgerError::Storage)?;
            let rows = match epoch_vals {
                RedisValue::Array(arr) => arr,
                _ => return Err(LedgerError::Storage),
            };
            for row in rows {
                let text = value_string(row)?;
                let parts: Vec<&str> = text.split(':').collect();
                if parts.len() != 4 {
                    return Err(LedgerError::Storage);
                }
                let id = parts[0];
                let start: u64 = parts[1].parse().map_err(|_| LedgerError::Storage)?;
                let end: u64 = parts[2].parse().map_err(|_| LedgerError::Storage)?;
                let quota: u64 = parts[3].parse().map_err(|_| LedgerError::Storage)?;
                if protocol::quota_bounds(policy, start)? != (start, end)
                    || protocol::epoch_id(&policy.service_id, start, end)? != id
                    || quota != policy.quota
                {
                    return Err(LedgerError::Storage);
                }
            }
        }

        parse_reply(eval_array(
            &mut conn,
            LUA_RECONCILE_GRANTS,
            &[
                &pfx,
                &anchor.redis_run_id,
                &anchor.deployment_id,
                &anchor.store_lineage,
                &policy.service_id,
                &now_s,
            ],
        )?)?;

        Ok(Self {
            conn: Mutex::new(conn),
            _owner: owner,
            directory: directory.to_path_buf(),
            parent,
            policy: policy.clone(),
            store_lineage: anchor.store_lineage.clone(),
            redis_run_id: anchor.redis_run_id.clone(),
            deployment_id: anchor.deployment_id.clone(),
            latch: Mutex::new(FaultState {
                failed: false,
                anchor_persisted_fault: false,
                anchor,
            }),
            separated,
        })
    }

    pub(crate) fn offline_retire_faulted(
        directory: &Path,
        policy: &Policy,
        socket: &Path,
        now: u64,
    ) -> Result<FaultedRetireOutcome> {
        protocol::validate_policy(policy)?;
        safe_now(now)?;
        let parent = storage::directory(directory, false)?;
        let _owner = storage::owner(directory, &parent, false)?;
        ensure_no_sqlite_files(directory)?;
        let mut anchor = read_anchor(directory, &parent)?;
        if anchor.service_id != policy.service_id
            || anchor.current_generation != policy.generation_id
        {
            return Err(LedgerError::PolicyMismatch);
        }
        let now_s = now.to_string();
        let pfx = prefix(&policy.service_id);
        let redis_retired = (|| -> Result<()> {
            let mut conn = connect_unix(socket)?;
            let info = inspect_redis(&mut conn)?;
            if info.run_id != anchor.redis_run_id {
                return Err(LedgerError::Storage);
            }
            parse_reply(eval_array(
                &mut conn,
                LUA_LIFECYCLE,
                &[
                    &pfx,
                    "offline_retire_faulted",
                    &anchor.redis_run_id,
                    &anchor.deployment_id,
                    &anchor.store_lineage,
                    &policy.generation_id,
                    &now_s,
                ],
            )?)?;
            Ok(())
        })();
        anchor.terminal_faulted = true;
        let outcome = if redis_retired.is_ok() {
            anchor.terminal_reason = Some("retired-faulted".into());
            FaultedRetireOutcome::RedisAndAnchorRetired
        } else {
            anchor.terminal_reason = Some("retired-history-lost".into());
            FaultedRetireOutcome::LocalAnchorHistoryLost
        };
        write_anchor(directory, &parent, &anchor)?;
        Ok(outcome)
    }

    pub(crate) fn fault(&mut self) {
        self.fault_with_reason("storage-fault");
    }

    fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.conn.lock().map_err(|_| LedgerError::Storage)
    }

    fn latch_local_failed_only(&self) {
        if let Ok(mut s) = self.latch.lock() {
            s.failed = true;
        }
    }

    fn fault_with_reason(&self, reason: &str) {
        self.fault_with_reason_impl(reason, true);
    }

    fn fault_with_reason_impl(&self, reason: &str, mark_remote: bool) {
        let anchor_copy = {
            let Ok(mut s) = self.latch.lock() else {
                return;
            };
            s.failed = true;
            s.anchor.terminal_faulted = true;
            if s.anchor.terminal_reason.is_none() {
                s.anchor.terminal_reason = Some(reason.into());
            }
            s.anchor.clone()
        };
        if write_anchor(&self.directory, &self.parent, &anchor_copy).is_ok()
            && let Ok(mut s) = self.latch.lock()
        {
            s.anchor_persisted_fault = true;
        }
        if mark_remote && let Ok(mut conn) = self.conn.lock() {
            let pfx = prefix(&self.policy.service_id);
            let _ = redis::cmd("HSET")
                .arg(format!("{pfx}:meta"))
                .arg("faulted")
                .arg("1")
                .query::<RedisValue>(&mut conn);
        }
    }

    fn check_faulted(&self) -> Result<()> {
        let Ok(mut s) = self.latch.lock() else {
            return Err(LedgerError::Faulted);
        };
        if s.failed || s.anchor.terminal_faulted {
            s.failed = true;
            return Err(LedgerError::Faulted);
        }
        Ok(())
    }

    fn check_ready(&self, now: u64) -> Result<()> {
        self.check_faulted()?;
        if safe_now(now).is_err() {
            self.fault_with_reason("unsafe-clock");
            return Err(LedgerError::UnsafeClock);
        }
        Ok(())
    }

    fn map_fatal<T>(&self, outcome: Result<T>) -> Result<T> {
        match outcome {
            Ok(v) => Ok(v),
            Err(LedgerError::UnsafeClock) => {
                self.fault_with_reason("unsafe-clock");
                Err(LedgerError::UnsafeClock)
            }
            Err(LedgerError::Storage) => {
                self.fault_with_reason("storage-fault");
                Err(LedgerError::Storage)
            }
            Err(LedgerError::Faulted) => {
                self.fault_with_reason("storage-fault");
                Err(LedgerError::Faulted)
            }
            Err(other) => Err(other),
        }
    }

    fn run_eval(&self, script: &str, args: &[&str]) -> Result<Vec<RedisValue>> {
        let parsed = {
            let mut conn = match self.lock_conn() {
                Ok(c) => c,
                Err(e) => return self.map_fatal(Err(e)),
            };
            eval_array(&mut conn, script, args).and_then(parse_reply)
        };
        self.map_fatal(parsed)
    }

    pub(crate) fn register(&mut self, request: &RegisterGrant, now: u64) -> Result<GrantAck> {
        protocol::validate_registration(request, &self.policy)?;
        self.check_ready(now)?;
        let d = &request.descriptor;
        let descriptor_bytes = protocol::encode(d)?;
        let desc_json =
            String::from_utf8(descriptor_bytes).map_err(|_| LedgerError::InvalidInput)?;
        let desc_digest = protocol::descriptor_digest(d)?;
        let new_grant_id = random_id()?;
        let expires_ms = self
            .policy
            .rolling
            .as_ref()
            .map_or(self.policy.window_end_ms, |r| {
                now.saturating_add(r.voucher_ttl_ms)
                    .min(self.policy.window_end_ms)
            });
        let new_ack = GrantAck {
            profile: protocol::profile().into(),
            registration_id: d.registration_id.clone(),
            grant_id: new_grant_id.clone(),
            policy_digest: d.policy_digest.clone(),
            descriptor_digest: desc_digest.clone(),
            authorized_count: d.batch_count,
            expires_ms,
        };
        let ack_json = self.map_fatal(
            protocol::encode(&new_ack)
                .map_err(LedgerError::from)
                .and_then(|b| String::from_utf8(b).map_err(|_| LedgerError::Storage)),
        )?;
        let (cur_epoch_id, ep_start, ep_end) =
            if let Ok(bounds) = protocol::quota_bounds(&self.policy, now) {
                (
                    protocol::quota_epoch(&self.policy, now)?,
                    bounds.0,
                    bounds.1,
                )
            } else {
                (String::new(), 0, 0)
            };
        let ep_start_s = ep_start.to_string();
        let ep_end_s = ep_end.to_string();
        let quota_s = self.policy.quota.to_string();
        let count_s = d.batch_count.to_string();
        let expires_s = expires_ms.to_string();
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let svc = self.policy.service_id.clone();
        let gen_id = self.policy.generation_id.clone();
        let inj = inject_flag();

        let items = self.run_eval(
            LUA_REGISTER,
            &[
                &pfx,
                &run_id,
                &dep_id,
                &lineage,
                &svc,
                &gen_id,
                &d.quota_epoch_id,
                &ep_start_s,
                &ep_end_s,
                &quota_s,
                &d.registration_id,
                &d.operation_id,
                &d.voucher_commitment,
                &request.admission_principal,
                &count_s,
                &desc_digest,
                &desc_json,
                &new_grant_id,
                &ack_json,
                &expires_s,
                &now_s,
                inj,
                &cur_epoch_id,
            ],
        )?;
        let ack = self.map_fatal((|| -> Result<GrantAck> {
            let ack_raw = value_string(items.get(1).ok_or(LedgerError::Storage)?)?;
            let ack = protocol::decode::<GrantAck>(ack_raw.as_bytes())
                .map_err(|_| LedgerError::Storage)?;
            protocol::validate_ack(&ack, d, &self.policy).map_err(|_| LedgerError::Storage)?;
            Ok(ack)
        })())?;
        Ok(ack)
    }

    pub(crate) fn register_voucher(
        &mut self,
        request: &RegisterVoucher,
        now: u64,
    ) -> Result<VoucherAck> {
        protocol::validate_voucher_registration(request, &self.policy)?;
        self.check_ready(now)?;
        let d = &request.descriptor;
        let descriptor_bytes = protocol::encode(d)?;
        let desc_json =
            String::from_utf8(descriptor_bytes).map_err(|_| LedgerError::InvalidInput)?;
        let desc_digest = protocol::voucher_descriptor_digest(d)?;
        let new_grant_id = random_id()?;
        let expires_ms = self
            .policy
            .rolling
            .as_ref()
            .map_or(self.policy.window_end_ms, |r| {
                now.saturating_add(r.voucher_ttl_ms)
                    .min(self.policy.window_end_ms)
            });
        let new_ack = VoucherAck {
            profile: protocol::profile().into(),
            registration_id: d.registration_id.clone(),
            grant_id: new_grant_id.clone(),
            policy_digest: d.policy_digest.clone(),
            descriptor_digest: desc_digest.clone(),
            authorized_count: d.authorized_count,
            expires_ms,
        };
        let ack_json = self.map_fatal(
            protocol::encode(&new_ack)
                .map_err(LedgerError::from)
                .and_then(|b| String::from_utf8(b).map_err(|_| LedgerError::Storage)),
        )?;
        let (cur_epoch_id, ep_start, ep_end) =
            if let Ok(bounds) = protocol::quota_bounds(&self.policy, now) {
                (
                    protocol::quota_epoch(&self.policy, now)?,
                    bounds.0,
                    bounds.1,
                )
            } else {
                (String::new(), 0, 0)
            };
        let ep_start_s = ep_start.to_string();
        let ep_end_s = ep_end.to_string();
        let quota_s = self.policy.quota.to_string();
        let count_s = d.authorized_count.to_string();
        let expires_s = expires_ms.to_string();
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let svc = self.policy.service_id.clone();
        let gen_id = self.policy.generation_id.clone();
        let inj = inject_flag();

        let items = self.run_eval(
            LUA_REGISTER_VOUCHER,
            &[
                &pfx,
                &run_id,
                &dep_id,
                &lineage,
                &svc,
                &gen_id,
                &d.quota_epoch_id,
                &ep_start_s,
                &ep_end_s,
                &quota_s,
                &d.registration_id,
                &d.voucher_commitment,
                &request.admission_principal,
                &count_s,
                &desc_digest,
                &desc_json,
                &new_grant_id,
                &ack_json,
                &expires_s,
                &now_s,
                inj,
                &cur_epoch_id,
            ],
        )?;
        let ack = self.map_fatal((|| -> Result<VoucherAck> {
            let ack_raw = value_string(items.get(1).ok_or(LedgerError::Storage)?)?;
            let ack = protocol::decode::<VoucherAck>(ack_raw.as_bytes())
                .map_err(|_| LedgerError::Storage)?;
            protocol::validate_voucher_ack(&ack, d, &self.policy)
                .map_err(|_| LedgerError::Storage)?;
            Ok(ack)
        })())?;
        Ok(ack)
    }

    pub(crate) fn reserve(&mut self, request: &IssueRequest, now: u64) -> Result<ReserveOutcome> {
        let (outcome, _) = self.reserve_or_lookup(request, now)?;
        Ok(outcome)
    }

    pub(crate) fn completed(
        &mut self,
        request: &IssueRequest,
        now: u64,
    ) -> Result<Option<IssueResponse>> {
        let (outcome, cached) = self.reserve_or_lookup(request, now)?;
        if outcome == ReserveOutcome::Reserved
            && let Err(err) =
                crate::checkpoints::reach(crate::checkpoints::Point::ReservationCommitted, 0, None)
        {
            return self.map_fatal(Err(err));
        }
        match cached {
            None => Ok(None),
            Some(wire) => {
                let parsed = self.map_fatal((|| -> Result<IssueResponse> {
                    let resp = protocol::decode::<IssueResponse>(wire.as_bytes())
                        .map_err(|_| LedgerError::Storage)?;
                    protocol::validate_issue_response(&resp, request, &self.policy)
                        .map_err(|_| LedgerError::Storage)?;
                    Ok(resp)
                })())?;
                Ok(Some(parsed))
            }
        }
    }

    fn reserve_or_lookup(
        &mut self,
        request: &IssueRequest,
        now: u64,
    ) -> Result<(ReserveOutcome, Option<String>)> {
        protocol::validate_issue(request, &self.policy)?;
        self.check_ready(now)?;
        let desc_json = String::from_utf8(protocol::encode(&request.descriptor)?)
            .map_err(|_| LedgerError::InvalidInput)?;
        let digest = protocol::operation_digest(request, &self.policy)?;
        let batch_json = String::from_utf8(protocol::canonical(&serde_json::json!(
            request.blinded_requests_b64url
        ))?)
        .map_err(|_| LedgerError::InvalidInput)?;
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let svc = self.policy.service_id.clone();
        let gen_id = self.policy.generation_id.clone();
        let inj = inject_flag();

        crate::checkpoints::reach(
            crate::checkpoints::Point::BeforeRedisReservationDispatch,
            0,
            None,
        )?;
        let items = self.run_eval(
            LUA_RESERVE,
            &[
                &pfx,
                &run_id,
                &dep_id,
                &lineage,
                &svc,
                &gen_id,
                &request.grant_id,
                &request.descriptor.operation_id,
                &request.descriptor.voucher_commitment,
                &desc_json,
                &digest,
                &batch_json,
                &now_s,
                inj,
            ],
        )?;
        let decoded = self.map_fatal((|| -> Result<(bool, ReserveOutcome, Option<String>)> {
            let code = value_string(&items[0])?;
            match code.as_str() {
                "OK_RESERVED" => Ok((true, ReserveOutcome::Reserved, None)),
                "OK_PENDING" => Ok((false, ReserveOutcome::Pending, None)),
                "OK_COMPLETED" => {
                    let wire = value_string(items.get(1).ok_or(LedgerError::Storage)?)?;
                    Ok((false, ReserveOutcome::Pending, Some(wire)))
                }
                _ => Err(LedgerError::Storage),
            }
        })())?;
        if decoded.0
            && let Err(error) = crate::checkpoints::reach(
                crate::checkpoints::Point::AfterRedisReservationReplyUnobserved,
                0,
                None,
            )
        {
            return self.map_fatal(Err(error));
        }
        Ok((decoded.1, decoded.2))
    }

    pub(crate) fn complete(
        &mut self,
        request: &IssueRequest,
        response: &IssueResponse,
        now: u64,
    ) -> Result<()> {
        protocol::validate_issue_response(response, request, &self.policy)?;
        self.check_ready(now)?;
        let wire_bytes = protocol::encode(response)?;
        let resp_digest = protocol::hash(&wire_bytes);
        let wire = String::from_utf8(wire_bytes).map_err(|_| LedgerError::InvalidInput)?;
        let op_digest = protocol::operation_digest(request, &self.policy)?;
        let batch_json = String::from_utf8(protocol::canonical(&serde_json::json!(
            request.blinded_requests_b64url
        ))?)
        .map_err(|_| LedgerError::InvalidInput)?;
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();
        let inj = inject_flag();

        crate::checkpoints::reach(
            crate::checkpoints::Point::BeforeRedisResponseDispatch,
            0,
            None,
        )?;
        self.run_eval(
            LUA_COMPLETE,
            &[
                &pfx,
                &run_id,
                &dep_id,
                &lineage,
                &gen_id,
                &request.grant_id,
                &request.descriptor.operation_id,
                &op_digest,
                &batch_json,
                &wire,
                &resp_digest,
                &now_s,
                inj,
            ],
        )?;
        if let Err(error) =
            crate::checkpoints::reach(crate::checkpoints::Point::ResponseCommitted, 0, None)
        {
            return self.map_fatal(Err(error));
        }
        Ok(())
    }

    pub(crate) fn bind_completed(
        &mut self,
        request: &BindIssueRequest,
        now: u64,
    ) -> Result<Option<BindIssueResponse>> {
        let (outcome, cached) = self.bind_reserve_or_lookup(request, now)?;
        if outcome == ReserveOutcome::Reserved
            && let Err(err) =
                crate::checkpoints::reach(crate::checkpoints::Point::ReservationCommitted, 0, None)
        {
            return self.map_fatal(Err(err));
        }
        match cached {
            None => Ok(None),
            Some(wire) => {
                let parsed = self.map_fatal((|| -> Result<BindIssueResponse> {
                    let resp = protocol::decode::<BindIssueResponse>(wire.as_bytes())
                        .map_err(|_| LedgerError::Storage)?;
                    protocol::validate_bind_issue_response(&resp, request, &self.policy)
                        .map_err(|_| LedgerError::Storage)?;
                    Ok(resp)
                })())?;
                Ok(Some(parsed))
            }
        }
    }

    fn bind_reserve_or_lookup(
        &mut self,
        request: &BindIssueRequest,
        now: u64,
    ) -> Result<(ReserveOutcome, Option<String>)> {
        protocol::validate_shape(request)?;
        if request.descriptor.service_id != self.policy.service_id {
            return Err(LedgerError::InvalidInput);
        }
        if request.descriptor.generation_id != self.policy.generation_id {
            self.check_ready(now)?;
            let items = self.query("generation_policy", &[&request.descriptor.generation_id])?;
            let (state, policy_json) = self.map_fatal((|| -> Result<(String, String)> {
                let tag = value_string(items.first().ok_or(LedgerError::Storage)?)?;
                if tag != "OK_GEN_POLICY" || items.len() != 3 {
                    return Err(LedgerError::Storage);
                }
                Ok((
                    value_string(items.get(1).ok_or(LedgerError::Storage)?)?,
                    value_string(items.get(2).ok_or(LedgerError::Storage)?)?,
                ))
            })())?;
            if state == "RETIRED"
                && !policy_json.is_empty()
                && let Ok(retired_policy) = protocol::decode::<Policy>(policy_json.as_bytes())
                && protocol::validate_bind_issue(request, &retired_policy).is_ok()
            {
                return Err(LedgerError::Retired);
            }
            return Err(LedgerError::InvalidInput);
        }
        protocol::validate_bind_issue(request, &self.policy)?;
        self.check_ready(now)?;
        let desc_json = String::from_utf8(protocol::encode(&request.descriptor)?)
            .map_err(|_| LedgerError::InvalidInput)?;
        let digest = protocol::bind_operation_digest(request, &self.policy)?;
        let batch_json = String::from_utf8(protocol::canonical(&serde_json::json!(
            request.blinded_requests_b64url
        ))?)
        .map_err(|_| LedgerError::InvalidInput)?;
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let svc = self.policy.service_id.clone();
        let gen_id = self.policy.generation_id.clone();
        let inj = inject_flag();

        crate::checkpoints::reach(
            crate::checkpoints::Point::BeforeRedisReservationDispatch,
            0,
            None,
        )?;
        let items = self.run_eval(
            LUA_BIND_RESERVE,
            &[
                &pfx,
                &run_id,
                &dep_id,
                &lineage,
                &svc,
                &gen_id,
                &request.grant_id,
                &request.operation_id,
                &request.descriptor.voucher_commitment,
                &desc_json,
                &digest,
                &batch_json,
                &now_s,
                inj,
            ],
        )?;
        let decoded = self.map_fatal((|| -> Result<(bool, ReserveOutcome, Option<String>)> {
            let code = value_string(&items[0])?;
            match code.as_str() {
                "OK_RESERVED" => Ok((true, ReserveOutcome::Reserved, None)),
                "OK_PENDING" => Ok((false, ReserveOutcome::Pending, None)),
                "OK_COMPLETED" => {
                    let wire = value_string(items.get(1).ok_or(LedgerError::Storage)?)?;
                    Ok((false, ReserveOutcome::Pending, Some(wire)))
                }
                _ => Err(LedgerError::Storage),
            }
        })())?;
        if decoded.0
            && let Err(error) = crate::checkpoints::reach(
                crate::checkpoints::Point::AfterRedisReservationReplyUnobserved,
                0,
                None,
            )
        {
            return self.map_fatal(Err(error));
        }
        Ok((decoded.1, decoded.2))
    }

    pub(crate) fn bind_complete(
        &mut self,
        request: &BindIssueRequest,
        response: &BindIssueResponse,
        now: u64,
    ) -> Result<()> {
        protocol::validate_bind_issue_response(response, request, &self.policy)?;
        self.check_ready(now)?;
        let wire_bytes = protocol::encode(response)?;
        let resp_digest = protocol::hash(&wire_bytes);
        let wire = String::from_utf8(wire_bytes).map_err(|_| LedgerError::InvalidInput)?;
        let op_digest = protocol::bind_operation_digest(request, &self.policy)?;
        let batch_json = String::from_utf8(protocol::canonical(&serde_json::json!(
            request.blinded_requests_b64url
        ))?)
        .map_err(|_| LedgerError::InvalidInput)?;
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();
        let inj = inject_flag();

        crate::checkpoints::reach(
            crate::checkpoints::Point::BeforeRedisResponseDispatch,
            0,
            None,
        )?;
        self.run_eval(
            LUA_COMPLETE,
            &[
                &pfx,
                &run_id,
                &dep_id,
                &lineage,
                &gen_id,
                &request.grant_id,
                &request.operation_id,
                &op_digest,
                &batch_json,
                &wire,
                &resp_digest,
                &now_s,
                inj,
            ],
        )?;
        if let Err(error) =
            crate::checkpoints::reach(crate::checkpoints::Point::ResponseCommitted, 0, None)
        {
            return self.map_fatal(Err(error));
        }
        Ok(())
    }

    pub(crate) fn enable_separated(&mut self) -> Result<()> {
        self.check_faulted()?;
        let wall_res = {
            let mut conn = match self.lock_conn() {
                Ok(c) => c,
                Err(e) => return self.map_fatal(Err(e)),
            };
            server_wall_or_last(
                &mut conn,
                &self.policy,
                &self.redis_run_id,
                &self.deployment_id,
                &self.store_lineage,
            )
        };
        let now_val = self.map_fatal(wall_res)?;
        self.check_ready(now_val)?;
        let now_s = now_val.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();

        self.run_eval(
            LUA_LIFECYCLE,
            &[
                &pfx,
                "enable_separated",
                &run_id,
                &dep_id,
                &lineage,
                &gen_id,
                &now_s,
            ],
        )?;
        let mut next_anchor = self
            .latch
            .lock()
            .map_err(|_| LedgerError::Storage)?
            .anchor
            .clone();
        next_anchor.separated = true;
        if let Err(err) = write_anchor(&self.directory, &self.parent, &next_anchor) {
            self.latch_local_failed_only();
            return Err(err);
        }
        if let Ok(mut s) = self.latch.lock() {
            s.anchor = next_anchor;
        }
        self.separated = true;
        Ok(())
    }

    pub(crate) fn stage_initial(&mut self, context: &[u8], nonce: &[u8], now: u64) -> Result<()> {
        valid_holder_keys(context, nonce)?;
        self.check_ready(now)?;
        let now_s = now.to_string();
        let key_id = self.policy.issuer_key_id.clone();
        let ctx_h = protocol::hash(context);
        let non_h = protocol::hash(nonce);
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();

        self.run_eval(
            LUA_LIFECYCLE,
            &[
                &pfx,
                "stage_initial",
                &run_id,
                &dep_id,
                &lineage,
                &gen_id,
                &now_s,
                &key_id,
                &ctx_h,
                &non_h,
            ],
        )?;
        Ok(())
    }

    pub(crate) fn activate_generation(&mut self, now: u64) -> Result<()> {
        self.check_ready(now)?;
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();
        self.run_eval(
            LUA_LIFECYCLE,
            &[
                &pfx,
                "activate_generation",
                &run_id,
                &dep_id,
                &lineage,
                &gen_id,
                &now_s,
            ],
        )?;
        Ok(())
    }

    pub(crate) fn activate_separated(&mut self, boot: &str, members: &str, now: u64) -> Result<()> {
        if !self.separated || !hex_id(boot) || !is_hex64(members) {
            return Err(LedgerError::InvalidInput);
        }
        self.check_ready(now)?;
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();
        self.run_eval(
            LUA_LIFECYCLE,
            &[
                &pfx,
                "activate_separated",
                &run_id,
                &dep_id,
                &lineage,
                &gen_id,
                &now_s,
                boot,
                members,
            ],
        )?;
        Ok(())
    }

    pub(crate) fn begin_revoke(&mut self, now: u64) -> Result<()> {
        self.check_ready(now)?;
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();
        self.run_eval(
            LUA_LIFECYCLE,
            &[
                &pfx,
                "begin_revoke",
                &run_id,
                &dep_id,
                &lineage,
                &gen_id,
                &now_s,
            ],
        )?;
        Ok(())
    }

    pub(crate) fn finish_fence(&mut self, now: u64) -> Result<()> {
        self.check_ready(now)?;
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();
        self.run_eval(
            LUA_LIFECYCLE,
            &[
                &pfx,
                "finish_fence",
                &run_id,
                &dep_id,
                &lineage,
                &gen_id,
                &now_s,
            ],
        )?;
        Ok(())
    }

    pub(crate) fn retire(&mut self, now: u64) -> Result<()> {
        self.check_ready(now)?;
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();
        self.run_eval(
            LUA_LIFECYCLE,
            &[&pfx, "retire", &run_id, &dep_id, &lineage, &gen_id, &now_s],
        )?;
        Ok(())
    }

    pub(crate) fn stage_successor(
        &mut self,
        next: &Policy,
        context: &[u8],
        nonce: &[u8],
        now: u64,
    ) -> Result<()> {
        if !self.is_managed()? {
            return Err(LedgerError::PolicyMismatch);
        }
        protocol::validate_policy(next)?;
        valid_holder_keys(context, nonce)?;
        self.check_ready(now)?;
        let old = &self.policy;
        if serde_json::to_value(&next.rolling).map_err(|_| LedgerError::InvalidInput)?
            != serde_json::to_value(&old.rolling).map_err(|_| LedgerError::InvalidInput)?
        {
            return Err(LedgerError::PolicyMismatch);
        }
        if next.service_id != old.service_id
            || next.issuer_origin != old.issuer_origin
            || next.gateway_origin != old.gateway_origin
            || next.resource_id != old.resource_id
            || next.generation_id == old.generation_id
            || next.issuer_key_id == old.issuer_key_id
        {
            return Err(LedgerError::PolicyMismatch);
        }
        let same = next.quota_epoch_id == old.quota_epoch_id;
        if old.rolling.is_some() {
            if next.quota != old.quota
                || next.window_start_ms < old.window_start_ms
                || next.window_end_ms < old.window_end_ms
            {
                return Err(LedgerError::PolicyMismatch);
            }
        } else if (same
            && (next.window_start_ms != old.window_start_ms
                || next.window_end_ms != old.window_end_ms
                || next.quota != old.quota))
            || (!same && next.window_start_ms < old.window_end_ms)
        {
            return Err(LedgerError::PolicyMismatch);
        }
        let next_digest = protocol::policy_digest(next)?;
        let next_json = self.map_fatal(
            protocol::encode(next)
                .map_err(LedgerError::from)
                .and_then(|b| String::from_utf8(b).map_err(|_| LedgerError::Storage)),
        )?;
        let (ep_start, ep_end) = protocol::anchor_bounds(next)?;
        let ep_start_s = ep_start.to_string();
        let ep_end_s = ep_end.to_string();
        let next_start_s = next.window_start_ms.to_string();
        let next_end_s = next.window_end_ms.to_string();
        let next_quota_s = next.quota.to_string();
        let next_ctx_h = protocol::hash(context);
        let next_non_h = protocol::hash(nonce);
        let same_s = if same { "1" } else { "0" };
        let now_s = now.to_string();
        let pfx = prefix(&old.service_id);
        let run_id = self.redis_run_id.clone();
        let dep_id = self.deployment_id.clone();
        let lineage = self.store_lineage.clone();
        let old_gen = old.generation_id.clone();

        self.run_eval(
            LUA_LIFECYCLE,
            &[
                &pfx,
                "stage_successor",
                &run_id,
                &dep_id,
                &lineage,
                &old_gen,
                &now_s,
                &next.generation_id,
                &next.quota_epoch_id,
                &ep_start_s,
                &ep_end_s,
                &next_quota_s,
                &next_start_s,
                &next_end_s,
                &next_digest,
                &next_json,
                &next.issuer_key_id,
                &next_ctx_h,
                &next_non_h,
                same_s,
            ],
        )?;

        let mut next_anchor = self
            .latch
            .lock()
            .map_err(|_| LedgerError::Storage)?
            .anchor
            .clone();
        next_anchor.current_generation = next.generation_id.clone();
        next_anchor.policy_digest = next_digest;
        next_anchor.window_end_ms = next.window_end_ms;
        next_anchor.last_known_epoch_end_ms = last_epoch_end(next)?;
        if let Err(err) = write_anchor(&self.directory, &self.parent, &next_anchor) {
            self.latch_local_failed_only();
            return Err(err);
        }
        if let Ok(mut s) = self.latch.lock() {
            s.anchor = next_anchor;
        }
        self.policy = next.clone();
        Ok(())
    }

    fn query(&self, mode: &str, extra: &[&str]) -> Result<Vec<RedisValue>> {
        self.check_faulted()?;
        let pfx = prefix(&self.policy.service_id);
        let mut args = vec![
            pfx.as_str(),
            mode,
            self.redis_run_id.as_str(),
            self.deployment_id.as_str(),
            self.store_lineage.as_str(),
            self.policy.generation_id.as_str(),
        ];
        args.extend_from_slice(extra);
        let parsed = {
            let mut conn = match self.lock_conn() {
                Ok(c) => c,
                Err(e) => return self.map_fatal(Err(e)),
            };
            eval_array(&mut conn, LUA_ALLOCATION, &args).and_then(parse_reply)
        };
        self.map_fatal(parsed)
    }

    pub(crate) fn is_managed(&self) -> Result<bool> {
        let items = self.query("authority", &[])?;
        self.map_fatal(
            items
                .get(1)
                .ok_or(LedgerError::Storage)
                .and_then(value_string)
                .map(|v| v == "1"),
        )
    }

    pub(crate) fn fence_complete(&self) -> Result<bool> {
        let state = self.generation_state()?;
        let items = self.query("authority", &[])?;
        self.map_fatal((|| -> Result<bool> {
            let exists = value_string(items.get(1).ok_or(LedgerError::Storage)?)? == "1";
            let fenced = value_string(items.get(2).ok_or(LedgerError::Storage)?)? == "1";
            Ok(exists && state == "RETIRED" && fenced)
        })())
    }

    pub(crate) fn generation_state(&self) -> Result<String> {
        let items = self.query("state", &[])?;
        self.map_fatal(
            items
                .get(1)
                .ok_or(LedgerError::Storage)
                .and_then(value_string),
        )
    }

    pub(crate) fn coordinator_binding(&self) -> Result<Option<(String, String)>> {
        self.check_faulted()?;
        if !self.separated {
            return Err(LedgerError::PolicyMismatch);
        }
        let items = self.query("authority", &[])?;
        self.map_fatal((|| -> Result<Option<(String, String)>> {
            if value_string(items.get(1).ok_or(LedgerError::Storage)?)? != "1" {
                return Ok(None);
            }
            let boot = value_string(items.get(3).ok_or(LedgerError::Storage)?)?;
            let members = value_string(items.get(4).ok_or(LedgerError::Storage)?)?;
            if boot.is_empty() && members.is_empty() {
                Ok(None)
            } else if hex_id(&boot) && is_hex64(&members) {
                Ok(Some((boot, members)))
            } else {
                Err(LedgerError::Storage)
            }
        })())
    }

    pub(crate) fn check_generation_keys(&self, context: &[u8], nonce: &[u8]) -> Result<()> {
        valid_holder_keys(context, nonce)?;
        let items = self.query("authority", &[])?;
        let parsed = self.map_fatal((|| -> Result<(bool, String, String, String)> {
            let active = value_string(items.get(1).ok_or(LedgerError::Storage)?)? == "1";
            let ctx = value_string(items.get(5).ok_or(LedgerError::Storage)?)?;
            let non = value_string(items.get(6).ok_or(LedgerError::Storage)?)?;
            let key_id = value_string(items.get(7).ok_or(LedgerError::Storage)?)?;
            Ok((active, ctx, non, key_id))
        })())?;
        if !parsed.0 {
            return Err(LedgerError::PolicyMismatch);
        }
        if parsed.1 == protocol::hash(context)
            && parsed.2 == protocol::hash(nonce)
            && parsed.3 == self.policy.issuer_key_id
        {
            Ok(())
        } else {
            Err(LedgerError::PolicyMismatch)
        }
    }

    pub(crate) fn allocation(&self, principal: &str) -> Result<Allocation> {
        let items = self.query("last_now", &[])?;
        let last = self.map_fatal(
            items
                .get(1)
                .ok_or(LedgerError::Storage)
                .and_then(value_string)
                .and_then(|s| s.parse::<u64>().map_err(|_| LedgerError::Storage)),
        )?;
        self.allocation_at(principal, last)
    }

    pub(crate) fn allocation_at(&self, principal: &str, now: u64) -> Result<Allocation> {
        self.check_faulted()?;
        if !hex_id(principal) {
            return Err(LedgerError::InvalidInput);
        }
        if safe_now(now).is_err() {
            self.fault_with_reason("unsafe-clock");
            return Err(LedgerError::UnsafeClock);
        }
        let epoch = protocol::quota_epoch(&self.policy, now)?;
        let now_s = now.to_string();
        let items = self.query("allocation_at", &[&epoch, principal, &now_s])?;
        self.map_fatal((|| -> Result<Allocation> {
            let allocated: u64 = value_string(items.get(1).ok_or(LedgerError::Storage)?)?
                .parse()
                .map_err(|_| LedgerError::Storage)?;
            let reserved: u64 = value_string(items.get(2).ok_or(LedgerError::Storage)?)?
                .parse()
                .map_err(|_| LedgerError::Storage)?;
            Ok(Allocation {
                quota: self.policy.quota,
                allocated,
                reserved,
            })
        })())
    }

    pub(crate) fn status(&self) -> Result<StorageStatus> {
        self.check_faulted()?;
        let pfx = prefix(&self.policy.service_id);
        let outcome = {
            let mut conn = match self.lock_conn() {
                Ok(c) => c,
                Err(e) => return self.map_fatal(Err(e)),
            };
            inspect_redis(&mut conn).and_then(|info| {
                if info.run_id != self.redis_run_id {
                    return Ok(Err(LedgerError::Storage));
                }
                let items = parse_reply(eval_array(
                    &mut conn,
                    LUA_ALLOCATION,
                    &[
                        pfx.as_str(),
                        "status",
                        self.redis_run_id.as_str(),
                        self.deployment_id.as_str(),
                        self.store_lineage.as_str(),
                        self.policy.generation_id.as_str(),
                    ],
                )?)?;
                let grants: u64 = value_string(items.get(1).ok_or(LedgerError::Storage)?)?
                    .parse()
                    .map_err(|_| LedgerError::Storage)?;
                let reservations: u64 = value_string(items.get(2).ok_or(LedgerError::Storage)?)?
                    .parse()
                    .map_err(|_| LedgerError::Storage)?;
                let state = value_string(items.get(3).ok_or(LedgerError::Storage)?)?;
                let write_seq: u64 = value_string(items.get(4).ok_or(LedgerError::Storage)?)?
                    .parse()
                    .map_err(|_| LedgerError::Storage)?;
                Ok(Ok(StorageStatus {
                    backend: StorageBackendKind::Redis,
                    details: BackendDetails::Redis {
                        redis_version: info.version,
                        redis_run_id: info.run_id,
                        store_lineage: self.store_lineage.clone(),
                        write_seq,
                        noeviction: true,
                        memory_only: true,
                    },
                    grants,
                    reservations,
                    retired: state == "RETIRED",
                }))
            })
        };
        match outcome {
            Ok(Ok(status)) => Ok(status),
            Ok(Err(_run_id_err)) => {
                // Wrong Redis server identity: do not mutate the foreign server's meta.
                self.fault_with_reason_impl("storage-fault", false);
                Err(LedgerError::Storage)
            }
            Err(err) => self.map_fatal(Err(err)),
        }
    }
}

fn server_wall_or_last(
    conn: &mut Connection,
    policy: &Policy,
    redis_run_id: &str,
    deployment_id: &str,
    store_lineage: &str,
) -> Result<u64> {
    let pfx = prefix(&policy.service_id);
    let items = parse_reply(eval_array(
        conn,
        LUA_ALLOCATION,
        &[
            &pfx,
            "last_now",
            redis_run_id,
            deployment_id,
            store_lineage,
            &policy.generation_id,
        ],
    )?)?;
    value_string(items.get(1).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)
}

fn valid_holder_keys(context: &[u8], nonce: &[u8]) -> Result<()> {
    if context.len() != 32 || nonce.len() != 32 || context == nonce {
        Err(LedgerError::InvalidInput)
    } else {
        Ok(())
    }
}

const CONTINUITY_OP_DEADLINE: Duration = Duration::from_millis(1500);

fn valid_expectation(expected: &IssuerStoreExpectation) -> Result<()> {
    if !is_hex40(&expected.redis_run_id)
        || !hex_id(&expected.deployment_id)
        || !hex_id(&expected.store_lineage)
        || !hex_id(&expected.generation_id)
        || !is_hex64(&expected.policy_digest)
        || !hex_id(&expected.coordinator_boot)
        || !is_hex64(&expected.members_digest)
        || expected.observed_write_seq < 1
    {
        return Err(LedgerError::InvalidInput);
    }
    Ok(())
}

fn eval_continuity_with_clock<F>(
    conn: &mut Connection,
    expected: &IssuerStoreExpectation,
    stage: &str,
    observed_wall_ms: u64,
    op_start: std::time::Instant,
    op_deadline: Duration,
    mut clock: F,
) -> Result<(IssuerStoreObservation, u64)>
where
    F: FnMut() -> Result<u64>,
{
    valid_expectation(expected)?;
    safe_now(observed_wall_ms)?;
    let wall_before = clock()?;
    safe_now(wall_before)?;
    if observed_wall_ms > 0 && wall_before < observed_wall_ms {
        return Err(LedgerError::UnsafeClock);
    }
    let pfx = prefix(&expected.service_id);
    let min_seq_s = expected.observed_write_seq.to_string();
    let items = parse_reply(eval_array(
        conn,
        LUA_CONTINUITY,
        &[
            &pfx,
            &expected.redis_run_id,
            &expected.deployment_id,
            &expected.store_lineage,
            &expected.generation_id,
            &expected.policy_digest,
            &expected.coordinator_boot,
            &expected.members_digest,
            &min_seq_s,
            stage,
        ],
    )?)?;
    if op_start.elapsed() > op_deadline {
        return Err(LedgerError::Storage);
    }
    let write_seq: u64 = value_string(items.get(1).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)?;
    let grants: u64 = value_string(items.get(2).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)?;
    let operations: u64 = value_string(items.get(3).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)?;
    let last_now_ms: u64 = value_string(items.get(4).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)?;
    let window_start_ms: u64 = value_string(items.get(5).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)?;
    let window_end_ms: u64 = value_string(items.get(6).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)?;
    safe_now(last_now_ms)?;
    safe_now(window_start_ms)?;
    safe_now(window_end_ms)?;
    if window_start_ms >= window_end_ms || write_seq < expected.observed_write_seq {
        return Err(LedgerError::Storage);
    }
    // Sample fresh trusted wall clock AFTER the atomic Redis read returns so valid
    // concurrent issuer writes committed before the read cannot look like clock rollback.
    let wall_after = clock()?;
    safe_now(wall_after)?;
    if wall_after < wall_before
        || (observed_wall_ms > 0 && wall_after < observed_wall_ms)
        || wall_after < last_now_ms
    {
        return Err(LedgerError::UnsafeClock);
    }
    if wall_before < window_start_ms || wall_after < window_start_ms || wall_after >= window_end_ms
    {
        return Err(LedgerError::WindowClosed);
    }
    Ok((
        IssuerStoreObservation {
            redis_run_id: expected.redis_run_id.clone(),
            store_lineage: expected.store_lineage.clone(),
            write_seq,
            grants,
            operations,
            last_now_ms,
        },
        wall_after,
    ))
}

/// Read-only pinned anchor reader for Step 3 separated coordinator startup.
pub fn pinned_redis_store_identity(
    directory: &Path,
    policy: &Policy,
) -> Result<RedisStoreIdentity> {
    protocol::validate_policy(policy)?;
    let parent = storage::directory(directory, false)?;
    ensure_no_sqlite_files(directory)?;
    let anchor = read_anchor(directory, &parent)?;
    if anchor.terminal_faulted {
        return Err(LedgerError::Faulted);
    }
    if !anchor.separated {
        return Err(LedgerError::Uninitialized);
    }
    if anchor.service_id != policy.service_id
        || anchor.current_generation != policy.generation_id
        || anchor.policy_digest != protocol::policy_digest(policy)?
        || anchor.window_end_ms != policy.window_end_ms
    {
        return Err(LedgerError::PolicyMismatch);
    }
    Ok(RedisStoreIdentity {
        service_id: anchor.service_id,
        deployment_id: anchor.deployment_id,
        store_lineage: anchor.store_lineage,
        redis_run_id: anchor.redis_run_id,
    })
}

/// Persistent read-only continuity observer held by the Step 3 separated coordinator.
/// Terminates permanently on first store/continuity/transport failure without reconnecting.
pub struct CoordinatorIssuerStoreObserver {
    conn: Connection,
    expectation: IssuerStoreExpectation,
    observed_wall_ms: u64,
    terminated: bool,
}

impl CoordinatorIssuerStoreObserver {
    pub fn open_staged(
        socket: &Path,
        identity: &RedisStoreIdentity,
        policy: &Policy,
        coordinator_boot: &str,
        members_digest: &str,
    ) -> Result<Self> {
        Self::open_staged_with_clock(
            socket,
            identity,
            policy,
            coordinator_boot,
            members_digest,
            crate::server::now,
        )
    }

    pub fn open_staged_with_clock<F>(
        socket: &Path,
        identity: &RedisStoreIdentity,
        policy: &Policy,
        coordinator_boot: &str,
        members_digest: &str,
        mut clock: F,
    ) -> Result<Self>
    where
        F: FnMut() -> Result<u64>,
    {
        protocol::validate_policy(policy)?;
        if identity.service_id != policy.service_id {
            return Err(LedgerError::PolicyMismatch);
        }
        let mut expectation = IssuerStoreExpectation {
            service_id: policy.service_id.clone(),
            redis_run_id: identity.redis_run_id.clone(),
            deployment_id: identity.deployment_id.clone(),
            store_lineage: identity.store_lineage.clone(),
            generation_id: policy.generation_id.clone(),
            policy_digest: protocol::policy_digest(policy)?,
            coordinator_boot: coordinator_boot.to_string(),
            members_digest: members_digest.to_string(),
            observed_write_seq: 1,
        };
        valid_expectation(&expectation)?;
        let op_start = std::time::Instant::now();
        let mut conn = connect_unix(socket)?;
        let info = inspect_redis(&mut conn)?;
        if info.run_id != expectation.redis_run_id {
            return Err(LedgerError::Storage);
        }
        let (obs, wall_after) = eval_continuity_with_clock(
            &mut conn,
            &expectation,
            "STAGED",
            0,
            op_start,
            CONTINUITY_OP_DEADLINE,
            &mut clock,
        )?;
        expectation.observed_write_seq = obs.write_seq;
        Ok(Self {
            conn,
            expectation,
            observed_wall_ms: wall_after,
            terminated: false,
        })
    }

    pub fn activate_and_pin(&mut self) -> Result<IssuerStoreObservation> {
        self.check_active()
    }

    pub fn activate_and_pin_with_clock<F>(&mut self, clock: F) -> Result<IssuerStoreObservation>
    where
        F: FnMut() -> Result<u64>,
    {
        self.check_active_with_clock(clock)
    }

    pub fn check_active(&mut self) -> Result<IssuerStoreObservation> {
        self.check_active_with_clock(crate::server::now)
    }

    pub fn check_active_with_clock<F>(&mut self, clock: F) -> Result<IssuerStoreObservation>
    where
        F: FnMut() -> Result<u64>,
    {
        if self.terminated {
            return Err(LedgerError::Faulted);
        }
        match eval_continuity_with_clock(
            &mut self.conn,
            &self.expectation,
            "ACTIVE",
            self.observed_wall_ms,
            std::time::Instant::now(),
            CONTINUITY_OP_DEADLINE,
            clock,
        ) {
            Ok((obs, wall_after)) => {
                self.expectation.observed_write_seq =
                    self.expectation.observed_write_seq.max(obs.write_seq);
                self.observed_wall_ms = self.observed_wall_ms.max(wall_after);
                Ok(obs)
            }
            Err(err) => {
                self.terminated = true;
                Err(err)
            }
        }
    }

    pub fn observed_write_seq(&self) -> u64 {
        self.expectation.observed_write_seq
    }

    pub fn is_terminated(&self) -> bool {
        self.terminated
    }
}

/// Read-only continuity probe for Step 3 coordinator integration.
/// Never modifies Redis state, advances `meta.write_seq`, or repairs lost anchors.
pub fn coordinator_issuer_store_check(
    socket: &Path,
    expected: &IssuerStoreExpectation,
) -> Result<IssuerStoreObservation> {
    coordinator_issuer_store_check_with_clock(socket, expected, crate::server::now)
}

pub fn coordinator_issuer_store_check_with_clock<F>(
    socket: &Path,
    expected: &IssuerStoreExpectation,
    clock: F,
) -> Result<IssuerStoreObservation>
where
    F: FnMut() -> Result<u64>,
{
    valid_expectation(expected)?;
    let op_start = std::time::Instant::now();
    let mut conn = connect_unix(socket)?;
    let info = inspect_redis(&mut conn)?;
    if info.run_id != expected.redis_run_id {
        return Err(LedgerError::Storage);
    }
    eval_continuity_with_clock(
        &mut conn,
        expected,
        "ACTIVE",
        0,
        op_start,
        CONTINUITY_OP_DEADLINE,
        clock,
    )
    .map(|(obs, _)| obs)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixListener;

    #[test]
    fn connect_unix_enforces_0600_and_slot_cap() {
        let mut r = [0u8; 8];
        getrandom::fill(&mut r).unwrap();
        let dir = std::env::temp_dir().join(format!(
            "tf-conn-test-{}-{}",
            std::process::id(),
            protocol::hex(&r)
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();

        let bad_sock = dir.join("bad.sock");
        let _listener = UnixListener::bind(&bad_sock).unwrap();
        fs::set_permissions(&bad_sock, fs::Permissions::from_mode(0o660)).unwrap();
        assert!(matches!(
            connect_unix(&bad_sock),
            Err(LedgerError::UnsafePath)
        ));
        assert_eq!(IN_FLIGHT_CONNECTS.load(Ordering::SeqCst), 0);

        let good_sock = dir.join("good.sock");
        let listener2 = UnixListener::bind(&good_sock).unwrap();
        fs::set_permissions(&good_sock, fs::Permissions::from_mode(0o600)).unwrap();

        // Hold all MAX_IN_FLIGHT_CONNECTS slots and verify connect_unix refuses immediately without spawning.
        let prev = IN_FLIGHT_CONNECTS.swap(MAX_IN_FLIGHT_CONNECTS, Ordering::SeqCst);
        let started = std::time::Instant::now();
        let res = connect_unix(&good_sock);
        assert!(matches!(res, Err(LedgerError::Storage)));
        assert!(started.elapsed() < Duration::from_millis(50));
        IN_FLIGHT_CONNECTS.store(prev, Ordering::SeqCst);
        drop(listener2);
        let _ = fs::remove_dir_all(&dir);
    }

    fn read_resp_args(
        reader: &mut std::io::BufReader<std::os::unix::net::UnixStream>,
    ) -> Option<Vec<String>> {
        use std::io::BufRead;
        let mut line = String::new();
        if reader.read_line(&mut line).ok()? == 0 || !line.starts_with('*') {
            return None;
        }
        let n: usize = line[1..].trim().parse().ok()?;
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            line.clear();
            reader.read_line(&mut line).ok()?;
            let len: usize = line.strip_prefix('$')?.trim().parse().ok()?;
            let mut buf = vec![0u8; len + 2];
            std::io::Read::read_exact(reader, &mut buf).ok()?;
            out.push(String::from_utf8_lossy(&buf[..len]).into_owned());
        }
        Some(out)
    }

    fn resp_bulk(s: &str) -> Vec<u8> {
        format!("${}\r\n{}\r\n", s.len(), s).into_bytes()
    }

    fn resp_array(items: &[&str]) -> Vec<u8> {
        let mut out = format!("*{}\r\n", items.len()).into_bytes();
        for item in items {
            out.extend_from_slice(&resp_bulk(item));
        }
        out
    }

    #[test]
    fn map_fatal_catches_malformed_is_managed_state_and_allocation_replies() {
        use std::io::Write;
        use std::os::unix::net::UnixListener;

        let mut r = [0u8; 8];
        getrandom::fill(&mut r).unwrap();
        let dir = std::env::temp_dir().join(format!(
            "tf-malformed-resp-{}-{}",
            std::process::id(),
            protocol::hex(&r)
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();

        let fixture: Value =
            serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap();
        let mut policy: Policy =
            serde_json::from_value(fixture["messages"]["Policy"].clone()).unwrap();
        let now = crate::server::now().unwrap();
        policy.window_start_ms = now.saturating_sub(5000);
        policy.window_end_ms = now + 300_000;
        policy.quota_epoch_id = protocol::epoch_id(
            &policy.service_id,
            policy.window_start_ms,
            policy.window_end_ms,
        )
        .unwrap();

        let run_id = "ab".repeat(20);
        for case_idx in 0..3 {
            let sock = dir.join(format!("mock-{case_idx}.sock"));
            let state = dir.join(format!("state-{case_idx}"));
            let listener = UnixListener::bind(&sock).unwrap();
            fs::set_permissions(&sock, fs::Permissions::from_mode(0o600)).unwrap();
            let run_id_c = run_id.clone();
            let sock_str = sock.to_string_lossy().into_owned();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
                let mut eval_count = 0usize;
                while let Some(args) = read_resp_args(&mut reader) {
                    let cmd = args.first().map(String::as_str).unwrap_or("");
                    if cmd.eq_ignore_ascii_case("CLIENT") {
                        let _ = stream.write_all(b"+OK\r\n");
                    } else if cmd.eq_ignore_ascii_case("CONFIG") {
                        let _ = stream.write_all(&resp_array(&[
                            "appendonly",
                            "no",
                            "save",
                            "",
                            "maxmemory-policy",
                            "noeviction",
                            "maxmemory",
                            "33554432",
                            "port",
                            "0",
                            "unixsocket",
                            &sock_str,
                            "unixsocketperm",
                            "600",
                        ]));
                    } else if cmd.eq_ignore_ascii_case("INFO") {
                        let sub = args.get(1).map(String::as_str).unwrap_or("");
                        if sub == "replication" {
                            let _ = stream.write_all(&resp_bulk("role:master\r\n"));
                        } else {
                            let _ = stream.write_all(&resp_bulk(&format!(
                                "redis_version:7.4.12\r\nrun_id:{run_id_c}\r\n"
                            )));
                        }
                    } else if cmd.eq_ignore_ascii_case("EVAL") {
                        eval_count += 1;
                        if eval_count == 1 {
                            let _ = stream.write_all(&resp_array(&["OK_CREATED"]));
                        } else {
                            let payload: &[&str] = match case_idx {
                                0 => &["OK_AUTHORITY"],                  // missing element 1 for is_managed
                                1 => &["OK_STATE"], // missing element 1 for generation_state
                                _ => &["OK_LAST_NOW", "not-a-u64", "1"], // bad u64 for allocation
                            };
                            let _ = stream.write_all(&resp_array(payload));
                        }
                    } else if cmd.eq_ignore_ascii_case("HSET") {
                        let _ = stream.write_all(b":1\r\n");
                    } else {
                        break;
                    }
                }
            });

            let ledger = RedisLedger::create(&state, &policy, &sock, now).unwrap();
            match case_idx {
                0 => {
                    assert!(matches!(ledger.is_managed(), Err(LedgerError::Storage)));
                    assert!(matches!(ledger.is_managed(), Err(LedgerError::Faulted)));
                }
                1 => {
                    assert!(matches!(
                        ledger.generation_state(),
                        Err(LedgerError::Storage)
                    ));
                    assert!(matches!(
                        ledger.generation_state(),
                        Err(LedgerError::Faulted)
                    ));
                }
                _ => {
                    assert!(matches!(
                        ledger.allocation(&"aa".repeat(16)),
                        Err(LedgerError::Storage)
                    ));
                    assert!(matches!(
                        ledger.allocation(&"aa".repeat(16)),
                        Err(LedgerError::Faulted)
                    ));
                }
            }
            drop(ledger);
            let _ = server.join();
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn eval_continuity_rejects_expired_deadline_and_out_of_order_clock() {
        use std::io::Write;
        let mut r = [0u8; 8];
        getrandom::fill(&mut r).unwrap();
        let dir = std::env::temp_dir().join(format!(
            "tf-cont-deadline-{}-{}",
            std::process::id(),
            protocol::hex(&r)
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();

        let sock = dir.join("mock.sock");
        let listener = UnixListener::bind(&sock).unwrap();
        fs::set_permissions(&sock, fs::Permissions::from_mode(0o600)).unwrap();
        let fixture: Value =
            serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap();
        let mut policy: Policy =
            serde_json::from_value(fixture["messages"]["Policy"].clone()).unwrap();
        let now = crate::server::now().unwrap();
        policy.window_start_ms = now.saturating_sub(5000);
        policy.window_end_ms = now + 300_000;
        policy.quota_epoch_id = protocol::epoch_id(
            &policy.service_id,
            policy.window_start_ms,
            policy.window_end_ms,
        )
        .unwrap();

        let ws_s = policy.window_start_ms.to_string();
        let we_s = policy.window_end_ms.to_string();
        let store_last_s = (now + 50).to_string();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
            while let Some(args) = read_resp_args(&mut reader) {
                let cmd = args.first().map(String::as_str).unwrap_or("");
                if cmd.eq_ignore_ascii_case("CLIENT") {
                    let _ = stream.write_all(b"+OK\r\n");
                } else if cmd.eq_ignore_ascii_case("EVAL") {
                    std::thread::sleep(Duration::from_millis(40));
                    let _ = stream.write_all(&resp_array(&[
                        "OK_CONTINUOUS",
                        "5",
                        "0",
                        "0",
                        &store_last_s,
                        &ws_s,
                        &we_s,
                    ]));
                } else {
                    break;
                }
            }
        });

        let mut conn = connect_unix(&sock).unwrap();
        let expected = IssuerStoreExpectation {
            service_id: policy.service_id.clone(),
            redis_run_id: "ab".repeat(20),
            deployment_id: "11".repeat(16),
            store_lineage: "22".repeat(16),
            generation_id: policy.generation_id.clone(),
            policy_digest: protocol::policy_digest(&policy).unwrap(),
            coordinator_boot: "33".repeat(16),
            members_digest: "44".repeat(32),
            observed_write_seq: 1,
        };
        // Over-deadline response refuses cleanly instead of extending authorization.
        let mut step = 0u8;
        let res_deadline = eval_continuity_with_clock(
            &mut conn,
            &expected,
            "ACTIVE",
            now,
            std::time::Instant::now(),
            Duration::from_millis(10),
            || {
                step += 1;
                Ok(if step == 1 { now } else { now + 60 })
            },
        );
        assert!(matches!(res_deadline, Err(LedgerError::Storage)));

        // Within deadline + fresh wall_after >= store_last_now_ms (now+50) passes even though wall_before (now) < store_last_now_ms!
        let mut step2 = 0u8;
        let (obs, wall_after) = eval_continuity_with_clock(
            &mut conn,
            &expected,
            "ACTIVE",
            now,
            std::time::Instant::now(),
            Duration::from_millis(500),
            || {
                step2 += 1;
                Ok(if step2 == 1 { now } else { now + 55 })
            },
        )
        .unwrap();
        assert_eq!(obs.last_now_ms, now + 50);
        assert_eq!(wall_after, now + 55);

        drop(conn);
        let _ = server.join();
        let _ = fs::remove_dir_all(&dir);
    }
}

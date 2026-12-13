use crate::ledger::{
    Allocation, BackendDetails, IssuerStoreExpectation, IssuerStoreObservation, LedgerError,
    ReserveOutcome, Result, StorageBackendKind, StorageStatus, hex_id, random_id, safe_now,
};
use crate::storage;
use redis::{Client, Connection, ConnectionAddr, Value as RedisValue};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs::{self, File},
    path::{Path, PathBuf},
    time::Duration,
};
use tokenforge_protocol::{
    self as protocol, GrantAck, IssueRequest, IssueResponse, Policy, RegisterGrant,
};

const ANCHOR_FILE: &str = "issuer-redis-anchor.json";
const IO_TIMEOUT: Duration = Duration::from_millis(250);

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
        use std::os::unix::fs::FileTypeExt;
        let meta = fs::symlink_metadata(socket).map_err(|_| LedgerError::Storage)?;
        if meta.file_type().is_symlink() || !meta.file_type().is_socket() {
            return Err(LedgerError::UnsafePath);
        }
    }
    let path = socket.to_path_buf();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("issuer-redis-connect".into())
        .spawn(move || {
            let outcome = connect_once(&path);
            let _ = sender.send(outcome);
        })
        .map_err(|_| LedgerError::Storage)?;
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
        if crate::checkpoints::take_redis_phase3_fault() {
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
    conn: Connection,
    _owner: File,
    directory: PathBuf,
    parent: File,
    socket: PathBuf,
    pub(crate) policy: Policy,
    anchor: RedisAnchor,
    pub(crate) failed: bool,
    pub(crate) separated: bool,
}

impl RedisLedger {
    pub(crate) fn ownership_lease(&self) -> Result<File> {
        self._owner.try_clone().map_err(|_| LedgerError::Storage)
    }

    pub(crate) fn store_lineage(&self) -> &str {
        &self.anchor.store_lineage
    }

    pub(crate) fn write_seq(&mut self) -> Result<u64> {
        if self.failed {
            return Err(LedgerError::Faulted);
        }
        let pfx = prefix(&self.policy.service_id);
        let items = parse_reply(eval_array(
            &mut self.conn,
            LUA_ALLOCATION,
            &[
                &pfx,
                "last_now",
                &self.anchor.redis_run_id,
                &self.anchor.deployment_id,
                &self.anchor.store_lineage,
                &self.policy.generation_id,
            ],
        )?)?;
        let seq_s = value_string(items.get(2).ok_or(LedgerError::Storage)?)?;
        seq_s.parse::<u64>().map_err(|_| LedgerError::Storage)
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
            conn,
            _owner: owner,
            directory: directory.to_path_buf(),
            parent,
            socket: socket.to_path_buf(),
            policy: policy.clone(),
            anchor,
            failed: false,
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
            conn,
            _owner: owner,
            directory: directory.to_path_buf(),
            parent,
            socket: socket.to_path_buf(),
            policy: policy.clone(),
            anchor,
            failed: false,
            separated,
        })
    }

    pub(crate) fn offline_retire_faulted(
        directory: &Path,
        policy: &Policy,
        socket: &Path,
        now: u64,
    ) -> Result<()> {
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
        anchor.terminal_reason = Some(if redis_retired.is_ok() {
            "retired-faulted".into()
        } else {
            "retired-history-lost".into()
        });
        write_anchor(directory, &parent, &anchor)?;
        Ok(())
    }

    pub(crate) fn fault(&mut self) {
        self.fault_with_reason("storage-fault");
    }

    fn fault_with_reason(&mut self, reason: &str) {
        self.failed = true;
        self.anchor.terminal_faulted = true;
        self.anchor.terminal_reason = Some(reason.into());
        let _ = write_anchor(&self.directory, &self.parent, &self.anchor);
        let pfx = prefix(&self.policy.service_id);
        let _ = redis::cmd("HSET")
            .arg(format!("{pfx}:meta"))
            .arg("faulted")
            .arg("1")
            .query::<RedisValue>(&mut self.conn);
    }

    fn check_ready(&mut self, now: u64) -> Result<()> {
        if self.failed || self.anchor.terminal_faulted {
            self.failed = true;
            return Err(LedgerError::Faulted);
        }
        if safe_now(now).is_err() {
            self.fault_with_reason("unsafe-clock");
            return Err(LedgerError::UnsafeClock);
        }
        Ok(())
    }

    fn map_fatal<T>(&mut self, outcome: Result<T>) -> Result<T> {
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

    fn run_eval(&mut self, script: &str, args: &[&str]) -> Result<Vec<RedisValue>> {
        let items = eval_array(&mut self.conn, script, args);
        let parsed = items.and_then(parse_reply);
        self.map_fatal(parsed)
    }

    pub(crate) fn register(&mut self, request: &RegisterGrant, now: u64) -> Result<GrantAck> {
        protocol::validate_registration(request, &self.policy)?;
        self.check_ready(now)?;
        let d = &request.descriptor;
        if d.quota_epoch_id != protocol::quota_epoch(&self.policy, now)? {
            return Err(LedgerError::Denied);
        }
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
        let ack_json =
            String::from_utf8(protocol::encode(&new_ack)?).map_err(|_| LedgerError::Storage)?;
        let (ep_start, ep_end) = protocol::quota_bounds(&self.policy, now)?;
        let ep_start_s = ep_start.to_string();
        let ep_end_s = ep_end.to_string();
        let quota_s = self.policy.quota.to_string();
        let count_s = d.batch_count.to_string();
        let expires_s = expires_ms.to_string();
        let now_s = now.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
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
            ],
        )?;
        let ack_raw = value_string(items.get(1).ok_or(LedgerError::Storage)?)?;
        let ack = match protocol::decode::<GrantAck>(ack_raw.as_bytes()) {
            Ok(a) => a,
            Err(_) => {
                self.fault_with_reason("storage-fault");
                return Err(LedgerError::Storage);
            }
        };
        if protocol::validate_ack(&ack, d, &self.policy).is_err() {
            self.fault_with_reason("storage-fault");
            return Err(LedgerError::Storage);
        }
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
        if outcome == ReserveOutcome::Reserved {
            crate::checkpoints::reach(crate::checkpoints::Point::ReservationCommitted, 0, None)?;
        }
        match cached {
            None => Ok(None),
            Some(wire) => {
                let parsed = (|| -> Result<IssueResponse> {
                    let resp = protocol::decode::<IssueResponse>(wire.as_bytes())
                        .map_err(|_| LedgerError::Storage)?;
                    protocol::validate_issue_response(&resp, request, &self.policy)
                        .map_err(|_| LedgerError::Storage)?;
                    Ok(resp)
                })();
                if parsed.is_err() {
                    self.fault_with_reason("storage-fault");
                }
                Ok(Some(parsed?))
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
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
        let svc = self.policy.service_id.clone();
        let gen_id = self.policy.generation_id.clone();
        let inj = inject_flag();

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
        let code = value_string(&items[0])?;
        match code.as_str() {
            "OK_RESERVED" => {
                crate::checkpoints::reach(
                    crate::checkpoints::Point::BeforeReservationCommit,
                    0,
                    None,
                )?;
                Ok((ReserveOutcome::Reserved, None))
            }
            "OK_PENDING" => Ok((ReserveOutcome::Pending, None)),
            "OK_COMPLETED" => {
                let wire = value_string(items.get(1).ok_or(LedgerError::Storage)?)?;
                Ok((ReserveOutcome::Pending, Some(wire)))
            }
            _ => {
                self.fault_with_reason("storage-fault");
                Err(LedgerError::Storage)
            }
        }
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
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
        let gen_id = self.policy.generation_id.clone();
        let inj = inject_flag();

        crate::checkpoints::reach(crate::checkpoints::Point::BeforeResponseCommit, 0, None)?;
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
            self.fault_with_reason("storage-fault");
            return Err(error);
        }
        Ok(())
    }

    pub(crate) fn enable_separated(&mut self) -> Result<()> {
        let now_val = server_wall_or_last(&mut self.conn, &self.policy, &self.anchor)?;
        self.check_ready(now_val)?;
        let now_s = now_val.to_string();
        let pfx = prefix(&self.policy.service_id);
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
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
        let mut next_anchor = self.anchor.clone();
        next_anchor.separated = true;
        write_anchor(&self.directory, &self.parent, &next_anchor)?;
        self.anchor = next_anchor;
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
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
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
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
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
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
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
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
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
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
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
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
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
        let next_json =
            String::from_utf8(protocol::encode(next)?).map_err(|_| LedgerError::Storage)?;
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
        let run_id = self.anchor.redis_run_id.clone();
        let dep_id = self.anchor.deployment_id.clone();
        let lineage = self.anchor.store_lineage.clone();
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

        let mut next_anchor = self.anchor.clone();
        next_anchor.current_generation = next.generation_id.clone();
        next_anchor.policy_digest = next_digest;
        next_anchor.window_end_ms = next.window_end_ms;
        next_anchor.last_known_epoch_end_ms = last_epoch_end(next)?;
        write_anchor(&self.directory, &self.parent, &next_anchor)?;
        self.anchor = next_anchor;
        self.policy = next.clone();
        Ok(())
    }

    fn query(&self, mode: &str, extra: &[&str]) -> Result<Vec<RedisValue>> {
        if self.failed || self.anchor.terminal_faulted {
            return Err(LedgerError::Faulted);
        }
        // Obtain a short-lived interior-mutable clone via reconnect or mutex-free self?
        // Ledger read methods take `&self`; open a bounded read-only connection on self.socket.
        let mut conn = connect_unix(&self.socket)?;
        let pfx = prefix(&self.policy.service_id);
        let mut args = vec![
            pfx.as_str(),
            mode,
            self.anchor.redis_run_id.as_str(),
            self.anchor.deployment_id.as_str(),
            self.anchor.store_lineage.as_str(),
            self.policy.generation_id.as_str(),
        ];
        args.extend_from_slice(extra);
        let items = eval_array(&mut conn, LUA_ALLOCATION, &args)?;
        parse_reply(items)
    }

    pub(crate) fn is_managed(&self) -> Result<bool> {
        let items = self.query("authority", &[])?;
        Ok(value_string(items.get(1).ok_or(LedgerError::Storage)?)? == "1")
    }

    pub(crate) fn fence_complete(&self) -> Result<bool> {
        let state = self.generation_state()?;
        let items = self.query("authority", &[])?;
        let exists = value_string(items.get(1).ok_or(LedgerError::Storage)?)? == "1";
        let fenced = value_string(items.get(2).ok_or(LedgerError::Storage)?)? == "1";
        Ok(exists && state == "RETIRED" && fenced)
    }

    pub(crate) fn generation_state(&self) -> Result<String> {
        let items = self.query("state", &[])?;
        value_string(items.get(1).ok_or(LedgerError::Storage)?)
    }

    pub(crate) fn coordinator_binding(&self) -> Result<Option<(String, String)>> {
        if !self.separated {
            return Err(LedgerError::PolicyMismatch);
        }
        let items = self.query("authority", &[])?;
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
    }

    pub(crate) fn check_generation_keys(&self, context: &[u8], nonce: &[u8]) -> Result<()> {
        valid_holder_keys(context, nonce)?;
        let items = self.query("authority", &[])?;
        if value_string(items.get(1).ok_or(LedgerError::Storage)?)? != "1" {
            return Err(LedgerError::PolicyMismatch);
        }
        let ctx = value_string(items.get(5).ok_or(LedgerError::Storage)?)?;
        let non = value_string(items.get(6).ok_or(LedgerError::Storage)?)?;
        let key_id = value_string(items.get(7).ok_or(LedgerError::Storage)?)?;
        if ctx == protocol::hash(context)
            && non == protocol::hash(nonce)
            && key_id == self.policy.issuer_key_id
        {
            Ok(())
        } else {
            Err(LedgerError::PolicyMismatch)
        }
    }

    pub(crate) fn allocation(&self, principal: &str) -> Result<Allocation> {
        let items = self.query("last_now", &[])?;
        let last: u64 = value_string(items.get(1).ok_or(LedgerError::Storage)?)?
            .parse()
            .map_err(|_| LedgerError::Storage)?;
        self.allocation_at(principal, last)
    }

    pub(crate) fn allocation_at(&self, principal: &str, now: u64) -> Result<Allocation> {
        if self.failed || self.anchor.terminal_faulted {
            return Err(LedgerError::Faulted);
        }
        if !hex_id(principal) {
            return Err(LedgerError::InvalidInput);
        }
        safe_now(now)?;
        let epoch = protocol::quota_epoch(&self.policy, now)?;
        let now_s = now.to_string();
        let items = self.query("allocation_at", &[&epoch, principal, &now_s])?;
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
    }

    pub(crate) fn status(&self) -> Result<StorageStatus> {
        if self.failed || self.anchor.terminal_faulted {
            return Err(LedgerError::Faulted);
        }
        let mut conn = connect_unix(&self.socket)?;
        let info = inspect_redis(&mut conn)?;
        if info.run_id != self.anchor.redis_run_id {
            return Err(LedgerError::Storage);
        }
        let items = self.query("status", &[])?;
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
        Ok(StorageStatus {
            backend: StorageBackendKind::Redis,
            details: BackendDetails::Redis {
                redis_version: info.version,
                redis_run_id: info.run_id,
                store_lineage: self.anchor.store_lineage.clone(),
                write_seq,
                noeviction: true,
                memory_only: true,
            },
            grants,
            reservations,
            retired: state == "RETIRED",
        })
    }
}

fn server_wall_or_last(
    conn: &mut Connection,
    policy: &Policy,
    anchor: &RedisAnchor,
) -> Result<u64> {
    let pfx = prefix(&policy.service_id);
    let items = parse_reply(eval_array(
        conn,
        LUA_ALLOCATION,
        &[
            &pfx,
            "last_now",
            &anchor.redis_run_id,
            &anchor.deployment_id,
            &anchor.store_lineage,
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

/// Read-only continuity probe for Step 3 coordinator integration.
/// Never modifies Redis state, advances `meta.write_seq`, or repairs lost anchors.
pub fn coordinator_issuer_store_check(
    socket: &Path,
    expected: &IssuerStoreExpectation,
) -> Result<IssuerStoreObservation> {
    if !is_hex40(&expected.redis_run_id)
        || !hex_id(&expected.deployment_id)
        || !hex_id(&expected.store_lineage)
        || !hex_id(&expected.generation_id)
        || !is_hex64(&expected.policy_digest)
        || !hex_id(&expected.coordinator_boot)
        || !is_hex64(&expected.members_digest)
        || expected.observed_write_seq < 1
        || safe_now(expected.host_wall_ms).is_err()
    {
        return Err(LedgerError::InvalidInput);
    }
    let mut conn = connect_unix(socket)?;
    let info = inspect_redis(&mut conn)?;
    if info.run_id != expected.redis_run_id {
        return Err(LedgerError::Storage);
    }
    let pfx = prefix(&expected.service_id);
    let min_seq_s = expected.observed_write_seq.to_string();
    let wall_s = expected.host_wall_ms.to_string();
    let items = parse_reply(eval_array(
        &mut conn,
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
            &wall_s,
        ],
    )?)?;
    let write_seq: u64 = value_string(items.get(1).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)?;
    let grants: u64 = value_string(items.get(2).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)?;
    let operations: u64 = value_string(items.get(3).ok_or(LedgerError::Storage)?)?
        .parse()
        .map_err(|_| LedgerError::Storage)?;
    Ok(IssuerStoreObservation {
        redis_run_id: info.run_id,
        store_lineage: expected.store_lineage.clone(),
        write_seq,
        grants,
        operations,
    })
}

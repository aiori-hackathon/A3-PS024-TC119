use crate::{GatewayError, Result};
use redis::{Client, Connection, ConnectionAddr};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokenforge_protocol::{self as p, Policy};

pub fn namespace(policy: &Policy) -> String {
    format!("tf:holder:component:{}", policy.service_id)
}
pub fn managed_namespace(policy: &Policy) -> String {
    format!(
        "tf:holder:product:{}:{}",
        policy.service_id, policy.generation_id
    )
}
/// Private supervisor boundary only. No overwrite, reset or existing guard reuse.
pub fn stage_managed(socket: &Path, policy: &Policy) -> Result<()> {
    p::validate_policy(policy)?;
    let mut connection = connect(socket)?;
    let incarnation = run_id(&mut connection)?;
    let result: i64 = redis::cmd("EVAL").arg("if redis.call('EXISTS',KEYS[1])~=0 then return 0 end; redis.call('HSET',KEYS[1],'phase','STAGED','run_id',ARGV[1],'generation',ARGV[2],'policy',ARGV[3],'start',ARGV[4],'end',ARGV[5],'last_now','0'); return 1")
        .arg(1).arg(format!("{}:guard", managed_namespace(policy))).arg(incarnation).arg(&policy.generation_id).arg(p::policy_digest(policy)?).arg(policy.window_start_ms).arg(policy.window_end_ms).query(&mut connection).map_err(|_|GatewayError::Uncertain)?;
    if result == 1 {
        Ok(())
    } else {
        Err(GatewayError::Uncertain)
    }
}
pub fn connect(socket: &Path) -> Result<Connection> {
    if !socket.is_absolute() {
        return Err(GatewayError::Configuration);
    }
    // redis-rs bounds handshake I/O but its UnixStream::connect can block before
    // that timer applies. One startup attempt is isolated behind a caller-side
    // deadline. It never mutates a guard; a late connection is simply dropped.
    // Runtime claims reuse the resulting connection and never spawn/reconnect.
    let socket = socket.to_path_buf();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("redis-connect".into())
        .spawn(move || {
            let result = connect_once(&socket);
            let _ = sender.send(result);
        })
        .map_err(|_| GatewayError::Uncertain)?;
    receiver
        .recv_timeout(Duration::from_millis(250))
        .map_err(|_| GatewayError::Uncertain)?
}
fn connect_once(socket: &Path) -> Result<Connection> {
    let client = Client::open(ConnectionAddr::Unix(socket.into()))
        .map_err(|_| GatewayError::Configuration)?;
    let connection = client
        .get_connection_with_timeout(Duration::from_millis(250))
        .map_err(|_| GatewayError::Uncertain)?;
    connection
        .set_read_timeout(Some(Duration::from_millis(250)))
        .map_err(|_| GatewayError::Uncertain)?;
    connection
        .set_write_timeout(Some(Duration::from_millis(250)))
        .map_err(|_| GatewayError::Uncertain)?;
    Ok(connection)
}
pub fn run_id(connection: &mut Connection) -> Result<String> {
    let info: String = redis::cmd("INFO")
        .arg("server")
        .query(connection)
        .map_err(|_| GatewayError::Uncertain)?;
    let id = info
        .lines()
        .find_map(|line| line.strip_prefix("run_id:"))
        .ok_or(GatewayError::Uncertain)?;
    if id.len() != 40
        || !id
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return Err(GatewayError::Uncertain);
    }
    Ok(id.into())
}
pub struct Replay {
    connection: Mutex<Connection>,
    closed: AtomicBool,
    owner: String,
    run_id: String,
    policy: Policy,
    digest: String,
    prefix: String,
    managed: bool,
    member: Option<Member>,
}
struct Member {
    slot: String,
    coordinator: std::sync::OnceLock<String>,
}
impl Replay {
    /// Attach only to an independently staged, unused guard. No guard creation,
    /// reconnection, replica selection, retries or gateway restart continuation.
    pub fn attach(socket: &Path, policy: &Policy, now: u64) -> Result<Self> {
        Self::attach_mode(socket, policy, now, false)
    }
    pub(crate) fn attach_mode(
        socket: &Path,
        policy: &Policy,
        now: u64,
        managed: bool,
    ) -> Result<Self> {
        p::validate_policy(policy)?;
        let mut connection = connect(socket)?;
        let config: HashMap<String, String> = redis::cmd("CONFIG")
            .arg("GET")
            .arg(&["appendonly", "save", "maxmemory-policy", "maxmemory"])
            .query(&mut connection)
            .map_err(|_| GatewayError::Uncertain)?;
        if config.get("appendonly").map(String::as_str) != Some("no")
            || config.get("save").map(String::as_str) != Some("")
            || config.get("maxmemory-policy").map(String::as_str) != Some("noeviction")
            || !config
                .get("maxmemory")
                .is_some_and(|s| s.parse::<u64>().is_ok_and(|n| n > 0))
        {
            return Err(GatewayError::Configuration);
        }
        let role: String = redis::cmd("INFO")
            .arg("replication")
            .query(&mut connection)
            .map_err(|_| GatewayError::Uncertain)?;
        if !role.lines().any(|line| line == "role:master") {
            return Err(GatewayError::Configuration);
        }
        let mut owner = [0; 16];
        getrandom::fill(&mut owner).map_err(|_| GatewayError::Uncertain)?;
        let replay = Self {
            run_id: run_id(&mut connection)?,
            connection: Mutex::new(connection),
            closed: AtomicBool::new(false),
            owner: p::hex(&owner),
            digest: p::policy_digest(policy)?,
            prefix: if managed {
                managed_namespace(policy)
            } else {
                namespace(policy)
            },
            managed,
            policy: policy.clone(),
            member: None,
        };
        replay.command(
            "attach",
            None,
            now,
            policy.window_end_ms,
            now.saturating_add(2000),
            Instant::now() + Duration::from_secs(2),
        )?;
        Ok(replay)
    }
    /// A member does not create or attach a guard. Fixed membership is staged
    /// later by the private coordinator, before any local authority is granted.
    pub(crate) fn separated(
        socket: &Path,
        policy: &Policy,
        slot: &str,
        boot: &str,
    ) -> Result<Self> {
        p::validate_policy(policy)?;
        if !["a", "b"].contains(&slot)
            || boot.len() != 32
            || !boot
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        {
            return Err(GatewayError::Configuration);
        }
        let mut connection = connect(socket)?;
        validate_primary(&mut connection)?;
        Ok(Self {
            run_id: run_id(&mut connection)?,
            connection: Mutex::new(connection),
            closed: AtomicBool::new(false),
            owner: boot.into(),
            policy: policy.clone(),
            digest: p::policy_digest(policy)?,
            prefix: separated_namespace(policy),
            managed: false,
            member: Some(Member {
                slot: slot.into(),
                coordinator: std::sync::OnceLock::new(),
            }),
        })
    }
    pub(crate) fn bind_coordinator(&self, boot: &str) -> Result<()> {
        self.member
            .as_ref()
            .ok_or(GatewayError::Configuration)?
            .coordinator
            .set(boot.into())
            .map_err(|_| GatewayError::Uncertain)
    }
    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
    }
    pub(crate) fn lifecycle(&self, mode: &str, now: u64) -> Result<()> {
        if !self.managed || !["activate", "renew"].contains(&mode) {
            return Err(GatewayError::Configuration);
        }
        self.command(
            mode,
            None,
            now,
            self.policy.window_end_ms,
            now.saturating_add(2000),
            Instant::now() + Duration::from_secs(2),
        )
    }
    pub(crate) fn check(&self, now: u64, deadline: Instant) -> Result<()> {
        self.command(
            "check",
            None,
            now,
            self.policy.window_end_ms,
            now.saturating_add(2000),
            deadline,
        )
    }
    pub(crate) fn claim(
        &self,
        spend: &str,
        now: u64,
        nonce_expiry: u64,
        wall_deadline: u64,
        deadline: Instant,
    ) -> Result<()> {
        self.command(
            "claim",
            Some(spend),
            now,
            nonce_expiry,
            wall_deadline,
            deadline,
        )
    }
    fn command(
        &self,
        mode: &str,
        spend: Option<&str>,
        now: u64,
        nonce_expiry: u64,
        wall_deadline: u64,
        deadline: Instant,
    ) -> Result<()> {
        if self.is_closed() || Instant::now() >= deadline {
            self.close();
            return Err(GatewayError::Uncertain);
        }
        let mut fault_label = "redis-lock";
        let result = (|| {
            let mut connection = self
                .connection
                .lock()
                .map_err(|_| GatewayError::Uncertain)?;
            if self.is_closed() || Instant::now() >= deadline {
                fault_label = "redis-before-send-deadline";
                return Err(GatewayError::Uncertain);
            }
            fault_label = "redis-io";
            let outcome: i64 = redis::cmd("EVAL")
                .arg(if self.member.is_some() {
                    include_str!("separated-claim.lua")
                } else {
                    include_str!("claim.lua")
                })
                .arg(2)
                .arg(format!("{}:guard", self.prefix))
                .arg(format!(
                    "{}:spent:{}:{}",
                    self.prefix,
                    self.policy.generation_id,
                    spend.unwrap_or("unused")
                ))
                .arg(mode)
                .arg(&self.owner)
                .arg(&self.policy.generation_id)
                .arg(&self.digest)
                .arg(&self.run_id)
                .arg(self.policy.window_start_ms)
                .arg(self.policy.window_end_ms)
                .arg(now)
                .arg(nonce_expiry)
                .arg(wall_deadline)
                .arg(if self.managed { "managed" } else { "component" })
                .arg(
                    self.member
                        .as_ref()
                        .and_then(|m| m.coordinator.get())
                        .map(String::as_str)
                        .unwrap_or(""),
                )
                .arg(self.member.as_ref().map(|m| m.slot.as_str()).unwrap_or(""))
                .query(&mut *connection)
                .map_err(|_| GatewayError::Uncertain)?;
            if Instant::now() >= deadline || self.is_closed() {
                fault_label = "redis-after-reply-deadline";
                return Err(GatewayError::Uncertain);
            }
            fault_label = "redis-guard-refused";
            match outcome {
                1 => Ok(()),
                0 => Err(GatewayError::Spent),
                -2 => Err(GatewayError::Expired),
                _ => Err(GatewayError::Uncertain),
            }
        })();
        if matches!(result, Err(GatewayError::Uncertain)) {
            let was_open = !self.is_closed();
            self.close();
            if was_open {
                crate::fault(fault_label);
            }
        }
        result
    }
}

pub fn separated_namespace(policy: &Policy) -> String {
    format!(
        "tf:holder:separated:{}:{}",
        policy.service_id, policy.generation_id
    )
}
pub fn validate_primary(connection: &mut Connection) -> Result<()> {
    let config: HashMap<String, String> = redis::cmd("CONFIG")
        .arg("GET")
        .arg(&["appendonly", "save", "maxmemory-policy", "maxmemory"])
        .query(connection)
        .map_err(|_| GatewayError::Uncertain)?;
    let info: String = redis::cmd("INFO")
        .arg("replication")
        .query(connection)
        .map_err(|_| GatewayError::Uncertain)?;
    if config.get("appendonly").map(String::as_str) != Some("no")
        || config.get("save").map(String::as_str) != Some("")
        || config.get("maxmemory-policy").map(String::as_str) != Some("noeviction")
        || !config
            .get("maxmemory")
            .is_some_and(|v| v.parse::<u64>().is_ok_and(|n| n > 0))
        || !info.lines().any(|s| s == "role:master")
    {
        return Err(GatewayError::Configuration);
    }
    Ok(())
}

//! Private same-host fixed-membership runtime. No public control routes.
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::{BufRead, Read, Write},
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
        net::{UnixListener, UnixStream},
    },
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokenforge_gateway::{Gateway, replay};
use tokenforge_issuer::{
    CoordinatorIssuerStoreObserver, FaultedRetireOutcome, Issuer, StorageConfig,
    pinned_redis_store_identity,
};
use tokenforge_protocol::{self as p, Policy, runtime::Authority};

type Result<T> = std::result::Result<T, &'static str>;
fn version() -> &'static str {
    static SPEC: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    SPEC.get_or_init(|| {
        serde_json::from_str(include_str!("../../../contracts/lifecycle-2g.json"))
            .expect("private contract")
    })["version"]
        .as_str()
        .expect("private version")
}
const HORIZON: Duration = Duration::from_millis(1500);
fn id() -> Result<String> {
    let mut b = [0; 16];
    getrandom::fill(&mut b).map_err(|_| "entropy")?;
    Ok(p::hex(&b))
}
fn require(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err("private-control-refused")
    }
}
fn contract<T>(r: p::Result<T>) -> Result<T> {
    r.map_err(|_| "contract")
}
fn issuer<T>(r: tokenforge_issuer::Result<T>) -> Result<T> {
    r.map_err(|_| "issuer")
}
fn gateway<T>(r: tokenforge_gateway::Result<T>) -> Result<T> {
    r.map_err(|_| "gateway")
}
fn wall() -> Result<u64> {
    gateway(tokenforge_gateway::now())
}
fn policy() -> Result<Policy> {
    let bytes = fs::read("/config/policy.json").map_err(|_| "policy")?;
    require(bytes.len() <= 65536)?;
    let v = contract(p::decode(&bytes))?;
    contract(p::validate_policy(&v))?;
    Ok(v)
}
fn directory(path: &Path) -> Result<()> {
    let m = fs::symlink_metadata(path).map_err(|_| "directory")?;
    require(
        path.is_absolute()
            && fs::canonicalize(path).map_err(|_| "directory")? == path
            && m.is_dir()
            && m.mode() & 0o777 == 0o700
            && m.uid() == fs::metadata("/proc/self").map_err(|_| "owner")?.uid(),
    )
}
fn ownership(directory_path: &Path, create: bool) -> Result<std::fs::File> {
    directory(directory_path)?;
    let path = directory_path.join("owner.lock");
    let file = if create {
        match OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
        {
            Ok(f) => {
                f.sync_all().map_err(|_| "owner-sync")?;
                std::fs::File::open(directory_path)
                    .and_then(|d| d.sync_all())
                    .map_err(|_| "owner-sync")?;
                f
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => OpenOptions::new()
                .read(true)
                .write(true)
                .open(&path)
                .map_err(|_| "owner-open")?,
            Err(_) => return Err("owner-create"),
        }
    } else {
        OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .map_err(|_| "owner-missing")?
    };
    let disk = fs::symlink_metadata(&path).map_err(|_| "owner-meta")?;
    let meta = file.metadata().map_err(|_| "owner-meta")?;
    require(
        disk.is_file()
            && !disk.file_type().is_symlink()
            && disk.ino() == meta.ino()
            && disk.dev() == meta.dev()
            && meta.nlink() == 1
            && meta.mode() & 0o777 == 0o600
            && meta.uid() == fs::metadata(directory_path).map_err(|_| "owner-uid")?.uid(),
    )?;
    file.try_lock().map_err(|_| "owner-busy")?;
    Ok(file)
}
fn parse(bytes: &[u8]) -> Result<Value> {
    require(bytes.len() <= 65536)?;
    let v: Value = serde_json::from_slice(bytes).map_err(|_| "json")?;
    require(contract(p::canonical(&v))? == bytes)?;
    Ok(v)
}
fn keys(v: &Value, names: &[&str]) -> Result<()> {
    require(
        v.as_object()
            .is_some_and(|m| m.len() == names.len() && names.iter().all(|k| m.contains_key(*k))),
    )
}
fn hex_id(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn text<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or("field")
}
fn write_frame(stream: &mut UnixStream, value: &Value) -> Result<()> {
    let b = contract(p::canonical(value))?;
    stream.write_all(&b).map_err(|_| "write")?;
    stream
        .shutdown(std::net::Shutdown::Write)
        .map_err(|_| "shutdown")
}
#[cfg(test)]
fn read_frame(stream: &mut UnixStream) -> Result<Value> {
    let mut bytes = Vec::new();
    stream
        .take(65537)
        .read_to_end(&mut bytes)
        .map_err(|_| "read")?;
    parse(&bytes)
}

static RPC_WORKERS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static COORDINATOR_OWNER: std::sync::OnceLock<std::sync::Weak<fs::File>> =
    std::sync::OnceLock::new();
struct RpcSlot;
impl Drop for RpcSlot {
    fn drop(&mut self) {
        RPC_WORKERS.fetch_sub(1, Ordering::SeqCst);
    }
}
fn bounded<T: Send + 'static>(
    timeout: Duration,
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    bounded_owned(
        timeout,
        COORDINATOR_OWNER.get().and_then(std::sync::Weak::upgrade),
        work,
    )
}
fn bounded_owned<T: Send + 'static>(
    timeout: Duration,
    owner: Option<Arc<fs::File>>,
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    RPC_WORKERS
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| {
            if n < 8 { Some(n + 1) } else { None }
        })
        .map_err(|_| "rpc-capacity")?;
    let slot = RpcSlot;
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("private-rpc".into())
        .spawn(move || {
            let _slot = slot;
            let _owner = owner;
            let _ = send.send(work());
        })
        .map_err(|_| "rpc-worker")?;
    receive.recv_timeout(timeout).map_err(|_| "rpc-deadline")?
}
fn remaining(deadline: Instant) -> Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or("rpc-deadline")
}
fn read_until(stream: &mut UnixStream, deadline: Instant) -> Result<Value> {
    let mut bytes = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        stream
            .set_read_timeout(Some(remaining(deadline)?))
            .map_err(|_| "timeout")?;
        let n = stream.read(&mut chunk).map_err(|_| "read")?;
        remaining(deadline)?;
        if n == 0 {
            return parse(&bytes);
        }
        bytes.extend_from_slice(&chunk[..n]);
        require(bytes.len() <= 65536)?;
    }
}
fn exchange_until(
    deadline: Instant,
    q: &Value,
    connect: impl FnOnce() -> Result<UnixStream>,
) -> Result<Value> {
    let mut stream = connect()?;
    remaining(deadline)?;
    let bytes = contract(p::canonical(q))?;
    let mut sent = 0;
    while sent < bytes.len() {
        stream
            .set_write_timeout(Some(remaining(deadline)?))
            .map_err(|_| "timeout")?;
        let n = stream.write(&bytes[sent..]).map_err(|_| "write")?;
        require(n > 0)?;
        sent += n;
    }
    remaining(deadline)?;
    stream
        .shutdown(std::net::Shutdown::Write)
        .map_err(|_| "shutdown")?;
    read_until(&mut stream, deadline)
}
struct Challenge {
    id: String,
    sequence: u64,
    expiry: Instant,
}
#[derive(Default)]
struct Grants {
    sequence: u64,
    pending: Option<Challenge>,
}
impl Grants {
    fn issue(&mut self) -> Result<(String, u64)> {
        self.sequence = self.sequence.checked_add(1).ok_or("sequence")?;
        let nonce = id()?;
        self.pending = Some(Challenge {
            id: nonce.clone(),
            sequence: self.sequence,
            expiry: Instant::now() + HORIZON,
        });
        Ok((nonce, self.sequence))
    }
    fn install(&mut self, nonce: &str, sequence: u64, authority: &Authority) -> Result<u64> {
        let pending = self.pending.take().ok_or("missing-challenge")?;
        require(
            pending.id == nonce && pending.sequence == sequence && Instant::now() < pending.expiry,
        )?;
        require(if authority.was_started() {
            authority.renew_until(pending.expiry)
        } else {
            authority.activate_until(pending.expiry)
        })?;
        Ok(pending
            .expiry
            .saturating_duration_since(Instant::now())
            .as_millis() as u64)
    }
}
struct Role {
    name: String,
    boot: String,
    policy: Policy,
    digest: String,
    authority: Arc<Authority>,
    issuer: Option<Arc<Mutex<Issuer>>>,
    gateway: Option<Arc<Gateway>>,
    coordinator: Option<String>,
    members: Option<String>,
    grants: Grants,
    can_issue: bool,
    durable_state: String,
}
impl Role {
    fn reply(
        &self,
        q: &Value,
        state: &str,
        challenge: Option<(String, u64)>,
        remaining: u64,
    ) -> Value {
        json!({"version":version(),"action":q["action"],"operation":q["operation"],"generation":self.policy.generation_id,
            "policy":self.digest,"target":self.name,"boot":self.boot,"coordinator":self.coordinator,
            "state":state,"challenge":challenge.as_ref().map(|c|c.0.clone()),"sequence":challenge.map(|c|c.1).unwrap_or(0),
            "remaining_ms":remaining,"active_work":self.authority.observation().map(|v|v.active_work)})
    }
    fn handle(&mut self, q: &Value) -> Result<Value> {
        keys(
            q,
            &[
                "version",
                "action",
                "operation",
                "generation",
                "policy",
                "target",
                "boot",
                "coordinator",
                "sequence",
                "challenge",
                "members",
            ],
        )?;
        require(
            q["version"] == version()
                && q["generation"] == self.policy.generation_id
                && q["policy"] == self.digest
                && q["target"] == self.name,
        )?;
        require(hex_id(text(q, "operation")?, 32))?;
        let action = text(q, "action")?;
        let state = if self.issuer.is_some() {
            self.durable_state.clone()
        } else if self.authority.ready() {
            "ACTIVE".into()
        } else if self.authority.was_started() {
            "CLOSED".into()
        } else {
            "STAGED".into()
        };
        if action == "hello" {
            return Ok(self.reply(q, &state, None, 0));
        }
        require(q["boot"] == self.boot)?;
        let coordinator = text(q, "coordinator")?;
        if action == "enroll" {
            require(self.coordinator.is_none())?;
            let members = text(q, "members")?;
            require(hex_id(coordinator, 32) && hex_id(members, 64))?;
            if let Some(i) = &self.issuer {
                let binding = issuer(
                    i.lock()
                        .map_err(|_| "lock")?
                        .ledger_mut()
                        .coordinator_binding(),
                )?;
                match state.as_str() {
                    "STAGED" => require(binding.is_none())?,
                    "ACTIVE" => require(binding == Some((coordinator.into(), members.into())))?,
                    _ => return Err("retired"),
                }
                self.can_issue = state == "ACTIVE";
            }
            if let Some(g) = &self.gateway {
                gateway(g.bind_coordinator(coordinator))?;
            }
            self.coordinator = Some(coordinator.into());
            self.members = Some(members.into());
            return Ok(self.reply(q, &state, None, 0));
        }
        require(
            self.coordinator.as_deref() == Some(coordinator)
                && q["members"] == self.members.as_deref().unwrap_or(""),
        )?;
        match action {
            "challenge" => {
                let c = self.grants.issue()?;
                Ok(self.reply(q, &state, Some(c), 0))
            }
            "grant" => {
                require(self.issuer.is_none() || self.can_issue)?;
                let remaining = self.grants.install(
                    text(q, "challenge")?,
                    q["sequence"].as_u64().ok_or("sequence")?,
                    &self.authority,
                )?;
                Ok(self.reply(q, "ACTIVE", None, remaining))
            }
            "activate" => {
                let i = self.issuer.as_ref().ok_or("issuer-only")?;
                issuer(
                    i.lock()
                        .map_err(|_| "lock")?
                        .ledger_mut()
                        .activate_separated(
                            coordinator,
                            self.members.as_deref().ok_or("members")?,
                            wall()?,
                        ),
                )?;
                self.can_issue = true;
                self.durable_state = "ACTIVE".into();
                Ok(self.reply(q, "ACTIVE", None, 0))
            }
            "close" | "finish" => {
                self.authority.close();
                if let Some(g) = &self.gateway {
                    g.close();
                }
                require(self.authority.drain(Duration::from_secs(5)))?;
                if let Some(i) = &self.issuer {
                    let mut i = i.lock().map_err(|_| "lock")?;
                    if issuer(i.ledger_mut().generation_state())? != "RETIRED" {
                        issuer(i.ledger_mut().begin_revoke(wall()?))?;
                        self.durable_state = "REVOKING".into();
                        if action == "finish" {
                            issuer(i.ledger_mut().finish_fence(wall()?))?;
                            self.durable_state = "RETIRED".into();
                        }
                    }
                } else {
                    require(action == "close")?;
                }
                Ok(self.reply(
                    q,
                    if action == "finish" {
                        "RETIRED"
                    } else {
                        "CLOSED"
                    },
                    None,
                    0,
                ))
            }
            _ => Err("action"),
        }
    }
}
fn serve_control(
    role: Arc<Mutex<Role>>,
    listener: UnixListener,
    alive: Arc<AtomicBool>,
) -> Result<()> {
    let peer_runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "peer-runtime")?;
    let _entered = peer_runtime.enter();
    let owner = fs::metadata("/proc/self").map_err(|_| "peer-owner")?.uid();
    listener.set_nonblocking(true).map_err(|_| "listener")?;
    while alive.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((mut stream, _)) => {
                stream.set_nonblocking(true).map_err(|_| "peer-flags")?;
                let peer =
                    tokio::net::UnixStream::from_std(stream.try_clone().map_err(|_| "peer-clone")?)
                        .map_err(|_| "peer-stream")?;
                let uid = peer.peer_cred().map_err(|_| "peer-credentials")?.uid();
                drop(peer);
                stream.set_nonblocking(false).map_err(|_| "peer-flags")?;
                if uid != owner {
                    continue;
                }
                stream
                    .set_read_timeout(Some(Duration::from_millis(250)))
                    .map_err(|_| "timeout")?;
                stream
                    .set_write_timeout(Some(Duration::from_millis(250)))
                    .map_err(|_| "timeout")?;
                let reply = read_until(&mut stream, Instant::now() + Duration::from_millis(250))
                    .and_then(|q| role.lock().map_err(|_| "lock")?.handle(&q))
                    .unwrap_or_else(|_| json!({"error":"private-control-refused"}));
                let _ = write_frame(&mut stream, &reply);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(5))
            }
            Err(_) => return Err("accept"),
        }
    }
    Ok(())
}
pub fn serve_role(name: &str) -> Result<()> {
    serve_role_with_storage(name, &StorageConfig::Sqlite)
}
pub fn serve_role_with_storage(name: &str, storage: &StorageConfig) -> Result<()> {
    require(["issuer", "a", "b"].contains(&name))?;
    if name != "issuer" && !matches!(storage, StorageConfig::Sqlite) {
        return Err("invalid-backend-for-role");
    }
    directory(Path::new("/role-control"))?;
    let listener = UnixListener::bind("/role-control/control.sock").map_err(|_| "control-bind")?;
    fs::set_permissions(
        "/role-control/control.sock",
        fs::Permissions::from_mode(0o600),
    )
    .map_err(|_| "permissions")?;
    let policy = policy()?;
    let role_owner = ownership(Path::new("/role-control"), true)?;
    let authority = Arc::new(Authority::with_owner(role_owner));
    let boot = id()?;
    let (issuer_state, gateway_state) = if name == "issuer" {
        (
            Some(Arc::new(Mutex::new(issuer(
                Issuer::open_separated_with_backend(
                    Path::new("/state"),
                    &policy,
                    Path::new("/issuer-key/issuer-key.der"),
                    storage,
                    wall()?,
                    authority.clone(),
                ),
            )?))),
            None,
        )
    } else {
        (
            None,
            Some(Arc::new(gateway(Gateway::open_separated(
                &policy,
                gateway(tokenforge_gateway::secret(Path::new("/holder/context.key")))?,
                gateway(tokenforge_gateway::secret(Path::new("/holder/nonce.key")))?,
                Path::new("/redis/redis.sock"),
                authority.clone(),
                name,
                &boot,
            ))?)),
        )
    };
    let durable_state = if let Some(i) = &issuer_state {
        issuer(
            i.lock()
                .map_err(|_| "lock")?
                .ledger_mut()
                .generation_state(),
        )?
    } else {
        "STAGED".into()
    };
    let role = Arc::new(Mutex::new(Role {
        name: name.into(),
        boot,
        policy: policy.clone(),
        digest: contract(p::policy_digest(&policy))?,
        authority: authority.clone(),
        issuer: issuer_state.clone(),
        gateway: gateway_state.clone(),
        coordinator: None,
        members: None,
        grants: Grants::default(),
        can_issue: false,
        durable_state,
    }));
    let alive = Arc::new(AtomicBool::new(true));
    let control_alive = alive.clone();
    let control_authority = authority.clone();
    std::thread::spawn(move || {
        let _ = serve_control(role, listener, control_alive);
        control_authority.close();
    });
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(8)
        .enable_all()
        .build()
        .map_err(|_| "runtime")?;
    eprintln!("separated-role-started; activation-required");
    let result = runtime.block_on(async {
        if let Some(i) = issuer_state {
            tokenforge_issuer::server::serve_shared(
                i,
                policy,
                Path::new("/issuer-public"),
                Path::new("/admission"),
                Some(authority.clone()),
            )
            .await
            .map_err(|_| "issuer-serve")
        } else {
            tokenforge_gateway::server::serve_shared(
                gateway_state.ok_or("gateway")?,
                Path::new("/origin/resource.sock"),
                Path::new("/gateway"),
            )
            .await
            .map_err(|_| "gateway-serve")
        }
    });
    authority.close();
    alive.store(false, Ordering::SeqCst);
    result
}

#[derive(Clone)]
struct Peer {
    name: String,
    boot: String,
    path: String,
}
impl Peer {
    fn call(
        &self,
        policy: &Policy,
        coordinator: &str,
        members: &str,
        action: &str,
        challenge: Option<(&str, u64)>,
    ) -> Result<Value> {
        let operation = id()?;
        let q = json!({"version":version(),"action":action,"operation":operation,"generation":policy.generation_id,
            "policy":contract(p::policy_digest(policy))?,"target":self.name,"boot":self.boot,"coordinator":coordinator,
            "members":members,"challenge":challenge.map(|c|c.0),"sequence":challenge.map(|c|c.1).unwrap_or(0)});
        let timeout = Duration::from_millis(if action == "close" || action == "finish" {
            6000
        } else {
            250
        });
        let path = self.path.clone();
        let deadline = Instant::now() + timeout;
        let reply = bounded(timeout, move || {
            exchange_until(deadline, &q, || {
                UnixStream::connect(path).map_err(|_| "peer-connect")
            })
        })?;
        keys(
            &reply,
            &[
                "version",
                "action",
                "operation",
                "generation",
                "policy",
                "target",
                "boot",
                "coordinator",
                "state",
                "challenge",
                "sequence",
                "remaining_ms",
                "active_work",
            ],
        )?;
        require(
            reply["version"] == version()
                && reply["action"] == action
                && reply["operation"] == operation
                && reply["generation"] == policy.generation_id
                && reply["policy"] == contract(p::policy_digest(policy))?
                && reply["target"] == self.name,
        )?;
        if action != "hello" {
            require(reply["boot"] == self.boot && reply["coordinator"] == coordinator)?;
        }
        if action == "close" || action == "finish" {
            require(
                reply["active_work"] == 0
                    && reply["state"]
                        == if action == "finish" {
                            "RETIRED"
                        } else {
                            "CLOSED"
                        },
            )?;
        }
        Ok(reply)
    }
    fn discover(name: &str, path: &str, policy: &Policy) -> Result<(Self, Value)> {
        let mut peer = Self {
            name: name.into(),
            path: path.into(),
            boot: String::new(),
        };
        let reply = peer.call(policy, "", "", "hello", None)?;
        peer.boot = text(&reply, "boot")?.into();
        require(hex_id(&peer.boot, 32))?;
        Ok((peer, reply))
    }
    fn renew(&self, p: &Policy, boot: &str, members: &str) -> Result<u64> {
        self.renew_checked(p, boot, members, || true)
    }
    fn renew_checked(
        &self,
        p: &Policy,
        boot: &str,
        members: &str,
        mut valid: impl FnMut() -> bool,
    ) -> Result<u64> {
        require(valid())?;
        let start = Instant::now();
        let challenge = self.call(p, boot, members, "challenge", None)?;
        require(valid())?;
        let reply = self.call(
            p,
            boot,
            members,
            "grant",
            Some((
                text(&challenge, "challenge")?,
                challenge["sequence"].as_u64().ok_or("sequence")?,
            )),
        )?;
        require(valid())?;
        let remaining = reply["remaining_ms"].as_u64().ok_or("remaining")?;
        remaining
            .checked_sub(start.elapsed().as_millis() as u64)
            .filter(|n| *n > 0)
            .ok_or("late-ack")
    }
}

#[derive(Clone)]
struct IssuerPeer(Arc<Mutex<Peer>>);
impl IssuerPeer {
    fn snapshot(&self) -> Result<Peer> {
        Ok(self.0.lock().map_err(|_| "issuer-peer")?.clone())
    }
    fn call(&self, p: &Policy, b: &str, m: &str, a: &str, c: Option<(&str, u64)>) -> Result<Value> {
        self.snapshot()?.call(p, b, m, a, c)
    }
}
fn fence_origin() -> Result<Value> {
    let deadline = Instant::now() + Duration::from_millis(250);
    bounded(Duration::from_millis(250), move || {
        let mut stream =
            UnixStream::connect("/origin-observer/resource.sock").map_err(|_| "origin-observer")?;
        remaining(deadline)?;
        stream
            .set_read_timeout(Some(Duration::from_millis(250)))
            .map_err(|_| "origin-timeout")?;
        stream
            .set_write_timeout(Some(Duration::from_millis(250)))
            .map_err(|_| "origin-timeout")?;
        remaining(deadline)?;
        stream.write_all(b"POST /v2/private/fence HTTP/1.1\r\nHost: protected-origin.local\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").map_err(|_|"origin-write")?;
        let mut bytes = Vec::new();
        stream
            .take(65537)
            .read_to_end(&mut bytes)
            .map_err(|_| "origin-read")?;
        require(bytes.len() <= 65536)?;
        let split = bytes
            .windows(4)
            .position(|v| v == b"\r\n\r\n")
            .ok_or("origin-frame")?;
        require(split <= 8192)?;
        let head = std::str::from_utf8(&bytes[..split]).map_err(|_| "origin-headers")?;
        let mut lines = head.split("\r\n");
        let first = lines.next().ok_or("origin-status")?;
        require(first.starts_with("HTTP/1.1 200 ") || first.starts_with("HTTP/1.1 503 "))?;
        let mut length = None;
        let mut mime = false;
        for line in lines {
            let (name, value) = line.split_once(':').ok_or("origin-header")?;
            if name.eq_ignore_ascii_case("transfer-encoding") {
                return Err("origin-framing");
            }
            if name.eq_ignore_ascii_case("content-length") {
                require(length.is_none())?;
                let value = value.trim();
                let n = value.parse::<usize>().map_err(|_| "origin-length")?;
                require(value == n.to_string())?;
                length = Some(n);
            }
            if name.eq_ignore_ascii_case("content-type") {
                require(!mime && value.trim() == "application/json")?;
                mime = true;
            }
        }
        require(mime && length == Some(bytes.len() - split - 4))?;
        let observed = parse(&bytes[split + 4..])?;
        keys(
            &observed,
            &[
                "active_work",
                "acceptance_closed",
                "protected_requests_received",
                "resources_served",
            ],
        )?;
        require(
            observed["active_work"].as_u64().is_some()
                && observed["acceptance_closed"].as_bool().is_some()
                && observed["protected_requests_received"].as_u64().is_some()
                && observed["resources_served"].as_u64().is_some(),
        )?;
        Ok(observed)
    })
}
struct Cluster {
    policy: Policy,
    boot: String,
    members: String,
    a: Peer,
    b: Peer,
    issuer: IssuerPeer,
    redis: Arc<Mutex<redis::Connection>>,
    incarnation: String,
    sequence: u64,
    active: bool,
    closed: bool,
    host: Arc<Authority>,
    host_grants: Grants,
    issuer_available: Arc<AtomicBool>,
    continuity: Arc<Authority>,
    issuer_enabled: Arc<AtomicBool>,
    issuer_store: Option<Arc<Mutex<CoordinatorIssuerStoreObserver>>>,
    issuer_store_faulted: Arc<AtomicBool>,
}
impl Cluster {
    fn guard(&mut self, mode: &str, deadline: u64) -> Result<()> {
        self.sequence = self.sequence.checked_add(1).ok_or("sequence")?;
        let arguments = vec![
            mode.to_string(),
            self.policy.generation_id.clone(),
            contract(p::policy_digest(&self.policy))?,
            self.boot.clone(),
            self.incarnation.clone(),
            self.a.boot.clone(),
            self.b.boot.clone(),
            self.policy.window_start_ms.to_string(),
            self.policy.window_end_ms.to_string(),
            wall()?.to_string(),
            deadline.to_string(),
            self.sequence.to_string(),
        ];
        let key = format!("{}:guard", replay::separated_namespace(&self.policy));
        let connection = self.redis.clone();
        let rpc_deadline = Instant::now() + Duration::from_millis(250);
        let result: i64 = bounded(Duration::from_millis(250), move || {
            let mut connection = connection.lock().map_err(|_| "redis-lock")?;
            let budget = remaining(rpc_deadline)?;
            connection
                .set_read_timeout(Some(budget))
                .map_err(|_| "redis-timeout")?;
            connection
                .set_write_timeout(Some(budget))
                .map_err(|_| "redis-timeout")?;
            remaining(rpc_deadline)?;
            redis::cmd("EVAL")
                .arg(include_str!("separated-guard.lua"))
                .arg(1)
                .arg(key)
                .arg(&arguments)
                .query(&mut *connection)
                .map_err(|_| "redis-uncertain")
        })?;
        require(result == 1)
    }
    fn renew_members(&mut self, mode: &str) -> Result<()> {
        require(!self.closed && self.host.ready())?;
        let start = Instant::now();
        let start_wall = wall()?;
        let host = self
            .host
            .observation()
            .and_then(|v| v.lease_remaining_ms)
            .ok_or("host-lease")?;
        let a = self.a.renew(&self.policy, &self.boot, &self.members)?;
        let b = self.b.renew(&self.policy, &self.boot, &self.members)?;
        let remaining = host
            .min(a)
            .min(b)
            .checked_sub(start.elapsed().as_millis() as u64)
            .filter(|n| *n > 0)
            .ok_or("deadline")?;
        // Both start_wall and remaining are conservative: transit time is never
        // added back when mapping the original local grants into Redis time.
        self.guard(mode, start_wall + remaining)?;
        let deadline = start + Duration::from_millis(remaining);
        require(if self.continuity.was_started() {
            self.continuity.renew_until(deadline)
        } else {
            self.continuity.activate_until(deadline)
        })?;
        Ok(())
    }
    fn tick(&mut self) {
        if self.closed {
            return;
        }
        if self.host.was_started() && !self.host.ready() {
            self.close();
            return;
        }
        if self.active && self.renew_members("renew").is_err() {
            self.close();
        }
    }
    fn close(&mut self) {
        self.closed = true;
        self.active = false;
        self.host.close();
        self.continuity.close();
        self.issuer_enabled.store(false, Ordering::SeqCst);
        let _ = self.guard("close", 0);
        // Attempt every local close even when Redis revocation fails.
        let _ = self
            .a
            .call(&self.policy, &self.boot, &self.members, "close", None);
        let _ = self
            .b
            .call(&self.policy, &self.boot, &self.members, "close", None);
        let _ = self
            .issuer
            .call(&self.policy, &self.boot, &self.members, "close", None);
    }
    fn fence(&mut self) -> Value {
        self.closed = true;
        self.active = false;
        self.host.close();
        self.continuity.close();
        self.issuer_enabled.store(false, Ordering::SeqCst);
        let claim_closed = self.guard("close", 0).is_ok();
        let a = self
            .a
            .call(&self.policy, &self.boot, &self.members, "close", None)
            .is_ok();
        let b = self
            .b
            .call(&self.policy, &self.boot, &self.members, "close", None)
            .is_ok();
        let issuer_closed = self
            .issuer
            .call(&self.policy, &self.boot, &self.members, "close", None)
            .is_ok();
        let origin = if claim_closed && a && b {
            fence_origin().ok()
        } else {
            None
        };
        let origin_settled = origin
            .as_ref()
            .is_some_and(|v| v["acceptance_closed"] == true && v["active_work"] == 0);
        let retired = claim_closed
            && a
            && b
            && issuer_closed
            && origin_settled
            && self
                .issuer
                .call(&self.policy, &self.boot, &self.members, "finish", None)
                .is_ok();
        json!({"fence_complete":retired,"claim_authority_closed":claim_closed,"a_drained":a,"b_drained":b,
            "issuer_retired":retired,"origin_disposition":origin,"origin_settled":origin_settled,
            "late_arrivals":"refused-after-origin-barrier; earlier effects are not reversed"})
    }
    fn command(&mut self, q: &Value) -> Result<Value> {
        keys(
            q,
            &["version", "action", "operation", "challenge", "sequence"],
        )?;
        require(q["version"] == version() && hex_id(text(q, "operation")?, 32))?;
        let action = text(q, "action")?;
        let mut result = json!({"version":version(),"action":action,"operation":q["operation"],"state":if self.closed{"CLOSED"}else if self.active{"ACTIVE"}else{"STAGED"},
            "issuer_available":self.issuer_available.load(Ordering::SeqCst),"generation":self.policy.generation_id,"coordinator_boot":self.boot});
        match action {
            "hello" => {
                require(!self.host.was_started())?;
                let c = self.host_grants.issue()?;
                result["challenge"] = json!(c.0);
                result["sequence"] = json!(c.1);
            }
            "supervise" => {
                require(!self.closed)?;
                self.host_grants.install(
                    text(q, "challenge")?,
                    q["sequence"].as_u64().ok_or("sequence")?,
                    &self.host,
                )?;
                let c = self.host_grants.issue()?;
                result["challenge"] = json!(c.0);
                result["sequence"] = json!(c.1);
            }
            "activate" => {
                require(!self.active && !self.closed && self.host.ready())?;
                // Any ambiguous activation consumes this coordinator; no repeat.
                let activation: Result<()> = (|| {
                    self.issuer
                        .call(&self.policy, &self.boot, &self.members, "activate", None)?;
                    if let Some(observer) = &self.issuer_store
                        && observer
                            .lock()
                            .map_err(|_| "issuer-store-lock")?
                            .activate_and_pin(wall()?)
                            .is_err()
                    {
                        self.issuer_store_faulted.store(true, Ordering::SeqCst);
                        return Err("issuer-store-activation-uncertain");
                    }
                    self.renew_members("activate")?;
                    self.active = true;
                    self.issuer
                        .snapshot()?
                        .renew(&self.policy, &self.boot, &self.members)?;
                    self.issuer_available.store(true, Ordering::SeqCst);
                    self.issuer_enabled.store(true, Ordering::SeqCst);
                    Ok(())
                })();
                if activation.is_err() {
                    self.close();
                    return Err("activation-uncertain");
                }
                result["state"] = json!("ACTIVE");
            }
            "fence" => {
                result["fence"] = self.fence();
                result["state"] = json!("CLOSED");
            }
            "status" => {}
            _ => return Err("action"),
        }
        result["issuer_available"] = json!(self.issuer_available.load(Ordering::SeqCst));
        Ok(result)
    }
}
fn spawn_issuer_worker(
    cluster: &Cluster,
    alive: Arc<AtomicBool>,
    owner: Arc<fs::File>,
) -> Result<std::thread::JoinHandle<()>> {
    let policy = cluster.policy.clone();
    let boot = cluster.boot.clone();
    let members = cluster.members.clone();
    let a = cluster.a.boot.clone();
    let b = cluster.b.boot.clone();
    let incarnation = cluster.incarnation.clone();
    let peer = cluster.issuer.clone();
    let host = cluster.host.clone();
    let continuity = cluster.continuity.clone();
    let available = cluster.issuer_available.clone();
    let enabled = cluster.issuer_enabled.clone();
    let issuer_store = cluster.issuer_store.clone();
    let store_faulted = cluster.issuer_store_faulted.clone();
    let mut connection = gateway(replay::connect(Path::new("/redis/redis.sock")))?;
    require(gateway(replay::run_id(&mut connection))? == incarnation)?;
    std::thread::Builder::new()
        .name("issuer-authority".into())
        .spawn(move || {
            let _owner = owner;
            let mut store_close_sent = false;
            while alive.load(Ordering::SeqCst) {
                if !enabled.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                let start = Instant::now();
                if store_faulted.load(Ordering::SeqCst) {
                    available.store(false, Ordering::SeqCst);
                    if !store_close_sent {
                        store_close_sent = true;
                        if let Ok(old) = peer.snapshot() {
                            let _ = old.call(&policy, &boot, &members, "close", None);
                        }
                    }
                    std::thread::sleep(Duration::from_millis(250).saturating_sub(start.elapsed()));
                    continue;
                }
                let mut valid = || {
                    if !continuity.ready() || !host.ready() {
                        return false;
                    }
                    let result: std::result::Result<i64, _> = redis::cmd("EVAL")
                        .arg(include_str!("separated-check.lua"))
                        .arg(1)
                        .arg(format!("{}:guard", replay::separated_namespace(&policy)))
                        .arg(&incarnation)
                        .arg(&policy.generation_id)
                        .arg(p::policy_digest(&policy).unwrap_or_default())
                        .arg(&boot)
                        .arg(&a)
                        .arg(&b)
                        .arg(wall().unwrap_or(0))
                        .query(&mut connection);
                    matches!(result, Ok(1)) && continuity.ready() && host.ready()
                };
                let check_store = || -> Result<()> {
                    if let Some(observer) = &issuer_store {
                        let ok = observer
                            .lock()
                            .map_err(|_| "issuer-store-lock")?
                            .check_active(wall().map_err(|_| "wall")?)
                            .is_ok();
                        if !ok {
                            store_faulted.store(true, Ordering::SeqCst);
                            return Err("issuer-store-faulted");
                        }
                    }
                    Ok(())
                };
                let result = (|| -> Result<()> {
                    check_store()?;
                    require(valid())?;
                    let old = peer.snapshot()?;
                    if old
                        .renew_checked(&policy, &boot, &members, &mut valid)
                        .is_ok()
                    {
                        return Ok(());
                    }
                    check_store()?;
                    require(valid())?;
                    let (new, status) =
                        Peer::discover("issuer", "/issuer-control/control.sock", &policy)?;
                    require(new.boot != old.boot && status["state"] == "ACTIVE" && valid())?;
                    check_store()?;
                    new.call(&policy, &boot, &members, "enroll", None)?;
                    new.renew_checked(&policy, &boot, &members, &mut valid)?;
                    require(valid())?;
                    *peer.0.lock().map_err(|_| "issuer-peer")? = new;
                    Ok(())
                })();
                let is_store_fault = store_faulted.load(Ordering::SeqCst);
                if is_store_fault {
                    available.store(false, Ordering::SeqCst);
                    if !store_close_sent {
                        store_close_sent = true;
                        if let Ok(old) = peer.snapshot() {
                            let _ = old.call(&policy, &boot, &members, "close", None);
                        }
                    }
                } else {
                    available.store(result.is_ok(), Ordering::SeqCst);
                }
                std::thread::sleep(Duration::from_millis(250).saturating_sub(start.elapsed()));
            }
        })
        .map_err(|_| "issuer-worker")
}
pub fn offline_retire() -> Result<()> {
    offline_retire_with_storage(&StorageConfig::Sqlite)
}
pub fn offline_retire_with_storage(storage: &StorageConfig) -> Result<()> {
    let _owners = offline_owners()?;
    let policy = policy()?;
    let mut ledger = issuer(tokenforge_issuer::Ledger::open_with_backend(
        Path::new("/state"),
        &policy,
        storage,
        true,
        wall()?,
    ))?;
    if issuer(ledger.generation_state())? != "RETIRED" {
        issuer(ledger.begin_revoke(wall()?))?;
        issuer(ledger.finish_fence(wall()?))?;
    } else {
        require(issuer(ledger.fence_complete())?)?;
    }
    println!("separated-retired; all-role-ownership-confirmed; allocation-preserved");
    Ok(())
}
pub fn offline_retire_faulted_with_storage(storage: &StorageConfig) -> Result<()> {
    let _owners = offline_owners()?;
    let policy = policy()?;
    let outcome = issuer(
        tokenforge_issuer::Ledger::offline_retire_faulted_with_outcome(
            Path::new("/state"),
            &policy,
            storage,
            wall()?,
        ),
    )?;
    match outcome {
        FaultedRetireOutcome::RedisAndAnchorRetired => {
            println!(
                "separated-faulted-retired; all-role-ownership-confirmed; redis-records-retired"
            );
        }
        FaultedRetireOutcome::LocalAnchorHistoryLost => {
            println!(
                "separated-faulted-history-lost; all-role-ownership-confirmed; local-anchor-sealed-history-lost"
            );
        }
    }
    Ok(())
}
fn offline_owners() -> Result<Vec<std::fs::File>> {
    [
        "/coordinator",
        "/issuer-control",
        "/a-control",
        "/b-control",
        "/origin-observer",
    ]
    .iter()
    .map(|path| ownership(Path::new(path), false))
    .collect()
}
pub fn offline_successor() -> Result<()> {
    offline_successor_with_storage(&StorageConfig::Sqlite)
}
pub fn offline_successor_with_storage(storage: &StorageConfig) -> Result<()> {
    let _owners = offline_owners()?;
    let old = policy()?;
    let next: Policy = contract(p::decode(
        &fs::read("/next-config/policy.json").map_err(|_| "next-policy")?,
    ))?;
    contract(p::validate_policy(&next))?;
    issuer(tokenforge_issuer::Signer::load(
        Path::new("/next-issuer-key/issuer-key.der"),
        &next,
    ))?;
    let context = gateway(tokenforge_gateway::secret(Path::new(
        "/next-holder/context.key",
    )))?;
    let nonce = gateway(tokenforge_gateway::secret(Path::new(
        "/next-holder/nonce.key",
    )))?;
    for name in [
        "/next-config/policy.json",
        "/next-issuer-key/issuer-key.der",
        "/next-holder/context.key",
        "/next-holder/nonce.key",
    ] {
        let path = Path::new(name);
        fs::File::open(path)
            .and_then(|f| f.sync_all())
            .map_err(|_| "stage-sync")?;
        fs::File::open(path.parent().ok_or("stage-parent")?)
            .and_then(|f| f.sync_all())
            .map_err(|_| "stage-sync")?;
    }
    let mut ledger = issuer(tokenforge_issuer::Ledger::open_with_backend(
        Path::new("/state"),
        &old,
        storage,
        true,
        wall()?,
    ))?;
    require(issuer(ledger.fence_complete())?)?;
    issuer(ledger.stage_successor(&next, &context, &nonce, wall()?))?;
    println!("separated-successor-staged; allocation-preserved; activation-required");
    Ok(())
}
pub fn serve_coordinator() -> Result<()> {
    serve_coordinator_with_storage(&StorageConfig::Sqlite)
}
pub fn serve_coordinator_with_storage(storage: &StorageConfig) -> Result<()> {
    directory(Path::new("/coordinator"))?;
    let lock = Arc::new(ownership(Path::new("/coordinator"), true)?);
    COORDINATOR_OWNER
        .set(Arc::downgrade(&lock))
        .map_err(|_| "coordinator-process-reuse")?;
    let policy = policy()?;
    let boot = id()?;
    let (a, _) = Peer::discover("a", "/a-control/control.sock", &policy)?;
    let (b, _) = Peer::discover("b", "/b-control/control.sock", &policy)?;
    require(a.boot != b.boot)?;
    let (issuer_peer, issuer_status) =
        Peer::discover("issuer", "/issuer-control/control.sock", &policy)?;
    require(issuer_status["state"] == "STAGED")?;
    let members = p::hash(&contract(p::canonical(&json!([a.boot, b.boot])))?);
    let issuer_store = match storage {
        StorageConfig::Sqlite => None,
        StorageConfig::Redis { socket } => {
            let identity = issuer(pinned_redis_store_identity(
                Path::new("/issuer-state"),
                &policy,
            ))?;
            let observer = issuer(CoordinatorIssuerStoreObserver::open_staged(
                socket,
                &identity,
                &policy,
                &boot,
                &members,
                wall()?,
            ))?;
            Some(Arc::new(Mutex::new(observer)))
        }
    };
    let mut redis = gateway(replay::connect(Path::new("/redis/redis.sock")))?;
    gateway(replay::validate_primary(&mut redis))?;
    let incarnation = gateway(replay::run_id(&mut redis))?;
    for peer in [&a, &b, &issuer_peer] {
        peer.call(&policy, &boot, &members, "enroll", None)?;
    }
    let mut cluster = Cluster {
        policy,
        boot,
        members,
        a,
        b,
        issuer: IssuerPeer(Arc::new(Mutex::new(issuer_peer))),
        redis: Arc::new(Mutex::new(redis)),
        incarnation,
        sequence: 0,
        active: false,
        closed: false,
        host: Arc::new(Authority::default()),
        host_grants: Grants::default(),
        issuer_available: Arc::new(AtomicBool::new(false)),
        continuity: Arc::new(Authority::default()),
        issuer_enabled: Arc::new(AtomicBool::new(false)),
        issuer_store,
        issuer_store_faulted: Arc::new(AtomicBool::new(false)),
    };
    cluster.guard("stage", 0)?;
    let alive = Arc::new(AtomicBool::new(true));
    let issuer_worker = spawn_issuer_worker(&cluster, alive.clone(), lock.clone())?;
    let cluster = Arc::new(Mutex::new(cluster));
    let worker = cluster.clone();
    let worker_alive = alive.clone();
    let thread = std::thread::spawn(move || {
        while worker_alive.load(Ordering::SeqCst) {
            let begin = Instant::now();
            if let Ok(mut c) = worker.lock() {
                c.tick();
            } else {
                break;
            }
            std::thread::sleep(Duration::from_millis(250).saturating_sub(begin.elapsed()));
        }
    });
    eprintln!("separated-coordinator-started; explicit-supervision-and-activation-required");
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    loop {
        let mut line = Vec::new();
        let read = input
            .by_ref()
            .take(65538)
            .read_until(b'\n', &mut line)
            .map_err(|_| "input")?;
        if read == 0 {
            break;
        }
        let reply = if line.len() <= 65537 && line.last() == Some(&b'\n') {
            line.pop();
            parse(&line).and_then(|q| cluster.lock().map_err(|_| "lock")?.command(&q))
        } else {
            Err("frame")
        }
        .unwrap_or_else(|_| json!({"error":"coordinator-command-refused"}));
        let bytes = contract(p::canonical(&reply))?;
        if output
            .write_all(&bytes)
            .and_then(|_| output.write_all(b"\n"))
            .and_then(|_| output.flush())
            .is_err()
        {
            break;
        }
    }
    if let Ok(mut c) = cluster.lock() {
        c.close();
    }
    alive.store(false, Ordering::SeqCst);
    let _ = thread.join();
    // A stalled optional issuer worker cannot hold gateway shutdown hostage.
    if issuer_worker.is_finished() {
        let _ = issuer_worker.join();
    }
    drop(lock);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn late_connection_completion_sends_no_request_bytes() {
        let (client, mut server) = UnixStream::pair().unwrap();
        let deadline = Instant::now() + Duration::from_millis(15);
        let result = exchange_until(deadline, &json!({"action":"activate"}), move || {
            std::thread::sleep(Duration::from_millis(40));
            Ok(client)
        });
        assert_eq!(result.unwrap_err(), "rpc-deadline");
        let mut bytes = Vec::new();
        server.read_to_end(&mut bytes).unwrap();
        assert!(bytes.is_empty());
    }
    #[test]
    fn timed_out_worker_retains_kernel_ownership_until_it_finishes() {
        use std::os::unix::fs::DirBuilderExt;
        let root = std::env::temp_dir().join(format!("tf-owner-{}", id().unwrap()));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let owner = Arc::new(ownership(&root, true).unwrap());
        let weak = Arc::downgrade(&owner);
        let (release, wait) = std::sync::mpsc::sync_channel::<()>(1);
        let result = bounded_owned(Duration::from_millis(20), Some(owner.clone()), move || {
            wait.recv().map_err(|_| "release")?;
            Ok(())
        });
        assert_eq!(result.unwrap_err(), "rpc-deadline");
        drop(owner);
        assert!(ownership(&root, false).is_err());
        release.send(()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(1);
        while weak.upgrade().is_some() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        let after = ownership(&root, false).unwrap();
        drop(after);
        fs::remove_file(root.join("owner.lock")).unwrap();
        fs::remove_dir(root).unwrap();
    }
    fn test_policy() -> Policy {
        let v: Value =
            serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap();
        serde_json::from_value(v["messages"]["Policy"].clone()).unwrap()
    }
    #[test]
    fn partial_control_response_obeys_total_rpc_deadline() {
        let root = std::env::temp_dir().join(format!("tf-rpc-{}", id().unwrap()));
        fs::create_dir(&root).unwrap();
        let path = root.join("control.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = read_frame(&mut stream);
            for _ in 0..5 {
                if stream.write_all(b" ").is_err() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        });
        let peer = Peer {
            name: "a".into(),
            boot: String::new(),
            path: path.to_str().unwrap().into(),
        };
        let start = Instant::now();
        let outcome = peer.call(&test_policy(), "", "", "hello", None);
        assert_eq!(outcome.unwrap_err(), "rpc-deadline");
        assert!(start.elapsed() < Duration::from_secs(1));
        server.join().unwrap();
        fs::remove_file(path).unwrap();
        fs::remove_dir(root).unwrap();
    }
    #[test]
    fn issuer_ledger_lock_cannot_block_grant_or_immediate_close() {
        use std::os::unix::fs::DirBuilderExt;
        let root = std::env::temp_dir().join(format!("tf-role-{}", id().unwrap()));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        tokenforge_issuer::generate_key(&root.join("keys")).unwrap();
        let mut policy = test_policy();
        let public = fs::read(root.join("keys/issuer-public.spki")).unwrap();
        policy.issuer_key_id = p::hash(&public);
        policy.issuer_key_spki_b64url = p::b64(&public);
        policy.window_start_ms = wall().unwrap() - 1000;
        policy.window_end_ms = policy.window_start_ms + 300000;
        policy.quota_epoch_id = p::epoch_id(
            &policy.service_id,
            policy.window_start_ms,
            policy.window_end_ms,
        )
        .unwrap();
        let mut ledger =
            tokenforge_issuer::Ledger::create(&root.join("state"), &policy, wall().unwrap())
                .unwrap();
        ledger
            .stage_initial(&[1; 32], &[2; 32], wall().unwrap())
            .unwrap();
        ledger.enable_separated().unwrap();
        let coordinator = "11".repeat(16);
        let members = "22".repeat(32);
        ledger
            .activate_separated(&coordinator, &members, wall().unwrap())
            .unwrap();
        drop(ledger);
        let authority = Arc::new(Authority::default());
        let issuer = Arc::new(Mutex::new(
            Issuer::open_separated(
                &root.join("state"),
                &policy,
                &root.join("keys/issuer-key.der"),
                wall().unwrap(),
                authority.clone(),
            )
            .unwrap(),
        ));
        let mut role = Role {
            name: "issuer".into(),
            boot: id().unwrap(),
            digest: p::policy_digest(&policy).unwrap(),
            policy,
            authority: authority.clone(),
            issuer: Some(issuer.clone()),
            gateway: None,
            coordinator: Some(coordinator.clone()),
            members: Some(members.clone()),
            grants: Grants::default(),
            can_issue: true,
            durable_state: "ACTIVE".into(),
        };
        let mut q = json!({"version":version(),"action":"challenge","operation":id().unwrap(),"generation":role.policy.generation_id,
            "policy":role.digest,"target":"issuer","boot":role.boot,"coordinator":coordinator,"members":members,
            "sequence":0,"challenge":null});
        let held = issuer.lock().unwrap();
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        let worker = std::thread::spawn(move || {
            let challenge = role.handle(&q).unwrap();
            q["action"] = json!("grant");
            q["challenge"] = challenge["challenge"].clone();
            q["sequence"] = challenge["sequence"].clone();
            let grant = role.handle(&q).unwrap();
            send.send(grant["state"] == "ACTIVE").unwrap();
            q["action"] = json!("close");
            role.handle(&q).unwrap();
        });
        assert!(receive.recv_timeout(Duration::from_secs(1)).unwrap());
        let deadline = Instant::now() + Duration::from_secs(1);
        while !authority.observation().unwrap().closed && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(authority.observation().unwrap().closed);
        drop(held);
        worker.join().unwrap();
        drop(issuer);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn grant_is_single_use_and_cannot_refresh_an_expired_authority() {
        let a = Authority::default();
        let mut grants = Grants::default();
        let (c, s) = grants.issue().unwrap();
        let deadline = grants.pending.as_ref().unwrap().expiry;
        grants.install(&c, s, &a).unwrap();
        assert!(grants.install(&c, s, &a).is_err());
        assert!(a.observation().unwrap().lease_remaining_ms.unwrap() <= 1500);
        assert!(Instant::now() < deadline);
        a.close();
        let (c, s) = grants.issue().unwrap();
        assert!(grants.install(&c, s, &a).is_err());
    }
    #[test]
    fn delayed_or_mismatched_challenge_does_not_install_authority() {
        let a = Authority::default();
        let mut grants = Grants::default();
        let (c, s) = grants.issue().unwrap();
        grants.pending.as_mut().unwrap().expiry = Instant::now();
        assert!(grants.install(&c, s, &a).is_err());
        assert!(!a.ready());
        let (c, s) = grants.issue().unwrap();
        assert!(grants.install(&c, s + 1, &a).is_err());
        assert!(!a.ready());
    }
}

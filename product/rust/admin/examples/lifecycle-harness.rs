//! Private synthetic supervisor and RESP fault proxy; not shipped in images.
#[path = "../../issuer/tests/support/mod.rs"]
mod support;
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    os::unix::{
        fs::{DirBuilderExt, OpenOptionsExt},
        net::{UnixListener, UnixStream},
    },
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tokenforge_gateway::replay;
use tokenforge_issuer::{Ledger, server::now};
use tokenforge_protocol::{self as p, AdminCommand, AdminResult};

fn frame(reader: &mut impl BufRead, depth: usize) -> std::io::Result<Vec<u8>> {
    if depth > 8 {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let mut line = Vec::new();
    reader.take(8193).read_until(b'\n', &mut line)?;
    if line.len() < 3 || line.len() > 8192 || !line.ends_with(b"\r\n") {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let length = || -> std::io::Result<i64> {
        std::str::from_utf8(&line[1..line.len() - 2])
            .ok()
            .and_then(|s| s.parse().ok())
            .ok_or(std::io::ErrorKind::InvalidData.into())
    };
    let mut result = line.clone();
    match line[0] {
        b'*' => {
            let n = length()?;
            if !(0..=64).contains(&n) {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
            for _ in 0..n {
                result.extend(frame(reader, depth + 1)?);
            }
        }
        b'$' => {
            let n = length()?;
            if !(-1..=65536).contains(&n) {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
            if n >= 0 {
                let mut body = vec![0; n as usize + 2];
                reader.read_exact(&mut body)?;
                if !body.ends_with(b"\r\n") {
                    return Err(std::io::ErrorKind::InvalidData.into());
                }
                result.extend(body);
            }
        }
        b'+' | b'-' | b':' => {}
        _ => return Err(std::io::ErrorKind::InvalidData.into()),
    }
    Ok(result)
}
fn proxy(path: &Path, redis: &Path, armed: Arc<AtomicBool>, committed: Arc<AtomicU64>) {
    let listener = UnixListener::bind(path).unwrap();
    let redis = redis.to_path_buf();
    std::thread::spawn(move || {
        for frontend in listener.incoming() {
            let Ok(mut front) = frontend else { return };
            let backend = redis.clone();
            let armed = armed.clone();
            let committed = committed.clone();
            std::thread::spawn(move || -> std::io::Result<()> {
                let mut back = UnixStream::connect(backend)?;
                back.set_read_timeout(Some(Duration::from_secs(5)))?;
                let mut input = BufReader::new(front.try_clone()?);
                let mut output = BufReader::new(back.try_clone()?);
                loop {
                    let request = frame(&mut input, 0)?;
                    back.write_all(&request)?;
                    let response = frame(&mut output, 0)?;
                    let claim = request
                        .windows(b"$5\r\nclaim\r\n".len())
                        .any(|w| w == b"$5\r\nclaim\r\n");
                    if claim && response == b":1\r\n" && armed.swap(false, Ordering::SeqCst) {
                        committed.fetch_add(1, Ordering::SeqCst);
                        // Real Redis has already replied to EVAL; only its ACK
                        // to the gateway is lost. Never forge a spend/result.
                        return Ok(());
                    }
                    front.write_all(&response)?;
                }
            });
        }
    });
}
struct Lab {
    h: support::Harness,
    child: Option<Child>,
    arrivals: Arc<AtomicU64>,
    armed: Arc<AtomicBool>,
    committed: Arc<AtomicU64>,
    redis: std::path::PathBuf,
    stall: Arc<AtomicBool>,
    delay: Arc<AtomicU64>,
    entered: Arc<(std::sync::Mutex<bool>, std::sync::Condvar)>,
    saved_guard: Option<Vec<u8>>,
    key_directory: &'static str,
    slow: Vec<UnixStream>,
}
fn admin_binary() -> std::path::PathBuf {
    support::Harness::binary()
        .parent()
        .unwrap()
        .join("tokenforge-admin")
}
fn offline_stage(h: &support::Harness, next: bool) {
    let mut command = Command::new(admin_binary());
    command
        .arg(if next {
            "stage-successor"
        } else {
            "stage-initial"
        })
        .arg("--policy")
        .arg(h.root.join("policy.json"));
    if next {
        command
            .arg("--next-policy")
            .arg(h.root.join("next-policy.json"));
    }
    let keys = if next { "next-secrets" } else { "secrets" };
    command
        .arg("--state-dir")
        .arg(h.root.join("state"))
        .arg("--issuer-key")
        .arg(h.root.join(keys).join("issuer-key.der"))
        .arg("--context-key")
        .arg(h.root.join("gateway-secrets/context.key"))
        .arg("--nonce-key")
        .arg(h.root.join("gateway-secrets/nonce.key"));
    assert!(
        command
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success(),
        "offline stage CLI must succeed"
    );
}
impl Lab {
    fn new() -> Self {
        let h = support::Harness::with_quota(false, 5);
        let redis: std::path::PathBuf = std::env::var_os("TOKENFORGE_TEST_REDIS_SOCKET")
            .expect("isolated test Redis socket")
            .into();
        for name in ["gateway-secrets", "origin", "admin"] {
            fs::DirBuilder::new()
                .mode(0o700)
                .create(h.root.join(name))
                .unwrap();
        }
        for (name, bytes) in [("context.key", [1; 32]), ("nonce.key", [2; 32])] {
            let mut f = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(h.root.join("gateway-secrets").join(name))
                .unwrap();
            f.write_all(&bytes).unwrap();
            f.sync_all().unwrap();
        }
        offline_stage(&h, false);
        let armed = Arc::new(AtomicBool::new(false));
        let committed = Arc::new(AtomicU64::new(0));
        proxy(
            &h.root.join("redis-proxy.sock"),
            &redis,
            armed.clone(),
            committed.clone(),
        );
        let listener = UnixListener::bind(h.root.join("origin/resource.sock")).unwrap();
        let arrivals = Arc::new(AtomicU64::new(0));
        let counter = arrivals.clone();
        let stall = Arc::new(AtomicBool::new(false));
        let blocked = stall.clone();
        let delay = Arc::new(AtomicU64::new(3000));
        let delay_origin = delay.clone();
        let entered = Arc::new((std::sync::Mutex::new(false), std::sync::Condvar::new()));
        let notify = entered.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut input = BufReader::new(stream.try_clone().unwrap());
                let mut head = String::new();
                while head.len() < 8192 {
                    let mut line = String::new();
                    if input.read_line(&mut line).unwrap_or(0) == 0 {
                        break;
                    }
                    head.push_str(&line);
                    if line == "\r\n" {
                        break;
                    }
                }
                if head.starts_with("GET /v2/private/resource HTTP/1.1\r\n")
                    && head.contains("host: protected-origin.local\r\n")
                {
                    counter.fetch_add(1, Ordering::SeqCst);
                    if blocked.load(Ordering::SeqCst) {
                        *notify.0.lock().unwrap() = true;
                        notify.1.notify_all();
                        std::thread::sleep(Duration::from_millis(
                            delay_origin.load(Ordering::SeqCst),
                        ));
                    }
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 15\r\nConnection: close\r\n\r\nprotected brief");
                }
            }
        });
        let mut lab = Self {
            h,
            child: None,
            arrivals,
            armed,
            committed,
            redis,
            stall,
            delay,
            entered,
            saved_guard: None,
            key_directory: "secrets",
            slow: Vec::new(),
        };
        lab.start();
        lab
    }
    fn start(&mut self) {
        let mut child = self.command().spawn().unwrap();
        let mut log = BufReader::new(child.stderr.take().unwrap());
        let mut seen = 0;
        while seen < 4 {
            let mut line = String::new();
            assert_ne!(
                log.read_line(&mut line).unwrap(),
                0,
                "managed startup failed"
            );
            if [
                "issuer-managed-started",
                "gateway-managed-started",
                "admin-control-local-started",
                "operator-observer-started",
            ]
            .iter()
            .any(|s| line.starts_with(s))
            {
                seen += 1;
            }
        }
        self.child = Some(child);
        // Keep the managed child's diagnostic pipe open after readiness.
        // Dropping it can turn a later, deliberately fail-closed diagnostic
        // into a BrokenPipe panic instead of preserving its actual exit.
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut log, &mut std::io::stderr());
        });
    }
    fn command(&self) -> Command {
        let bin = support::Harness::binary()
            .parent()
            .unwrap()
            .join("tokenforge-admin");
        let mut c = Command::new(bin);
        c.arg("serve")
            .arg("--policy")
            .arg(self.h.root.join("policy.json"))
            .arg("--state-dir")
            .arg(self.h.root.join("state"))
            .arg("--issuer-key")
            .arg(self.h.root.join(self.key_directory).join("issuer-key.der"))
            .arg("--context-key")
            .arg(self.h.root.join("gateway-secrets/context.key"))
            .arg("--nonce-key")
            .arg(self.h.root.join("gateway-secrets/nonce.key"))
            .arg("--redis-socket")
            .arg(self.h.root.join("redis-proxy.sock"))
            .arg("--origin-socket")
            .arg(self.h.root.join("origin/resource.sock"))
            .arg("--public-dir")
            .arg(self.h.root.join("public"))
            .arg("--admission-dir")
            .arg(self.h.root.join("private"))
            .arg("--gateway-dir")
            .arg(self.h.root.join("gateway"))
            .arg("--admin-dir")
            .arg(self.h.root.join("admin"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        c
    }
    fn admin(&self, action: &str, stale: bool) -> Value {
        let command = AdminCommand {
            profile: p::profile().into(),
            operation_id: "99999999999999999999999999999999".into(),
            action: action.into(),
            expected_generation_id: Some(if stale {
                "00000000000000000000000000000000".into()
            } else {
                self.h.policy.generation_id.clone()
            }),
            expected_policy_digest: Some(p::policy_digest(&self.h.policy).unwrap()),
        };
        let mut stream = UnixStream::connect(self.h.root.join("admin/admin.sock")).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(8)))
            .unwrap();
        stream.write_all(&p::encode(&command).unwrap()).unwrap();
        stream.shutdown(std::net::Shutdown::Write).unwrap();
        let mut result = Vec::new();
        stream.take(65537).read_to_end(&mut result).unwrap();
        if let Ok(reply) = p::decode::<AdminResult>(&result) {
            p::validate_admin_reply(&reply, &command).unwrap();
        }
        serde_json::from_slice(&result).unwrap()
    }
    fn handle(&mut self, v: &Value) -> Value {
        match v["op"].as_str().unwrap() {
            // Test-only Linux driver uses actual local HTTP sockets, avoiding
            // Docker exec / JSON bridge overhead in timed requests. No secret
            // or principal is exported in benchmark evidence.
            "benchmark-targets" => {
                json!({"root":self.h.root,"policy":self.h.policy,"pid":self.child.as_ref().unwrap().id(),"origin_body":"protected brief"})
            }
            "metrics" => {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap();
                runtime
                    .block_on(tokenforge_admin::observer::read(
                        &self.h.root.join("admin/metrics.sock"),
                    ))
                    .expect("private operator snapshot")
            }
            "metrics-try" | "benchmark-observation" => {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap();
                let value = runtime.block_on(tokenforge_admin::observer::read(
                    &self.h.root.join("admin/metrics.sock"),
                ));
                if v["op"] == "benchmark-observation" {
                    let exit = self.child.as_mut().unwrap().try_wait().unwrap();
                    let error_kind = value.as_ref().err().map(|e| format!("{:?}", e.kind()));
                    json!({"available":value.is_ok(),"error_kind":error_kind,"snapshot":value.ok(),"process_exited":exit.is_some(),"exit_code":exit.and_then(|s|s.code())})
                } else {
                    json!({"available":value.is_ok()})
                }
            }
            "observer-unlink" => {
                fs::remove_file(self.h.root.join("admin/metrics.sock")).unwrap();
                json!({"unlinked":true})
            }
            "observer-input" => {
                let mut stream =
                    UnixStream::connect(self.h.root.join("admin/metrics.sock")).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let _ = stream.write_all(v["input"].as_str().unwrap().as_bytes());
                let _ = stream.shutdown(std::net::Shutdown::Write);
                let mut reply = Vec::new();
                let _ = stream.take(65537).read_to_end(&mut reply);
                json!({"reply_bytes":reply.len()})
            }
            "export-metrics" | "export-dashboard" => {
                let directory = self.h.root.join("operator-output");
                let status = Command::new(admin_binary())
                    .arg(if v["op"] == "export-dashboard" {
                        "dashboard"
                    } else {
                        "metrics"
                    })
                    .arg("--socket")
                    .arg(self.h.root.join("admin/metrics.sock"))
                    .arg("--out-dir")
                    .arg(&directory)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .unwrap();
                json!({"exit":status.code(),"directory":directory})
            }
            "peer-test-open" => {
                use std::os::unix::fs::PermissionsExt;
                let command = AdminCommand {
                    profile: p::profile().into(),
                    operation_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(),
                    action: "fence".into(),
                    expected_generation_id: Some(self.h.policy.generation_id.clone()),
                    expected_policy_digest: Some(p::policy_digest(&self.h.policy).unwrap()),
                };
                let file = self.h.root.join("peer-test.json");
                fs::write(&file, p::encode(&command).unwrap()).unwrap();
                fs::set_permissions(&self.h.root, fs::Permissions::from_mode(0o711)).unwrap();
                fs::set_permissions(self.h.root.join("admin"), fs::Permissions::from_mode(0o711))
                    .unwrap();
                fs::set_permissions(
                    self.h.root.join("admin/admin.sock"),
                    fs::Permissions::from_mode(0o666),
                )
                .unwrap();
                fs::set_permissions(
                    self.h.root.join("admin/metrics.sock"),
                    fs::Permissions::from_mode(0o666),
                )
                .unwrap();
                json!({"socket":self.h.root.join("admin/admin.sock"),"file":file})
            }
            "peer-test-close" => {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(
                    self.h.root.join("admin/admin.sock"),
                    fs::Permissions::from_mode(0o600),
                )
                .unwrap();
                fs::set_permissions(
                    self.h.root.join("admin/metrics.sock"),
                    fs::Permissions::from_mode(0o600),
                )
                .unwrap();
                fs::set_permissions(self.h.root.join("admin"), fs::Permissions::from_mode(0o700))
                    .unwrap();
                fs::set_permissions(&self.h.root, fs::Permissions::from_mode(0o700)).unwrap();
                json!({"restored":true})
            }
            "slow-open" => {
                let count = v["count"].as_u64().unwrap();
                assert!(count <= 24);
                let issuer = v["service"].as_str() == Some("issuer");
                for _ in 0..count {
                    let socket = if issuer {
                        "public/issuer.sock"
                    } else {
                        "gateway/gateway.sock"
                    };
                    let origin = if issuer {
                        &self.h.policy.issuer_origin
                    } else {
                        &self.h.policy.gateway_origin
                    };
                    let path = if issuer { "issue" } else { "prepare" };
                    let mut stream = UnixStream::connect(self.h.root.join(socket)).unwrap();
                    write!(stream,"POST /v2/holder/{path} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: 65536\r\n\r\n",origin.strip_prefix("https://").unwrap()).unwrap();
                    self.slow.push(stream);
                }
                std::thread::sleep(Duration::from_millis(100));
                json!({"held":self.slow.len()})
            }
            "slow-release" => {
                self.slow.clear();
                std::thread::sleep(Duration::from_millis(250));
                json!({"held":0})
            }
            "resources" => {
                let pid = self.child.as_ref().unwrap().id();
                let text = fs::read_to_string(format!("/proc/{pid}/status")).unwrap();
                let rss = text
                    .lines()
                    .find_map(|l| l.strip_prefix("VmRSS:"))
                    .unwrap()
                    .split_whitespace()
                    .next()
                    .unwrap()
                    .parse::<u64>()
                    .unwrap();
                let fds = fs::read_dir(format!("/proc/{pid}/fd")).unwrap().count();
                json!({"rss_kib":rss,"fds":fds})
            }
            "raw" => {
                let service = v["service"].as_str().unwrap_or("gateway");
                let socket = match service {
                    "gateway" => "gateway/gateway.sock",
                    "issuer" => "public/issuer.sock",
                    "admission" => "private/admission.sock",
                    _ => panic!("fixed test service"),
                };
                let hex = v["hex"].as_str().unwrap();
                assert!(hex.len() <= 160000);
                let bytes: Vec<u8> = (0..hex.len())
                    .step_by(2)
                    .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
                    .collect();
                let mut stream = UnixStream::connect(self.h.root.join(socket)).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(4)))
                    .unwrap();
                let response = support::http::exchange(&mut stream, &bytes, &[]);
                match response {
                    Ok((status, _, _)) => json!({"status":status}),
                    Err(_) => json!({"status":0}),
                }
            }
            "mix" => {
                let inputs = v["requests"].as_array().unwrap();
                assert!(inputs.len() <= 24);
                let root = &self.h.root;
                let host = self
                    .h
                    .policy
                    .gateway_origin
                    .strip_prefix("https://")
                    .unwrap();
                let barrier = Arc::new(std::sync::Barrier::new(inputs.len()));
                let statuses = std::thread::scope(|scope| {
                    let jobs: Vec<_> = inputs
                        .iter()
                        .map(|request| {
                            let barrier = barrier.clone();
                            scope.spawn(move || {
                                barrier.wait();
                                gateway_http(root, host, request)["status"]
                                    .as_u64()
                                    .unwrap()
                            })
                        })
                        .collect();
                    jobs.into_iter()
                        .map(|j| j.join().unwrap())
                        .collect::<Vec<_>>()
                });
                json!({"statuses":statuses})
            }
            "rotate-successor" => {
                if let Some(mut child) = self.child.take() {
                    let _ = child.kill();
                    child.wait().unwrap();
                }
                tokenforge_issuer::generate_key(&self.h.root.join("next-secrets")).unwrap();
                let public = fs::read(self.h.root.join("next-secrets/issuer-public.spki")).unwrap();
                let mut next = self.h.policy.clone();
                let mut id = [0; 16];
                getrandom::fill(&mut id).unwrap();
                next.generation_id = p::hex(&id);
                next.issuer_key_id = p::hash(&public);
                next.issuer_key_spki_b64url = p::b64(&public);
                for (name, bytes) in [("context.key", [3; 32]), ("nonce.key", [4; 32])] {
                    fs::write(self.h.root.join("gateway-secrets").join(name), bytes).unwrap();
                }
                fs::write(
                    self.h.root.join("next-policy.json"),
                    p::encode(&next).unwrap(),
                )
                .unwrap();
                offline_stage(&self.h, true);
                for path in [
                    "public/issuer.sock",
                    "private/admission.sock",
                    "gateway/gateway.sock",
                    "admin/admin.sock",
                    "admin/metrics.sock",
                ] {
                    fs::remove_file(self.h.root.join(path)).unwrap();
                }
                self.h.policy = next;
                self.key_directory = "next-secrets";
                fs::write(
                    self.h.root.join("policy.json"),
                    p::encode(&self.h.policy).unwrap(),
                )
                .unwrap();
                self.start();
                json!({"staged":true,"same_epoch":true})
            }
            "expire-lease" => {
                let pid = self.child.as_ref().unwrap().id().to_string();
                assert!(
                    Command::new("kill")
                        .args(["-STOP", &pid])
                        .status()
                        .unwrap()
                        .success()
                );
                std::thread::sleep(Duration::from_millis(1800));
                assert!(
                    Command::new("kill")
                        .args(["-CONT", &pid])
                        .status()
                        .unwrap()
                        .success()
                );
                json!({"supervisor_pause_ms":1800})
            }
            "save-guard" => {
                self.saved_guard = redis::cmd("DUMP")
                    .arg(format!(
                        "{}:guard",
                        replay::managed_namespace(&self.h.policy)
                    ))
                    .query(&mut replay::connect(&self.redis).unwrap())
                    .unwrap();
                json!({"saved":self.saved_guard.is_some()})
            }
            "restore-guard" => {
                let _: String = redis::cmd("RESTORE")
                    .arg(format!(
                        "{}:guard",
                        replay::managed_namespace(&self.h.policy)
                    ))
                    .arg(0)
                    .arg(self.saved_guard.as_ref().unwrap())
                    .arg("REPLACE")
                    .query(&mut replay::connect(&self.redis).unwrap())
                    .unwrap();
                json!({"restored":true})
            }
            "fence-inflight" => {
                let delay = v["delay_ms"].as_u64().unwrap_or(3000);
                assert!(delay <= 3000);
                self.delay.store(delay, Ordering::SeqCst);
                self.stall.store(true, Ordering::SeqCst);
                let root = self.h.root.clone();
                let host = self
                    .h
                    .policy
                    .gateway_origin
                    .strip_prefix("https://")
                    .unwrap()
                    .to_owned();
                let command = json!({"method":"POST","path":"/v2/holder/redeem","body":v["body"]});
                let worker = std::thread::spawn(move || gateway_http(&root, &host, &command));
                let started = self.entered.0.lock().unwrap();
                let (entered, _) = self
                    .entered
                    .1
                    .wait_timeout_while(started, Duration::from_secs(3), |v| !*v)
                    .unwrap();
                assert!(*entered, "independent origin must receive before fencing");
                drop(entered);
                let start = std::time::Instant::now();
                let ack = self.admin("fence", false);
                let elapsed = start.elapsed().as_millis();
                let response = worker.join().unwrap();
                json!({"ack":ack,"elapsed_ms":elapsed,"response_status":response["status"],"already_sent":self.arrivals.load(Ordering::SeqCst)})
            }
            "policy" => json!(self.h.policy),
            "admin" => self.admin(
                v["action"].as_str().unwrap(),
                v["stale"].as_bool().unwrap_or(false),
            ),
            "arm-drop" => {
                self.armed.store(true, Ordering::SeqCst);
                json!({"armed":true})
            }
            "stats" => {
                let mut c = replay::connect(&self.redis).unwrap();
                let spends: Vec<String> = redis::cmd("KEYS")
                    .arg(format!(
                        "{}:spent:*",
                        replay::managed_namespace(&self.h.policy)
                    ))
                    .query(&mut c)
                    .unwrap();
                json!({"origin_arrivals":self.arrivals.load(Ordering::SeqCst),"spends":spends.len(),"committed_ack_drops":self.committed.load(Ordering::SeqCst)})
            }
            "flush" => {
                let _: String = redis::cmd("FLUSHDB")
                    .query(&mut replay::connect(&self.redis).unwrap())
                    .unwrap();
                json!({"flushed":true})
            }
            "crash-restart" => {
                if let Some(mut child) = self.child.take() {
                    let _ = child.kill();
                    child.wait().unwrap();
                }
                let status = self
                    .command()
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .unwrap();
                json!({"restart_exit":status.code()})
            }
            "recover-retire" => {
                if let Some(mut child) = self.child.take() {
                    let _ = child.kill();
                    child.wait().unwrap();
                }
                assert!(
                    Command::new(admin_binary())
                        .arg("recover-retire")
                        .arg("--policy")
                        .arg(self.h.root.join("policy.json"))
                        .arg("--state-dir")
                        .arg(self.h.root.join("state"))
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status()
                        .unwrap()
                        .success(),
                    "offline recovery CLI must succeed"
                );
                let ledger =
                    Ledger::open(&self.h.root.join("state"), &self.h.policy, now().unwrap())
                        .unwrap();
                json!({"state":ledger.generation_state().unwrap(),"fence_complete":ledger.fence_complete().unwrap()})
            }
            "issuer" => {
                let (status, body, _) = self.h.exchange(
                    v["private"].as_bool().unwrap_or(false),
                    v["method"].as_str().unwrap_or("POST"),
                    v["path"].as_str().unwrap(),
                    v["body"].as_str().unwrap_or("").as_bytes(),
                    "",
                );
                json!({"status":status,"body":String::from_utf8(body).unwrap()})
            }
            "gateway" => {
                let host = self
                    .h
                    .policy
                    .gateway_origin
                    .strip_prefix("https://")
                    .unwrap();
                gateway_http(&self.h.root, host, v)
            }
            _ => panic!("unknown private test command"),
        }
    }
}
fn gateway_http(root: &Path, host: &str, v: &Value) -> Value {
    let unavailable = json!({"status":0,"body":"unavailable"});
    let Ok(mut s) = UnixStream::connect(root.join("gateway/gateway.sock")) else {
        return unavailable;
    };
    s.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
    let body = v["body"].as_str().unwrap_or("");
    let head = format!(
        "{} {} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
        v["method"].as_str().unwrap_or("POST"),
        v["path"].as_str().unwrap(),
        body.len()
    );
    match support::http::exchange(&mut s, head.as_bytes(), body.as_bytes()) {
        Ok((status, body, _)) => json!({"status":status,"body":String::from_utf8(body).unwrap()}),
        Err(_) => unavailable,
    }
}
impl Drop for Lab {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
fn main() {
    let args: Vec<_> = std::env::args().collect();
    if args
        .get(1)
        .is_some_and(|s| s == "peer-probe" || s == "observer-peer-probe")
    {
        let mut stream = UnixStream::connect(&args[2]).expect("unprivileged probe must connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let bytes = if args[1] == "observer-peer-probe" {
            tokenforge_admin::observer::REQUEST.to_vec()
        } else {
            fs::read(&args[3]).unwrap()
        };
        let _ = stream.write_all(&bytes);
        let _ = stream.shutdown(std::net::Shutdown::Write);
        let mut result = Vec::new();
        let _ = stream.take(65537).read_to_end(&mut result);
        println!("{}", json!({"connected":true,"reply_bytes":result.len()}));
        return;
    }
    let mut lab = Lab::new();
    println!("{}", json!({"ready":true}));
    for line in std::io::stdin().lock().lines() {
        let line = line.unwrap();
        if line == "stop" {
            break;
        }
        let command: Value = serde_json::from_str(&line).unwrap();
        println!("{}", lab.handle(&command));
    }
}

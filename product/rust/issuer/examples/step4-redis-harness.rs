//! Step 4 Redis recovery/HTTP/SIGKILL supervisor harness (`fault-injection` feature required).
//! Spawns real `step4-fault-worker`, real `tokenforge-gateway`, real hyper origin, and inspects Issuer + Replay Redis directly.
#[cfg(unix)]
mod local {
    use http_body_util::{BodyExt, Full};
    use hyper::{Request, Response, body::Bytes, server::conn::http1, service::service_fn};
    use hyper_util::rt::TokioIo;
    use redis::ConnectionAddr;
    use serde_json::{Value, json};
    use std::{
        convert::Infallible,
        fs::{self, OpenOptions},
        io::{self, BufRead, BufReader, Read, Write},
        os::unix::{
            fs::{DirBuilderExt, OpenOptionsExt},
            net::UnixStream,
        },
        path::{Path, PathBuf},
        process::{Child, Command, Stdio},
        sync::{
            Arc,
            atomic::{AtomicU64, Ordering},
            mpsc,
        },
        time::Duration,
    };
    use tokenforge_gateway::replay;
    use tokenforge_issuer::{Ledger, StorageConfig, generate_key, server};
    use tokenforge_protocol as p;

    struct Worker {
        child: Child,
        events: BufReader<std::process::ChildStdout>,
        managed: bool,
    }

    struct Env {
        root: PathBuf,
        policy: p::Policy,
        issuer_redis: PathBuf,
        replay_redis: PathBuf,
        replay_run_id: String,
        gateway: Option<Child>,
        worker: Option<Worker>,
        runtime: Option<tokio::runtime::Runtime>,
        origin_count: Arc<AtomicU64>,
    }

    struct HttpResult {
        status: u16,
        body: Vec<u8>,
        complete: bool,
        received: usize,
    }

    struct FaultDrive<'a> {
        private: bool,
        path: &'a str,
        body: &'a str,
        target: &'a str,
        index: usize,
        action: &'a str,
        drop_client_immediately: bool,
    }

    fn bin_dir() -> PathBuf {
        std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf()
    }

    fn worker_bin() -> PathBuf {
        std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .join("step4-fault-worker")
    }

    fn read_http_until_complete(stream: &mut UnixStream) -> (u16, Vec<u8>, bool) {
        let mut head = String::new();
        let mut raw = Vec::new();
        let mut buf = [0u8; 4096];
        let mut body_offset = None;
        loop {
            let n = stream.read(&mut buf).unwrap_or(0);
            if n == 0 {
                break;
            }
            raw.extend_from_slice(&buf[..n]);
            if body_offset.is_none()
                && let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n")
            {
                head = String::from_utf8_lossy(&raw[..pos + 4]).into_owned();
                body_offset = Some(pos + 4);
                break;
            }
            assert!(raw.len() <= 8192, "bounded HTTP header");
        }
        let Some(off) = body_offset else {
            return (0, vec![], false);
        };
        let status = head
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let length: usize = head
            .lines()
            .find_map(|l| {
                l.to_ascii_lowercase()
                    .strip_prefix("content-length: ")
                    .and_then(|v| v.trim().parse().ok())
            })
            .unwrap_or(0);
        while raw.len().saturating_sub(off) < length {
            let n = stream.read(&mut buf).unwrap_or(0);
            if n == 0 {
                break;
            }
            raw.extend_from_slice(&buf[..n]);
            assert!(raw.len() <= 80000);
        }
        let body = raw[off..].to_vec();
        let complete = status != 0 && body.len() == length;
        (status, body, complete)
    }

    fn raw_http(
        sock: &Path,
        host: &str,
        method: &str,
        path: &str,
        body: &str,
        partial: Option<(mpsc::Sender<usize>, mpsc::Receiver<()>)>,
    ) -> HttpResult {
        let mut stream = UnixStream::connect(sock).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(30)))
            .unwrap();
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        stream.flush().unwrap();
        if let Some((sender, release)) = partial {
            let mut reader = BufReader::new(stream);
            let mut head = String::new();
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => {
                        return HttpResult {
                            status: 0,
                            body: vec![],
                            complete: false,
                            received: 0,
                        };
                    }
                    _ => {}
                }
                head.push_str(&line);
                if line == "\r\n" {
                    break;
                }
            }
            let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
            let length: usize = head
                .lines()
                .find_map(|s| {
                    s.to_ascii_lowercase()
                        .strip_prefix("content-length: ")
                        .map(|v| v.trim().to_owned())
                })
                .unwrap()
                .parse()
                .unwrap();
            let take = 64.min(length);
            let mut bytes = vec![0; take];
            reader.read_exact(&mut bytes).unwrap();
            sender.send(bytes.len()).unwrap();
            release.recv_timeout(Duration::from_secs(10)).unwrap();
            return HttpResult {
                status,
                body: vec![],
                complete: false,
                received: bytes.len(),
            };
        }
        let (status, bytes, complete) = read_http_until_complete(&mut stream);
        let received = bytes.len();
        HttpResult {
            status,
            complete,
            body: bytes,
            received,
        }
    }

    impl Env {
        fn new(
            rolling: bool,
            quota: u64,
            horizon_ms: u64,
            period_ms: u64,
            start_offset_ms: u64,
            managed: bool,
            use_oom: bool,
        ) -> Self {
            let mut rnd = [0u8; 16];
            getrandom::fill(&mut rnd).unwrap();
            let root = std::env::temp_dir().join(format!("tokenforge-issuer-s4-{}", p::hex(&rnd)));
            fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
            for sub in [
                "secrets",
                "gateway-secrets",
                "public",
                "private",
                "gateway",
                "origin",
            ] {
                fs::DirBuilder::new()
                    .mode(0o700)
                    .create(root.join(sub))
                    .unwrap();
            }
            generate_key(&root.join("secrets")).unwrap();
            for name in ["context.key", "nonce.key"] {
                let mut bytes = [0u8; 32];
                getrandom::fill(&mut bytes).unwrap();
                let mut f = OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .mode(0o600)
                    .open(root.join("gateway-secrets").join(name))
                    .unwrap();
                f.write_all(&bytes).unwrap();
            }

            let fixture: Value =
                serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json"))
                    .unwrap();
            let mut policy: p::Policy =
                serde_json::from_value(fixture["messages"]["Policy"].clone()).unwrap();
            policy.service_id = format!("step4-{}", p::hex(&rnd));
            policy.generation_id = p::hex(&rnd);
            policy.quota = quota;
            let public = fs::read(root.join("secrets/issuer-public.spki")).unwrap();
            policy.issuer_key_spki_b64url = p::b64(&public);
            policy.issuer_key_id = p::hash(&public);
            let now = server::now().unwrap();
            policy.window_start_ms = now.saturating_sub(start_offset_ms);
            policy.window_end_ms = policy.window_start_ms + horizon_ms;
            if rolling {
                let anchor = policy.window_start_ms;
                policy.rolling = Some(p::RollingPolicy {
                    version: 1,
                    quota_anchor_ms: anchor,
                    quota_period_ms: period_ms,
                    voucher_ttl_ms: 30_000.min(horizon_ms),
                    token_ttl_ms: 120_000.min(horizon_ms),
                });
                policy.quota_epoch_id = p::quota_epoch(&policy, now).unwrap();
            } else {
                policy.rolling = None;
                policy.quota_epoch_id = p::epoch_id(
                    &policy.service_id,
                    policy.window_start_ms,
                    policy.window_end_ms,
                )
                .unwrap();
            }
            p::validate_policy(&policy).unwrap();
            fs::write(root.join("policy.json"), p::encode(&policy).unwrap()).unwrap();

            let issuer_redis = PathBuf::from(if use_oom {
                std::env::var("TOKENFORGE_ISSUER_REDIS_OOM_SOCKET")
                    .expect("TOKENFORGE_ISSUER_REDIS_OOM_SOCKET")
            } else {
                std::env::var("TOKENFORGE_ISSUER_REDIS_SOCKET")
                    .expect("TOKENFORGE_ISSUER_REDIS_SOCKET")
            });
            let cfg = StorageConfig::Redis {
                socket: issuer_redis.clone(),
            };
            let ledger = Ledger::create_with_backend(&root.join("state"), &policy, &cfg, now)
                .expect("create redis ledger");
            drop(ledger);

            let replay_redis = PathBuf::from(
                std::env::var("TOKENFORGE_TEST_REDIS_SOCKET")
                    .expect("TOKENFORGE_TEST_REDIS_SOCKET"),
            );
            let mut rconn = replay::connect(&replay_redis).unwrap();
            let replay_run_id = replay::run_id(&mut rconn).unwrap();
            let guard_key = format!("{}:guard", replay::namespace(&policy));
            let _: usize = redis::cmd("HSET")
                .arg(&guard_key)
                .arg("phase")
                .arg("STAGED")
                .arg("run_id")
                .arg(&replay_run_id)
                .arg("generation")
                .arg(&policy.generation_id)
                .arg("policy")
                .arg(p::policy_digest(&policy).unwrap())
                .arg("start")
                .arg(policy.window_start_ms)
                .arg("end")
                .arg(policy.window_end_ms)
                .arg("last_now")
                .arg(0)
                .query(&mut rconn)
                .unwrap();

            let listener =
                std::os::unix::net::UnixListener::bind(root.join("origin/resource.sock")).unwrap();
            listener.set_nonblocking(true).unwrap();
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .unwrap();
            let origin_count = Arc::new(AtomicU64::new(0));
            let oc = origin_count.clone();
            runtime.spawn(async move {
                let listener = tokio::net::UnixListener::from_std(listener).unwrap();
                loop {
                    let Ok((stream, _)) = listener.accept().await else {
                        break;
                    };
                    let oc = oc.clone();
                    tokio::spawn(async move {
                        let svc = service_fn(move |req: Request<hyper::body::Incoming>| {
                            let valid = req.method() == "GET"
                                && req.uri().path() == "/v2/private/resource"
                                && req
                                    .headers()
                                    .get("host")
                                    .is_some_and(|v| v == "protected-origin.local");
                            if valid {
                                oc.fetch_add(1, Ordering::SeqCst);
                            }
                            let status = if valid { 200 } else { 403 };
                            async move {
                                let _ = req.into_body().collect().await;
                                Ok::<_, Infallible>(
                                    Response::builder()
                                        .status(status)
                                        .header("content-type", "text/plain")
                                        .body(Full::new(Bytes::from_static(
                                            b"TokenForge protected research brief",
                                        )))
                                        .unwrap(),
                                )
                            }
                        });
                        let _ = http1::Builder::new()
                            .keep_alive(false)
                            .serve_connection(TokioIo::new(stream), svc)
                            .await;
                    });
                }
            });

            let gw_bin = std::env::var_os("TOKENFORGE_TEST_BIN_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(bin_dir)
                .join("tokenforge-gateway");
            let mut gw = Command::new(gw_bin)
                .arg("serve-local")
                .arg("--policy")
                .arg(root.join("policy.json"))
                .arg("--context-key")
                .arg(root.join("gateway-secrets/context.key"))
                .arg("--nonce-key")
                .arg(root.join("gateway-secrets/nonce.key"))
                .arg("--redis-socket")
                .arg(&replay_redis)
                .arg("--origin-socket")
                .arg(root.join("origin/resource.sock"))
                .arg("--socket-dir")
                .arg(root.join("gateway"))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            let mut gw_line = String::new();
            BufReader::new(gw.stderr.take().unwrap())
                .read_line(&mut gw_line)
                .unwrap();
            assert_eq!(
                gw_line,
                "gateway-local-started; product-readiness=unavailable\n"
            );

            let mut env = Self {
                root,
                policy,
                issuer_redis,
                replay_redis,
                replay_run_id,
                gateway: Some(gw),
                worker: None,
                runtime: Some(runtime),
                origin_count,
            };
            assert!(env.start_worker(managed), "initial redis worker startup");
            env
        }

        fn stop_worker(&mut self) {
            if let Some(mut w) = self.worker.take() {
                let _ = w.child.kill();
                let _ = w.child.wait();
            }
            for p in ["public/issuer.sock", "private/admission.sock"] {
                let _ = fs::remove_file(self.root.join(p));
            }
        }

        fn start_worker(&mut self, managed: bool) -> bool {
            let mut cmd = Command::new(worker_bin());
            cmd.arg(&self.root);
            if managed {
                cmd.arg("--managed");
            }
            cmd.env("TOKENFORGE_ISSUER_REDIS_SOCKET", &self.issuer_redis)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            let mut child = cmd.spawn().unwrap();
            let mut line = String::new();
            BufReader::new(child.stderr.take().unwrap())
                .read_line(&mut line)
                .unwrap();
            let ok_marker = if managed {
                "issuer-managed-started; activation-required\n"
            } else {
                "issuer-local-started; product-readiness=unavailable\n"
            };
            if line != ok_marker {
                let st = child.wait().unwrap();
                assert_eq!(st.code(), Some(78), "refusal exit code 78 expected");
                return false;
            }
            let events = BufReader::new(child.stdout.take().unwrap());
            self.worker = Some(Worker {
                child,
                events,
                managed,
            });
            true
        }

        fn inspect_issuer_redis(
            &self,
            grant_id: Option<&str>,
            principal: Option<&str>,
            epoch_id: Option<&str>,
        ) -> Value {
            let mut conn = redis::Client::open(ConnectionAddr::Unix(self.issuer_redis.clone()))
                .unwrap()
                .get_connection()
                .unwrap();
            let pfx = format!("tf:issuer:v1:{}", self.policy.service_id);
            let mv: Vec<Option<String>> = redis::cmd("HMGET")
                .arg(format!("{pfx}:meta"))
                .arg("grants_count")
                .arg("write_seq")
                .arg("faulted")
                .arg("retired_under_fault")
                .arg("current_generation")
                .query(&mut conn)
                .unwrap();
            let pm_exists: i64 = redis::cmd("EXISTS")
                .arg(format!("{pfx}:pending_mutation"))
                .query(&mut conn)
                .unwrap();
            let alloc = if let (Some(pr), Some(ep)) = (principal, epoch_id) {
                let av: (Option<String>, Option<String>, Option<String>) = redis::cmd("HMGET")
                    .arg(format!("{pfx}:alloc:{ep}:{pr}"))
                    .arg("allocated")
                    .arg("reserved")
                    .arg("pending_op_tokens")
                    .query(&mut conn)
                    .unwrap();
                json!({
                    "allocated": av.0.and_then(|s| s.parse::<u64>().ok()),
                    "reserved": av.1.and_then(|s| s.parse::<u64>().ok()),
                    "pending_op_tokens": av.2.and_then(|s| s.parse::<u64>().ok()),
                })
            } else {
                Value::Null
            };
            let op = if let Some(gid) = grant_id {
                let gv: Option<String> = redis::cmd("HGET")
                    .arg(format!("{pfx}:grant:{gid}"))
                    .arg("state")
                    .query(&mut conn)
                    .unwrap();
                let ov: (Option<String>, Option<String>) = redis::cmd("HMGET")
                    .arg(format!("{pfx}:op:{gid}"))
                    .arg("state")
                    .arg("response_json")
                    .query(&mut conn)
                    .unwrap();
                json!({
                    "grant_state": gv,
                    "op_state": ov.0,
                    "has_response": ov.1.as_ref().is_some_and(|s| !s.is_empty()),
                })
            } else {
                Value::Null
            };
            let stats: String = redis::cmd("INFO").arg("stats").query(&mut conn).unwrap();
            let evicted = stats
                .lines()
                .find_map(|l| l.strip_prefix("evicted_keys:"))
                .and_then(|v| v.trim().parse::<u64>().ok());
            let anchor: Value = fs::read(self.root.join("state/issuer-redis-anchor.json"))
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or(Value::Null);
            json!({
                "grants_count": mv.first().and_then(|o| o.as_ref()).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
                "write_seq": mv.get(1).and_then(|o| o.as_ref()).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
                "faulted": mv.get(2).and_then(|o| o.as_deref()) == Some("1"),
                "retired_under_fault": mv.get(3).and_then(|o| o.as_deref()) == Some("1"),
                "pending_mutation_exists": pm_exists > 0,
                "evicted_keys": evicted,
                "anchor_terminal_faulted": anchor["terminal_faulted"],
                "alloc": alloc,
                "grant_op": op,
            })
        }

        fn drive_http_with_worker(&mut self, cfg: FaultDrive<'_>) -> Value {
            let FaultDrive {
                private,
                path,
                body,
                target,
                index,
                action,
                drop_client_immediately,
            } = cfg;
            let root = self.root.clone();
            let sock = root.join(if private {
                "private/admission.sock"
            } else {
                "public/issuer.sock"
            });
            let host = if private {
                "issuer-admission.local".to_string()
            } else {
                self.policy
                    .issuer_origin
                    .strip_prefix("https://")
                    .unwrap()
                    .to_string()
            };
            let pfx = format!("tf:issuer:v1:{}", self.policy.service_id);
            let gen_id = self.policy.generation_id.clone();
            let ir_sock = self.issuer_redis.clone();
            let mut events = Vec::new();
            let mut acted = false;
            let mut killed = false;

            let http_res = std::thread::scope(|scope| {
                let (ps, pr) = mpsc::channel();
                let (rs, rr) = mpsc::channel();
                let partial = if target == "mid-delivery" {
                    Some((ps, rr))
                } else {
                    None
                };
                let body_own = body.to_string();
                let path_own = path.to_string();
                let job = scope.spawn(move || {
                    if drop_client_immediately {
                        let mut stream = UnixStream::connect(&sock).unwrap();
                        write!(
                            stream,
                            "POST {path_own} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_own}",
                            body_own.len()
                        )
                        .unwrap();
                        stream.flush().unwrap();
                        drop(stream);
                        return HttpResult {
                            status: 0,
                            body: vec![],
                            complete: false,
                            received: 0,
                        };
                    }
                    raw_http(&sock, &host, "POST", &path_own, &body_own, partial)
                });

                loop {
                    let w = self.worker.as_mut().unwrap();
                    let mut line = String::new();
                    let n = w.events.read_line(&mut line).unwrap();
                    assert!(n > 0, "checkpoint stream ended unexpectedly");
                    let ev: Value = serde_json::from_str(&line).unwrap();
                    let point = ev["point"].as_str().unwrap().to_owned();
                    let at = ev["index"].as_u64().unwrap() as usize;
                    events.push(ev);

                    let hit = !acted && point == target && (index == 0 || index == at);
                    if (hit && action == "kill")
                        || (acted && action == "phase3-kill" && point == "before-anchor-write")
                    {
                        self.stop_worker();
                        killed = true;
                        break;
                    }
                    let mut ctrl = b'C';
                    if hit {
                        acted = true;
                        match action {
                            "expire" => ctrl = b'E',
                            "storage-error" => ctrl = b'F',
                            "phase3-kill" => ctrl = b'P',
                            "drain" => ctrl = b'D',
                            "retire" | "stale-retire" => {
                                let mut conn =
                                    redis::Client::open(ConnectionAddr::Unix(ir_sock.clone()))
                                        .unwrap()
                                        .get_connection()
                                        .unwrap();
                                let _: i64 = redis::cmd("HSET")
                                    .arg(format!("{pfx}:generation:{gen_id}"))
                                    .arg("state")
                                    .arg("RETIRED")
                                    .query(&mut conn)
                                    .unwrap();
                                let _: i64 = redis::cmd("HSET")
                                    .arg(format!("{pfx}:authority:{gen_id}"))
                                    .arg("fenced")
                                    .arg("1")
                                    .query(&mut conn)
                                    .unwrap();
                            }
                            "none" | "continue" => {}
                            _ => panic!("unknown step4 action {action}"),
                        }
                    }
                    w.child.stdin.as_mut().unwrap().write_all(&[ctrl]).unwrap();
                    w.child.stdin.as_mut().unwrap().flush().unwrap();

                    if point == "before-success-headers"
                        || point == "operation-refused"
                        || (private && action != "phase3-kill")
                    {
                        // Registration calls hit zero checkpoints on valid path unless BeforeRedisPhase3Commit fires.
                        if target == "mid-delivery" && point == "before-success-headers" {
                            let got = pr.recv_timeout(Duration::from_secs(10)).unwrap();
                            assert!(got > 0);
                            self.stop_worker();
                            killed = true;
                            rs.send(()).unwrap();
                        }
                        if point == "before-success-headers" || point == "operation-refused" {
                            break;
                        }
                    }
                }
                job.join().unwrap()
            });

            if drop_client_immediately {
                // Allow server worker thread to complete commit before inspecting Redis.
                std::thread::sleep(Duration::from_millis(60));
            }
            let drain_status = fs::read(self.root.join("drain-status.json"))
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .unwrap_or(Value::Null);
            let gw_alive = self
                .gateway
                .as_mut()
                .is_some_and(|c| c.try_wait().unwrap().is_none());
            let mut rconn = replay::connect(&self.replay_redis).unwrap();
            let replay_cont = replay::run_id(&mut rconn).unwrap() == self.replay_run_id;
            let payload = if http_res.complete {
                String::from_utf8(http_res.body).unwrap()
            } else {
                String::new()
            };
            json!({
                "status": http_res.status,
                "complete": http_res.complete,
                "body": payload,
                "received_bytes": http_res.received,
                "killed": killed,
                "events": events,
                "drain_status": drain_status,
                "continuous_gateway_redis": gw_alive && replay_cont,
            })
        }

        fn call(&mut self, cmd: Value) -> Value {
            match cmd["op"].as_str().unwrap() {
                "config" => json!({"policy": self.policy, "issuer_redis": self.issuer_redis}),
                "issuer-http" => {
                    let private = cmd["private"].as_bool().unwrap_or(false);
                    let drop_now = cmd["drop_after_bytes"].as_u64() == Some(0);
                    let path = cmd["path"].as_str().unwrap();
                    let body = cmd["body"].as_str().unwrap_or("");
                    let target = cmd["target"].as_str().unwrap_or("none");
                    let action = cmd["action"].as_str().unwrap_or("none");
                    if private && target == "none" {
                        // Registration without checkpoint stops cleanly without blocking on stdout loop
                        let sock = self.root.join("private/admission.sock");
                        let res = if drop_now {
                            let mut s = UnixStream::connect(&sock).unwrap();
                            s.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
                            write!(
                                s,
                                "POST {path} HTTP/1.1\r\nHost: issuer-admission.local\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            ).unwrap();
                            s.flush().unwrap();
                            // Wait for server response start without reading status or GrantAck body, then drop socket.
                            let mut first_byte = [0u8; 1];
                            let _ = s.read(&mut first_byte);
                            drop(s);
                            HttpResult {
                                status: 0,
                                body: vec![],
                                complete: false,
                                received: 0,
                            }
                        } else {
                            raw_http(&sock, "issuer-admission.local", "POST", path, body, None)
                        };
                        return json!({"status": res.status, "complete": res.complete, "body": String::from_utf8(res.body).unwrap_or_default()});
                    }
                    if !private && target == "none" && action == "none" && !path.contains("issue") {
                        let sock = self.root.join("public/issuer.sock");
                        let host = self.policy.issuer_origin.strip_prefix("https://").unwrap();
                        let res = raw_http(
                            &sock,
                            host,
                            cmd["method"].as_str().unwrap_or("POST"),
                            path,
                            body,
                            None,
                        );
                        return json!({"status": res.status, "complete": res.complete, "body": String::from_utf8(res.body).unwrap_or_default()});
                    }
                    self.drive_http_with_worker(FaultDrive {
                        private,
                        path,
                        body,
                        target,
                        index: cmd["index"].as_u64().unwrap_or(0) as usize,
                        action,
                        drop_client_immediately: drop_now,
                    })
                }
                "gateway" => {
                    let sock = self.root.join("gateway/gateway.sock");
                    let host = self.policy.gateway_origin.strip_prefix("https://").unwrap();
                    let res = raw_http(
                        &sock,
                        host,
                        cmd["method"].as_str().unwrap_or("POST"),
                        cmd["path"].as_str().unwrap(),
                        cmd["body"].as_str().unwrap_or(""),
                        None,
                    );
                    json!({"status": res.status, "body": String::from_utf8(res.body).unwrap_or_default()})
                }
                "restart" => {
                    let managed = cmd["managed"]
                        .as_bool()
                        .unwrap_or_else(|| self.worker.as_ref().is_some_and(|w| w.managed));
                    self.stop_worker();
                    json!({"started": self.start_worker(managed)})
                }
                "offline-retire-faulted" => {
                    self.stop_worker();
                    let cfg = StorageConfig::Redis {
                        socket: self.issuer_redis.clone(),
                    };
                    let res = Ledger::offline_retire_faulted_with_outcome(
                        &self.root.join("state"),
                        &self.policy,
                        &cfg,
                        server::now().unwrap(),
                    );
                    json!({
                        "ok": res.is_ok(),
                        "outcome": res.as_ref().ok().map(|o| format!("{o:?}")),
                        "err": res.as_ref().err().map(|e| format!("{e:?}")),
                    })
                }
                "inspect-redis" => self.inspect_issuer_redis(
                    cmd["grant_id"].as_str(),
                    cmd["principal"].as_str(),
                    cmd["epoch_id"].as_str(),
                ),
                "stats" => {
                    let mut rconn = replay::connect(&self.replay_redis).unwrap();
                    let spent: Vec<String> = redis::cmd("KEYS")
                        .arg(format!("{}:spent:*", replay::namespace(&self.policy)))
                        .query(&mut rconn)
                        .unwrap();
                    let gw_alive = self
                        .gateway
                        .as_mut()
                        .is_some_and(|c| c.try_wait().unwrap().is_none());
                    json!({"origin_arrivals": self.origin_count.load(Ordering::SeqCst), "spent": spent.len(), "gateway_alive": gw_alive})
                }
                "set-meta-grants-count" => {
                    let mut conn =
                        redis::Client::open(ConnectionAddr::Unix(self.issuer_redis.clone()))
                            .unwrap()
                            .get_connection()
                            .unwrap();
                    let n = cmd["count"].as_u64().unwrap();
                    let _: i64 = redis::cmd("HSET")
                        .arg(format!("tf:issuer:v1:{}:meta", self.policy.service_id))
                        .arg("grants_count")
                        .arg(n.to_string())
                        .query(&mut conn)
                        .unwrap();
                    json!({"grants_count": n})
                }
                "oom-pad" => {
                    let mut conn =
                        redis::Client::open(ConnectionAddr::Unix(self.issuer_redis.clone()))
                            .unwrap()
                            .get_connection()
                            .unwrap();
                    let chunk = "z".repeat(4096);
                    let mut padded = 0usize;
                    for i in 0..2048 {
                        let res: redis::RedisResult<String> = redis::cmd("SET")
                            .arg(format!("step4:http:oom:{i}"))
                            .arg(&chunk)
                            .query(&mut conn);
                        if res.is_err() {
                            break;
                        }
                        padded += 1;
                    }
                    let tiny = "w".repeat(256);
                    for j in 0..256 {
                        if redis::cmd("SET")
                            .arg(format!("step4:http:oom:tiny:{j}"))
                            .arg(&tiny)
                            .query::<String>(&mut conn)
                            .is_err()
                        {
                            break;
                        }
                    }
                    json!({"padded_chunks": padded})
                }
                "oom-free" => {
                    let mut conn =
                        redis::Client::open(ConnectionAddr::Unix(self.issuer_redis.clone()))
                            .unwrap()
                            .get_connection()
                            .unwrap();
                    let keys: Vec<String> = redis::cmd("KEYS")
                        .arg("step4:http:oom:*")
                        .query(&mut conn)
                        .unwrap();
                    let mut freed = 0usize;
                    for k in keys {
                        let _: redis::RedisResult<i64> = redis::cmd("DEL").arg(k).query(&mut conn);
                        freed += 1;
                    }
                    json!({"freed": freed})
                }
                _ => panic!("unknown harness op"),
            }
        }
    }

    impl Drop for Env {
        fn drop(&mut self) {
            self.stop_worker();
            if let Some(mut gw) = self.gateway.take() {
                let _ = gw.kill();
                let _ = gw.wait();
            }
            drop(self.runtime.take());
            if self.root.parent() == Some(std::env::temp_dir().as_path())
                && self
                    .root
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("tokenforge-issuer-s4-")
            {
                let _ = fs::remove_dir_all(&self.root);
            }
        }
    }

    pub fn run() {
        let mut env = Env::new(false, 64, 300_000, 60_000, 2_000, false, false);
        let mut input = io::stdin().lock();
        let mut output = io::stdout().lock();
        loop {
            let mut line = Vec::new();
            let n = input
                .by_ref()
                .take(150001)
                .read_until(b'\n', &mut line)
                .unwrap();
            if n == 0 {
                break;
            }
            let cmd: Value = serde_json::from_slice(&line).unwrap();
            let resp = if cmd["op"] == "fresh" {
                let rolling = cmd["rolling"].as_bool().unwrap_or(false);
                let quota = cmd["quota"].as_u64().unwrap_or(64);
                let horizon_ms = cmd["horizon_ms"].as_u64().unwrap_or(300_000);
                let period_ms = cmd["period_ms"].as_u64().unwrap_or(60_000);
                let start_offset_ms = cmd["start_offset_ms"].as_u64().unwrap_or(2_000);
                let managed = cmd["managed"].as_bool().unwrap_or(false);
                let use_oom = cmd["oom"].as_bool().unwrap_or(false);
                env = Env::new(
                    rolling,
                    quota,
                    horizon_ms,
                    period_ms,
                    start_offset_ms,
                    managed,
                    use_oom,
                );
                json!({"fresh": true, "policy": env.policy})
            } else {
                env.call(cmd)
            };
            writeln!(output, "{resp}").unwrap();
            output.flush().unwrap();
        }
    }
}

#[cfg(unix)]
fn main() {
    local::run();
}
#[cfg(not(unix))]
fn main() {
    panic!("Linux Step 4 Redis harness only");
}

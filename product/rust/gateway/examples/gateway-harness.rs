//! Test-only process/HTTP bridge. Never package in runtime images.
#[cfg(unix)]
#[path = "../../issuer/tests/support/mod.rs"]
mod support;
#[cfg(unix)]
pub mod local {
    use super::support;
    use http_body_util::Full;
    use hyper::{Response, body::Bytes, server::conn::http1, service::service_fn};
    use hyper_util::rt::TokioIo;
    use serde_json::{Value, json};
    use std::{
        collections::HashMap,
        convert::Infallible,
        fs,
        io::{self, BufRead, BufReader, Read, Write},
        os::unix::{
            fs::{DirBuilderExt, OpenOptionsExt},
            net::UnixStream,
        },
        path::{Path, PathBuf},
        process::{Child, Command, Stdio},
        sync::{
            Arc, Barrier,
            atomic::{AtomicBool, AtomicU64, Ordering},
        },
        time::Duration,
    };
    use tokenforge_gateway::replay;
    use tokenforge_protocol as p;
    pub struct Harness {
        gateway: Option<Child>,
        runtime: Option<tokio::runtime::Runtime>,
        issuer: support::Harness,
        redis: PathBuf,
        origin_count: Arc<AtomicU64>,
        origin_fail: Arc<AtomicBool>,
        saved: HashMap<String, String>,
        extra: Option<Child>,
    }
    fn exchange(
        socket: &Path,
        host: &str,
        method: &str,
        path: &str,
        body: &str,
        headers: &str,
    ) -> Value {
        let mut stream = UnixStream::connect(socket).expect("test HTTP socket");
        stream
            .set_read_timeout(Some(Duration::from_secs(15)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let head = format!(
            "{method} {path} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{headers}\r\n",
            body.len()
        );
        stream.write_all(head.as_bytes()).unwrap();
        stream.write_all(body.as_bytes()).unwrap();
        let mut result = Vec::new();
        stream.take(100000).read_to_end(&mut result).unwrap();
        let split = result
            .windows(4)
            .position(|s| s == b"\r\n\r\n")
            .expect("test HTTP response");
        let headers = String::from_utf8(result[..split].to_vec()).unwrap();
        let status: u16 = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
        json!({"status":status,"headers":headers,"body":String::from_utf8(result[split+4..].to_vec()).unwrap()})
    }
    pub type OriginSetup<'a> = dyn FnMut(&Path, &p::Policy) -> Child + 'a;
    impl Harness {
        fn command(&self) -> Command {
            let mut command =
                Command::new(support::Harness::binary().with_file_name("tokenforge-gateway"));
            command
                .arg("serve-local")
                .arg("--policy")
                .arg(self.issuer.root.join("policy.json"))
                .arg("--context-key")
                .arg(self.issuer.root.join("gateway-secrets/context.key"))
                .arg("--nonce-key")
                .arg(self.issuer.root.join("gateway-secrets/nonce.key"))
                .arg("--redis-socket")
                .arg(&self.redis)
                .arg("--origin-socket")
                .arg(self.issuer.root.join("origin/resource.sock"))
                .arg("--socket-dir")
                .arg(self.issuer.root.join("gateway"));
            command
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped());
            command
        }
        fn new() -> Self {
            Self::with_origin(None)
        }
        pub fn with_quota(quota: u64) -> Self {
            Self::create(None, quota)
        }
        pub fn stop_issuer(&mut self) {
            self.issuer.stop();
            for path in ["public/issuer.sock", "private/admission.sock"] {
                let _ = fs::remove_file(self.issuer.root.join(path));
            }
        }
        pub fn continuity(&mut self) -> Value {
            let alive = self
                .gateway
                .as_mut()
                .is_some_and(|child| child.try_wait().unwrap().is_none());
            let mut connection = replay::connect(&self.redis).unwrap();
            json!({"gateway_alive":alive,"gateway_pid":self.gateway.as_ref().map(Child::id),"redis_run_id":replay::run_id(&mut connection).unwrap()})
        }
        pub fn root(&self) -> &Path {
            &self.issuer.root
        }
        pub fn policy(&self) -> &p::Policy {
            &self.issuer.policy
        }
        pub fn with_origin(mut setup: Option<&mut OriginSetup<'_>>) -> Self {
            Self::create(setup.take(), 5)
        }
        fn create(mut setup: Option<&mut OriginSetup<'_>>, quota: u64) -> Self {
            let issuer = support::Harness::with_quota(true, quota);
            let redis = PathBuf::from(
                std::env::var("TOKENFORGE_TEST_REDIS_SOCKET").expect("isolated test Redis socket"),
            );
            let mut connection = replay::connect(&redis).unwrap();
            let key = format!("{}:guard", replay::namespace(&issuer.policy));
            let exists: bool = redis::cmd("EXISTS")
                .arg(&key)
                .query(&mut connection)
                .unwrap();
            assert!(!exists, "fresh test identity required");
            let incarnation = replay::run_id(&mut connection).unwrap();
            let _: usize = redis::cmd("HSET")
                .arg(&key)
                .arg("phase")
                .arg("STAGED")
                .arg("run_id")
                .arg(incarnation)
                .arg("generation")
                .arg(&issuer.policy.generation_id)
                .arg("policy")
                .arg(p::policy_digest(&issuer.policy).unwrap())
                .arg("start")
                .arg(issuer.policy.window_start_ms)
                .arg("end")
                .arg(issuer.policy.window_end_ms)
                .arg("last_now")
                .arg(0)
                .query(&mut connection)
                .unwrap();
            fs::DirBuilder::new()
                .mode(0o700)
                .create(issuer.root.join("gateway-secrets"))
                .unwrap();
            for name in ["context.key", "nonce.key"] {
                let mut bytes = [0; 32];
                getrandom::fill(&mut bytes).unwrap();
                let mut file = fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .mode(0o600)
                    .open(issuer.root.join("gateway-secrets").join(name))
                    .unwrap();
                file.write_all(&bytes).unwrap();
            }
            fs::DirBuilder::new()
                .mode(0o700)
                .create(issuer.root.join("origin"))
                .unwrap();
            let origin_count = Arc::new(AtomicU64::new(0));
            let origin_fail = Arc::new(AtomicBool::new(false));
            let mut extra = None;
            let runtime = if let Some(setup) = setup.as_mut() {
                extra = Some(setup(&issuer.root, &issuer.policy));
                None
            } else {
                let listener = std::os::unix::net::UnixListener::bind(
                    issuer.root.join("origin/resource.sock"),
                )
                .unwrap();
                listener.set_nonblocking(true).unwrap();
                let runtime = tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .unwrap();
                let count = origin_count.clone();
                let fail = origin_fail.clone();
                runtime.spawn(async move {
                    let listener = tokio::net::UnixListener::from_std(listener).unwrap();
                    loop {
                        let (stream, _) = listener.accept().await.unwrap();
                        let count = count.clone();
                        let fail = fail.clone();
                        tokio::spawn(async move {
                            let service = service_fn(
                                move |request: hyper::Request<hyper::body::Incoming>| {
                                    let valid = request.method() == "GET"
                                        && request.uri().path() == "/v2/private/resource"
                                        && request
                                            .headers()
                                            .get("host")
                                            .is_some_and(|v| v == "protected-origin.local")
                                        && !request.headers().contains_key("cookie")
                                        && !request.headers().contains_key("authorization");
                                    if valid {
                                        count.fetch_add(1, Ordering::SeqCst);
                                    }
                                    let status = if !valid {
                                        403
                                    } else if fail.load(Ordering::SeqCst) {
                                        503
                                    } else {
                                        200
                                    };
                                    async move {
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
                                },
                            );
                            let _ = http1::Builder::new()
                                .keep_alive(false)
                                .serve_connection(TokioIo::new(stream), service)
                                .await;
                        });
                    }
                });
                Some(runtime)
            };
            let mut harness = Self {
                gateway: None,
                runtime,
                issuer,
                redis,
                origin_count,
                origin_fail,
                saved: HashMap::new(),
                extra,
            };
            let mut child = harness.command().spawn().unwrap();
            let mut line = String::new();
            BufReader::new(child.stderr.take().unwrap())
                .read_line(&mut line)
                .unwrap();
            harness.gateway = Some(child);
            assert_eq!(
                line, "gateway-local-started; product-readiness=unavailable\n",
                "gateway local startup failed"
            );
            harness
        }
        fn http(&self, command: &Value) -> Value {
            if command["op"] == "issuer" {
                let (status, body, headers) = self.issuer.exchange(
                    command["private"].as_bool().unwrap_or(false),
                    command["method"].as_str().unwrap_or("POST"),
                    command["path"].as_str().unwrap(),
                    command["body"].as_str().unwrap_or("").as_bytes(),
                    command["headers"].as_str().unwrap_or(""),
                );
                return json!({"status":status,"body":String::from_utf8(body).unwrap(),"headers":headers});
            }
            exchange(
                &self.issuer.root.join("gateway/gateway.sock"),
                self.issuer
                    .policy
                    .gateway_origin
                    .strip_prefix("https://")
                    .unwrap(),
                command["method"].as_str().unwrap_or("POST"),
                command["path"].as_str().unwrap(),
                command["body"].as_str().unwrap_or(""),
                command["headers"].as_str().unwrap_or(""),
            )
        }
        pub fn call(&mut self, command: Value) -> Value {
            let key = format!("{}:guard", replay::namespace(&self.issuer.policy));
            match command["op"].as_str().unwrap_or("gateway") {
                "stats" => {
                    let mut connection = replay::connect(&self.redis).unwrap();
                    let spent: Vec<String> = redis::cmd("KEYS")
                        .arg(format!(
                            "{}:spent:*",
                            replay::namespace(&self.issuer.policy)
                        ))
                        .query(&mut connection)
                        .unwrap();
                    json!({"origin_arrivals":self.origin_count.load(Ordering::SeqCst),"spent":spent.len()})
                }
                "origin-fail" => {
                    self.origin_fail.store(true, Ordering::SeqCst);
                    json!({"ok":true})
                }
                "probe-second-gateway" => {
                    let status = self.command().output().unwrap().status.code();
                    json!({"exit":status})
                }
                "flush" => {
                    let mut connection = replay::connect(&self.redis).unwrap();
                    self.saved = redis::cmd("HGETALL")
                        .arg(&key)
                        .query(&mut connection)
                        .unwrap();
                    let _: () = redis::cmd("FLUSHDB").query(&mut connection).unwrap();
                    json!({"ok":true})
                }
                "restore-guard" => {
                    let mut connection = replay::connect(&self.redis).unwrap();
                    let mut command = redis::cmd("HSET");
                    command.arg(key);
                    for (k, v) in &self.saved {
                        command.arg(k).arg(v);
                    }
                    let _: usize = command.query(&mut connection).unwrap();
                    json!({"ok":true})
                }
                "pause" => {
                    let mut connection = replay::connect(&self.redis).unwrap();
                    let _: () = redis::cmd("CLIENT")
                        .arg("PAUSE")
                        .arg(1000)
                        .arg("ALL")
                        .query(&mut connection)
                        .unwrap();
                    json!({"ok":true})
                }
                "race" => {
                    let barrier = Arc::new(Barrier::new(20));
                    let socket = self.issuer.root.join("gateway/gateway.sock");
                    let host = self
                        .issuer
                        .policy
                        .gateway_origin
                        .strip_prefix("https://")
                        .unwrap();
                    let body = command["body"].as_str().unwrap();
                    let statuses = std::thread::scope(|scope| {
                        let jobs = (0..20)
                            .map(|_| {
                                let barrier = barrier.clone();
                                let socket = &socket;
                                scope.spawn(move || {
                                    barrier.wait();
                                    exchange(socket, host, "POST", "/v2/holder/redeem", body, "")
                                })
                            })
                            .collect::<Vec<_>>();
                        jobs.into_iter()
                            .map(|job| job.join().unwrap())
                            .collect::<Vec<_>>()
                    });
                    json!({"statuses":statuses.iter().map(|r|r["status"].clone()).collect::<Vec<_>>(),
                        "codes":statuses.iter().map(|r|serde_json::from_str::<Value>(r["body"].as_str().unwrap()).ok().map(|b|b["code"].clone()).unwrap_or(Value::Null)).collect::<Vec<_>>()})
                }
                _ => self.http(&command),
            }
        }
    }
    impl Drop for Harness {
        fn drop(&mut self) {
            if let Some(mut child) = self.gateway.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            drop(self.runtime.take());
            if let Some(mut child) = self.extra.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
    pub fn run() {
        let mut harness = Harness::new();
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
            assert!(
                line.len() <= 150000 && line.last() == Some(&b'\n'),
                "bounded harness input"
            );
            let response =
                harness.call(serde_json::from_slice(&line).expect("synthetic harness command"));
            writeln!(output, "{response}").unwrap();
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
    panic!("Linux check only");
}

//! Test-only supervisor: real SIGKILL, normal HTTP, independent SQL inspection.
#[cfg(unix)]
#[allow(dead_code)]
#[path = "../../gateway/examples/gateway-harness.rs"]
mod gateway_harness;
#[cfg(unix)]
mod local {
    use super::gateway_harness::local::Harness;
    use serde_json::{Value, json};
    use std::{
        fs,
        io::{self, BufRead, BufReader, Read, Write},
        os::unix::net::UnixStream,
        path::{Path, PathBuf},
        process::{Child, Command, Stdio},
        sync::mpsc,
        time::Duration,
    };
    use tokenforge_protocol as p;
    struct Worker {
        child: Child,
        events: BufReader<std::process::ChildStdout>,
    }
    struct Supervisor {
        stack: Harness,
        worker: Option<Worker>,
        continuity: Value,
    }
    fn binary() -> PathBuf {
        std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .join("fault-worker")
    }
    struct HttpResult {
        status: u16,
        body: Vec<u8>,
        complete: bool,
        received: usize,
    }
    fn http(
        root: &Path,
        host: &str,
        body: &str,
        partial: Option<(mpsc::Sender<usize>, mpsc::Receiver<()>)>,
    ) -> HttpResult {
        let mut stream = UnixStream::connect(root.join("public/issuer.sock")).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(30)))
            .unwrap();
        write!(stream,"POST /v2/holder/issue HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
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
            if head.len() > 8192 {
                panic!("bounded HTTP headers");
            }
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
                    .map(str::to_owned)
            })
            .unwrap()
            .parse()
            .unwrap();
        assert!(length <= 65536, "bounded HTTP response");
        if let Some((sender, release)) = partial {
            let mut bytes = vec![0; 64.min(length)];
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
        let mut bytes = Vec::new();
        let _ = reader.take(65537).read_to_end(&mut bytes);
        let received = bytes.len();
        HttpResult {
            status,
            complete: received == length,
            body: bytes,
            received,
        }
    }
    impl Supervisor {
        fn new() -> Self {
            let mut stack = Harness::with_quota(64);
            let continuity = stack.continuity();
            stack.stop_issuer();
            let mut supervisor = Self {
                stack,
                worker: None,
                continuity,
            };
            assert!(supervisor.start(), "initial worker startup");
            supervisor
        }
        fn stop(&mut self) {
            if let Some(mut worker) = self.worker.take() {
                let _ = worker.child.kill();
                let _ = worker.child.wait();
            }
            for path in ["public/issuer.sock", "private/admission.sock"] {
                let _ = fs::remove_file(self.stack.root().join(path));
            }
        }
        fn start(&mut self) -> bool {
            let mut child = Command::new(binary())
                .arg(self.stack.root())
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            let mut marker = String::new();
            BufReader::new(child.stderr.take().unwrap())
                .read_line(&mut marker)
                .unwrap();
            if marker != "issuer-local-started; product-readiness=unavailable\n" {
                let status = child.wait().unwrap();
                assert_eq!(status.code(), Some(78), "safe startup refusal");
                return false;
            }
            let events = BufReader::new(child.stdout.take().unwrap());
            self.worker = Some(Worker { child, events });
            true
        }
        fn inspect(&self, body: &str) -> Value {
            let request: p::IssueRequest = p::decode(body.as_bytes()).unwrap();
            let conn = rusqlite::Connection::open_with_flags(
                self.stack.root().join("state/ledger.sqlite3"),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .unwrap();
            let allocated:i64=conn.query_row("SELECT allocated FROM allocations WHERE principal=(SELECT principal FROM grants WHERE grant_id=?1)",[&request.grant_id],|r|r.get(0)).unwrap();
            let(rows,completed):(i64,i64)=conn.query_row("SELECT count(*),COALESCE(SUM(state='COMPLETED'),0) FROM issuance_operations WHERE grant_id=?1",[&request.grant_id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
            let faulted: i64 = conn
                .query_row("SELECT faulted FROM metadata", [], |r| r.get(0))
                .unwrap();
            let quick: String = conn
                .query_row("PRAGMA quick_check", [], |r| r.get(0))
                .unwrap();
            json!({"allocated":allocated,"operations":rows,"completed":completed,"faulted":faulted,"integrity_ok":quick=="ok"})
        }
        fn issue(&mut self, command: &Value) -> Value {
            let body = command["body"].as_str().unwrap().to_owned();
            let root = self.stack.root().to_path_buf();
            let host = self
                .stack
                .policy()
                .issuer_origin
                .strip_prefix("https://")
                .unwrap()
                .to_owned();
            let target = command["target"].as_str().unwrap_or("none");
            let index = command["index"].as_u64().unwrap_or(0) as usize;
            let action = command["action"].as_str().unwrap_or("kill");
            let mut events = vec![];
            let mut acted = false;
            let mut killed = false;
            let result = std::thread::scope(|scope| {
                let (partial_send, partial_receive) = mpsc::channel();
                let (release_send, release_receive) = mpsc::channel();
                let partial = if target == "mid-delivery" {
                    Some((partial_send, release_receive))
                } else {
                    None
                };
                let job = scope.spawn(move || http(&root, &host, &body, partial));
                loop {
                    let worker = self.worker.as_mut().unwrap();
                    let mut line = String::new();
                    worker.events.read_line(&mut line).unwrap();
                    assert!(!line.is_empty(), "checkpoint stream ended");
                    let event: Value = serde_json::from_str(&line).unwrap();
                    let point = event["point"].as_str().unwrap().to_owned();
                    let at = event["index"].as_u64().unwrap() as usize;
                    events.push(event);
                    let hit = !acted && point == target && (index == 0 || index == at);
                    if hit && action == "kill" {
                        self.stop();
                        killed = true;
                        break;
                    }
                    let mut control = b'C';
                    if hit {
                        acted = true;
                        match action {
                            "expire" => control = b'E',
                            "storage-error" => control = b'F',
                            "sqlite-full" => control = b'L',
                            "retire" => {
                                let conn = rusqlite::Connection::open(
                                    self.stack.root().join("state/ledger.sqlite3"),
                                )
                                .unwrap();
                                conn.execute_batch("PRAGMA synchronous=FULL; UPDATE generations SET state='RETIRED' WHERE state='CURRENT'").unwrap();
                            }
                            _ => panic!("known test action"),
                        }
                    }
                    self.worker
                        .as_mut()
                        .unwrap()
                        .child
                        .stdin
                        .as_mut()
                        .unwrap()
                        .write_all(&[control])
                        .unwrap();
                    if point == "before-success-headers" || point == "operation-refused" {
                        if target == "mid-delivery" {
                            let delivered = partial_receive
                                .recv_timeout(Duration::from_secs(10))
                                .unwrap();
                            assert!(delivered > 0);
                            self.stop();
                            killed = true;
                            release_send.send(()).unwrap();
                        }
                        break;
                    }
                }
                job.join().unwrap()
            });
            let continuity = self.stack.continuity();
            let continuous = continuity == self.continuity && continuity["gateway_alive"] == true;
            let body = command["body"].as_str().unwrap();
            let snapshot = self.inspect(body);
            let payload = if result.complete {
                String::from_utf8(result.body).unwrap()
            } else {
                String::new()
            };
            json!({"status":result.status,"complete":result.complete,"body":payload,"received_bytes":result.received,"killed":killed,"events":events,"ledger":snapshot,"continuous_gateway_redis":continuous})
        }
        fn call(&mut self, command: Value) -> Value {
            match command["op"].as_str().unwrap() {
                "config" => json!({"policy":self.stack.policy()}),
                "issue" => self.issue(&command),
                "restart" => {
                    self.stop();
                    json!({"started":self.start()})
                }
                "fresh" => panic!("supervisor reset handled by owner"),
                _ => self.stack.call(command),
            }
        }
    }
    impl Drop for Supervisor {
        fn drop(&mut self) {
            self.stop();
        }
    }
    pub fn run() {
        let mut supervisor = Supervisor::new();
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
            assert!(line.len() <= 150000 && line.last() == Some(&b'\n'));
            let command: Value = serde_json::from_slice(&line).unwrap();
            let response = if command["op"] == "fresh" {
                drop(supervisor);
                supervisor = Supervisor::new();
                json!({"fresh_fixture":true})
            } else {
                supervisor.call(command)
            };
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
    panic!("Linux recovery harness only");
}

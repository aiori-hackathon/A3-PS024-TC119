#![allow(dead_code)]
//! Synthetic integration support. Never included in runtime binaries.
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    os::unix::{fs::DirBuilderExt, net::UnixStream},
    path::PathBuf,
    process::{Child, Command, Stdio},
    time::Duration,
};
use tokenforge_issuer::{Ledger, generate_key, server};
use tokenforge_protocol::{self as p, Policy};

// Keep child-process creation from inheriting unrelated test ledger locks.
static ISOLATION: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub struct Harness {
    pub root: PathBuf,
    pub policy: Policy,
    pub child: Option<Child>,
    _isolation: std::sync::MutexGuard<'static, ()>,
}
impl Harness {
    pub fn new(start: bool) -> Self {
        Self::with_quota(start, 5)
    }
    pub fn with_quota(start: bool, quota: u64) -> Self {
        let isolation = ISOLATION.lock().unwrap();
        let mut random = [0; 16];
        getrandom::fill(&mut random).unwrap();
        let root = std::env::temp_dir().join(format!("tokenforge-issuer-{}", p::hex(&random)));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        generate_key(&root.join("secrets")).unwrap();
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../../fixtures/holder-v2-golden.json"))
                .unwrap();
        let mut policy: Policy =
            serde_json::from_value(fixture["messages"]["Policy"].clone()).unwrap();
        // Each independent synthetic deployment gets its own identity. Reopen
        // and restart checks within this harness retain that same identity.
        policy.service_id = format!("test-{}", p::hex(&random));
        policy.generation_id = p::hex(&random);
        policy.quota = quota;
        let public = fs::read(root.join("secrets/issuer-public.spki")).unwrap();
        policy.issuer_key_spki_b64url = p::b64(&public);
        policy.issuer_key_id = p::hash(&public);
        policy.window_start_ms = server::now().unwrap() - 1000;
        policy.window_end_ms = policy.window_start_ms + 300000;
        policy.quota_epoch_id = p::epoch_id(
            &policy.service_id,
            policy.window_start_ms,
            policy.window_end_ms,
        )
        .unwrap();
        p::validate_policy(&policy).unwrap();
        fs::write(root.join("policy.json"), p::encode(&policy).unwrap()).unwrap();
        Ledger::create(&root.join("state"), &policy, server::now().unwrap()).unwrap();
        let mut harness = Self {
            root,
            policy,
            child: None,
            _isolation: isolation,
        };
        if start {
            harness.start();
        }
        harness
    }
    pub fn binary() -> PathBuf {
        if let Some(directory) = std::env::var_os("TOKENFORGE_TEST_BIN_DIR") {
            let directory = PathBuf::from(directory);
            assert!(directory.is_absolute(), "absolute test binary directory");
            return directory.join("tokenforge-issuer");
        }
        // Tests live in debug/deps, example harness lives in debug/examples.
        std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("tokenforge-issuer")
    }
    pub fn start(&mut self) {
        let mut child = Command::new(Self::binary())
            .arg("serve-local")
            .arg("--state-dir")
            .arg(self.root.join("state"))
            .arg("--policy")
            .arg(self.root.join("policy.json"))
            .arg("--key")
            .arg(self.root.join("secrets/issuer-key.der"))
            .arg("--public-socket-dir")
            .arg(self.root.join("public"))
            .arg("--admission-socket-dir")
            .arg(self.root.join("private"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stderr.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        self.child = Some(child);
        assert_eq!(
            line, "issuer-local-started; product-readiness=unavailable\n",
            "local startup failed"
        );
    }
    pub fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    pub fn restart(&mut self) {
        self.stop();
        // Synthetic test supervisor owns these known socket paths after wait().
        fs::remove_file(self.root.join("public/issuer.sock")).unwrap();
        fs::remove_file(self.root.join("private/admission.sock")).unwrap();
        self.start();
    }
    pub fn exchange(
        &self,
        private: bool,
        method: &str,
        path: &str,
        body: &[u8],
        headers: &str,
    ) -> (u16, Vec<u8>, String) {
        let socket = if private {
            "private/admission.sock"
        } else {
            "public/issuer.sock"
        };
        let mut stream = UnixStream::connect(self.root.join(socket)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(15)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let host = if private {
            "issuer-admission.local"
        } else {
            self.policy.issuer_origin.strip_prefix("https://").unwrap()
        };
        let request = format!(
            "{method} {path} HTTP/1.1\r\nHost: {host}\r\nContent-Length: {}\r\nContent-Type: application/json\r\n{headers}\r\n",
            body.len()
        );
        stream.write_all(request.as_bytes()).unwrap();
        stream.write_all(body).unwrap();
        let mut result = Vec::new();
        stream.take(100000).read_to_end(&mut result).unwrap();
        let split = result
            .windows(4)
            .position(|s| s == b"\r\n\r\n")
            .expect("HTTP response");
        let head = String::from_utf8(result[..split].to_vec()).unwrap();
        let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
        (status, result[split + 4..].to_vec(), head)
    }
}
impl Drop for Harness {
    fn drop(&mut self) {
        self.stop();
        if self.root.parent() == Some(std::env::temp_dir().as_path())
            && self
                .root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("tokenforge-issuer-")
        {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
}

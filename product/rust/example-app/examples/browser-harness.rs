//! Test-only browser transport bridge. No TLS or activation claim.
#[cfg(unix)]
#[allow(dead_code)]
#[path = "../../gateway/examples/gateway-harness.rs"]
mod gateway_harness;
#[cfg(unix)]
fn main() {
    use serde_json::{Value, json};
    use std::{
        fs,
        io::{self, BufRead, BufReader, Read, Write},
        os::unix::{
            fs::{DirBuilderExt, OpenOptionsExt},
            net::UnixStream,
        },
        process::{Command, Stdio},
        time::Duration,
    };
    use tokenforge_protocol as p;
    let mut random = [0; 32];
    getrandom::fill(&mut random).unwrap();
    let code = p::hex(&random);
    getrandom::fill(&mut random).unwrap();
    let alias = p::hex(&random);
    getrandom::fill(&mut random).unwrap();
    let other_code = p::hex(&random);
    let mut setup = |root: &std::path::Path, _: &p::Policy| {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("app-secrets"))
            .unwrap();
        let inventory = json!({"accounts":[{"code_hash":p::hash(code.as_bytes()),"principal":"11".repeat(16)},{"code_hash":p::hash(alias.as_bytes()),"principal":"11".repeat(16)},{"code_hash":p::hash(other_code.as_bytes()),"principal":"22".repeat(16)}]});
        fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(root.join("app-secrets/inventory.json"))
            .unwrap()
            .write_all(&p::canonical(&inventory).unwrap())
            .unwrap();
        let binary = std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("tokenforge-example-app");
        let mut child = Command::new(binary)
            .arg("serve-local")
            .arg("--policy")
            .arg(root.join("policy.json"))
            .arg("--app-origin")
            .arg("https://app.example")
            .arg("--inventory")
            .arg(root.join("app-secrets/inventory.json"))
            .arg("--assets")
            .arg("/assets")
            .arg("--admission-socket")
            .arg(root.join("private/admission.sock"))
            .arg("--issuer-socket")
            .arg(root.join("public/issuer.sock"))
            .arg("--gateway-socket")
            .arg(root.join("gateway/gateway.sock"))
            .arg("--public-dir")
            .arg(root.join("app-public"))
            .arg("--origin-dir")
            .arg(root.join("origin"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stderr.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert_eq!(
            line, "example-local-started; product-readiness=unavailable\n",
            "app startup failed"
        );
        child
    };
    let mut harness = gateway_harness::local::Harness::with_origin(Some(&mut setup));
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
            "bounded test bridge"
        );
        let command: Value = serde_json::from_slice(&line).unwrap();
        let result = if command["op"] == "bootstrap" {
            json!({"code":code,"alias":alias,"other_code":other_code,"policy":harness.policy(),"app_origin":"https://app.example"})
        } else if command["op"] == "edge" || command["op"] == "observations" {
            let private = command["op"] == "observations";
            let socket = harness.root().join(if private {
                "origin/resource.sock"
            } else {
                "app-public/app.sock"
            });
            let host = if private {
                "protected-origin.local"
            } else {
                command["host"].as_str().unwrap()
            };
            let path = if private {
                "/v2/private/evidence"
            } else {
                command["path"].as_str().unwrap()
            };
            let method = if private {
                "GET"
            } else {
                command["method"].as_str().unwrap_or("GET")
            };
            let body = command["body"].as_str().unwrap_or("");
            let headers = command["headers"].as_str().unwrap_or("");
            let mut stream = UnixStream::connect(socket).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(15)))
                .unwrap();
            write!(stream,"{method} {path} HTTP/1.1\r\nHost: {host}\r\nContent-Length: {}\r\nContent-Type: application/json\r\n{headers}\r\n{body}",body.len()).unwrap();
            let mut bytes = Vec::new();
            stream.take(2097152).read_to_end(&mut bytes).unwrap();
            let split = bytes.windows(4).position(|v| v == b"\r\n\r\n").unwrap();
            let head = String::from_utf8(bytes[..split].to_vec()).unwrap();
            let status: u16 = head.split_whitespace().nth(1).unwrap().parse().unwrap();
            json!({"status":status,"headers":head,"body":String::from_utf8(bytes[split+4..].to_vec()).unwrap()})
        } else {
            harness.call(command)
        };
        writeln!(output, "{result}").unwrap();
        output.flush().unwrap();
    }
}
#[cfg(not(unix))]
fn main() {
    panic!("Linux check only");
}

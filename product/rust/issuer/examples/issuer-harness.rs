//! Test-only NDJSON bridge into a real issuer process via its Unix HTTP sockets.
//! Do not copy this harness, its key generator or build tooling into runtime images.
#[cfg(unix)]
#[path = "../tests/support/mod.rs"]
mod support;

#[cfg(unix)]
fn main() {
    use serde_json::{Value, json};
    use std::io::{self, BufRead, Read, Write};
    let mut harness = support::Harness::new(true);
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
            "invalid harness input"
        );
        let command: Value = serde_json::from_slice(&line).expect("harness command");
        let response = if command["op"] == "restart" {
            harness.restart();
            json!({"status":200})
        } else {
            let (status, body, headers) = harness.exchange(
                command["private"].as_bool().unwrap_or(false),
                command["method"].as_str().unwrap_or("POST"),
                command["path"].as_str().unwrap(),
                command["body"].as_str().unwrap_or("").as_bytes(),
                command["headers"].as_str().unwrap_or(""),
            );
            json!({"status":status,"body":String::from_utf8(body).unwrap(),"headers":headers})
        };
        writeln!(output, "{response}").unwrap();
        output.flush().unwrap();
    }
}
#[cfg(not(unix))]
fn main() {
    panic!("Linux integration check only");
}

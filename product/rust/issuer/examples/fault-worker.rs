//! Feature-required private test process. No runtime environment/header controls.
#[cfg(unix)]
fn main() {
    use std::{
        fs,
        io::{Read, Write},
        path::PathBuf,
    };
    use tokenforge_issuer::{
        Issuer, LedgerError,
        checkpoints::{self, Point},
        server,
    };
    use tokenforge_protocol as p;
    let root = PathBuf::from(std::env::args().nth(1).expect("test root"));
    assert!(
        root.is_absolute()
            && root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("tokenforge-issuer-"),
        "synthetic root required"
    );
    let policy: p::Policy = p::decode(&fs::read(root.join("policy.json")).unwrap()).unwrap();
    let end = policy.window_end_ms;
    checkpoints::install(Box::new(move |point: Point, index, digest| {
        let event = serde_json::json!({"point":point.name(),"index":index,"digest":digest});
        let mut out = std::io::stdout().lock();
        writeln!(out, "{event}").map_err(|_| LedgerError::Storage)?;
        out.flush().map_err(|_| LedgerError::Storage)?;
        drop(out);
        let mut command = [0; 1];
        std::io::stdin()
            .lock()
            .read_exact(&mut command)
            .map_err(|_| LedgerError::Storage)?;
        match command[0] {
            b'C' => Ok(()),
            b'E' => {
                checkpoints::set_clock(end);
                Ok(())
            }
            b'L' => {
                checkpoints::limit_next_reservation();
                Ok(())
            }
            _ => Err(LedgerError::Storage),
        }
    }))
    .unwrap();
    let issuer = match Issuer::open(
        &root.join("state"),
        &policy,
        &root.join("secrets/issuer-key.der"),
        server::now().unwrap(),
    ) {
        Ok(issuer) => issuer,
        Err(_) => {
            eprintln!("fault-worker-startup-refused");
            std::process::exit(78);
        }
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let _ = runtime.block_on(server::serve_local(
        issuer,
        policy,
        &root.join("public"),
        &root.join("private"),
    ));
}
#[cfg(not(unix))]
fn main() {
    panic!("Linux fault harness only");
}

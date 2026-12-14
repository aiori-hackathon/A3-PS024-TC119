//! Step 4 test-only Redis fault-worker process (`fault-injection` feature required).
//! Never packaged into runtime images; accepts local stdin control bytes only.
#[cfg(unix)]
fn main() {
    use std::{
        fs,
        io::{Read, Write},
        path::PathBuf,
        sync::{Arc, Mutex},
        time::{Duration, Instant},
    };
    use tokenforge_issuer::{
        Issuer, LedgerError, StorageConfig,
        checkpoints::{self, Point},
        server,
    };
    use tokenforge_protocol::{self as p, runtime::Authority};

    let args: Vec<String> = std::env::args().skip(1).collect();
    let root = PathBuf::from(args.first().expect("test root"));
    let managed = args.iter().any(|a| a == "--managed");
    assert!(
        root.is_absolute()
            && root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("tokenforge-issuer-"),
        "synthetic root required"
    );
    let redis_sock = PathBuf::from(
        std::env::var("TOKENFORGE_ISSUER_REDIS_SOCKET").expect("TOKENFORGE_ISSUER_REDIS_SOCKET"),
    );
    let policy: p::Policy = p::decode(&fs::read(root.join("policy.json")).unwrap()).unwrap();
    let end = policy.window_end_ms;
    let authority = if managed {
        let a = Arc::new(Authority::default());
        assert!(a.activate());
        let a_renew = a.clone();
        std::thread::spawn(move || {
            while a_renew.renew() {
                std::thread::sleep(Duration::from_millis(200));
            }
        });
        Some(a)
    } else {
        None
    };
    let drain_root = root.clone();
    let auth_hook = authority.clone();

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
            b'P' => Err(LedgerError::Storage),
            b'D' => {
                if let Some(auth) = auth_hook.clone() {
                    let out_path = drain_root.join("drain-status.json");
                    std::thread::spawn(move || {
                        let t0 = Instant::now();
                        auth.close();
                        let obs_while_signing = auth.observation().map(|o| o.active_work);
                        let drained = auth.drain(Duration::from_secs(5));
                        let status = serde_json::json!({
                            "active_work_before_drain": obs_while_signing,
                            "drained": drained,
                            "elapsed_ms": t0.elapsed().as_millis() as u64,
                        });
                        let _ = fs::write(out_path, status.to_string());
                    });
                    // Keep signing permit held briefly so drain must wait on active work.
                    std::thread::sleep(Duration::from_millis(80));
                }
                Ok(())
            }
            _ => Err(LedgerError::Storage),
        }
    }))
    .unwrap();

    let cfg = StorageConfig::Redis { socket: redis_sock };
    let now = server::now().unwrap();
    let issuer = match if let Some(auth) = authority.clone() {
        Issuer::open_separated_with_backend(
            &root.join("state"),
            &policy,
            &root.join("secrets/issuer-key.der"),
            &cfg,
            now,
            auth,
        )
    } else {
        Issuer::open_with_backend(
            &root.join("state"),
            &policy,
            &root.join("secrets/issuer-key.der"),
            &cfg,
            now,
        )
    } {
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
    let _ = runtime.block_on(server::serve_shared(
        Arc::new(Mutex::new(issuer)),
        policy,
        &root.join("public"),
        &root.join("private"),
        authority,
    ));
}
#[cfg(not(unix))]
fn main() {
    panic!("Linux Redis fault worker only");
}

use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    process::ExitCode,
    sync::Arc,
    time::Duration,
};
use tokenforge_admin::Managed;
use tokenforge_issuer::{Ledger, LedgerError, Result, Signer, StorageConfig};
use tokenforge_protocol::{self as p, AdminCommand, AdminResult, Policy};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    sync::Semaphore,
};

fn read(path: &str) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| LedgerError::UnsafePath)?
        .take(65537)
        .read_to_end(&mut bytes)
        .map_err(|_| LedgerError::Storage)?;
    if bytes.len() > 65536 {
        return Err(LedgerError::InvalidInput);
    }
    Ok(bytes)
}
fn policy(path: &str) -> Result<Policy> {
    let p = p::decode(&read(path)?)?;
    p::validate_policy(&p)?;
    Ok(p)
}
fn sync_secret(path: &str) -> Result<Vec<u8>> {
    let bytes = tokenforge_gateway::secret(Path::new(path)).map_err(|_| LedgerError::UnsafePath)?;
    File::open(path)
        .and_then(|f| f.sync_all())
        .map_err(|_| LedgerError::Storage)?;
    File::open(Path::new(path).parent().ok_or(LedgerError::UnsafePath)?)
        .and_then(|f| f.sync_all())
        .map_err(|_| LedgerError::Storage)?;
    Ok(bytes)
}
fn sync_signer(path: &str, policy: &Policy) -> Result<()> {
    Signer::load(Path::new(path), policy)?;
    File::open(path)
        .and_then(|f| f.sync_all())
        .map_err(|_| LedgerError::Storage)?;
    File::open(Path::new(path).parent().ok_or(LedgerError::UnsafePath)?)
        .and_then(|f| f.sync_all())
        .map_err(|_| LedgerError::Storage)?;
    Ok(())
}
fn runtime() -> Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(8)
        .enable_all()
        .build()
        .map_err(|_| LedgerError::Storage)
}
#[cfg(unix)]
async fn controls(
    managed: Arc<Managed>,
    directory: &Path,
    ready_sockets: &[PathBuf],
) -> Result<()> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
    let meta = std::fs::symlink_metadata(directory).map_err(|_| LedgerError::UnsafePath)?;
    if !directory.is_absolute()
        || std::fs::canonicalize(directory).map_err(|_| LedgerError::UnsafePath)? != directory
        || !meta.is_dir()
        || meta.mode() & 0o777 != 0o700
    {
        return Err(LedgerError::UnsafePath);
    }
    let socket = directory.join("admin.sock");
    let listener = UnixListener::bind(&socket).map_err(|_| LedgerError::UnsafePath)?;
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))
        .map_err(|_| LedgerError::Storage)?;
    let capacity = Arc::new(Semaphore::new(8));
    eprintln!("admin-control-local-started; mode=private-same-uid");
    loop {
        let (mut stream, _) = listener.accept().await.map_err(|_| LedgerError::Storage)?;
        if stream
            .peer_cred()
            .map_err(|_| LedgerError::UnsafePath)?
            .uid()
            != meta.uid()
        {
            continue;
        }
        let Ok(permit) = capacity.clone().try_acquire_owned() else {
            continue;
        };
        let managed = managed.clone();
        let ready = ready_sockets
            .iter()
            .all(|path| std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_socket()));
        tokio::spawn(async move {
            let _permit = permit;
            let mut body = Vec::new();
            let input = tokio::time::timeout(
                Duration::from_secs(2),
                (&mut stream).take(65537).read_to_end(&mut body),
            )
            .await;
            let result = if matches!(input, Ok(Ok(_))) && body.len() <= 65536 {
                tokio::task::spawn_blocking(move || -> Result<Vec<u8>> {
                    let command: AdminCommand = p::decode(&body)?;
                    if command.action == "activate" && !ready {
                        return Err(LedgerError::Uninitialized);
                    }
                    Ok(p::encode(&managed.command(&command)?)?)
                })
                .await
                .unwrap_or(Err(LedgerError::Faulted))
            } else {
                Err(LedgerError::InvalidInput)
            };
            let bytes =
                result.unwrap_or_else(|_| b"{\"error\":\"admin-command-refused\"}".to_vec());
            let _ = tokio::time::timeout(Duration::from_secs(2), stream.write_all(&bytes)).await;
        });
    }
}
fn parse_storage(tail: &[&str]) -> Result<StorageConfig> {
    match tail {
        [] | ["--storage-backend", "sqlite"] => Ok(StorageConfig::Sqlite),
        ["--storage-backend", "redis", "--redis-socket", socket] => {
            let path = PathBuf::from(socket);
            if !path.is_absolute() {
                return Err(LedgerError::UnsafePath);
            }
            Ok(StorageConfig::Redis { socket: path })
        }
        _ => Err(LedgerError::InvalidInput),
    }
}
fn command(args: &[String]) -> Result<()> {
    let refs: Vec<_> = args.iter().map(String::as_str).collect();
    match refs.as_slice() {
        ["retire-separated-after-stop", rest @ ..] => {
            let storage = parse_storage(rest)?;
            tokenforge_admin::separated::offline_retire_with_storage(&storage)
                .map_err(|_| LedgerError::Faulted)
        }
        ["retire-faulted-separated-after-stop", rest @ ..] => {
            let storage = parse_storage(rest)?;
            tokenforge_admin::separated::offline_retire_faulted_with_storage(&storage)
                .map_err(|_| LedgerError::Faulted)
        }
        ["stage-separated-successor-after-stop", rest @ ..] => {
            let storage = parse_storage(rest)?;
            tokenforge_admin::separated::offline_successor_with_storage(&storage)
                .map_err(|_| LedgerError::Faulted)
        }
        ["serve-separated-role", "--role", role, rest @ ..] => {
            let storage = parse_storage(rest)?;
            tokenforge_admin::separated::serve_role_with_storage(role, &storage)
                .map_err(|_| LedgerError::Faulted)
        }
        ["serve-separated-coordinator", rest @ ..] => {
            let storage = parse_storage(rest)?;
            tokenforge_admin::separated::serve_coordinator_with_storage(&storage)
                .map_err(|_| LedgerError::Faulted)
        }
        ["metrics", "--socket", socket] => {
            let value = runtime()?
                .block_on(tokenforge_admin::observer::read(Path::new(socket)))
                .map_err(|_| LedgerError::Storage)?;
            println!(
                "{}",
                serde_json::to_string(&value).map_err(|_| LedgerError::Storage)?
            );
            Ok(())
        }
        [kind, "--socket", socket, "--out-dir", directory]
            if *kind == "metrics" || *kind == "dashboard" =>
        {
            let value = runtime()?
                .block_on(tokenforge_admin::observer::read(Path::new(socket)))
                .map_err(|_| LedgerError::Storage)?;
            tokenforge_admin::dashboard::write(Path::new(directory), &value, *kind == "dashboard")
                .map_err(|_| LedgerError::UnsafePath)?;
            println!("operator-snapshot-exported; read-only; capture-time-only");
            Ok(())
        }
        [
            "stage-initial",
            "--policy",
            file,
            "--state-dir",
            state,
            "--issuer-key",
            key,
            "--context-key",
            context,
            "--nonce-key",
            nonce,
            rest @ ..,
        ] => {
            let storage = parse_storage(rest)?;
            let policy = policy(file)?;
            sync_signer(key, &policy)?;
            let context = sync_secret(context)?;
            let nonce = sync_secret(nonce)?;
            let mut ledger = Ledger::open_with_backend(
                Path::new(state),
                &policy,
                &storage,
                false,
                tokenforge_issuer::server::now()?,
            )?;
            ledger.stage_initial(&context, &nonce, tokenforge_issuer::server::now()?)?;
            println!("generation-staged; activation-required");
            Ok(())
        }
        [
            "stage-successor",
            "--policy",
            current,
            "--next-policy",
            next,
            "--state-dir",
            state,
            "--issuer-key",
            key,
            "--context-key",
            context,
            "--nonce-key",
            nonce,
            rest @ ..,
        ] => {
            let storage = parse_storage(rest)?;
            let old = policy(current)?;
            let next = policy(next)?;
            sync_signer(key, &next)?;
            let context = sync_secret(context)?;
            let nonce = sync_secret(nonce)?;
            Ledger::open_with_backend(
                Path::new(state),
                &old,
                &storage,
                false,
                tokenforge_issuer::server::now()?,
            )?
            .stage_successor(
                &next,
                &context,
                &nonce,
                tokenforge_issuer::server::now()?,
            )?;
            println!("successor-staged; allocation-preserved; activation-required");
            Ok(())
        }
        [
            "recover-retire",
            "--policy",
            file,
            "--state-dir",
            state,
            rest @ ..,
        ] => {
            let storage = parse_storage(rest)?;
            let policy = policy(file)?;
            // The duplicated flock lives in every managed gateway/receipt.
            let mut ledger = Ledger::open_with_backend(
                Path::new(state),
                &policy,
                &storage,
                false,
                tokenforge_issuer::server::now()?,
            )?;
            if !ledger.is_managed()? {
                return Err(LedgerError::PolicyMismatch);
            }
            if ledger.generation_state()? == "RETIRED" && !ledger.fence_complete()? {
                return Err(LedgerError::Conflict);
            }
            if ledger.generation_state()? != "RETIRED" {
                ledger.begin_revoke(tokenforge_issuer::server::now()?)?;
                ledger.finish_fence(tokenforge_issuer::server::now()?)?;
            }
            println!("generation-retired; old-activation-refused; allocation-preserved");
            Ok(())
        }
        ["command", "--socket", socket, "--file", file] => {
            let bytes = read(file)?;
            let command: AdminCommand = p::decode(&bytes)?;
            p::validate_admin(&command)?;
            runtime()?.block_on(async {
                tokio::time::timeout(Duration::from_secs(8), async {
                    let mut stream = UnixStream::connect(socket)
                        .await
                        .map_err(|_| LedgerError::Storage)?;
                    stream
                        .write_all(&bytes)
                        .await
                        .map_err(|_| LedgerError::Storage)?;
                    stream.shutdown().await.map_err(|_| LedgerError::Storage)?;
                    let mut response = Vec::new();
                    stream
                        .take(65537)
                        .read_to_end(&mut response)
                        .await
                        .map_err(|_| LedgerError::Storage)?;
                    let result: AdminResult = p::decode(&response)?;
                    p::validate_admin_reply(&result, &command)?;
                    println!(
                        "{}",
                        String::from_utf8(p::encode(&result)?).map_err(|_| LedgerError::Storage)?
                    );
                    Ok(())
                })
                .await
                .map_err(|_| LedgerError::Storage)?
            })
        }
        [
            "serve",
            "--policy",
            file,
            "--state-dir",
            state,
            "--issuer-key",
            key,
            "--context-key",
            context,
            "--nonce-key",
            nonce,
            "--redis-socket",
            redis,
            "--origin-socket",
            origin,
            "--public-dir",
            public,
            "--admission-dir",
            admission,
            "--gateway-dir",
            gateway,
            "--admin-dir",
            admin,
        ] => {
            let policy = policy(file)?;
            let managed = Arc::new(Managed::open(
                Path::new(state),
                &policy,
                Path::new(key),
                sync_secret(context)?,
                sync_secret(nonce)?,
                Path::new(redis),
            )?);
            runtime()?.block_on(async {
                let metrics=managed.metrics.clone();
                tokio::spawn(async move {loop{tokio::time::sleep(Duration::from_secs(30)).await;metrics.maintain();}});
                let observer=managed.clone();let observer_directory=PathBuf::from(admin);
                tokio::spawn(async move {if tokenforge_admin::observer::serve(observer,&observer_directory).await.is_err(){eprintln!("operator-observer-unavailable; authorization-unchanged");}});
                let heartbeat = async {
                    let mut tick = tokio::time::interval(Duration::from_millis(250));
                    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                    loop {
                        tick.tick().await;
                        if managed.authority.was_started() {
                            let m = managed.clone();
                            if tokio::task::spawn_blocking(move ||m.renew()).await.map_err(|_|LedgerError::Faulted)?.is_err() { return Err(LedgerError::Faulted) }
                        }
                    }
                };
                let sockets = [Path::new(public).join("issuer.sock"), Path::new(admission).join("admission.sock"), Path::new(gateway).join("gateway.sock")];
                eprintln!("managed-local-started; explicit-activation-required");
                let result = tokio::select! {
                    r = tokenforge_issuer::server::serve_shared(managed.issuer.clone(), policy.clone(), Path::new(public), Path::new(admission), Some(managed.authority.clone())) => r,
                    r = tokenforge_gateway::server::serve_shared(managed.gateway.clone(), Path::new(origin), Path::new(gateway)) => r.map_err(|_|LedgerError::Storage),
                    r = controls(managed.clone(), Path::new(admin), &sockets) => r,
                    r = heartbeat => r,
                    _ = tokio::signal::ctrl_c() => Ok(()),
                };
                managed.gateway.close();
                let m = managed.clone();
                let fenced = tokio::task::spawn_blocking(move ||m.fence(Duration::from_secs(5))).await.map_err(|_|LedgerError::Faulted)?;
                result.and(fenced)
            })
        }
        _ => Err(LedgerError::InvalidInput),
    }
}
fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [arg] if arg == "--help" || arg == "-h" => {
            println!(
                "TokenForge local lifecycle supervisor\nCommands (fixed option order; see product/docs/LIFECYCLE.md):\n  stage-initial --policy FILE --state-dir DIR --issuer-key FILE --context-key FILE --nonce-key FILE\n  stage-successor --policy OLD --next-policy NEW --state-dir DIR --issuer-key NEW_KEY --context-key FILE --nonce-key FILE\n  recover-retire --policy FILE --state-dir DIR\n  command --socket FILE --file COMMAND_JSON\n  serve --policy FILE --state-dir DIR --issuer-key FILE --context-key FILE --nonce-key FILE --redis-socket FILE --origin-socket FILE --public-dir DIR --admission-dir DIR --gateway-dir DIR --admin-dir DIR\nNo TCP admin listener, empty-Redis startup or automatic activation."
            );
            println!(
                "Read-only observer commands:\n  metrics --socket METRICS_SOCKET\n  metrics --socket METRICS_SOCKET --out-dir PRIVATE_EXPORT_DIR\n  dashboard --socket METRICS_SOCKET --out-dir PRIVATE_EXPORT_DIR\nSnapshots do not renew leases or mutate quota. Dashboard output is a capture, not a live network page."
            );
            ExitCode::SUCCESS
        }
        [arg] if arg == "--version" || arg == "-V" => {
            println!("tokenforge-admin {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        _ => match command(&args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => {
                eprintln!(
                    "admin-command-refused; inspect private state, ownership and command usage; no activation fallback"
                );
                ExitCode::from(78)
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_storage_defaults_to_sqlite_and_rejects_inconsistent_flags() {
        assert!(matches!(parse_storage(&[]), Ok(StorageConfig::Sqlite)));
        assert!(matches!(
            parse_storage(&["--storage-backend", "sqlite"]),
            Ok(StorageConfig::Sqlite)
        ));
        assert!(matches!(
            parse_storage(&[
                "--storage-backend",
                "redis",
                "--redis-socket",
                "/issuer-redis/redis.sock"
            ]),
            Ok(StorageConfig::Redis { ref socket }) if socket == Path::new("/issuer-redis/redis.sock")
        ));
        assert!(parse_storage(&["--storage-backend", "redis"]).is_err());
        assert!(
            parse_storage(&["--storage-backend", "sqlite", "--redis-socket", "/x.sock"]).is_err()
        );
        assert!(
            parse_storage(&["--storage-backend", "redis", "--redis-socket", "rel.sock"]).is_err()
        );
        assert!(parse_storage(&["--unknown"]).is_err());
    }
}

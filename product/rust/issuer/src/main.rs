use std::{fs::File, io::Read, path::Path, process::ExitCode};
use tokenforge_issuer::{Issuer, Ledger, LedgerError, Result, Signer, generate_key};
use tokenforge_protocol::{self as protocol, Policy};

fn policy(path: &str) -> Result<Policy> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| LedgerError::Storage)?
        .take(65537)
        .read_to_end(&mut bytes)
        .map_err(|_| LedgerError::Storage)?;
    Ok(protocol::decode(&bytes)?)
}
#[cfg(unix)]
fn command(args: &[String]) -> Result<()> {
    use tokenforge_issuer::server;
    match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["keygen", "--secrets-dir", directory] => generate_key(Path::new(directory)),
        [
            "init",
            "--state-dir",
            directory,
            "--policy",
            file,
            "--key",
            key,
        ] => {
            let policy = policy(file)?;
            Signer::load(Path::new(key), &policy)?;
            Ledger::create(Path::new(directory), &policy, server::now()?)?;
            Ok(())
        }
        [
            "serve-local",
            "--state-dir",
            directory,
            "--policy",
            file,
            "--key",
            key,
            "--public-socket-dir",
            public,
            "--admission-socket-dir",
            private,
        ] => {
            let policy = policy(file)?;
            let issuer = Issuer::open(
                Path::new(directory),
                &policy,
                Path::new(key),
                server::now()?,
            )?;
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .max_blocking_threads(2)
                .enable_all()
                .build()
                .map_err(|_| LedgerError::Storage)?;
            runtime.block_on(server::serve_local(
                issuer,
                policy,
                Path::new(public),
                Path::new(private),
            ))
        }
        _ => Err(LedgerError::InvalidInput),
    }
}
#[cfg(not(unix))]
fn command(_: &[String]) -> Result<()> {
    Err(LedgerError::UnsafePath)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [arg] if arg == "--help" || arg == "-h" => {
            println!(
                "TokenForge issuer\n\nCommands (Linux only; fixed option order):\n  keygen --secrets-dir ABS_DIR\n  init --state-dir ABS_DIR --policy FILE --key FILE\n  serve-local --state-dir ABS_DIR --policy FILE --key FILE --public-socket-dir ABS_DIR --admission-socket-dir ABS_DIR\n\nLocal component mode only. No TCP/TLS listener or product activation. No implicit provisioning on startup."
            );
            ExitCode::SUCCESS
        }
        [arg] if arg == "--version" || arg == "-V" => {
            println!("tokenforge-issuer {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        _ => match command(&args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => {
                eprintln!(
                    "issuer-command-refused; check private configuration/state and command usage"
                );
                ExitCode::from(78)
            }
        },
    }
}

use std::{fs::File, io::Read, path::Path, process::ExitCode};
use tokenforge_gateway::{Gateway, GatewayError, Result, secret};
use tokenforge_protocol::{self as p, Policy};

#[cfg(unix)]
fn command(args: &[String]) -> Result<()> {
    match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        [
            "serve-local",
            "--policy",
            file,
            "--context-key",
            context,
            "--nonce-key",
            nonce,
            "--redis-socket",
            redis,
            "--origin-socket",
            origin,
            "--socket-dir",
            directory,
        ] => {
            let mut bytes = Vec::new();
            File::open(file)
                .map_err(|_| GatewayError::Configuration)?
                .take(65537)
                .read_to_end(&mut bytes)
                .map_err(|_| GatewayError::Configuration)?;
            let policy: Policy = p::decode(&bytes)?;
            let gateway = Gateway::open(
                &policy,
                secret(Path::new(context))?,
                secret(Path::new(nonce))?,
                Path::new(redis),
            )?;
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .max_blocking_threads(4)
                .enable_all()
                .build()
                .map_err(|_| GatewayError::Configuration)?;
            runtime.block_on(tokenforge_gateway::server::serve_local(
                gateway,
                Path::new(origin),
                Path::new(directory),
            ))
        }
        _ => Err(GatewayError::Configuration),
    }
}
#[cfg(not(unix))]
fn command(_: &[String]) -> Result<()> {
    Err(GatewayError::Configuration)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [arg] if arg == "--help" || arg == "-h" => {
            println!(
                "TokenForge gateway\n\nLinux local component command (fixed option order):\n  serve-local --policy FILE --context-key FILE --nonce-key FILE --redis-socket FILE --origin-socket FILE --socket-dir ABS_DIR\n\nRequires an independently staged, unused Redis guard. No automatic initialization, TCP/TLS listener or whole-product readiness."
            );
            ExitCode::SUCCESS
        }
        [arg] if arg == "--version" || arg == "-V" => {
            println!("tokenforge-gateway {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        _ => match command(&args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => {
                eprintln!(
                    "gateway-command-refused; verify private configuration, staged guard and command usage"
                );
                ExitCode::from(78)
            }
        },
    }
}

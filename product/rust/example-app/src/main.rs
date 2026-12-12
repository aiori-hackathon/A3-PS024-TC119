use std::process::ExitCode;

#[cfg(unix)]
fn command(args: &[String]) -> tokenforge_example_app::Result<()> {
    use std::{fs, io::Read, path::Path};
    use tokenforge_example_app::{App, AppError};
    match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["serve-origin", "--origin-dir", directory, tail @ ..] => {
            let observer = match tail {
                [] => None,
                ["--observer-dir", path] => Some(Path::new(path)),
                _ => return Err(AppError::Configuration),
            };
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .map_err(|_| AppError::Configuration)?;
            runtime.block_on(tokenforge_example_app::resource::serve_observed(
                Path::new(directory),
                observer,
            ))
        }
        [
            mode,
            "--policy",
            policy,
            "--app-origin",
            origin,
            "--inventory",
            inventory,
            "--assets",
            assets,
            "--admission-socket",
            admission,
            "--issuer-socket",
            issuer,
            "--gateway-socket",
            gateway,
            "--public-dir",
            public,
            tail @ ..,
        ] if *mode == "serve-local" || *mode == "serve-app" => {
            let origin_directory = match (*mode, tail) {
                ("serve-local", ["--origin-dir", directory]) => Some(Path::new(directory)),
                ("serve-app", []) => None,
                _ => return Err(AppError::Configuration),
            };
            let mut bytes = Vec::new();
            fs::File::open(policy)
                .map_err(|_| AppError::Configuration)?
                .take(65537)
                .read_to_end(&mut bytes)
                .map_err(|_| AppError::Configuration)?;
            let policy = tokenforge_protocol::decode(&bytes)?;
            let app = App::load(
                policy,
                origin.to_string(),
                Path::new(inventory),
                Path::new(assets),
                admission.into(),
            )?;
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .map_err(|_| AppError::Configuration)?;
            if let Some(private) = origin_directory {
                runtime.block_on(tokenforge_example_app::server::serve_local(
                    app,
                    Path::new(public),
                    private,
                    issuer.into(),
                    gateway.into(),
                ))
            } else {
                runtime.block_on(tokenforge_example_app::server::serve_app(
                    app,
                    Path::new(public),
                    issuer.into(),
                    gateway.into(),
                ))
            }
        }
        _ => Err(AppError::Configuration),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [arg] if arg == "--help" || arg == "-h" => {
            println!(
                "TokenForge example application\n\nLinux command, fixed option order:\n  serve-local --policy FILE --app-origin HTTPS_ORIGIN --inventory FILE --assets DIR --admission-socket FILE --issuer-socket FILE --gateway-socket FILE --public-dir ABS_DIR --origin-dir ABS_DIR\n  serve-app (same options as serve-local, without --origin-dir)\n  serve-origin --origin-dir ABS_DIR\n\nPermissioned local component only. No TCP/TLS listener, public onboarding inventory or lifecycle activation."
            );
            ExitCode::SUCCESS
        }
        [arg] if arg == "--version" || arg == "-V" => {
            println!("tokenforge-example-app {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        _ => {
            #[cfg(unix)]
            let result = command(&args);
            #[cfg(not(unix))]
            let result = Err::<(), _>(());
            match result {
                Ok(()) => ExitCode::SUCCESS,
                Err(_) => {
                    eprintln!(
                        "example-command-refused; verify private configuration and command usage"
                    );
                    ExitCode::from(78)
                }
            }
        }
    }
}

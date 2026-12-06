use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [arg] if arg == "--help" || arg == "-h" => {
            println!(
                "TokenForge example application\n\nUsage: tokenforge-example-app --help | --version\n\nBootstrap only: application sessions, admission and the protected resource are not implemented."
            );
            ExitCode::SUCCESS
        }
        [arg] if arg == "--version" || arg == "-V" => {
            println!(
                "tokenforge-example-app {} (bootstrap)",
                env!("CARGO_PKG_VERSION")
            );
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!(
                "Example startup unavailable: application implementation is pending. No listener started."
            );
            ExitCode::from(78)
        }
    }
}

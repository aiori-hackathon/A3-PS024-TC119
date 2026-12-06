use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [arg] if arg == "--help" || arg == "-h" => {
            println!(
                "TokenForge issuer\n\nUsage: tokenforge-issuer --help | --version\n\nBootstrap only: issuance and durable admission are not implemented."
            );
            ExitCode::SUCCESS
        }
        [arg] if arg == "--version" || arg == "-V" => {
            println!(
                "tokenforge-issuer {} (bootstrap)",
                env!("CARGO_PKG_VERSION")
            );
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!(
                "Issuer startup unavailable: service implementation is pending. No listener started."
            );
            ExitCode::from(78)
        }
    }
}

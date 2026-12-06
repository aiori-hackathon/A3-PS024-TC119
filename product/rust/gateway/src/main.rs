use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [arg] if arg == "--help" || arg == "-h" => {
            println!(
                "TokenForge gateway\n\nUsage: tokenforge-gateway --help | --version\n\nBootstrap only: holder verification and protected forwarding are not implemented."
            );
            ExitCode::SUCCESS
        }
        [arg] if arg == "--version" || arg == "-V" => {
            println!(
                "tokenforge-gateway {} (bootstrap)",
                env!("CARGO_PKG_VERSION")
            );
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!(
                "Gateway startup unavailable: service implementation is pending. No listener started."
            );
            ExitCode::from(78)
        }
    }
}

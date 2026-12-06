use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [arg] if arg == "--help" || arg == "-h" => {
            println!(
                "TokenForge administration\n\nUsage: tokenforge-admin --help | --version\n\nBootstrap only: activation, rotation and recovery commands are not implemented."
            );
            ExitCode::SUCCESS
        }
        [arg] if arg == "--version" || arg == "-V" => {
            println!("tokenforge-admin {} (bootstrap)", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!(
                "Administration unavailable: command implementation is pending. No state changed."
            );
            ExitCode::from(78)
        }
    }
}

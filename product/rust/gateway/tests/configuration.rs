#![cfg(unix)]
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt, symlink},
    path::PathBuf,
};
use tokenforge_gateway::{Gateway, GatewayError, secret};
use tokenforge_protocol as p;
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let mut r = [0; 16];
        getrandom::fill(&mut r).unwrap();
        let path = std::env::temp_dir().join(format!("tokenforge-gateway-{}", p::hex(&r)));
        fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        if self.0.parent() == Some(std::env::temp_dir().as_path())
            && self
                .0
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("tokenforge-gateway-")
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
fn policy() -> p::Policy {
    let f: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap();
    serde_json::from_value(f["messages"]["Policy"].clone()).unwrap()
}
#[test]
fn secret_files_are_private_canonical_and_exact_length() {
    let t = Temp::new();
    let path = t.0.join("context.key");
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&path)
        .unwrap();
    file.write_all(&[1; 32]).unwrap();
    drop(file);
    assert!(secret(&path).is_ok());
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(matches!(secret(&path), Err(GatewayError::Configuration)));
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    let alias = t.0.join("alias.key");
    symlink(&path, &alias).unwrap();
    assert!(secret(&alias).is_err());
    fs::write(&path, [1; 33]).unwrap();
    assert!(secret(&path).is_err());
    fs::write(&path, [1; 31]).unwrap();
    assert!(secret(&path).is_err());
}
#[test]
fn startup_refuses_missing_redis_and_reused_or_short_secret_keys() {
    let t = Temp::new();
    let socket = t.0.join("redis.sock");
    let policy = policy();
    assert!(matches!(
        Gateway::open(&policy, vec![1; 32], vec![1; 32], &socket),
        Err(GatewayError::Configuration)
    ));
    assert!(matches!(
        Gateway::open(&policy, vec![1; 31], vec![2; 32], &socket),
        Err(GatewayError::Configuration)
    ));
    assert!(matches!(
        Gateway::open(&policy, vec![1; 32], vec![2; 32], &socket),
        Err(GatewayError::Uncertain)
    ));
    assert!(!socket.exists());
    assert_eq!(fs::read_dir(&t.0).unwrap().count(), 0);
}

#[test]
fn unresponsive_redis_startup_has_a_caller_deadline() {
    let t = Temp::new();
    let socket = t.0.join("redis.sock");
    // Listening but never accepting/responding simulates a stalled dependency.
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let start = std::time::Instant::now();
    assert!(matches!(
        tokenforge_gateway::replay::connect(&socket),
        Err(GatewayError::Uncertain)
    ));
    assert!(
        start.elapsed() < std::time::Duration::from_secs(2),
        "startup was not bounded"
    );
    drop(listener);
}

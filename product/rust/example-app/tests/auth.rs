#![cfg(unix)]
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::PathBuf,
};
use tokenforge_example_app::{App, AppError};
use tokenforge_protocol as p;
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        if self.0.parent() == Some(std::env::temp_dir().as_path())
            && self
                .0
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("tokenforge-app-")
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
fn app() -> (Temp, App) {
    let (root, app, _) = app_with_policy(false);
    (root, app)
}
fn app_with_policy(rolling: bool) -> (Temp, App, u64) {
    let mut r = [0; 16];
    getrandom::fill(&mut r).unwrap();
    let root = Temp(std::env::temp_dir().join(format!("tokenforge-app-{}", p::hex(&r))));
    fs::DirBuilder::new().mode(0o700).create(&root.0).unwrap();
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap();
    let mut policy: p::Policy =
        serde_json::from_value(fixture["messages"]["Policy"].clone()).unwrap();
    policy.window_start_ms = tokenforge_example_app::now().unwrap() - 1000;
    policy.window_end_ms = policy.window_start_ms + 300000;
    if rolling {
        policy.window_end_ms = policy.window_start_ms + 3600000;
        policy.rolling = Some(p::RollingPolicy {
            version: 1,
            quota_anchor_ms: policy.window_start_ms,
            quota_period_ms: 60000,
            voucher_ttl_ms: 30000,
            token_ttl_ms: 120000,
        });
    }
    policy.quota_epoch_id = p::epoch_id(
        &policy.service_id,
        policy.window_start_ms,
        if rolling {
            policy.window_start_ms + 60000
        } else {
            policy.window_end_ms
        },
    )
    .unwrap();
    let inventory = serde_json::json!({"accounts":[{"code_hash":p::hash("01".repeat(32).as_bytes()),"principal":"11".repeat(16)},{"code_hash":p::hash("02".repeat(32).as_bytes()),"principal":"11".repeat(16)}]});
    let path = root.0.join("inventory.json");
    fs::OpenOptions::new()
        .mode(0o600)
        .create_new(true)
        .write(true)
        .open(&path)
        .unwrap()
        .write_all(&p::canonical(&inventory).unwrap())
        .unwrap();
    for file in ["index.html", "app.js", "style.css"] {
        fs::write(root.0.join(file), "synthetic test asset").unwrap();
    }
    let end = policy.window_end_ms;
    let app = App::load(
        policy,
        "https://app.example".into(),
        &path,
        &root.0,
        root.0.join("admission.sock"),
    )
    .unwrap();
    (root, app, end)
}
#[test]
fn rolling_authentication_is_bounded_by_generation_not_quota_period() {
    let (_root, app, end) = app_with_policy(true);
    let (_, info) = app.login(&"01".repeat(32)).unwrap();
    assert_eq!(info["expires_ms"].as_u64(), Some(end));
}
#[test]
fn aliases_resolve_to_one_private_principal_and_csrf_is_required() {
    let (_root, app) = app();
    let (a, info) = app.login(&"01".repeat(32)).unwrap();
    let (b, other) = app.login(&"02".repeat(32)).unwrap();
    assert_eq!(
        app.principal(&a, info["csrf"].as_str().unwrap()).unwrap(),
        app.principal(&b, other["csrf"].as_str().unwrap()).unwrap()
    );
    assert!(matches!(
        app.principal(&a, &"00".repeat(32)),
        Err(AppError::Denied)
    ));
    assert!(matches!(
        app.session(&"ff".repeat(32)),
        Err(AppError::SignIn)
    ));
    app.logout(&a, info["csrf"].as_str().unwrap()).unwrap();
    assert!(matches!(app.session(&a), Err(AppError::SignIn)));
    assert!(app.session(&b).is_ok());
}
#[test]
fn inventory_and_session_capacity_are_not_public_enrollment() {
    let (_root, app) = app();
    assert!(matches!(app.login(&"ff".repeat(32)), Err(AppError::Denied)));
    for _ in 0..4 {
        app.login(&"01".repeat(32)).unwrap();
    }
    assert!(matches!(app.login(&"02".repeat(32)), Err(AppError::Busy)));
}

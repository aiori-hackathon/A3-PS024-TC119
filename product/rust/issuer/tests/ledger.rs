#![cfg(unix)]
use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::PathBuf,
    process::Command,
    sync::{Arc, Barrier, Mutex},
    thread,
};
use tokenforge_issuer::{Allocation, Ledger, LedgerError, ReserveOutcome};
use tokenforge_protocol::{self as p, GrantAck, IssueRequest, Policy, RegisterGrant};

// fork/exec can briefly inherit another test's flock descriptors before CLOEXEC
// closes them. Isolate only process creation; ordinary ledger tests and the
// explicit 20-thread registration race retain their concurrency.
static PROCESS_CREATION: std::sync::RwLock<()> = std::sync::RwLock::new(());

fn fixture() -> serde_json::Value {
    serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap()
}
fn policy() -> Policy {
    serde_json::from_value(fixture()["messages"]["Policy"].clone()).unwrap()
}
fn now() -> u64 {
    fixture()["now_ms"].as_u64().unwrap()
}
fn registration(n: u64) -> RegisterGrant {
    let mut r: RegisterGrant =
        serde_json::from_value(fixture()["messages"]["RegisterGrant"].clone()).unwrap();
    r.descriptor.registration_id = format!("{n:032x}");
    r.descriptor.operation_id = format!("{:032x}", n + 100);
    r.descriptor.voucher_commitment = p::hash(&[n as u8; 32]);
    r
}
fn request(r: &RegisterGrant, ack: &GrantAck, n: u64) -> IssueRequest {
    let mut q: IssueRequest =
        serde_json::from_value(fixture()["messages"]["IssueRequest"].clone()).unwrap();
    q.grant_id = ack.grant_id.clone();
    q.descriptor = r.descriptor.clone();
    q.voucher_b64url = p::b64(&[n as u8; 32]);
    q
}
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let mut random = [0; 16];
        getrandom::fill(&mut random).unwrap();
        Self(std::env::temp_dir().join(format!(
            "tokenforge-ledger-{}-{}",
            std::process::id(),
            p::hex(&random)
        )))
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        if self.0.parent() == Some(std::env::temp_dir().as_path()) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

#[test]
fn settings_registration_restart_and_exact_reservation() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let policy = policy();
    let r = registration(1);
    let mut db = Ledger::create(&dir.0, &policy, now()).unwrap();
    let status = db.status().unwrap();
    assert!(status.wal && status.synchronous_full);
    assert!(rusqlite::version_number() >= 3_051_003);
    let ack = db.register(&r, now()).unwrap();
    let wire = p::encode(&ack).unwrap();
    assert_eq!(p::encode(&db.register(&r, now()).unwrap()).unwrap(), wire);
    assert_eq!(
        db.allocation(&r.admission_principal).unwrap(),
        Allocation {
            quota: 5,
            allocated: 2,
            reserved: 0
        }
    );
    let issue = request(&r, &ack, 1);
    assert_eq!(db.reserve(&issue, now()).unwrap(), ReserveOutcome::Reserved);
    assert_eq!(db.reserve(&issue, now()).unwrap(), ReserveOutcome::Pending);
    assert_eq!(
        db.allocation(&r.admission_principal).unwrap(),
        Allocation {
            quota: 5,
            allocated: 2,
            reserved: 2
        }
    );
    drop(db);
    let mut db = Ledger::open(&dir.0, &policy, now() + 1).unwrap();
    assert_eq!(
        p::encode(&db.register(&r, now() + 1).unwrap()).unwrap(),
        wire
    );
    assert_eq!(
        db.reserve(&issue, now() + 1).unwrap(),
        ReserveOutcome::Pending
    );
    assert_eq!(db.status().unwrap().grants, 1);
    assert_eq!(db.status().unwrap().reservations, 1);
    println!(
        "SQLite {}: WAL/FULL, durable ACK and reservation verified",
        db.status().unwrap().sqlite_version
    );
}

#[test]
fn concurrent_identical_registration_has_one_ack_and_allocation() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let shared = Arc::new(Mutex::new(
        Ledger::create(&dir.0, &policy(), now()).unwrap(),
    ));
    let barrier = Arc::new(Barrier::new(20));
    let mut handles = vec![];
    for _ in 0..20 {
        let db = shared.clone();
        let barrier = barrier.clone();
        handles.push(thread::spawn(move || {
            barrier.wait();
            p::encode(
                &db.lock()
                    .unwrap()
                    .register(&registration(1), now())
                    .unwrap(),
            )
            .unwrap()
        }));
    }
    let replies: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert!(replies.iter().all(|x| x == &replies[0]));
    let db = shared.lock().unwrap();
    assert_eq!(db.status().unwrap().grants, 1);
    assert_eq!(
        db.allocation(&registration(1).admission_principal)
            .unwrap()
            .allocated,
        2
    );
}

#[test]
fn quota_budget_and_immutable_registration_constraints() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let mut db = Ledger::create(&dir.0, &policy(), now()).unwrap();
    let r = registration(1);
    let ack = db.register(&r, now()).unwrap();
    let mut changed = r.clone();
    changed.descriptor.batch_digest = "ff".repeat(32);
    assert!(matches!(
        db.register(&changed, now()),
        Err(LedgerError::Conflict)
    ));
    changed = r.clone();
    changed.admission_principal = "ee".repeat(16);
    assert!(matches!(
        db.register(&changed, now()),
        Err(LedgerError::Conflict)
    ));
    changed = registration(2);
    changed.descriptor.operation_id = r.descriptor.operation_id.clone();
    assert!(matches!(
        db.register(&changed, now()),
        Err(LedgerError::Conflict)
    ));
    changed = registration(2);
    changed.descriptor.voucher_commitment = r.descriptor.voucher_commitment.clone();
    assert!(matches!(
        db.register(&changed, now()),
        Err(LedgerError::Conflict)
    ));
    db.register(&registration(2), now()).unwrap();
    assert!(matches!(
        db.register(&registration(3), now()),
        Err(LedgerError::Denied)
    ));
    assert_eq!(db.allocation(&r.admission_principal).unwrap().allocated, 4);
    assert_eq!(db.status().unwrap().grants, 2);
    assert_eq!(
        p::encode(&db.register(&r, now()).unwrap()).unwrap(),
        p::encode(&ack).unwrap()
    );
    drop(db);
    let db = Ledger::open(&dir.0, &policy(), now() + 1).unwrap();
    assert_eq!(db.allocation(&r.admission_principal).unwrap().allocated, 4);
}

#[test]
fn voucher_substitution_and_changed_operation_do_not_pin_owner() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let policy = policy();
    let mut db = Ledger::create(&dir.0, &policy, now()).unwrap();
    let r = registration(1);
    let ack = db.register(&r, now()).unwrap();
    let owner = request(&r, &ack, 1);
    let mut thief = owner.clone();
    thief.blinded_requests_b64url.reverse();
    thief.descriptor.batch_digest =
        p::batch_digest(&policy, &thief.blinded_requests_b64url).unwrap();
    assert!(matches!(
        db.reserve(&thief, now()),
        Err(LedgerError::Conflict)
    ));
    thief = owner.clone();
    thief.descriptor.operation_id = "ee".repeat(16);
    assert!(matches!(
        db.reserve(&thief, now()),
        Err(LedgerError::Conflict)
    ));
    thief = owner.clone();
    thief.voucher_b64url = p::b64(&[2; 32]);
    assert!(db.reserve(&thief, now()).is_err());
    thief = owner.clone();
    thief.grant_id = "ff".repeat(16);
    assert!(matches!(
        db.reserve(&thief, now()),
        Err(LedgerError::Denied)
    ));
    assert_eq!(db.status().unwrap().reservations, 0);
    assert_eq!(db.allocation(&r.admission_principal).unwrap().reserved, 0);
    assert_eq!(db.reserve(&owner, now()).unwrap(), ReserveOutcome::Reserved);
    assert_eq!(db.reserve(&owner, now()).unwrap(), ReserveOutcome::Pending);
    assert_eq!(db.allocation(&r.admission_principal).unwrap().allocated, 2);
}

#[test]
fn explicit_open_never_recreates_and_policy_changes_never_refill() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let missing = Temp::new();
    assert!(matches!(
        Ledger::open(&missing.0, &policy(), now()),
        Err(LedgerError::Uninitialized)
    ));
    assert!(!missing.0.exists());
    let dir = Temp::new();
    let mut db = Ledger::create(&dir.0, &policy(), now()).unwrap();
    db.register(&registration(1), now()).unwrap();
    drop(db);
    assert!(matches!(
        Ledger::create(&dir.0, &policy(), now()),
        Err(LedgerError::AlreadyInitialized)
    ));
    let mut changed = policy();
    changed.generation_id = "ff".repeat(16);
    assert_eq!(
        Ledger::open(&dir.0, &changed, now()).err(),
        Some(LedgerError::PolicyMismatch)
    );
    changed = policy();
    changed.quota = 6;
    assert!(matches!(
        Ledger::open(&dir.0, &changed, now()),
        Err(LedgerError::PolicyMismatch)
    ));
    let db = Ledger::open(&dir.0, &policy(), now()).unwrap();
    assert_eq!(
        db.allocation(&registration(1).admission_principal)
            .unwrap()
            .allocated,
        2
    );
    drop(db);
    fs::remove_file(dir.0.join("ledger.sqlite3")).unwrap();
    assert!(Ledger::open(&dir.0, &policy(), now()).is_err());
    assert!(!dir.0.join("ledger.sqlite3").exists());
}

#[test]
fn window_denial_and_clock_regression_are_persisted() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let policy = policy();
    let mut db = Ledger::create(&dir.0, &policy, now()).unwrap();
    assert!(matches!(
        db.register(&registration(1), policy.window_end_ms),
        Err(LedgerError::WindowClosed)
    ));
    assert!(matches!(
        db.register(&registration(1), policy.window_end_ms - 1),
        Err(LedgerError::UnsafeClock)
    ));
    assert!(matches!(db.status(), Err(LedgerError::Faulted)));
    drop(db);
    assert_eq!(
        Ledger::open(&dir.0, &policy, policy.window_end_ms + 1).err(),
        Some(LedgerError::Faulted)
    );
}

#[test]
fn retirement_is_durable_and_does_not_release_budget() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let policy = policy();
    let mut db = Ledger::create(&dir.0, &policy, now()).unwrap();
    let r = registration(1);
    let ack = db.register(&r, now()).unwrap();
    let issue = request(&r, &ack, 1);
    db.retire(now() + 1).unwrap();
    assert!(matches!(
        db.register(&r, now() + 1),
        Err(LedgerError::Retired)
    ));
    assert!(matches!(
        db.reserve(&issue, now() + 1),
        Err(LedgerError::Retired)
    ));
    assert_eq!(db.allocation(&r.admission_principal).unwrap().allocated, 2);
    drop(db);
    let mut db = Ledger::open(&dir.0, &policy, now() + 2).unwrap();
    assert!(db.status().unwrap().retired);
    assert!(db.register(&registration(2), now() + 2).is_err());
}

#[test]
fn private_paths_and_unknown_schema_are_refused() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let db = Ledger::create(&dir.0, &policy(), now()).unwrap();
    assert_eq!(
        fs::metadata(&dir.0).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        fs::metadata(dir.0.join("ledger.sqlite3"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    drop(db);
    let conn = rusqlite::Connection::open(dir.0.join("ledger.sqlite3")).unwrap();
    conn.execute_batch("CREATE TABLE unexpected(x INTEGER);")
        .unwrap();
    drop(conn);
    assert!(matches!(
        Ledger::open(&dir.0, &policy(), now()),
        Err(LedgerError::Storage)
    ));
    let real = Temp::new();
    let db = Ledger::create(&real.0, &policy(), now()).unwrap();
    drop(db);
    let alias = Temp::new();
    symlink(&real.0, &alias.0).unwrap();
    assert!(matches!(
        Ledger::open(&alias.0, &policy(), now()),
        Err(LedgerError::UnsafePath)
    ));
    fs::remove_file(&alias.0).unwrap();
    fs::set_permissions(&real.0, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(
        Ledger::open(&real.0, &policy(), now()),
        Err(LedgerError::UnsafePath)
    ));
    fs::set_permissions(&real.0, fs::Permissions::from_mode(0o700)).unwrap();
}

#[test]
fn second_process_cannot_become_another_issuer() {
    let _isolation = PROCESS_CREATION.write().unwrap();
    let dir = Temp::new();
    let db = Ledger::create(&dir.0, &policy(), now()).unwrap();
    assert!(matches!(
        Ledger::open(&dir.0, &policy(), now()),
        Err(LedgerError::AlreadyOpen)
    ));
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", "process_driver", "--nocapture"])
        .env("TOKENFORGE_LEDGER_TEST_MODE", "owner-denied")
        .env("TOKENFORGE_LEDGER_TEST_PATH", &dir.0)
        .output()
        .unwrap();
    assert!(out.status.success(), "child ownership check failed");
    drop(db);
    Ledger::open(&dir.0, &policy(), now()).unwrap();
}

#[test]
fn plaintext_voucher_is_not_stored_and_corrupt_ack_faults_closed() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let policy = policy();
    let mut db = Ledger::create(&dir.0, &policy, now()).unwrap();
    let r = registration(1);
    let mut ack = db.register(&r, now()).unwrap();
    let q = request(&r, &ack, 1);
    db.reserve(&q, now()).unwrap();
    let raw = [1_u8; 32];
    let encoded = p::b64(&raw);
    let hex = p::hex(&raw);
    for name in ["ledger.sqlite3", "ledger.sqlite3-wal"] {
        if let Ok(bytes) = fs::read(dir.0.join(name)) {
            assert!(!bytes.windows(raw.len()).any(|w| w == raw));
            assert!(
                !bytes
                    .windows(encoded.len())
                    .any(|w| w == encoded.as_bytes())
            );
            assert!(!bytes.windows(hex.len()).any(|w| w == hex.as_bytes()));
        }
    }
    // Simulate a semantically corrupt stored ACK, not an application endpoint.
    let conn = rusqlite::Connection::open(dir.0.join("ledger.sqlite3")).unwrap();
    conn.pragma_update(None, "synchronous", "FULL").unwrap();
    ack.grant_id = "ff".repeat(16);
    conn.execute(
        "UPDATE grants SET ack_json=?1 WHERE registration_id=?2",
        rusqlite::params![p::encode(&ack).unwrap(), r.descriptor.registration_id],
    )
    .unwrap();
    drop(conn);
    assert!(matches!(db.register(&r, now()), Err(LedgerError::Storage)));
    assert!(matches!(db.reserve(&q, now()), Err(LedgerError::Faulted)));
    drop(db);
    assert!(matches!(
        Ledger::open(&dir.0, &policy, now()),
        Err(LedgerError::Faulted)
    ));
}

#[test]
fn unsafe_clock_and_sqlite_sidecar_symlinks_are_rejected() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let mut db = Ledger::create(&dir.0, &policy(), now()).unwrap();
    assert!(matches!(
        db.register(&registration(1), u64::MAX),
        Err(LedgerError::UnsafeClock)
    ));
    assert!(matches!(
        db.register(&registration(1), now()),
        Err(LedgerError::Faulted)
    ));
    drop(db);
    assert_eq!(
        Ledger::open(&dir.0, &policy(), now()).err(),
        Some(LedgerError::Faulted)
    );
    let other = Temp::new();
    let db = Ledger::create(&other.0, &policy(), now()).unwrap();
    drop(db);
    let canary = other.0.join("canary");
    fs::write(&canary, b"unchanged").unwrap();
    symlink(&canary, other.0.join("ledger.sqlite3-wal")).unwrap();
    assert!(matches!(
        Ledger::open(&other.0, &policy(), now()),
        Err(LedgerError::UnsafePath)
    ));
    assert_eq!(fs::read(&canary).unwrap(), b"unchanged");
}

#[test]
#[ignore = "private helper invoked by process/volume tests, never a production entry point"]
fn process_driver() {
    let path = PathBuf::from(std::env::var("TOKENFORGE_LEDGER_TEST_PATH").expect("test path"));
    match std::env::var("TOKENFORGE_LEDGER_TEST_MODE")
        .unwrap()
        .as_str()
    {
        "owner-denied" => assert!(matches!(
            Ledger::open(&path, &policy(), now()),
            Err(LedgerError::AlreadyOpen)
        )),
        "persist-create" => {
            assert!(
                path.starts_with("/ledger-tests/")
                    && path
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("run-")
            );
            let mut db = Ledger::create(&path, &policy(), now()).unwrap();
            let r = registration(1);
            let ack = db.register(&r, now()).unwrap();
            fs::write(path.join("expected-ack.json"), p::encode(&ack).unwrap()).unwrap();
            assert_eq!(
                db.reserve(&request(&r, &ack, 1), now()).unwrap(),
                ReserveOutcome::Reserved
            );
        }
        "persist-open" => {
            assert!(path.starts_with("/ledger-tests/"));
            let mut db = Ledger::open(&path, &policy(), now() + 1).unwrap();
            let r = registration(1);
            let ack = db.register(&r, now() + 1).unwrap();
            assert_eq!(
                fs::read(path.join("expected-ack.json")).unwrap(),
                p::encode(&ack).unwrap()
            );
            assert_eq!(
                db.reserve(&request(&r, &ack, 1), now() + 1).unwrap(),
                ReserveOutcome::Pending
            );
            assert_eq!(
                db.allocation(&r.admission_principal).unwrap(),
                Allocation {
                    quota: 5,
                    allocated: 2,
                    reserved: 2
                }
            );
            println!(
                "separate-container SQLite {} reopen: one grant, one reservation, same ACK",
                db.status().unwrap().sqlite_version
            );
            drop(db);
            assert_eq!(path.parent(), Some(std::path::Path::new("/ledger-tests")));
            assert_eq!(fs::canonicalize(&path).unwrap(), path);
            assert!(
                path.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("run-")
            );
            fs::remove_dir_all(&path).unwrap();
        }
        _ => panic!("unknown test mode"),
    }
}

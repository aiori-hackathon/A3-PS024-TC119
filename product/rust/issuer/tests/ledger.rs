#![cfg(unix)]
use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::PathBuf,
    process::Command,
    sync::{Arc, Barrier, Mutex},
    thread,
};
use tokenforge_issuer::{Allocation, BackendDetails, Ledger, LedgerError, ReserveOutcome};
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
    let sqlite_version = match &status.details {
        BackendDetails::Sqlite {
            sqlite_version,
            wal,
            synchronous_full,
        } => {
            assert!(*wal && *synchronous_full);
            sqlite_version.clone()
        }
        BackendDetails::Redis { .. } => panic!("expected sqlite status"),
    };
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
        sqlite_version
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
            let ver = match &db.status().unwrap().details {
                BackendDetails::Sqlite { sqlite_version, .. } => sqlite_version.clone(),
                BackendDetails::Redis { .. } => panic!("expected sqlite status"),
            };
            println!(
                "separate-container SQLite {} reopen: one grant, one reservation, same ACK",
                ver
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

#[test]
fn rolling_quota_voucher_and_restart_are_independent() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let mut p = policy();
    let anchor = p.window_start_ms;
    p.rolling = Some(tokenforge_protocol::RollingPolicy {
        version: 1,
        quota_anchor_ms: anchor,
        quota_period_ms: 10000,
        voucher_ttl_ms: 20000,
        token_ttl_ms: 30000,
    });
    p.quota = registration(1).descriptor.batch_count;
    p.quota_epoch_id =
        tokenforge_protocol::epoch_id(&p.service_id, anchor, anchor + 10000).unwrap();
    let make = |n, time| {
        let mut r = registration(n);
        r.descriptor.policy_digest = tokenforge_protocol::policy_digest(&p).unwrap();
        r.descriptor.quota_epoch_id = tokenforge_protocol::quota_epoch(&p, time).unwrap();
        let q: IssueRequest =
            serde_json::from_value(fixture()["messages"]["IssueRequest"].clone()).unwrap();
        r.descriptor.batch_digest =
            tokenforge_protocol::batch_digest(&p, &q.blinded_requests_b64url).unwrap();
        r
    };
    let time = anchor + 9000;
    let r = make(1, time);
    let mut db = Ledger::create(&dir.0, &p, time).unwrap();
    let ack = db.register(&r, time).unwrap();
    assert_eq!(ack.expires_ms, time + 20000);
    assert!(matches!(
        db.register(&make(2, time), time),
        Err(LedgerError::Denied)
    ));
    drop(db);
    let mut db = Ledger::open(&dir.0, &p, anchor + 10000).unwrap();
    assert_eq!(
        db.allocation_at(&r.admission_principal, anchor + 10000)
            .unwrap()
            .allocated,
        0
    );
    assert!(matches!(
        db.register(&make(2, time), anchor + 10000),
        Err(LedgerError::Denied)
    ));
    assert_eq!(
        tokenforge_protocol::encode(&db.register(&r, anchor + 10000).unwrap()).unwrap(),
        tokenforge_protocol::encode(&ack).unwrap()
    );
    let fresh = make(3, anchor + 10000);
    db.register(&fresh, anchor + 10000).unwrap();
    assert!(matches!(
        db.register(&make(4, anchor + 10000), anchor + 10000),
        Err(LedgerError::Denied)
    ));
    let q = request(&r, &ack, 1);
    assert_eq!(
        db.reserve(&q, anchor + 10001).unwrap(),
        ReserveOutcome::Reserved
    );
    assert!(matches!(
        db.reserve(&q, ack.expires_ms),
        Err(LedgerError::WindowClosed)
    ));
    assert!(matches!(
        db.register(&r, ack.expires_ms),
        Err(LedgerError::WindowClosed)
    ));
    drop(db);
    let _db = Ledger::open(&dir.0, &p, ack.expires_ms + 1).unwrap();
}

#[test]
fn voucher_expiry_does_not_refund_same_period_quota() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let mut p = policy();
    let t = p.window_start_ms + 100;
    p.rolling = Some(tokenforge_protocol::RollingPolicy {
        version: 1,
        quota_anchor_ms: p.window_start_ms,
        quota_period_ms: 10000,
        voucher_ttl_ms: 1000,
        token_ttl_ms: 30000,
    });
    p.quota = registration(1).descriptor.batch_count;
    p.quota_epoch_id = tokenforge_protocol::quota_epoch(&p, t).unwrap();
    let make = |n| {
        let mut r = registration(n);
        r.descriptor.policy_digest = tokenforge_protocol::policy_digest(&p).unwrap();
        r.descriptor.quota_epoch_id = p.quota_epoch_id.clone();
        r
    };
    let mut db = Ledger::create(&dir.0, &p, t).unwrap();
    let r = make(1);
    let ack = db.register(&r, t).unwrap();
    assert!(matches!(
        db.register(&r, ack.expires_ms),
        Err(LedgerError::WindowClosed)
    ));
    assert!(matches!(
        db.register(&make(2), ack.expires_ms),
        Err(LedgerError::Denied)
    ));
    let mut wrong = make(3);
    wrong.descriptor.quota_epoch_id = tokenforge_protocol::quota_epoch(&p, t + 10000).unwrap();
    assert!(matches!(
        db.register(&wrong, ack.expires_ms),
        Err(LedgerError::Denied)
    ));
}

#[test]
fn rolling_rotation_preserves_schedule_and_active_period_budget() {
    let _isolation = PROCESS_CREATION.read().unwrap();
    let dir = Temp::new();
    let keys = Temp::new();
    let mut p = policy();
    let t = p.window_start_ms + 9000;
    p.rolling = Some(tokenforge_protocol::RollingPolicy {
        version: 1,
        quota_anchor_ms: p.window_start_ms,
        quota_period_ms: 10000,
        voucher_ttl_ms: 20000,
        token_ttl_ms: 30000,
    });
    p.quota = registration(1).descriptor.batch_count;
    p.quota_epoch_id = tokenforge_protocol::quota_epoch(&p, t).unwrap();
    let mut db = Ledger::create(&dir.0, &p, t).unwrap();
    db.stage_initial(&[1; 32], &[2; 32], t).unwrap();
    db.activate_generation(t).unwrap();
    let mut r = registration(1);
    r.descriptor.policy_digest = tokenforge_protocol::policy_digest(&p).unwrap();
    r.descriptor.quota_epoch_id = p.quota_epoch_id.clone();
    db.register(&r, t).unwrap();
    db.begin_revoke(t).unwrap();
    db.finish_fence(t).unwrap();
    tokenforge_issuer::generate_key(&keys.0).unwrap();
    let public = fs::read(keys.0.join("issuer-public.spki")).unwrap();
    let mut next = p.clone();
    next.generation_id = "77".repeat(16);
    next.issuer_key_id = tokenforge_protocol::hash(&public);
    next.issuer_key_spki_b64url = tokenforge_protocol::b64(&public);
    next.window_start_ms += 1000;
    next.window_end_ms += 1000;
    let mut changed = next.clone();
    changed.rolling.as_mut().unwrap().quota_period_ms = 20000;
    changed.quota_epoch_id = tokenforge_protocol::quota_epoch(&changed, t).unwrap();
    assert!(db.stage_successor(&changed, &[3; 32], &[4; 32], t).is_err());
    db.stage_successor(&next, &[3; 32], &[4; 32], t).unwrap();
    drop(db);
    let mut db = Ledger::open(&dir.0, &next, t).unwrap();
    db.activate_generation(t).unwrap();
    let mut r = registration(2);
    r.descriptor.policy_digest = tokenforge_protocol::policy_digest(&next).unwrap();
    r.descriptor.generation_id = next.generation_id.clone();
    r.descriptor.issuer_key_id = next.issuer_key_id.clone();
    r.descriptor.quota_epoch_id = tokenforge_protocol::quota_epoch(&next, t).unwrap();
    assert!(matches!(db.register(&r, t), Err(LedgerError::Denied)));
}

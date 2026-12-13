#![cfg(unix)]
use std::{
    fs,
    os::unix::fs::symlink,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokenforge_issuer::{
    Allocation, BackendDetails, Issuer, IssuerStoreExpectation, Ledger, LedgerError,
    ReserveOutcome, StorageBackendKind, StorageConfig, coordinator_issuer_store_check,
    generate_key, server,
};
use tokenforge_protocol::{
    self as p, GrantDescriptor, IssueRequest, Policy, RegisterGrant, RollingPolicy,
    runtime::Authority,
};

struct TempDir(PathBuf);
impl TempDir {
    fn new(tag: &str) -> Self {
        let mut r = [0u8; 8];
        getrandom::fill(&mut r).unwrap();
        let path = std::env::temp_dir().join(format!(
            "tf-redis-test-{tag}-{}-{}",
            std::process::id(),
            p::hex(&r)
        ));
        fs::create_dir_all(&path).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        Self(path)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        if self.0.parent() == Some(std::env::temp_dir().as_path()) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn fixture() -> serde_json::Value {
    serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap()
}

fn unique_policy(rolling: bool, key_dir: &Path) -> Policy {
    use std::io::Read;
    let mut base: Policy = serde_json::from_value(fixture()["messages"]["Policy"].clone()).unwrap();
    let mut r = [0u8; 16];
    getrandom::fill(&mut r).unwrap();
    base.service_id = format!("svc-{}", p::hex(&r[..8]));
    getrandom::fill(&mut r).unwrap();
    base.generation_id = p::hex(&r);

    if !key_dir.join("issuer-key.der").exists() {
        generate_key(key_dir).unwrap();
    }
    let mut spki = Vec::new();
    fs::File::open(key_dir.join("issuer-public.spki"))
        .unwrap()
        .read_to_end(&mut spki)
        .unwrap();
    base.issuer_key_spki_b64url = p::b64(&spki);
    base.issuer_key_id = p::hash(&spki);

    let now = server::now().unwrap();
    base.window_start_ms = now.saturating_sub(5000);
    base.window_end_ms = now + 3_000_000;
    base.quota = 5;
    if rolling {
        let anchor = base.window_start_ms;
        base.rolling = Some(RollingPolicy {
            version: 1,
            quota_anchor_ms: anchor,
            quota_period_ms: 60_000,
            voucher_ttl_ms: 30_000,
            token_ttl_ms: 120_000,
        });
        base.quota_epoch_id = p::epoch_id(&base.service_id, anchor, anchor + 60_000).unwrap();
    } else {
        base.rolling = None;
        base.quota_epoch_id =
            p::epoch_id(&base.service_id, base.window_start_ms, base.window_end_ms).unwrap();
    }
    p::validate_policy(&base).unwrap();
    base
}

fn make_batch(policy: &Policy, count: usize, seed: u8) -> Vec<String> {
    let key_suffix = u8::from_str_radix(&policy.issuer_key_id[62..], 16).unwrap();
    (0..count)
        .map(|i| {
            let mut req = vec![0, 2, key_suffix];
            req.extend([0u8; 254]);
            req.push(seed);
            req.push((i as u8) + 1);
            p::b64(&req)
        })
        .collect()
}

fn make_registration(
    policy: &Policy,
    now: u64,
    n: u8,
    count: usize,
) -> (RegisterGrant, Vec<String>, [u8; 32]) {
    let batch = make_batch(policy, count, n);
    let mut r1 = [0u8; 16];
    let mut r2 = [0u8; 16];
    getrandom::fill(&mut r1).unwrap();
    getrandom::fill(&mut r2).unwrap();
    let voucher = [n; 32];
    let d = GrantDescriptor {
        profile: p::profile().into(),
        registration_id: p::hex(&r1),
        operation_id: p::hex(&r2),
        service_id: policy.service_id.clone(),
        generation_id: policy.generation_id.clone(),
        quota_epoch_id: p::quota_epoch(policy, now).unwrap(),
        policy_digest: p::policy_digest(policy).unwrap(),
        issuer_key_id: policy.issuer_key_id.clone(),
        suite: p::spec()["suite"].as_str().unwrap().into(),
        batch_count: count as u64,
        batch_digest: p::batch_digest(policy, &batch).unwrap(),
        voucher_commitment: p::hash(&voucher),
    };
    (
        RegisterGrant {
            profile: p::profile().into(),
            admission_principal: "aa".repeat(16),
            descriptor: d,
        },
        batch,
        voucher,
    )
}

fn redis_cfg(socket: &Path) -> StorageConfig {
    StorageConfig::Redis {
        socket: socket.to_path_buf(),
    }
}

fn redis_socket_from_env() -> PathBuf {
    PathBuf::from(
        std::env::var("TOKENFORGE_ISSUER_REDIS_SOCKET").expect("TOKENFORGE_ISSUER_REDIS_SOCKET"),
    )
}

#[test]
fn redis_config_rejects_relative_missing_and_symlink_sockets() {
    let dir = TempDir::new("path");
    let keys = dir.0.join("keys");
    let policy = unique_policy(false, &keys);
    let now = server::now().unwrap();

    // Relative socket path refused
    let rel = StorageConfig::Redis {
        socket: PathBuf::from("relative.sock"),
    };
    let s0 = dir.0.join("s0");
    assert!(matches!(
        Ledger::create_with_backend(&s0, &policy, &rel, now),
        Err(LedgerError::UnsafePath)
    ));

    // Missing socket refused without leaving anchor
    let missing = StorageConfig::Redis {
        socket: dir.0.join("missing.sock"),
    };
    let s1 = dir.0.join("s1");
    assert!(matches!(
        Ledger::create_with_backend(&s1, &policy, &missing, now),
        Err(LedgerError::Storage)
    ));
    assert!(!s1.join("issuer-redis-anchor.json").exists());

    // Symlink & regular file refused
    let regular = dir.0.join("not-a-socket");
    fs::write(&regular, b"x").unwrap();
    let link = dir.0.join("sym.sock");
    symlink(&regular, &link).unwrap();
    assert!(matches!(
        Ledger::create_with_backend(&dir.0.join("s2"), &policy, &redis_cfg(&regular), now),
        Err(LedgerError::UnsafePath)
    ));
    assert!(matches!(
        Ledger::create_with_backend(&dir.0.join("s3"), &policy, &redis_cfg(&link), now),
        Err(LedgerError::UnsafePath)
    ));
}

#[test]
fn cross_backend_isolation_prevents_silent_fallback_or_reopen() {
    let dir = TempDir::new("iso");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let policy = unique_policy(false, &keys);
    let now = server::now().unwrap();

    let db = Ledger::create(&state, &policy, now).unwrap();
    drop(db);

    // Existing SQLite dir refuses Redis create and Redis open
    let cfg = redis_cfg(&dir.0.join("redis.sock"));
    assert!(matches!(
        Ledger::create_with_backend(&state, &policy, &cfg, now + 1),
        Err(LedgerError::PolicyMismatch)
    ));
    assert!(matches!(
        Ledger::open_with_backend(&state, &policy, &cfg, false, now + 1),
        Err(LedgerError::PolicyMismatch)
    ));
}

#[test]
#[ignore]
fn redis_explicit_create_strict_open_and_lifecycle() {
    let sock = redis_socket_from_env();
    let dir = TempDir::new("lifecycle");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let policy = unique_policy(true, &keys);
    let now = server::now().unwrap();
    let cfg = redis_cfg(&sock);

    // Strict open refuses uninitialized
    assert!(matches!(
        Ledger::open_with_backend(&state, &policy, &cfg, false, now),
        Err(LedgerError::Uninitialized)
    ));

    let mut ledger = Ledger::create_with_backend(&state, &policy, &cfg, now).unwrap();
    assert_eq!(ledger.backend_kind(), StorageBackendKind::Redis);
    assert!(ledger.store_lineage().is_some());
    assert_eq!(ledger.write_seq().unwrap(), Some(1));
    let st = ledger.status().unwrap();
    assert_eq!(st.backend, StorageBackendKind::Redis);
    match &st.details {
        BackendDetails::Redis {
            noeviction,
            memory_only,
            write_seq,
            ..
        } => {
            assert!(*noeviction && *memory_only && *write_seq == 1);
        }
        _ => panic!("expected redis details"),
    }
    // Sqlite open refuses on Redis state dir
    assert!(matches!(
        Ledger::open(&state, &policy, now + 1),
        Err(LedgerError::PolicyMismatch)
    ));

    // Duplicate create refused
    drop(ledger);
    assert!(matches!(
        Ledger::create_with_backend(&state, &policy, &cfg, now + 1),
        Err(LedgerError::AlreadyInitialized)
    ));

    let mut ledger = Ledger::open_with_backend(&state, &policy, &cfg, false, now + 2).unwrap();
    let ctx = [7u8; 32];
    let non = [8u8; 32];
    ledger.stage_initial(&ctx, &non, now + 3).unwrap();
    ledger.enable_separated().unwrap();
    drop(ledger);

    // Non-separated open refuses separated store
    assert!(matches!(
        Ledger::open_with_backend(&state, &policy, &cfg, false, now + 4),
        Err(LedgerError::Uninitialized)
    ));

    let mut ledger = Ledger::open_with_backend(&state, &policy, &cfg, true, now + 5).unwrap();
    let coord = "cc".repeat(16);
    let members = "dd".repeat(32);
    ledger
        .activate_separated(&coord, &members, now + 6)
        .unwrap();
    assert_eq!(
        ledger.coordinator_binding().unwrap(),
        Some((coord.clone(), members.clone()))
    );
    let seq_after_act = ledger.write_seq().unwrap().unwrap();
    let lineage = ledger.store_lineage().unwrap().to_string();
    let anchor_raw: serde_json::Value =
        serde_json::from_slice(&fs::read(state.join("issuer-redis-anchor.json")).unwrap()).unwrap();

    // Coordinator read-only continuity check
    let obs = coordinator_issuer_store_check(
        &sock,
        &IssuerStoreExpectation {
            service_id: policy.service_id.clone(),
            redis_run_id: anchor_raw["redis_run_id"].as_str().unwrap().into(),
            deployment_id: anchor_raw["deployment_id"].as_str().unwrap().into(),
            store_lineage: lineage.clone(),
            generation_id: policy.generation_id.clone(),
            policy_digest: p::policy_digest(&policy).unwrap(),
            coordinator_boot: coord,
            members_digest: members,
            observed_write_seq: seq_after_act,
            host_wall_ms: now + 7,
        },
    )
    .unwrap();
    assert_eq!(obs.write_seq, seq_after_act);
    assert_eq!(ledger.write_seq().unwrap(), Some(seq_after_act)); // read-only did not mutate seq

    // Revoke -> finish_fence -> stage_successor preserves lineage and advances generation
    ledger.begin_revoke(now + 8).unwrap();
    ledger.finish_fence(now + 9).unwrap();
    assert!(ledger.fence_complete().unwrap());

    let next_keys = dir.0.join("next_keys");
    let mut next_policy = unique_policy(true, &next_keys);
    next_policy.service_id = policy.service_id.clone();
    next_policy.issuer_origin = policy.issuer_origin.clone();
    next_policy.gateway_origin = policy.gateway_origin.clone();
    next_policy.resource_id = policy.resource_id.clone();
    next_policy.rolling = policy.rolling.clone();
    next_policy.window_start_ms = policy.window_start_ms;
    next_policy.window_end_ms = policy.window_end_ms;
    next_policy.quota = policy.quota;
    next_policy.quota_epoch_id = policy.quota_epoch_id.clone();
    ledger
        .stage_successor(&next_policy, &[9u8; 32], &[10u8; 32], now + 10)
        .unwrap();
    drop(ledger);

    let ledger2 = Ledger::open_with_backend(&state, &next_policy, &cfg, true, now + 11).unwrap();
    assert_eq!(ledger2.generation_state().unwrap(), "STAGED");
    assert_eq!(ledger2.store_lineage(), Some(lineage.as_str()));
}

#[test]
#[ignore]
fn redis_real_crypto_signing_cached_retry_and_allocation_parity() {
    let sock = redis_socket_from_env();
    let dir = TempDir::new("crypto");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let policy = unique_policy(true, &keys);
    let now = server::now().unwrap();
    let cfg = redis_cfg(&sock);

    let ledger = Ledger::create_with_backend(&state, &policy, &cfg, now).unwrap();
    drop(ledger);

    let auth = Arc::new(Authority::default());
    assert!(auth.activate());
    let mut issuer =
        Issuer::open_with_backend(&state, &policy, &keys.join("issuer-key.der"), &cfg, now + 1)
            .unwrap();
    issuer.bind_authority(auth);

    let (reg, batch, voucher) = make_registration(&policy, now + 2, 1, 2);
    let ack = issuer.register(&reg, now + 2).unwrap();
    // Idempotent retry returns exact ACK without extra quota
    let ack2 = issuer.register(&reg, now + 3).unwrap();
    assert_eq!(p::encode(&ack).unwrap(), p::encode(&ack2).unwrap());

    assert_eq!(
        issuer
            .ledger_mut()
            .allocation_at(&reg.admission_principal, now + 3)
            .unwrap(),
        Allocation {
            quota: 5,
            allocated: 2,
            reserved: 0
        }
    );

    let req = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack.grant_id.clone(),
        descriptor: reg.descriptor.clone(),
        voucher_b64url: p::b64(&voucher),
        blinded_requests_b64url: batch.clone(),
    };

    // Reserve separately first to verify post-reserve == post-complete Allocation.reserved
    assert_eq!(
        issuer.ledger_mut().reserve(&req, now + 4).unwrap(),
        ReserveOutcome::Reserved
    );
    assert_eq!(
        issuer
            .ledger_mut()
            .allocation_at(&reg.admission_principal, now + 4)
            .unwrap(),
        Allocation {
            quota: 5,
            allocated: 2,
            reserved: 2
        }
    );

    // Complete issuance via real RSA blind signing
    let resp1 = issuer.issue(&req, || Ok(now + 5)).unwrap();
    assert_eq!(resp1.responses_b64url.len(), 2);

    // Critical Finding-1 parity: Allocation.reserved MUST stay 2 after completion!
    assert_eq!(
        issuer
            .ledger_mut()
            .allocation_at(&reg.admission_principal, now + 6)
            .unwrap(),
        Allocation {
            quota: 5,
            allocated: 2,
            reserved: 2
        }
    );

    // Exact cached retry returns identical bytes and preserves Allocation
    let resp2 = issuer.issue(&req, || Ok(now + 7)).unwrap();
    assert_eq!(p::encode(&resp1).unwrap(), p::encode(&resp2).unwrap());
    assert_eq!(
        issuer
            .ledger_mut()
            .allocation_at(&reg.admission_principal, now + 8)
            .unwrap(),
        Allocation {
            quota: 5,
            allocated: 2,
            reserved: 2
        }
    );

    // RED-03 protocol error classification checks:
    // A: malformed/digest mismatch -> InvalidInput (400 INVALID_REQUEST)
    let mut bad_shape = req.clone();
    bad_shape.voucher_b64url = p::b64(&[99u8; 32]);
    assert!(matches!(
        issuer.issue(&bad_shape, || Ok(now + 9)),
        Err(LedgerError::InvalidInput)
    ));
    // B: unknown grant_id -> Denied (403 ADMISSION_DENIED)
    let mut unknown_grant = req.clone();
    unknown_grant.grant_id = "ee".repeat(16);
    assert!(matches!(
        issuer.issue(&unknown_grant, || Ok(now + 10)),
        Err(LedgerError::Denied)
    ));
    // C: valid-shaped conflicting binding (reversed batch with updated batch_digest) -> Conflict (409)
    let mut conflict_req = req.clone();
    conflict_req.blinded_requests_b64url.reverse();
    conflict_req.descriptor.batch_digest =
        p::batch_digest(&policy, &conflict_req.blinded_requests_b64url).unwrap();
    assert!(matches!(
        issuer.issue(&conflict_req, || Ok(now + 11)),
        Err(LedgerError::Conflict)
    ));

    // Clean restart preserves allocation.reserved == 2 and cached response
    drop(issuer);
    let mut reopened = Issuer::open_with_backend(
        &state,
        &policy,
        &keys.join("issuer-key.der"),
        &cfg,
        now + 12,
    )
    .unwrap();
    assert_eq!(
        reopened
            .ledger_mut()
            .allocation_at(&reg.admission_principal, now + 12)
            .unwrap(),
        Allocation {
            quota: 5,
            allocated: 2,
            reserved: 2
        }
    );
    let resp3 = reopened.issue(&req, || Ok(now + 13)).unwrap();
    assert_eq!(p::encode(&resp1).unwrap(), p::encode(&resp3).unwrap());
}

#[test]
#[ignore]
fn redis_clocks_expiry_no_refund_and_inconsistent_accounting_refusal() {
    let sock = redis_socket_from_env();
    let dir = TempDir::new("clocks");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let policy = unique_policy(true, &keys);
    let start = policy.window_start_ms + 5000;
    let cfg = redis_cfg(&sock);

    let mut ledger = Ledger::create_with_backend(&state, &policy, &cfg, start).unwrap();
    let (reg, batch, voucher) = make_registration(&policy, start, 2, 3);
    let ack = ledger.register(&reg, start).unwrap();

    // Expire past 30s voucher TTL while inside 60s quota period
    let after_voucher = ack.expires_ms;
    assert!(matches!(
        ledger.register(&reg, after_voucher),
        Err(LedgerError::WindowClosed)
    ));
    let req = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack.grant_id.clone(),
        descriptor: reg.descriptor.clone(),
        voucher_b64url: p::b64(&voucher),
        blinded_requests_b64url: batch,
    };
    assert!(matches!(
        ledger.reserve(&req, after_voucher),
        Err(LedgerError::WindowClosed)
    ));
    // Quota NOT refunded! Allocated stays 3 in original epoch
    assert_eq!(
        ledger
            .allocation_at(&reg.admission_principal, after_voucher)
            .unwrap(),
        Allocation {
            quota: 5,
            allocated: 3,
            reserved: 0
        }
    );
    // Rollover to next 60s quota period grants fresh period budget
    let next_ep_time = start + 61_000;
    assert_eq!(
        ledger
            .allocation_at(&reg.admission_principal, next_ep_time)
            .unwrap(),
        Allocation {
            quota: 5,
            allocated: 0,
            reserved: 0
        }
    );
    drop(ledger);

    // Corrupt Redis: delete alloc hash while alloc_grants survives -> MUST fail with Storage, NEVER 0!
    let client = redis::Client::open(redis::ConnectionAddr::Unix(sock.clone())).unwrap();
    let mut raw = client.get_connection().unwrap();
    let alloc_key = format!(
        "tf:issuer:v1:{}:alloc:{}:{}",
        policy.service_id, reg.descriptor.quota_epoch_id, reg.admission_principal
    );
    let _: i64 = redis::cmd("DEL").arg(&alloc_key).query(&mut raw).unwrap();

    assert!(matches!(
        Ledger::open_with_backend(&state, &policy, &cfg, false, next_ep_time + 1),
        Err(LedgerError::Storage)
    ));

    // Even querying allocation_at or registering on a healthy-check without reconcile must fail on missing alloc when alloc_grants non-empty
    // Verify with isolated second prefix where we delete alloc AFTER opening:
    let dir2 = TempDir::new("clocks2");
    let state2 = dir2.0.join("state");
    let p2 = unique_policy(true, &dir2.0.join("keys"));
    let t2 = p2.window_start_ms + 5000;
    let mut l2 = Ledger::create_with_backend(&state2, &p2, &cfg, t2).unwrap();
    let (r2, _, _) = make_registration(&p2, t2, 3, 2);
    l2.register(&r2, t2).unwrap();
    let ak2 = format!(
        "tf:issuer:v1:{}:alloc:{}:{}",
        p2.service_id, r2.descriptor.quota_epoch_id, r2.admission_principal
    );
    let _: i64 = redis::cmd("DEL").arg(&ak2).query(&mut raw).unwrap();
    assert!(matches!(
        l2.allocation_at(&r2.admission_principal, t2 + 1),
        Err(LedgerError::Storage)
    ));
    let (r2_next, _, _) = make_registration(&p2, t2 + 2, 4, 1);
    assert!(matches!(
        l2.register(&r2_next, t2 + 2),
        Err(LedgerError::Storage)
    ));
}

#[test]
#[ignore]
fn redis_terminal_latch_and_faulted_retirement() {
    let sock = redis_socket_from_env();
    let dir = TempDir::new("fault");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let policy = unique_policy(false, &keys);
    let now = server::now().unwrap();
    let cfg = redis_cfg(&sock);

    let mut ledger = Ledger::create_with_backend(&state, &policy, &cfg, now).unwrap();
    ledger
        .stage_initial(&[1u8; 32], &[2u8; 32], now + 1)
        .unwrap();
    ledger.enable_separated().unwrap();

    // Clock regression latches terminal fault in anchor AND Redis
    assert!(matches!(ledger.retire(now), Err(LedgerError::UnsafeClock)));
    drop(ledger);

    // Reopen must refuse Faulted even though Redis stays up
    assert!(matches!(
        Ledger::open_with_backend(&state, &policy, &cfg, true, now + 10),
        Err(LedgerError::Faulted)
    ));

    // Offline faulted retirement marks RETIRED & fenced=1 while preserving faulted=1
    Ledger::offline_retire_faulted(&state, &policy, &cfg, now + 11).unwrap();
    let client = redis::Client::open(redis::ConnectionAddr::Unix(sock.clone())).unwrap();
    let mut raw = client.get_connection().unwrap();
    let meta_faulted: String = redis::cmd("HGET")
        .arg(format!("tf:issuer:v1:{}:meta", policy.service_id))
        .arg("faulted")
        .query(&mut raw)
        .unwrap();
    let retired_under_fault: String = redis::cmd("HGET")
        .arg(format!("tf:issuer:v1:{}:meta", policy.service_id))
        .arg("retired_under_fault")
        .query(&mut raw)
        .unwrap();
    assert_eq!(meta_faulted, "1");
    assert_eq!(retired_under_fault, "1");
    // Still refuses normal open after faulted retirement
    assert!(matches!(
        Ledger::open_with_backend(&state, &policy, &cfg, true, now + 12),
        Err(LedgerError::Faulted)
    ));
}

#[cfg(feature = "fault-injection")]
#[test]
#[ignore]
fn redis_pending_mutation_survives_drop_and_split_anchor_fails_closed() {
    use tokenforge_issuer::checkpoints;
    static MODE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
    let _ = checkpoints::install(Box::new(|point, _, _| {
        if MODE.load(std::sync::atomic::Ordering::SeqCst) == 1
            && matches!(point, checkpoints::Point::BeforeAnchorWrite)
        {
            return Err(LedgerError::Storage);
        }
        Ok(())
    }));

    let sock = redis_socket_from_env();
    let dir = TempDir::new("phase3");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let policy = unique_policy(true, &keys);
    let now = server::now().unwrap();
    let cfg = redis_cfg(&sock);

    let mut ledger = Ledger::create_with_backend(&state, &policy, &cfg, now).unwrap();
    // Simulate mid-script Phase 3 failure + issuer crash before anchor fault write can flush!
    MODE.store(1, std::sync::atomic::Ordering::SeqCst);
    checkpoints::arm_redis_phase3_fault();
    let (reg, _, _) = make_registration(&policy, now + 1, 5, 2);
    assert!(matches!(
        ledger.register(&reg, now + 1),
        Err(LedgerError::Storage)
    ));
    drop(ledger);
    MODE.store(0, std::sync::atomic::Ordering::SeqCst);

    // Anchor on disk STILL has terminal_faulted=false, yet pending_mutation in Redis blocks resume!
    let anchor: serde_json::Value =
        serde_json::from_slice(&fs::read(state.join("issuer-redis-anchor.json")).unwrap()).unwrap();
    assert_eq!(anchor["terminal_faulted"], false);
    assert!(matches!(
        Ledger::open_with_backend(&state, &policy, &cfg, false, now + 2),
        Err(LedgerError::Storage)
    ));
    // Legal offline faulted retirement seals it
    Ledger::offline_retire_faulted(&state, &policy, &cfg, now + 3).unwrap();

    // Split anchor failure during enable_separated (Redis committed separated=1, local anchor blocked)
    let dir2 = TempDir::new("split");
    let state2 = dir2.0.join("state");
    let p2 = unique_policy(false, &dir2.0.join("keys"));
    let mut l2 = Ledger::create_with_backend(&state2, &p2, &cfg, now + 4).unwrap();
    l2.stage_initial(&[3u8; 32], &[4u8; 32], now + 5).unwrap();
    MODE.store(1, std::sync::atomic::Ordering::SeqCst);
    assert!(matches!(l2.enable_separated(), Err(LedgerError::Storage)));
    MODE.store(0, std::sync::atomic::Ordering::SeqCst);
    drop(l2);
    // Strict open refuses BOTH separated=false (Redis has 1) and separated=true (anchor has false)!
    assert!(matches!(
        Ledger::open_with_backend(&state2, &p2, &cfg, false, now + 6),
        Err(LedgerError::Uninitialized)
    ));
    assert!(matches!(
        Ledger::open_with_backend(&state2, &p2, &cfg, true, now + 6),
        Err(LedgerError::Uninitialized)
    ));
}

#[test]
#[ignore]
fn redis_restart_replacement_and_bad_config_refused() {
    if let Ok(bad_sock) = std::env::var("TOKENFORGE_ISSUER_REDIS_BAD_SOCKET") {
        let dir = TempDir::new("badcfg");
        let policy = unique_policy(false, &dir.0.join("keys"));
        let err = Ledger::create_with_backend(
            &dir.0.join("state"),
            &policy,
            &redis_cfg(Path::new(&bad_sock)),
            server::now().unwrap(),
        );
        assert!(matches!(err, Err(LedgerError::PolicyMismatch)));
    }
    if let (Ok(phase), Ok(state_dir)) = (
        std::env::var("TOKENFORGE_ISSUER_REDIS_PHASE"),
        std::env::var("TOKENFORGE_ISSUER_REDIS_RESTART_DIR"),
    ) {
        let sock = redis_socket_from_env();
        let state = Path::new(&state_dir).join("state");
        let keys = Path::new(&state_dir).join("keys");
        let ppath = Path::new(&state_dir).join("policy.json");
        let cfg = redis_cfg(&sock);
        let now = server::now().unwrap();
        if phase == "create" {
            fs::create_dir_all(state_dir).unwrap();
            let policy = unique_policy(false, &keys);
            fs::write(&ppath, p::encode(&policy).unwrap()).unwrap();
            let _ledger = Ledger::create_with_backend(&state, &policy, &cfg, now).unwrap();
        } else if phase == "open-after-restart" {
            let policy: Policy = p::decode(&fs::read(&ppath).unwrap()).unwrap();
            let err = Ledger::open_with_backend(&state, &policy, &cfg, false, now + 1);
            assert!(matches!(err, Err(LedgerError::Storage)));
        }
    }
}

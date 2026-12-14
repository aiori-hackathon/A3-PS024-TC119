#![cfg(unix)]
use redis::ConnectionAddr;
use std::{
    fs,
    os::unix::fs::symlink,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokenforge_issuer::{
    Allocation, BackendDetails, CoordinatorIssuerStoreObserver, Issuer, IssuerStoreExpectation,
    Ledger, LedgerError, ReserveOutcome, StorageBackendKind, StorageConfig,
    coordinator_issuer_store_check_with_clock, generate_key, pinned_redis_store_identity, server,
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

    // Symlink, regular file & non-0600 socket refused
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
    {
        use std::os::unix::fs::PermissionsExt;
        let bad_perm = dir.0.join("perm660.sock");
        let _l = std::os::unix::net::UnixListener::bind(&bad_perm).unwrap();
        fs::set_permissions(&bad_perm, fs::Permissions::from_mode(0o660)).unwrap();
        assert!(matches!(
            Ledger::create_with_backend(&dir.0.join("s4"), &policy, &redis_cfg(&bad_perm), now),
            Err(LedgerError::UnsafePath)
        ));
    }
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
    let mut one_shot_step = 0u8;
    let obs = coordinator_issuer_store_check_with_clock(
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
        },
        || {
            one_shot_step += 1;
            Ok(now + 7 + u64::from(one_shot_step))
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

    let seq_before_tamper = ledger.write_seq().unwrap();
    let mut bad_quota = next_policy.clone();
    bad_quota.quota += 1;
    assert!(matches!(
        ledger.stage_successor(&bad_quota, &[9u8; 32], &[10u8; 32], now + 10),
        Err(LedgerError::PolicyMismatch)
    ));
    let mut bad_service_bad_epoch = next_policy.clone();
    bad_service_bad_epoch.service_id = "tampered-service".into();
    assert!(matches!(
        ledger.stage_successor(&bad_service_bad_epoch, &[9u8; 32], &[10u8; 32], now + 10),
        Err(LedgerError::InvalidInput)
    ));
    let mut bad_service = next_policy.clone();
    bad_service.service_id = "tampered-service".into();
    let r_cfg = bad_service.rolling.as_ref().unwrap();
    bad_service.quota_epoch_id = p::epoch_id(
        &bad_service.service_id,
        r_cfg.quota_anchor_ms,
        r_cfg.quota_anchor_ms + r_cfg.quota_period_ms,
    )
    .unwrap();
    assert!(matches!(
        ledger.stage_successor(&bad_service, &[9u8; 32], &[10u8; 32], now + 10),
        Err(LedgerError::PolicyMismatch)
    ));
    let mut bad_horizon = next_policy.clone();
    bad_horizon.window_end_ms = policy.window_end_ms.saturating_sub(1);
    assert!(matches!(
        ledger.stage_successor(&bad_horizon, &[9u8; 32], &[10u8; 32], now + 10),
        Err(LedgerError::PolicyMismatch)
    ));
    assert_eq!(ledger.write_seq().unwrap(), seq_before_tamper);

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
    // Subsequent call on the latched live ledger MUST refuse Faulted rather than retrying Redis.
    let (r2_next, _, _) = make_registration(&p2, t2 + 2, 4, 1);
    assert!(matches!(
        l2.register(&r2_next, t2 + 2),
        Err(LedgerError::Faulted)
    ));

    // Also verify register itself catches missing alloc on an unlatched ledger:
    let dir3 = TempDir::new("clocks3");
    let state3 = dir3.0.join("state");
    let p3 = unique_policy(true, &dir3.0.join("keys"));
    let t3 = p3.window_start_ms + 5000;
    let mut l3 = Ledger::create_with_backend(&state3, &p3, &cfg, t3).unwrap();
    let (r3, _, _) = make_registration(&p3, t3, 5, 2);
    l3.register(&r3, t3).unwrap();
    let ak3 = format!(
        "tf:issuer:v1:{}:alloc:{}:{}",
        p3.service_id, r3.descriptor.quota_epoch_id, r3.admission_principal
    );
    let _: i64 = redis::cmd("DEL").arg(&ak3).query(&mut raw).unwrap();
    let (r3_next, _, _) = make_registration(&p3, t3 + 1, 6, 1);
    assert!(matches!(
        l3.register(&r3_next, t3 + 1),
        Err(LedgerError::Storage)
    ));
    assert!(matches!(
        l3.register(&r3_next, t3 + 2),
        Err(LedgerError::Faulted)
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
    // Verify CoordinatorIssuerStoreObserver + pinned_redis_store_identity lifecycle
    let dir_obs = TempDir::new("observer-life");
    let st_obs = dir_obs.0.join("state");
    let p_obs = unique_policy(false, &dir_obs.0.join("keys"));
    let t_obs = server::now().unwrap();
    let mut l_obs = Ledger::create_with_backend(&st_obs, &p_obs, &cfg, t_obs).unwrap();
    // Not separated yet -> pinned_redis_store_identity refuses Uninitialized
    assert!(matches!(
        pinned_redis_store_identity(&st_obs, &p_obs),
        Err(LedgerError::Uninitialized)
    ));
    l_obs
        .stage_initial(&[7u8; 32], &[8u8; 32], t_obs + 1)
        .unwrap();
    l_obs.enable_separated().unwrap();
    let ident = pinned_redis_store_identity(&st_obs, &p_obs).unwrap();
    let c_boot = "ab".repeat(16);
    let m_dig = "cd".repeat(32);
    let mut observer = CoordinatorIssuerStoreObserver::open_staged_with_clock(
        &sock,
        &ident,
        &p_obs,
        &c_boot,
        &m_dig,
        || Ok(t_obs + 2),
    )
    .unwrap();
    assert!(observer.observed_write_seq() >= 3);
    l_obs
        .activate_separated(&c_boot, &m_dig, t_obs + 3)
        .unwrap();
    let obs_act = observer
        .activate_and_pin_with_clock(|| Ok(t_obs + 4))
        .unwrap();
    assert!(obs_act.write_seq >= 4);
    assert!(observer.check_active_with_clock(|| Ok(t_obs + 5)).is_ok());
    // Pending mutation injected in Redis permanently terminates persistent observer
    let pm_key = format!("tf:issuer:v1:{}:pending_mutation", p_obs.service_id);
    let _: i64 = redis::cmd("HSET")
        .arg(&pm_key)
        .arg("op")
        .arg("synthetic")
        .query(&mut raw)
        .unwrap();
    assert!(matches!(
        observer.check_active_with_clock(|| Ok(t_obs + 6)),
        Err(LedgerError::Storage)
    ));
    assert!(observer.is_terminated());
    let _: i64 = redis::cmd("DEL").arg(&pm_key).query(&mut raw).unwrap();
    // Once terminated, observer never silently reconnects/resumes
    assert!(matches!(
        observer.check_active_with_clock(|| Ok(t_obs + 7)),
        Err(LedgerError::Faulted)
    ));
}

#[cfg(feature = "fault-injection")]
static FAULT_MODE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

#[cfg(feature = "fault-injection")]
fn set_fault_mode(mode: u8) {
    use tokenforge_issuer::checkpoints;
    let _ = checkpoints::install(Box::new(|point, _, _| {
        let m = FAULT_MODE.load(std::sync::atomic::Ordering::SeqCst);
        match (m, point) {
            (1, checkpoints::Point::BeforeAnchorWrite) => Err(LedgerError::Storage),
            (2, checkpoints::Point::BeforeRedisReservationDispatch) => Err(LedgerError::Storage),
            (3, checkpoints::Point::AfterRedisReservationReplyUnobserved) => {
                Err(LedgerError::Storage)
            }
            (4, checkpoints::Point::BeforeRedisResponseDispatch) => Err(LedgerError::Storage),
            _ => Ok(()),
        }
    }));
    FAULT_MODE.store(mode, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(feature = "fault-injection")]
#[test]
#[ignore]
fn redis_pending_mutation_survives_drop_and_split_anchor_fails_closed() {
    use tokenforge_issuer::checkpoints;
    set_fault_mode(0);

    let sock = redis_socket_from_env();
    let dir = TempDir::new("phase3");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let policy = unique_policy(true, &keys);
    let now = server::now().unwrap();
    let cfg = redis_cfg(&sock);

    let mut ledger = Ledger::create_with_backend(&state, &policy, &cfg, now).unwrap();
    // Simulate mid-script Phase 3 failure + issuer object drop before anchor fault write can flush!
    set_fault_mode(1);
    checkpoints::arm_redis_phase3_fault();
    let (reg, _, _) = make_registration(&policy, now + 1, 5, 2);
    assert!(matches!(
        ledger.register(&reg, now + 1),
        Err(LedgerError::Storage)
    ));
    drop(ledger);
    set_fault_mode(0);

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
    set_fault_mode(1);
    assert!(matches!(l2.enable_separated(), Err(LedgerError::Storage)));
    set_fault_mode(0);
    // Live ledger MUST also refuse subsequent work after split anchor failure.
    assert!(matches!(l2.status(), Err(LedgerError::Faulted)));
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
fn redis_and_sqlite_exact_registration_retry_across_quota_rollover() {
    let sock = redis_socket_from_env();
    let dir = TempDir::new("rollover-retry");
    let keys = dir.0.join("keys");
    let policy = unique_policy(true, &keys);
    let key_file = keys.join("issuer-key.der");
    let sql_state = dir.0.join("sql-state");
    let red_state = dir.0.join("red-state");
    let cfg_sql = StorageConfig::Sqlite;
    let cfg_red = redis_cfg(&sock);

    // 58s into first 60s epoch: expires_ms = t1 + 30_000 (crosses 60s epoch boundary!).
    let t1 = policy.window_start_ms + 58_000;
    let t2 = policy.window_start_ms + 61_000;

    let mut l_sql = Ledger::create_with_backend(&sql_state, &policy, &cfg_sql, t1).unwrap();
    let mut l_red = Ledger::create_with_backend(&red_state, &policy, &cfg_red, t1).unwrap();

    let (reg1, batch1, voucher1) = make_registration(&policy, t1, 11, 3);
    let ack_sql_1 = l_sql.register(&reg1, t1).unwrap();
    let ack_red_1 = l_red.register(&reg1, t1).unwrap();
    assert_eq!(ack_sql_1.expires_ms, t1 + 30_000);
    assert_eq!(ack_red_1.expires_ms, t1 + 30_000);

    // Verify Epoch 1 charge on both backends before crossing boundary
    assert_eq!(
        l_sql
            .allocation_at(&reg1.admission_principal, t1 + 1)
            .unwrap(),
        Allocation {
            quota: 5,
            allocated: 3,
            reserved: 0
        }
    );
    assert_eq!(
        l_red
            .allocation_at(&reg1.admission_principal, t1 + 1)
            .unwrap(),
        Allocation {
            quota: 5,
            allocated: 3,
            reserved: 0
        }
    );

    // Exact retry AFTER quota boundary (t2) but BEFORE original voucher expires (t1 + 30_000)
    let ack_sql_2 = l_sql.register(&reg1, t2).unwrap();
    let ack_red_2 = l_red.register(&reg1, t2).unwrap();
    assert_eq!(
        p::encode(&ack_sql_2).unwrap(),
        p::encode(&ack_sql_1).unwrap()
    );
    assert_eq!(
        p::encode(&ack_red_2).unwrap(),
        p::encode(&ack_red_1).unwrap()
    );
    assert_eq!(l_sql.status().unwrap().grants, 1);
    assert_eq!(l_red.status().unwrap().grants, 1);
    assert_eq!(
        l_sql.allocation_at(&reg1.admission_principal, t2).unwrap(),
        Allocation {
            quota: 5,
            allocated: 0,
            reserved: 0
        }
    );
    assert_eq!(
        l_red.allocation_at(&reg1.admission_principal, t2).unwrap(),
        Allocation {
            quota: 5,
            allocated: 0,
            reserved: 0
        }
    );

    // Original Epoch 1 allocation in Redis stays exactly 3
    let client = redis::Client::open(redis::ConnectionAddr::Unix(sock.clone())).unwrap();
    let mut raw = client.get_connection().unwrap();
    let ep1_alloc: String = redis::cmd("HGET")
        .arg(format!(
            "tf:issuer:v1:{}:alloc:{}:{}",
            policy.service_id, reg1.descriptor.quota_epoch_id, reg1.admission_principal
        ))
        .arg("allocated")
        .query(&mut raw)
        .unwrap();
    assert_eq!(ep1_alloc, "3");

    // Changed retry on same registration_id after rollover -> Conflict on both
    let mut changed = reg1.clone();
    changed.descriptor.operation_id = "cc".repeat(16);
    assert!(matches!(
        l_sql.register(&changed, t2 + 1),
        Err(LedgerError::Conflict)
    ));
    assert!(matches!(
        l_red.register(&changed, t2 + 1),
        Err(LedgerError::Conflict)
    ));

    // Brand-new registration targeting the OLD epoch after rollover -> Denied on both
    let (mut old_new, _, _) = make_registration(&policy, t1, 12, 1);
    old_new.descriptor.quota_epoch_id = reg1.descriptor.quota_epoch_id.clone();
    assert!(matches!(
        l_sql.register(&old_new, t2 + 2),
        Err(LedgerError::Denied)
    ));
    assert!(matches!(
        l_red.register(&old_new, t2 + 2),
        Err(LedgerError::Denied)
    ));

    drop(l_sql);
    drop(l_red);

    // Reopen before voucher expiry and issue crossed-boundary grant cleanly on both backends
    let mut i_sql =
        Issuer::open_with_backend(&sql_state, &policy, &key_file, &cfg_sql, t2 + 3).unwrap();
    let mut i_red =
        Issuer::open_with_backend(&red_state, &policy, &key_file, &cfg_red, t2 + 3).unwrap();
    let req_sql = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack_sql_1.grant_id,
        descriptor: reg1.descriptor.clone(),
        voucher_b64url: p::b64(&voucher1),
        blinded_requests_b64url: batch1.clone(),
    };
    let req_red = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack_red_1.grant_id,
        descriptor: reg1.descriptor.clone(),
        voucher_b64url: p::b64(&voucher1),
        blinded_requests_b64url: batch1,
    };
    let resp_sql = i_sql.issue(&req_sql, || Ok(t2 + 4)).unwrap();
    let resp_red = i_red.issue(&req_red, || Ok(t2 + 4)).unwrap();
    p::validate_issue_response(&resp_sql, &req_sql, &policy).unwrap();
    p::validate_issue_response(&resp_red, &req_red, &policy).unwrap();

    // Retry past original voucher expiry -> WindowClosed on both
    assert!(matches!(
        i_sql.register(&reg1, ack_sql_1.expires_ms),
        Err(LedgerError::WindowClosed)
    ));
    assert!(matches!(
        i_red.register(&reg1, ack_red_1.expires_ms),
        Err(LedgerError::WindowClosed)
    ));
}

#[test]
#[ignore]
fn redis_readonly_paths_latch_terminally_on_structural_and_transport_faults() {
    use std::io::{Read, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::sync::atomic::{AtomicBool, Ordering};

    let sock = redis_socket_from_env();
    let client = redis::Client::open(redis::ConnectionAddr::Unix(sock.clone())).unwrap();
    let mut raw = client.get_connection().unwrap();
    let now = server::now().unwrap();

    // Case A1: structural corruption on status() -> restore -> live latch -> reopen refusal
    let dir1 = TempDir::new("ro-status");
    let state1 = dir1.0.join("state");
    let p1 = unique_policy(false, &dir1.0.join("keys"));
    let cfg = redis_cfg(&sock);
    let mut l1 = Ledger::create_with_backend(&state1, &p1, &cfg, now).unwrap();
    let (r1, _, _) = make_registration(&p1, now + 1, 21, 1);
    l1.register(&r1, now + 1).unwrap();
    let meta1 = format!("tf:issuer:v1:{}:meta", p1.service_id);
    let _: i64 = redis::cmd("HSET")
        .arg(&meta1)
        .arg("grants_count")
        .arg("bad-int")
        .query(&mut raw)
        .unwrap();
    assert!(matches!(l1.status(), Err(LedgerError::Storage)));
    let _: i64 = redis::cmd("HSET")
        .arg(&meta1)
        .arg("grants_count")
        .arg("1")
        .query(&mut raw)
        .unwrap();
    assert!(matches!(l1.status(), Err(LedgerError::Faulted)));
    assert!(matches!(
        l1.allocation_at(&r1.admission_principal, now + 2),
        Err(LedgerError::Faulted)
    ));
    drop(l1);
    assert!(matches!(
        Ledger::open_with_backend(&state1, &p1, &cfg, false, now + 3),
        Err(LedgerError::Faulted)
    ));

    // Case A2: structural corruption on authority / is_managed() -> restore -> live latch -> reopen refusal
    let dir2 = TempDir::new("ro-auth");
    let state2 = dir2.0.join("state");
    let p2 = unique_policy(false, &dir2.0.join("keys"));
    let mut l2 = Ledger::create_with_backend(&state2, &p2, &cfg, now).unwrap();
    l2.stage_initial(&[5u8; 32], &[6u8; 32], now + 1).unwrap();
    let auth2 = format!(
        "tf:issuer:v1:{}:authority:{}",
        p2.service_id, p2.generation_id
    );
    let _: i64 = redis::cmd("DEL").arg(&auth2).query(&mut raw).unwrap();
    let _: () = redis::cmd("SET")
        .arg(&auth2)
        .arg("wrong-type")
        .query(&mut raw)
        .unwrap();
    assert!(matches!(l2.is_managed(), Err(LedgerError::Storage)));
    assert!(matches!(
        l2.allocation_at(&r1.admission_principal, now + 2),
        Err(LedgerError::Faulted)
    ));
    drop(l2);
    assert!(matches!(
        Ledger::open_with_backend(&state2, &p2, &cfg, false, now + 3),
        Err(LedgerError::Faulted)
    ));

    // Case B: real Unix socket transport EOF during read -> restore -> live latch -> reopen refusal
    let dir3 = TempDir::new("ro-transport");
    let sock_dir = dir3.0.join("sock");
    fs::create_dir_all(&sock_dir).unwrap();
    fs::set_permissions(&sock_dir, fs::Permissions::from_mode(0o700)).unwrap();
    let proxy_sock = sock_dir.join("proxy.sock");
    let listener = UnixListener::bind(&proxy_sock).unwrap();
    fs::set_permissions(&proxy_sock, fs::Permissions::from_mode(0o600)).unwrap();

    let stop_proxy = Arc::new(AtomicBool::new(false));
    let drop_next = Arc::new(AtomicBool::new(false));
    let stop_c = stop_proxy.clone();
    let drop_c = drop_next.clone();
    let upstream_path = sock.clone();
    listener.set_nonblocking(true).unwrap();

    let proxy_thread = std::thread::spawn(move || {
        while !stop_c.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((mut client_stream, _)) => {
                    let Ok(mut upstream) = UnixStream::connect(&upstream_path) else {
                        continue;
                    };
                    let _ =
                        client_stream.set_read_timeout(Some(std::time::Duration::from_millis(50)));
                    let _ = upstream.set_read_timeout(Some(std::time::Duration::from_millis(50)));
                    let mut buf = [0u8; 8192];
                    while !stop_c.load(Ordering::SeqCst) {
                        match client_stream.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => {
                                if drop_c.swap(false, Ordering::SeqCst) {
                                    let _ = client_stream.shutdown(std::net::Shutdown::Both);
                                    break;
                                }
                                if upstream.write_all(&buf[..n]).is_err() {
                                    break;
                                }
                                let _ = upstream.flush();
                            }
                            Err(e)
                                if e.kind() == std::io::ErrorKind::WouldBlock
                                    || e.kind() == std::io::ErrorKind::TimedOut => {}
                            Err(_) => break,
                        }
                        match upstream.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => {
                                if client_stream.write_all(&buf[..n]).is_err() {
                                    break;
                                }
                                let _ = client_stream.flush();
                            }
                            Err(e)
                                if e.kind() == std::io::ErrorKind::WouldBlock
                                    || e.kind() == std::io::ErrorKind::TimedOut => {}
                            Err(_) => break,
                        }
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    });

    let state3 = dir3.0.join("state");
    let p3 = unique_policy(false, &dir3.0.join("keys"));
    let mut l3 = Ledger::create_with_backend(&state3, &p3, &redis_cfg(&proxy_sock), now).unwrap();
    let (r3, _, _) = make_registration(&p3, now + 1, 22, 1);
    l3.register(&r3, now + 1).unwrap();
    assert_eq!(l3.status().unwrap().grants, 1);

    // Trigger real EOF transport break on a read path
    drop_next.store(true, Ordering::SeqCst);
    assert!(matches!(l3.status(), Err(LedgerError::Storage)));
    // Live ledger remains permanently latched even though main Redis is healthy
    assert!(matches!(
        l3.allocation_at(&r3.admission_principal, now + 2),
        Err(LedgerError::Faulted)
    ));
    let (r3b, _, _) = make_registration(&p3, now + 2, 23, 1);
    assert!(matches!(
        l3.register(&r3b, now + 2),
        Err(LedgerError::Faulted)
    ));
    drop(l3);

    stop_proxy.store(true, Ordering::SeqCst);
    let _ = proxy_thread.join();

    // Direct healthy socket reopen still refuses Faulted via persisted anchor
    assert!(matches!(
        Ledger::open_with_backend(&state3, &p3, &cfg, false, now + 3),
        Err(LedgerError::Faulted)
    ));
}

#[cfg(feature = "fault-injection")]
#[test]
#[ignore]
fn redis_readonly_anchor_write_failure_still_latches_in_memory() {
    let sock = redis_socket_from_env();
    let dir = TempDir::new("ro-anchor-fail");
    let state = dir.0.join("state");
    let p = unique_policy(false, &dir.0.join("keys"));
    let now = server::now().unwrap();
    let mut ledger = Ledger::create_with_backend(&state, &p, &redis_cfg(&sock), now).unwrap();

    // Block BeforeAnchorWrite when read-only allocation_at sees clock regression
    set_fault_mode(1);
    assert!(matches!(
        ledger.allocation_at(&"aa".repeat(16), now - 1),
        Err(LedgerError::UnsafeClock)
    ));
    set_fault_mode(0);

    // Anchor file could NOT persist terminal_faulted, so we do NOT report persisted durability,
    // yet live ledger MUST remain latched in memory and refuse subsequent operations!
    let anchor: serde_json::Value =
        serde_json::from_slice(&fs::read(state.join("issuer-redis-anchor.json")).unwrap()).unwrap();
    assert_eq!(anchor["terminal_faulted"], false);
    assert!(matches!(ledger.status(), Err(LedgerError::Faulted)));
    let (r, _, _) = make_registration(&p, now + 1, 24, 1);
    assert!(matches!(
        ledger.register(&r, now + 1),
        Err(LedgerError::Faulted)
    ));
}

#[cfg(feature = "fault-injection")]
#[test]
#[ignore]
fn redis_checkpoints_distinguish_dispatch_phase3_and_unobserved_commit() {
    let sock = redis_socket_from_env();
    let client = redis::Client::open(redis::ConnectionAddr::Unix(sock.clone())).unwrap();
    let mut raw = client.get_connection().unwrap();
    let now = server::now().unwrap();
    let dir = TempDir::new("ckpt");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let key_file = keys.join("issuer-key.der");
    let policy = unique_policy(false, &keys);
    let mut ledger = Ledger::create_with_backend(&state, &policy, &redis_cfg(&sock), now).unwrap();
    let pfx = format!("tf:issuer:v1:{}", policy.service_id);

    // 1. Pre-EVAL dispatch fault -> zero Redis writes, zero pending_mutation, grant stays REGISTERED
    let (reg1, batch1, v1) = make_registration(&policy, now + 1, 31, 2);
    let ack1 = ledger.register(&reg1, now + 1).unwrap();
    let req1 = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack1.grant_id.clone(),
        descriptor: reg1.descriptor.clone(),
        voucher_b64url: p::b64(&v1),
        blinded_requests_b64url: batch1,
    };
    set_fault_mode(2);
    assert!(matches!(
        ledger.reserve(&req1, now + 2),
        Err(LedgerError::Storage)
    ));
    set_fault_mode(0);
    let pending: Option<String> = redis::cmd("HGET")
        .arg(format!("{pfx}:pending_mutation"))
        .arg("op")
        .query(&mut raw)
        .unwrap();
    let grant_state: String = redis::cmd("HGET")
        .arg(format!("{pfx}:grant:{}", ack1.grant_id))
        .arg("state")
        .query(&mut raw)
        .unwrap();
    let op_exists: i64 = redis::cmd("EXISTS")
        .arg(format!("{pfx}:op:{}", ack1.grant_id))
        .query(&mut raw)
        .unwrap();
    let alloc_res: String = redis::cmd("HGET")
        .arg(format!(
            "{pfx}:alloc:{}:{}",
            policy.quota_epoch_id, reg1.admission_principal
        ))
        .arg("reserved")
        .query(&mut raw)
        .unwrap();
    assert_eq!(pending, None);
    assert_eq!(grant_state, "REGISTERED");
    assert_eq!(op_exists, 0);
    assert_eq!(alloc_res, "0");

    // 2. Post-EVAL reply unobserved -> Redis ALREADY committed RESERVED atomically & cleared pending_mutation
    set_fault_mode(3);
    assert!(matches!(
        ledger.reserve(&req1, now + 3),
        Err(LedgerError::Storage)
    ));
    set_fault_mode(0);
    assert!(matches!(
        ledger.reserve(&req1, now + 4),
        Err(LedgerError::Faulted)
    ));
    let pending2: Option<String> = redis::cmd("HGET")
        .arg(format!("{pfx}:pending_mutation"))
        .arg("op")
        .query(&mut raw)
        .unwrap();
    let grant_state2: String = redis::cmd("HGET")
        .arg(format!("{pfx}:grant:{}", ack1.grant_id))
        .arg("state")
        .query(&mut raw)
        .unwrap();
    let op_state2: String = redis::cmd("HGET")
        .arg(format!("{pfx}:op:{}", ack1.grant_id))
        .arg("state")
        .query(&mut raw)
        .unwrap();
    let alloc_res2: String = redis::cmd("HGET")
        .arg(format!(
            "{pfx}:alloc:{}:{}",
            policy.quota_epoch_id, reg1.admission_principal
        ))
        .arg("reserved")
        .query(&mut raw)
        .unwrap();
    let alloc_pend2: String = redis::cmd("HGET")
        .arg(format!(
            "{pfx}:alloc:{}:{}",
            policy.quota_epoch_id, reg1.admission_principal
        ))
        .arg("pending_op_tokens")
        .query(&mut raw)
        .unwrap();
    assert_eq!(pending2, None);
    assert_eq!(grant_state2, "RESERVED");
    assert_eq!(op_state2, "RESERVED");
    assert_eq!(alloc_res2, "2");
    assert_eq!(alloc_pend2, "2");
    drop(ledger);

    // 3. BeforeRedisResponseDispatch prevents LUA_COMPLETE while leaving op RESERVED and response empty
    let dir2 = TempDir::new("ckpt2");
    let state2 = dir2.0.join("state");
    let keys2 = dir2.0.join("keys");
    let key2_file = keys2.join("issuer-key.der");
    let p2 = unique_policy(false, &keys2);
    let _ = key_file;
    let mut issuer2 = Issuer::open_with_backend(
        &state2,
        &p2,
        &key2_file,
        &redis_cfg(&sock),
        server::now().unwrap(),
    );
    if matches!(issuer2, Err(LedgerError::Uninitialized)) {
        let l = Ledger::create_with_backend(&state2, &p2, &redis_cfg(&sock), now).unwrap();
        drop(l);
        issuer2 = Issuer::open_with_backend(&state2, &p2, &key2_file, &redis_cfg(&sock), now + 1);
    }
    let mut issuer2 = issuer2.unwrap();
    let (reg2, batch2, v2) = make_registration(&p2, now + 2, 32, 2);
    let ack2 = issuer2.register(&reg2, now + 2).unwrap();
    let req2 = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack2.grant_id.clone(),
        descriptor: reg2.descriptor,
        voucher_b64url: p::b64(&v2),
        blinded_requests_b64url: batch2,
    };
    set_fault_mode(4);
    assert!(matches!(
        issuer2.issue(&req2, || Ok(now + 3)),
        Err(LedgerError::Storage)
    ));
    set_fault_mode(0);
    let op_state_b4: String = redis::cmd("HGET")
        .arg(format!(
            "tf:issuer:v1:{}:op:{}",
            p2.service_id, ack2.grant_id
        ))
        .arg("state")
        .query(&mut raw)
        .unwrap();
    let op_resp_b4: String = redis::cmd("HGET")
        .arg(format!(
            "tf:issuer:v1:{}:op:{}",
            p2.service_id, ack2.grant_id
        ))
        .arg("response_json")
        .query(&mut raw)
        .unwrap();
    assert_eq!(op_state_b4, "RESERVED");
    assert_eq!(op_resp_b4, "");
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

#[test]
#[ignore]
fn redis_continuity_concurrent_issuer_write_and_clock_boundaries() {
    use std::sync::{Arc, Condvar, Mutex};

    let sock = redis_socket_from_env();
    let dir = TempDir::new("continuity-clock");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let mut policy = unique_policy(true, &keys);
    let base_now = server::now().unwrap();
    policy.window_start_ms = base_now.saturating_sub(1_000);
    policy.window_end_ms = base_now + 60_000;
    policy.rolling.as_mut().unwrap().quota_anchor_ms = policy.window_start_ms;
    policy.quota_epoch_id = p::quota_epoch(&policy, base_now).unwrap();

    let cfg = redis_cfg(&sock);
    let mut ledger = Ledger::create_with_backend(&state, &policy, &cfg, base_now).unwrap();
    ledger
        .stage_initial(&[7u8; 32], &[8u8; 32], base_now + 1)
        .unwrap();
    ledger.enable_separated().unwrap();

    let ident = pinned_redis_store_identity(&state, &policy).unwrap();
    let c_boot = "ab".repeat(16);
    let m_dig = "cd".repeat(32);
    let mut observer = CoordinatorIssuerStoreObserver::open_staged_with_clock(
        &sock,
        &ident,
        &policy,
        &c_boot,
        &m_dig,
        || Ok(base_now + 2),
    )
    .unwrap();

    ledger
        .activate_separated(&c_boot, &m_dig, base_now + 3)
        .unwrap();
    let seq_before = observer
        .activate_and_pin_with_clock(|| Ok(base_now + 4))
        .unwrap()
        .write_seq;

    // 1. Deterministic concurrency race: observer captures t0 BEFORE concurrent issuer write at t1 = t0 + 500,
    // executes LUA_CONTINUITY AFTER the write completes, then samples t_after = t1 + 10 AFTER response.
    // Must stay healthy without skew allowance!
    let t0 = base_now + 10;
    let t1 = base_now + 510;
    let t_after = t1 + 10;
    let gate = Arc::new((Mutex::new(0u8), Condvar::new()));
    let gate_issuer = gate.clone();
    let (reg, _, _) = make_registration(&policy, t1, 1, 1);

    let obs_concurrent = std::thread::scope(|scope| {
        let writer = scope.spawn(move || {
            let (lock, cv) = &*gate_issuer;
            let mut phase = lock.lock().unwrap();
            while *phase < 1 {
                phase = cv.wait(phase).unwrap();
            }
            drop(phase);
            ledger.register(&reg, t1).unwrap();
            let mut phase = lock.lock().unwrap();
            *phase = 2;
            cv.notify_all();
            ledger
        });

        let mut call_num = 0u8;
        let obs = observer
            .check_active_with_clock(|| {
                call_num += 1;
                if call_num == 1 {
                    let (lock, cv) = &*gate;
                    {
                        let mut phase = lock.lock().unwrap();
                        *phase = 1;
                        cv.notify_all();
                        while *phase < 2 {
                            phase = cv.wait(phase).unwrap();
                        }
                    }
                    Ok(t0)
                } else {
                    Ok(t_after)
                }
            })
            .unwrap();
        let ret_ledger = writer.join().unwrap();
        (obs, ret_ledger)
    });
    assert!(!observer.is_terminated());
    assert!(obs_concurrent.0.write_seq > seq_before);
    assert_eq!(obs_concurrent.0.last_now_ms, t1);
    assert!(observer.check_active_with_clock(|| Ok(t_after + 1)).is_ok());

    let anchor_raw: serde_json::Value =
        serde_json::from_slice(&fs::read(state.join("issuer-redis-anchor.json")).unwrap()).unwrap();
    let expect = IssuerStoreExpectation {
        service_id: policy.service_id.clone(),
        redis_run_id: anchor_raw["redis_run_id"].as_str().unwrap().into(),
        deployment_id: anchor_raw["deployment_id"].as_str().unwrap().into(),
        store_lineage: ident.store_lineage.clone(),
        generation_id: policy.generation_id.clone(),
        policy_digest: p::policy_digest(&policy).unwrap(),
        coordinator_boot: c_boot.clone(),
        members_digest: m_dig.clone(),
        observed_write_seq: obs_concurrent.0.write_seq,
    };
    let mut one_call = 0u8;
    let one_obs = coordinator_issuer_store_check_with_clock(&sock, &expect, || {
        one_call += 1;
        Ok(if one_call == 1 { t0 } else { t_after + 2 })
    })
    .unwrap();
    assert_eq!(one_obs.last_now_ms, t1);

    // 2. Genuine trusted clock regression on one-shot & observer (wall_after < store last_now_ms)
    let mut reg_step = 0u8;
    assert!(matches!(
        coordinator_issuer_store_check_with_clock(&sock, &expect, || {
            reg_step += 1;
            Ok(if reg_step == 1 { t_after + 5 } else { t1 - 1 })
        }),
        Err(LedgerError::UnsafeClock)
    ));

    // Local clock jump backward even if >= store_last_now_ms is refused on observer & latches terminated
    let mut jump_step = 0u8;
    assert!(matches!(
        observer.check_active_with_clock(|| {
            jump_step += 1;
            Ok(if jump_step == 1 {
                t_after + 20
            } else {
                t_after + 15
            })
        }),
        Err(LedgerError::UnsafeClock)
    ));
    assert!(observer.is_terminated());
    assert!(matches!(
        observer.check_active_with_clock(|| Ok(t_after + 30)),
        Err(LedgerError::Faulted)
    ));

    // 3. Generation expiry DURING operation: wall_before < window_end_ms, wall_after == window_end_ms
    let dir_exp = TempDir::new("continuity-expiry");
    let st_exp = dir_exp.0.join("state");
    let keys_exp = dir_exp.0.join("keys");
    let mut p_exp = unique_policy(false, &keys_exp);
    p_exp.window_start_ms = base_now.saturating_sub(1_000);
    p_exp.window_end_ms = base_now + 10_000;
    p_exp.quota_epoch_id = p::quota_epoch(&p_exp, base_now).unwrap();
    let mut l_exp = Ledger::create_with_backend(&st_exp, &p_exp, &cfg, base_now).unwrap();
    l_exp
        .stage_initial(&[7u8; 32], &[8u8; 32], base_now + 1)
        .unwrap();
    l_exp.enable_separated().unwrap();
    let ident_exp = pinned_redis_store_identity(&st_exp, &p_exp).unwrap();
    let mut obs_exp = CoordinatorIssuerStoreObserver::open_staged_with_clock(
        &sock,
        &ident_exp,
        &p_exp,
        &c_boot,
        &m_dig,
        || Ok(base_now + 2),
    )
    .unwrap();
    l_exp
        .activate_separated(&c_boot, &m_dig, base_now + 3)
        .unwrap();
    obs_exp
        .activate_and_pin_with_clock(|| Ok(base_now + 4))
        .unwrap();

    let mut exp_step = 0u8;
    assert!(matches!(
        obs_exp.check_active_with_clock(|| {
            exp_step += 1;
            Ok(if exp_step == 1 {
                p_exp.window_end_ms - 1
            } else {
                p_exp.window_end_ms
            })
        }),
        Err(LedgerError::WindowClosed)
    ));
    assert!(obs_exp.is_terminated());
    assert!(matches!(
        obs_exp.check_active_with_clock(|| Ok(p_exp.window_end_ms - 1)),
        Err(LedgerError::Faulted)
    ));

    // 4. Genuine store continuity loss: write_seq rollback below observed_write_seq
    let dir_rb = TempDir::new("continuity-rollback");
    let st_rb = dir_rb.0.join("state");
    let keys_rb = dir_rb.0.join("keys");
    let p_rb = unique_policy(false, &keys_rb);
    let mut l_rb = Ledger::create_with_backend(&st_rb, &p_rb, &cfg, base_now).unwrap();
    l_rb.stage_initial(&[7u8; 32], &[8u8; 32], base_now + 1)
        .unwrap();
    l_rb.enable_separated().unwrap();
    let ident_rb = pinned_redis_store_identity(&st_rb, &p_rb).unwrap();
    let mut obs_rb = CoordinatorIssuerStoreObserver::open_staged_with_clock(
        &sock,
        &ident_rb,
        &p_rb,
        &c_boot,
        &m_dig,
        || Ok(base_now + 2),
    )
    .unwrap();
    l_rb.activate_separated(&c_boot, &m_dig, base_now + 3)
        .unwrap();
    obs_rb
        .activate_and_pin_with_clock(|| Ok(base_now + 4))
        .unwrap();
    let mut raw = redis::Client::open(ConnectionAddr::Unix(sock))
        .unwrap()
        .get_connection()
        .unwrap();
    let _: i64 = redis::cmd("HSET")
        .arg(format!("tf:issuer:v1:{}:meta", p_rb.service_id))
        .arg("write_seq")
        .arg("1")
        .query(&mut raw)
        .unwrap();
    assert!(matches!(
        obs_rb.check_active_with_clock(|| Ok(base_now + 5)),
        Err(LedgerError::Storage)
    ));
    assert!(obs_rb.is_terminated());
}

#[test]
#[ignore]
fn redis_capacity_constants_and_real_noeviction_oom() {
    let sock = redis_socket_from_env();
    let client = redis::Client::open(ConnectionAddr::Unix(sock.clone())).unwrap();
    let mut raw = client.get_connection().unwrap();
    let cfg = redis_cfg(&sock);
    let now = server::now().unwrap();

    // Subcase A: real MAX_GRANTS=10000 and MAX_GENERATIONS=256 bounds without 10,000 RSA ops
    // (explicitly synthetic meta counter state to test exact Lua guard constants without faulting store).
    let dir = TempDir::new("cap-constants");
    let state = dir.0.join("state");
    let keys = dir.0.join("keys");
    let key_file = keys.join("issuer-key.der");
    let policy = unique_policy(false, &keys);
    let l = Ledger::create_with_backend(&state, &policy, &cfg, now).unwrap();
    drop(l);
    let mut issuer = Issuer::open_with_backend(&state, &policy, &key_file, &cfg, now + 1).unwrap();
    let (r1, b1, v1) = make_registration(&policy, now + 1, 41, 1);
    let ack1 = issuer.register(&r1, now + 1).unwrap();

    let meta_key = format!("tf:issuer:v1:{}:meta", policy.service_id);
    let _: i64 = redis::cmd("HSET")
        .arg(&meta_key)
        .arg("grants_count")
        .arg("10000")
        .query(&mut raw)
        .unwrap();
    let (r2, _, _) = make_registration(&policy, now + 2, 42, 1);
    assert!(matches!(
        issuer.register(&r2, now + 2),
        Err(LedgerError::Capacity)
    ));
    // Capacity refusal MUST NOT latch store faulted: existing grant still issues cleanly!
    let req1 = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack1.grant_id,
        descriptor: r1.descriptor,
        voucher_b64url: p::b64(&v1),
        blinded_requests_b64url: b1,
    };
    let resp1 = issuer.issue(&req1, || Ok(now + 3)).unwrap();
    p::validate_issue_response(&resp1, &req1, &policy).unwrap();
    drop(issuer);
    // Open-time accounting check catches injected grants_count=10000 vs actual=1.
    assert!(matches!(
        Ledger::open_with_backend(&state, &policy, &cfg, false, now + 4),
        Err(LedgerError::Storage)
    ));

    // Stage successor at MAX_GENERATIONS=256 on a managed retired generation -> Err(Capacity)
    let dir_g = TempDir::new("cap-gens");
    let st_g = dir_g.0.join("state");
    let p_g = unique_policy(false, &dir_g.0.join("keys"));
    let mut ledger = Ledger::create_with_backend(&st_g, &p_g, &cfg, now).unwrap();
    ledger
        .stage_initial(&[7u8; 32], &[8u8; 32], now + 1)
        .unwrap();
    ledger.begin_revoke(now + 2).unwrap();
    ledger.finish_fence(now + 3).unwrap();
    let meta_g = format!("tf:issuer:v1:{}:meta", p_g.service_id);
    let _: i64 = redis::cmd("HSET")
        .arg(&meta_g)
        .arg("generations_count")
        .arg("256")
        .query(&mut raw)
        .unwrap();
    let next_keys = dir_g.0.join("next-keys");
    let mut next_p = unique_policy(false, &next_keys);
    next_p.service_id = p_g.service_id.clone();
    next_p.issuer_origin = p_g.issuer_origin.clone();
    next_p.gateway_origin = p_g.gateway_origin.clone();
    next_p.resource_id = p_g.resource_id.clone();
    next_p.window_start_ms = p_g.window_end_ms;
    next_p.window_end_ms = p_g.window_end_ms + 300_000;
    next_p.quota_epoch_id = p::epoch_id(
        &next_p.service_id,
        next_p.window_start_ms,
        next_p.window_end_ms,
    )
    .unwrap();
    assert!(matches!(
        ledger.stage_successor(&next_p, &[9u8; 32], &[10u8; 32], now + 4),
        Err(LedgerError::Capacity)
    ));

    // Subcase B: real Redis `noeviction` maxmemory OOM if configured by test runner
    if let Ok(oom_sock_s) = std::env::var("TOKENFORGE_ISSUER_REDIS_OOM_SOCKET") {
        let oom_sock = PathBuf::from(oom_sock_s);
        let oom_cfg = redis_cfg(&oom_sock);
        let mut oom_raw = redis::Client::open(ConnectionAddr::Unix(oom_sock))
            .unwrap()
            .get_connection()
            .unwrap();
        let oom_dir = TempDir::new("real-oom");
        let oom_state = oom_dir.0.join("state");
        let oom_policy = unique_policy(false, &oom_dir.0.join("keys"));
        let mut oom_ledger =
            Ledger::create_with_backend(&oom_state, &oom_policy, &oom_cfg, now + 10).unwrap();
        let (r0, _, _) = make_registration(&oom_policy, now + 11, 43, 2);
        let ack0 = oom_ledger.register(&r0, now + 11).unwrap();

        // Fill non-authoritative padding until Redis noeviction rejects writes.
        let mut pad_keys = Vec::new();
        let chunk = "x".repeat(4096);
        for i in 0..2048usize {
            let pk = format!("step4:oom:pad:{i}");
            let res: redis::RedisResult<String> =
                redis::cmd("SET").arg(&pk).arg(&chunk).query(&mut oom_raw);
            if res.is_err() {
                break;
            }
            pad_keys.push(pk);
        }
        assert!(
            !pad_keys.is_empty(),
            "expected some padding writes before hitting maxmemory"
        );
        // Tight margin (<512 bytes) so LUA_REGISTER exceeds maxmemory inside Redis!
        let tiny = "y".repeat(256);
        for j in 0..256usize {
            let pk = format!("step4:oom:tiny:{j}");
            if redis::cmd("SET")
                .arg(&pk)
                .arg(&tiny)
                .query::<String>(&mut oom_raw)
                .is_err()
            {
                break;
            }
            pad_keys.push(pk);
        }

        let (mut r_oom, _, _) = make_registration(&oom_policy, now + 12, 44, 1);
        r_oom.admission_principal = "cc".repeat(16);
        assert!(matches!(
            oom_ledger.register(&r_oom, now + 12),
            Err(LedgerError::Storage)
        ));
        assert!(matches!(oom_ledger.status(), Err(LedgerError::Faulted)));
        drop(oom_ledger);

        // Zero evictions of authoritative data
        let stats: String = redis::cmd("INFO").arg("stats").query(&mut oom_raw).unwrap();
        let evicted = stats
            .lines()
            .find_map(|l| l.strip_prefix("evicted_keys:"))
            .map(str::trim)
            .unwrap_or("missing");
        assert_eq!(evicted, "0");
        let existing_state: String = redis::cmd("HGET")
            .arg(format!(
                "tf:issuer:v1:{}:grant:{}",
                oom_policy.service_id, ack0.grant_id
            ))
            .arg("state")
            .query(&mut oom_raw)
            .unwrap();
        assert_eq!(existing_state, "REGISTERED");

        // Free all padding -> terminal latch stays permanent even after memory frees!
        for pk in pad_keys {
            let _: redis::RedisResult<i64> = redis::cmd("DEL").arg(pk).query(&mut oom_raw);
        }
        assert!(matches!(
            Ledger::open_with_backend(&oom_state, &oom_policy, &oom_cfg, false, now + 13),
            Err(LedgerError::Faulted)
        ));
    }
}

#[test]
#[ignore]
fn redis_inconsistent_accounting_and_all_dangling_indexes_refused() {
    let sock = redis_socket_from_env();
    let client = redis::Client::open(ConnectionAddr::Unix(sock.clone())).unwrap();
    let mut raw = client.get_connection().unwrap();
    let cfg = redis_cfg(&sock);
    let now = server::now().unwrap();

    // 1. Deleted alloc hash with non-empty alloc_grants set -> Err(Storage) & Faulted
    {
        let dir = TempDir::new("inc-alloc");
        let st = dir.0.join("state");
        let p = unique_policy(false, &dir.0.join("keys"));
        let mut l = Ledger::create_with_backend(&st, &p, &cfg, now).unwrap();
        let (r1, _, _) = make_registration(&p, now + 1, 51, 1);
        l.register(&r1, now + 1).unwrap();
        let _: i64 = redis::cmd("DEL")
            .arg(format!(
                "tf:issuer:v1:{}:alloc:{}:{}",
                p.service_id, p.quota_epoch_id, r1.admission_principal
            ))
            .query(&mut raw)
            .unwrap();
        let (r2, _, _) = make_registration(&p, now + 2, 52, 1);
        assert!(matches!(
            l.register(&r2, now + 2),
            Err(LedgerError::Storage)
        ));
        assert!(matches!(l.status(), Err(LedgerError::Faulted)));
    }

    // 2a/2b/2c: Dangling idx:reg, idx:op, idx:vcomm pointing to missing grant hash -> Err(Storage)
    for mode in ["reg", "op", "vcomm"] {
        let dir = TempDir::new(&format!("inc-idx-{mode}"));
        let st = dir.0.join("state");
        let p = unique_policy(false, &dir.0.join("keys"));
        let mut l = Ledger::create_with_backend(&st, &p, &cfg, now).unwrap();
        let (r1, _, _) = make_registration(&p, now + 1, 53, 1);
        let ack1 = l.register(&r1, now + 1).unwrap();
        let pfx = format!("tf:issuer:v1:{}", p.service_id);
        let _: i64 = redis::cmd("DEL")
            .arg(format!("{pfx}:grant:{}", ack1.grant_id))
            .query(&mut raw)
            .unwrap();
        let (mut probe, _, _) = make_registration(&p, now + 2, 54, 1);
        if mode == "reg" {
            probe.descriptor.registration_id = r1.descriptor.registration_id.clone();
        } else if mode == "op" {
            probe.descriptor.operation_id = r1.descriptor.operation_id.clone();
        } else {
            probe.descriptor.voucher_commitment = r1.descriptor.voucher_commitment.clone();
        }
        assert!(matches!(
            l.register(&probe, now + 2),
            Err(LedgerError::Storage)
        ));
        assert!(matches!(l.status(), Err(LedgerError::Faulted)));
    }

    // 3. REGISTERED grant with unexpected op state -> Err(Storage) on open-time reconciliation AND runtime issue
    {
        let dir = TempDir::new("inc-reg-op");
        let st = dir.0.join("state");
        let keys = dir.0.join("keys");
        let key_file = keys.join("issuer-key.der");
        let p = unique_policy(false, &keys);
        let l = Ledger::create_with_backend(&st, &p, &cfg, now).unwrap();
        drop(l);
        let mut issuer = Issuer::open_with_backend(&st, &p, &key_file, &cfg, now + 1).unwrap();
        let (r1, b1, v1) = make_registration(&p, now + 1, 55, 1);
        let ack1 = issuer.register(&r1, now + 1).unwrap();
        let _: i64 = redis::cmd("HSET")
            .arg(format!(
                "tf:issuer:v1:{}:op:{}",
                p.service_id, ack1.grant_id
            ))
            .arg("state")
            .arg("RESERVED")
            .query(&mut raw)
            .unwrap();
        let req1 = IssueRequest {
            profile: p::profile().into(),
            grant_id: ack1.grant_id,
            descriptor: r1.descriptor,
            voucher_b64url: p::b64(&v1),
            blinded_requests_b64url: b1,
        };
        assert!(matches!(
            issuer.issue(&req1, || Ok(now + 2)),
            Err(LedgerError::Storage)
        ));
        assert!(matches!(
            issuer.register(&make_registration(&p, now + 3, 58, 1).0, now + 3),
            Err(LedgerError::Faulted)
        ));
        drop(issuer);
        // Fresh open also fails closed because issuer.issue latched terminal_faulted = true on disk and Redis.
        assert!(matches!(
            Issuer::open_with_backend(&st, &p, &key_file, &cfg, now + 4),
            Err(LedgerError::Faulted)
        ));
    }

    // 4. COMPLETED op with empty response_json -> Err(Storage) & 0 signings on exact retry
    {
        let dir = TempDir::new("inc-empty-resp");
        let st = dir.0.join("state");
        let keys = dir.0.join("keys");
        let key_file = keys.join("issuer-key.der");
        let p = unique_policy(false, &keys);
        let l = Ledger::create_with_backend(&st, &p, &cfg, now).unwrap();
        drop(l);
        let mut issuer = Issuer::open_with_backend(&st, &p, &key_file, &cfg, now + 1).unwrap();
        let (r1, b1, v1) = make_registration(&p, now + 2, 56, 1);
        let ack1 = issuer.register(&r1, now + 2).unwrap();
        let req1 = IssueRequest {
            profile: p::profile().into(),
            grant_id: ack1.grant_id.clone(),
            descriptor: r1.descriptor,
            voucher_b64url: p::b64(&v1),
            blinded_requests_b64url: b1,
        };
        let _ = issuer.issue(&req1, || Ok(now + 3)).unwrap();
        let _: i64 = redis::cmd("HSET")
            .arg(format!(
                "tf:issuer:v1:{}:op:{}",
                p.service_id, ack1.grant_id
            ))
            .arg("response_json")
            .arg("")
            .query(&mut raw)
            .unwrap();
        assert!(matches!(
            issuer.issue(&req1, || Ok(now + 4)),
            Err(LedgerError::Storage)
        ));
        assert!(matches!(
            issuer.register(&make_registration(&p, now + 5, 57, 1).0, now + 5),
            Err(LedgerError::Faulted)
        ));
    }
}

#[cfg(feature = "fault-injection")]
#[test]
#[ignore]
fn redis_split_anchor_failures_across_create_enable_and_successor() {
    let sock = redis_socket_from_env();
    let cfg = redis_cfg(&sock);
    let now = server::now().unwrap();
    set_fault_mode(0);

    // 1. Split failure during explicit_create: Redis committed create, anchor write failed
    {
        let dir = TempDir::new("split-create");
        let st = dir.0.join("state");
        let p = unique_policy(false, &dir.0.join("keys"));
        set_fault_mode(1);
        assert!(matches!(
            Ledger::create_with_backend(&st, &p, &cfg, now),
            Err(LedgerError::Storage)
        ));
        set_fault_mode(0);
        assert!(!st.join("issuer-redis-anchor.json").exists());
        assert!(matches!(
            Ledger::open_with_backend(&st, &p, &cfg, false, now + 1),
            Err(LedgerError::Uninitialized)
        ));
        assert!(matches!(
            Ledger::create_with_backend(&st, &p, &cfg, now + 2),
            Err(LedgerError::AlreadyInitialized)
        ));
    }

    // 2. Split failure during stage_successor: Redis committed next generation, disk anchor kept old generation
    {
        let dir = TempDir::new("split-succ");
        let st = dir.0.join("state");
        let p1 = unique_policy(false, &dir.0.join("keys"));
        let mut l = Ledger::create_with_backend(&st, &p1, &cfg, now).unwrap();
        l.stage_initial(&[7u8; 32], &[8u8; 32], now + 1).unwrap();
        l.begin_revoke(now + 2).unwrap();
        l.finish_fence(now + 3).unwrap();

        let mut p2 = unique_policy(false, &dir.0.join("keys2"));
        p2.service_id = p1.service_id.clone();
        p2.issuer_origin = p1.issuer_origin.clone();
        p2.gateway_origin = p1.gateway_origin.clone();
        p2.resource_id = p1.resource_id.clone();
        p2.window_start_ms = p1.window_end_ms;
        p2.window_end_ms = p1.window_end_ms + 300_000;
        p2.quota_epoch_id =
            p::epoch_id(&p2.service_id, p2.window_start_ms, p2.window_end_ms).unwrap();

        set_fault_mode(1);
        assert!(matches!(
            l.stage_successor(&p2, &[9u8; 32], &[10u8; 32], now + 4),
            Err(LedgerError::Storage)
        ));
        set_fault_mode(0);
        assert!(matches!(l.status(), Err(LedgerError::Faulted)));
        drop(l);

        let anchor: serde_json::Value =
            serde_json::from_slice(&fs::read(st.join("issuer-redis-anchor.json")).unwrap())
                .unwrap();
        assert_eq!(anchor["current_generation"], p1.generation_id);
        assert_eq!(anchor["terminal_faulted"], false);
        assert!(matches!(
            Ledger::open_with_backend(&st, &p1, &cfg, false, now + 5),
            Err(LedgerError::PolicyMismatch)
        ));
        assert!(matches!(
            Ledger::open_with_backend(&st, &p2, &cfg, false, now + 5),
            Err(LedgerError::PolicyMismatch)
        ));
    }

    // 3. Split failure during enable_separated: Redis set separated=1, disk anchor stayed separated=false; both separated=true/false open refuse cleanly
    {
        let dir = TempDir::new("split-enable");
        let st = dir.0.join("state");
        let p = unique_policy(false, &dir.0.join("keys"));
        let mut l = Ledger::create_with_backend(&st, &p, &cfg, now).unwrap();
        l.stage_initial(&[7u8; 32], &[8u8; 32], now + 1).unwrap();
        set_fault_mode(1);
        assert!(matches!(l.enable_separated(), Err(LedgerError::Storage)));
        set_fault_mode(0);
        assert!(matches!(l.status(), Err(LedgerError::Faulted)));
        drop(l);
        let anchor: serde_json::Value =
            serde_json::from_slice(&fs::read(st.join("issuer-redis-anchor.json")).unwrap())
                .unwrap();
        assert_eq!(anchor["separated"], false);
        assert_eq!(anchor["terminal_faulted"], false);
        assert!(matches!(
            Ledger::open_with_backend(&st, &p, &cfg, true, now + 2),
            Err(LedgerError::Uninitialized)
        ));
        assert!(matches!(
            Ledger::open_with_backend(&st, &p, &cfg, false, now + 2),
            Err(LedgerError::Uninitialized)
        ));
    }
}

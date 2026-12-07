#![cfg(unix)]
#[path = "../../issuer/tests/support/mod.rs"]
mod support;
use std::{sync::Arc, time::Duration};
use support::Harness;
use tokenforge_issuer::{Ledger, LedgerError, generate_key, server::now};
use tokenforge_protocol::{self as p, Policy, RegisterGrant, runtime::Authority};

fn registration(policy: &Policy, n: u64) -> RegisterGrant {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap();
    let mut r: RegisterGrant =
        serde_json::from_value(fixture["messages"]["RegisterGrant"].clone()).unwrap();
    let d = &mut r.descriptor;
    d.registration_id = format!("{n:032x}");
    d.operation_id = format!("{:032x}", n + 100);
    d.voucher_commitment = p::hash(&[n as u8; 32]);
    d.service_id = policy.service_id.clone();
    d.generation_id = policy.generation_id.clone();
    d.quota_epoch_id = policy.quota_epoch_id.clone();
    d.issuer_key_id = policy.issuer_key_id.clone();
    d.policy_digest = p::policy_digest(policy).unwrap();
    d.batch_count = 1;
    r
}
fn next(h: &Harness) -> Policy {
    generate_key(&h.root.join("next-secrets")).unwrap();
    let bytes = std::fs::read(h.root.join("next-secrets/issuer-public.spki")).unwrap();
    let mut next = h.policy.clone();
    next.generation_id = "77777777777777777777777777777777".into();
    next.issuer_key_id = p::hash(&bytes);
    next.issuer_key_spki_b64url = p::b64(&bytes);
    next
}
#[test]
fn managed_generation_is_one_shot_and_rotation_preserves_real_epoch() {
    let h = Harness::new(false);
    let mut db = Ledger::open(&h.root.join("state"), &h.policy, now().unwrap()).unwrap();
    db.stage_initial(&[1; 32], &[2; 32], now().unwrap())
        .unwrap();
    drop(db);
    assert_eq!(
        tokenforge_issuer::Issuer::open(
            &h.root.join("state"),
            &h.policy,
            &h.root.join("secrets/issuer-key.der"),
            now().unwrap()
        )
        .err(),
        Some(LedgerError::PolicyMismatch)
    );
    let mut db = Ledger::open(&h.root.join("state"), &h.policy, now().unwrap()).unwrap();
    assert_eq!(db.generation_state().unwrap(), "STAGED");
    let r = registration(&h.policy, 1);
    assert_eq!(
        db.register(&r, now().unwrap()).err(),
        Some(LedgerError::Retired)
    );
    db.activate_generation(now().unwrap()).unwrap();
    assert_eq!(
        db.activate_generation(now().unwrap()).err(),
        Some(LedgerError::Conflict)
    );
    db.register(&r, now().unwrap()).unwrap();
    let next = next(&h);
    assert!(
        db.stage_successor(&next, &[3; 32], &[4; 32], now().unwrap())
            .is_err()
    );
    db.begin_revoke(now().unwrap()).unwrap();
    assert!(!db.fence_complete().unwrap());
    assert!(
        db.register(&registration(&h.policy, 2), now().unwrap())
            .is_err()
    );
    db.finish_fence(now().unwrap()).unwrap();
    assert!(db.fence_complete().unwrap());
    assert!(
        db.stage_successor(&next, &[2; 32], &[3; 32], now().unwrap())
            .is_err()
    );
    let mut overlap = next.clone();
    overlap.window_start_ms += 1;
    overlap.quota_epoch_id = p::epoch_id(
        &overlap.service_id,
        overlap.window_start_ms,
        overlap.window_end_ms,
    )
    .unwrap();
    assert!(
        db.stage_successor(&overlap, &[3; 32], &[4; 32], now().unwrap())
            .is_err()
    );
    db.stage_successor(&next, &[3; 32], &[4; 32], now().unwrap())
        .unwrap();
    assert_eq!(db.allocation(&r.admission_principal).unwrap().allocated, 1);
    assert_eq!(db.generation_state().unwrap(), "STAGED");
    drop(db);
    assert!(Ledger::open(&h.root.join("state"), &h.policy, now().unwrap()).is_err());
    let mut db = Ledger::open(&h.root.join("state"), &next, now().unwrap()).unwrap();
    db.activate_generation(now().unwrap()).unwrap();
    for n in 2..=5 {
        db.register(&registration(&next, n), now().unwrap())
            .unwrap();
    }
    assert_eq!(
        db.register(&registration(&next, 6), now().unwrap()).err(),
        Some(LedgerError::Denied)
    );
    assert_eq!(db.allocation(&r.admission_principal).unwrap().allocated, 5);
}
#[test]
fn worker_receipt_keeps_exclusive_os_ownership_until_actual_drop() {
    let h = Harness::new(false);
    let db = Ledger::open(&h.root.join("state"), &h.policy, now().unwrap()).unwrap();
    let authority = Arc::new(Authority::with_owner(db.ownership_lease().unwrap()));
    authority.activate();
    let permit = authority.enter().unwrap();
    drop(db);
    assert!(!authority.drain(Duration::ZERO));
    drop(authority);
    assert_eq!(
        Ledger::open(&h.root.join("state"), &h.policy, now().unwrap()).err(),
        Some(LedgerError::AlreadyOpen)
    );
    drop(permit);
    assert!(Ledger::open(&h.root.join("state"), &h.policy, now().unwrap()).is_ok());
}

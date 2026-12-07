#![cfg(unix)]
mod support;
use std::fs;
use support::Harness;
use tokenforge_issuer::{Issuer, Ledger, LedgerError, Signer, server};
use tokenforge_protocol::{self as p, GrantDescriptor, IssueRequest, RegisterGrant};

fn registration(h: &Harness, n: u8) -> (RegisterGrant, Vec<String>) {
    // Synthetic nonzero representatives for accounting/failure-path tests.
    // Real TS client issuance/finalization is exercised by check-issuer.mjs.
    let mut request = vec![
        0,
        2,
        u8::from_str_radix(&h.policy.issuer_key_id[62..], 16).unwrap(),
    ];
    request.extend([0; 255]);
    request.push(n);
    let batch = vec![p::b64(&request)];
    let d = GrantDescriptor {
        profile: p::profile().into(),
        registration_id: format!("{n:032x}"),
        operation_id: format!("{:032x}", u64::from(n) + 100),
        service_id: h.policy.service_id.clone(),
        generation_id: h.policy.generation_id.clone(),
        quota_epoch_id: h.policy.quota_epoch_id.clone(),
        policy_digest: p::policy_digest(&h.policy).unwrap(),
        issuer_key_id: h.policy.issuer_key_id.clone(),
        suite: p::spec()["suite"].as_str().unwrap().into(),
        batch_count: 1,
        batch_digest: p::batch_digest(&h.policy, &batch).unwrap(),
        voucher_commitment: p::hash(&[n; 32]),
    };
    (
        RegisterGrant {
            profile: p::profile().into(),
            admission_principal: "11".repeat(16),
            descriptor: d,
        },
        batch,
    )
}
#[test]
fn key_policy_and_private_file_checks() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let h = Harness::new(false);
    let key = h.root.join("secrets/issuer-key.der");
    assert!(Signer::load(&key, &h.policy).is_ok());
    let mut other = h.policy.clone();
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap();
    other.issuer_key_spki_b64url = fixture["messages"]["Policy"]["issuer_key_spki_b64url"]
        .as_str()
        .unwrap()
        .into();
    other.issuer_key_id = fixture["messages"]["Policy"]["issuer_key_id"]
        .as_str()
        .unwrap()
        .into();
    assert!(matches!(
        Signer::load(&key, &other),
        Err(LedgerError::PolicyMismatch)
    ));
    fs::set_permissions(&key, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(matches!(
        Signer::load(&key, &h.policy),
        Err(LedgerError::UnsafePath)
    ));
    fs::set_permissions(&key, fs::Permissions::from_mode(0o600)).unwrap();
    symlink(&key, h.root.join("secrets/alias.der")).unwrap();
    assert!(Signer::load(&h.root.join("secrets/alias.der"), &h.policy).is_err());
    let mut bytes = fs::read(&key).unwrap();
    bytes.push(0);
    fs::write(&key, bytes).unwrap();
    assert!(Signer::load(&key, &h.policy).is_err());
}
#[test]
fn expired_after_signing_never_commits_success_or_refills() {
    use std::cell::Cell;
    let h = Harness::new(false);
    let (r, batch) = registration(&h, 1);
    let mut issuer = Issuer::open(
        &h.root.join("state"),
        &h.policy,
        &h.root.join("secrets/issuer-key.der"),
        server::now().unwrap(),
    )
    .unwrap();
    let ack = issuer.register(&r, server::now().unwrap()).unwrap();
    let request = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack.grant_id,
        descriptor: r.descriptor,
        voucher_b64url: p::b64(&[1; 32]),
        blinded_requests_b64url: batch,
    };
    let calls = Cell::new(0);
    let result = issuer.issue(&request, || {
        let count = calls.get();
        calls.set(count + 1);
        Ok(if count == 0 {
            h.policy.window_end_ms - 1
        } else {
            h.policy.window_end_ms
        })
    });
    assert!(matches!(result, Err(LedgerError::WindowClosed)));
    drop(issuer);
    let ledger = Ledger::open(&h.root.join("state"), &h.policy, h.policy.window_end_ms).unwrap();
    assert_eq!(
        ledger.allocation(&r.admission_principal).unwrap().allocated,
        1
    );
    assert_eq!(ledger.status().unwrap().reservations, 1);
    let sql = rusqlite::Connection::open(h.root.join("state/ledger.sqlite3")).unwrap();
    let complete: i64 = sql
        .query_row(
            "SELECT count(*) FROM issuance_operations WHERE state='COMPLETED'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(complete, 0);
}
#[test]
fn http_boundaries_no_identity_headers_and_no_implicit_readiness() {
    let h = Harness::new(true);
    let (status, body, headers) = h.exchange(false, "GET", "/v2/holder/config", b"", "");
    assert_eq!(status, 200);
    assert!(headers.contains("cache-control: no-store"));
    assert!(p::decode::<p::Policy>(&body).is_ok());
    assert_eq!(h.exchange(false, "GET", "/health/ready", b"", "").0, 503);
    for header in [
        "Cookie: session=x\r\n",
        "Authorization: Bearer x\r\n",
        "Forwarded: for=unknown\r\n",
        "X-Forwarded-For: x\r\n",
        "Content-Encoding: gzip\r\n",
        "X-Duplicate: a\r\nX-Duplicate: b\r\n",
    ] {
        assert_eq!(
            h.exchange(false, "GET", "/v2/holder/config", b"", header).0,
            400
        );
    }
    let (r, _) = registration(&h, 1);
    let bytes = p::encode(&r).unwrap();
    assert_eq!(
        h.exchange(false, "POST", "/v2/private/register-grant", &bytes, "")
            .0,
        400
    );
    assert_eq!(h.exchange(true, "GET", "/v2/holder/config", b"", "").0, 400);
    assert_eq!(
        h.exchange(true, "POST", "/v2/private/register-grant?x=1", &bytes, "")
            .0,
        400
    );
    let (status, ack, _) = h.exchange(true, "POST", "/v2/private/register-grant", &bytes, "");
    assert_eq!(status, 200);
    assert!(p::decode::<p::GrantAck>(&ack).is_ok());
    assert_eq!(
        h.exchange(true, "POST", "/v2/private/register-grant", b"{}", "")
            .0,
        400
    );
}

#[test]
fn completed_batch_is_durable_and_corruption_faults_closed() {
    let h = Harness::new(false);
    let (r, batch) = registration(&h, 2);
    let key = h.root.join("secrets/issuer-key.der");
    let mut issuer = Issuer::open(
        &h.root.join("state"),
        &h.policy,
        &key,
        server::now().unwrap(),
    )
    .unwrap();
    let ack = issuer.register(&r, server::now().unwrap()).unwrap();
    let request = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack.grant_id,
        descriptor: r.descriptor.clone(),
        voucher_b64url: p::b64(&[2; 32]),
        blinded_requests_b64url: batch,
    };
    let response = issuer.issue(&request, server::now).unwrap();
    let expected = p::encode(&response).unwrap();
    let sql = rusqlite::Connection::open(h.root.join("state/ledger.sqlite3")).unwrap();
    let (state, wire): (String, Vec<u8>) = sql
        .query_row(
            "SELECT state,response_json FROM issuance_operations",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, "COMPLETED");
    assert!(wire == expected, "whole stored batch differs");
    drop(issuer);
    let mut issuer = Issuer::open(
        &h.root.join("state"),
        &h.policy,
        &key,
        server::now().unwrap(),
    )
    .unwrap();
    assert!(
        p::encode(&issuer.issue(&request, server::now).unwrap()).unwrap() == expected,
        "stored retry differs"
    );
    // Test-only corruption; never a second application writer.
    sql.execute_batch("PRAGMA synchronous=FULL").unwrap();
    sql.execute(
        "UPDATE issuance_operations SET response_json=?1",
        [b"{}".as_slice()],
    )
    .unwrap();
    assert!(matches!(
        issuer.issue(&request, server::now),
        Err(LedgerError::Storage)
    ));
    assert!(matches!(
        issuer.issue(&request, server::now),
        Err(LedgerError::Faulted)
    ));
    drop(issuer);
    drop(sql);
    assert!(matches!(
        Ledger::open(&h.root.join("state"), &h.policy, server::now().unwrap()),
        Err(LedgerError::Faulted)
    ));
}

#[test]
fn pending_exact_reservation_can_finish_without_new_allocation() {
    let h = Harness::new(false);
    let (r, batch) = registration(&h, 3);
    let mut ledger =
        Ledger::open(&h.root.join("state"), &h.policy, server::now().unwrap()).unwrap();
    let ack = ledger.register(&r, server::now().unwrap()).unwrap();
    let request = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack.grant_id,
        descriptor: r.descriptor.clone(),
        voucher_b64url: p::b64(&[3; 32]),
        blinded_requests_b64url: batch,
    };
    ledger.reserve(&request, server::now().unwrap()).unwrap();
    drop(ledger);
    let mut issuer = Issuer::open(
        &h.root.join("state"),
        &h.policy,
        &h.root.join("secrets/issuer-key.der"),
        server::now().unwrap(),
    )
    .unwrap();
    let response = issuer.issue(&request, server::now).unwrap();
    p::validate_issue_response(&response, &request, &h.policy).unwrap();
    drop(issuer);
    let ledger = Ledger::open(&h.root.join("state"), &h.policy, server::now().unwrap()).unwrap();
    assert_eq!(
        ledger.allocation(&r.admission_principal).unwrap().allocated,
        1
    );
    assert_eq!(ledger.status().unwrap().reservations, 1);
}

#[test]
fn unknown_clock_faults_issuer_and_provisioning_never_overwrites() {
    let h = Harness::new(false);
    let key = h.root.join("secrets/issuer-key.der");
    let before = p::hash(&fs::read(&key).unwrap());
    assert!(tokenforge_issuer::generate_key(&h.root.join("secrets")).is_err());
    assert!(p::hash(&fs::read(&key).unwrap()) == before, "key changed");
    let (r, batch) = registration(&h, 4);
    let mut issuer = Issuer::open(
        &h.root.join("state"),
        &h.policy,
        &key,
        server::now().unwrap(),
    )
    .unwrap();
    let ack = issuer.register(&r, server::now().unwrap()).unwrap();
    let request = IssueRequest {
        profile: p::profile().into(),
        grant_id: ack.grant_id,
        descriptor: r.descriptor,
        voucher_b64url: p::b64(&[4; 32]),
        blinded_requests_b64url: batch,
    };
    assert!(matches!(
        issuer.issue(&request, || Err(LedgerError::UnsafeClock)),
        Err(LedgerError::UnsafeClock)
    ));
    assert!(matches!(
        issuer.issue(&request, server::now),
        Err(LedgerError::Faulted)
    ));
}

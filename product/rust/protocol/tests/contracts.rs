use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokenforge_protocol::*;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../fixtures/holder-v2-golden.json")).unwrap()
}
fn message<T: DeserializeOwned>(f: &Value, name: &str) -> T {
    serde_json::from_value(f["messages"][name].clone()).unwrap()
}
fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}
fn accepts(kind: &str, wire: &[u8]) -> bool {
    macro_rules! kinds { ($($name:ident),*) => { match kind { $(stringify!($name) => decode::<$name>(wire).is_ok(),)* _ => panic!("unknown fixture type") } }; }
    kinds!(
        Policy,
        GrantDescriptor,
        RegisterGrant,
        GrantAck,
        IssueRequest,
        IssueResponse,
        PrepareRequest,
        PrepareResponse,
        NonceRequest,
        NonceBody,
        Nonce,
        ProofContext,
        RedeemRequest,
        Error,
        AdminCommand,
        AdminResult
    )
}
#[test]
fn independent_golden_wire_and_bindings() {
    let f = fixture();
    let p: Policy = message(&f, "Policy");
    let issue: IssueRequest = message(&f, "IssueRequest");
    let d = &issue.descriptor;
    let proof: ProofContext = message(&f, "ProofContext");
    let context_key = unhex(f["test_context_key_hex"].as_str().unwrap());
    let nonce_key = unhex(f["test_nonce_key_hex"].as_str().unwrap());
    for (kind, wire) in f["canonical_messages"].as_object().unwrap() {
        assert!(accepts(kind, &unhex(wire.as_str().unwrap())), "{kind}");
    }
    assert_eq!(hex(&encode(&p).unwrap()), f["canonical_messages"]["Policy"]);
    assert_eq!(policy_digest(&p).unwrap(), f["expected"]["policy_digest"]);
    assert_eq!(
        batch_digest(&p, &issue.blinded_requests_b64url).unwrap(),
        f["expected"]["batch_digest"]
    );
    assert_eq!(
        descriptor_digest(d).unwrap(),
        f["expected"]["descriptor_digest"]
    );
    assert_eq!(
        operation_digest(&issue, &p).unwrap(),
        f["expected"]["operation_digest"]
    );
    assert_eq!(
        holder_key_hash(&proof.holder_key_spki_b64url).unwrap(),
        f["expected"]["holder_key_hash"]
    );
    assert_eq!(
        hex(&context_input(&p, &proof.holder_key_spki_b64url).unwrap()),
        f["expected"]["context_input_hex"]
    );
    assert_eq!(
        hex(&challenge(&p, &proof.holder_key_spki_b64url, &context_key).unwrap()),
        f["expected"]["challenge_hex"]
    );
    assert_eq!(
        hex(&nonce_input(&proof.nonce.body).unwrap()),
        f["expected"]["nonce_input_hex"]
    );
    assert_eq!(
        hex(&proof_input(&proof, &p, f["now_ms"].as_u64().unwrap()).unwrap()),
        f["expected"]["proof_input_hex"]
    );
    assert_eq!(spend_id(&proof, &p).unwrap(), f["expected"]["spend_id"]);
    check_holder_context(&proof, &p, &context_key).unwrap();
    check_mac(
        &nonce_key,
        &nonce_input(&proof.nonce.body).unwrap(),
        &proof.nonce.mac,
    )
    .unwrap();
    validate_registration(&message(&f, "RegisterGrant"), &p).unwrap();
    validate_ack(&message(&f, "GrantAck"), d, &p).unwrap();
    validate_issue_response(&message(&f, "IssueResponse"), &issue, &p).unwrap();
    validate_prepare_response(
        &message(&f, "PrepareResponse"),
        &message(&f, "PrepareRequest"),
        &p,
    )
    .unwrap();
    validate_nonce_request(&message(&f, "NonceRequest"), &p).unwrap();
    validate_redeem(
        &message(&f, "RedeemRequest"),
        &p,
        f["now_ms"].as_u64().unwrap(),
    )
    .unwrap();
    validate_error(&message(&f, "Error"), 202).unwrap();
    validate_admin(&message(&f, "AdminCommand")).unwrap();
    validate_admin_result(&message(&f, "AdminResult")).unwrap();
}
#[test]
fn all_shared_invalid_wires_refused() {
    let f = fixture();
    for case in f["invalid_wires"].as_array().unwrap() {
        assert!(
            !accepts(
                case["kind"].as_str().unwrap(),
                &unhex(case["wire_hex"].as_str().unwrap())
            ),
            "{}",
            case["name"]
        );
    }
    assert!(decode::<Policy>(&vec![b' '; 65537]).is_err());
    assert!(canonical(&json!(-0.0)).is_err());
    assert!(canonical(&json!(9007199254740992_u64)).is_err());
    assert!(canonical(&json!("\u{e9}")).is_err());
    let mut deep = json!(null);
    for _ in 0..18 {
        deep = json!([deep]);
    }
    assert!(canonical(&deep).is_err());
    assert!(unb64("AB", 1).is_err());
    assert!(unb64("AA==", 1).is_err());
    assert_eq!(
        String::from_utf8(canonical(&json!({"2":0,"10":1})).unwrap()).unwrap(),
        "{\"10\":1,\"2\":0}"
    );
}
#[test]
fn policy_epoch_and_origin_boundaries() {
    let f = fixture();
    let p: Policy = message(&f, "Policy");
    assert!(require_window(&p, p.window_start_ms - 1).is_err());
    require_window(&p, p.window_start_ms).unwrap();
    require_window(&p, p.window_end_ms - 1).unwrap();
    assert!(require_window(&p, p.window_end_ms).is_err());
    for origin in [
        "http://issuer.example",
        "https://Issuer.example",
        "https://issuer.example/",
        "https://issuer.example:443",
        "https://issuer.example:0444",
        "https://user@issuer.example",
        "https://issuer.example?x=1",
        "https://issuer.example:65536",
        "https://-bad.example",
        "https://a..b",
    ] {
        let mut changed = p.clone();
        changed.issuer_origin = origin.into();
        assert!(validate_policy(&changed).is_err(), "{origin}");
    }
    let mut changed = p.clone();
    changed.issuer_origin = "https://issuer.example:8443".into();
    validate_policy(&changed).unwrap();
    changed.issuer_origin = "https://127.0.0.1:8443".into();
    validate_policy(&changed).unwrap();
    for origin in [
        "https://127.1",
        "https://2130706433",
        "https://127.000.0.1",
        "https://0x7f000001",
        "https://example.1",
    ] {
        changed = p.clone();
        changed.issuer_origin = origin.into();
        assert!(validate_policy(&changed).is_err());
    }
    changed = p.clone();
    changed.generation_id = "aa".repeat(16);
    validate_policy(&changed).unwrap();
    assert_eq!(changed.quota_epoch_id, p.quota_epoch_id);
    assert_ne!(policy_digest(&changed).unwrap(), policy_digest(&p).unwrap());
    changed = p.clone();
    changed.window_end_ms += 1;
    assert!(validate_policy(&changed).is_err());
    changed = p.clone();
    changed.issuer_key_id = "ff".repeat(32);
    assert!(validate_policy(&changed).is_err());
}
#[test]
fn batch_prebinding_voucher_and_response_checks() {
    let f = fixture();
    let p: Policy = message(&f, "Policy");
    let issue: IssueRequest = message(&f, "IssueRequest");
    let mut changed = issue.clone();
    changed.blinded_requests_b64url.reverse();
    assert!(validate_issue(&changed, &p).is_err());
    changed = issue.clone();
    changed.blinded_requests_b64url[1] = changed.blinded_requests_b64url[0].clone();
    assert!(validate_issue(&changed, &p).is_err());
    changed = issue.clone();
    changed.voucher_b64url = b64(&[0; 32]);
    assert!(validate_issue(&changed, &p).is_err());
    changed = issue.clone();
    changed.descriptor.generation_id = "ff".repeat(16);
    assert!(validate_issue(&changed, &p).is_err());
    changed = issue.clone();
    changed.descriptor.operation_id = "ff".repeat(16);
    assert_ne!(
        descriptor_digest(&changed.descriptor).unwrap(),
        descriptor_digest(&issue.descriptor).unwrap()
    );
    assert_ne!(
        operation_digest(&changed, &p).unwrap(),
        operation_digest(&issue, &p).unwrap()
    );
    let mut ack: GrantAck = message(&f, "GrantAck");
    ack.authorized_count += 1;
    assert!(validate_ack(&ack, &issue.descriptor, &p).is_err());
    let mut response: IssueResponse = message(&f, "IssueResponse");
    response.responses_b64url.pop();
    assert!(validate_issue_response(&response, &issue, &p).is_err());
    assert!(batch_digest(&p, &[b64(&[0; 259])]).is_err());
}
#[test]
fn holder_nonce_and_spend_binding() {
    let f = fixture();
    let p: Policy = message(&f, "Policy");
    let proof: ProofContext = message(&f, "ProofContext");
    let now = f["now_ms"].as_u64().unwrap();
    let key = unhex(f["test_nonce_key_hex"].as_str().unwrap());
    assert!(proof_input(&proof, &p, proof.nonce.body.expires_ms).is_err());
    assert!(proof_input(&proof, &p, proof.nonce.body.issued_ms - 1).is_err());
    let mut changed = proof.clone();
    changed.nonce.body.expires_ms += 1;
    assert!(proof_input(&changed, &p, now).is_err());
    changed = proof.clone();
    changed.nonce.body.token_hash = "00".repeat(32);
    assert!(proof_input(&changed, &p, now).is_err());
    changed = proof.clone();
    changed.nonce.mac = "00".repeat(32);
    assert!(
        check_mac(
            &key,
            &nonce_input(&changed.nonce.body).unwrap(),
            &changed.nonce.mac
        )
        .is_err()
    );
    assert_ne!(
        proof_input(&changed, &p, now).unwrap(),
        proof_input(&proof, &p, now).unwrap()
    );
    assert_eq!(
        spend_id(&changed, &p).unwrap(),
        spend_id(&proof, &p).unwrap()
    );
    changed = proof.clone();
    changed.nonce.body.random_b64url = b64(&[8; 32]);
    changed.nonce.mac = mac(&key, &nonce_input(&changed.nonce.body).unwrap()).unwrap();
    assert_eq!(
        spend_id(&changed, &p).unwrap(),
        spend_id(&proof, &p).unwrap()
    );
    let mut malformed = unb64(&proof.holder_key_spki_b64url, 91).unwrap();
    malformed[26..].fill(0);
    assert!(holder_key_hash(&b64(&malformed)).is_err());
    let mut redeem: RedeemRequest = message(&f, "RedeemRequest");
    redeem.signature_b64url = b64(&[0; 64]);
    assert!(validate_redeem(&redeem, &p, now).is_err());
    assert!(check_holder_context(&proof, &p, &[9; 32]).is_err());
}
#[test]
fn errors_and_admin_are_strict_but_not_authority() {
    for (code, entry) in spec()["errors"].as_object().unwrap() {
        let (status, body) = error(code).unwrap();
        assert_eq!(status as u64, entry["status"]);
        validate_error(&body, status).unwrap();
        assert!(validate_error(&body, status + 1).is_err());
    }
    let f = fixture();
    let original: AdminCommand = message(&f, "AdminCommand");
    let mut reply: AdminResult = message(&f, "AdminResult");
    validate_admin_reply(&reply, &original).unwrap();
    reply.operation_id = "00".repeat(16);
    assert!(validate_admin_reply(&reply, &original).is_err());
    reply = message(&f, "AdminResult");
    reply.generation_id = Some("ff".repeat(16));
    assert!(validate_admin_reply(&reply, &original).is_err());
    let mut admin: AdminCommand = message(&f, "AdminCommand");
    admin.expected_policy_digest = None;
    assert!(validate_admin(&admin).is_err());
    let mut result: AdminResult = message(&f, "AdminResult");
    result.fence_complete = false;
    assert!(validate_admin_result(&result).is_err());
    result.state = "ACTIVE".into();
    validate_admin_result(&result).unwrap();
}

#[test]
fn rolling_context_and_epoch_boundaries() {
    let f = fixture();
    let mut p: Policy = message(&f, "Policy");
    let start = p.window_start_ms;
    p.rolling = Some(RollingPolicy {
        version: 1,
        quota_anchor_ms: start,
        quota_period_ms: 10000,
        voucher_ttl_ms: 5000,
        token_ttl_ms: 30000,
    });
    p.quota_epoch_id = epoch_id(&p.service_id, start, start + 10000).unwrap();
    validate_policy(&p).unwrap();
    assert_eq!(
        quota_bounds(&p, start + 9999).unwrap(),
        (start, start + 10000)
    );
    assert_eq!(
        quota_bounds(&p, start + 10000).unwrap(),
        (start + 10000, start + 20000)
    );
    let c = TokenContext {
        version: 1,
        not_before_ms: start + 9000,
        expires_ms: start + 39000,
    };
    validate_token_context(&p, Some(&c), Some(start + 10000)).unwrap();
    assert!(validate_token_context(&p, Some(&c), Some(c.expires_ms)).is_err());
    assert!(validate_token_context(&p, None, None).is_err());
    let old: Policy = message(&f, "Policy");
    assert!(validate_token_context(&old, Some(&c), None).is_err());
    let proof: ProofContext = message(&f, "ProofContext");
    let key = unhex(f["test_context_key_hex"].as_str().unwrap());
    let a = timed_challenge(&p, &proof.holder_key_spki_b64url, &key, Some(&c)).unwrap();
    let changed = TokenContext {
        expires_ms: c.expires_ms - 1,
        ..c.clone()
    };
    assert_ne!(
        a,
        timed_challenge(&p, &proof.holder_key_spki_b64url, &key, Some(&changed)).unwrap()
    );
    let mut wire = serde_json::to_value(&old).unwrap();
    wire["rolling"] = serde_json::Value::Null;
    assert!(decode::<Policy>(&canonical(&wire).unwrap()).is_err());
}

#[test]
fn rolling_generation_day_limit_keeps_short_clock_limits() {
    let f = fixture();
    let mut p: Policy = message(&f, "Policy");
    let start = p.window_start_ms;
    p.window_end_ms = start + 86_400_000;
    p.rolling = Some(RollingPolicy {
        version: 1,
        quota_anchor_ms: start,
        quota_period_ms: 60_000,
        voucher_ttl_ms: 45_000,
        token_ttl_ms: 600_000,
    });
    p.quota_epoch_id = epoch_id(&p.service_id, start, start + 60_000).unwrap();
    validate_policy(&p).unwrap();
    p.window_end_ms += 1;
    assert!(validate_policy(&p).is_err());
    p.window_end_ms -= 1;
    p.rolling.as_mut().unwrap().voucher_ttl_ms = 3_600_001;
    assert!(validate_policy(&p).is_err());
    p.rolling = None;
    p.quota_epoch_id = epoch_id(&p.service_id, start, p.window_end_ms).unwrap();
    assert!(validate_policy(&p).is_err());
}

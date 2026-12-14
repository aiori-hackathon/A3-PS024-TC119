use super::*;
use blind_rsa_signatures::PublicKeySha384PSSDeterministic;
use p256::pkcs8::{DecodePublicKey, EncodePublicKey};

fn valid_origin(origin: &str) -> bool {
    let Some(authority) = origin.strip_prefix("https://") else {
        return false;
    };
    let parts: Vec<_> = authority.split(':').collect();
    if parts.is_empty() || parts.len() > 2 {
        return false;
    }
    let host = parts[0];
    if host.is_empty()
        || host.len() > 253
        || !host
            .split('.')
            .all(|label| ascii_id(label) && label.len() <= 63 && !label.ends_with('-'))
    {
        return false;
    }
    // Reject alternate numeric IPv4 spellings that browser URL parsers normalize.
    let labels: Vec<_> = host.split('.').collect();
    if host.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        if labels.len() != 4
            || !labels
                .iter()
                .all(|label| label.parse::<u8>().is_ok_and(|n| *label == n.to_string()))
        {
            return false;
        }
    } else if !labels
        .last()
        .is_some_and(|label| label.as_bytes()[0].is_ascii_lowercase())
    {
        return false;
    }
    parts.len() == 1
        || parts[1]
            .parse::<u16>()
            .is_ok_and(|port| port > 0 && port != 443 && parts[1] == port.to_string())
}
fn issuer_key(p: &Policy) -> Result<Vec<u8>> {
    let spki = unb64(&p.issuer_key_spki_b64url, 342)?;
    let key = PublicKeySha384PSSDeterministic::from_spki(&spki).map_err(|_| ContractError)?;
    let n = key.components().n();
    let e: Vec<_> = key
        .components()
        .e()
        .into_iter()
        .skip_while(|b| *b == 0)
        .collect();
    ensure(
        n.len() == 256
            && n[0] & 128 != 0
            && e == [1, 0, 1]
            && key.to_spki().map_err(|_| ContractError)? == spki
            && hash(&spki) == p.issuer_key_id,
    )?;
    Ok(n)
}
pub fn epoch_id(service: &str, start: u64, end: u64) -> Result<String> {
    Ok(hash(&frame(
        "epoch",
        vec![json!(service), json!(start), json!(end)],
    )?))
}
pub fn validate_policy(p: &Policy) -> Result<()> {
    validate_shape(p)?;
    ensure(
        valid_origin(&p.issuer_origin)
            && valid_origin(&p.gateway_origin)
            && p.issuer_origin != p.gateway_origin,
    )?;
    let duration = p
        .window_end_ms
        .checked_sub(p.window_start_ms)
        .ok_or(ContractError)?;
    ensure(
        duration >= limit("min_window_ms")
            && duration
                <= limit(if p.rolling.is_some() {
                    "max_generation_ms"
                } else {
                    "max_window_ms"
                })
            && p.window_end_ms <= limit("max_safe_integer") - limit("guard_ms"),
    )?;
    let (start, end) = anchor_bounds(p)?;
    ensure(p.quota_epoch_id == epoch_id(&p.service_id, start, end)?)?;
    issuer_key(p)?;
    Ok(())
}
/// The legacy window remains the generation horizon. Rolling periods do not
/// replace authority, keys or replay state.
pub fn anchor_bounds(p: &Policy) -> Result<(u64, u64)> {
    if let Some(r) = &p.rolling {
        validate_shape(r)?;
        ensure(
            r.quota_anchor_ms <= p.window_start_ms
                && r.quota_period_ms >= limit("min_window_ms")
                && r.quota_period_ms <= limit("max_window_ms")
                && r.voucher_ttl_ms >= 1000
                && r.voucher_ttl_ms <= limit("max_window_ms")
                && r.token_ttl_ms >= 1000
                && r.token_ttl_ms <= limit("max_window_ms"),
        )?;
        let end = r
            .quota_anchor_ms
            .checked_add(r.quota_period_ms)
            .ok_or(ContractError)?;
        ensure(end <= limit("max_safe_integer"))?;
        Ok((r.quota_anchor_ms, end))
    } else {
        Ok((p.window_start_ms, p.window_end_ms))
    }
}
pub fn quota_bounds(p: &Policy, now: u64) -> Result<(u64, u64)> {
    if let Some(r) = &p.rolling {
        anchor_bounds(p)?;
        ensure(now >= r.quota_anchor_ms && now <= limit("max_safe_integer"))?;
        let start =
            r.quota_anchor_ms + ((now - r.quota_anchor_ms) / r.quota_period_ms) * r.quota_period_ms;
        let end = start.checked_add(r.quota_period_ms).ok_or(ContractError)?;
        ensure(end <= limit("max_safe_integer"))?;
        Ok((start, end))
    } else {
        Ok((p.window_start_ms, p.window_end_ms))
    }
}
pub fn quota_epoch(p: &Policy, now: u64) -> Result<String> {
    let (s, e) = quota_bounds(p, now)?;
    epoch_id(&p.service_id, s, e)
}
pub fn validate_token_context(
    p: &Policy,
    context: Option<&TokenContext>,
    now: Option<u64>,
) -> Result<()> {
    match (&p.rolling, context) {
        (None, None) => Ok(()),
        (Some(r), Some(c)) => {
            validate_shape(c)?;
            ensure(
                c.not_before_ms >= p.window_start_ms
                    && c.expires_ms <= p.window_end_ms
                    && c.expires_ms > c.not_before_ms
                    && c.expires_ms - c.not_before_ms <= r.token_ttl_ms,
            )?;
            if let Some(now) = now {
                ensure(now >= c.not_before_ms && now < c.expires_ms)?;
            }
            Ok(())
        }
        _ => Err(ContractError),
    }
}
pub fn require_window(p: &Policy, now: u64) -> Result<()> {
    validate_policy(p)?;
    ensure(now >= p.window_start_ms && now < p.window_end_ms)
}
pub fn policy_digest(p: &Policy) -> Result<String> {
    validate_policy(p)?;
    Ok(hash(&frame("policy", vec![value(p)?])?))
}
pub fn batch_digest(p: &Policy, batch: &[String]) -> Result<String> {
    let digest = policy_digest(p)?;
    ensure(!batch.is_empty() && batch.len() <= p.quota as usize)?;
    let n = issuer_key(p)?;
    let mut seen = HashSet::new();
    for item in batch {
        let req = unb64(item, 259)?;
        ensure(
            seen.insert(item)
                && req[..2] == [0, 2]
                && req[2]
                    == u8::from_str_radix(&p.issuer_key_id[62..], 16).map_err(|_| ContractError)?
                && req[3..].iter().any(|b| *b != 0)
                && req[3..] < n[..],
        )?;
    }
    Ok(hash(&frame(
        "batch",
        vec![
            json!(digest),
            json!(p.issuer_key_id),
            spec()["suite"].clone(),
            json!(batch),
        ],
    )?))
}
pub fn descriptor_digest(d: &GrantDescriptor) -> Result<String> {
    validate_shape(d)?;
    Ok(hash(&frame("descriptor", vec![value(d)?])?))
}
pub fn validate_descriptor(d: &GrantDescriptor, p: &Policy) -> Result<()> {
    validate_shape(d)?;
    ensure(
        d.service_id == p.service_id
            && d.generation_id == p.generation_id
            && (p.rolling.is_some() || d.quota_epoch_id == p.quota_epoch_id)
            && d.policy_digest == policy_digest(p)?
            && d.issuer_key_id == p.issuer_key_id
            && d.batch_count <= p.quota,
    )
}
pub fn validate_registration(r: &RegisterGrant, p: &Policy) -> Result<()> {
    validate_shape(r)?;
    validate_descriptor(&r.descriptor, p)
}
pub fn validate_ack(a: &GrantAck, d: &GrantDescriptor, p: &Policy) -> Result<()> {
    validate_shape(a)?;
    validate_descriptor(d, p)?;
    ensure(
        a.registration_id == d.registration_id
            && a.policy_digest == d.policy_digest
            && a.descriptor_digest == descriptor_digest(d)?
            && a.authorized_count == d.batch_count
            && if p.rolling.is_some() {
                a.expires_ms > p.window_start_ms && a.expires_ms <= p.window_end_ms
            } else {
                a.expires_ms == p.window_end_ms
            },
    )
}
pub fn validate_issue(r: &IssueRequest, p: &Policy) -> Result<()> {
    validate_shape(r)?;
    validate_descriptor(&r.descriptor, p)?;
    ensure(
        r.descriptor.voucher_commitment == hash(&unb64(&r.voucher_b64url, 32)?)
            && r.descriptor.batch_count as usize == r.blinded_requests_b64url.len()
            && r.descriptor.batch_digest == batch_digest(p, &r.blinded_requests_b64url)?,
    )
}
pub fn operation_digest(r: &IssueRequest, p: &Policy) -> Result<String> {
    validate_issue(r, p)?;
    Ok(hash(&frame(
        "operation",
        vec![
            json!(r.grant_id),
            value(&r.descriptor)?,
            json!(r.blinded_requests_b64url),
        ],
    )?))
}
pub fn validate_issue_response(
    r: &IssueResponse,
    request: &IssueRequest,
    p: &Policy,
) -> Result<()> {
    validate_shape(r)?;
    validate_issue(request, p)?;
    ensure(
        r.grant_id == request.grant_id
            && r.operation_id == request.descriptor.operation_id
            && r.policy_digest == policy_digest(p)?
            && r.descriptor_digest == descriptor_digest(&request.descriptor)?
            && r.responses_b64url.len() == request.descriptor.batch_count as usize,
    )?;
    for response in &r.responses_b64url {
        unb64(response, 256)?;
    }
    Ok(())
}
pub fn voucher_descriptor_digest(d: &VoucherDescriptor) -> Result<String> {
    validate_shape(d)?;
    Ok(hash(&frame("voucher_descriptor", vec![value(d)?])?))
}
pub fn validate_voucher_descriptor(d: &VoucherDescriptor, p: &Policy) -> Result<()> {
    validate_shape(d)?;
    ensure(
        d.service_id == p.service_id
            && d.generation_id == p.generation_id
            && (p.rolling.is_some() || d.quota_epoch_id == p.quota_epoch_id)
            && d.policy_digest == policy_digest(p)?
            && d.issuer_key_id == p.issuer_key_id
            && d.authorized_count <= p.quota,
    )
}
pub fn validate_voucher_registration(r: &RegisterVoucher, p: &Policy) -> Result<()> {
    validate_shape(r)?;
    validate_voucher_descriptor(&r.descriptor, p)
}
pub fn validate_voucher_ack(a: &VoucherAck, d: &VoucherDescriptor, p: &Policy) -> Result<()> {
    validate_shape(a)?;
    validate_voucher_descriptor(d, p)?;
    ensure(
        a.registration_id == d.registration_id
            && a.policy_digest == d.policy_digest
            && a.descriptor_digest == voucher_descriptor_digest(d)?
            && a.authorized_count == d.authorized_count
            && if p.rolling.is_some() {
                a.expires_ms > p.window_start_ms && a.expires_ms <= p.window_end_ms
            } else {
                a.expires_ms == p.window_end_ms
            },
    )
}
pub fn validate_bind_issue(r: &BindIssueRequest, p: &Policy) -> Result<()> {
    validate_shape(r)?;
    validate_voucher_descriptor(&r.descriptor, p)?;
    ensure(
        r.descriptor.voucher_commitment == hash(&unb64(&r.voucher_b64url, 32)?)
            && r.descriptor.authorized_count as usize == r.blinded_requests_b64url.len()
            && r.batch_digest == batch_digest(p, &r.blinded_requests_b64url)?,
    )
}
pub fn bind_operation_digest(r: &BindIssueRequest, p: &Policy) -> Result<String> {
    validate_bind_issue(r, p)?;
    Ok(hash(&frame(
        "bind_operation",
        vec![
            json!(r.grant_id),
            json!(r.operation_id),
            value(&r.descriptor)?,
            json!(r.batch_digest),
            json!(r.blinded_requests_b64url),
        ],
    )?))
}
pub fn validate_bind_issue_response(
    r: &BindIssueResponse,
    request: &BindIssueRequest,
    p: &Policy,
) -> Result<()> {
    validate_shape(r)?;
    validate_bind_issue(request, p)?;
    ensure(
        r.grant_id == request.grant_id
            && r.operation_id == request.operation_id
            && r.policy_digest == policy_digest(p)?
            && r.descriptor_digest == voucher_descriptor_digest(&request.descriptor)?
            && r.batch_digest == request.batch_digest
            && r.responses_b64url.len() == request.descriptor.authorized_count as usize,
    )?;
    for response in &r.responses_b64url {
        unb64(response, 256)?;
    }
    Ok(())
}
pub fn holder_key_hash(spki: &str) -> Result<String> {
    let bytes = unb64(spki, 91)?;
    let key = p256::PublicKey::from_public_key_der(&bytes).map_err(|_| ContractError)?;
    ensure(
        key.to_public_key_der()
            .map_err(|_| ContractError)?
            .as_bytes()
            == bytes,
    )?;
    Ok(hash(&bytes))
}
pub fn context_input(p: &Policy, spki: &str) -> Result<Vec<u8>> {
    frame(
        "context",
        vec![json!(policy_digest(p)?), json!(holder_key_hash(spki)?)],
    )
}
pub fn challenge(p: &Policy, spki: &str, key: &[u8]) -> Result<Vec<u8>> {
    timed_challenge(p, spki, key, None)
}
pub fn timed_challenge(
    p: &Policy,
    spki: &str,
    key: &[u8],
    time: Option<&TokenContext>,
) -> Result<Vec<u8>> {
    validate_token_context(p, time, None)?;
    let input = if let Some(time) = time {
        frame(
            "context",
            vec![
                json!("rolling-1"),
                json!(policy_digest(p)?),
                json!(holder_key_hash(spki)?),
                value(time)?,
            ],
        )?
    } else {
        context_input(p, spki)?
    };
    let context = mac(key, &input)?;
    let context: Vec<_> = (0..64)
        .step_by(2)
        .map(|i| u8::from_str_radix(&context[i..i + 2], 16).map_err(|_| ContractError))
        .collect::<Result<_>>()?;
    challenge_with_context(p, &context)
}
pub fn challenge_with_context(p: &Policy, context: &[u8]) -> Result<Vec<u8>> {
    validate_policy(p)?;
    ensure(context.len() == 32)?;
    let issuer = p
        .issuer_origin
        .strip_prefix("https://")
        .ok_or(ContractError)?
        .as_bytes();
    let origin = p.gateway_origin.as_bytes();
    let mut result = vec![0, 2];
    result.extend_from_slice(&(issuer.len() as u16).to_be_bytes());
    result.extend_from_slice(issuer);
    result.push(32);
    result.extend_from_slice(context);
    result.extend_from_slice(&(origin.len() as u16).to_be_bytes());
    result.extend_from_slice(origin);
    Ok(result)
}
pub fn validate_prepare_request(r: &PrepareRequest, p: &Policy) -> Result<()> {
    validate_shape(r)?;
    ensure(r.policy_digest == policy_digest(p)?)?;
    holder_key_hash(&r.holder_key_spki_b64url)?;
    Ok(())
}
pub fn validate_prepare_response(
    r: &PrepareResponse,
    request: &PrepareRequest,
    p: &Policy,
) -> Result<()> {
    validate_shape(r)?;
    validate_prepare_request(request, p)?;
    validate_token_context(p, r.token_context.as_ref(), None)?;
    let size = 2 + 2 + (p.issuer_origin.len() - 8) + 1 + 32 + 2 + p.gateway_origin.len();
    let bytes = unb64(&r.challenge_b64url, size)?;
    let offset = 4 + (p.issuer_origin.len() - 8) + 1;
    ensure(
        r.policy_digest == request.policy_digest
            && r.holder_key_hash == holder_key_hash(&request.holder_key_spki_b64url)?
            && bytes == challenge_with_context(p, &bytes[offset..offset + 32])?,
    )
}
pub fn validate_nonce_request(r: &NonceRequest, p: &Policy) -> Result<()> {
    validate_shape(r)?;
    ensure(r.policy_digest == policy_digest(p)?)?;
    holder_key_hash(&r.holder_key_spki_b64url)?;
    validate_token_context(p, r.token_context.as_ref(), None)?;
    Ok(())
}
pub fn nonce_input(n: &NonceBody) -> Result<Vec<u8>> {
    validate_shape(n)?;
    frame("nonce", vec![value(n)?])
}
fn token(p: &Policy, text: &str) -> Result<Vec<u8>> {
    let bytes = unb64(text, 354)?;
    ensure(bytes[..2] == [0, 2] && hex(&bytes[66..98]) == p.issuer_key_id)?;
    Ok(bytes)
}
pub fn validate_nonce(
    n: &Nonce,
    p: &Policy,
    token_hash: &str,
    key_hash: &str,
    now: u64,
) -> Result<()> {
    validate_shape(n)?;
    require_window(p, now)?;
    let body = &n.body;
    validate_token_context(p, body.token_context.as_ref(), Some(now))?;
    ensure(
        body.service_id == p.service_id
            && body.generation_id == p.generation_id
            && body.policy_digest == policy_digest(p)?
            && body.token_hash == token_hash
            && body.holder_key_hash == key_hash
            && body.issued_ms >= p.window_start_ms
            && body.issued_ms <= now
            && body.expires_ms
                == body
                    .issued_ms
                    .saturating_add(limit("nonce_ms"))
                    .min(p.window_end_ms)
                    .min(
                        body.token_context
                            .as_ref()
                            .map_or(p.window_end_ms, |c| c.expires_ms),
                    )
            && body.expires_ms > body.issued_ms
            && now < body.expires_ms,
    )?;
    unb64(&body.random_b64url, 32)?;
    Ok(())
}
pub fn proof_input(r: &ProofContext, p: &Policy, now: u64) -> Result<Vec<u8>> {
    validate_shape(r)?;
    ensure(r.policy_digest == policy_digest(p)?)?;
    let bytes = token(p, &r.token_b64url)?;
    let holder = holder_key_hash(&r.holder_key_spki_b64url)?;
    validate_nonce(&r.nonce, p, &hash(&bytes), &holder, now)?;
    frame(
        "proof",
        vec![
            json!(r.policy_digest),
            json!(hash(&bytes)),
            json!(holder),
            json!("POST"),
            json!(p.gateway_origin),
            spec()["routes"]["redeem"].clone(),
            json!("GET"),
            json!(p.resource_id),
            json!(hash(&[])),
            value(&r.nonce)?,
        ],
    )
}
pub fn redeem_context(r: &RedeemRequest) -> ProofContext {
    ProofContext {
        profile: r.profile.clone(),
        policy_digest: r.policy_digest.clone(),
        token_b64url: r.token_b64url.clone(),
        holder_key_spki_b64url: r.holder_key_spki_b64url.clone(),
        nonce: r.nonce.clone(),
    }
}
pub fn validate_redeem(r: &RedeemRequest, p: &Policy, now: u64) -> Result<()> {
    validate_shape(r)?;
    proof_input(&redeem_context(r), p, now)?;
    p256::ecdsa::Signature::from_slice(&unb64(&r.signature_b64url, 64)?)
        .map_err(|_| ContractError)?;
    Ok(())
}
pub fn spend_id(r: &ProofContext, p: &Policy) -> Result<String> {
    validate_shape(r)?;
    let bytes = token(p, &r.token_b64url)?;
    ensure(r.policy_digest == policy_digest(p)?)?;
    Ok(hash(&frame(
        "spend",
        vec![json!(r.policy_digest), json!(b64(&bytes[..98]))],
    )?))
}
pub fn error(code: &str) -> Result<(u16, Error)> {
    let entry = spec()["errors"].get(code).ok_or(ContractError)?;
    Ok((
        entry["status"].as_u64().ok_or(ContractError)? as u16,
        Error {
            profile: profile().into(),
            code: code.into(),
            retry: entry["retry"].as_str().ok_or(ContractError)?.into(),
        },
    ))
}
pub fn check_holder_context(r: &ProofContext, p: &Policy, key: &[u8]) -> Result<()> {
    validate_shape(r)?;
    ensure(r.policy_digest == policy_digest(p)?)?;
    let bytes = token(p, &r.token_b64url)?;
    ensure(
        hex(&bytes[34..66])
            == hash(&timed_challenge(
                p,
                &r.holder_key_spki_b64url,
                key,
                r.nonce.body.token_context.as_ref(),
            )?),
    )
}
pub fn validate_error(e: &Error, status: u16) -> Result<()> {
    validate_shape(e)?;
    let (expected, body) = error(&e.code)?;
    ensure(status == expected && e.retry == body.retry)
}
pub fn validate_admin(c: &AdminCommand) -> Result<()> {
    validate_shape(c)?;
    ensure(
        c.expected_generation_id.is_some() == c.expected_policy_digest.is_some()
            && (c.action == "status" || c.expected_generation_id.is_some()),
    )
}
pub fn validate_admin_result(r: &AdminResult) -> Result<()> {
    validate_shape(r)?;
    ensure(
        r.generation_id.is_some() == r.policy_digest.is_some()
            && ((r.state == "ABSENT") == r.generation_id.is_none())
            && (r.fence_complete == (r.state == "RETIRED")),
    )
}
pub fn validate_admin_reply(r: &AdminResult, c: &AdminCommand) -> Result<()> {
    validate_admin(c)?;
    validate_admin_result(r)?;
    ensure(r.operation_id == c.operation_id)?;
    if c.expected_generation_id.is_some() {
        ensure(
            r.generation_id == c.expected_generation_id
                && r.policy_digest == c.expected_policy_digest,
        )?;
    }
    Ok(())
}

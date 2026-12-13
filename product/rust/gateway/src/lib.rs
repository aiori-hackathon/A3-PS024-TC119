//! Holder-v2 verifier. Local component admission is not product activation.
#[cfg(unix)]
mod origin;
pub mod replay;
#[cfg(unix)]
pub mod server;
use blind_rsa_signatures::{PublicKeySha384PSSDeterministic, Signature};
use p256::{
    ecdsa::{Signature as EcSignature, VerifyingKey, signature::Verifier},
    pkcs8::DecodePublicKey,
};
use std::{
    fs::{self, File},
    io::Read,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokenforge_protocol::{
    self as p, Nonce, NonceBody, NonceRequest, Policy, PrepareRequest, PrepareResponse,
    RedeemRequest,
};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GatewayError {
    Invalid,
    Denied,
    Expired,
    Spent,
    Busy,
    Uncertain,
    OriginUncertain,
    Configuration,
}
pub type Result<T> = std::result::Result<T, GatewayError>;
// Fixed operational fault category only; never include request/credential data.
// A failed diagnostic sink must not panic or change authorization.
pub(crate) fn fault(label: &'static str) {
    use std::io::Write;
    let _ = writeln!(std::io::stderr(), "tf-fault:{label}");
}
impl From<p::ContractError> for GatewayError {
    fn from(_: p::ContractError) -> Self {
        Self::Invalid
    }
}
pub fn now() -> Result<u64> {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| GatewayError::Uncertain)?
            .as_millis(),
    )
    .map_err(|_| GatewayError::Uncertain)
}
struct Clock {
    wall: u64,
    monotonic: Instant,
}
pub struct Gateway {
    policy: Policy,
    digest: String,
    public: PublicKeySha384PSSDeterministic,
    context_key: Zeroizing<Vec<u8>>,
    nonce_key: Zeroizing<Vec<u8>>,
    replay: replay::Replay,
    clock: Mutex<Clock>,
    authority: Option<Arc<p::runtime::Authority>>,
    metrics: Arc<p::telemetry::Metrics>,
}
pub struct ClaimReceipt {
    deadline: Instant,
    _permit: Option<p::runtime::Permit>,
}
impl Gateway {
    pub fn open(
        policy: &Policy,
        context_key: Vec<u8>,
        nonce_key: Vec<u8>,
        redis_socket: &Path,
    ) -> Result<Self> {
        Self::open_mode(policy, context_key, nonce_key, redis_socket, None, None)
    }
    pub fn open_managed(
        policy: &Policy,
        context_key: Vec<u8>,
        nonce_key: Vec<u8>,
        redis_socket: &Path,
        authority: Arc<p::runtime::Authority>,
    ) -> Result<Self> {
        Self::open_mode(
            policy,
            context_key,
            nonce_key,
            redis_socket,
            Some(authority),
            None,
        )
    }
    pub fn open_separated(
        policy: &Policy,
        context: Vec<u8>,
        nonce: Vec<u8>,
        redis: &Path,
        authority: Arc<p::runtime::Authority>,
        slot: &str,
        boot: &str,
    ) -> Result<Self> {
        Self::open_mode(
            policy,
            context,
            nonce,
            redis,
            Some(authority),
            Some((slot, boot)),
        )
    }
    pub fn bind_coordinator(&self, boot: &str) -> Result<()> {
        self.replay.bind_coordinator(boot)
    }
    fn open_mode(
        policy: &Policy,
        context_key: Vec<u8>,
        nonce_key: Vec<u8>,
        redis_socket: &Path,
        authority: Option<Arc<p::runtime::Authority>>,
        member: Option<(&str, &str)>,
    ) -> Result<Self> {
        p::validate_policy(policy)?;
        if context_key.len() != 32 || nonce_key.len() != 32 || context_key == nonce_key {
            return Err(GatewayError::Configuration);
        }
        let public = PublicKeySha384PSSDeterministic::from_spki(&p::unb64(
            &policy.issuer_key_spki_b64url,
            342,
        )?)
        .map_err(|_| GatewayError::Configuration)?;
        let wall = now()?;
        let replay = if let Some((slot, boot)) = member {
            replay::Replay::separated(redis_socket, policy, slot, boot)?
        } else {
            replay::Replay::attach_mode(redis_socket, policy, wall, authority.is_some())?
        };
        Ok(Self {
            policy: policy.clone(),
            digest: p::policy_digest(policy)?,
            public,
            context_key: Zeroizing::new(context_key),
            nonce_key: Zeroizing::new(nonce_key),
            replay,
            authority,
            metrics: Arc::new(p::telemetry::Metrics::default()),
            clock: Mutex::new(Clock {
                wall,
                monotonic: Instant::now(),
            }),
        })
    }
    pub fn policy(&self) -> &Policy {
        &self.policy
    }
    pub fn bind_metrics(&mut self, metrics: Arc<p::telemetry::Metrics>) {
        self.metrics = metrics;
    }
    pub fn metrics(&self) -> Arc<p::telemetry::Metrics> {
        self.metrics.clone()
    }
    pub fn is_closed(&self) -> bool {
        self.replay.is_closed()
    }
    pub fn close(&self) {
        self.replay.close();
        if let Some(a) = &self.authority {
            a.close();
        }
    }
    pub fn ready(&self) -> bool {
        !self.is_closed() && self.authority.as_ref().is_some_and(|a| a.ready())
    }
    pub fn activate_guard(&self) -> Result<()> {
        self.replay.lifecycle("activate", now()?)
    }
    pub fn renew_guard(&self) -> Result<()> {
        self.replay.lifecycle("renew", now()?)
    }
    fn permit(&self) -> Result<Option<p::runtime::Permit>> {
        self.authority
            .as_ref()
            .map(|a| a.enter().ok_or(GatewayError::Uncertain))
            .transpose()
    }
    fn time(&self) -> Result<u64> {
        if self.is_closed() || self.authority.as_ref().is_some_and(|a| !a.ready()) {
            return Err(GatewayError::Uncertain);
        }
        let mut fault_label = None;
        let result = (|| {
            let mut clock = self.clock.lock().map_err(|_| GatewayError::Uncertain)?;
            let wall = now()?;
            let monotonic = Instant::now();
            let elapsed = u64::try_from(monotonic.duration_since(clock.monotonic).as_millis())
                .map_err(|_| GatewayError::Uncertain)?;
            if wall < clock.wall {
                fault_label = Some("clock-rollback");
                return Err(GatewayError::Uncertain);
            }
            if wall.abs_diff(clock.wall.saturating_add(elapsed)) > 1000 {
                fault_label = Some("clock-divergence");
                return Err(GatewayError::Uncertain);
            }
            clock.wall = wall;
            clock.monotonic = monotonic;
            if wall < self.policy.window_start_ms || wall >= self.policy.window_end_ms {
                return Err(GatewayError::Expired);
            }
            Ok(wall)
        })();
        if matches!(result, Err(GatewayError::Uncertain)) {
            self.close();
            // Close authority before any diagnostic I/O, outside its clock
            // mutex. A slow/broken sink must never postpone the safety fence.
            if let Some(label) = fault_label {
                fault(label);
            }
        }
        result
    }
    pub fn prepare(&self, request: &PrepareRequest) -> Result<PrepareResponse> {
        let _permit = self.permit()?;
        let deadline = Instant::now() + Duration::from_secs(2);
        let now = self.time()?;
        p::validate_prepare_request(request, &self.policy)?;
        self.replay.check(now, deadline).inspect_err(|e| {
            if *e == GatewayError::Uncertain {
                self.close();
            }
        })?;
        let response = PrepareResponse {
            profile: p::profile().into(),
            policy_digest: self.digest.clone(),
            holder_key_hash: p::holder_key_hash(&request.holder_key_spki_b64url)?,
            token_context: self.policy.rolling.as_ref().map(|r| p::TokenContext {
                version: 1,
                not_before_ms: now,
                expires_ms: now
                    .saturating_add(r.token_ttl_ms)
                    .min(self.policy.window_end_ms),
            }),
            challenge_b64url: p::b64(&p::timed_challenge(
                &self.policy,
                &request.holder_key_spki_b64url,
                &self.context_key,
                self.policy
                    .rolling
                    .as_ref()
                    .map(|r| p::TokenContext {
                        version: 1,
                        not_before_ms: now,
                        expires_ms: now
                            .saturating_add(r.token_ttl_ms)
                            .min(self.policy.window_end_ms),
                    })
                    .as_ref(),
            )?),
        };
        self.metrics.add(p::telemetry::Counter::PrepareAccepted, 1);
        p::demo_events::emit(p::demo_events::Step::ChallengePrepared);
        Ok(response)
    }
    pub fn nonce(&self, request: &NonceRequest) -> Result<Nonce> {
        let _permit = self.permit()?;
        let deadline = Instant::now() + Duration::from_secs(2);
        let now = self.time()?;
        p::validate_nonce_request(request, &self.policy)?;
        if request
            .token_context
            .as_ref()
            .is_some_and(|c| now >= c.expires_ms)
        {
            return Err(GatewayError::Expired);
        }
        p::validate_token_context(&self.policy, request.token_context.as_ref(), Some(now))?;
        self.replay.check(now, deadline).inspect_err(|e| {
            if *e == GatewayError::Uncertain {
                self.close();
            }
        })?;
        let mut random = [0; 32];
        getrandom::fill(&mut random).map_err(|_| GatewayError::Uncertain)?;
        let body = NonceBody {
            profile: p::profile().into(),
            service_id: self.policy.service_id.clone(),
            generation_id: self.policy.generation_id.clone(),
            policy_digest: self.digest.clone(),
            token_hash: request.token_hash.clone(),
            holder_key_hash: p::holder_key_hash(&request.holder_key_spki_b64url)?,
            issued_ms: now,
            expires_ms: now
                .saturating_add(30000)
                .min(self.policy.window_end_ms)
                .min(
                    request
                        .token_context
                        .as_ref()
                        .map_or(self.policy.window_end_ms, |c| c.expires_ms),
                ),
            token_context: request.token_context.clone(),
            random_b64url: p::b64(&random),
        };
        let mac = p::mac(&self.nonce_key, &p::nonce_input(&body)?)?;
        self.metrics.add(p::telemetry::Counter::NonceAccepted, 1);
        p::demo_events::emit(p::demo_events::Step::NoncePrepared);
        Ok(Nonce { body, mac })
    }
    pub fn authorize(&self, request: &RedeemRequest) -> Result<ClaimReceipt> {
        let mut verification = self.metrics.timer(p::telemetry::Stage::Verification);
        let permit = self.permit()?;
        let deadline = Instant::now() + Duration::from_secs(2);
        let start = self.time()?;
        p::validate_shape(request)?;
        if request.nonce.body.expires_ms <= start {
            return Err(GatewayError::Expired);
        }
        p::validate_redeem(request, &self.policy, start)?;
        let context = p::redeem_context(request);
        // These checks all precede any spend mutation. A token-only thief cannot
        // consume the owner's token by failing holder proof verification.
        p::check_mac(
            &self.nonce_key,
            &p::nonce_input(&request.nonce.body)?,
            &request.nonce.mac,
        )
        .map_err(|_| GatewayError::Denied)?;
        p::check_holder_context(&context, &self.policy, &self.context_key)
            .map_err(|_| GatewayError::Denied)?;
        let token = p::unb64(&request.token_b64url, 354)?;
        self.public
            .verify(&Signature(token[98..].to_vec()), None, &token[..98])
            .map_err(|_| GatewayError::Denied)?;
        let holder =
            VerifyingKey::from_public_key_der(&p::unb64(&request.holder_key_spki_b64url, 91)?)
                .map_err(|_| GatewayError::Denied)?;
        let signature = EcSignature::from_slice(&p::unb64(&request.signature_b64url, 64)?)
            .map_err(|_| GatewayError::Denied)?;
        holder
            .verify(&p::proof_input(&context, &self.policy, start)?, &signature)
            .map_err(|_| GatewayError::Denied)?;
        let now = self.time()?;
        if request.nonce.body.expires_ms <= now {
            return Err(GatewayError::Expired);
        }
        p::validate_nonce(
            &request.nonce,
            &self.policy,
            &p::hash(&token),
            &p::holder_key_hash(&request.holder_key_spki_b64url)?,
            now,
        )?;
        verification.success();
        p::demo_events::emit(p::demo_events::Step::ProofVerified);
        drop(verification);
        let mut claim = self.metrics.timer(p::telemetry::Stage::Claim);
        self.replay
            .claim(
                &p::spend_id(&context, &self.policy)?,
                now,
                request.nonce.body.expires_ms,
                start.saturating_add(2000),
                deadline,
            )
            .inspect_err(|e| {
                if *e == GatewayError::Uncertain {
                    self.close();
                }
            })?;
        claim.success();
        p::demo_events::emit(p::demo_events::Step::ClaimConfirmed);
        self.metrics.add(p::telemetry::Counter::ClaimsConfirmed, 1);
        Ok(ClaimReceipt {
            deadline,
            _permit: permit,
        })
    }
    pub(crate) fn can_forward(&self, receipt: &ClaimReceipt) -> Result<()> {
        self.time()?;
        if Instant::now() >= receipt.deadline {
            self.close();
            return Err(GatewayError::Uncertain);
        }
        Ok(())
    }
}

#[cfg(unix)]
pub fn secret(path: &Path) -> Result<Vec<u8>> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let parent = path.parent().ok_or(GatewayError::Configuration)?;
    let dir = fs::symlink_metadata(parent).map_err(|_| GatewayError::Configuration)?;
    let meta = fs::symlink_metadata(path).map_err(|_| GatewayError::Configuration)?;
    if !path.is_absolute()
        || fs::canonicalize(parent).map_err(|_| GatewayError::Configuration)? != parent
        || !dir.is_dir()
        || dir.permissions().mode() & 0o777 != 0o700
        || !meta.is_file()
        || meta.file_type().is_symlink()
        || meta.permissions().mode() & 0o777 != 0o600
        || meta.nlink() != 1
        || meta.uid() != dir.uid()
    {
        return Err(GatewayError::Configuration);
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| GatewayError::Configuration)?
        .take(33)
        .read_to_end(&mut bytes)
        .map_err(|_| GatewayError::Configuration)?;
    if bytes.len() != 32 {
        return Err(GatewayError::Configuration);
    }
    Ok(bytes)
}

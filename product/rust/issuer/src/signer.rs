//! The RFC 9578 adapter reuses the dependency proven by the feasibility gate.
use crate::{Ledger, LedgerError, Result, StorageConfig};
use blind_rsa_signatures::{
    DefaultRng, KeyPairSha384PSSDeterministic, SecretKeySha384PSSDeterministic,
};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::Path,
};
use tokenforge_protocol::{
    self as protocol, BindIssueRequest, BindIssueResponse, GrantAck, IssueRequest, IssueResponse,
    Policy, RegisterGrant, RegisterVoucher, VoucherAck,
};
use zeroize::Zeroizing;

pub struct Signer {
    secret: SecretKeySha384PSSDeterministic,
    spki: Vec<u8>,
}
impl Signer {
    /// Canonical PKCS#8 only, with the exact approved PSS public-key identity.
    pub fn load(path: &Path, policy: &Policy) -> Result<Self> {
        protocol::validate_policy(policy)?;
        let input = private_file(path)?;
        let mut bytes = Zeroizing::new(Vec::new());
        input
            .take(4097)
            .read_to_end(&mut bytes)
            .map_err(|_| LedgerError::Storage)?;
        if bytes.len() > 4096 {
            return Err(LedgerError::InvalidInput);
        }
        let secret = SecretKeySha384PSSDeterministic::from_der(&bytes)
            .map_err(|_| LedgerError::InvalidInput)?;
        let canonical = Zeroizing::new(secret.to_der().map_err(|_| LedgerError::InvalidInput)?);
        if canonical.as_slice() != bytes.as_slice() {
            return Err(LedgerError::InvalidInput);
        }
        let spki = secret
            .public_key()
            .and_then(|p| p.to_spki())
            .map_err(|_| LedgerError::InvalidInput)?;
        if spki != protocol::unb64(&policy.issuer_key_spki_b64url, 342)?
            || protocol::hash(&spki) != policy.issuer_key_id
        {
            return Err(LedgerError::PolicyMismatch);
        }
        Ok(Self { secret, spki })
    }
    pub fn public_spki(&self) -> &[u8] {
        &self.spki
    }
    fn sign(&self, request: &IssueRequest, policy: &Policy) -> Result<IssueResponse> {
        protocol::validate_issue(request, policy)?;
        let responses = request
            .blinded_requests_b64url
            .iter()
            .enumerate()
            .map(|(index, encoded)| {
                let request = protocol::unb64(encoded, 259)?;
                // The library uses randomized internal blinding plus a public RSA
                // self-check. The mathematical blind response is deterministic.
                crate::checkpoints::reach(crate::checkpoints::Point::SignStarted, index + 1, None)?;
                let signature = self
                    .secret
                    .blind_sign(&request[3..])
                    .map_err(|_| LedgerError::Storage)?;
                #[cfg(feature = "fault-injection")]
                crate::checkpoints::reach(
                    crate::checkpoints::Point::SignCompleted,
                    index + 1,
                    Some(&protocol::hash(signature.as_ref())),
                )?;
                Ok(protocol::b64(signature.as_ref()))
            })
            .collect::<Result<Vec<_>>>()?;
        let response = IssueResponse {
            profile: protocol::profile().into(),
            grant_id: request.grant_id.clone(),
            operation_id: request.descriptor.operation_id.clone(),
            policy_digest: protocol::policy_digest(policy)?,
            descriptor_digest: protocol::descriptor_digest(&request.descriptor)?,
            responses_b64url: responses,
        };
        protocol::validate_issue_response(&response, request, policy)?;
        #[cfg(feature = "fault-injection")]
        crate::checkpoints::reach(
            crate::checkpoints::Point::BatchSigned,
            0,
            Some(&protocol::hash(&protocol::encode(&response)?)),
        )?;
        Ok(response)
    }
    fn sign_bind(&self, request: &BindIssueRequest, policy: &Policy) -> Result<BindIssueResponse> {
        protocol::validate_bind_issue(request, policy)?;
        let responses = request
            .blinded_requests_b64url
            .iter()
            .enumerate()
            .map(|(index, encoded)| {
                let req_bytes = protocol::unb64(encoded, 259)?;
                crate::checkpoints::reach(crate::checkpoints::Point::SignStarted, index + 1, None)?;
                let signature = self
                    .secret
                    .blind_sign(&req_bytes[3..])
                    .map_err(|_| LedgerError::Storage)?;
                #[cfg(feature = "fault-injection")]
                crate::checkpoints::reach(
                    crate::checkpoints::Point::SignCompleted,
                    index + 1,
                    Some(&protocol::hash(signature.as_ref())),
                )?;
                Ok(protocol::b64(signature.as_ref()))
            })
            .collect::<Result<Vec<_>>>()?;
        let response = BindIssueResponse {
            profile: protocol::profile().into(),
            grant_id: request.grant_id.clone(),
            operation_id: request.operation_id.clone(),
            policy_digest: protocol::policy_digest(policy)?,
            descriptor_digest: protocol::voucher_descriptor_digest(&request.descriptor)?,
            batch_digest: request.batch_digest.clone(),
            responses_b64url: responses,
        };
        protocol::validate_bind_issue_response(&response, request, policy)?;
        Ok(response)
    }
}

/// Serialized authoritative issuer. HTTP acquires bounded capacity before entry.
pub struct Issuer {
    ledger: Ledger,
    signer: Signer,
    policy: Policy,
    authority: Option<std::sync::Arc<protocol::runtime::Authority>>,
    metrics: std::sync::Arc<protocol::telemetry::Metrics>,
}
impl Issuer {
    pub fn open(directory: &Path, policy: &Policy, key: &Path, now: u64) -> Result<Self> {
        Self::open_mode(directory, policy, key, &StorageConfig::Sqlite, now, false)
    }
    pub fn open_managed(directory: &Path, policy: &Policy, key: &Path, now: u64) -> Result<Self> {
        Self::open_mode(directory, policy, key, &StorageConfig::Sqlite, now, true)
    }
    pub fn open_with_backend(
        directory: &Path,
        policy: &Policy,
        key: &Path,
        backend: &StorageConfig,
        now: u64,
    ) -> Result<Self> {
        Self::open_mode(directory, policy, key, backend, now, false)
    }
    /// Format-3 issuer starts closed; private coordinator must authorize it.
    pub fn open_separated(
        directory: &Path,
        policy: &Policy,
        key: &Path,
        now: u64,
        authority: std::sync::Arc<protocol::runtime::Authority>,
    ) -> Result<Self> {
        Self::open_separated_with_backend(
            directory,
            policy,
            key,
            &StorageConfig::Sqlite,
            now,
            authority,
        )
    }
    pub fn open_separated_with_backend(
        directory: &Path,
        policy: &Policy,
        key: &Path,
        backend: &StorageConfig,
        now: u64,
        authority: std::sync::Arc<protocol::runtime::Authority>,
    ) -> Result<Self> {
        let signer = Signer::load(key, policy)?;
        let ledger = Ledger::open_with_backend(directory, policy, backend, true, now)?;
        if !["STAGED", "ACTIVE"].contains(&ledger.generation_state()?.as_str()) {
            return Err(LedgerError::Retired);
        }
        Ok(Self {
            ledger,
            signer,
            policy: policy.clone(),
            authority: Some(authority),
            metrics: std::sync::Arc::new(protocol::telemetry::Metrics::default()),
        })
    }
    fn open_mode(
        directory: &Path,
        policy: &Policy,
        key: &Path,
        backend: &StorageConfig,
        now: u64,
        managed: bool,
    ) -> Result<Self> {
        let signer = Signer::load(key, policy)?;
        let ledger = Ledger::open_with_backend(directory, policy, backend, false, now)?;
        if ledger.is_managed()? != managed {
            return Err(LedgerError::PolicyMismatch);
        }
        Ok(Self {
            ledger,
            signer,
            policy: policy.clone(),
            authority: None,
            metrics: std::sync::Arc::new(protocol::telemetry::Metrics::default()),
        })
    }
    pub fn bind_authority(&mut self, authority: std::sync::Arc<protocol::runtime::Authority>) {
        self.authority = Some(authority);
    }
    pub fn ledger_mut(&mut self) -> &mut Ledger {
        &mut self.ledger
    }
    pub fn bind_metrics(&mut self, metrics: std::sync::Arc<protocol::telemetry::Metrics>) {
        self.metrics = metrics;
    }
    pub fn metrics(&self) -> std::sync::Arc<protocol::telemetry::Metrics> {
        self.metrics.clone()
    }
    pub fn ready(&self) -> bool {
        self.authority.as_ref().is_some_and(|a| a.ready())
    }
    pub fn register(&mut self, request: &RegisterGrant, now: u64) -> Result<GrantAck> {
        #[cfg(feature = "storage-measurement")]
        let mut measurement = crate::storage_measurement::Scope::begin("register");
        let result = self.register_inner(request, now);
        self.metrics.add(
            if result.is_ok() {
                protocol::telemetry::Counter::AdmissionAccepted
            } else {
                protocol::telemetry::Counter::AdmissionRefused
            },
            1,
        );
        #[cfg(feature = "storage-measurement")]
        measurement.result(&result);
        result
    }
    fn register_inner(&mut self, request: &RegisterGrant, now: u64) -> Result<GrantAck> {
        let _permit = self
            .authority
            .as_ref()
            .map(|a| a.enter().ok_or(LedgerError::Retired))
            .transpose()?;
        self.ledger.register(request, now)
    }
    pub fn register_voucher(&mut self, request: &RegisterVoucher, now: u64) -> Result<VoucherAck> {
        #[cfg(feature = "storage-measurement")]
        let mut measurement = crate::storage_measurement::Scope::begin("register_voucher");
        let result = self.register_voucher_inner(request, now);
        self.metrics.add(
            if result.is_ok() {
                protocol::telemetry::Counter::AdmissionAccepted
            } else {
                protocol::telemetry::Counter::AdmissionRefused
            },
            1,
        );
        #[cfg(feature = "storage-measurement")]
        measurement.result(&result);
        result
    }
    fn register_voucher_inner(
        &mut self,
        request: &RegisterVoucher,
        now: u64,
    ) -> Result<VoucherAck> {
        let _permit = self
            .authority
            .as_ref()
            .map(|a| a.enter().ok_or(LedgerError::Retired))
            .transpose()?;
        self.ledger.register_voucher(request, now)
    }
    pub fn bind_issue(
        &mut self,
        request: &BindIssueRequest,
        clock: impl Fn() -> Result<u64>,
    ) -> Result<BindIssueResponse> {
        #[cfg(feature = "storage-measurement")]
        let mut measurement = crate::storage_measurement::Scope::begin("bind_issue");
        let mut timer = self.metrics.timer(protocol::telemetry::Stage::Issuance);
        let result = self.bind_issue_inner(request, clock);
        if result.is_ok() {
            timer.success();
        } else {
            self.metrics
                .add(protocol::telemetry::Counter::IssuanceRefused, 1);
        }
        #[cfg(feature = "storage-measurement")]
        measurement.result(&result);
        result
    }
    fn bind_issue_inner(
        &mut self,
        request: &BindIssueRequest,
        clock: impl Fn() -> Result<u64>,
    ) -> Result<BindIssueResponse> {
        let _permit = self
            .authority
            .as_ref()
            .map(|a| a.enter().ok_or(LedgerError::Retired))
            .transpose()?;
        let start = self.time(&clock)?;
        if let Some(response) = self.ledger.bind_completed(request, start)? {
            self.metrics
                .add(protocol::telemetry::Counter::IssuanceCached, 1);
            return Ok(response);
        }
        let mut signing = self.metrics.timer(protocol::telemetry::Stage::Signing);
        let signed = self.signer.sign_bind(request, &self.policy);
        let response = match signed {
            Ok(response) => response,
            Err(error) => {
                self.ledger.fault();
                return Err(error);
            }
        };
        signing.success();
        drop(signing);
        let end = self.time(&clock)?;
        self.ledger.bind_complete(request, &response, end)?;
        self.metrics
            .add(protocol::telemetry::Counter::IssuanceCommitted, 1);
        self.metrics.add(
            protocol::telemetry::Counter::TokensCommitted,
            response.responses_b64url.len() as u64,
        );
        Ok(response)
    }
    /// Callers supply trusted server time; never use a client-provided clock.
    /// SQL transactions are closed during the private RSA operations.
    pub fn issue(
        &mut self,
        request: &IssueRequest,
        clock: impl Fn() -> Result<u64>,
    ) -> Result<IssueResponse> {
        #[cfg(feature = "storage-measurement")]
        let mut measurement = crate::storage_measurement::Scope::begin("issue");
        let mut timer = self.metrics.timer(protocol::telemetry::Stage::Issuance);
        let result = self.issue_inner(request, clock);
        if result.is_ok() {
            timer.success();
        } else {
            self.metrics
                .add(protocol::telemetry::Counter::IssuanceRefused, 1);
        }
        #[cfg(feature = "storage-measurement")]
        measurement.result(&result);
        result
    }
    fn issue_inner(
        &mut self,
        request: &IssueRequest,
        clock: impl Fn() -> Result<u64>,
    ) -> Result<IssueResponse> {
        let _permit = self
            .authority
            .as_ref()
            .map(|a| a.enter().ok_or(LedgerError::Retired))
            .transpose()?;
        let start = self.time(&clock)?;
        if let Some(response) = self.ledger.completed(request, start)? {
            self.metrics
                .add(protocol::telemetry::Counter::IssuanceCached, 1);
            return Ok(response);
        }
        let mut signing = self.metrics.timer(protocol::telemetry::Stage::Signing);
        #[cfg(feature = "storage-measurement")]
        let mut measurement =
            crate::storage_measurement::Span::begin(crate::storage_measurement::Stage::Signing);
        let signed = self.signer.sign(request, &self.policy);
        #[cfg(feature = "storage-measurement")]
        measurement.result(&signed);
        #[cfg(feature = "storage-measurement")]
        drop(measurement);
        let response = match signed {
            Ok(response) => response,
            Err(error) => {
                self.ledger.fault();
                return Err(error);
            }
        };
        signing.success();
        drop(signing);
        // Recheck expiry, retirement and clock continuity after crypto.
        let end = self.time(&clock)?;
        self.ledger.complete(request, &response, end)?;
        self.metrics
            .add(protocol::telemetry::Counter::IssuanceCommitted, 1);
        self.metrics.add(
            protocol::telemetry::Counter::TokensCommitted,
            response.responses_b64url.len() as u64,
        );
        Ok(response)
    }
    fn time(&mut self, clock: &impl Fn() -> Result<u64>) -> Result<u64> {
        if self.authority.as_ref().is_some_and(|a| !a.ready()) {
            return Err(LedgerError::Retired);
        }
        match clock() {
            Ok(now) => {
                #[cfg(feature = "fault-injection")]
                let now = crate::checkpoints::clock(now);
                Ok(now)
            }
            Err(_) => {
                self.ledger.fault();
                Err(LedgerError::UnsafeClock)
            }
        }
    }
}

#[cfg(unix)]
fn private_file(path: &Path) -> Result<File> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let parent = crate::storage::directory(path.parent().ok_or(LedgerError::UnsafePath)?, false)?;
    let meta = fs::symlink_metadata(path).map_err(|_| LedgerError::Storage)?;
    if !meta.is_file()
        || meta.file_type().is_symlink()
        || meta.nlink() != 1
        || meta.permissions().mode() & 0o777 != 0o600
        || meta.uid() != parent.metadata().map_err(|_| LedgerError::Storage)?.uid()
    {
        return Err(LedgerError::UnsafePath);
    }
    File::open(path).map_err(|_| LedgerError::Storage)
}
#[cfg(not(unix))]
fn private_file(_: &Path) -> Result<File> {
    Err(LedgerError::UnsafePath)
}

/// Explicit provisioning only. Never runs as a side effect of issuer startup.
pub fn generate_key(directory: &Path) -> Result<()> {
    let parent = crate::storage::directory(directory, true)?;
    let key_path = directory.join("issuer-key.der");
    let public_path = directory.join("issuer-public.spki");
    if key_path.exists() || public_path.exists() {
        return Err(LedgerError::AlreadyInitialized);
    }
    let pair = KeyPairSha384PSSDeterministic::generate(&mut DefaultRng, 2048)
        .map_err(|_| LedgerError::Storage)?;
    let secret = Zeroizing::new(pair.sk.to_der().map_err(|_| LedgerError::Storage)?);
    let public = pair.pk.to_spki().map_err(|_| LedgerError::Storage)?;
    for (path, bytes) in [
        (key_path, secret.as_slice()),
        (public_path, public.as_slice()),
    ] {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(path).map_err(|_| LedgerError::Storage)?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| LedgerError::Storage)?;
        parent.sync_all().map_err(|_| LedgerError::Storage)?;
    }
    Ok(())
}

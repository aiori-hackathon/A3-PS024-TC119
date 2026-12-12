//! Trusted single-process lifecycle supervisor. Control access is local only.
pub mod dashboard;
pub mod observer;
#[cfg(unix)]
pub mod separated;
use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokenforge_gateway::{Gateway, replay};
use tokenforge_issuer::{Issuer, LedgerError, Result};
use tokenforge_protocol::{self as p, AdminCommand, AdminResult, Policy, runtime::Authority};

pub struct Managed {
    pub issuer: Arc<Mutex<Issuer>>,
    pub gateway: Arc<Gateway>,
    pub authority: Arc<Authority>,
    policy: Policy,
    serial: Mutex<()>,
    lease_enabled: AtomicBool,
    pub metrics: Arc<p::telemetry::Metrics>,
    pub(crate) observed: observer::Lifecycle,
}
impl Managed {
    /// Open STAGED only; opening files never activates services. A previous
    /// ACTIVE/REVOKING process cannot resume even on apparently intact Redis.
    pub fn open(
        state: &Path,
        policy: &Policy,
        key: &Path,
        context: Vec<u8>,
        nonce: Vec<u8>,
        redis: &Path,
    ) -> Result<Self> {
        let mut issuer =
            Issuer::open_managed(state, policy, key, tokenforge_issuer::server::now()?)?;
        let ledger = issuer.ledger_mut();
        if ledger.generation_state()? != "STAGED" {
            return Err(LedgerError::Retired);
        }
        ledger.check_generation_keys(&context, &nonce)?;
        let authority = Arc::new(Authority::with_owner(ledger.ownership_lease()?));
        replay::stage_managed(redis, policy).map_err(|_| LedgerError::Storage)?;
        let mut gateway = Gateway::open_managed(policy, context, nonce, redis, authority.clone())
            .map_err(|_| LedgerError::Storage)?;
        let metrics = Arc::new(p::telemetry::Metrics::default());
        issuer.bind_metrics(metrics.clone());
        gateway.bind_metrics(metrics.clone());
        issuer.bind_authority(authority.clone());
        Ok(Self {
            issuer: Arc::new(Mutex::new(issuer)),
            gateway: Arc::new(gateway),
            authority,
            policy: policy.clone(),
            serial: Mutex::new(()),
            lease_enabled: AtomicBool::new(false),
            metrics,
            observed: observer::Lifecycle::default(),
        })
    }
    pub fn policy(&self) -> &Policy {
        &self.policy
    }
    fn now(&self) -> Result<u64> {
        tokenforge_issuer::server::now()
    }
    pub fn command(&self, command: &AdminCommand) -> Result<AdminResult> {
        p::validate_admin(command)?;
        let _serial = self.serial.lock().map_err(|_| LedgerError::Faulted)?;
        let digest = p::policy_digest(&self.policy)?;
        if command
            .expected_generation_id
            .as_ref()
            .is_some_and(|s| s != &self.policy.generation_id)
            || command
                .expected_policy_digest
                .as_ref()
                .is_some_and(|s| s != &digest)
        {
            return Err(LedgerError::Conflict);
        }
        match command.action.as_str() {
            "status" => {}
            "activate" => {
                let mut timing = self.metrics.timer(p::telemetry::Stage::Activation);
                // Consumed boot is durable BEFORE any grant, claim or readiness.
                self.issuer
                    .lock()
                    .map_err(|_| LedgerError::Faulted)?
                    .ledger_mut()
                    .activate_generation(self.now()?)?;
                self.observed.confirm(observer::Phase::Active);
                if self.gateway.activate_guard().is_err() || !self.authority.activate() {
                    self.observed.fault();
                    self.gateway.close();
                    return Err(LedgerError::Faulted);
                }
                self.lease_enabled.store(true, Ordering::SeqCst);
                self.observed.ready();
                timing.success();
            }
            "fence" | "retire" => {
                self.fence_inner(Duration::from_secs(5))?;
            }
            // Staging requires independently validated offline key material and
            // exclusive ownership; no remote message accepts arbitrary paths.
            _ => return Err(LedgerError::InvalidInput),
        }
        let state = self
            .issuer
            .lock()
            .map_err(|_| LedgerError::Faulted)?
            .ledger_mut()
            .generation_state()?;
        let response = AdminResult {
            profile: p::profile().into(),
            operation_id: command.operation_id.clone(),
            generation_id: Some(self.policy.generation_id.clone()),
            policy_digest: Some(digest),
            fence_complete: state == "RETIRED",
            state,
        };
        p::validate_admin_reply(&response, command)?;
        Ok(response)
    }
    /// Heartbeat is serialized with every lifecycle mutation. Either deadline
    /// expiring is terminal; no lease renewal can resurrect an expired guard.
    pub fn renew(&self) -> Result<()> {
        let result = self.renew_inner();
        if result.is_err() {
            self.observed.fault();
        }
        result
    }
    fn renew_inner(&self) -> Result<()> {
        let _serial = self.serial.lock().map_err(|_| LedgerError::Faulted)?;
        if !self.lease_enabled.load(Ordering::SeqCst) {
            return Ok(());
        }
        if !self.authority.ready() {
            self.gateway.close();
            return Err(LedgerError::Retired);
        }
        if self.gateway.renew_guard().is_err() || !self.authority.renew() {
            self.gateway.close();
            return Err(LedgerError::Faulted);
        }
        Ok(())
    }
    pub fn fence(&self, timeout: Duration) -> Result<()> {
        let _serial = self.serial.lock().map_err(|_| LedgerError::Faulted)?;
        self.fence_inner(timeout)
    }
    fn fence_inner(&self, timeout: Duration) -> Result<()> {
        let mut timing = self.metrics.timer(p::telemetry::Stage::Fence);
        let result = self.fence_work(timeout);
        if result.is_ok() {
            timing.success();
        } else {
            self.observed.fault();
        }
        result
    }
    fn fence_work(&self, timeout: Duration) -> Result<()> {
        self.lease_enabled.store(false, Ordering::SeqCst);
        self.authority.close();
        self.gateway.close();
        {
            let mut issuer = self.issuer.lock().map_err(|_| LedgerError::Faulted)?;
            if issuer.ledger_mut().generation_state()? == "RETIRED" {
                return if issuer.ledger_mut().fence_complete()? {
                    Ok(())
                } else {
                    Err(LedgerError::Conflict)
                };
            }
            issuer.ledger_mut().begin_revoke(self.now()?)?;
            self.observed.confirm(observer::Phase::Revoking);
        }
        if !self.authority.drain(timeout) {
            return Err(LedgerError::Busy);
        }
        self.issuer
            .lock()
            .map_err(|_| LedgerError::Faulted)?
            .ledger_mut()
            .finish_fence(self.now()?)?;
        self.observed.confirm(observer::Phase::Retired);
        Ok(())
    }
}
impl Drop for Managed {
    fn drop(&mut self) {
        self.gateway.close();
        self.authority.close();
    }
}

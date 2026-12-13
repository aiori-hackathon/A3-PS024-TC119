//! Durable generation transitions. Local components cannot infer activation.
use crate::{
    Ledger, LedgerError, Result,
    ledger::{LedgerBackend, SqliteLedger},
};
use rusqlite::params;
use tokenforge_protocol::{self as p, Policy};

impl SqliteLedger {
    pub(crate) fn is_managed(&self) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM authority WHERE generation_id=?1)",
            [&self.policy.generation_id],
            |r| r.get(0),
        )?)
    }
    pub(crate) fn fence_complete(&self) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT g.state='RETIRED' AND a.fenced=1 FROM generations g JOIN authority a USING(generation_id) WHERE generation_id=?1",
            [&self.policy.generation_id],
            |r| r.get(0),
        )?)
    }
    pub(crate) fn generation_state(&self) -> Result<String> {
        Ok(self.conn.query_row(
            "SELECT state FROM generations WHERE generation_id=?1",
            [&self.policy.generation_id],
            |r| r.get(0),
        )?)
    }
    pub(crate) fn stage_initial(&mut self, context: &[u8], nonce: &[u8], now: u64) -> Result<()> {
        keys(context, nonce)?;
        self.transact(now, false, true, |c, policy| {
            let count: i64 = c.query_row("SELECT COUNT(*) FROM grants", [], |r| r.get(0))?;
            if count != 0
                || c.execute(
                    "UPDATE generations SET state='STAGED' WHERE generation_id=?1 AND state='CURRENT'",
                    [&policy.generation_id],
                )? != 1
            {
                return Err(LedgerError::Conflict);
            }
            c.execute(
                "INSERT INTO authority(generation_id,issuer_key_id,context_hash,nonce_hash) VALUES(?1,?2,?3,?4)",
                params![policy.generation_id, policy.issuer_key_id, p::hash(context), p::hash(nonce)],
            )?;
            Ok(())
        })
    }
    pub(crate) fn activate_generation(&mut self, now: u64) -> Result<()> {
        self.transact(now, true, true, |c, policy| {
            if c.execute(
                "UPDATE authority SET consumed=1 WHERE generation_id=?1 AND consumed=0 AND fenced=0",
                [&policy.generation_id],
            )? != 1
                || c.execute(
                    "UPDATE generations SET state='ACTIVE' WHERE generation_id=?1 AND state='STAGED'",
                    [&policy.generation_id],
                )? != 1
            {
                return Err(LedgerError::Conflict);
            }
            Ok(())
        })
    }
    pub(crate) fn begin_revoke(&mut self, now: u64) -> Result<()> {
        self.transact(now, false, true, |c, policy| {
            let state: String = c.query_row(
                "SELECT state FROM generations WHERE generation_id=?1",
                [&policy.generation_id],
                |r| r.get(0),
            )?;
            if !["STAGED", "ACTIVE", "REVOKING"].contains(&state.as_str()) {
                return Err(LedgerError::Conflict);
            }
            c.execute(
                "UPDATE generations SET state='REVOKING' WHERE generation_id=?1",
                [&policy.generation_id],
            )?;
            Ok(())
        })
    }
    pub(crate) fn finish_fence(&mut self, now: u64) -> Result<()> {
        self.transact(now, false, true, |c, policy| {
            if c.execute(
                "UPDATE generations SET state='RETIRED' WHERE generation_id=?1 AND state='REVOKING'",
                [&policy.generation_id],
            )? != 1
            {
                return Err(LedgerError::Conflict);
            }
            if c.execute(
                "UPDATE authority SET fenced=1 WHERE generation_id=?1",
                [&policy.generation_id],
            )? != 1
            {
                return Err(LedgerError::Conflict);
            }
            Ok(())
        })
    }
    pub(crate) fn stage_successor(
        &mut self,
        next: &Policy,
        context: &[u8],
        nonce: &[u8],
        now: u64,
    ) -> Result<()> {
        if !self.is_managed()? {
            return Err(LedgerError::PolicyMismatch);
        }
        p::validate_policy(next)?;
        keys(context, nonce)?;
        let old = &self.policy;
        if serde_json::to_value(&next.rolling).map_err(|_| LedgerError::InvalidInput)?
            != serde_json::to_value(&old.rolling).map_err(|_| LedgerError::InvalidInput)?
        {
            return Err(LedgerError::PolicyMismatch);
        }
        if next.service_id != old.service_id
            || next.issuer_origin != old.issuer_origin
            || next.gateway_origin != old.gateway_origin
            || next.resource_id != old.resource_id
            || next.generation_id == old.generation_id
            || next.issuer_key_id == old.issuer_key_id
        {
            return Err(LedgerError::PolicyMismatch);
        }
        let same = next.quota_epoch_id == old.quota_epoch_id;
        if old.rolling.is_some() {
            if next.quota != old.quota
                || next.window_start_ms < old.window_start_ms
                || next.window_end_ms < old.window_end_ms
            {
                return Err(LedgerError::PolicyMismatch);
            }
        } else if (same
            && (next.window_start_ms != old.window_start_ms
                || next.window_end_ms != old.window_end_ms
                || next.quota != old.quota))
            || (!same && next.window_start_ms < old.window_end_ms)
        {
            return Err(LedgerError::PolicyMismatch);
        }
        self.transact(now, false, true, |c, old| {
            let generations: i64 = c.query_row("SELECT COUNT(*) FROM generations", [], |r| r.get(0))?;
            if generations >= 256 {
                return Err(LedgerError::Capacity);
            }
            let identity_used: bool = c.query_row(
                "SELECT EXISTS(SELECT 1 FROM authority WHERE issuer_key_id=?1) OR EXISTS(SELECT 1 FROM generations WHERE generation_id=?2)",
                params![next.issuer_key_id, next.generation_id],
                |r| r.get(0),
            )?;
            if identity_used {
                return Err(LedgerError::Conflict);
            }
            let fenced: bool = c.query_row(
                "SELECT g.state='RETIRED' AND a.fenced=1 FROM generations g JOIN authority a USING(generation_id) WHERE generation_id=?1",
                [&old.generation_id],
                |r| r.get(0),
            )?;
            if !fenced {
                return Err(LedgerError::Conflict);
            }
            let reused: i64 = c.query_row(
                "SELECT COUNT(*) FROM authority WHERE context_hash IN (?1,?2) OR nonce_hash IN (?1,?2)",
                params![p::hash(context), p::hash(nonce)],
                |r| r.get(0),
            )?;
            if reused != 0 {
                return Err(LedgerError::Conflict);
            }
            if !same {
                c.execute(
                    "INSERT INTO epochs(service_id,epoch_id,start_ms,end_ms,quota) VALUES(?1,?2,?3,?4,?5)",
                    params![
                        next.service_id,
                        next.quota_epoch_id,
                        i64::try_from(next.window_start_ms).map_err(|_| LedgerError::InvalidInput)?,
                        i64::try_from(next.window_end_ms).map_err(|_| LedgerError::InvalidInput)?,
                        i64::try_from(next.quota).map_err(|_| LedgerError::InvalidInput)?
                    ],
                )?;
            }
            c.execute(
                "INSERT INTO generations(generation_id,service_id,epoch_id,policy_digest,policy_json,state) VALUES(?1,?2,?3,?4,?5,'STAGED')",
                params![
                    next.generation_id,
                    next.service_id,
                    next.quota_epoch_id,
                    p::policy_digest(next)?,
                    p::encode(next)?
                ],
            )?;
            c.execute(
                "INSERT INTO authority(generation_id,issuer_key_id,context_hash,nonce_hash) VALUES(?1,?2,?3,?4)",
                params![next.generation_id, next.issuer_key_id, p::hash(context), p::hash(nonce)],
            )?;
            c.execute(
                "UPDATE metadata SET current_generation=?1 WHERE singleton=1",
                [&next.generation_id],
            )?;
            Ok(())
        })?;
        self.policy = next.clone();
        Ok(())
    }
    pub(crate) fn check_generation_keys(&self, context: &[u8], nonce: &[u8]) -> Result<()> {
        keys(context, nonce)?;
        let correct: bool = self.conn.query_row(
            "SELECT context_hash=?1 AND nonce_hash=?2 AND issuer_key_id=?3 FROM authority WHERE generation_id=?4",
            params![p::hash(context), p::hash(nonce), self.policy.issuer_key_id, self.policy.generation_id],
            |r| r.get(0),
        )?;
        if correct {
            Ok(())
        } else {
            Err(LedgerError::PolicyMismatch)
        }
    }
}

impl Ledger {
    pub fn is_managed(&self) -> Result<bool> {
        match &self.backend {
            LedgerBackend::Sqlite(s) => s.is_managed(),
            LedgerBackend::Redis(r) => r.is_managed(),
        }
    }
    pub fn fence_complete(&self) -> Result<bool> {
        match &self.backend {
            LedgerBackend::Sqlite(s) => s.fence_complete(),
            LedgerBackend::Redis(r) => r.fence_complete(),
        }
    }
    pub fn generation_state(&self) -> Result<String> {
        match &self.backend {
            LedgerBackend::Sqlite(s) => s.generation_state(),
            LedgerBackend::Redis(r) => r.generation_state(),
        }
    }
    /// Explicitly adopt a newly provisioned, unused component ledger only.
    pub fn stage_initial(&mut self, context: &[u8], nonce: &[u8], now: u64) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.stage_initial(context, nonce, now),
            LedgerBackend::Redis(r) => r.stage_initial(context, nonce, now),
        }
    }
    /// Commit before activating Redis or publishing readiness.
    pub fn activate_generation(&mut self, now: u64) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.activate_generation(now),
            LedgerBackend::Redis(r) => r.activate_generation(now),
        }
    }
    pub fn begin_revoke(&mut self, now: u64) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.begin_revoke(now),
            LedgerBackend::Redis(r) => r.begin_revoke(now),
        }
    }
    /// Trusted supervisor only: call AFTER real process-local fence drains.
    pub fn finish_fence(&mut self, now: u64) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.finish_fence(now),
            LedgerBackend::Redis(r) => r.finish_fence(now),
        }
    }
    /// New keys/policy, same ledger. Same-window rotation cannot reset allocation.
    pub fn stage_successor(
        &mut self,
        next: &Policy,
        context: &[u8],
        nonce: &[u8],
        now: u64,
    ) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.stage_successor(next, context, nonce, now),
            LedgerBackend::Redis(r) => r.stage_successor(next, context, nonce, now),
        }
    }
    pub fn check_generation_keys(&self, context: &[u8], nonce: &[u8]) -> Result<()> {
        match &self.backend {
            LedgerBackend::Sqlite(s) => s.check_generation_keys(context, nonce),
            LedgerBackend::Redis(r) => r.check_generation_keys(context, nonce),
        }
    }
}

fn keys(context: &[u8], nonce: &[u8]) -> Result<()> {
    if context.len() != 32 || nonce.len() != 32 || context == nonce {
        Err(LedgerError::InvalidInput)
    } else {
        Ok(())
    }
}

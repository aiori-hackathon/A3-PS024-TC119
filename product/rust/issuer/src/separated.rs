//! Explicit format-3 extension; base quota schema remains version 2.
use crate::{
    Ledger, LedgerError, Result,
    ledger::{LedgerBackend, SqliteLedger},
    storage,
};
use rusqlite::{OptionalExtension, params};

const TABLE: &str = "CREATE TABLE coordinator_bindings (generation_id TEXT PRIMARY KEY REFERENCES generations(generation_id), coordinator_boot TEXT NOT NULL CHECK(length(coordinator_boot)=32), members_digest TEXT NOT NULL CHECK(length(members_digest)=64)) STRICT";
fn hex(s: &str, size: usize) -> bool {
    s.len() == size
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl SqliteLedger {
    pub(crate) fn enable_separated(&mut self) -> Result<()> {
        if self.separated || self.generation_state()? != "STAGED" || self.status()?.grants != 0 {
            return Err(LedgerError::Conflict);
        }
        let tx = self.conn.transaction()?;
        tx.execute_batch(TABLE)?;
        tx.pragma_update(None, "user_version", 3)?;
        tx.execute(
            "UPDATE metadata SET schema_fingerprint=?1",
            [storage::fingerprint(&tx)?],
        )?;
        tx.commit()?;
        self.separated = true;
        self.check_separated()
    }
    pub(crate) fn check_separated(&self) -> Result<()> {
        let table: String = self.conn.query_row(
            "SELECT sql FROM sqlite_schema WHERE name='coordinator_bindings'",
            [],
            |r| r.get(0),
        )?;
        if table != TABLE {
            return Err(LedgerError::Storage);
        }
        let mut statement = self
            .conn
            .prepare("SELECT coordinator_boot,members_digest FROM coordinator_bindings")?;
        let rows =
            statement.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (boot, digest) = row?;
            if !hex(&boot, 32) || !hex(&digest, 64) {
                return Err(LedgerError::Storage);
            }
        }
        if self.generation_state()? == "ACTIVE" && self.coordinator_binding()?.is_none() {
            return Err(LedgerError::Storage);
        }
        Ok(())
    }
    pub(crate) fn coordinator_binding(&self) -> Result<Option<(String, String)>> {
        if !self.separated {
            return Err(LedgerError::PolicyMismatch);
        }
        Ok(self
            .conn
            .query_row(
                "SELECT coordinator_boot,members_digest FROM coordinator_bindings WHERE generation_id=?1",
                [&self.policy.generation_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    }
    pub(crate) fn activate_separated(&mut self, boot: &str, members: &str, now: u64) -> Result<()> {
        if !self.separated || !hex(boot, 32) || !hex(members, 64) {
            return Err(LedgerError::InvalidInput);
        }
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
            c.execute(
                "INSERT INTO coordinator_bindings VALUES(?1,?2,?3)",
                params![policy.generation_id, boot, members],
            )?;
            Ok(())
        })
    }
}

impl Ledger {
    /// Explicit operator provisioning, only on an unused STAGED ledger.
    pub fn enable_separated(&mut self) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.enable_separated(),
            LedgerBackend::Redis(r) => r.enable_separated(),
        }
    }
    pub fn coordinator_binding(&self) -> Result<Option<(String, String)>> {
        match &self.backend {
            LedgerBackend::Sqlite(s) => s.coordinator_binding(),
            LedgerBackend::Redis(r) => r.coordinator_binding(),
        }
    }
    pub fn activate_separated(&mut self, boot: &str, members: &str, now: u64) -> Result<()> {
        match &mut self.backend {
            LedgerBackend::Sqlite(s) => s.activate_separated(boot, members, now),
            LedgerBackend::Redis(r) => r.activate_separated(boot, members, now),
        }
    }
}

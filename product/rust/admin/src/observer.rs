//! Private read-only observations; never consult this module for authority.
use crate::Managed;
use serde_json::{Value, json};
use std::{
    fs, io,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicU8, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    sync::Semaphore,
};
pub const REQUEST: &[u8] = b"TF-OPERATOR-1";
#[derive(Clone, Copy)]
pub(crate) enum Phase {
    Staged,
    Active,
    Revoking,
    Retired,
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}
pub struct Lifecycle {
    state: AtomicU8,
    times: [AtomicU64; 4],
    fault: AtomicU64,
    faults: AtomicU64,
    ready: AtomicU64,
}
impl Default for Lifecycle {
    fn default() -> Self {
        let s = Self {
            state: AtomicU8::new(0),
            times: std::array::from_fn(|_| AtomicU64::new(0)),
            fault: AtomicU64::new(0),
            faults: AtomicU64::new(0),
            ready: AtomicU64::new(0),
        };
        s.confirm(Phase::Staged);
        s
    }
}
impl Lifecycle {
    pub(crate) fn ready(&self) {
        self.ready
            .compare_exchange(0, now(), Ordering::Relaxed, Ordering::Relaxed)
            .ok();
    }
    pub(crate) fn confirm(&self, state: Phase) {
        self.times[state as usize]
            .compare_exchange(0, now(), Ordering::Relaxed, Ordering::Relaxed)
            .ok();
        self.state.store(state as u8, Ordering::Relaxed);
    }
    pub fn fault(&self) {
        self.fault
            .compare_exchange(0, now(), Ordering::Relaxed, Ordering::Relaxed)
            .ok();
        let _ = self
            .faults
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                Some(n.saturating_add(1).min(9_007_199_254_740_991))
            });
    }
    fn snapshot(&self) -> Value {
        let time = |i: usize| {
            let n = self.times[i].load(Ordering::Relaxed);
            (n != 0).then_some(n)
        };
        let first = self.fault.load(Ordering::Relaxed);
        let state = ["STAGED", "ACTIVE", "REVOKING", "RETIRED"]
            [self.state.load(Ordering::Relaxed) as usize];
        let ready = self.ready.load(Ordering::Relaxed);
        json!({"last_confirmed_state":state,"staged_ms":time(0),"activated_ms":time(1),"first_ready_ms":(ready!=0).then_some(ready),"revoking_ms":time(2),"fenced_ms":time(3),"first_supervisor_fault_ms":(first!=0).then_some(first),"supervisor_fault_observations":self.faults.load(Ordering::Relaxed)})
    }
}
pub fn snapshot(managed: &Managed) -> Value {
    let authority = managed.authority.observation();
    let closed = managed.gateway.is_closed();
    let p = managed.policy();
    let sampled = now();
    let ready = authority
        .as_ref()
        .map(|a| a.ready && !closed && sampled >= p.window_start_ms && sampled < p.window_end_ms);
    json!({"schema":"tf-operator-1","sampled_ms":sampled,"service":p.service_id,"generation":p.generation_id,"window":{"start_ms":p.window_start_ms,"end_ms":p.window_end_ms,"quota_per_principal":p.quota},"lifecycle":managed.observed.snapshot(),"local_authority":authority,"ready_at_capture":ready,"gateway_closed":closed,"metrics":managed.metrics.snapshot()})
}
/// Independent observer task. Its failure is not a reason to renew/fence services.
pub async fn serve(managed: Arc<Managed>, directory: &Path) -> io::Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let meta = fs::symlink_metadata(directory)?;
    if !directory.is_absolute()
        || fs::canonicalize(directory)? != directory
        || !meta.is_dir()
        || meta.mode() & 0o777 != 0o700
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let path = directory.join("metrics.sock");
    let listener = UnixListener::bind(&path)?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    let capacity = Arc::new(Semaphore::new(2));
    eprintln!("operator-observer-started; mode=private-read-only");
    loop {
        let (mut stream, _) = listener.accept().await?;
        if stream.peer_cred()?.uid() != meta.uid() {
            continue;
        }
        let Ok(permit) = capacity.clone().try_acquire_owned() else {
            continue;
        };
        let managed = managed.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let mut request = Vec::new();
            let read = tokio::time::timeout(
                Duration::from_secs(2),
                (&mut stream).take(32).read_to_end(&mut request),
            )
            .await;
            if !matches!(read, Ok(Ok(_))) || request != REQUEST {
                return;
            }
            let Ok(bytes) = serde_json::to_vec(&snapshot(&managed)) else {
                return;
            };
            if bytes.len() > 65536 {
                return;
            }
            let _ = tokio::time::timeout(Duration::from_secs(1), stream.write_all(&bytes)).await;
        });
    }
}
pub async fn read(socket: &Path) -> io::Result<Value> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    let parent = socket
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::PermissionDenied))?;
    let directory = fs::symlink_metadata(parent)?;
    let endpoint = fs::symlink_metadata(socket)?;
    let uid = fs::metadata("/proc/self")?.uid();
    if !socket.is_absolute()
        || fs::canonicalize(parent)? != parent
        || !directory.is_dir()
        || directory.uid() != uid
        || directory.mode() & 0o777 != 0o700
        || !endpoint.file_type().is_socket()
        || endpoint.uid() != uid
        || endpoint.mode() & 0o777 != 0o600
        || endpoint.nlink() != 1
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    tokio::time::timeout(Duration::from_secs(4), async {
        let mut stream = UnixStream::connect(socket).await?;
        if stream.peer_cred()?.uid() != uid {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        stream.write_all(REQUEST).await?;
        stream.shutdown().await?;
        let mut bytes = Vec::new();
        stream.take(65537).read_to_end(&mut bytes).await?;
        if bytes.len() > 65536 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let value: Value = serde_json::from_slice(&bytes)
            .map_err(|_| io::Error::from(io::ErrorKind::InvalidData))?;
        validate(&value)?;
        Ok(value)
    })
    .await
    .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
}
pub fn validate(v: &Value) -> io::Result<()> {
    use tokenforge_protocol::telemetry::{exact_keys, valid_snapshot};
    let number = |v: &Value| v.as_u64().is_some_and(|n| n <= 9_007_199_254_740_991);
    let nullable = |v: &Value| v.is_null() || number(v);
    let lifecycle = &v["lifecycle"];
    let a = &v["local_authority"];
    let valid = exact_keys(
        v,
        &[
            "schema",
            "sampled_ms",
            "service",
            "generation",
            "window",
            "lifecycle",
            "local_authority",
            "ready_at_capture",
            "gateway_closed",
            "metrics",
        ],
    ) && v["schema"] == "tf-operator-1"
        && number(&v["sampled_ms"])
        && v["service"].as_str().is_some_and(|s| {
            !s.is_empty()
                && s.len() <= 64
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        && v["generation"].as_str().is_some_and(|s| {
            s.len() == 32
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        && exact_keys(&v["window"], &["start_ms", "end_ms", "quota_per_principal"])
        && number(&v["window"]["start_ms"])
        && number(&v["window"]["end_ms"])
        && v["window"]["quota_per_principal"]
            .as_u64()
            .is_some_and(|n| (1..=64).contains(&n))
        && exact_keys(
            lifecycle,
            &[
                "last_confirmed_state",
                "staged_ms",
                "activated_ms",
                "first_ready_ms",
                "revoking_ms",
                "fenced_ms",
                "first_supervisor_fault_ms",
                "supervisor_fault_observations",
            ],
        )
        && lifecycle["last_confirmed_state"]
            .as_str()
            .is_some_and(|s| ["STAGED", "ACTIVE", "REVOKING", "RETIRED"].contains(&s))
        && [
            "staged_ms",
            "activated_ms",
            "first_ready_ms",
            "revoking_ms",
            "fenced_ms",
            "first_supervisor_fault_ms",
        ]
        .iter()
        .all(|k| nullable(&lifecycle[*k]))
        && number(&lifecycle["supervisor_fault_observations"])
        && v["gateway_closed"].is_boolean()
        && (v["ready_at_capture"].is_boolean() || v["ready_at_capture"].is_null())
        && (if a.is_null() {
            v["ready_at_capture"].is_null()
        } else {
            exact_keys(
                a,
                &[
                    "started",
                    "closed",
                    "ready",
                    "active_work",
                    "lease_remaining_ms",
                ],
            ) && ["started", "closed", "ready"]
                .iter()
                .all(|k| a[*k].is_boolean())
                && number(&a["active_work"])
                && nullable(&a["lease_remaining_ms"])
        })
        && valid_snapshot(&v["metrics"]);
    if valid {
        Ok(())
    } else {
        Err(io::ErrorKind::InvalidData.into())
    }
}

#[cfg(test)]
pub(crate) fn fixture() -> Value {
    let lifecycle = Lifecycle::default();
    lifecycle.confirm(Phase::Active);
    json!({"schema":"tf-operator-1","sampled_ms":now(),"service":"operator-test","generation":"11111111111111111111111111111111","window":{"start_ms":now().saturating_sub(1000),"end_ms":now()+300000,"quota_per_principal":5},"lifecycle":lifecycle.snapshot(),"local_authority":{"started":true,"closed":false,"ready":true,"active_work":0,"lease_remaining_ms":1000},"ready_at_capture":true,"gateway_closed":false,"metrics":tokenforge_protocol::telemetry::Metrics::default().snapshot()})
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn allowlist_rejects_identifiers_and_malformed_histograms() {
        let v = fixture();
        assert!(validate(&v).is_ok());
        let mut extra = v.clone();
        extra["holder_key_hash"] = json!("never-export");
        assert!(validate(&extra).is_err());
        let mut extra = v.clone();
        extra["metrics"]["recent"]["counters"]["client_id"] = json!(1);
        assert!(validate(&extra).is_err());
        let mut extra = v.clone();
        extra["metrics"]["recent"]["timings_us"]["rsa_signing"]["success"]["count"] = json!(1);
        assert!(validate(&extra).is_err());
        let mut missing = v;
        missing["metrics"]["recent"] = Value::Null;
        assert!(validate(&missing).is_ok());
    }
}

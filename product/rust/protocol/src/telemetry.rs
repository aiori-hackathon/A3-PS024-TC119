//! Best-effort bounded operational telemetry. Never an authorization input.
use serde_json::{Value, json};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
pub const WINDOW_SECS: u64 = 300;
const SAFE: u64 = 9_007_199_254_740_991;
const BOUNDS: [u64; 9] = [100, 500, 1000, 5000, 10000, 50000, 100000, 500000, 2000000];
macro_rules! labels {($name:ident,$($variant:ident=>$label:literal),+ $(,)?)=>{
    #[derive(Clone,Copy)] #[repr(usize)] pub enum $name {$($variant),+}
    impl $name {pub const ALL:&'static[Self]=&[$(Self::$variant),+];pub const COUNT:usize=Self::ALL.len();pub fn label(self)->&'static str{match self{$(Self::$variant=>$label),+}}}
};}
labels!(Counter,
 AdmissionAccepted=>"admission_accepted",AdmissionRefused=>"admission_refused",AdmissionDenied=>"admission_denied",
 IssuanceCommitted=>"issuance_fresh_batches_confirmed",TokensCommitted=>"issuance_fresh_tokens_confirmed",IssuanceCached=>"issuance_cached_batches_returned",IssuanceRefused=>"issuance_refused",
 PrepareAccepted=>"prepare_accepted",NonceAccepted=>"nonce_accepted",ClaimsConfirmed=>"claims_confirmed",ReplayRefused=>"replay_refused",
 InvalidRefused=>"invalid_refused",ProofRefused=>"proof_refused",ConflictRefused=>"conflict_refused",ExpiredRefused=>"expired_refused",RetiredRefused=>"retired_refused",DependencyUncertain=>"dependency_uncertain",
 IssuerBusy=>"issuer_busy",GatewayBusy=>"gateway_busy",IssuerConnectionRefused=>"issuer_connection_refused",GatewayConnectionRefused=>"gateway_connection_refused",RawHeaderRefused=>"raw_header_refused",
 OriginAttempts=>"origin_dispatch_attempts",OriginValidated=>"origin_validated_responses",OriginUncertain=>"origin_outcome_uncertain",ResourcesPrepared=>"resource_success_responses_prepared"
);
labels!(Stage,Issuance=>"issuance_operation",Signing=>"rsa_signing",Verification=>"holder_verification",Claim=>"redis_claim",Origin=>"origin_fetch",GatewayHandler=>"gateway_handler",Activation=>"lifecycle_activation",Fence=>"worker_fence");
labels!(Pool,IssuerConnections=>"issuer_connections",GatewayConnections=>"gateway_connections",IssuerWork=>"issuer_reserved_work",GatewayWork=>"gateway_reserved_work");
impl Pool {
    pub fn capacity(self) -> u64 {
        match self {
            Self::IssuerWork => 1,
            Self::GatewayWork => 4,
            _ => 32,
        }
    }
}
#[derive(Clone, Copy, Default)]
struct Histogram {
    buckets: [u64; 10],
}
#[derive(Clone, Copy)]
struct Window {
    period: Option<u64>,
    counters: [u64; Counter::COUNT],
    histograms: [[Histogram; 2]; Stage::COUNT],
}
impl Default for Window {
    fn default() -> Self {
        Self {
            period: None,
            counters: [0; Counter::COUNT],
            histograms: [[Histogram::default(); 2]; Stage::COUNT],
        }
    }
}
#[derive(Default)]
struct Ring {
    windows: [Window; 2],
}
impl Ring {
    fn maintain(&mut self, period: u64) {
        for w in &mut self.windows {
            if w.period.is_some_and(|p| period.saturating_sub(p) > 1) {
                *w = Window::default();
            }
        }
    }
    fn current(&mut self, period: u64) -> &mut Window {
        self.maintain(period);
        let w = &mut self.windows[period as usize % 2];
        if w.period != Some(period) {
            *w = Window {
                period: Some(period),
                ..Window::default()
            };
        }
        w
    }
    fn combined(&mut self, period: u64) -> Window {
        self.maintain(period);
        let mut result = Window::default();
        for w in &self.windows {
            for (i, n) in w.counters.iter().enumerate() {
                result.counters[i] = result.counters[i].saturating_add(*n).min(SAFE);
            }
            for (s, stages) in w.histograms.iter().enumerate() {
                for (o, h) in stages.iter().enumerate() {
                    for (b, n) in h.buckets.iter().enumerate() {
                        result.histograms[s][o].buckets[b] = result.histograms[s][o].buckets[b]
                            .saturating_add(*n)
                            .min(SAFE);
                    }
                }
            }
        }
        result
    }
}
pub struct Metrics {
    start: Instant,
    ring: Mutex<Ring>,
    active: [AtomicU64; Pool::COUNT],
    dropped: AtomicU64,
    saturated: AtomicBool,
}
impl Default for Metrics {
    fn default() -> Self {
        Self {
            start: Instant::now(),
            ring: Mutex::new(Ring::default()),
            active: std::array::from_fn(|_| AtomicU64::new(0)),
            dropped: AtomicU64::new(0),
            saturated: AtomicBool::new(false),
        }
    }
}
fn increment(value: &mut u64, n: u64) -> bool {
    let next = value.saturating_add(n);
    *value = next.min(SAFE);
    next >= SAFE
}
impl Metrics {
    fn period(&self) -> u64 {
        self.start.elapsed().as_secs() / WINDOW_SECS
    }
    pub fn add(&self, counter: Counter, n: u64) {
        if let Ok(mut ring) = self.ring.try_lock() {
            if increment(
                &mut ring.current(self.period()).counters[counter as usize],
                n,
            ) {
                self.saturated.store(true, Ordering::Relaxed);
            }
        } else {
            let _ = self
                .dropped
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                    Some(n.saturating_add(1).min(SAFE))
                });
        }
    }
    fn observe(&self, stage: Stage, elapsed: Duration, success: bool) {
        if let Ok(mut ring) = self.ring.try_lock() {
            let micros = elapsed.as_micros();
            let b = BOUNDS
                .iter()
                .position(|n| micros <= u128::from(*n))
                .unwrap_or(9);
            if increment(
                &mut ring.current(self.period()).histograms[stage as usize][usize::from(!success)]
                    .buckets[b],
                1,
            ) {
                self.saturated.store(true, Ordering::Relaxed);
            }
        } else {
            let _ = self
                .dropped
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                    Some(n.saturating_add(1).min(SAFE))
                });
        }
    }
    pub fn timer(self: &Arc<Self>, stage: Stage) -> Timer {
        Timer {
            metrics: self.clone(),
            stage,
            start: Instant::now(),
            success: false,
        }
    }
    pub fn occupy(self: &Arc<Self>, pool: Pool) -> Occupancy {
        self.active[pool as usize].fetch_add(1, Ordering::Relaxed);
        Occupancy {
            metrics: self.clone(),
            pool,
        }
    }
    /// Called by the observer housekeeping timer; has no authority/DB/Redis side effects.
    pub fn maintain(&self) {
        if let Ok(mut ring) = self.ring.try_lock() {
            ring.maintain(self.period());
        }
    }
    pub fn snapshot(&self) -> Value {
        let period = self.period();
        let data = self
            .ring
            .try_lock()
            .ok()
            .map(|mut ring| ring.combined(period));
        let pools:serde_json::Map<String,Value>=Pool::ALL.iter().map(|p|(p.label().into(),json!({"active":self.active[*p as usize].load(Ordering::Relaxed),"capacity":p.capacity()}))).collect();
        let recent=data.map(|data|{
   let counters:serde_json::Map<String,Value>=Counter::ALL.iter().map(|c|(c.label().into(),json!(data.counters[*c as usize]))).collect();
   let timings:serde_json::Map<String,Value>=Stage::ALL.iter().map(|s|(s.label().into(),json!({"success":histogram(data.histograms[*s as usize][0]),"failure":histogram(data.histograms[*s as usize][1])}))).collect();
   json!({"counters":counters,"timings_us":timings})
  });
        json!({"uptime_ms":self.start.elapsed().as_millis().min(u128::from(SAFE)),"window_seconds":WINDOW_SECS,"retained_windows":2,"recent":recent,"pools":pools,"application_wait_queue_capacity":0,"dropped_samples":self.dropped.load(Ordering::Relaxed),"saturated":self.saturated.load(Ordering::Relaxed)})
    }
}
fn histogram(h: Histogram) -> Value {
    let count = h
        .buckets
        .iter()
        .fold(0_u64, |a, n| a.saturating_add(*n).min(SAFE));
    let quantile = |percent: u64| -> Option<u64> {
        if count == 0 {
            return None;
        }
        let rank = (count / 100) * percent + ((count % 100) * percent).div_ceil(100);
        let mut sum = 0_u64;
        for (i, n) in h.buckets.iter().enumerate() {
            sum = sum.saturating_add(*n);
            if sum >= rank {
                return BOUNDS.get(i).copied();
            }
        }
        None
    };
    json!({"count":count,"bucket_upper_us":[100,500,1000,5000,10000,50000,100000,500000,2000000,null],"bucket_counts":h.buckets,"p50_upper_us":quantile(50),"p95_upper_us":quantile(95),"overflow":h.buckets[9]})
}
pub fn exact_keys(v: &Value, keys: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|o| o.len() == keys.len() && keys.iter().all(|k| o.contains_key(*k)))
}
pub fn valid_snapshot(v: &Value) -> bool {
    if !exact_keys(
        v,
        &[
            "uptime_ms",
            "window_seconds",
            "retained_windows",
            "recent",
            "pools",
            "application_wait_queue_capacity",
            "dropped_samples",
            "saturated",
        ],
    ) || v["window_seconds"] != WINDOW_SECS
        || v["retained_windows"] != 2
        || v["application_wait_queue_capacity"] != 0
        || !number(&v["uptime_ms"])
        || !number(&v["dropped_samples"])
        || !v["saturated"].is_boolean()
    {
        return false;
    }
    let pools = &v["pools"];
    if !exact_keys(
        pools,
        &Pool::ALL.iter().map(|p| p.label()).collect::<Vec<_>>(),
    ) || Pool::ALL.iter().any(|p| {
        !exact_keys(&pools[p.label()], &["active", "capacity"])
            || !number(&pools[p.label()]["active"])
            || pools[p.label()]["capacity"] != p.capacity()
    }) {
        return false;
    }
    let r = &v["recent"];
    if r.is_null() {
        return true;
    }
    if !exact_keys(r, &["counters", "timings_us"])
        || !exact_keys(
            &r["counters"],
            &Counter::ALL.iter().map(|c| c.label()).collect::<Vec<_>>(),
        )
        || Counter::ALL
            .iter()
            .any(|c| !number(&r["counters"][c.label()]))
        || !exact_keys(
            &r["timings_us"],
            &Stage::ALL.iter().map(|s| s.label()).collect::<Vec<_>>(),
        )
    {
        return false;
    }
    for stage in Stage::ALL {
        let t = &r["timings_us"][stage.label()];
        if !exact_keys(t, &["success", "failure"]) {
            return false;
        }
        for outcome in ["success", "failure"] {
            let h = &t[outcome];
            if !exact_keys(
                h,
                &[
                    "count",
                    "bucket_upper_us",
                    "bucket_counts",
                    "p50_upper_us",
                    "p95_upper_us",
                    "overflow",
                ],
            ) {
                return false;
            }
            let Some(b) = h["bucket_counts"].as_array() else {
                return false;
            };
            if b.len() != 10 || b.iter().any(|n| !number(n)) {
                return false;
            }
            let mut values = [0; 10];
            for (i, n) in b.iter().enumerate() {
                values[i] = n.as_u64().unwrap_or(0);
            }
            if *h != histogram(Histogram { buckets: values }) {
                return false;
            }
        }
    }
    true
}
fn number(v: &Value) -> bool {
    v.as_u64().is_some_and(|n| n <= SAFE)
}
pub struct Timer {
    metrics: Arc<Metrics>,
    stage: Stage,
    start: Instant,
    success: bool,
}
impl Timer {
    pub fn success(&mut self) {
        self.success = true;
    }
}
impl Drop for Timer {
    fn drop(&mut self) {
        self.metrics
            .observe(self.stage, self.start.elapsed(), self.success);
    }
}
pub struct Occupancy {
    metrics: Arc<Metrics>,
    pool: Pool,
}
impl Drop for Occupancy {
    fn drop(&mut self) {
        self.metrics.active[self.pool as usize].fetch_sub(1, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retention_and_quantiles_are_bounded() {
        let mut ring = Ring::default();
        ring.current(0).counters[0] = 1;
        ring.current(1).counters[0] = 2;
        assert_eq!(ring.combined(1).counters[0], 3);
        assert_eq!(ring.combined(2).counters[0], 2);
        assert_eq!(ring.combined(3).counters[0], 0);
        let mut h = Histogram::default();
        h.buckets[2] = 10;
        assert_eq!(histogram(h)["p95_upper_us"], 1000);
        h.buckets = [0; 10];
        h.buckets[9] = 1;
        assert!(histogram(h)["p95_upper_us"].is_null());
    }
    #[test]
    fn contention_drops_telemetry_not_work_and_occupancy_drains() {
        let m = Arc::new(Metrics::default());
        let guard = m.occupy(Pool::GatewayWork);
        let lock = m.ring.lock().unwrap();
        m.add(Counter::ClaimsConfirmed, 1);
        let s = m.snapshot();
        assert!(s["recent"].is_null());
        assert_eq!(s["dropped_samples"], 1);
        assert_eq!(s["pools"]["gateway_reserved_work"]["active"], 1);
        drop(lock);
        drop(guard);
        assert_eq!(m.snapshot()["pools"]["gateway_reserved_work"]["active"], 0);
    }
    #[test]
    fn success_and_failure_histograms_stay_separate() {
        let m = Metrics::default();
        m.observe(Stage::Claim, Duration::from_micros(99), true);
        m.observe(Stage::Claim, Duration::from_secs(3), false);
        let s = m.snapshot();
        assert_eq!(
            s["recent"]["timings_us"]["redis_claim"]["success"]["count"],
            1
        );
        assert_eq!(
            s["recent"]["timings_us"]["redis_claim"]["failure"]["overflow"],
            1
        );
    }
}

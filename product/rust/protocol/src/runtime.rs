//! Process-local admission fence. A lease never survives process restart.
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub const LEASE: Duration = Duration::from_millis(1500);
#[derive(Default)]
struct State {
    started: bool,
    closed: bool,
    deadline: Option<Instant>,
    workers: usize,
}
#[derive(Default)]
pub struct Authority {
    state: Mutex<State>,
    drained: Condvar,
    // Duplicate of the supervisor's flock descriptor. Every worker/receipt
    // retains this Arc, so offline recovery cannot acquire ownership early.
    _owner: Option<std::fs::File>,
}
pub struct Permit(Arc<Authority>);
impl Authority {
    pub fn with_owner(owner: std::fs::File) -> Self {
        Self {
            _owner: Some(owner),
            ..Self::default()
        }
    }
    pub fn activate(&self) -> bool {
        let Ok(mut s) = self.state.lock() else {
            return false;
        };
        if s.started || s.closed {
            return false;
        }
        s.started = true;
        s.deadline = Some(Instant::now() + LEASE);
        true
    }
    pub fn renew(&self) -> bool {
        let Ok(mut s) = self.state.lock() else {
            return false;
        };
        if !live(&s) {
            s.closed = true;
            return false;
        }
        s.deadline = Some(Instant::now() + LEASE);
        true
    }
    pub fn ready(&self) -> bool {
        self.state.lock().is_ok_and(|s| live(&s))
    }
    pub fn was_started(&self) -> bool {
        self.state.lock().is_ok_and(|s| s.started)
    }
    pub fn enter(self: &Arc<Self>) -> Option<Permit> {
        let mut s = self.state.lock().ok()?;
        if !live(&s) {
            if s.started {
                s.closed = true;
            }
            return None;
        }
        s.workers += 1;
        Some(Permit(self.clone()))
    }
    pub fn close(&self) {
        if let Ok(mut s) = self.state.lock() {
            s.closed = true;
        }
    }
    /// No timeout is a successful fence. Includes workers that already claimed.
    pub fn drain(&self, timeout: Duration) -> bool {
        self.close();
        let Ok(s) = self.state.lock() else {
            return false;
        };
        self.drained
            .wait_timeout_while(s, timeout, |s| s.workers != 0)
            .is_ok_and(|(s, _)| s.workers == 0)
    }
}
fn live(s: &State) -> bool {
    s.started && !s.closed && s.deadline.is_some_and(|t| Instant::now() < t)
}
impl Permit {
    pub fn ready(&self) -> bool {
        self.0.ready()
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        if let Ok(mut s) = self.0.state.lock() {
            s.workers -= 1;
            if s.workers == 0 {
                self.0.drained.notify_all();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fence_waits_for_actual_worker_and_never_reopens() {
        let a = Arc::new(Authority::default());
        assert!(!a.ready());
        assert!(a.enter().is_none());
        assert!(a.activate());
        let worker = a.enter().unwrap();
        assert!(!a.drain(Duration::ZERO));
        assert!(!worker.ready());
        assert!(a.enter().is_none());
        assert!(!a.activate());
        assert!(!a.renew());
        drop(worker);
        assert!(a.drain(Duration::ZERO));
    }
    #[test]
    fn elapsed_lease_cannot_be_renewed() {
        let a = Authority::default();
        assert!(a.activate());
        a.state.lock().unwrap().deadline = Some(Instant::now());
        assert!(!a.renew());
        assert!(!a.ready());
    }
}

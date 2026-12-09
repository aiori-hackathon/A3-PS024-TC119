//! Bounded, read-only VM observation using the already bundled runtime.
use serde_json::{Value, json};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Default)]
struct Samples {
    previous: Option<(u64, f64)>,
    rollbacks: Vec<Value>,
}
impl Samples {
    fn observe(&mut self, wall: u64, monotonic_ms: f64) {
        if let Some((last_wall, last_mono)) = self.previous
            && wall < last_wall
        {
            self.rollbacks.push(json!({
                "delta_ms":i128::from(wall)-i128::from(last_wall),
                "monotonic_delta_ms":monotonic_ms-last_mono,
                "offset_ms":monotonic_ms
            }));
        }
        self.previous = Some((wall, monotonic_ms));
    }
}
pub fn run(seconds: u64) -> super::Result<bool> {
    if ![60, 300].contains(&seconds) {
        return Err("clock duration refused".into());
    }
    let clocksource = std::fs::read_to_string(
        "/sys/devices/system/clocksource/clocksource0/current_clocksource",
    )?;
    let start = Instant::now();
    let mut samples = Samples::default();
    loop {
        let wall = u64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis())?;
        let elapsed = start.elapsed();
        samples.observe(wall, elapsed.as_secs_f64() * 1000.0);
        if elapsed >= Duration::from_secs(seconds) {
            let passed = samples.rollbacks.is_empty();
            println!(
                "{}",
                json!({"schema":"tf-clock-preflight-1","at_ms":wall,
                "clocksource":clocksource.trim(),"requested_seconds":seconds,
                "span_ms":elapsed.as_secs_f64()*1000.0,"rollbacks":samples.rollbacks,
                "state":if passed {"PASS"} else {"FAIL"},"implementation":"bundled-rust-runtime",
                "scope":"bounded clock observation only; not proof of future clock stability"})
            );
            return Ok(passed);
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rollback_is_recorded_even_when_monotonic_time_advances() {
        let mut s = Samples::default();
        s.observe(1000, 0.0);
        s.observe(1050, 50.0);
        s.observe(990, 55.0);
        assert_eq!(s.rollbacks.len(), 1);
        assert_eq!(s.rollbacks[0]["delta_ms"], -60);
        assert_eq!(s.rollbacks[0]["monotonic_delta_ms"], 5.0);
        assert_eq!(s.rollbacks[0]["offset_ms"], 55.0);
    }
    #[test]
    fn forward_and_equal_samples_do_not_invent_rollbacks() {
        let mut s = Samples::default();
        for (wall, mono) in [(1000, 0.0), (1000, 5.0), (5000, 10.0)] {
            s.observe(wall, mono);
        }
        assert!(s.rollbacks.is_empty());
    }
    #[test]
    fn unsupported_durations_refuse_without_waiting() {
        assert!(run(0).is_err());
        assert!(run(1).is_err());
    }
}

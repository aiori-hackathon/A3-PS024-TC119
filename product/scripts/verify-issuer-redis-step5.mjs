// Step 5 build provenance, Baseline S, and strict S-vs-R benchmark receipt verifier.
// Enforces pre-scoring target freeze, exact raw-sample recomputation, separate NEW vs cached
// denominators, BUSY refusal accounting, nearest-rank quantiles (p99 suppressed < 10000),
// container cgroup + Redis memory scopes, Lane B end-to-end reconciliation, and cleanups.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summary } from './benchmark-stats.mjs';
import { computeStep3SourceHashes, readBinaryHashes, sha256 } from './verify-issuer-redis-step3.mjs';

export const STEP5_BUILD_SCHEMA = 'tf-issuer-redis-step5-build-1';
export const STEP5_MANIFEST_SCHEMA = 'tf-issuer-redis-benchmark-manifest-1';
export const STEP5_BASELINE_SCHEMA = 'tf-issuer-redis-step5-baseline-1';
export const STEP5_REPORT_SCHEMA = 'tf-issuer-redis-step5-1';
export const STEP5_BIN_DIR = 'product/rust/target/step5-storage/release';
export const STEP5_IMAGES = [
  'tokenforge-product-toolchain:rust-1.89.0',
  'tokenforge-product:finals',
  'tokenforge-product-tls:finals',
  'node:24.22.1-bookworm-slim',
  'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe',
];

export const ALLOWED_OUTCOMES = new Set([
  'accepted',
  'busy',
  'refused_invalid',
  'refused_denied',
  'refused_conflict',
  'refused_expired',
  'refused_retired',
  'refused_uncertain',
  'refused_http_other',
  'timeout',
  'transport_uncertain',
  'not_started_capacity',
  'not_started_scheduler_late',
  'retry_mismatch',
  'driver_error',
]);

const repoRootDefault = fileURLToPath(new URL('../../', import.meta.url));
const exact = (obj, keys, label = 'object') => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj), `${label} must be plain object`);
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort(), `${label} keys mismatch`);
};
const isNonNegInt = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isPosNum = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegNum = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isIsoTimestamp = v => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);
const approxEqual = (a, b, tol = 1e-6) => {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= tol;
};

export function assertNoSensitiveData(value, depth = 0) {
  assert.ok(depth <= 20, 'max receipt depth exceeded');
  if (typeof value === 'string') {
    assert.ok(
      !/-----BEGIN [^-]*PRIVATE KEY-----/i.test(value) && value.length <= 2048,
      'unexpected private key or oversized string in Step 5 receipt',
    );
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    assert.ok(
      !/^(?:token_b64url|token_b64|voucher_b64url|voucher_b64|private_key|cookie|admission_principal|authorization|password|secret|requests_json|response_json|responses_b64url|digest|body)$/i.test(k),
      `disallowed field in Step 5 receipt: ${k}`,
    );
    assertNoSensitiveData(v, depth + 1);
  }
}

export async function readStep5BinaryHashes(baseRoot = repoRootDefault) {
  const step5Bins = await readBinaryHashes(baseRoot, STEP5_BIN_DIR, true);
  step5Bins.operator = sha256(await readFile(resolve(baseRoot, `${STEP5_BIN_DIR}/tokenforge-operator`)));
  const untouchedDebug = await readBinaryHashes(baseRoot, 'product/rust/target/debug', false);
  return { step5Bins, untouchedDebug };
}

export function validateStep5BuildReceipt(build, { requireClean = false } = {}) {
  exact(build, [
    'schema',
    'built_at',
    'profile',
    'features',
    'cargo_command',
    'target_dir',
    'toolchain_image',
    'source',
    'step5_binaries',
    'untouched_debug_binaries',
    'source_unchanged',
    'normal_binaries_unchanged',
  ], 'build');
  assert.equal(build.schema, STEP5_BUILD_SCHEMA);
  assert.ok(isIsoTimestamp(build.built_at), 'invalid build.built_at');
  assert.equal(build.profile, 'release');
  assert.deepEqual(build.features, [], 'scored release build must enable zero dev/fault features');
  assert.ok(build.cargo_command.includes('--release'));
  assert.ok(build.cargo_command.includes('--locked'));
  assert.ok(build.cargo_command.includes('--offline'));
  assert.ok(!build.cargo_command.includes('fault-injection'));
  assert.ok(!build.cargo_command.includes('storage-measurement'));
  assert.equal(build.target_dir, STEP5_BIN_DIR);
  assert.match(build.toolchain_image, /^sha256:[a-f0-9]{64}$/);
  assert.equal(build.source_unchanged, true);
  assert.equal(build.normal_binaries_unchanged, true);
  exact(build.source, [
    'commit',
    'dirty',
    'rust_contracts_fixtures_sha256',
    'runtime_scripts_web_control_sha256',
    'product_source_sha256',
  ], 'build.source');
  assert.match(build.source.commit, /^[a-f0-9]{40}$/);
  assert.equal(typeof build.source.dirty, 'boolean');
  if (requireClean) assert.equal(build.source.dirty, false, 'clean source required for frozen Step 5 build');
  for (const f of ['rust_contracts_fixtures_sha256', 'runtime_scripts_web_control_sha256', 'product_source_sha256']) {
    assert.match(build.source[f], /^[a-f0-9]{64}$/);
  }
  exact(build.step5_binaries, ['admin', 'example-app', 'fixture', 'gateway', 'issuer', 'operator'], 'build.step5_binaries');
  exact(build.untouched_debug_binaries, ['admin', 'example-app', 'gateway', 'issuer', 'operator'], 'build.untouched_debug_binaries');
  for (const h of [...Object.values(build.step5_binaries), ...Object.values(build.untouched_debug_binaries)]) {
    assert.match(h, /^[a-f0-9]{64}$/);
  }
  for (const name of ['admin', 'issuer', 'gateway', 'example-app', 'operator']) {
    assert.notEqual(
      build.step5_binaries[name],
      build.untouched_debug_binaries[name],
      `release binary ${name} must stay distinct from untouched debug binary`,
    );
  }
  return build;
}

export function expectedScheduledArrivals(spec) {
  assert.equal(spec.mode, 'scheduled');
  assert.ok(isPosNum(spec.target_rps), `scheduled workload ${spec.id} requires positive target_rps`);
  let count = 0;
  for (let i = 0; i < spec.max_requests; i += 1) {
    const planned = (i * 1000) / spec.target_rps;
    if (spec.offer_ms && planned >= spec.offer_ms) break;
    count += 1;
  }
  return count;
}

export function recomputeWorkloadStats(rawRecords, workloadSpec, wallMs) {
  assert.ok(Array.isArray(rawRecords), 'raw_records must be array');
  assert.ok(isPosNum(wallMs), 'wall_ms must be positive');
  let offered = 0;
  let started = 0;
  let accepted = 0;
  let busyRefusals = 0;
  let protocolRefusals = 0;
  let timeoutsUncertain = 0;
  let notStarted = 0;
  let retryMismatch = 0;
  let driverError = 0;
  let lateCompletions = 0;
  const acceptedMs = [];
  const refusedMs = [];

  for (const rec of rawRecords) {
    exact(rec, ['outcome', 'ms', 'late'], 'raw_record');
    assert.ok(ALLOWED_OUTCOMES.has(rec.outcome), `invalid outcome ${rec.outcome}`);
    assert.equal(typeof rec.late, 'boolean');
    offered += 1;
    if (rec.late) lateCompletions += 1;

    if (rec.outcome.startsWith('not_started_')) {
      assert.equal(rec.ms, null, 'not_started record must have ms=null');
      notStarted += 1;
      continue;
    }

    assert.ok(isNonNegNum(rec.ms), 'started record must have finite non-negative ms');
    started += 1;
    if (rec.outcome === 'accepted') {
      accepted += 1;
      acceptedMs.push(rec.ms);
    } else {
      refusedMs.push(rec.ms);
      if (rec.outcome === 'busy') busyRefusals += 1;
      else if (rec.outcome.startsWith('refused_')) {
        if (rec.outcome === 'refused_uncertain') timeoutsUncertain += 1;
        else protocolRefusals += 1;
      } else if (rec.outcome === 'timeout' || rec.outcome === 'transport_uncertain') {
        timeoutsUncertain += 1;
      } else if (rec.outcome === 'retry_mismatch') {
        retryMismatch += 1;
      } else if (rec.outcome === 'driver_error') {
        driverError += 1;
      }
    }
  }

  const isCached = workloadSpec.kind === 'cached_retry';
  const isNewIssue = workloadSpec.kind === 'new_issue';
  const acceptedNewBatches = isCached ? 0 : accepted;
  const acceptedNewTokens = isNewIssue ? accepted * workloadSpec.batch_size : 0;
  const acceptedCachedRetries = isCached ? accepted : 0;
  const wallSec = wallMs / 1000;

  return {
    offered,
    started,
    accepted_new_batches: acceptedNewBatches,
    accepted_new_tokens: acceptedNewTokens,
    accepted_cached_retries: acceptedCachedRetries,
    busy_refusals: busyRefusals,
    protocol_refusals: protocolRefusals,
    timeouts_uncertain: timeoutsUncertain,
    not_started: notStarted,
    retry_mismatch: retryMismatch,
    driver_error: driverError,
    late_completions: lateCompletions,
    wall_ms: wallMs,
    new_batches_per_sec: acceptedNewBatches / wallSec,
    new_tokens_per_sec: acceptedNewTokens / wallSec,
    cached_retries_per_sec: acceptedCachedRetries / wallSec,
    accepted_latency_ms: summary(acceptedMs),
    refusal_latency_ms: summary(refusedMs),
  };
}

function assertStatsMatch(actual, expected, label) {
  for (const intKey of [
    'offered', 'started', 'accepted_new_batches', 'accepted_new_tokens', 'accepted_cached_retries',
    'busy_refusals', 'protocol_refusals', 'timeouts_uncertain', 'not_started', 'retry_mismatch',
    'driver_error', 'late_completions',
  ]) {
    assert.equal(actual[intKey], expected[intKey], `${label}.${intKey} mismatch`);
  }
  assert.ok(approxEqual(actual.wall_ms, expected.wall_ms, 1e-6), `${label}.wall_ms mismatch`);
  assert.ok(approxEqual(actual.new_batches_per_sec, expected.new_batches_per_sec, 1e-6), `${label}.new_batches_per_sec mismatch`);
  assert.ok(approxEqual(actual.new_tokens_per_sec, expected.new_tokens_per_sec, 1e-6), `${label}.new_tokens_per_sec mismatch`);
  assert.ok(approxEqual(actual.cached_retries_per_sec, expected.cached_retries_per_sec, 1e-6), `${label}.cached_retries_per_sec mismatch`);
  assert.deepEqual(actual.accepted_latency_ms, expected.accepted_latency_ms, `${label}.accepted_latency_ms mismatch`);
  assert.deepEqual(actual.refusal_latency_ms, expected.refusal_latency_ms, `${label}.refusal_latency_ms mismatch`);
  if (actual.accepted_latency_ms.count < 10000) {
    assert.equal(actual.accepted_latency_ms.p99_ms, null, `${label}.p99_ms must stay suppressed < 10000`);
  }
}

function validateCgroupDelta(obj, label) {
  exact(obj, ['host_limits', 'cgroup_before', 'cgroup_after', 'cpu_delta_usec', 'lifetime_peak_memory_bytes'], label);
  exact(obj.host_limits, ['memory_bytes', 'pids_limit', 'nano_cpus', 'cpu_quota', 'cpu_period', 'cgroup_namespace'], `${label}.host_limits`);
  assert.equal(obj.host_limits.memory_bytes, 536870912);
  assert.equal(obj.host_limits.pids_limit, 128);
  assert.equal(obj.host_limits.cgroup_namespace, 'private');
  for (const snap of [obj.cgroup_before, obj.cgroup_after]) {
    exact(snap, ['cpu', 'lifetime_peak_memory_bytes'], `${label}.cgroup`);
    exact(snap.cpu, ['usage_usec', 'user_usec', 'system_usec', 'nr_periods', 'nr_throttled', 'throttled_usec'], `${label}.cgroup.cpu`);
    for (const v of Object.values(snap.cpu)) assert.ok(isNonNegInt(v));
    assert.ok(isNonNegInt(snap.lifetime_peak_memory_bytes));
  }
  assert.equal(obj.cpu_delta_usec, obj.cgroup_after.cpu.usage_usec - obj.cgroup_before.cpu.usage_usec, `${label}.cpu_delta_usec mismatch`);
  assert.ok(obj.cpu_delta_usec >= 0);
  assert.equal(obj.lifetime_peak_memory_bytes, obj.cgroup_after.lifetime_peak_memory_bytes);
}

function validateRedisTelemetry(obj, label) {
  exact(obj, [
    'host_limits', 'cgroup_before', 'cgroup_after', 'cpu_delta_usec', 'lifetime_peak_memory_bytes',
    'info_before', 'info_after', 'dbsize_before', 'dbsize_after',
  ], label);
  validateCgroupDelta({
    host_limits: obj.host_limits,
    cgroup_before: obj.cgroup_before,
    cgroup_after: obj.cgroup_after,
    cpu_delta_usec: obj.cpu_delta_usec,
    lifetime_peak_memory_bytes: obj.lifetime_peak_memory_bytes,
  }, `${label}.cgroup`);
  for (const snap of [obj.info_before, obj.info_after]) {
    exact(snap, ['used_memory_bytes', 'used_memory_peak_bytes', 'used_memory_rss_bytes', 'maxmemory_bytes', 'maxmemory_policy', 'evicted_keys'], `${label}.info`);
    assert.equal(snap.maxmemory_bytes, 33554432);
    assert.equal(snap.maxmemory_policy, 'noeviction');
    assert.equal(snap.evicted_keys, 0, `${label} must record 0 Redis evictions`);
    assert.ok(isNonNegInt(snap.used_memory_bytes));
    assert.ok(isNonNegInt(snap.used_memory_peak_bytes));
    assert.ok(isNonNegInt(snap.used_memory_rss_bytes));
  }
  assert.ok(isNonNegInt(obj.dbsize_before) && isNonNegInt(obj.dbsize_after));
}

function validateLaneAHalf(half, manifest, { allowNullTargetRps = false, baselineSubset = false } = {}) {
  exact(half, [
    'backend', 'profile_label', 'prefix', 'runtime_state', 'prep_ms', 'total_grants_provisioned',
    'warmup', 'workloads', 'telemetry', 'store_settlement', 'identities_unchanged', 'coordinator_status_after', 'cleanup',
  ], 'lane_a_half');
  assert.ok(['sqlite', 'redis'].includes(half.backend));
  assert.equal(half.profile_label, half.backend === 'sqlite' ? 'S' : 'R');
  assert.ok(isNonNegNum(half.prep_ms));
  assert.ok(isNonNegInt(half.total_grants_provisioned));
  assert.ok(half.total_grants_provisioned <= manifest.lane_a.grants_per_rep_upper_bound, 'exceeded grants_per_rep_upper_bound');
  assert.equal(half.identities_unchanged, true);
  assert.equal(half.coordinator_status_after, 'ACTIVE');
  exact(half.cleanup, ['fence', 'removed'], 'half.cleanup');
  assert.equal(half.cleanup.fence, true);
  assert.equal(half.cleanup.removed, true);

  exact(half.warmup, ['register', 'issue_b1', 'issue_b5', 'cached_retry_b1', 'cached_retry_b5', 'pooled_in_scored_workloads'], 'half.warmup');
  assert.equal(half.warmup.pooled_in_scored_workloads, false);
  for (const [wk, expectedCount] of Object.entries(manifest.lane_a.warmup)) {
    exact(half.warmup[wk], ['offered', 'accepted'], `warmup.${wk}`);
    assert.equal(half.warmup[wk].offered, expectedCount);
    assert.equal(half.warmup[wk].accepted, expectedCount);
  }

  const expectedSpecs = baselineSubset
    ? manifest.lane_a.workloads.filter(s => s.concurrency === 1)
    : manifest.lane_a.workloads;
  assert.equal(half.workloads.length, expectedSpecs.length);
  const seenIds = new Set();
  for (const w of half.workloads) {
    exact(w, [
      'id', 'kind', 'method', 'route', 'batch_size', 'concurrency', 'mode',
      'target_rps', 'offer_elapsed_ms', 'drain_elapsed_ms', 'wall_ms',
      'raw_records', 'stats',
    ], `workload.${w?.id}`);
    assert.ok(!seenIds.has(w.id), `duplicate workload ${w.id}`);
    seenIds.add(w.id);
    const spec = expectedSpecs.find(s => s.id === w.id);
    assert.ok(spec, `unexpected workload id ${w.id}`);
    assert.equal(w.kind, spec.kind);
    assert.equal(w.method, spec.method);
    assert.equal(w.route, spec.route);
    assert.equal(w.batch_size, spec.batch_size);
    assert.equal(w.concurrency, spec.concurrency);
    assert.equal(w.mode, spec.mode);
    if (!allowNullTargetRps && spec.mode === 'scheduled') {
      assert.ok(isPosNum(spec.target_rps), `manifest scheduled workload ${spec.id} must lock positive target_rps`);
    }
    assert.equal(w.target_rps, spec.target_rps);
    assert.ok(isNonNegNum(w.offer_elapsed_ms) && isNonNegNum(w.drain_elapsed_ms) && isPosNum(w.wall_ms));
    assert.ok(w.wall_ms + 1 >= w.offer_elapsed_ms, `${w.id}: wall_ms must include offer + drain`);

    const recomputed = recomputeWorkloadStats(w.raw_records, spec, w.wall_ms);
    assertStatsMatch(recomputed, w.stats, `workload.${w.id}.stats`);
    if (w.kind === 'cached_retry') {
      assert.equal(w.stats.offered, spec.fixed_count, `${w.id}: exact fixed_count required`);
      assert.equal(w.stats.accepted_cached_retries, spec.fixed_count, `${w.id}: all cached retries must pass`);
      assert.equal(w.stats.retry_mismatch, 0, `${w.id}: byte-identical retry mismatch`);
      assert.equal(w.stats.accepted_new_batches, 0);
      assert.equal(w.stats.accepted_new_tokens, 0);
    } else {
      assert.equal(w.stats.accepted_cached_retries, 0);
      assert.ok(w.stats.offered > 0 && w.stats.offered <= spec.max_requests, `${w.id}: offered out of bounds`);
      if (spec.mode === 'scheduled') {
        assert.equal(
          w.stats.offered,
          expectedScheduledArrivals(spec),
          `${w.id}: scheduled arrival/result conservation failed`,
        );
      }
      assert.ok(w.stats.accepted_new_batches > 0, `${w.id}: must record real accepted successes`);
      assert.equal(w.stats.timeouts_uncertain, 0, `${w.id}: unexpected uncertain/timeout failure`);
      assert.equal(w.stats.protocol_refusals, 0, `${w.id}: unexpected protocol refusal`);
      assert.equal(w.stats.driver_error, 0, `${w.id}: unexpected driver error`);
    }
  }

  exact(half.telemetry, ['issuer', 'issuer_redis', 'driver'], 'half.telemetry');
  validateCgroupDelta(half.telemetry.issuer, 'telemetry.issuer');
  if (half.backend === 'redis') {
    assert.ok(half.telemetry.issuer_redis !== null, 'redis run must include issuer_redis telemetry');
    validateRedisTelemetry(half.telemetry.issuer_redis, 'telemetry.issuer_redis');
  } else {
    assert.equal(half.telemetry.issuer_redis, null, 'sqlite run must leave issuer_redis null');
  }
  exact(half.telemetry.driver, ['host_limits', 'cpu_user_us', 'cpu_system_us', 'rss_after_bytes'], 'telemetry.driver');
  assert.ok(isNonNegInt(half.telemetry.driver.cpu_user_us) && isNonNegInt(half.telemetry.driver.cpu_system_us) && isNonNegInt(half.telemetry.driver.rss_after_bytes));

  exact(half.store_settlement, ['grants', 'completed_operations', 'reserved_operations', 'allocated_tokens'], 'half.store_settlement');
  assert.equal(half.store_settlement.reserved_operations, 0, 'settled store must have 0 in-flight reserved operations');
  assert.ok(half.store_settlement.grants > 0 && half.store_settlement.grants <= half.total_grants_provisioned);
  assert.ok(half.store_settlement.completed_operations > 0);
}

export function medianOfFive(values) {
  assert.equal(values.length, 5);
  const s = [...values].sort((a, b) => a - b);
  return { min: s[0], median: s[2], max: s[4] };
}

export function recomputePairedSummary(pairs, manifest) {
  const out = {};
  for (const spec of manifest.lane_a.workloads) {
    const sP50 = pairs.map(p => p.halves.find(h => h.backend === 'sqlite').workloads.find(w => w.id === spec.id).stats.accepted_latency_ms.p50_ms);
    const rP50 = pairs.map(p => p.halves.find(h => h.backend === 'redis').workloads.find(w => w.id === spec.id).stats.accepted_latency_ms.p50_ms);
    const sP95 = pairs.map(p => p.halves.find(h => h.backend === 'sqlite').workloads.find(w => w.id === spec.id).stats.accepted_latency_ms.p95_ms);
    const rP95 = pairs.map(p => p.halves.find(h => h.backend === 'redis').workloads.find(w => w.id === spec.id).stats.accepted_latency_ms.p95_ms);
    const isCached = spec.kind === 'cached_retry';
    const tpKey = isCached ? 'cached_retries_per_sec' : 'new_batches_per_sec';
    const sTp = pairs.map(p => p.halves.find(h => h.backend === 'sqlite').workloads.find(w => w.id === spec.id).stats[tpKey]);
    const rTp = pairs.map(p => p.halves.find(h => h.backend === 'redis').workloads.find(w => w.id === spec.id).stats[tpKey]);
    const sBusy = pairs.map(p => p.halves.find(h => h.backend === 'sqlite').workloads.find(w => w.id === spec.id).stats.busy_refusals);
    const rBusy = pairs.map(p => p.halves.find(h => h.backend === 'redis').workloads.find(w => w.id === spec.id).stats.busy_refusals);
    const p50RatiosSOverR = pairs.map((_, i) => sP50[i] / rP50[i]);
    const tpRatiosROverS = pairs.map((_, i) => rTp[i] / sTp[i]);
    out[spec.id] = {
      kind: spec.kind,
      batch_size: spec.batch_size,
      concurrency: spec.concurrency,
      sqlite_pair_p50_ms: sP50,
      redis_pair_p50_ms: rP50,
      sqlite_pair_p95_ms: sP95,
      redis_pair_p95_ms: rP95,
      sqlite_pair_throughput: sTp,
      redis_pair_throughput: rTp,
      sqlite_pair_busy: sBusy,
      redis_pair_busy: rBusy,
      paired_p50_ratio_s_over_r: { ...medianOfFive(p50RatiosSOverR), direction: '>1 means Redis lower latency at p50; individual pair ratios not averaged across percentiles' },
      paired_throughput_ratio_r_over_s: { ...medianOfFive(tpRatiosROverS), direction: '>1 means Redis higher throughput; S-vs-R throughput over complete drained wall time' },
    };
  }
  return out;
}

export function evaluateAdoptionCriteria(pairedSummary, laneBSlices, manifest) {
  const c = manifest.adoption_target.criteria;
  assert.ok(c && typeof c === 'object', 'frozen adoption_target.criteria required');
  const regC1 = pairedSummary.register_c1;
  const issueB5C1 = pairedSummary.issue_b5_c1;
  const issueB5C5 = pairedSummary.issue_b5_c5;

  const sRegMed = medianOfFive(regC1.sqlite_pair_p50_ms).median;
  const rRegMed = medianOfFive(regC1.redis_pair_p50_ms).median;
  const regAbsSaveMs = sRegMed - rRegMed;
  const regP50Speedup = regC1.paired_p50_ratio_s_over_r.median;

  const sB5Med = medianOfFive(issueB5C1.sqlite_pair_p50_ms).median;
  const rB5Med = medianOfFive(issueB5C1.redis_pair_p50_ms).median;
  const b5AbsSaveMs = sB5Med - rB5Med;
  const b5RelGainPct = ((sB5Med - rB5Med) / sB5Med) * 100;

  const rB5TpMed = medianOfFive(issueB5C1.redis_pair_throughput).median;
  const sB5TpMed = medianOfFive(issueB5C1.sqlite_pair_throughput).median;
  const tpGainPct = ((rB5TpMed - sB5TpMed) / sB5TpMed) * 100;

  const rC5BusyTotal = issueB5C5.redis_pair_busy.reduce((a, b) => a + b, 0);
  const sC5BusyTotal = issueB5C5.sqlite_pair_busy.reduce((a, b) => a + b, 0);
  const rP95Med = medianOfFive(issueB5C1.redis_pair_p95_ms).median;
  const sP95Med = medianOfFive(issueB5C1.sqlite_pair_p95_ms).median;

  const registerGateMet = regAbsSaveMs >= c.min_register_c1_p50_abs_reduction_ms && regP50Speedup >= c.min_register_c1_p50_ratio_s_over_r;
  const issueB5LatencyGateMet = b5AbsSaveMs >= c.min_issue_b5_c1_p50_abs_reduction_ms && b5RelGainPct >= c.min_issue_b5_c1_p50_rel_reduction_pct;
  const issueB5ThroughputGateMet = tpGainPct >= c.min_issue_b5_c1_throughput_gain_pct;
  const tailNonRegressionMet = rP95Med <= sP95Med * c.max_issue_b5_c1_p95_ratio_r_over_s;
  const busyNonRegressionMet = rC5BusyTotal <= sC5BusyTotal + c.max_extra_busy_refusals_across_5_pairs;
  const laneBAccountingMet = laneBSlices.length === 2 && laneBSlices.every(s => s.state === 'PASS');

  const gates = {
    register_c1_gain: registerGateMet,
    issue_b5_c1_p50_gain: issueB5LatencyGateMet,
    issue_b5_c1_throughput_gain: issueB5ThroughputGateMet,
    issue_b5_c1_p95_non_regression: tailNonRegressionMet,
    issue_b5_c5_busy_non_regression: busyNonRegressionMet,
    lane_b_end_to_end_parity: laneBAccountingMet,
  };
  return {
    target_met: Object.values(gates).every(Boolean),
    gates,
    observed_metrics: {
      register_c1_s_median_of_p50_ms: sRegMed,
      register_c1_r_median_of_p50_ms: rRegMed,
      register_c1_abs_reduction_ms: regAbsSaveMs,
      register_c1_ratio_s_over_r: regP50Speedup,
      issue_b5_c1_s_median_of_p50_ms: sB5Med,
      issue_b5_c1_r_median_of_p50_ms: rB5Med,
      issue_b5_c1_abs_reduction_ms: b5AbsSaveMs,
      issue_b5_c1_rel_reduction_pct: b5RelGainPct,
      issue_b5_c1_throughput_gain_pct: tpGainPct,
      issue_b5_c1_s_median_of_p95_ms: sP95Med,
      issue_b5_c1_r_median_of_p95_ms: rP95Med,
      issue_b5_c5_s_busy_total: sC5BusyTotal,
      issue_b5_c5_r_busy_total: rC5BusyTotal,
    },
  };
}

function validateLaneBSlice(slice, manifest) {
  exact(slice, [
    'backend', 'profile_label', 'state', 'prefix', 'clocks', 'samples', 'rounds',
    'issuer_telemetry', 'issuer_redis_telemetry', 'settled_store',
    'identities_unchanged', 'common_egress', 'summary', 'cleanup', 'elapsed_ms',
  ], `lane_b.${slice?.backend}`);
  assert.ok(['sqlite', 'redis'].includes(slice.backend));
  assert.equal(slice.profile_label, slice.backend === 'sqlite' ? 'S' : 'R');
  assert.equal(slice.state, 'PASS');
  assert.deepEqual(slice.clocks, {
    quota_period_ms: manifest.lane_b.quota_period_ms,
    voucher_ttl_ms: manifest.lane_b.voucher_ttl_ms,
    token_ttl_ms: manifest.lane_b.token_ttl_ms,
    generation_ms: manifest.lane_b.generation_ms,
  });
  assert.equal(slice.samples.length, manifest.lane_b.expected_acquisitions_per_backend);
  assert.equal(slice.rounds.length, manifest.lane_b.rounds);
  assert.equal(slice.identities_unchanged, true);
  assert.equal(slice.common_egress, true);
  assert.deepEqual(slice.cleanup, { fence: true, removed: true });
  assert.ok(isPosNum(slice.elapsed_ms));

  for (let i = 0; i < 3; i += 1) {
    const rd = slice.rounds[i];
    exact(rd, ['round', 'start_ms', 'end_ms', 'before', 'after', 'authority'], 'lane_b.round');
    assert.equal(rd.round, i + 1);
    assert.equal(rd.end_ms - rd.start_ms, 60000);
    if (i > 0) assert.equal(rd.start_ms, slice.rounds[i - 1].end_ms);
    for (const k of ['origin_arrivals', 'origin_served', 'spends']) {
      assert.equal(rd.before[k], i * 5);
      assert.equal(rd.after[k], (i + 1) * 5);
    }
    assert.equal(rd.after.origin_active, 0);
    assert.equal(rd.authority, 'ACTIVE');

    const roundSamples = slice.samples.filter(s => s.round === i + 1);
    assert.deepEqual(roundSamples.map(s => s.client).sort(), manifest.lane_b.principals);
    for (const s of roundSamples) {
      exact(s, ['round', 'client', 'acquisition', 'cached_retry', 'control_delivered'], 'lane_b.sample');
      assert.equal(s.acquisition.accepted, true);
      assert.equal(s.acquisition.count, 5);
      assert.ok(isPosNum(s.acquisition.duration_ms));
      exact(s.cached_retry, ['accepted', 'status', 'identical_response', 'duration_ms'], 'lane_b.cached_retry');
      assert.equal(s.cached_retry.accepted, true);
      assert.equal(s.cached_retry.status, 200);
      assert.equal(s.cached_retry.identical_response, true);
      assert.ok(isPosNum(s.cached_retry.duration_ms));
      assert.equal(s.control_delivered, true);
    }
  }

  validateCgroupDelta(slice.issuer_telemetry, `lane_b.${slice.backend}.issuer_telemetry`);
  if (slice.backend === 'redis') {
    assert.ok(slice.issuer_redis_telemetry !== null);
    validateRedisTelemetry(slice.issuer_redis_telemetry, `lane_b.${slice.backend}.issuer_redis_telemetry`);
    exact(slice.settled_store, ['backend', 'grants', 'allocated_tokens', 'completed_operations', 'reserved_operations'], 'lane_b.settled_store.redis');
    assert.equal(slice.settled_store.backend, 'redis');
  } else {
    assert.equal(slice.issuer_redis_telemetry, null);
    exact(slice.settled_store, [
      'backend', 'journal_mode', 'writer_synchronous_policy', 'writer_policy_evidence',
      'grants', 'allocated_tokens', 'grant_tokens', 'completed_operations', 'reserved_operations',
      'allocation_rows', 'generation_rows',
    ], 'lane_b.settled_store.sqlite');
    assert.equal(slice.settled_store.backend, 'sqlite');
    assert.equal(slice.settled_store.journal_mode, 'wal');
    assert.equal(slice.settled_store.writer_synchronous_policy, 'FULL (2)');
    assert.equal(slice.settled_store.writer_policy_evidence, 'frozen-source-storage-rs-enforced');
    assert.equal(slice.settled_store.grant_tokens, 75);
    assert.equal(slice.settled_store.allocation_rows, 15);
    assert.equal(slice.settled_store.generation_rows, 1);
  }
  assert.equal(slice.settled_store.grants, 15);
  assert.equal(slice.settled_store.allocated_tokens, 75);
  assert.equal(slice.settled_store.completed_operations, 15);
  assert.equal(slice.settled_store.reserved_operations, 0);

  const expectedSummary = {
    sdk_acquisition: summary(slice.samples.map(s => s.acquisition.duration_ms)),
    cached_retry_http: summary(slice.samples.map(s => s.cached_retry.duration_ms)),
  };
  assert.deepEqual(slice.summary, expectedSummary, `lane_b.${slice.backend}.summary mismatch`);
  assert.equal(slice.summary.sdk_acquisition.p99_ms, null);
}

export function validateStep5BaselineReport(report, manifest) {
  assertNoSensitiveData(report);
  exact(report, [
    'schema', 'at', 'mode', 'state', 'source', 'build', 'images', 'driver_bundle_sha256',
    'machine', 'manifest_sha256', 'half', 'failure', 'cleanup', 'elapsed_ms',
  ], 'baseline_report');
  assert.equal(report.schema, STEP5_BASELINE_SCHEMA);
  assert.equal(report.mode, 'baseline-s-only');
  assert.ok(['PASS', 'FAIL', 'INCONCLUSIVE'].includes(report.state));
  assert.ok(isIsoTimestamp(report.at));
  assert.ok(isNonNegNum(report.elapsed_ms));
  validateStep5BuildReceipt(report.build, { requireClean: report.state === 'PASS' });
  if (report.state === 'PASS') {
    assert.equal(report.source.dirty, false);
    assert.equal(report.source.unchanged_at_finish, true);
    assert.equal(report.source.normal_binaries_unchanged, true);
    assert.equal(report.cleanup.all_removed, true);
    validateLaneAHalf(report.half, manifest, { allowNullTargetRps: true, baselineSubset: true });
    assert.equal(report.half.backend, 'sqlite');
  }
  return report;
}

export function validateStep5Report(report, manifest, { manifestSha256 = null, requirePass = false } = {}) {
  assertNoSensitiveData(report);
  exact(report, [
    'schema', 'at', 'state', 'source', 'build', 'images', 'driver_bundle_sha256',
    'lane_b_bundle_sha256', 'machine', 'manifest', 'manifest_sha256',
    'frozen_before_r', 'durability_comparison', 'lane_a', 'lane_b',
    'adoption_evaluation', 'cleanup', 'elapsed_ms', 'failure',
  ], 'report');

  assert.equal(report.schema, STEP5_REPORT_SCHEMA);
  assert.ok(isIsoTimestamp(report.at));
  assert.ok(['PASS', 'FAIL', 'INCONCLUSIVE'].includes(report.state));
  assert.ok(isNonNegNum(report.elapsed_ms));

  if (manifest) {
    assert.equal(manifest.schema, STEP5_MANIFEST_SCHEMA);
  }

  if (report.state === 'PASS') {
    assert.equal(report.failure, null);
    assert.equal(report.source.dirty, false, 'PASS requires clean committed source');
    assert.equal(report.source.unchanged_at_finish, true);
    assert.equal(report.source.normal_binaries_unchanged, true);
    assert.match(report.source.commit, /^[a-f0-9]{40}$/);
    validateStep5BuildReceipt(report.build, { requireClean: true });
    assert.equal(report.build.source.commit, report.source.commit);
    assert.equal(report.build.source.product_source_sha256, report.source.product_source_sha256);
    assert.equal(Object.keys(report.images).sort().join(','), STEP5_IMAGES.slice().sort().join(','));
    assert.match(report.driver_bundle_sha256, /^[a-f0-9]{64}$/);
    assert.match(report.lane_b_bundle_sha256, /^[a-f0-9]{64}$/);

    // Enforce pre-scoring adoption threshold freeze
    assert.equal(report.frozen_before_r, true, 'pre-scoring adoption target freeze required');
    assert.equal(manifest.adoption_target.status, 'frozen-pre-r');
    assert.equal(manifest.adoption_target.frozen_before_r, true);
    assert.match(manifest.adoption_target.baseline_s_receipt_sha256, /^[a-f0-9]{64}$/);
    if (manifestSha256) assert.equal(report.manifest_sha256, manifestSha256, 'manifest sha256 mismatch');
    assert.deepEqual(report.manifest, manifest, 'report.manifest mismatch with frozen manifest');

    assert.ok(report.elapsed_ms <= manifest.campaign_bounds.max_scored_duration_ms, 'campaign exceeded 45 minute bound');

    exact(report.durability_comparison, ['S', 'R', 'unclaimed'], 'durability_comparison');
    assert.ok(typeof report.durability_comparison.S === 'string' && report.durability_comparison.S.includes('WAL'));
    assert.ok(typeof report.durability_comparison.R === 'string' && report.durability_comparison.R.includes('memory-only'));

    // Lane A
    exact(report.lane_a, ['pairs', 'paired_summary', 'scheduled_admission_max_lag_ms'], 'lane_a');
    assert.equal(report.lane_a.pairs.length, manifest.lane_a.repetitions);
    const seenReps = new Set();
    for (let i = 0; i < manifest.lane_a.repetitions; i += 1) {
      const p = report.lane_a.pairs[i];
      exact(p, ['repetition', 'order', 'halves'], `lane_a.pair.${i}`);
      assert.equal(p.repetition, i + 1);
      assert.ok(!seenReps.has(p.repetition), `duplicate repetition ${p.repetition}`);
      seenReps.add(p.repetition);
      assert.deepEqual(p.order, manifest.lane_a.alternating_orders[i], `wrong alternating order at rep ${i + 1}`);
      assert.equal(p.halves.length, 2);
      assert.equal(p.halves[0].backend, p.order[0]);
      assert.equal(p.halves[1].backend, p.order[1]);
      validateLaneAHalf(p.halves[0], manifest);
      validateLaneAHalf(p.halves[1], manifest);
    }

    const expectedPaired = recomputePairedSummary(report.lane_a.pairs, manifest);
    for (const spec of manifest.lane_a.workloads) {
      const actual = report.lane_a.paired_summary[spec.id];
      const exp = expectedPaired[spec.id];
      assert.ok(actual, `missing paired_summary.${spec.id}`);
      assert.deepEqual(actual.sqlite_pair_p50_ms, exp.sqlite_pair_p50_ms);
      assert.deepEqual(actual.redis_pair_p50_ms, exp.redis_pair_p50_ms);
      assert.deepEqual(actual.sqlite_pair_p95_ms, exp.sqlite_pair_p95_ms);
      assert.deepEqual(actual.redis_pair_p95_ms, exp.redis_pair_p95_ms);
      assert.deepEqual(actual.sqlite_pair_throughput, exp.sqlite_pair_throughput);
      assert.deepEqual(actual.redis_pair_throughput, exp.redis_pair_throughput);
      assert.deepEqual(actual.sqlite_pair_busy, exp.sqlite_pair_busy);
      assert.deepEqual(actual.redis_pair_busy, exp.redis_pair_busy);
      for (const k of ['min', 'median', 'max']) {
        assert.ok(approxEqual(actual.paired_p50_ratio_s_over_r[k], exp.paired_p50_ratio_s_over_r[k], 1e-6));
        assert.ok(approxEqual(actual.paired_throughput_ratio_r_over_s[k], exp.paired_throughput_ratio_r_over_s[k], 1e-6));
      }
    }

    // Lane B
    exact(report.lane_b, ['pooled_with_lane_a', 'slices'], 'lane_b');
    assert.equal(report.lane_b.pooled_with_lane_a, false, 'Lane B must not pool with Lane A');
    assert.equal(report.lane_b.slices.length, 2);
    assert.deepEqual(report.lane_b.slices.map(s => s.backend).sort(), ['redis', 'sqlite']);
    for (const slice of report.lane_b.slices) validateLaneBSlice(slice, manifest);

    // Adoption evaluation
    const expectedAdoption = evaluateAdoptionCriteria(expectedPaired, report.lane_b.slices, manifest);
    exact(report.adoption_evaluation, ['target_met', 'gates', 'observed_metrics'], 'adoption_evaluation');
    assert.equal(report.adoption_evaluation.target_met, expectedAdoption.target_met, 'adoption target_met mismatch');
    assert.deepEqual(report.adoption_evaluation.gates, expectedAdoption.gates, 'adoption gates mismatch');

    // Cleanup
    exact(report.cleanup, ['all_removed', 'owned_leftovers'], 'report.cleanup');
    assert.equal(report.cleanup.all_removed, true);
    for (const [pfx, counts] of Object.entries(report.cleanup.owned_leftovers)) {
      assert.deepEqual(counts, { containers: 0, volumes: 0, networks: 0 }, `leftover Docker objects for ${pfx}`);
    }
  }

  if (requirePass) {
    assert.equal(report.state, 'PASS', `expected PASS, got ${report.state}`);
  }
  return report;
}

export async function verifyStep5ReceiptFiles(reportPath, {
  manifestPath = resolve(repoRootDefault, 'product/contracts/issuer-redis-benchmark-1.json'),
  requirePass = false,
} = {}) {
  const absReport = resolve(reportPath);
  const raw = await readFile(absReport, 'utf8');
  const expectedSha = sha256(Buffer.from(raw, 'utf8'));
  const shaPath = absReport.endsWith('.json')
    ? (existsSync(absReport.replace(/\.json$/, '.sha256')) ? absReport.replace(/\.json$/, '.sha256') : resolve(dirname(absReport), 'report.sha256'))
    : resolve(dirname(absReport), 'report.sha256');
  assert.ok(existsSync(shaPath), `missing checksum file ${shaPath}`);
  assert.equal((await readFile(shaPath, 'utf8')).trim(), expectedSha, 'report SHA-256 mismatch');

  const manifestRaw = await readFile(resolve(manifestPath), 'utf8');
  const manifestSha256 = sha256(Buffer.from(manifestRaw, 'utf8'));
  const manifest = JSON.parse(manifestRaw);
  const report = JSON.parse(raw);

  if (report.schema === STEP5_BASELINE_SCHEMA) {
    validateStep5BaselineReport(report, manifest);
    if (requirePass) assert.equal(report.state, 'PASS');
  } else {
    validateStep5Report(report, manifest, { manifestSha256, requirePass });
  }
  return { report, sha256: expectedSha, manifest };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/verify-issuer-redis-step5.mjs')) {
  const args = process.argv.slice(2);
  const requirePass = args.includes('--require-pass');
  const positional = args.filter(a => a !== '--require-pass');
  assert.equal(positional.length, 1, 'Usage: node product/scripts/verify-issuer-redis-step5.mjs REPORT_PATH [--require-pass]');
  const { report, sha256: digest } = await verifyStep5ReceiptFiles(positional[0], { requirePass });
  console.log(JSON.stringify({
    verified: true,
    schema: report.schema,
    state: report.state,
    target_met: report.adoption_evaluation?.target_met ?? null,
    sha256: digest,
    scope: 'offline receipt integrity, recomputation, and frozen-manifest enforcement; not third-party attestation',
  }));
}

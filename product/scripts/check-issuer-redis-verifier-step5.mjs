// Offline negative/regression tests for Step 5 benchmark receipt verifier.
// NOTE: `syntheticStep5Report()` builds purely synthetic verifier-test fixtures matching schema shapes;
// it is NOT runtime, storage, or benchmark evidence.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summary } from './benchmark-stats.mjs';
import { sha256 } from './verify-issuer-redis-step3.mjs';
import {
  STEP5_BIN_DIR,
  STEP5_BUILD_SCHEMA,
  STEP5_IMAGES,
  STEP5_REPORT_SCHEMA,
  evaluateAdoptionCriteria,
  expectedScheduledArrivals,
  recomputePairedSummary,
  recomputeWorkloadStats,
  validateStep5BuildReceipt,
  validateStep5Report,
  verifyStep5ReceiptFiles,
} from './verify-issuer-redis-step5.mjs';
import { executeClosedLoopWorkload, executeScheduledWorkload } from './step5-lane-a-driver.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const baseManifest = JSON.parse(await readFile(resolve(repoRoot, 'product/contracts/issuer-redis-benchmark-1.json'), 'utf8'));

let checks = 0;
const check = (name, ok) => {
  assert.ok(ok, name);
  checks += 1;
};

function syntheticFrozenManifest() {
  const m = structuredClone(baseManifest);
  for (const w of m.lane_a.workloads) {
    if (w.mode === 'scheduled') {
      w.target_rps = w.batch_size === 5 ? 30 : 80;
    }
  }
  m.adoption_target.status = 'frozen-pre-r';
  m.adoption_target.frozen_before_r = true;
  m.adoption_target.baseline_s_receipt_sha256 = 'a'.repeat(64);
  m.adoption_target.criteria = {
    min_register_c1_p50_abs_reduction_ms: 1.0,
    min_register_c1_p50_ratio_s_over_r: 1.5,
    min_issue_b5_c1_p50_abs_reduction_ms: 2.0,
    min_issue_b5_c1_p50_rel_reduction_pct: 15,
    min_issue_b5_c1_throughput_gain_pct: 15,
    max_issue_b5_c1_p95_ratio_r_over_s: 1.05,
    max_extra_busy_refusals_across_5_pairs: 10,
  };
  return m;
}

function syntheticCgroup(usageBase, usageDelta, peak) {
  return {
    host_limits: {
      memory_bytes: 536870912,
      pids_limit: 128,
      nano_cpus: 0,
      cpu_quota: 0,
      cpu_period: 100000,
      cgroup_namespace: 'private',
    },
    cgroup_before: {
      cpu: { usage_usec: usageBase, user_usec: usageBase - 10, system_usec: 10, nr_periods: 0, nr_throttled: 0, throttled_usec: 0 },
      lifetime_peak_memory_bytes: peak - 1024,
    },
    cgroup_after: {
      cpu: { usage_usec: usageBase + usageDelta, user_usec: usageBase + usageDelta - 20, system_usec: 20, nr_periods: 0, nr_throttled: 0, throttled_usec: 0 },
      lifetime_peak_memory_bytes: peak,
    },
    cpu_delta_usec: usageDelta,
    lifetime_peak_memory_bytes: peak,
  };
}

function syntheticRedisTel() {
  return {
    ...syntheticCgroup(5000, 15000, 18000000),
    info_before: { used_memory_bytes: 1200000, used_memory_peak_bytes: 1300000, used_memory_rss_bytes: 8000000, maxmemory_bytes: 33554432, maxmemory_policy: 'noeviction', evicted_keys: 0 },
    info_after: { used_memory_bytes: 2400000, used_memory_peak_bytes: 2500000, used_memory_rss_bytes: 9000000, maxmemory_bytes: 33554432, maxmemory_policy: 'noeviction', evicted_keys: 0 },
    dbsize_before: 100,
    dbsize_after: 500,
  };
}

function syntheticHalf(backend, manifest, repIndex) {
  const sFactor = backend === 'sqlite' ? 1.0 : 0.7;
  const workloads = manifest.lane_a.workloads.map(spec => {
    const raw_records = [];
    if (spec.kind === 'cached_retry') {
      for (let i = 0; i < spec.fixed_count; i += 1) raw_records.push({ outcome: 'accepted', ms: 0.4 * sFactor + (i % 3) * 0.05, late: false });
    } else if (spec.mode === 'scheduled') {
      const planned = expectedScheduledArrivals(spec);
      for (let i = 0; i < planned; i += 1) {
        raw_records.push({ outcome: i % 5 === 0 ? 'busy' : 'accepted', ms: (i % 5 === 0 ? 0.2 : 10 * sFactor) + (i % 2), late: i === planned - 1 });
      }
    } else {
      for (let i = 0; i < 25; i += 1) {
        raw_records.push({ outcome: 'accepted', ms: 8 * sFactor + (i % 3) * 0.2 + repIndex * 0.01, late: false });
      }
    }
    const wall_ms = spec.kind === 'cached_retry' ? 20 : 1000;
    const stats = recomputeWorkloadStats(raw_records, spec, wall_ms);
    return {
      id: spec.id,
      kind: spec.kind,
      method: spec.method,
      route: spec.route,
      batch_size: spec.batch_size,
      concurrency: spec.concurrency,
      mode: spec.mode,
      target_rps: spec.target_rps,
      offer_elapsed_ms: wall_ms - 5,
      drain_elapsed_ms: 5,
      wall_ms,
      raw_records,
      stats,
    };
  });

  return {
    backend,
    profile_label: backend === 'sqlite' ? 'S' : 'R',
    prefix: `tokenforge-t03-step5-${backend}-${repIndex}`,
    runtime_state: 'PASS',
    prep_ms: 500,
    total_grants_provisioned: 300,
    warmup: {
      register: { offered: 5, accepted: 5 },
      issue_b1: { offered: 5, accepted: 5 },
      issue_b5: { offered: 5, accepted: 5 },
      cached_retry_b1: { offered: 5, accepted: 5 },
      cached_retry_b5: { offered: 5, accepted: 5 },
      pooled_in_scored_workloads: false,
    },
    workloads,
    telemetry: {
      issuer: syntheticCgroup(1000, 20000, 20000000),
      issuer_redis: backend === 'redis' ? syntheticRedisTel() : null,
      driver: { host_limits: {}, cpu_user_us: 1000, cpu_system_us: 500, rss_after_bytes: 50000000 },
    },
    store_settlement: { grants: 200, completed_operations: 180, reserved_operations: 0, allocated_tokens: 400 },
    identities_unchanged: true,
    coordinator_status_after: 'ACTIVE',
    cleanup: { fence: true, removed: true },
  };
}

function syntheticLaneB(backend, manifest) {
  const baseEpoch = 1797170000000;
  const samples = [];
  const rounds = [];
  for (let r = 1; r <= 3; r += 1) {
    rounds.push({
      round: r,
      start_ms: baseEpoch + (r - 1) * 60000,
      end_ms: baseEpoch + r * 60000,
      before: { origin_arrivals: (r - 1) * 5, origin_served: (r - 1) * 5, origin_active: 0, spends: (r - 1) * 5 },
      after: { origin_arrivals: r * 5, origin_served: r * 5, origin_active: 0, spends: r * 5 },
      authority: 'ACTIVE',
    });
    for (const cl of manifest.lane_b.principals) {
      samples.push({
        round: r,
        client: cl,
        acquisition: { accepted: true, count: 5, duration_ms: 80 + r },
        cached_retry: { accepted: true, status: 200, identical_response: true, duration_ms: 8 + r },
        control_delivered: true,
      });
    }
  }
  return {
    backend,
    profile_label: backend === 'sqlite' ? 'S' : 'R',
    state: 'PASS',
    prefix: `tokenforge-t04-laneb-${backend}`,
    clocks: { quota_period_ms: 60000, voucher_ttl_ms: 30000, token_ttl_ms: 120000, generation_ms: 3600000 },
    samples,
    rounds,
    issuer_telemetry: syntheticCgroup(1000, 25000, 22000000),
    issuer_redis_telemetry: backend === 'redis' ? syntheticRedisTel() : null,
    settled_store: backend === 'sqlite'
      ? {
        backend: 'sqlite', journal_mode: 'wal', writer_synchronous_policy: 'FULL (2)',
        writer_policy_evidence: 'frozen-source-storage-rs-enforced',
        grants: 15, allocated_tokens: 75, grant_tokens: 75, completed_operations: 15,
        reserved_operations: 0, allocation_rows: 15, generation_rows: 1,
      }
      : { backend: 'redis', grants: 15, allocated_tokens: 75, completed_operations: 15, reserved_operations: 0 },
    identities_unchanged: true,
    common_egress: true,
    summary: {
      sdk_acquisition: summary(samples.map(s => s.acquisition.duration_ms)),
      cached_retry_http: summary(samples.map(s => s.cached_retry.duration_ms)),
    },
    cleanup: { fence: true, removed: true },
    elapsed_ms: 150000,
  };
}

function syntheticStep5Report() {
  const manifest = syntheticFrozenManifest();
  const manifestSha = sha256(Buffer.from(JSON.stringify(manifest), 'utf8'));
  const build = {
    schema: STEP5_BUILD_SCHEMA,
    built_at: '2026-12-14T12:00:00.000Z',
    profile: 'release',
    features: [],
    cargo_command: 'cargo build --release --workspace --bins --example separated-fixture --locked --offline -j 2',
    target_dir: STEP5_BIN_DIR,
    toolchain_image: 'sha256:' + '4'.repeat(64),
    source: {
      commit: 'a'.repeat(40),
      dirty: false,
      rust_contracts_fixtures_sha256: '1'.repeat(64),
      runtime_scripts_web_control_sha256: '2'.repeat(64),
      product_source_sha256: '3'.repeat(64),
    },
    step5_binaries: { admin: 'a'.repeat(64), issuer: 'b'.repeat(64), gateway: 'c'.repeat(64), 'example-app': 'd'.repeat(64), operator: 'e'.repeat(64), fixture: 'f'.repeat(64) },
    untouched_debug_binaries: { admin: '0'.repeat(64), issuer: '1'.repeat(64), gateway: '2'.repeat(64), 'example-app': '3'.repeat(64), operator: '4'.repeat(64) },
    source_unchanged: true,
    normal_binaries_unchanged: true,
  };

  const pairs = manifest.lane_a.alternating_orders.map((order, idx) => ({
    repetition: idx + 1,
    order,
    halves: [syntheticHalf(order[0], manifest, idx), syntheticHalf(order[1], manifest, idx)],
  }));
  const paired_summary = recomputePairedSummary(pairs, manifest);
  const slices = [syntheticLaneB('sqlite', manifest), syntheticLaneB('redis', manifest)];
  const adoption_evaluation = evaluateAdoptionCriteria(paired_summary, slices, manifest);

  return {
    manifest,
    manifestSha,
    report: {
      schema: STEP5_REPORT_SCHEMA,
      at: '2026-12-14T12:20:00.000Z',
      state: 'PASS',
      source: { ...build.source, unchanged_at_finish: true, normal_binaries_unchanged: true },
      build,
      images: Object.fromEntries(STEP5_IMAGES.map((ref, i) => [ref, `sha256:${String(i).repeat(64)}`])),
      driver_bundle_sha256: '7'.repeat(64),
      lane_b_bundle_sha256: '8'.repeat(64),
      machine: { docker_os: 'linux' },
      manifest,
      manifest_sha256: manifestSha,
      frozen_before_r: true,
      durability_comparison: { S: manifest.profiles.S.durability_contract, R: manifest.profiles.R.durability_contract, unclaimed: 'bound laptop' },
      lane_a: { pairs, paired_summary, scheduled_admission_max_lag_ms: 250 },
      lane_b: { pooled_with_lane_a: false, slices },
      adoption_evaluation,
      cleanup: { all_removed: true, owned_leftovers: { 'tokenforge-t03-a': { containers: 0, volumes: 0, networks: 0 } } },
      elapsed_ms: 600000,
      failure: null,
    },
  };
}

// 1. Valid baseline build & report accept cleanly
{
  const { manifest, manifestSha, report } = syntheticStep5Report();
  validateStep5BuildReceipt(report.build, { requireClean: true });
  validateStep5Report(report, manifest, { manifestSha256: manifestSha, requirePass: true });
  check('synthetic baseline PASS verifies strictly', true);
}

// 2. Reject build receipt enabling fault-injection or storage-measurement or dirty source
{
  const { report } = syntheticStep5Report();
  const dirtyBuild = structuredClone(report.build);
  dirtyBuild.source.dirty = true;
  assert.throws(() => validateStep5BuildReceipt(dirtyBuild, { requireClean: true }));
  check('rejects dirty build when requireClean', true);

  const faultBuild = structuredClone(report.build);
  faultBuild.features = ['fault-injection'];
  assert.throws(() => validateStep5BuildReceipt(faultBuild, { requireClean: true }));
  check('rejects fault-injection in Step 5 scored build', true);
}

// 3. Negative mutations on Step 5 report
const negativeMutations = [
  ['rejects un-frozen target claiming PASS', (r, m) => { m.adoption_target.frozen_before_r = false; }],
  ['rejects wrong alternating pair order', r => { r.lane_a.pairs[1].order = ['sqlite', 'redis']; r.lane_a.pairs[1].halves.reverse(); }],
  ['rejects missing repetition (4 pairs instead of 5)', r => { r.lane_a.pairs.pop(); }],
  ['rejects duplicate repetition', r => { r.lane_a.pairs[4].repetition = 4; }],
  ['rejects cached retry counted as new issuance batch', r => {
    const w = r.lane_a.pairs[0].halves[0].workloads.find(x => x.id === 'cached_retry_b5_c1');
    w.stats.accepted_new_batches = 25;
  }],
  ['rejects BUSY refusal counted as accepted success', r => {
    const w = r.lane_a.pairs[0].halves[0].workloads.find(x => x.id === 'issue_b5_c5');
    w.stats.accepted_new_batches += w.stats.busy_refusals;
    w.stats.busy_refusals = 0;
  }],
  ['rejects p99 published below 10000 samples', r => {
    const w = r.lane_a.pairs[0].halves[0].workloads.find(x => x.id === 'issue_b5_c1');
    w.stats.accepted_latency_ms.p99_ms = w.stats.accepted_latency_ms.max_ms;
  }],
  ['rejects omitted late completion vs raw_records', r => {
    const w = r.lane_a.pairs[0].halves[0].workloads.find(x => x.id === 'issue_b5_c5');
    w.stats.late_completions = 0;
  }],
  ['rejects missing scheduled row below planned arrival schedule', (r, m) => {
    const h = r.lane_a.pairs[0].halves[0];
    const spec = m.lane_a.workloads.find(s => s.id === 'issue_b5_c5');
    const w = h.workloads.find(x => x.id === 'issue_b5_c5');
    w.raw_records.pop();
    w.stats = recomputeWorkloadStats(w.raw_records, spec, w.wall_ms);
    r.lane_a.paired_summary = recomputePairedSummary(r.lane_a.pairs, m);
    r.adoption_evaluation = evaluateAdoptionCriteria(r.lane_a.paired_summary, r.lane_b.slices, m);
  }],
  ['rejects Redis run missing issuer_redis telemetry', r => {
    const h = r.lane_a.pairs[0].halves.find(x => x.backend === 'redis');
    h.telemetry.issuer_redis = null;
  }],
  ['rejects Redis run with evicted_keys > 0', r => {
    const h = r.lane_a.pairs[0].halves.find(x => x.backend === 'redis');
    h.telemetry.issuer_redis.info_after.evicted_keys = 1;
  }],
  ['rejects pooling Lane B into Lane A', r => { r.lane_b.pooled_with_lane_a = true; }],
  ['rejects Lane B un-reconciled origin deliveries', r => { r.lane_b.slices[0].rounds[2].after.origin_arrivals = 14; }],
  ['rejects tampered adoption target_met verdict', r => { r.adoption_evaluation.target_met = !r.adoption_evaluation.target_met; }],
  ['rejects sensitive token field in receipt', r => { r.token_b64url = 'secret-value'; }],
  ['rejects leftover owned Docker resources', r => { r.cleanup.owned_leftovers['tokenforge-t03-a'].containers = 1; }],
  ['rejects campaign exceeding 45 minute bound', r => { r.elapsed_ms = 2700001; }],
  ['rejects dirty source on PASS', r => { r.source.dirty = true; }],
];

for (const [label, mutate] of negativeMutations) {
  const { manifest, manifestSha, report } = syntheticStep5Report();
  mutate(report, manifest);
  const effectiveSha = sha256(Buffer.from(JSON.stringify(manifest), 'utf8'));
  assert.throws(
    () => validateStep5Report(report, manifest, { manifestSha256: label.includes('un-frozen') ? manifestSha : effectiveSha, requirePass: true }),
    label,
  );
  check(label, true);
}

// 4. Temp file checksum verification & tamper detection
{
  const dir = await mkdtemp(join(tmpdir(), 'tf-step5-verifier-'));
  try {
    const { manifest, report } = syntheticStep5Report();
    const manifestPath = join(dir, 'manifest.json');
    const manifestRaw = JSON.stringify(manifest, null, 2) + '\n';
    await writeFile(manifestPath, manifestRaw, 'utf8');
    report.manifest = manifest;
    report.manifest_sha256 = sha256(Buffer.from(manifestRaw, 'utf8'));

    const reportPath = join(dir, 'receipt.json');
    const raw = JSON.stringify(report, null, 2) + '\n';
    await writeFile(reportPath, raw, 'utf8');
    await writeFile(join(dir, 'receipt.sha256'), sha256(Buffer.from(raw, 'utf8')) + '\n', 'utf8');

    const res = await verifyStep5ReceiptFiles(reportPath, { manifestPath, requirePass: true });
    assert.equal(res.report.state, 'PASS');
    check('temp file checksum + manifest verification succeeds', true);

    await writeFile(join(dir, 'receipt.sha256'), '0'.repeat(64) + '\n', 'utf8');
    await assert.rejects(() => verifyStep5ReceiptFiles(reportPath, { manifestPath, requirePass: true }));
    check('rejects bad checksum file', true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// 5. Driver drain guard regressions (no Docker required)
{
  const releaseStall = [];
  await assert.rejects(
    () => executeScheduledWorkload({
      spec: { id: 'test_sched', mode: 'scheduled', target_rps: 100, offer_ms: 40, max_requests: 3, concurrency: 2, drain_ms: 20 },
      items: [0, 1, 2],
      execOne: idx => new Promise(resolve => {
        if (idx === 2) releaseStall.push(() => resolve({ outcome: 'accepted', ms: 1 }));
        else resolve({ outcome: 'accepted', ms: 1 });
      }),
    }),
    /incomplete drain in scheduled test_sched/,
  );
  for (const fn of releaseStall) fn();
  check('driver regression: scheduled rejects incomplete drain', true);

  const releaseClosed = [];
  await assert.rejects(
    () => executeClosedLoopWorkload({
      spec: { id: 'test_closed', mode: 'closed_loop', offer_ms: 15, max_requests: 5, concurrency: 1, drain_ms: 20 },
      items: [0, 1, 2, 3, 4],
      httpTimeoutMs: 10,
      execOne: () => new Promise(resolve => {
        releaseClosed.push(() => resolve({ outcome: 'accepted', ms: 1 }));
      }),
    }),
    /incomplete drain in closed_loop test_closed/,
  );
  for (const fn of releaseClosed) fn();
  check('driver regression: closed_loop rejects incomplete drain', true);
}

console.log(JSON.stringify({ verified: true, checks }));

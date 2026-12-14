// Offline negative/regression tests for Step 4 correctness receipt verifier.
// NOTE: `syntheticStep4Report()` builds purely synthetic verifier-test fixtures matching schema shapes;
// it is NOT process, runtime, or performance evidence.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './verify-issuer-redis-step3.mjs';
import {
  ALL_RED_IDS,
  STEP4_BIN_DIR,
  STEP4_BUILD_SCHEMA,
  STEP4_IMAGES,
  STEP4_RECOVERY_BIN_DIR,
  STEP4_RED02_SIGKILL_CHECKPOINTS,
  STEP4_RED12_INTERRUPTIONS,
  STEP4_REPORT_SCHEMA,
  validateStep4BuildReceipt,
  validateStep4Report,
  verifyStep4ReceiptFiles,
} from './verify-issuer-redis-step4.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const step3ReceiptRel = 'product/docs/step3-issuer-redis-acceptance-receipt.json';
const step3Raw = JSON.parse(await readFile(resolve(repoRoot, step3ReceiptRel), 'utf8'));
const step3Sha = (await readFile(resolve(repoRoot, 'product/docs/step3-issuer-redis-acceptance-receipt.sha256'), 'utf8')).trim();
const step3Commit = step3Raw.source.commit;

let checks = 0;
const check = (name, ok) => {
  assert.ok(ok, name);
  checks++;
};

function syntheticStep4Report() {
  const build = {
    schema: STEP4_BUILD_SCHEMA,
    built_at: '2026-12-14T06:00:00.000Z',
    source: {
      commit: 'a'.repeat(40),
      dirty: false,
      rust_contracts_fixtures_sha256: '1'.repeat(64),
      runtime_scripts_web_control_sha256: '2'.repeat(64),
      product_source_sha256: '3'.repeat(64),
    },
    runtime_target_dir: STEP4_BIN_DIR,
    recovery_target_dir: STEP4_RECOVERY_BIN_DIR,
    recovery_features: 'fault-injection',
    toolchain_image: 'sha256:' + '4'.repeat(64),
    step4_runtime_binaries: {
      admin: 'a'.repeat(64),
      issuer: 'b'.repeat(64),
      gateway: 'c'.repeat(64),
      'example-app': 'd'.repeat(64),
      fixture: 'e'.repeat(64),
    },
    step4_recovery_binaries: {
      'step4-fault-worker': 'f'.repeat(64),
      'step4-redis-harness': '0'.repeat(64),
    },
    untouched_debug_binaries: {
      admin: '5'.repeat(64),
      issuer: '6'.repeat(64),
      gateway: '7'.repeat(64),
      'example-app': '8'.repeat(64),
      operator: '9'.repeat(64),
    },
    source_unchanged: true,
    normal_binaries_unchanged: true,
  };
  const images = {};
  STEP4_IMAGES.forEach((ref, i) => {
    images[ref] = i === 0 ? build.toolchain_image : 'sha256:' + String(i + 1).repeat(64);
  });

  const red02Subcases = [];
  for (const batch of [1, 5]) {
    for (const pt of STEP4_RED02_SIGKILL_CHECKPOINTS) {
      const reps = pt === 'before-redis-response-dispatch' ? [1, 2, 3] : [1];
      const postComplete = ['response-committed', 'before-success-headers', 'mid-delivery'].includes(pt);
      for (const rep of reps) {
        red02Subcases.push({
          name: `${pt}-b${batch}-r${rep}`,
          layer: 'process-sigkill-http',
          passed: true,
          observed: {
            batch,
            checkpoint: pt,
            repetition: rep,
            sigkill: true,
            client_prefix_bytes: pt === 'mid-delivery' ? 64 : 0,
            retry_sign_starts: postComplete ? 0 : batch,
            origin_arrivals: batch,
          },
        });
      }
    }
  }
  red02Subcases.push(
    { name: 'expired-during-signing', layer: 'process-http-terminal', passed: true, observed: { status: 410, code: 'EXPIRED', retry_status: 410, faulted: false, origin_arrivals: 0 } },
    { name: 'retired-during-signing', layer: 'process-http-terminal', passed: true, observed: { status: 410, code: 'GENERATION_RETIRED', retry_status: 410, faulted: false, origin_arrivals: 0 } },
    { name: 'pre-dispatch-storage-error-recovers', layer: 'process-http-terminal', passed: true, observed: { status: 503, code: 'DEPENDENCY_UNCERTAIN', retry_status: 200, faulted: false, origin_arrivals: 2 } },
    { name: 'post-commit-storage-error-latches', layer: 'process-http-terminal', passed: true, observed: { status: 503, code: 'DEPENDENCY_UNCERTAIN', retry_status: 503, faulted: true, origin_arrivals: 0 } },
  );

  const matrix = {
    'RED-01': {
      id: 'RED-01',
      status: 'PASS',
      layers: ['private-http-process'],
      subcases: [{
        name: 'private-http-drop-exact-retry-and-409-conflict',
        layer: 'private-http-process',
        passed: true,
        observed: { dropped_before_client_read: true, same_ack: true, grants_count: 1, allocated: 2, changed_status: 409 },
      }],
      summary: 'synthetic verifier fixture RED-01',
    },
    'RED-02': {
      id: 'RED-02',
      status: 'PASS',
      layers: ['process-sigkill-http', 'process-http-terminal'],
      subcases: red02Subcases,
      summary: 'synthetic verifier fixture RED-02',
    },
    'RED-03': {
      id: 'RED-03',
      status: 'PASS',
      layers: ['issuer-http-process'],
      subcases: [{
        name: 'actual-validator-400-403-409-classifications',
        layer: 'issuer-http-process',
        passed: true,
        observed: { status_400: 400, reg_400: 400, status_403: 403, wrong_voucher_403: 403, status_409: 409, original_response_preserved: true, allocated: 1 },
      }],
      summary: 'synthetic verifier fixture RED-03',
    },
    'RED-04': {
      id: 'RED-04',
      status: 'PASS',
      layers: ['step3-reused-receipt'],
      subcases: [{
        name: 'alias-quota-and-independent-principal',
        layer: 'step3-reused-receipt',
        passed: true,
        observed: { commit: step3Commit, a_alias_refused: true, delivered_a: 5, delivered_b: 1, holder_check_state: 'PASS', spends: 7 },
      }],
      summary: 'synthetic verifier fixture RED-04',
    },
    'RED-05': {
      id: 'RED-05',
      status: 'PASS',
      layers: ['component-injected-clock', 'real-wall-clock-http-process'],
      subcases: [
        { name: 'clock-expiry-no-refund-and-rollover-retry-parity', layer: 'component-injected-clock', passed: true, observed: { voucher_expired_refund: 0, crossed_rollover_retry_parity: true } },
        { name: 'real-wall-clock-rollover-old-token-and-epoch2', layer: 'real-wall-clock-http-process', passed: true, observed: { waited_real_ms: 8500, old_token_redeemed_after_rollover: true, epoch2_grant_accepted: true } },
      ],
      summary: 'synthetic verifier fixture RED-05',
    },
    'RED-06': {
      id: 'RED-06',
      status: 'PASS',
      layers: ['docker-15-container-sigkill'],
      subcases: [{
        name: 'abrupt-sigkill-and-continuous-coordinator-reattach',
        layer: 'docker-15-container-sigkill',
        passed: true,
        observed: { sigkill: true, authority_during_outage: 'ACTIVE', issuer_available_during_outage: false, outage_redeemed_e: true, reattached: true, c_acquired_after_reattach: 5, a_refill_still_refused: true },
      }],
      summary: 'synthetic verifier fixture RED-06',
    },
    'RED-07': {
      id: 'RED-07',
      status: 'PASS',
      layers: ['live-redis-component', 'http-process-fault', 'docker-separated-redis-containers', 'step3-reused-receipt'],
      subcases: [
        { name: 'component-eof-structural-and-anchor-write-fail-latches', layer: 'live-redis-component', passed: true, observed: { eof_and_structural_latch: true, anchor_fail_in_memory_latch: true } },
        { name: 'http-storage-error-latches-fault-and-refuses-restart', layer: 'http-process-fault', passed: true, observed: { status: 503, code: 'DEPENDENCY_UNCERTAIN', faulted: true, restart_refused_exit_78: true } },
        { name: 'intact-redis-faulted-retire-and-all-role-locks', layer: 'docker-separated-redis-containers', passed: true, observed: { outcome: 'redis-records-retired', origin_lock_blocked_premature_retire: true, ab_redeemed_during_fault: true } },
        { name: 'lost-redis-history-sealed-reuse-step3', layer: 'step3-reused-receipt', passed: true, observed: { outcome: 'local-anchor-sealed-history-lost', commit: step3Commit } },
      ],
      summary: 'synthetic verifier fixture RED-07',
    },
    'RED-08': {
      id: 'RED-08',
      status: 'PASS',
      layers: ['step3-reused-receipt', 'docker-15-container-coordinator'],
      subcases: [
        { name: 'empty-replacement-redis-reuse-step3', layer: 'step3-reused-receipt', passed: true, observed: { commit: step3Commit, issuer_available_after_swap: false, b_refused: true } },
        { name: 'same-run-id-write-seq-regression-detected-by-coordinator', layer: 'docker-15-container-coordinator', passed: true, observed: { same_run_id_seq_regression_detected: true, prev_write_seq: 16, injected_write_seq: 1, issuer_available: false, authority: 'ACTIVE', valid_token_a_redeemed: true } },
      ],
      summary: 'synthetic verifier fixture RED-08',
    },
    'RED-09': {
      id: 'RED-09',
      status: 'PASS',
      layers: ['docker-separated-offline-cli'],
      subcases: [{
        name: 'dual-loss-history-seal-pre-horizon-param-tamper-and-cross-backend-refusals',
        layer: 'docker-separated-offline-cli',
        passed: true,
        observed: { dual_loss_issuer_startup_exit: 78, anchor_terminal_reason: 'retired-history-lost', sealed_restart_refused_exit: 78, pre_horizon_refused_exit: 78, param_tamper_quota_refused_exit: 78, tamper_preserves_generation: true, sqlite_cross_backend_refused_exit: 78 },
      }],
      summary: 'synthetic verifier fixture RED-09',
    },
    'RED-10': {
      id: 'RED-10',
      status: 'PASS',
      layers: ['live-redis-constant-state', 'live-redis-component-oom', 'real-noeviction-redis-oom-http'],
      subcases: [
        { name: 'max-grants-10000-and-max-generations-256-constants', layer: 'live-redis-constant-state', passed: true, observed: { synthetic_max_grants_constant: 10000, synthetic_max_generations_constant: 256, capacity_refused: true, store_stays_healthy: true } },
        { name: 'component-real-noeviction-redis-oom-latch', layer: 'live-redis-component-oom', passed: true, observed: { evicted_keys: 0, faulted_permanently: true } },
        { name: 'live-http-max-grants-and-real-noeviction-oom', layer: 'real-noeviction-redis-oom-http', passed: true, observed: { max_grants_status: 503, max_grants_code: 'BUSY', oom_status: 503, oom_code: 'DEPENDENCY_UNCERTAIN', redis_meta_faulted_during_oom: false, anchor_terminal_faulted: true, evicted_keys: 0, stays_faulted_after_free: true } },
      ],
      summary: 'synthetic verifier fixture RED-10',
    },
    'RED-11': {
      id: 'RED-11',
      status: 'PASS',
      layers: ['managed-authority-process', 'process-after-retired'],
      subcases: [
        { name: 'authority-drain-waits-on-signing-worker', layer: 'managed-authority-process', passed: true, observed: { drained_waited_on_signing: true, active_work_before_drain: 1, drain_elapsed_ms: 108, http_status: 503 } },
        { name: 'stale-paused-worker-refused-after-retired', layer: 'process-after-retired', passed: true, observed: { stale_resume_after_retired_status: 410, error_code: 'GENERATION_RETIRED', op_state: 'RESERVED', op_has_response: false } },
      ],
      summary: 'synthetic verifier fixture RED-11',
    },
    'RED-12': {
      id: 'RED-12',
      status: 'PASS',
      layers: ['docker-separated-redis-containers'],
      subcases: STEP4_RED12_INTERRUPTIONS.map(name => ({
        name,
        layer: 'docker-separated-redis-containers',
        passed: true,
        observed: name === 'redis-restart'
          ? { gateways: [503, 503], authority: 'CLOSED', closed_read_refused: true, origin_arrivals: 0, fence_complete: false }
          : { gateways: [503, 503], authority: 'CLOSED', closed_read_refused: true, origin_arrivals: 0 },
      })),
      summary: 'synthetic verifier fixture RED-12',
    },
    'RED-13': {
      id: 'RED-13',
      status: 'PASS',
      layers: ['live-redis-component'],
      subcases: [{
        name: 'sqlite-vs-redis-allocation-reserved-parity',
        layer: 'live-redis-component',
        passed: true,
        observed: { parity_verified: true, stages: ['register', 'reserve', 'complete', 'cached-retry', 'reopen'] },
      }],
      summary: 'synthetic verifier fixture RED-13',
    },
    'RED-14': {
      id: 'RED-14',
      status: 'PASS',
      layers: ['live-redis-component', 'process-sigkill-after-phase3'],
      subcases: [
        { name: 'component-phase3-pending-mutation-survives-drop', layer: 'live-redis-component', passed: true, observed: { pending_mutation_blocks_open: true } },
        { name: 'actual-sigkill-after-phase3-pending-mutation', layer: 'process-sigkill-after-phase3', passed: true, observed: { sigkill: true, pending_mutation_exists: true, anchor_terminal_faulted_before_retire: false, restart_refused: true, offline_retire_outcome: 'RedisAndAnchorRetired' } },
      ],
      summary: 'synthetic verifier fixture RED-14',
    },
    'RED-15': {
      id: 'RED-15',
      status: 'PASS',
      layers: ['live-redis-component'],
      subcases: [{
        name: 'deleted-alloc-dangling-indexes-and-mismatched-states',
        layer: 'live-redis-component',
        passed: true,
        observed: { variants_tested: 6, all_refused_and_latched: true },
      }],
      summary: 'synthetic verifier fixture RED-15',
    },
    'RED-16': {
      id: 'RED-16',
      status: 'PASS',
      layers: ['live-redis-fault-injection'],
      subcases: [{
        name: 'split-anchor-create-enable-and-successor',
        layer: 'live-redis-fault-injection',
        passed: true,
        observed: { split_create_refused: true, split_enable_refused: true, split_successor_refused: true },
      }],
      summary: 'synthetic verifier fixture RED-16',
    },
  };
  assert.deepEqual(Object.keys(matrix).sort(), ALL_RED_IDS.slice().sort());

  return {
    schema: STEP4_REPORT_SCHEMA,
    at: '2026-12-14T06:05:00.000Z',
    state: 'PASS',
    source: {
      ...build.source,
      unchanged_at_finish: true,
      normal_binaries_unchanged: true,
      runtime_binaries_dir: STEP4_BIN_DIR,
      recovery_binaries_dir: STEP4_RECOVERY_BIN_DIR,
      runtime_binaries: { ...build.step4_runtime_binaries },
      recovery_binaries: { ...build.step4_recovery_binaries },
      untouched_debug_binaries: { ...build.untouched_debug_binaries },
    },
    build,
    images,
    reused_evidence: {
      step3_acceptance: {
        path: step3ReceiptRel,
        schema: 'tf-issuer-redis-step3-2',
        commit: step3Commit,
        sha256: step3Sha,
        verified: true,
        covers: ['RED-04', 'RED-07-lost', 'RED-08-replacement'],
      },
    },
    matrix,
    diagnostic_attempts: [],
    cleanup: {
      owned_prefixes: {
        p1: { containers: 0, volumes: 0, networks: 0 },
        p2: { containers: 0, volumes: 0, networks: 0 },
        p3: { containers: 0, volumes: 0, networks: 0 },
        p4: { containers: 0, volumes: 0, networks: 0 },
      },
      all_removed: true,
    },
    elapsed_ms: 42000,
    failure: null,
  };
}

// 1. Complete synthetic Step 4 manifest passes both pure validation and disk-bound Step 3 checks
const base = syntheticStep4Report();
validateStep4BuildReceipt(base.build, { requireClean: true });
validateStep4Report(base, { requirePass: true, step3Report: step3Raw, step3RawSha256: step3Sha });
checks += 2;

// 2. Comprehensive negative manifest, contradiction, duplicate, provenance, cleanup, and secret checks
const negativeMutations = [
  // Structural / provenance / secret / cleanup guards
  ['missing RED-16 row', r => { delete r.matrix['RED-16']; }],
  ['non-PASS row status', r => { r.matrix['RED-09'].status = 'INCONCLUSIVE'; }],
  ['dirty tree flagged', r => { r.source.dirty = true; }],
  ['fallback debug binary reused', r => { r.build.step4_runtime_binaries.issuer = r.build.untouched_debug_binaries.issuer; r.source.runtime_binaries.issuer = r.build.untouched_debug_binaries.issuer; }],
  ['leaked owned container', r => { r.cleanup.owned_prefixes.p1.containers = 1; }],
  ['disallowed credential key', r => { r.matrix['RED-10'].subcases[0].observed.token_b64url = 'bad'; }],
  ['mismatched declared row.layers', r => { r.matrix['RED-01'].layers.push('bogus-layer'); }],
  ['zero elapsed_ms on PASS', r => { r.elapsed_ms = 0; }],

  // Prompt #1: delete non-spot-checked RED-02 SIGKILL checkpoint tuple
  ['RED-02 missing sign-completed-b5-r1 tuple', r => {
    r.matrix['RED-02'].subcases = r.matrix['RED-02'].subcases.filter(s => s.name !== 'sign-completed-b5-r1');
  }],
  // Prompt #2: flip sigkill=false; set post-completion retry_sign_starts > 0
  ['RED-02 sigkill=false', r => {
    const s = r.matrix['RED-02'].subcases.find(x => x.name === 'after-redis-reservation-reply-unobserved-b1-r1');
    s.observed.sigkill = false;
  }],
  ['RED-02 post-completion retry_sign_starts > 0', r => {
    const s = r.matrix['RED-02'].subcases.find(x => x.name === 'response-committed-b5-r1');
    s.observed.retry_sign_starts = 1;
  }],
  // Prompt #3: remove or contradict RED-02 terminal subcase
  ['RED-02 terminal status contradiction', r => {
    const s = r.matrix['RED-02'].subcases.find(x => x.name === 'expired-during-signing');
    s.observed.status = 200;
  }],
  ['RED-02 missing pre-dispatch storage error subcase', r => {
    r.matrix['RED-02'].subcases = r.matrix['RED-02'].subcases.filter(s => s.name !== 'pre-dispatch-storage-error-recovers');
  }],
  // Prompt #4: duplicate checkpoint tuple while keeping row subcase length identical (26)
  ['RED-02 duplicate tuple keeping count=26', r => {
    const dup = structuredClone(r.matrix['RED-02'].subcases.find(x => x.name === 'sign-completed-b1-r1'));
    const idx = r.matrix['RED-02'].subcases.findIndex(x => x.name === 'sign-started-b1-r1');
    r.matrix['RED-02'].subcases[idx] = dup;
  }],
  // Prompt #5: replace RED-12 interruption with duplicate + contradict closed authority / refused statuses / origin count
  ['RED-12 duplicate interruption keeping count=4', r => {
    const idx = r.matrix['RED-12'].subcases.findIndex(x => x.name === 'coordinator-pause');
    r.matrix['RED-12'].subcases[idx] = structuredClone(r.matrix['RED-12'].subcases.find(x => x.name === 'gateway-pause'));
  }],
  ['RED-12 non-503 gateway status', r => {
    r.matrix['RED-12'].subcases[0].observed.gateways = [200, 503];
  }],
  ['RED-12 contradictory authority', r => {
    r.matrix['RED-12'].subcases[2].observed.authority = 'ACTIVE';
  }],
  ['RED-12 nonzero origin_arrivals', r => {
    r.matrix['RED-12'].subcases[3].observed.origin_arrivals = 1;
  }],
  // Prompt #6: per-ID critical invariant & variant coverage checks across remaining RED rows
  ['RED-03 wrong_voucher_403 tampered', r => { r.matrix['RED-03'].subcases[0].observed.wrong_voucher_403 = 400; }],
  ['RED-05 zero waited_real_ms', r => { r.matrix['RED-05'].subcases[1].observed.waited_real_ms = 0; }],
  ['RED-06 authority_during_outage contradictory', r => { r.matrix['RED-06'].subcases[0].observed.authority_during_outage = 'CLOSED'; }],
  ['RED-07 origin_lock_blocked_premature_retire false', r => { r.matrix['RED-07'].subcases[2].observed.origin_lock_blocked_premature_retire = false; }],
  ['RED-08 negative injected_write_seq', r => { r.matrix['RED-08'].subcases[1].observed.injected_write_seq = -1; }],
  ['RED-09 tamper_preserves_generation false', r => { r.matrix['RED-09'].subcases[0].observed.tamper_preserves_generation = false; }],
  ['RED-10 negative evicted_keys', r => { r.matrix['RED-10'].subcases[1].observed.evicted_keys = -1; }],
  ['RED-10 anchor_terminal_faulted false', r => { r.matrix['RED-10'].subcases[2].observed.anchor_terminal_faulted = false; }],
  ['RED-11 active_work_before_drain zero', r => { r.matrix['RED-11'].subcases[0].observed.active_work_before_drain = 0; }],
  ['RED-13 missing reopen stage', r => { r.matrix['RED-13'].subcases[0].observed.stages.pop(); }],
  ['RED-14 pending_mutation_exists false', r => { r.matrix['RED-14'].subcases[1].observed.pending_mutation_exists = false; }],
  ['RED-15 missing invariant variant count', r => { r.matrix['RED-15'].subcases[0].observed.variants_tested = 4; }],
  ['RED-16 split_enable_refused false', r => { r.matrix['RED-16'].subcases[0].observed.split_enable_refused = false; }],
  // Prompt #7: reused Step 3 evidence binding
  ['reused Step 3 covers truncated', r => { r.reused_evidence.step3_acceptance.covers = ['RED-04']; }],
  ['reused Step 3 commit mismatch', r => { r.reused_evidence.step3_acceptance.commit = 'b'.repeat(40); }],
  ['reused Step 3 sha256 mismatch', r => { r.reused_evidence.step3_acceptance.sha256 = 'f'.repeat(64); }],
];

for (const [label, mutate] of negativeMutations) {
  const copy = syntheticStep4Report();
  mutate(copy);
  assert.throws(
    () => validateStep4Report(copy, { requirePass: true, step3Report: step3Raw, step3RawSha256: step3Sha }),
    `expected rejection for: ${label}`,
  );
  checks++;
}

// 3. File-level verification against real Step 3 receipt + checksum & Step 3 tamper rejection
const tmp = await mkdtemp(join(tmpdir(), 'tf-step4-verify-'));
try {
  const writeSigned = async (obj, dir = tmp) => {
    const raw = JSON.stringify(obj, null, 2) + '\n';
    const rPath = join(dir, 'step4-receipt.json');
    const sPath = join(dir, 'step4-receipt.sha256');
    await writeFile(rPath, raw);
    await writeFile(sPath, sha256(Buffer.from(raw, 'utf8')) + '\n');
    return { rPath, sPath };
  };

  const { rPath, sPath } = await writeSigned(base);
  check(
    'step4 file checksum + Step 3 disk binding passes',
    (await verifyStep4ReceiptFiles(rPath, { requirePass: true, repoRoot })).state === 'PASS',
  );

  // Tampered reused sha256 on an otherwise well-formed signed Step 4 file must fail against real Step 3 receipt
  const badShaCopy = syntheticStep4Report();
  badShaCopy.reused_evidence.step3_acceptance.sha256 = 'e'.repeat(64);
  const { rPath: badShaPath } = await writeSigned(badShaCopy, tmp);
  await assert.rejects(
    () => verifyStep4ReceiptFiles(badShaPath, { requirePass: true, repoRoot }),
    /sha256 mismatch/,
  );
  checks++;

  await writeSigned(base);
  await writeFile(sPath, '1'.repeat(64) + '\n');
  await assert.rejects(() => verifyStep4ReceiptFiles(rPath, { requirePass: true, repoRoot }), /checksum mismatch/);
  checks++;
} finally {
  await rm(tmp, { recursive: true, force: true });
}

console.log(JSON.stringify({ suite: 'issuer-redis-step4-verifier', checks, passed: true }));

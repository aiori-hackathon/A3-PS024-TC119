// Offline negative/regression tests for Step 4 correctness receipt verifier.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256 } from './verify-issuer-redis-step3.mjs';
import {
  ALL_RED_IDS,
  STEP4_BIN_DIR,
  STEP4_BUILD_SCHEMA,
  STEP4_IMAGES,
  STEP4_RECOVERY_BIN_DIR,
  STEP4_REPORT_SCHEMA,
  validateStep4BuildReceipt,
  validateStep4Report,
  verifyStep4ReceiptFiles,
} from './verify-issuer-redis-step4.mjs';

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

  const matrix = {};
  for (const id of ALL_RED_IDS) {
    matrix[id] = { id, status: 'PASS', layers: ['unit'], subcases: [{ name: 'ok', layer: 'unit', passed: true, observed: { ok: true } }], summary: 'ok' };
  }
  matrix['RED-01'].subcases = [{ name: 'http-drop-retry', layer: 'private-http-process', passed: true, observed: { same_ack: true, grants_count: 1 } }];
  matrix['RED-02'].subcases = [
    ...[1, 2, 3].map(rep => ({ name: `b1-pre-${rep}`, layer: 'process-sigkill-http', passed: true, observed: { batch: 1, checkpoint: 'before-redis-response-dispatch', repetition: rep } })),
    ...[1, 2, 3].map(rep => ({ name: `b5-pre-${rep}`, layer: 'process-sigkill-http', passed: true, observed: { batch: 5, checkpoint: 'before-redis-response-dispatch', repetition: rep } })),
    { name: 'b5-mid-delivery', layer: 'process-sigkill-http', passed: true, observed: { batch: 5, checkpoint: 'mid-delivery', client_prefix_bytes: 64 } },
  ];
  matrix['RED-03'].subcases = [{ name: 'envelopes', layer: 'issuer-http-process', passed: true, observed: { status_400: 400, status_403: 403, status_409: 409 } }];
  matrix['RED-05'].subcases = [
    { name: 'injected', layer: 'component-injected-clock', passed: true, observed: { voucher_expired_refund: 0 } },
    { name: 'real-rollover', layer: 'real-wall-clock-http-process', passed: true, observed: { old_token_redeemed_after_rollover: true } },
  ];
  matrix['RED-06'].subcases = [{ name: 'sigkill-reattach', layer: 'docker-15-container-sigkill', passed: true, observed: { sigkill: true, reattached: true, outage_redeemed_e: true } }];
  matrix['RED-07'].subcases = [
    { name: 'retire-intact', layer: 'docker-separated-redis-containers', passed: true, observed: { outcome: 'redis-records-retired' } },
    { name: 'retire-lost', layer: 'step3-reused-receipt', passed: true, observed: { outcome: 'local-anchor-sealed-history-lost' } },
  ];
  matrix['RED-08'].subcases = [{ name: 'seq-regress', layer: 'docker-15-container-coordinator', passed: true, observed: { same_run_id_seq_regression_detected: true, issuer_available: false } }];
  matrix['RED-09'].subcases = [{ name: 'horizon-and-cross', layer: 'docker-separated-offline-cli', passed: true, observed: { pre_horizon_refused_exit: 78, sqlite_cross_backend_refused_exit: 78 } }];
  matrix['RED-10'].subcases = [
    { name: 'max-grants-10000', layer: 'live-redis-constant-state', passed: true, observed: { synthetic_max_grants_constant: 10000, capacity_refused: true } },
    { name: 'real-oom', layer: 'real-noeviction-redis-oom-http', passed: true, observed: { oom_status: 503, evicted_keys: 0, stays_faulted_after_free: true } },
  ];
  matrix['RED-11'].subcases = [
    { name: 'drain-while-signing', layer: 'managed-authority-process', passed: true, observed: { drained_waited_on_signing: true, http_status: 503 } },
    { name: 'stale-resume', layer: 'process-after-retired', passed: true, observed: { stale_resume_after_retired_status: 410, op_has_response: false } },
  ];
  matrix['RED-12'].subcases = ['gateway-pause', 'redis-restart', 'coordinator-pause', 'host-supervision-loss']
    .map(name => ({ name, layer: 'docker-separated-redis-containers', passed: true, observed: { closed: true } }));
  matrix['RED-13'].subcases = [{ name: 'alloc-parity', layer: 'live-redis-component', passed: true, observed: { parity_verified: true } }];
  matrix['RED-14'].subcases = [{ name: 'sigkill-phase3', layer: 'process-sigkill-after-phase3', passed: true, observed: { sigkill: true, anchor_terminal_faulted_before_retire: false, restart_refused: true } }];
  matrix['RED-15'].subcases = [{ name: 'invariants', layer: 'live-redis-component', passed: true, observed: { variants_tested: 6 } }];
  matrix['RED-16'].subcases = [{ name: 'split-anchors', layer: 'live-redis-fault-injection', passed: true, observed: { split_create_refused: true, split_successor_refused: true } }];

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
        path: 'product/docs/step3-issuer-redis-acceptance-receipt.json',
        schema: 'tf-issuer-redis-step3-2',
        commit: '01408424d2460ef3cf0bb163596ad56177649065',
        sha256: 'c'.repeat(64),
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

// 1. Valid synthetic Step 4 receipt passes
const base = syntheticStep4Report();
validateStep4BuildReceipt(base.build, { requireClean: true });
validateStep4Report(base, { requirePass: true });
checks += 2;

// 2. Partial/missing RED row, INCONCLUSIVE row, dirty tree, or missing repeat rejected
for (const mutate of [
  r => { delete r.matrix['RED-16']; },
  r => { r.matrix['RED-09'].status = 'INCONCLUSIVE'; },
  r => { r.matrix['RED-02'].subcases.shift(); },
  r => { r.source.dirty = true; },
  r => { r.build.step4_runtime_binaries.issuer = r.build.untouched_debug_binaries.issuer; r.source.runtime_binaries.issuer = r.build.untouched_debug_binaries.issuer; },
  r => { r.cleanup.owned_prefixes.p1.containers = 1; },
  r => { r.matrix['RED-10'].subcases.push({ name: 'leak', layer: 'x', passed: true, observed: { token_b64url: 'bad' } }); },
]) {
  const copy = syntheticStep4Report();
  mutate(copy);
  assert.throws(() => validateStep4Report(copy, { requirePass: true }));
  checks++;
}

// 3. Checksum file verify + tamper refusal
const tmp = await mkdtemp(join(tmpdir(), 'tf-step4-verify-'));
try {
  const raw = JSON.stringify(base, null, 2) + '\n';
  const rPath = join(tmp, 'step4-receipt.json');
  const sPath = join(tmp, 'step4-receipt.sha256');
  await writeFile(rPath, raw);
  await writeFile(sPath, sha256(Buffer.from(raw, 'utf8')) + '\n');
  check('step4 file checksum roundtrip passes', (await verifyStep4ReceiptFiles(rPath, { requirePass: true })).state === 'PASS');

  await writeFile(sPath, '1'.repeat(64) + '\n');
  await assert.rejects(() => verifyStep4ReceiptFiles(rPath, { requirePass: true }), /checksum mismatch/);
  checks++;
} finally {
  await rm(tmp, { recursive: true, force: true });
}

console.log(JSON.stringify({ suite: 'issuer-redis-step4-verifier', checks, passed: true }));

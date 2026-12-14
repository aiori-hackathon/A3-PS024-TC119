// Focused Step 4 offline controller & verifier regression checks.
import assert from 'node:assert/strict';
import { FiveClientController } from './five-client-controller.mjs';
import { validateStep4Report } from './verify-demo-flow-step4.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks++; };

function makeCtrl({ faultedOnRestart = false, replayLostOnStop = false } = {}) {
  const policy = {
    service_id: 'svc-1',
    generation_id: '1'.repeat(32),
    quota: 5,
    window_start_ms: Date.now() - 1000,
    window_end_ms: Date.now() + 3600000,
    rolling: { quota_anchor_ms: Date.now() - 1000, quota_period_ms: 60000, voucher_ttl_ms: 30000, token_ttl_ms: 120000 },
  };
  let issuerAvailable = true;
  let authority = 'ACTIVE';
  const runtime = {
    prefix: 'tokenforge-t04-step4unit',
    proxyIp: '172.30.0.2',
    replayLost: false,
    recovered: false,
    seed: { policy, codes: ['c0', 'c1', 'c2', 'c3', 'c4'], alias: 'alias-code' },
    control: async () => ({ state: authority, issuer_available: issuerAvailable }),
    inspect: async () => ({ State: { Running: true } }),
    observeNetwork: async () => ({ origin_arrivals: 1, origin_served: 1, origin_active: 0, spends: 1 }),
    startNetwork: async () => {},
    killIssuer: async () => { issuerAvailable = false; return { before: { issuer_id: 'i1' }, status: { state: 'ACTIVE', issuer_available: false } }; },
    restartIssuer: async () => {
      if (faultedOnRestart) return { status: { state: 'ACTIVE', issuer_available: false, issuer_store_faulted: true }, identity: { issuer_id: 'i2' } };
      issuerAvailable = true;
      return { status: { state: 'ACTIVE', issuer_available: true, issuer_store_faulted: false }, identity: { issuer_id: 'i2' } };
    },
    loseReplayRedis: async () => {
      runtime.replayLost = true;
      authority = 'RETIRED';
      return { before_id: 'r1', before_run_id: 'run1', after_id: 'r2', after_run_id: 'run2', status: { state: 'RETIRED', issuer_available: true }, online_fence_complete: false };
    },
    recoverGeneration: async () => {
      runtime.replayLost = false;
      runtime.recovered = true;
      authority = 'ACTIVE';
      policy.generation_id = '2'.repeat(32);
      return { old_generation_id: '1'.repeat(32), new_generation_id: '2'.repeat(32), candidate_dir: 'candidates/' + '2'.repeat(32), marker_phase: 'ACTIVATED', generation_history: ['1'.repeat(32), '2'.repeat(32)], identity: {} };
    },
    fence: async () => (replayLostOnStop ? { fence_complete: false } : { fence_complete: true }),
    finish: async () => { runtime.cleanup = true; },
    cleanup: false,
    clients: [0, 1, 2, 3, 4].map(() => ({
      call: async op => {
        if (op === 'setup') return { ready: true };
        if (op === 'status') return { available: 1, state: 'usable', pending: false, voucher: { state: 'NONE', authorizedCount: 0, expiresMs: null, expiredTestable: false } };
        if (op === 'path-stats') return { egress_peers: ['172.30.0.2'] };
        if (op === 'test-retired') return { tested: true, has_spent: true, has_unspent: true, has_voucher: true, spent_token: { status: 403, code: 'ACCESS_DENIED', delivered: false }, unspent_token: { status: 400, code: 'INVALID_REQUEST', delivered: false }, old_voucher: { status: 410, code: 'GENERATION_RETIRED', delivered: false } };
        throw Error('unexpected op ' + op);
      },
    })),
  };
  for (const r of ['a', 'b', 'issuer', 'origin', 'redis', 'issuerRedis', 'coordinator']) runtime[r] = { name: 'c-' + r };
  return new FiveClientController({ issuerStorage: 'redis', runtimeFactory: () => runtime });
}

// 1. Healthy kill-issuer -> restart-issuer -> lose-replay-redis -> recover-generation -> test-retired
{
  const ctrl = makeCtrl();
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'kill-issuer' }); await ctrl.job;
  check('kill-issuer enters ISSUER_OUTAGE', ctrl.snapshot().phase === 'ISSUER_OUTAGE');
  ctrl.submit({ action: 'restart-issuer' }); await ctrl.job;
  check('restart-issuer reattaches to RUNNING', ctrl.snapshot().phase === 'RUNNING' && ctrl.snapshot().recovery_state.phase === 'REATTACHED');
  ctrl.submit({ action: 'lose-replay-redis' }); await ctrl.job;
  check('lose-replay-redis enters REPLAY_LOST', ctrl.snapshot().phase === 'REPLAY_LOST' && ctrl.snapshot().recovery_state.replay_loss.online_fence_complete === false);
  ctrl.submit({ action: 'recover-generation' }); await ctrl.job;
  check('recover-generation activates successor', ctrl.snapshot().phase === 'RUNNING' && ctrl.snapshot().recovery_state.recovery.marker_phase === 'ACTIVATED');
  ctrl.submit({ action: 'test-retired', client: 'A' }); await ctrl.job;
  check('test-retired PASS with 410 GENERATION_RETIRED and 0 deltas', ctrl.snapshot().recovery_state.retired_test.state === 'PASS');
  await ctrl.close();
}

// 2. Terminal store fault refuses restart cleanly
{
  const ctrl = makeCtrl({ faultedOnRestart: true });
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'restart-issuer' }); await ctrl.job;
  check('faulted restart sets ISSUER_FAULTED_TERMINAL', ctrl.snapshot().phase === 'ISSUER_FAULTED_TERMINAL' && ctrl.snapshot().last === 'ISSUER_FAULTED_TERMINAL');
  await ctrl.close();
}

// 3. Stop after unrecovered replay loss completes cleanup without forging fence:true
{
  const ctrl = makeCtrl({ replayLostOnStop: true });
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'lose-replay-redis' }); await ctrl.job;
  ctrl.submit({ action: 'stop' }); await ctrl.job;
  const s = ctrl.snapshot();
  check('stop after replay loss cleans up honestly with fence=false', s.phase === 'STOPPED' && s.cleanup.fence === false && s.cleanup.removed === true);
}

// 4. Step 4 verifier positive & negative cases
{
  const modeOk = (backend, role_count) => ({
    backend,
    role_count,
    ui_page_errors: 0,
    ui_horizontal_overflow: 0,
    issuer_outage_and_restart: {
      outage_observed: true,
      token_redeemed_during_outage: true,
      acquisition_refused_during_outage: true,
      reattached: true,
      core_and_store_identities_unchanged: true,
      issuer_container_replaced: true,
    },
    replay_loss_and_recovery: {
      replay_redis_replaced: true,
      authority_closed_on_loss: true,
      online_fence_complete: false,
      old_gen_refused_during_loss: true,
      offline_locks_and_retire_completed: true,
      recovery_marker_phase: 'ACTIVATED',
      service_and_schedule_preserved: true,
      exhausted_principal_stays_exhausted: true,
      unused_principal_succeeds: true,
      retired_tokens_refused: true,
      old_voucher_410_generation_retired: true,
      retired_deltas: { spends: 0, origin_arrivals: 0, origin_served: 0 },
    },
    cleanup: { fence: true, removed: true },
    elapsed_ms: 60000,
  });
  const base = {
    schema: 'tf-demo-flow-step4-1',
    at: '2026-12-14T20:00:00.000Z',
    state: 'PASS',
    source: { commit: 'a'.repeat(40), executable_dirty: false, unchanged_at_finish: true, step5_release_unchanged: true, debug_binaries_unchanged: true },
    build: { schema: DEMO_FLOW_BUILD_SCHEMA, target_dir: DEMO_FLOW_BIN_DIR },
    images: { runtime: 'sha256:1', tls: 'sha256:2', node: 'sha256:3', redis: 'sha256:4' },
    browser: { engine: 'chromium', executable_present: true, headless: true, viewport: '1440x900', human_visual_approval: false },
    fixture_checks: {
      offline_lock_refusal_while_role_alive: true,
      interrupted_staging_reuses_exact_candidate: true,
      repeated_g1_g2_g3_unique_candidate_paths: true,
      issuer_fault_and_history_loss_refuse_restart_and_recovery: true,
      horizon_exhaustion_refuses_recovery: true,
      old_voucher_410_vs_wrong_service_unknown_gen_malformed_400: true,
      controller_step4_unit_checks: true,
    },
    live_r_15: modeOk('redis', 15),
    live_s_14: modeOk('sqlite', 14),
    cleanup: { all_removed: true },
    elapsed_ms: 150000,
    failure: null,
  };
  check('valid Step 4 receipt passes', validateStep4Report(structuredClone(base), { requirePass: true }).state === 'PASS');
  for (const [name, mutate] of [
    ['dirty source rejected', r => { r.source.executable_dirty = true; }],
    ['human_visual_approval true rejected', r => { r.browser.human_visual_approval = true; }],
    ['absent lock evidence rejected', r => { r.fixture_checks.offline_lock_refusal_while_role_alive = false; }],
    ['changed schedule rejected', r => { r.live_r_15.replay_loss_and_recovery.service_and_schedule_preserved = false; }],
    ['retired spend > 0 rejected', r => { r.live_s_14.replay_loss_and_recovery.retired_deltas.spends = 1; }],
    ['unmeasured 410 rejected', r => { r.live_s_14.replay_loss_and_recovery.old_voucher_410_generation_retired = false; }],
    ['secret field rejected', r => { r.live_r_15.voucher_b64url = 'secret'; }],
  ]) {
    const copy = structuredClone(base);
    mutate(copy);
    assert.throws(() => validateStep4Report(copy, { requirePass: true }), name);
    checks++;
  }
}

console.log(JSON.stringify({ suite: 'demo-flow-step4-unit', checks, passed: true }));

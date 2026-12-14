// Focused Step 4 offline controller & verifier regression checks.
import assert from 'node:assert/strict';
import { FiveClientController } from './five-client-controller.mjs';
import { validateStep4Report } from './verify-demo-flow-step4.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks++; };

function makeCtrl({
  faultedOnRestart = false,
  unavailableOnRestart = false,
  statusUnavailableOnRestart = false,
  failRecovery = false,
  replayLostOnStop = false,
  retiredResult = null,
  retiredObserveDelta = { spends: 0, origin_arrivals: 0, origin_served: 0 },
} = {}) {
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
  let retiredCalls = 0;
  const runtime = {
    prefix: 'tokenforge-t04-step4unit',
    proxyIp: '172.30.0.2',
    replayLost: false,
    recovered: false,
    seed: { policy, codes: ['c0', 'c1', 'c2', 'c3', 'c4'], alias: 'alias-code' },
    control: async () => ({ state: authority, issuer_available: issuerAvailable }),
    inspect: async () => ({ State: { Running: true } }),
    observeNetwork: async () => ({
      origin_arrivals: 1 + (retiredCalls > 0 ? retiredObserveDelta.origin_arrivals : 0),
      origin_served: 1 + (retiredCalls > 0 ? retiredObserveDelta.origin_served : 0),
      origin_active: 0,
      spends: 1 + (retiredCalls > 0 ? retiredObserveDelta.spends : 0),
    }),
    startNetwork: async () => {},
    killIssuer: async () => { issuerAvailable = false; return { before: { issuer_id: 'i1' }, status: { state: 'ACTIVE', issuer_available: false } }; },
    restartIssuer: async () => {
      if (faultedOnRestart) return { status: { state: 'ACTIVE', issuer_available: false, issuer_store_faulted: true }, identity: { issuer_id: 'i2' } };
      if (unavailableOnRestart) return { status: { state: 'ACTIVE', issuer_available: false, issuer_store_faulted: false }, identity: { issuer_id: 'i2' } };
      if (statusUnavailableOnRestart) return { refused: true, status: { state: 'UNKNOWN', issuer_available: false, issuer_store_faulted: false, status_unavailable: true }, identity: null };
      issuerAvailable = true;
      return { status: { state: 'ACTIVE', issuer_available: true, issuer_store_faulted: false }, identity: { issuer_id: 'i2' } };
    },
    loseReplayRedis: async () => {
      runtime.replayLost = true;
      authority = 'RETIRED';
      return { before_id: 'r1', before_run_id: 'run1', after_id: 'r2', after_run_id: 'run2', status: { state: 'RETIRED', issuer_available: true }, online_fence_complete: false };
    },
    recoverGeneration: async () => {
      if (failRecovery) throw Error('INJECTED_RECOVERY_FAILURE');
      runtime.replayLost = false;
      runtime.recovered = true;
      authority = 'ACTIVE';
      policy.generation_id = '2'.repeat(32);
      return { old_generation_id: '1'.repeat(32), new_generation_id: '2'.repeat(32), candidate_dir: 'candidates/' + '2'.repeat(32), marker_phase: 'SYNCHRONIZED', generation_history: ['1'.repeat(32), '2'.repeat(32)], identity: {} };
    },
    fence: async () => (replayLostOnStop ? { fence_complete: false } : { fence_complete: true }),
    finish: async () => { runtime.cleanup = true; },
    cleanup: false,
    clients: [0, 1, 2, 3, 4].map(() => ({
      call: async op => {
        if (op === 'setup') return { ready: true };
        if (op === 'status') return { available: 1, state: 'usable', pending: false, voucher: { state: 'NONE', authorizedCount: 0, expiresMs: null, expiredTestable: false } };
        if (op === 'path-stats') return { egress_peers: ['172.30.0.2'] };
        if (op === 'test-retired') {
          retiredCalls++;
          return retiredResult ?? {
            tested: true,
            has_spent: true,
            has_unspent: true,
            has_voucher: true,
            spent_token: { stage: 'redeem', status: 403, code: 'ACCESS_DENIED', delivered: false, refused: true, transport_error: false },
            unspent_token: { stage: 'nonce', status: 403, code: 'ACCESS_DENIED', delivered: false, refused: true, transport_error: false },
            old_voucher: { stage: 'bind_issue', status: 410, code: 'GENERATION_RETIRED', delivered: false, refused: true, transport_error: false },
          };
        }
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
  check('recover-generation activates successor', ctrl.snapshot().phase === 'RUNNING' && ctrl.snapshot().recovery_state.recovery.marker_phase === 'SYNCHRONIZED');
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

// 5. Controller error classification & retired-probe classification tests
{
  // Slow/unavailable restart without confirmed fault stays in ISSUER_OUTAGE (actionable)
  const cUnavail = makeCtrl({ unavailableOnRestart: true });
  cUnavail.submit({ action: 'start' }); await cUnavail.job;
  cUnavail.submit({ action: 'restart-issuer' }); await cUnavail.job;
  check('unconfirmed unavailable restart stays ISSUER_OUTAGE', cUnavail.snapshot().phase === 'ISSUER_OUTAGE' && cUnavail.snapshot().recovery_state.phase === 'ISSUER_UNAVAILABLE' && cUnavail.snapshot().recovery_state.issuer_restart.cause === 'ISSUER_UNAVAILABLE');
  await cUnavail.close();

  // Status-unavailable restart does not fabricate ISSUER_FAULTED_TERMINAL
  const cStatUnavail = makeCtrl({ statusUnavailableOnRestart: true });
  cStatUnavail.submit({ action: 'start' }); await cStatUnavail.job;
  cStatUnavail.submit({ action: 'restart-issuer' }); await cStatUnavail.job;
  check('status-unavailable restart stays ISSUER_OUTAGE', cStatUnavail.snapshot().phase === 'ISSUER_OUTAGE' && cStatUnavail.snapshot().recovery_state.issuer_restart.cause === 'STATUS_UNAVAILABLE');
  await cStatUnavail.close();

  // Failed recovery leaves actionable REPLAY_LOST phase
  const cFailRec = makeCtrl({ failRecovery: true });
  cFailRec.submit({ action: 'start' }); await cFailRec.job;
  cFailRec.submit({ action: 'lose-replay-redis' }); await cFailRec.job;
  cFailRec.submit({ action: 'recover-generation' }); await cFailRec.job.catch(() => {});
  check('failed recovery leaves actionable REPLAY_LOST', cFailRec.snapshot().phase === 'REPLAY_LOST' && cFailRec.snapshot().recovery_state.phase === 'RECOVERY_INCOMPLETE');
  await cFailRec.close();

  // Transport failure on retired probe -> INCONCLUSIVE (never PASS)
  const cTrans = makeCtrl({ retiredResult: { tested: true, has_spent: true, has_unspent: false, has_voucher: false, spent_token: { stage: 'redeem', status: null, code: 'TRANSPORT_UNCERTAIN', delivered: false, refused: false, transport_error: true }, unspent_token: null, old_voucher: null } });
  cTrans.submit({ action: 'start' }); await cTrans.job;
  cTrans.submit({ action: 'test-retired', client: 'A' }); await cTrans.job;
  check('transport error on retired probe is INCONCLUSIVE', cTrans.snapshot().recovery_state.retired_test.state === 'INCONCLUSIVE');
  await cTrans.close();

  // Malformed error body on retired probe -> INCONCLUSIVE
  const cMal = makeCtrl({ retiredResult: { tested: true, has_spent: false, has_unspent: false, has_voucher: true, spent_token: null, unspent_token: null, old_voucher: { stage: 'bind_issue', status: 410, code: 'INVALID_RESPONSE', delivered: false, refused: false, transport_error: false } } });
  cMal.submit({ action: 'start' }); await cMal.job;
  cMal.submit({ action: 'test-retired', client: 'C' }); await cMal.job;
  check('malformed error body on retired probe is INCONCLUSIVE', cMal.snapshot().recovery_state.retired_test.state === 'INCONCLUSIVE');
  await cMal.close();

  // Missing retired material -> NOT_TESTED
  const cMissing = makeCtrl({ retiredResult: { tested: false, reason: 'NO_RETIRED_MATERIAL', has_spent: false, has_unspent: false, has_voucher: false } });
  cMissing.submit({ action: 'start' }); await cMissing.job;
  cMissing.submit({ action: 'test-retired', client: 'B' }); await cMissing.job;
  check('missing retired material is NOT_TESTED', cMissing.snapshot().recovery_state.retired_test.state === 'NOT_TESTED');
  await cMissing.close();

  // Unexpected delivery or positive counter delta -> FAIL
  const cViolation = makeCtrl({ retiredObserveDelta: { spends: 1, origin_arrivals: 0, origin_served: 0 } });
  cViolation.submit({ action: 'start' }); await cViolation.job;
  cViolation.submit({ action: 'test-retired', client: 'A' }); await cViolation.job;
  check('positive spend delta during retired test is FAIL', cViolation.snapshot().recovery_state.retired_test.state === 'FAIL');
  await cViolation.close();
}

// 6. Step 4 follow-up verifier (tf-demo-flow-step4-2) positive & negative cases
{
  const mkId = (gen, issuerId, replayId, replayRun, suffix, backend) => ({
    generation_id: gen,
    service_id: 'svc-1',
    issuer_id: issuerId,
    issuer_redis_id: backend === 'redis' ? 'ir1' : null,
    issuer_redis_run_id: backend === 'redis' ? 'irun1' : null,
    replay_redis_id: replayId,
    replay_redis_run_id: replayRun,
    a_id: 'a' + suffix,
    b_id: 'b' + suffix,
    origin_id: 'o' + suffix,
    coordinator_id: 'c' + suffix,
  });
  const modeV2 = (backend, role_count) => ({
    backend,
    role_count,
    ui_page_errors: 0,
    ui_horizontal_overflow: 0,
    issuer_outage_and_restart: {
      outage_observed: true,
      outage_redeem: { delivered: true, resource_body_verified: true, deltas: { spends: 1, origin_arrivals: 1, origin_served: 1 } },
      outage_acquisition_refusal: { accepted: false, reason: 'DEPENDENCY_UNCERTAIN', retry: 'none', admission_status: 503 },
      reattached: true,
      before_identity: mkId('1'.repeat(32), 'i1', 'r1', 'rr1', '1', backend),
      after_restart_identity: mkId('1'.repeat(32), 'i2', 'r1', 'rr1', '1', backend),
    },
    replay_loss_and_recovery: {
      replay_redis_replaced: true,
      authority_closed_on_loss: true,
      online_fence_complete: false,
      fence_reason: 'replay-guard-lost',
      old_gen_refused_during_loss: true,
      offline_locks_and_retire_completed: true,
      recovery_marker_phase: 'SYNCHRONIZED',
      after_replay_loss_identity: { before_id: 'r1', before_run_id: 'rr1', after_id: 'r2', after_run_id: 'rr2' },
      after_recovery_identity: mkId('2'.repeat(32), 'i3', 'r2', 'rr2', '2', backend),
      schedule_before: { quota_anchor_ms: 1000, quota_period_ms: 60000 },
      schedule_after: { quota_anchor_ms: 1000, quota_period_ms: 60000 },
      exhausted_principal_stays_exhausted: true,
      unused_principal_succeeds: true,
      retired_a_check: {
        state: 'PASS',
        spent_status: 'REFUSED',
        unspent_nonce_status: 'REFUSED',
        old_voucher_status: 'NOT_TESTED',
        spent_token: { stage: 'redeem', status: 403, code: 'ACCESS_DENIED', delivered: false, refused: true, transport_error: false },
        unspent_token: { stage: 'nonce', status: 403, code: 'ACCESS_DENIED', delivered: false, refused: true, transport_error: false },
        old_voucher: null,
        deltas: { spends: 0, origin_arrivals: 0, origin_served: 0 },
      },
      retired_c_check: {
        state: 'PASS',
        spent_status: 'NOT_TESTED',
        unspent_nonce_status: 'NOT_TESTED',
        old_voucher_status: 'REFUSED_410',
        spent_token: null,
        unspent_token: null,
        old_voucher: { stage: 'bind_issue', status: 410, code: 'GENERATION_RETIRED', delivered: false, refused: true, transport_error: false },
        deltas: { spends: 0, origin_arrivals: 0, origin_served: 0 },
      },
    },
    cleanup: { fence: true, removed: true },
    elapsed_ms: 60000,
  });
  const baseV2 = {
    schema: 'tf-demo-flow-step4-2',
    at: '2026-12-14T20:20:00.000Z',
    state: 'PASS',
    source: { commit: 'a'.repeat(40), executable_dirty: false, unchanged_at_finish: true, step5_release_unchanged: true, debug_binaries_unchanged: true },
    build: { schema: DEMO_FLOW_BUILD_SCHEMA, target_dir: DEMO_FLOW_BIN_DIR },
    images: { runtime: 'sha256:1', tls: 'sha256:2', node: 'sha256:3', redis: 'sha256:4' },
    browser: { engine: 'chromium', executable_present: true, headless: true, viewport: '1440x900', human_visual_approval: false },
    fixture_checks: {
      offline_lock_refusal_while_role_alive: true,
      interrupted_staging_reuses_exact_candidate: true,
      interrupted_startup_activation_and_adoption_reuse_exact_candidate: true,
      repeated_g1_g2_g3_unique_candidate_paths: true,
      pending_issuance_resumes_across_issuer_restart_without_extra_quota: true,
      issuer_fault_and_history_loss_refuse_restart_and_recovery: true,
      horizon_exhaustion_refuses_recovery: true,
      canonical_400_semantic_vs_malformed_both_backends: true,
      natural_quota_rollover_after_recovery_restores_allowance: true,
      controller_step4_unit_checks: true,
    },
    live_r_15: modeV2('redis', 15),
    live_s_14: modeV2('sqlite', 14),
    cleanup: { all_removed: true },
    elapsed_ms: 150000,
    failure: null,
  };
  check('valid Step 4 follow-up receipt passes', validateStep4Report(structuredClone(baseV2), { requirePass: true }).state === 'PASS');
  for (const [name, mutate] of [
    ['transport-as-refusal rejected', r => { r.live_r_15.replay_loss_and_recovery.retired_a_check.spent_token = { stage: 'redeem', status: null, code: 'TRANSPORT_UNCERTAIN', delivered: false, refused: false, transport_error: true }; }],
    ['missing retired material rejected', r => { r.live_r_15.replay_loss_and_recovery.retired_a_check.spent_status = 'NOT_TESTED'; r.live_r_15.replay_loss_and_recovery.retired_a_check.spent_token = null; }],
    ['contradictory issuer identity across restart rejected', r => { r.live_r_15.issuer_outage_and_restart.after_restart_identity.issuer_id = 'i1'; }],
    ['contradictory gateway identity across restart rejected', r => { r.live_s_14.issuer_outage_and_restart.after_restart_identity.a_id = 'changed'; }],
    ['false online fence completion rejected', r => { r.live_r_15.replay_loss_and_recovery.online_fence_complete = true; }],
    ['missing pending recovery evidence rejected', r => { r.fixture_checks.pending_issuance_resumes_across_issuer_restart_without_extra_quota = false; }],
  ]) {
    const copy = structuredClone(baseV2);
    mutate(copy);
    assert.throws(() => validateStep4Report(copy, { requirePass: true }), name);
    checks++;
  }
}

console.log(JSON.stringify({ suite: 'demo-flow-step4-unit', checks, passed: true }));

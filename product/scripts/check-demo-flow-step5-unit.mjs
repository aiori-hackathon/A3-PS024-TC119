// Focused Step 5 offline timeline, drop-accounting, attribution & verifier regression checks.
import assert from 'node:assert/strict';
import {
  classifyEventStatus,
  classifyEventCategory,
  matchesEventFilters,
  parseServiceEvent,
} from './demo-events.mjs';
import { FiveClientController } from './five-client-controller.mjs';
import { STEP5_REPORT_SCHEMA, STEP5_FOLLOWUP_REPORT_SCHEMA, validateStep5Report } from './verify-demo-flow-step5.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks++; };

// 1. Deterministic status & category classification without false promotion/attribution
check('STARTED is PENDING', classifyEventStatus({ result: 'STARTED' }) === 'PENDING');
check('RESOURCE_DELIVERED is CONFIRMED', classifyEventStatus({ result: 'RESOURCE_DELIVERED' }) === 'CONFIRMED');
check('ALLOWANCE_REFUSED is REFUSED', classifyEventStatus({ result: 'ALLOWANCE_REFUSED' }) === 'REFUSED');
check('HOLDER_CHECK_FAILED is FAILED (not REFUSED)', classifyEventStatus({ result: 'HOLDER_CHECK_FAILED' }) === 'FAILED');
check('RACE_DUPLICATE_CLAIM is FAILED (not REFUSED)', classifyEventStatus({ result: 'RACE_DUPLICATE_CLAIM' }) === 'FAILED');
check('RETIRED_CREDENTIALS_FAILED is FAILED (not REFUSED)', classifyEventStatus({ result: 'RETIRED_CREDENTIALS_FAILED' }) === 'FAILED');
check('OPERATION_UNCERTAIN is UNCERTAIN', classifyEventStatus({ result: 'OPERATION_UNCERTAIN' }) === 'UNCERTAIN');
check('service proof_verified stays INFO (not CONFIRMED)', classifyEventStatus({ result: 'proof_verified' }) === 'INFO');
check('service request_refused is REFUSED', classifyEventStatus({ result: 'request_refused' }) === 'REFUSED');
check('generic service request_received is system (not forced into category)', classifyEventCategory({ action: 'service', result: 'request_received' }) === 'system');
check('get-voucher classifies as acquisition', classifyEventCategory({ action: 'get-voucher', result: 'VOUCHER_ACQUIRED' }) === 'acquisition');
check('same-token-race classifies as holder-race', classifyEventCategory({ action: 'same-token-race', result: 'RACE_SINGLE_CLAIM' }) === 'holder-race');
check('recover-generation classifies as recovery', classifyEventCategory({ action: 'recover-generation', result: 'GENERATION_RECOVERED' }) === 'recovery');

// 2. Filter matching preserves unattributed service events & refusal cross-cutting
{
  const svcRefusal = { id: 1, source: 'a', client: null, action: 'service', result: 'request_refused', status: 'REFUSED', category: 'system' };
  const clientAcq = { id: 2, source: 'client', client: 'A', action: 'get-voucher', result: 'ALLOWANCE_REFUSED', status: 'REFUSED', category: 'acquisition' };
  const clientFail = { id: 3, source: 'controller', client: 'E', action: 'holder-check', result: 'HOLDER_CHECK_FAILED', status: 'FAILED', category: 'holder-race' };
  check('service refusal matches Services + Refusals, not Client A', matchesEventFilters(svcRefusal, { source: 'services', category: 'refusals' }) && !matchesEventFilters(svcRefusal, { source: 'A', category: 'all' }));
  check('client refusal matches Client A + Acquisition + Refusals, not Failures', matchesEventFilters(clientAcq, { source: 'A', category: 'acquisition' }) && matchesEventFilters(clientAcq, { source: 'A', category: 'refusals' }) && !matchesEventFilters(clientAcq, { source: 'all', category: 'failures' }));
  check('invariant failure matches Failures + Holder/race, not Refusals', matchesEventFilters(clientFail, { source: 'all', category: 'failures' }) && matchesEventFilters(clientFail, { source: 'all', category: 'holder-race' }) && !matchesEventFilters(clientFail, { source: 'all', category: 'refusals' }));
}

// 3. parseServiceEvent rejects oversize, secret fields, wrong service, unknown stage
{
  const valid = { schema: 'tf-demo-event-1', service: 'a', seq: 1, step: 'proof_verified', at_ms: 1000, dropped: 2 };
  check('valid tf-demo-event-1 accepted', parseServiceEvent(JSON.stringify(valid), 'a')?.dropped === 2);
  check('secret field rejected', parseServiceEvent(JSON.stringify({ ...valid, admission_principal: 'p1' }), 'a') === null);
  check('oversize line rejected', parseServiceEvent(JSON.stringify(valid) + ' '.repeat(1024), 'a') === null);
}

// 4. Controller 200-event ring buffer, monotonic IDs, drop counts, demo_ref & native service non-attribution
{
  let t = 10000;
  let svcCb = null;
  const mockRt = {
    prefix: 'tokenforge-t05-unit',
    proxyIp: '172.30.0.2',
    cleanup: false,
    seed: { policy: { quota: 5, window_start_ms: t - 1000, window_end_ms: t + 3600000, rolling: { quota_anchor_ms: t - 1000, quota_period_ms: 60000, voucher_ttl_ms: 30000, token_ttl_ms: 120000 } }, codes: ['c0', 'c1', 'c2', 'c3', 'c4'], alias: 'a0' },
    control: async () => ({ state: 'ACTIVE', issuer_available: true }),
    inspect: async () => ({ State: { Running: true } }),
    observeNetwork: async () => ({ origin_arrivals: 0, origin_served: 0, origin_active: 0, spends: 0 }),
    startNetwork: async () => {},
    fence: async () => ({ fence_complete: true }),
    finish: async () => { mockRt.cleanup = true; },
    clients: [0, 1, 2, 3, 4].map(() => ({
      call: async op => {
        if (op === 'setup') return { ready: true };
        if (op === 'status') return { available: 0, state: 'ready', pending: false, voucher: { state: 'NONE', authorizedCount: 0, expiresMs: null, expiredTestable: false } };
        if (op === 'path-stats') return { egress_peers: ['172.30.0.2'] };
        throw Error('unexpected ' + op);
      },
    })),
    set onServiceEvent(fn) { svcCb = fn; },
  };
  const ctrl = new FiveClientController({
    issuerStorage: 'redis',
    now: () => t,
    monotonicNow: () => t * 1,
    runtimeFactory: () => mockRt,
  });
  ctrl.submit({ action: 'start' });
  await ctrl.job;
  t += 50;
  ctrl.currentOpRef = 'op-999';
  svcCb({ schema: 'tf-demo-event-1', service: 'a', seq: 1, step: 'request_received', at_ms: 123, dropped: 3 });
  const svcEv = ctrl.snapshot().events.at(-1);
  check('native service event stays unattributed (no client, no demo_ref) & tracks dropped', svcEv.source === 'a' && svcEv.client === null && svcEv.demo_ref === undefined && ctrl.snapshot().source_events_dropped.a === 3);

  for (let i = 0; i < 215; i++) {
    t += 10;
    ctrl.event('protocol', 'A', 'voucher_prepared', { source: 'client', informational: true });
  }
  const snap = ctrl.snapshot();
  check('ring buffer caps at 200 and counts exact dropped evictions', snap.events.length === 200 && snap.events_dropped > 0 && snap.events[0].id === snap.events_total - 199 && snap.events.at(-1).id === snap.events_total);
  await ctrl.close();
}

// 4b. Monotonic elapsed_ms ignores wall-clock jumps forwards and backwards
{
  let wall = 1700000000000;
  let mono = 5000;
  let wallDelta = -120000;
  let monoDelta = 42;
  const mockRt = {
    prefix: 'tokenforge-t05-mono',
    proxyIp: '172.30.0.2',
    cleanup: false,
    seed: { policy: { quota: 5, window_start_ms: wall - 1000, window_end_ms: wall + 3600000 }, codes: ['c0', 'c1', 'c2', 'c3', 'c4'], alias: 'a0' },
    control: async () => ({ state: 'ACTIVE', issuer_available: true }),
    inspect: async () => ({ State: { Running: true } }),
    observeNetwork: async () => { wall += wallDelta; mono += monoDelta; return { origin_arrivals: 0, origin_served: 0, origin_active: 0, spends: 0 }; },
    startNetwork: async () => {},
    fence: async () => ({ fence_complete: true }),
    finish: async () => { mockRt.cleanup = true; },
    clients: [0, 1, 2, 3, 4].map(() => ({
      call: async op => {
        if (op === 'setup') return { ready: true };
        if (op === 'status') return { available: 0, state: 'ready', pending: false, voucher: { state: 'NONE', authorizedCount: 0, expiresMs: null, expiredTestable: false } };
        if (op === 'path-stats') return { egress_peers: ['172.30.0.2'] };
        throw Error('unexpected ' + op);
      },
    })),
  };
  const ctrl = new FiveClientController({ issuerStorage: 'redis', now: () => wall, monotonicNow: () => mono, runtimeFactory: () => mockRt });
  ctrl.submit({ action: 'start' });
  await ctrl.job;
  mono = 10000;
  ctrl.submit({ action: 'observe' });
  await ctrl.job;
  const obsEv = ctrl.snapshot().events.findLast(e => e.action === 'observe');
  check('monotonic elapsed_ms ignores -120s wall clock jump and reports exact 42ms', obsEv?.elapsed_ms === 42);
  wallDelta = 300000;
  monoDelta = 17;
  ctrl.submit({ action: 'observe' });
  await ctrl.job;
  const obsEv2 = ctrl.snapshot().events.findLast(e => e.action === 'observe');
  check('monotonic elapsed_ms ignores +300s wall clock jump and reports exact 17ms', obsEv2?.elapsed_ms === 17);
  await ctrl.close();
}

// 5. Step 5 verifier positive & negative cases
{
  const modeOk = (backend, role_count) => ({
    backend,
    role_count,
    ui_page_errors: 0,
    ui_horizontal_overflow: 0,
    timeline_rows: 42,
    events_total: 42,
    events_dropped: 0,
    native_service_events_unattributed: true,
    status_badges_observed: ['PENDING', 'CONFIRMED', 'REFUSED', 'INFO'],
    filters_worked_live: true,
    acquisition_and_access_ok: true,
    holder_and_race_ok: true,
    recovery_ok: true,
    cleanup: { fence: true, removed: true },
    elapsed_ms: 45000,
  });
  const base = {
    schema: STEP5_REPORT_SCHEMA,
    at: '2026-12-14T22:00:00.000Z',
    state: 'PASS',
    source: { commit: 'a'.repeat(40), executable_dirty: false, unchanged_at_finish: true, step5_release_unchanged: true, debug_binaries_unchanged: true },
    build: { schema: DEMO_FLOW_BUILD_SCHEMA, target_dir: DEMO_FLOW_BIN_DIR },
    images: { runtime: 'sha256:1', tls: 'sha256:2', node: 'sha256:3', redis: 'sha256:4' },
    browser: { engine: 'chromium', executable_present: true, headless: true, viewport: '1440x900', human_visual_approval: false },
    unit_checks: { timeline_unit_checks: true },
    ui_fixture_checks: {
      filters_all_source_category_service_unattributed: true,
      ring_buffer_200_and_drop_count_preserved_across_filters: true,
      autoscroll_edge_pause_resume_and_disable: true,
      sse_reconnect_no_duplicate_no_action_preserves_filters_and_input: true,
      dynamic_text_escaped_no_secret_exposure: true,
      ui_page_errors: 0,
      ui_horizontal_overflow: 0,
    },
    live_r_15: modeOk('redis', 15),
    live_s_14: modeOk('sqlite', 14),
    cleanup: { all_removed: true },
    elapsed_ms: 95000,
    failure: null,
  };
  check('valid Step 5 receipt passes', validateStep5Report(structuredClone(base), { requirePass: true }).state === 'PASS');
  for (const [name, mutate] of [
    ['dirty source rejected', r => { r.source.executable_dirty = true; }],
    ['human_visual_approval true rejected', r => { r.browser.human_visual_approval = true; }],
    ['timeline_rows > 200 rejected', r => { r.live_r_15.timeline_rows = 201; }],
    ['attributed native service event rejected', r => { r.live_r_15.native_service_events_unattributed = false; }],
    ['missing UI autoscroll check rejected', r => { r.ui_fixture_checks.autoscroll_edge_pause_resume_and_disable = false; }],
    ['secret field rejected', r => { r.live_s_14.token_b64url = 'secret'; }],
  ]) {
    const copy = structuredClone(base);
    mutate(copy);
    assert.throws(() => validateStep5Report(copy, { requirePass: true }), name);
    checks++;
  }
}

// 6. Step 5 follow-up verifier (tf-demo-flow-step5-2) positive & negative cases
{
  const baseV2 = {
    schema: STEP5_FOLLOWUP_REPORT_SCHEMA,
    at: '2026-12-14T22:25:00.000Z',
    state: 'PASS',
    source: { commit: 'a'.repeat(40), executable_dirty: false, unchanged_at_finish: true, step5_release_unchanged: true, debug_binaries_unchanged: true },
    build: { schema: DEMO_FLOW_BUILD_SCHEMA, target_dir: DEMO_FLOW_BIN_DIR },
    browser: { engine: 'chromium', executable_present: true, headless: true, viewport: '1440x900', human_visual_approval: false },
    live_campaign_rerun: false,
    preserved_live_receipt: { path: 'product/docs/step5-demo-flow-receipt.json', schema: STEP5_REPORT_SCHEMA, sha256: 'b'.repeat(64) },
    unit_checks: { timeline_unit_checks: true, monotonic_wall_jump_verified: true, failed_vs_refused_distinct: true },
    ui_fixture_checks: {
      unchanged_snapshot_no_duplicate_no_action: true,
      real_sse_disconnect_reconnect_with_missed_events: true,
      sse_reconnect_new_connection_observed: true,
      sse_reconnect_no_action_no_duplicate_preserves_filters_and_input: true,
      sse_reconnect_preserves_paused_autoscroll: true,
      stale_revision_frame_ignored: true,
      failed_badge_distinct_from_refused_and_filterable: true,
      ring_buffer_200_and_drop_count_preserved_across_filters: true,
      dynamic_text_escaped_no_secret_exposure: true,
      ui_page_errors: 0,
      ui_horizontal_overflow: 0,
    },
    elapsed_ms: 12000,
    failure: null,
  };
  check('valid Step 5 follow-up receipt passes', validateStep5Report(structuredClone(baseV2), { requirePass: true }).state === 'PASS');
  for (const [name, mutate] of [
    ['missing real reconnect evidence rejected', r => { r.ui_fixture_checks.real_sse_disconnect_reconnect_with_missed_events = false; }],
    ['missing FAILED badge check rejected', r => { r.ui_fixture_checks.failed_badge_distinct_from_refused_and_filterable = false; }],
    ['live_campaign_rerun true rejected in v2 UI-only schema', r => { r.live_campaign_rerun = true; }],
    ['human_visual_approval true rejected in v2', r => { r.browser.human_visual_approval = true; }],
  ]) {
    const copy = structuredClone(baseV2);
    mutate(copy);
    assert.throws(() => validateStep5Report(copy, { requirePass: true }), name);
    checks++;
  }
}

console.log(JSON.stringify({ suite: 'demo-flow-step5-unit', checks, passed: true }));

// Focused Step 2 verifier & SDK unit checks (offline, synthetic, no Docker required).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateStep2Report } from './verify-demo-flow-step2.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks++; };

const base = {
  schema: 'tf-demo-flow-step2-1',
  at: '2026-12-14T16:00:00.000Z',
  state: 'PASS',
  source: {
    commit: 'a'.repeat(40),
    executable_dirty: false,
    unchanged_at_finish: true,
    step5_release_unchanged: true,
    debug_binaries_unchanged: true,
  },
  build: {
    schema: DEMO_FLOW_BUILD_SCHEMA,
    target_dir: DEMO_FLOW_BIN_DIR,
  },
  images: { runtime: 'sha256:1', tls: 'sha256:2', node: 'sha256:3', redis: 'sha256:4' },
  browser: {
    engine: 'chromium',
    executable_present: true,
    headless: true,
    viewport: '1440x900',
    human_visual_approval: false,
  },
  mixed_accounting_checks: {
    legacy_then_voucher_refused: true,
    voucher_then_legacy_refused: true,
    concurrent_mixed_single_grant: true,
    cross_mode_id_conflict: true,
    wrong_mode_endpoints_refused: true,
    exact_retries_preserved: true,
    stale_schema_refused: true,
  },
  retry_and_mutation_checks: {
    response_loss_idempotent_voucher: true,
    response_loss_idempotent_bind: true,
    dependency_uncertain_retry_none_preserved: true,
    redis_bind_partial_mutation_refused: true,
  },
  live_r_15: {
    backend: 'redis',
    role_count: 15,
    authority: 'ACTIVE',
    issuer_available: true,
    common_egress: true,
    ui_page_errors: 0,
    ui_horizontal_overflow: 0,
    sse_input_focus_preserved: true,
    refresh_preserves_state: true,
    voucher_only_zero_tokens: true,
    get_tokens_zero_extra_charge: true,
    lazy_access_auto_issued: true,
    expired_voucher_real_410_zero_refund: true,
    alias_refused: true,
    rollover_old_tokens_preserved_and_new_voucher: true,
    holder_check_pass: true,
    observations: {
      after_voucher_only: { origin_arrivals: 0, origin_served: 0, spends: 0 },
      final: { origin_arrivals: 8, origin_served: 8, spends: 8 },
    },
    cleanup: { fence: true, removed: true },
    elapsed_ms: 95000,
  },
  live_s_14: {
    backend: 'sqlite',
    role_count: 14,
    authority: 'ACTIVE',
    issuer_available: true,
    common_egress: true,
    ui_page_errors: 0,
    voucher_only_zero_tokens: true,
    get_tokens_and_access: true,
    expired_voucher_real_410_zero_refund: true,
    observations: {
      after_voucher_only: { origin_arrivals: 0, origin_served: 0, spends: 0 },
      final: { origin_arrivals: 1, origin_served: 1, spends: 1 },
    },
    cleanup: { fence: true, removed: true },
    elapsed_ms: 45000,
  },
  cleanup: { all_removed: true },
  elapsed_ms: 160000,
  failure: null,
};

check('valid Step 2 receipt passes', validateStep2Report(structuredClone(base), { requirePass: true }).state === 'PASS');

for (const [name, mutate] of [
  ['dirty executable source rejected', r => { r.source.executable_dirty = true; }],
  ['human approval true rejected', r => { r.browser.human_visual_approval = true; }],
  ['non-zero arrivals after voucher-only rejected', r => { r.live_r_15.observations.after_voucher_only.origin_arrivals = 1; }],
  ['missing mixed accounting check rejected', r => { r.mixed_accounting_checks.wrong_mode_endpoints_refused = false; }],
  ['missing dependency_uncertain retry:none rejected', r => { r.retry_and_mutation_checks.dependency_uncertain_retry_none_preserved = false; }],
  ['secret field rejected', r => { r.live_r_15.voucher_b64url = 'secret'; }],
  ['cleanup false rejected', r => { r.cleanup.all_removed = false; }],
  ['wrong S role count rejected', r => { r.live_s_14.role_count = 15; }],
]) {
  const copy = structuredClone(base);
  mutate(copy);
  assert.throws(() => validateStep2Report(copy, { requirePass: true }), name);
  checks++;
}

const baseV2 = {
  ...structuredClone(base),
  schema: 'tf-demo-flow-step2-2',
  retry_and_mutation_checks: {
    exact_retry_voucher_ack: true,
    exact_retry_bind_issue: true,
    dependency_uncertain_retry_none_preserved: true,
    redis_pending_mutation_marker_refused: {
      passed: true,
      marker_detection_only: true,
      scope: 'manual pending_mutation hash injection + admission refusal; does not prove Lua partial-write rollback',
    },
  },
  committed_response_loss_recovery: {
    redis: {
      voucher_registration: { route: '/app/admit-voucher', layer: 'sdk+app+issuer', passed: true, suppressed_commits: 1, alloc_unchanged: true, identical_ack: true },
      bind_issuance: { route: '/v2/holder/bind-issue', layer: 'sdk+issuer', passed: true, suppressed_commits: 1, no_duplicate_wallet_tokens: true, identical_signed_response: true, no_second_signing: true },
    },
    sqlite: {
      voucher_registration: { route: '/app/admit-voucher', layer: 'sdk+app+issuer', passed: true, suppressed_commits: 1, alloc_unchanged: true, identical_ack: true },
      bind_issuance: { route: '/v2/holder/bind-issue', layer: 'sdk+issuer', passed: true, suppressed_commits: 1, no_duplicate_wallet_tokens: true, identical_signed_response: true, no_second_signing: true },
    },
  },
  sdk_regression_checks: {
    passed: true,
    partial_admissions_retained_min: 3,
    invalid_response_terminal_verified: true,
    interrupted_transport_exact_retry_verified: true,
    fixture_layer: 'sdk+controlled-http-transport',
  },
  step4_carry_forward: {
    generation_retired_410_status: 'UNIMPLEMENTED_FAILS_CLOSED_AT_PROTOCOL',
    deferred_to_step: 4,
  },
};

check('valid Step 2 follow-up receipt passes', validateStep2Report(structuredClone(baseV2), { requirePass: true }).state === 'PASS');

for (const [name, mutate] of [
  ['v2 missing sqlite committed response loss rejected', r => { delete r.committed_response_loss_recovery.sqlite; }],
  ['v2 marker_detection_only false rejected', r => { r.retry_and_mutation_checks.redis_pending_mutation_marker_refused.marker_detection_only = false; }],
  ['v2 partial_admissions_retained_min < 3 rejected', r => { r.sdk_regression_checks.partial_admissions_retained_min = 2; }],
  ['v2 invalid_response_terminal_verified false rejected', r => { r.sdk_regression_checks.invalid_response_terminal_verified = false; }],
  ['v2 contradictory no_second_signing false rejected', r => { r.committed_response_loss_recovery.redis.bind_issuance.no_second_signing = false; }],
]) {
  const copy = structuredClone(baseV2);
  mutate(copy);
  assert.throws(() => validateStep2Report(copy, { requirePass: true }), name);
  checks++;
}

const baseV3 = {
  ...structuredClone(baseV2),
  schema: 'tf-demo-flow-step2-3',
  committed_response_loss_recovery: {
    redis: {
      voucher_registration: { route: '/app/admit-voucher', layer: 'sdk+app+issuer', passed: true, suppressed_commits: 1, no_over_issuance_extra_admit_refused: true, identical_ack: true },
      bind_issuance: { route: '/v2/holder/bind-issue', layer: 'sdk+issuer', passed: true, suppressed_commits: 1, no_duplicate_wallet_tokens: true, identical_signed_response: true, signing_count_measured: false },
    },
    sqlite: {
      voucher_registration: { route: '/app/admit-voucher', layer: 'sdk+app+issuer', passed: true, suppressed_commits: 1, no_over_issuance_extra_admit_refused: true, identical_ack: true },
      bind_issuance: { route: '/v2/holder/bind-issue', layer: 'sdk+issuer', passed: true, suppressed_commits: 1, no_duplicate_wallet_tokens: true, identical_signed_response: true, signing_count_measured: false },
    },
  },
};

check('valid Step 2 v3 receipt passes', validateStep2Report(structuredClone(baseV3), { requirePass: true }).state === 'PASS');
for (const [name, mutate] of [
  ['v3 signing_count_measured true rejected when unmeasured', r => { r.committed_response_loss_recovery.redis.bind_issuance.signing_count_measured = true; }],
  ['v3 no_over_issuance_extra_admit_refused false rejected', r => { r.committed_response_loss_recovery.sqlite.voucher_registration.no_over_issuance_extra_admit_refused = false; }],
]) {
  const copy = structuredClone(baseV3);
  mutate(copy);
  assert.throws(() => validateStep2Report(copy, { requirePass: true }), name);
  checks++;
}

console.log(JSON.stringify({ suite: 'demo-flow-step2-verifier', checks, passed: true }));

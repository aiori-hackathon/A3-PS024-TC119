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

console.log(JSON.stringify({ suite: 'demo-flow-step2-verifier', checks, passed: true }));

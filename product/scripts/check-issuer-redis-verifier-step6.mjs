// Offline negative regression tests for Step 6 verifier.
import assert from 'node:assert/strict';
import { STEP5_BIN_DIR, STEP5_BUILD_SCHEMA, STEP5_IMAGES } from './verify-issuer-redis-step5.mjs';
import { STEP6_REPORT_SCHEMA, validateStep6Report } from './verify-issuer-redis-step6.mjs';

let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks += 1; };

function syntheticStep6Report() {
  const build = {
    schema: STEP5_BUILD_SCHEMA,
    built_at: '2026-12-14T08:30:00.000Z',
    profile: 'release',
    features: [],
    cargo_command: 'cargo build --release --workspace --bins --example separated-fixture --locked --offline -j 2',
    target_dir: STEP5_BIN_DIR,
    toolchain_image: 'sha256:' + '4'.repeat(64),
    source: {
      commit: 'b'.repeat(40),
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
  const rRoles = ['a', 'app', 'b', 'client-a', 'client-b', 'client-c', 'client-d', 'client-e', 'coordinator', 'issuer', 'issuer-redis', 'origin', 'proxy', 'redis', 'tls'];
  const sRoles = rRoles.filter(x => x !== 'issuer-redis');
  return {
    schema: STEP6_REPORT_SCHEMA,
    at: '2026-12-14T08:40:00.000Z',
    state: 'PASS',
    source: { ...build.source, unchanged_at_finish: true, normal_binaries_unchanged: true },
    build,
    images: Object.fromEntries(STEP5_IMAGES.map((ref, i) => [ref, `sha256:${String(i).repeat(64)}`])),
    browser: { engine: 'chromium', executable_present: true, headless: true, human_rehearsal_completed: false },
    cli_checks: {
      default_r_uses_release_dir: true,
      explicit_r_accepted: true,
      explicit_s_uses_release_dir: true,
      invalid_storage_refused: true,
      invalid_flag_refused: true,
      path_traversal_refused: true,
      missing_build_refused_without_fallback: true,
      packaged_sqlite_only_enforced: true,
    },
    primary_redis_15: {
      backend: 'redis',
      binaries_dir: STEP5_BIN_DIR,
      compose_roles: rRoles,
      role_count: 15,
      authority: 'ACTIVE',
      issuer_available: true,
      common_egress: true,
      ui_backend_label_matched: true,
      ui_page_errors: 0,
      ui_checks: {
        start_running: true, a_acquired_5: true, a_delivered_5_refused_1_local: true,
        a_exhausted_refused: true, a_alias_refused: true, b_acquired_and_delivered_1: true,
        e_holder_check_pass: true, stop_fenced_and_removed: true, start_remains_disabled: true,
      },
      observations: {
        after_a_5: { origin_arrivals: 5, origin_served: 5, spends: 5 },
        after_b_1: { origin_arrivals: 6, origin_served: 6, spends: 6 },
        after_holder_probe: { origin_arrivals: 6, origin_served: 6, spends: 6 },
        after_holder_owner: { origin_arrivals: 7, origin_served: 7, spends: 7 },
      },
      holder_check: { state: 'PASS', probe: 'REFUSED_WITHOUT_SPEND', owner: 'DELIVERED' },
      identities_unchanged: true,
      cleanup: { fence: true, removed: true },
      elapsed_ms: 25000,
    },
    alternative_sqlite_14: {
      backend: 'sqlite',
      binaries_dir: STEP5_BIN_DIR,
      compose_roles: sRoles,
      role_count: 14,
      authority: 'ACTIVE',
      issuer_available: true,
      common_egress: true,
      ui_backend_label_matched: true,
      ui_page_errors: 0,
      ui_checks: { start_running: true, a_acquired_5: true, a_delivered_1: true, stop_fenced_and_removed: true },
      observations: { after_a_1: { origin_arrivals: 1, origin_served: 1, spends: 1 } },
      identities_unchanged: true,
      cleanup: { fence: true, removed: true },
      elapsed_ms: 15000,
    },
    cleanup: { all_removed: true, owned_leftovers: { 'tokenforge-t04-a': { containers: 0, volumes: 0, networks: 0 } } },
    elapsed_ms: 42000,
    failure: null,
  };
}

{
  validateStep6Report(syntheticStep6Report(), { requirePass: true });
  check('valid Step 6 PASS report accepted', true);
}

const mutations = [
  ['rejects claiming human rehearsal from automation', r => { r.browser.human_rehearsal_completed = true; }],
  ['rejects wrong R role count without issuer-redis', r => { r.primary_redis_15.compose_roles = r.alternative_sqlite_14.compose_roles; }],
  ['rejects SQLite containing issuer-redis', r => { r.alternative_sqlite_14.compose_roles.push('issuer-redis'); r.alternative_sqlite_14.role_count = 15; }],
  ['rejects spend on invalid holder probe', r => { r.primary_redis_15.observations.after_holder_probe.spends = 7; }],
  ['rejects missing CLI path traversal refusal', r => { r.cli_checks.path_traversal_refused = false; }],
  ['rejects dirty source', r => { r.source.dirty = true; }],
  ['rejects leftover owned container', r => { r.cleanup.owned_leftovers['tokenforge-t04-a'].containers = 1; }],
  ['rejects secret field in receipt', r => { r.token_b64url = 'secret'; }],
];

for (const [label, mutate] of mutations) {
  const rep = syntheticStep6Report();
  mutate(rep);
  assert.throws(() => validateStep6Report(rep, { requirePass: true }), label);
  check(label, true);
}

console.log(JSON.stringify({ verified: true, checks }));

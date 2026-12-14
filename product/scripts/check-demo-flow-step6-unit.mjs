// Focused Step 6 CLI startup, binary verification & final verifier regression checks.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { CHECKOUT_RELEASE_BIN_DIR, parseServeArgs, verifyCheckoutBinaries } from './serve-five-clients.mjs';
import { STEP6_REPORT_SCHEMA, validateStep6Report } from './verify-demo-flow-step6.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';
import { root } from './separated-runtime.mjs';

const exec = promisify(execFile);
let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks++; };

// 1. Default CLI selects Redis (15 roles) & demo-flow release dir; explicit SQLite selects 14 roles
{
  const def = parseServeArgs([], { isPackaged: false });
  check('default CLI selects redis and demo-flow/release', def.issuerStorage === 'redis' && def.binariesDir === CHECKOUT_RELEASE_BIN_DIR && !def.explicitBinariesDir);
  const sql = parseServeArgs(['--issuer-storage', 'sqlite'], { isPackaged: false });
  check('explicit sqlite CLI selects sqlite', sql.issuerStorage === 'sqlite' && sql.binariesDir === CHECKOUT_RELEASE_BIN_DIR);
}

// 2. Missing/stale release binary directory refused cleanly
{
  await assert.rejects(
    () => verifyCheckoutBinaries({ issuerStorage: 'redis', binariesDir: 'product/rust/target/nonexistent/release', explicitBinariesDir: false }, root),
    /missing-binary/,
  );
  checks++;
}

// 3. Existing controller lock refuses startup without deleting the lock
{
  const lockDir = root + 'product/.runtime';
  const lockPath = lockDir + '/five-control.lock';
  await mkdir(lockDir, { recursive: true });
  let hadLock = false;
  try {
    await writeFile(lockPath, '999999', { flag: 'wx' });
    hadLock = true;
    let failedMsg = '';
    try {
      await exec('node', [root + 'product/scripts/serve-five-clients.mjs'], { cwd: root });
    } catch (e) {
      failedMsg = String(e.stderr ?? e.message);
    }
    check('lock conflict refuses startup with diagnostic without deleting lock', failedMsg.includes('five-control.lock') && failedMsg.includes('999999'));
  } finally {
    if (hadLock) await rm(lockPath, { force: true });
  }
}

// 4. Step 6 verifier positive & negative cases
{
  const modeOk = (backend, role_count) => ({
    backend,
    role_count,
    ui_page_errors: 0,
    ui_horizontal_overflow: 0,
    start_and_shared_proxy: true,
    voucher_then_tokens_then_access: { voucher_spends: 0, tokens_spends: 0, access_spends: 1, access_arrivals: 1, access_served: 1, resource_body_verified: true },
    exhausted_refused_and_other_client_succeeds: true,
    holder_protection: { probe: 'REFUSED_WITHOUT_SPEND', owner: 'DELIVERED', deltas_probe: { spends: 0, origin_arrivals: 0, origin_served: 0 }, deltas_owner: { spends: 1, origin_arrivals: 1, origin_served: 1 } },
    same_token_race: { winner_status: 200, loser_status: 403, loser_code: 'ALREADY_SPENT', deltas: { spends: 1, origin_arrivals: 1, origin_served: 1 } },
    issuer_restart_and_recovery: { issuer_reattached: true, replay_lost_closed: true, online_fence_complete: false, recovery_phase: 'SYNCHRONIZED', retired_voucher_status: 410, retired_voucher_code: 'GENERATION_RETIRED', retired_deltas: { spends: 0, origin_arrivals: 0, origin_served: 0 } },
    timeline_checks: { rows: 85, native_service_events_unattributed: true, filters_worked: true },
    cleanup: { fence: true, removed: true },
    elapsed_ms: 90000,
  });
  const base = {
    schema: STEP6_REPORT_SCHEMA,
    at: '2026-12-14T22:45:00.000Z',
    state: 'PASS',
    source: { commit: 'a'.repeat(40), executable_dirty: false, unchanged_at_finish: true, step5_release_unchanged: true, debug_binaries_unchanged: true },
    build: { schema: DEMO_FLOW_BUILD_SCHEMA, target_dir: DEMO_FLOW_BIN_DIR },
    images: { runtime: 'sha256:1', tls: 'sha256:2', node: 'sha256:3', redis: 'sha256:4' },
    browser: { engine: 'chromium', executable_present: true, headless: true, viewport: '1440x900', human_visual_approval: false },
    manual_and_deferred: { human_visual_approval: false, timed_human_rehearsal: 'PENDING', offline_bundle: 'DEFERRED', fallback_video: 'DEFERRED', main_merge: 'DEFERRED' },
    referenced_step_receipts: {
      step2: { path: 'p2', schema: 'tf-demo-flow-step2-2', sha256: '2'.repeat(64) },
      step3: { path: 'p3', schema: 'tf-demo-flow-step3-2', sha256: '3'.repeat(64) },
      step4: { path: 'p4', schema: 'tf-demo-flow-step4-2', sha256: '4'.repeat(64) },
      step5_live: { path: 'p5l', schema: 'tf-demo-flow-step5-1', sha256: '5'.repeat(64) },
      step5_followup: { path: 'p5f', schema: 'tf-demo-flow-step5-2', sha256: '6'.repeat(64) },
    },
    unit_and_cli_checks: { step6_unit_checks: true, cli_startup_and_restart_verified: true, lock_and_stale_binary_refusal_verified: true },
    live_r_15: modeOk('redis', 15),
    live_s_14: modeOk('sqlite', 14),
    cleanup: { all_removed: true },
    elapsed_ms: 210000,
    failure: null,
  };
  check('valid Step 6 receipt passes', validateStep6Report(structuredClone(base), { requirePass: true }).state === 'PASS');
  for (const [name, mutate] of [
    ['dirty source rejected', r => { r.source.executable_dirty = true; }],
    ['human_visual_approval true rejected', r => { r.browser.human_visual_approval = true; }],
    ['missing CLI startup check rejected', r => { r.unit_and_cli_checks.cli_startup_and_restart_verified = false; }],
    ['duplicate race spend rejected', r => { r.live_r_15.same_token_race.deltas.spends = 2; }],
    ['fabricated 410 code rejected', r => { r.live_s_14.issuer_restart_and_recovery.retired_voucher_code = 'UNAVAILABLE'; }],
    ['secret field rejected', r => { r.live_r_15.cookie = 'secret'; }],
  ]) {
    const copy = structuredClone(base);
    mutate(copy);
    assert.throws(() => validateStep6Report(copy, { requirePass: true }), name);
    checks++;
  }
}

console.log(JSON.stringify({ suite: 'demo-flow-step6-unit', checks, passed: true }));
